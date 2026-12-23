import { requireValue } from './model.mjs';
import { DatabaseSync } from 'node:sqlite';
import { packageReady } from './video-proof.mjs';

const labels = { queued:'Waiting to send', awaiting_pickup:'Sent — waiting for agent', paused:'Paused', done:'Changes finished · waiting for a new cut', ready:'Ready to watch', working:'Being fixed', rejected:'Sent back', approved:'Approved', posted:'Posted', archived:'Archived' };
const held = state => ['working','rejected','queued','awaiting_pickup','paused','done'].includes(state);

export function workerStatus(database, worker) {
  if (!worker?.trim()) return 'missing';
  if (!database) return 'unknown';
  let db;
  try {
    db = new DatabaseSync(database, {readOnly:true,timeout:150});
    return db.prepare(`SELECT r.status FROM orchestration_v2_projection_runs r
      JOIN orchestration_v2_projection_threads t ON t.thread_id=r.thread_id
      WHERE t.deleted_at IS NULL AND (r.thread_id=? OR r.run_id=?)
      ORDER BY r.ordinal DESC LIMIT 1`).get(worker,worker)?.status ?? 'unknown';
  } catch { return 'unknown'; }
  finally { db?.close(); }
}

// Append only. An episode can be in progress while the underlying cut remains rejected.
export function cutLedger(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS cut_events(
    seq INTEGER PRIMARY KEY, itemId TEXT NOT NULL, sha256 TEXT NOT NULL, master TEXT,
    state TEXT NOT NULL, reason TEXT NOT NULL, updatedAt INTEGER NOT NULL,
    updatedBy TEXT NOT NULL, activeWorker TEXT);
    CREATE INDEX IF NOT EXISTS cut_item ON cut_events(itemId,sha256,seq);
    CREATE INDEX IF NOT EXISTS cut_master ON cut_events(itemId,master);
    CREATE INDEX IF NOT EXISTS cut_sha ON cut_events(sha256,seq);`);
  if (!db.prepare('PRAGMA table_info(cut_events)').all().some(c=>c.name==='clientRequestId'))
    db.exec('ALTER TABLE cut_events ADD COLUMN clientRequestId TEXT');
  // Registration is separate from review. Even an unfinished package can
  // replace a cut. Later feedback on an old hash must never move it to the front.
  db.exec(`CREATE TABLE IF NOT EXISTS cut_versions(
    seq INTEGER PRIMARY KEY, itemId TEXT NOT NULL, sha256 TEXT NOT NULL,
    master TEXT, version INTEGER, UNIQUE(itemId,sha256));
    CREATE INDEX IF NOT EXISTS cut_order ON cut_versions(itemId,seq);
    INSERT OR IGNORE INTO cut_versions(itemId,sha256,master)
      SELECT itemId,sha256,master FROM cut_events
      WHERE itemId NOT IN (SELECT itemId FROM cut_versions)
      GROUP BY itemId,sha256 ORDER BY min(seq);`);
  const versions = db.prepare('SELECT * FROM cut_versions WHERE itemId=? ORDER BY seq DESC');
  const register = db.prepare('INSERT INTO cut_versions(itemId,sha256,master,version) VALUES(?,?,?,?)');
  function registerCut(item, version = null, verified = true) {
    const rows = versions.all(item.id);
    const latest = rows[0];
    const prior = rows.find(r => r.sha256 === item.hash);
    const older = (prior && prior !== latest) ||
      (version != null && latest?.version != null && version < latest.version);
    if (latest && !prior && !verified) return {older:true,history:rows.slice(1)};
    if (!older && !prior) register.run(item.id,item.hash,item.master?.hash ?? null,version);
    if (verified && !older && prior && version != null && version !== prior.version)
      db.prepare('UPDATE cut_versions SET version=? WHERE seq=?').run(version,prior.seq);
    const earlier = older ? rows.slice(1) : rows.filter(r=>r !== prior);
    return { older: !!older, history: earlier.filter(r=>r.sha256!==item.master?.hash) };
  }
  let database, notes = new Map(), generation = 0, workers = new Map();
  const observe = (list) => {
    notes = new Map(list.map(r=>[r.clientRequestId,r]));
    generation++;
  };
  const refresh = () => {
    const next = new Map();
    for (const {activeWorker:id} of db.prepare(`SELECT DISTINCT activeWorker FROM cut_events
      WHERE state='working' AND activeWorker IS NOT NULL`).all()) {
      const status = workerStatus(database,id);
      next.set(id,status);
      if (workers.get(id)!==status) generation++;
    }
    workers = next;
  };
  function present(row, latest) {
    const r = {...row,label:labels[row.state]};
    const note = notes.get(r.clientRequestId);
    if (r.state==='queued' && note?.deliveryStatus==='delivered') {
      r.state='awaiting_pickup';
      r.label=labels[r.state];
      if (note.acknowledgedAt) r.label='Feedback received';
      else if (note.reminderId) {
        r.label='Waiting — no agent picked this up yet';
        r.canPing=true;
      }
    }
    if (r.state==='working') {
      const status = workers.get(r.activeWorker) ?? workerStatus(database,r.activeWorker);
      if (!['running','starting','preparing'].includes(status) || !latest) {
        r.state='paused';
        if (latest && status !== 'unknown') r.inactiveWorker=true;
        if (r.reason===labels.working) r.reason='Work was requested.';
        r.label=!latest && r.activeWorker ? 'Earlier work' : status==='missing' ? 'Paused · no worker active'
          : status==='unknown' ? 'Paused · could not confirm activity' : 'Paused · worker stopped';
      }
    }
    return r;
  }
  const history = db.prepare('SELECT * FROM cut_events WHERE itemId=? ORDER BY seq DESC');
  const watchedBySha = db.prepare(`SELECT * FROM cut_events WHERE itemId LIKE 'folder-%' AND (sha256=? OR master=?) ORDER BY seq DESC`);
  const insert = db.prepare('INSERT INTO cut_events VALUES(NULL,?,?,?,?,?,?,?,?,?) RETURNING *');
  const revision = db.prepare('SELECT coalesce(max(seq),0) AS n FROM cut_events');
  const stop = db.prepare(`SELECT 1 FROM cut_events WHERE itemId=? AND (sha256=? OR master=?)
    AND state IN ('working','rejected','queued','awaiting_pickup','paused','done') LIMIT 1`);
  const stopWatchedSha = db.prepare(`SELECT 1 FROM cut_events WHERE itemId LIKE 'folder-%' AND (sha256=? OR master=?)
    AND state IN ('working','rejected','queued','awaiting_pickup','paused','done') LIMIT 1`);
  // Any item, either role. The same bytes under another name are still the bytes that were sent back.
  const stopAnywhere = db.prepare(`SELECT 1 FROM cut_events WHERE (sha256=? OR master=?)
    AND state IN ('working','rejected','queued','awaiting_pickup','paused','done') LIMIT 1`);
  const locked = (hash) => !!stopAnywhere.get(hash, hash);
  const aliasesOf = (item) => {
    const extra = Array.isArray(item?._legacyIds) ? item._legacyIds : Array.isArray(item?.legacyIds) ? item.legacyIds : [];
    return [...new Set([item?.id, ...extra].filter((x) => typeof x === 'string' && x))];
  };
  const isWatched = (item) => !!(item?._watched || item?.watched);
  function rowsFor(item) {
    const bySeq = new Map();
    for (const cid of aliasesOf(item)) {
      for (const r of history.all(cid)) bySeq.set(r.seq, r);
    }
    if (isWatched(item) && item.hash) {
      for (const r of watchedBySha.all(item.hash, item.hash)) bySeq.set(r.seq, r);
    }
    return [...bySeq.values()].sort((a, b) => b.seq - a.seq);
  }
  const blocked = (id, hash, aliases = [], watched = false) => {
    if (!hash) return false;
    if (stop.get(id, hash, hash)) return true;
    for (const alias of aliases) {
      if (alias && alias !== id && stop.get(alias, hash, hash)) return true;
    }
    if (watched && stopWatchedSha.get(hash, hash)) return true;
    return false;
  };
  function record(item, state, reason, updatedBy, at, activeWorker = null, clientRequestId = null) {
    requireValue(typeof state === 'string' && Object.hasOwn(labels,state) && ['owner','lead','verifier'].includes(updatedBy),'Check the status and who changed it.');
    const id = item.id, hash = item.hash, master = item.master?.hash ?? null;
    requireValue(typeof id === 'string' && /^[a-f0-9]{64}$/.test(hash),'Check the video file.');
    const aliases = aliasesOf(item).slice(1);
    const watched = isWatched(item);
    const prev = rowsFor(item).find((r) => r.sha256 === hash) ?? null;
    const known = versions.all(id);
    requireValue(held(state) || state === 'archived' || !superseded(item),
      'This cut has been superseded.',409);
    requireValue(held(state) || state === 'archived' ||
      (!blocked(id, hash, aliases, watched) && !blocked(id, master, aliases, watched)),
      'This cut needs a new file before it can go back for review.',409);
    requireValue(!prev || prev.state !== 'posted' || state === 'posted' || held(state) || state === 'archived','This cut was already posted.',409);
    if (!known.length || ['ready','approved','posted'].includes(state)) registerCut(item);
    const text = typeof reason==='string' && reason.trim() ? reason : labels[state];
    const worker = state === 'working' ? activeWorker?.trim() || null : null;
    if (prev?.itemId === id && prev.state === state && prev.reason === text && prev.activeWorker === worker && prev.master === master && prev.clientRequestId === clientRequestId) return prev;
    return insert.get(id,hash,master,state,text,at,updatedBy,worker,clientRequestId);
  }
  // A newer file for the same item was registered after this one.
  const superseded = ({id, hash}) => versions.all(id).slice(1).some(r=>r.sha256===hash);
  function describe(item, at, decisionHash) {
    const aliases = aliasesOf(item).slice(1);
    const watched = isWatched(item);
    const isBlocked = blocked(item.id, item.hash, aliases, watched);
    const initialRows = rowsFor(item);
    const prev = initialRows.find((r) => r.sha256 === item.hash) ?? null;
    const originalBlocked = blocked(item.id, item.master?.hash, aliases, watched);
    // A playable replacement is not a ready event. Wait for the exact package
    // before adding it to permanent history. Never clear an older hold.
    if (!isBlocked && prev?.state !== 'archived' &&
        (originalBlocked || (!prev && item.package && !packageReady(item)))) {
      return { itemId:item.id, sha256:item.hash, master:item.master?.hash ?? null,
        state:originalBlocked ? 'rejected' : 'cooking', blocked:originalBlocked,
        rejected:originalBlocked, originalBlocked, label:originalBlocked ? labels.rejected : 'Still cooking',
        reason:originalBlocked ? 'The upload original was sent back. Replace it first.' : 'Still cooking',
        history:initialRows.map(r=>present(r,false)) };
    }
    // Descriptive copy can lag behind a new file. Only an actual fix request,
    // upstream note or explicit state change may permanently block its bytes.
    if (!prev && !isBlocked) {
      const act = decisionHash === item.hash ? item.decision?.action : null;
      const initial = act === 'fix' ? 'paused' : act === 'approve' ? 'approved' : 'ready';
      record(item,initial,act && item.decision?.note,initial === 'ready' ? 'verifier':'owner',item.decision?.at ?? at);
    }
    const rows = rowsFor(item);
    const current = rows.find(r=>r.sha256 === item.hash) ?? rows.find(r=>r.master === item.hash);
    // The lock covers the review file and the upload original, whichever role the file has now.
    const own = [item.hash,item.master?.hash].filter(Boolean);
    const rejected = rows.some(r=>r.state === 'rejected' && (own.includes(r.sha256) || own.includes(r.master)));
    const state = current.state === 'archived' ? 'archived' : isBlocked && !held(current.state) ? 'rejected' : current.state;
    return { ...present({...current,state},true), itemId:item.id, sha256:item.hash, rejected,
      blocked:isBlocked || originalBlocked,
      history:rows.map(r=>present(r,r.seq===current.seq)) };
  }
  function unarchive(item, updatedBy, at) {
    const rows = rowsFor(item).filter(r => r.sha256 === item.hash);
    if (!rows.length || rows[0].state !== 'archived') return rows[0] ?? null;
    const prior = rows.find(r => r.state !== 'archived');
    const target = prior?.state ?? 'ready';
    const reason = prior?.reason ?? labels[target];
    return record(item, target, reason, updatedBy, at, prior?.activeWorker ?? null, prior?.clientRequestId);
  }
  function decorate(item, at, decisionHash) {
    if (item.kind !== 'video' || !item.hash) return;
    const cut = item.cut = describe(item, at, decisionHash);
    for (const row of cut.history) {
      if (row.sha256 !== item.hash && row.sha256 !== item.master?.hash) row.lifecycle='superseded';
    }
    if (cut.blocked) item.blocked = held(cut.state) && !cut.originalBlocked ? 'Waiting for a new cut.' : 'The upload original was sent back. Replace it first.';
    if (cut.state === 'cooking') return;
    if (cut.state === 'ready') {
      if (cut.blocked) {
        item.status = {tone:'hold',label:'Check the original'};
        item.receipt = item.blocked;
        delete item.recommendation;
      } else if (item.owner && cut.history.some(r=>r.sha256 !== item.hash) && !item.blocked && !['run','fail','hold'].includes(item.status?.tone)) {
        item.status = {tone:'pass',label:labels.ready};
      }
      return;
    }
    if (cut.state === 'archived') {
      item.owner = false;
      item.archived = true;
      item.status = { label: labels.archived, tone: 'info' };
      item.receipt = cut.reason;
      delete item.recommendation;
      delete item.ifSkipped;
      return;
    }
    if (held(cut.state) && item.decision?.action === 'approve') item.decision = null;
    item.owner = false;
    item.status = { label:cut.label, tone:held(cut.state) && cut.state !== 'rejected' ? 'hold' : cut.state === 'rejected' ? 'fail' : 'info' };
    item.receipt = cut.reason;
    item.verdict = cut.label + ' · ' + cut.reason;
    delete item.recommendation;
    delete item.ifSkipped;
  }
  return { registerCut, registered:id=>!!versions.get(id), record, unarchive, decorate, blocked, locked, superseded, observe, refresh, configure:path=>{database=path;}, revision:()=>revision.get().n+':'+generation };
}
