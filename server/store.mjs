import { cutLedger } from './cuts.mjs';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import { copyFile, writeFile, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { checksum } from './media.mjs';
import { empty, requireValue } from './model.mjs';

const hash = (text) => createHash('sha256').update(text).digest('hex');
export function store(root, cards = []) {
  const files = join(root, 'blobs'),
    backups = join(root, 'backups');
  mkdirSync(files, { recursive: true });
  mkdirSync(backups, { recursive: true });
  const db = new DatabaseSync(join(root, 'desk.sqlite'));
  db.exec(
    'PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;' +
      'CREATE TABLE IF NOT EXISTS desk(id INTEGER PRIMARY KEY, rev INTEGER, body TEXT, previous TEXT);' +
      'CREATE TABLE IF NOT EXISTS copies(id TEXT PRIMARY KEY, created INTEGER, digest TEXT);',
  );
  db.prepare('INSERT OR IGNORE INTO desk VALUES(1,0,?,NULL)').run(JSON.stringify({
    ...empty(), brands: cards.filter(b=>Object.keys(b.handles).length).map(({id,name,handles})=>({id,name,accounts:handles}))
  }));
  const read = () => db.prepare('SELECT * FROM desk WHERE id=1').get();
  const list = () => db.prepare('SELECT id,created FROM copies ORDER BY created DESC').all();
  const guard = (row, rev) =>
    requireValue(String(row.rev) === rev, 'A newer save exists. Preserve your edits and reload.', 409);
  function commit(rev, operation) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = read();
      guard(row, rev);
      const state = JSON.parse(row.body);
      const result = operation(state, row);
      db.prepare('UPDATE desk SET rev=rev+1,body=?,previous=? WHERE id=1').run(
        JSON.stringify(state),
        row.body,
      );
      db.exec('COMMIT');
      return { rev: row.rev + 1, result };
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  async function backup(rev) {
    const row = read();
    guard(row, rev);
    const id = randomUUID(),
      dir = join(backups, id);
    mkdirSync(dir);
    for (const { hash: h } of JSON.parse(row.body).media) {
      const dest = join(dir, h);
      if (!existsSync(dest)) await copyFile(join(files, h), dest);
      requireValue((await checksum(dest)) === h, 'Media backup failed verification.', 409);
    }
    await writeFile(join(dir, 'workspace.json'), row.body, { flush: true });
    const digest = hash(row.body);
    requireValue(hash(await readFile(join(dir, 'workspace.json'))) === digest, 'Backup did not verify.', 409);
    guard(read(), rev);
    db.prepare('INSERT INTO copies VALUES(?,?,?)').run(id, Date.now(), digest);
    return { rev: row.rev, result: { id } };
  }
  async function recover(rev, id) {
    const row = read();
    guard(row, rev);
    let body = row.previous;
    if (id) {
      const copy = db.prepare('SELECT * FROM copies WHERE id=?').get(id);
      requireValue(copy, 'Backup not found.', 404);
      body = await readFile(join(backups, id, 'workspace.json'), 'utf8');
      requireValue(hash(body) === copy.digest, 'Backup integrity check failed.', 409);
    }
    requireValue(body, 'No previous save.', 409);
    const state = JSON.parse(body);
    for (const { hash: h } of state.media) {
      const dest = join(files, h);
      if (id) {
        const source = join(backups, id, h);
        requireValue((await checksum(source)) === h, 'Backup media failed verification.', 409);
        if (!existsSync(dest) || (await checksum(dest)) !== h) {
          const temp = join(files, randomUUID() + '.part');
          await copyFile(source, temp);
          requireValue((await checksum(temp)) === h, 'Media restore failed verification.', 409);
          await rename(temp, dest);
        }
      } else
        requireValue(
          existsSync(dest) && (await checksum(dest)) === h,
          'Previous media failed verification.',
          409,
        );
    }
    // Restored records retain historical notes only. Undo cannot resurrect consent.
    for (const d of state.drafts)
      for (const v of d.variants) {
        v.checked = false;
        v.decision = null;
      }
    return commit(rev, (s) => {
      for (const k of Object.keys(s)) delete s[k];
      Object.assign(s, state);
      return { restored: true };
    });
  }
  // Owner decisions live beside the workspace, never inside it. A workspace restore cannot erase
  // them and undoing one decision cannot touch another item.
  db.exec(
    'CREATE TABLE IF NOT EXISTS decisions(seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT UNIQUE NOT NULL,' +
      ' item TEXT NOT NULL, hash TEXT, action TEXT NOT NULL, note TEXT, seconds REAL, x REAL, y REAL,' +
      ' author TEXT, at INTEGER NOT NULL, revoked INTEGER);' +
      'CREATE INDEX IF NOT EXISTS decisions_item ON decisions(item, seq);',
  );
  if (!db.prepare("PRAGMA table_info(decisions)").all().some(c=>c.name==='packageHash')) db.exec('ALTER TABLE decisions ADD COLUMN packageHash TEXT');
  db.exec('CREATE TABLE IF NOT EXISTS local_channels(id TEXT PRIMARY KEY,label TEXT UNIQUE COLLATE NOCASE)');
  db.exec('CREATE TABLE IF NOT EXISTS archived_items(item TEXT PRIMARY KEY, at INTEGER NOT NULL, sha256 TEXT)');
  if (!db.prepare('PRAGMA table_info(archived_items)').all().some((c) => c.name === 'sha256'))
    db.exec('ALTER TABLE archived_items ADD COLUMN sha256 TEXT');
  const cuts = cutLedger(db);
  const archived = () =>
    new Map(db.prepare('SELECT item, sha256 FROM archived_items').all().map((r) => [r.item, r.sha256 ?? null]));
  const archive = (item, flag, at, video, sha256 = video?.hash ?? null) =>
    atomic(() => {
      if (flag) {
        db.prepare('INSERT OR REPLACE INTO archived_items(item, at, sha256) VALUES(?,?,?)').run(item, at, sha256 ?? null);
        if (video?.hash) cuts.record(video, 'archived', 'Hidden from the desk', 'owner', at);
      } else {
        db.prepare('DELETE FROM archived_items WHERE item=?').run(item);
        for (const alias of video?._legacyIds ?? []) db.prepare('DELETE FROM archived_items WHERE item=?').run(alias);
        if (video?.hash) cuts.unarchive(video, 'owner', at);
      }
      return { item, archived: !!flag, at };
    });
  const decisions = () => db.prepare('SELECT * FROM decisions ORDER BY seq').all();
  const latest = (item) =>
    db
      .prepare("SELECT * FROM decisions WHERE item=? AND action IN ('approve','fix','hold') ORDER BY seq DESC LIMIT 1")
      .get(item);
  function atomic(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  function decide(item, expected, input, video) {
    return atomic(() => {
      const seen = db.prepare('SELECT * FROM decisions WHERE key=?').get(input.key);
      if (seen) {
        requireValue(seen.item === item && seen.action === input.action, 'Key already used.', 409);
        return seen;
      }
      if (!['note', 'crop'].includes(input.action))
        requireValue(
          String(latest(item)?.seq ?? 0) === String(expected),
          'This item changed. Reload before deciding.',
          409,
        );
      const row = db
        .prepare(
          'INSERT INTO decisions(key,item,hash,action,note,seconds,x,y,author,at,packageHash) VALUES(?,?,?,?,?,?,?,?,?,?,?) RETURNING *',
        )
        .get(
          input.key,
          item,
          input.hash ?? null,
          input.action,
          input.note ?? null,
          input.seconds ?? null,
          input.x ?? null,
          input.y ?? null,
          input.author ?? null,
          input.at,
          input.packageHash ?? null,
        );
      if (video && video.hash === row.hash && ['approve','fix'].includes(row.action))
        cuts.record(video,row.action === 'approve' ? 'approved':'working',row.note,'owner',row.at);
      return row;
    });
  }
  // Revokes exactly one decision. The item returns to undecided; an older approval never revives.
  function revert(item, seq, at, video) {
    return atomic(() => {
      const current = latest(item);
      requireValue(current && String(current.seq) === String(seq), 'A newer decision exists for this item.', 409);
      requireValue(!current.revoked, 'Already undone.', 409);
      db.prepare('UPDATE decisions SET revoked=? WHERE seq=?').run(at, current.seq);
      if (video && current.action === 'approve' && current.hash === video.hash && video.cut?.state === 'approved')
        cuts.record(video,'ready','Ready to watch','owner',at);
      return { ...current, revoked: at };
    });
  }
  return {
    files,
    read,
    list,
    guard,
    commit,
    backup,
    recover,
    channels:()=>db.prepare('SELECT id,label,1 AS local,100 AS priority FROM local_channels').all(),
    addChannel:(id,label)=>db.prepare('INSERT OR IGNORE INTO local_channels VALUES(?,?)').run(id,label).changes,
    decisions,
    cuts,
    archived,
    archive,
    decide,
    revert,
    close: () => db.close(),
  };
}
