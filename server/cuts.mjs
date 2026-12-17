import { requireValue } from './model.mjs';
import { clean } from './voice.mjs';

const labels = { ready:'Ready to watch', working:'Being fixed', rejected:'Sent back', approved:'Approved', posted:'Posted', archived:'Archived' };
const held = state => state === 'working' || state === 'rejected';
const plain = (value, fallback) => typeof value === 'string' && clean(value)
  ? value.replace(/\s+/g,' ').trim().slice(0,240) || fallback : fallback;

// Append only. An episode can be in progress while the underlying cut remains rejected.
export function cutLedger(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS cut_events(
    seq INTEGER PRIMARY KEY, itemId TEXT NOT NULL, sha256 TEXT NOT NULL, master TEXT,
    state TEXT NOT NULL, reason TEXT NOT NULL, updatedAt INTEGER NOT NULL,
    updatedBy TEXT NOT NULL, activeWorker TEXT);
    CREATE INDEX IF NOT EXISTS cut_item ON cut_events(itemId,sha256,seq);
    CREATE INDEX IF NOT EXISTS cut_master ON cut_events(itemId,master);
    CREATE INDEX IF NOT EXISTS cut_sha ON cut_events(sha256,seq);`);
  const history = db.prepare('SELECT * FROM cut_events WHERE itemId=? ORDER BY seq DESC');
  const watchedBySha = db.prepare(`SELECT * FROM cut_events WHERE itemId LIKE 'folder-%' AND (sha256=? OR master=?) ORDER BY seq DESC`);
  const insert = db.prepare('INSERT INTO cut_events VALUES(NULL,?,?,?,?,?,?,?,?) RETURNING *');
  const revision = db.prepare('SELECT coalesce(max(seq),0) AS n FROM cut_events');
  const stop = db.prepare(`SELECT 1 FROM cut_events WHERE itemId=? AND (sha256=? OR master=?)
    AND state IN ('working','rejected') LIMIT 1`);
  const stopWatchedSha = db.prepare(`SELECT 1 FROM cut_events WHERE itemId LIKE 'folder-%' AND (sha256=? OR master=?)
    AND state IN ('working','rejected') LIMIT 1`);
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
  function record(item, state, reason, updatedBy, at, activeWorker = null) {
    requireValue(typeof state === 'string' && Object.hasOwn(labels,state) && ['owner','lead','verifier'].includes(updatedBy),'Check the status and who changed it.');
    const id = item.id, hash = item.hash, master = item.master?.hash ?? null;
    requireValue(typeof id === 'string' && /^[a-f0-9]{64}$/.test(hash),'Check the video file.');
    const aliases = aliasesOf(item).slice(1);
    const watched = isWatched(item);
    const prev = rowsFor(item).find((r) => r.sha256 === hash) ?? null;
    requireValue(held(state) || state === 'archived' || !blocked(id, hash, aliases, watched),'This cut needs a new file before it can go back for review.',409);
    requireValue(!prev || prev.state !== 'posted' || state === 'posted' || held(state) || state === 'archived','This cut was already posted.',409);
    const text = plain(reason, state === 'working' ? 'Changes requested' : labels[state]);
    const worker = state === 'working' ? plain(activeWorker,null)?.slice(0,60) ?? null : null;
    if (prev?.itemId === id && prev.state === state && prev.reason === text && prev.activeWorker === worker && prev.master === master) return prev;
    return insert.get(id,hash,master,state,text,at,updatedBy,worker);
  }
  function describe(item, at, decisionHash) {
    const aliases = aliasesOf(item).slice(1);
    const watched = isWatched(item);
    const isBlocked = blocked(item.id, item.hash, aliases, watched);
    const initialRows = rowsFor(item);
    const prev = initialRows.find((r) => r.sha256 === item.hash) ?? null;
    // Descriptive copy can lag behind a new file. Only an actual fix request,
    // upstream note or explicit state change may permanently block its bytes.
    if (!prev && !isBlocked) {
      const act = decisionHash === item.hash ? item.decision?.action : null;
      const initial = act === 'fix' ? 'working' : act === 'approve' ? 'approved' : 'ready';
      record(item,initial,act && item.decision?.note,initial === 'ready' ? 'verifier':'owner',item.decision?.at ?? at);
    }
    const rows = rowsFor(item);
    const current = rows.find(r=>r.sha256 === item.hash) ?? rows.find(r=>r.master === item.hash);
    const rejected = rows.some(r=>r.sha256 === item.hash && r.state === 'rejected');
    const state = current.state === 'archived' ? 'archived' : isBlocked && !held(current.state) ? 'rejected' : current.state;
    return { ...current, itemId:item.id, sha256:item.hash, state, label:labels[state], rejected,
      blocked:isBlocked || blocked(item.id,item.master?.hash,aliases,watched),
      history:rows.map(r=>({...r,label:labels[r.state]})) };
  }
  function unarchive(item, updatedBy, at) {
    const rows = rowsFor(item).filter(r => r.sha256 === item.hash);
    if (!rows.length || rows[0].state !== 'archived') return rows[0] ?? null;
    const prior = rows.find(r => r.state !== 'archived');
    const target = prior?.state ?? 'ready';
    const reason = prior?.reason ?? labels[target];
    return record(item, target, reason, updatedBy, at, prior?.activeWorker ?? null);
  }
  function decorate(item, at, decisionHash) {
    if (item.kind !== 'video' || !item.hash) return;
    const cut = item.cut = describe(item, at, decisionHash);
    if (cut.blocked) item.blocked = held(cut.state) ? 'Waiting for a new cut.' : 'The upload original was sent back. Replace it first.';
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
    item.status = { label:cut.label, tone:cut.state === 'working' ? 'hold' : cut.state === 'rejected' ? 'fail' : 'info' };
    item.receipt = cut.reason;
    item.verdict = cut.label + ' · ' + cut.reason;
    delete item.recommendation;
    delete item.ifSkipped;
  }
  return { record, unarchive, decorate, blocked, revision:()=>revision.get().n };
}
