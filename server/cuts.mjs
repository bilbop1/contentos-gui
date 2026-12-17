import { requireValue } from './model.mjs';
import { clean } from './voice.mjs';

const labels = { ready:'Ready to watch', working:'Being fixed', rejected:'Sent back', approved:'Approved', posted:'Posted' };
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
    CREATE INDEX IF NOT EXISTS cut_master ON cut_events(itemId,master);`);
  const last = db.prepare('SELECT * FROM cut_events WHERE itemId=? AND sha256=? ORDER BY seq DESC LIMIT 1');
  const history = db.prepare('SELECT * FROM cut_events WHERE itemId=? ORDER BY seq DESC');
  const insert = db.prepare('INSERT INTO cut_events VALUES(NULL,?,?,?,?,?,?,?,?) RETURNING *');
  const revision = db.prepare('SELECT coalesce(max(seq),0) AS n FROM cut_events');
  const stop = db.prepare(`SELECT 1 FROM cut_events WHERE itemId=? AND (sha256=? OR master=?)
    AND state IN ('working','rejected') LIMIT 1`);
  const blocked = (id, hash) => !!hash && !!stop.get(id,hash,hash);
  function record(item, state, reason, updatedBy, at, activeWorker = null) {
    requireValue(typeof state === 'string' && Object.hasOwn(labels,state) && ['owner','lead','verifier'].includes(updatedBy),'Check the status and who changed it.');
    const id = item.id, hash = item.hash, master = item.master?.hash ?? null;
    requireValue(typeof id === 'string' && /^[a-f0-9]{64}$/.test(hash),'Check the video file.');
    const prev = last.get(id,hash);
    requireValue(held(state) || !blocked(id,hash),'This cut needs a new file before it can go back for review.',409);
    requireValue(!prev || prev.state !== 'posted' || state === 'posted' || held(state),'This cut was already posted.',409);
    const text = plain(reason, state === 'working' ? 'Changes requested' : labels[state]);
    const worker = state === 'working' ? plain(activeWorker,null)?.slice(0,60) ?? null : null;
    if (prev?.state === state && prev.reason === text && prev.activeWorker === worker && prev.master === master) return prev;
    return insert.get(id,hash,master,state,text,at,updatedBy,worker);
  }
  function describe(item, at, decisionHash) {
    const prev = last.get(item.id,item.hash);
    // Descriptive copy can lag behind a new file. Only an actual fix request,
    // upstream note or explicit state change may permanently block its bytes.
    if (!prev && !blocked(item.id,item.hash)) {
      const act = decisionHash === item.hash ? item.decision?.action : null;
      const initial = act === 'fix' ? 'working' : act === 'approve' ? 'approved' : 'ready';
      record(item,initial,act && item.decision?.note,initial === 'ready' ? 'verifier':'owner',item.decision?.at ?? at);
    }
    const rows = history.all(item.id);
    const current = rows.find(r=>r.sha256 === item.hash) ?? rows.find(r=>r.master === item.hash);
    const rejected = rows.some(r=>r.sha256 === item.hash && r.state === 'rejected');
    const state = blocked(item.id,item.hash) && !held(current.state) ? 'rejected' : current.state;
    return { ...current, sha256:item.hash, state, label:labels[state], rejected,
      blocked:blocked(item.id,item.hash) || blocked(item.id,item.master?.hash),
      history:rows.map(r=>({...r,label:labels[r.state]})) };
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
    if (held(cut.state) && item.decision?.action === 'approve') item.decision = null;
    item.owner = false;
    item.status = { label:cut.label, tone:cut.state === 'working' ? 'hold' : cut.state === 'rejected' ? 'fail' : 'info' };
    item.receipt = cut.reason;
    item.verdict = cut.label + ' · ' + cut.reason;
    delete item.recommendation;
    delete item.ifSkipped;
  }
  return { record, decorate, blocked, revision:()=>revision.get().n };
}
