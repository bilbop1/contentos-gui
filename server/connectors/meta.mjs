// Desk side of the official Meta connector: the local vault, the safety interlocks and the
// audit trail. Out of the box it is disconnected and every call is a dry run that touches no
// network. A live post needs all of: a connected Page, an owner approval on the exact file, a
// clear gate, a matching destination, a timed arm, a typed phrase, a one-use confirmation from
// a preflight of the same payload and an idempotency key that has never been used.
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { userInfo } from 'node:os';
import { requireValue } from '../model.mjs';
import { formats } from '../../studio/rules.mjs';
import { metaGraph, GraphError, scrub, scopes, SCHEDULE_MIN, SCHEDULE_MAX, PHOTO_LIMIT } from './meta-graph.mjs';

const sha = (v) => createHash('sha256').update(v).digest('hex');
const clock = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' });
const stamp = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const fold = (s) => String(s ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
const needed = scopes.filter((s) => s !== 'pages_show_list');
const magic = { 'image/jpeg': [0xff, 0xd8, 0xff], 'image/png': [0x89, 0x50, 0x4e, 0x47] };
const win = process.platform === 'win32';
const run = (file, args, input) =>
  execFileSync(file, args, { input, windowsHide: true, encoding: 'utf8', timeout: 30000, stdio: ['pipe', 'pipe', 'ignore'] });

// Windows: sealed with DPAPI for the signed-in user, in a folder only that user can open.
// Elsewhere: owner-only file permissions, labeled as restricted rather than encrypted.
export function dpapi(op, b64) {
  const script =
    "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;" +
    '$d=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());' +
    '$o=[Security.Cryptography.ProtectedData]::' + op + '($d,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);' +
    '[Console]::Out.Write([Convert]::ToBase64String($o))';
  return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], b64).trim();
}
function vault(dir) {
  const folder = join(dir, 'secrets'),
    file = join(folder, 'meta-graph.json');
  let opened = null;
  function read() {
    if (!existsSync(file)) return null;
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8'));
      return raw?.version === 1 && raw.page?.id && raw.sealed ? raw : null;
    } catch {
      return null;
    }
  }
  function save(record, sealed) {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (win) {
      const who = (process.env.USERDOMAIN ? process.env.USERDOMAIN + '\\' : '') + userInfo().username;
      run('icacls.exe', [folder, '/inheritance:r', '/grant:r', who + ':(OI)(CI)F']);
    } else chmodSync(folder, 0o700);
    const plain = Buffer.from(JSON.stringify(sealed)).toString('base64');
    const body = { version: 1, protection: win ? 'dpapi' : 'owner-only-file', ...record, sealed: win ? dpapi('Protect', plain) : plain };
    const temp = file + '.' + randomBytes(6).toString('hex') + '.part';
    writeFileSync(temp, JSON.stringify(body), { mode: 0o600, flush: true });
    renameSync(temp, file);
    opened = sealed;
  }
  function open() {
    if (opened) return opened;
    const raw = read();
    requireValue(raw, 'No Page is connected.', 412);
    try {
      const plain = raw.protection === 'dpapi' ? dpapi('Unprotect', raw.sealed) : raw.sealed;
      opened = JSON.parse(Buffer.from(plain, 'base64').toString('utf8'));
    } catch {
      requireValue(false, 'The stored connection cannot be opened by this Windows user. Connect again.', 412);
    }
    return opened;
  }
  function update(patch) {
    const raw = read();
    if (!raw) return;
    const temp = file + '.' + randomBytes(6).toString('hex') + '.part';
    writeFileSync(temp, JSON.stringify({ ...raw, ...patch }), { mode: 0o600, flush: true });
    renameSync(temp, file);
  }
  function wipe() {
    opened = null;
    if (!existsSync(file)) return;
    writeFileSync(file, '{}');
    rmSync(file, { force: true });
  }
  return { read, save, open, update, wipe };
}

// A pinned ID takes precedence over display names, including during a rename.
export function matchesPage(post, page, aliases = {}) {
  if (!page?.id) return false;
  if (post?.pageId != null) return post.pageId === page.id;
  const name = fold(post?.account);
  if (!name) return false;
  const ids = Object.entries(aliases).filter(([alias]) => fold(alias) === name);
  return ids.length ? ids.length === 1 && ids[0][1] === page.id : name === fold(page.name);
}

export function metaConnector({
  dir,
  items,
  events,
  media,
  now = Date.now,
  baseUrl = process.env.CONTENTOS_META_GRAPH_URL,
  version = process.env.CONTENTOS_META_GRAPH_VERSION,
  fetch,
  armMinutes = 30,
}) {
  const graph = metaGraph({ baseUrl, version: version || undefined, fetch });
  const safe = vault(dir);
  const aliasFile = join(dir,'meta-page-aliases.json');
  const aliases = existsSync(aliasFile) ? JSON.parse(readFileSync(aliasFile,'utf8').replace(/^\uFEFF/,'')) : {};
  requireValue(aliases && typeof aliases === 'object' && !Array.isArray(aliases) &&
    Object.entries(aliases).every(([name,id]) => fold(name) && typeof id === 'string' && /^\d+$/.test(id)),
    'Check the saved Page aliases.');
  const known = new Set(); // every credential this process has seen, for scrubbing and the leak check
  const clean = (text) => scrub(text, [...known]);
  const confirms = new Map();
  let armedUntil = 0;

  const db = new DatabaseSync(join(dir, 'connectors.sqlite'));
  db.exec(
    'PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;' +
      'CREATE TABLE IF NOT EXISTS meta_audit(seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL,' +
      ' mode TEXT, outcome TEXT NOT NULL, status INTEGER, item TEXT, hash TEXT, page TEXT, key TEXT, detail TEXT);' +
      'CREATE TABLE IF NOT EXISTS meta_publish(key TEXT PRIMARY KEY, item TEXT NOT NULL, hash TEXT NOT NULL, page TEXT NOT NULL,' +
      ' page_name TEXT, state TEXT NOT NULL, format TEXT, post_id TEXT, photo_id TEXT, comment_id TEXT, comment_state TEXT,' +
      ' comment_error TEXT, scheduled INTEGER, started INTEGER NOT NULL, finished INTEGER, error TEXT);',
  );
  function record(kind, outcome, { mode = null, status = null, item = null, hash = null, page = null, key = null, ...detail } = {}) {
    db.prepare('INSERT INTO meta_audit(at,kind,mode,outcome,status,item,hash,page,key,detail) VALUES(?,?,?,?,?,?,?,?,?,?)').run(
      now(), kind, mode, outcome, status, item, hash, page, key, clean(JSON.stringify(detail)),
    );
  }
  const trail = (limit = 50) =>
    db
      .prepare('SELECT * FROM meta_audit ORDER BY seq DESC LIMIT ?')
      .all(Math.max(1, Math.min(200, Number(limit) || 50)))
      .map((r) => ({ ...r, detail: JSON.parse(r.detail || '{}') }));
  const row = (key) => db.prepare('SELECT * FROM meta_publish WHERE key=?').get(key);
  const receipt = (r) => ({
    key: r.key,
    state: r.state,
    item: r.item,
    hash: r.hash,
    page: { id: r.page, name: r.page_name },
    format: r.format,
    postId: r.post_id,
    photoId: r.photo_id,
    commentId: r.comment_id,
    comment: r.comment_state,
    commentError: r.comment_error,
    scheduledFor: r.scheduled,
    at: r.finished ?? r.started,
  });

  db.exec('CREATE TABLE IF NOT EXISTS page_preferences(id INTEGER PRIMARY KEY, mode TEXT)');
  db.exec(`CREATE TABLE IF NOT EXISTS page_optin(page TEXT PRIMARY KEY, mode TEXT, stamp TEXT);
    CREATE TABLE IF NOT EXISTS due_comments(key TEXT PRIMARY KEY, body TEXT NOT NULL);
    UPDATE meta_publish SET comment_state='uncertain' WHERE comment_state='sending';`);
  const preference = () => db.prepare('SELECT mode FROM page_preferences WHERE id=1').get()?.mode || 'draft';
  function setMode(input) {
    requireValue(['schedule','draft','instant'].includes(input.mode),'Choose what happens on approval.');
    const c=safe.read();
    if (input.unlock != null) requireValue(c && input.page===c.page.id && input.unlock==='meta unlocked','Type meta unlocked for this Page.',403);
    db.prepare('DELETE FROM page_optin').run();
    if (input.unlock) db.prepare('INSERT INTO page_optin VALUES (?,?,?)').run(c.page.id,input.mode,randomBytes(12).toString('hex'));
    db.prepare('INSERT OR REPLACE INTO page_preferences VALUES (1,?)').run(input.mode);
    armedUntil=0;
    return [status()];
  }
  const armed = () => armedUntil > now();
  function status() {
    const c = safe.read();
    const live = !!c && armed();
    return {
      connector: 'meta-graph', afterApproval:preference(), unlocked:!!optIn(c),
      state: c ? 'connected' : 'disconnected',
      label: !c ? 'Disconnected · Dry-run ready' : session() ? 'Connected · '+({schedule:'Auto-schedule',draft:'Save drafts',instant:'Instant publish'})[preference()] : live ? 'Connected · Live armed until ' + clock.format(armedUntil) + ' CT' : 'Connected · Dry run',
      mode: live ? 'live_armed' : 'dry_run',
      live: { armed: live, until: live ? armedUntil : null, minutes: armMinutes },
      api: { host: graph.host, version: graph.version, mock: graph.mock },
      app: c ? { id: c.appId } : null,
      page: c ? { id: c.page.id, name: c.page.name } : null,
      // Never the credential itself, a prefix or a length.
      credential: c
        ? {
            stored: true,
            masked: '••••••••••••',
            protection: c.protection,
            expires: c.expiresAt ? stamp.format(c.expiresAt) + ' CT' : 'never',
            valid: c.valid ?? null,
            checkedAt: c.checkedAt ?? null,
            scopes: c.scopes ?? [],
            connectedAt: c.connectedAt,
          }
        : { stored: false },
      phrases: c ? { arm: 'ARM ' + c.page.name, publish: 'PUBLISH ' + c.page.name } : null,
      instagram: 'scaffold',
      guide: 'https://developers.facebook.com/apps/',
    };
  }

  const graphFailure = (e, what) => {
    if (!(e instanceof GraphError)) throw e;
    const message = clean(e.message);
    requireValue(false, e.definite ? 'Meta refused ' + what + ': ' + message : 'Could not reach Meta for ' + what + '. ' + message, e.definite ? 422 : 502);
  };

  async function connect(input) {
    const text = (v) => (typeof v === 'string' ? v.trim() : '');
    const appId = text(input.appId),
      appSecret = text(input.appSecret),
      userToken = text(input.userToken),
      pageId = text(input.pageId);
    requireValue(/^\d{5,20}$/.test(appId), 'Check the App ID. It is digits only.');
    requireValue(/^\S{8,200}$/.test(appSecret), 'Check the App Secret.');
    requireValue(/^\S{20,2000}$/.test(userToken), 'Check the user access token from the Graph API Explorer.');
    requireValue(!pageId || /^\d{3,32}$/.test(pageId), 'Check the Page ID.');
    // Values from a failed attempt are forgotten afterwards, so a typo can never poison the leak check.
    const earlier = [...known];
    let stored = false;
    known.add(appSecret).add(userToken);
    try {
      const { long } = await graph.exchange({ appId, appSecret, userToken });
      known.add(long);
      const pages = await graph.pages(long);
      for (const p of pages) known.add(p.credential);
      requireValue(pages.length, 'This login manages no Page the app can see. Tick the Page when Facebook asks.');
      const page = pageId ? pages.find((p) => p.id === pageId) : pages.length === 1 ? pages[0] : null;
      if (!page) {
        record('connect', 'refused', { status: 409, reason: 'choose page', pages: pages.length });
        return [{ error: pageId ? 'That Page is not in this login. Choose one below.' : 'Choose which Page to connect.', pages: pages.map(({ id, name }) => ({ id, name })) }, 409];
      }
      const info = await graph.debug({ appId, appSecret, credential: page.credential });
      requireValue(info.valid && (!info.profile || String(info.profile) === page.id), 'Meta did not confirm a valid Page credential.');
      const missing = needed.filter((s) => !info.scopes.includes(s));
      requireValue(!missing.length, 'Missing permission' + (missing.length > 1 ? 's' : '') + ': ' + missing.join(', ') + '. Add them in the Graph API Explorer and generate a new token.');
      armedUntil = 0;
      confirms.clear();
      safe.save(
        { appId, page: { id: page.id, name: page.name }, connectedAt: now(), checkedAt: now(), valid: true, expiresAt: info.expiresAt, scopes: info.scopes },
        { appSecret, pageToken: page.credential },
      );
      record('connect', 'ok', { status: 200, page: page.id, name: page.name, permanent: !info.expiresAt });
      stored = true;
      return [status()];
    } catch (e) {
      if (e instanceof GraphError) record('connect', e.definite ? 'refused' : 'failed', { status: e.definite ? 422 : 502, error: e.message, code: e.code, subcode: e.subcode, trace: e.trace });
      graphFailure(e, 'the connection');
    } finally {
      if (!stored) {
        known.clear();
        for (const value of earlier) known.add(value);
      }
    }
  }

  async function verify() {
    const c = safe.read();
    requireValue(c, 'No Page is connected.', 412);
    const s = safe.open();
    known.add(s.appSecret).add(s.pageToken);
    try {
      const info = await graph.debug({ appId: c.appId, appSecret: s.appSecret, credential: s.pageToken });
      const page = info.valid ? await graph.page({ pageId: c.page.id, credential: s.pageToken }) : c.page;
      const missing = needed.filter((x) => !info.scopes.includes(x));
      const ok = info.valid && !missing.length && page.id === c.page.id;
      safe.update({ checkedAt: now(), valid: ok, expiresAt: info.expiresAt, scopes: info.scopes, page: { id: c.page.id, name: page.name || c.page.name } });
      if (!ok) armedUntil = 0;
      record('verify', ok ? 'ok' : 'failed', { status: 200, page: c.page.id, valid: info.valid, missing });
      return [{ ...status(), health: { ok, valid: info.valid, missing, expires: info.expiresAt ? stamp.format(info.expiresAt) + ' CT' : 'never' } }];
    } catch (e) {
      if (e instanceof GraphError) {
        if (e.definite) {
          safe.update({ checkedAt: now(), valid: false });
          armedUntil = 0;
        }
        record('verify', 'failed', { status: e.definite ? 200 : 502, page: c.page.id, error: e.message, code: e.code, trace: e.trace });
        if (e.definite) return [{ ...status(), health: { ok: false, valid: false, error: clean(e.message) } }];
      }
      graphFailure(e, 'the health check');
    }
  }

  function disconnect() {
    const c = safe.read();
    db.prepare('DELETE FROM page_optin').run();
    safe.wipe();
    armedUntil = 0;
    confirms.clear();
    record('disconnect', 'ok', { status: 200, page: c?.page.id ?? null, had: !!c });
    return [status()];
  }

  function arm(input) {
    const c = safe.read();
    if (input.armed === false) {
      armedUntil = 0;
      record('arm', 'ok', { status: 200, page: c?.page.id ?? null, armed: false });
      return [status()];
    }
    requireValue(c, 'No Page is connected. Publishing stays in dry run.', 412);
    requireValue(c.valid !== false, 'The stored connection failed its last health check. Verify it first.', 412);
    if (input.confirmPhrase !== 'ARM ' + c.page.name) {
      record('arm', 'refused', { status: 403, page: c.page.id });
      requireValue(false, 'Type the arm phrase exactly: ARM ' + c.page.name, 403);
    }
    armedUntil = now() + armMinutes * 60000;
    record('arm', 'ok', { status: 200, page: c.page.id, armed: true, until: armedUntil });
    return [status()];
  }

  // Reads the item, its decision and its bytes and lists every interlock. Never touches the network.
  async function inspect(input) {
    requireValue(typeof input.item === 'string' && input.item, 'Name the item.', 400);
    const item = (await items()).find((i) => i.id === input.item);
    requireValue(item, 'No such item.', 404);
    const c = safe.read();
    const post = item.post;
    const format = post?.format === 'text' ? 'text' : 'photo';
    const caption = post?.copy ?? '';
    const comment = post?.comment ?? null;
    const link = format === 'text' ? (post?.link ?? null) : null;
    const checks = [];
    const check = (id, ok, note, status = 422) => checks.push({ id, ok, note, status: ok ? undefined : status });

    check('platform', item.source === 'artifact' && post?.platform === 'facebook', post?.platform === 'facebook' ? 'Facebook Page post' : 'This item is not a Facebook Page post.');
    const failed = (post?.gate ?? []).filter((g) => ['fail','hold'].includes(g.tone));
    const gateBlocked = !!item.blocked || failed.length > 0;
    check('gate', !gateBlocked, gateBlocked ? (item.blocked ?? 'A check is failing: ' + failed[0].rule + '.') : 'Every check passes', 409);
    const latest = events().filter((e) => e.item === item.id && ['approve', 'fix', 'hold'].includes(e.action)).at(-1);
    const approved = !!latest && !latest.revoked && latest.action === 'approve' && !!item.hash && latest.hash === item.hash && item.package?.ready && latest.packageHash === item.package.signature;
    check(
      'approval',
      approved,
      approved
        ? 'Approved by ' + (latest.author ?? 'the owner') + ' on this exact file'
        : latest && !latest.revoked && latest.action === 'approve'
          ? 'The approval is for a different file. Approve this version.'
          : "You haven't approved this one yet.",
      latest?.hash && latest.hash!==item.hash && latest.action==='approve' ? 409 : 403,
    );

    let bytes = null;
    if (format === 'photo') {
      let problem = null,
        status = 422;
      const sig = magic[item.type];
      if (!sig) problem = item.kind === 'video' ? 'Video publishing is not wired yet. Photos and text only.' : 'Meta takes JPEG or PNG here.';
      else {
        try {
          const f = await media(item.hash);
          const st = await stat(f.file);
          if (st.size > PHOTO_LIMIT) problem = 'Photo is over the 10 MB limit.';
          else {
            bytes = await readFile(f.file);
            if (sha(bytes) !== item.hash) [problem, status] = ['The file changed since you last saw it. Reload and review it again.', 409];
            else if (!sig.every((b, n) => bytes[n] === b)) problem = 'File content is not a real ' + (item.type === 'image/png' ? 'PNG' : 'JPEG') + '.';
          }
        } catch {
          [problem, status] = ['File missing or changed. Reload and review it again.', 409];
        }
      }
      if (problem) bytes = null;
      check('media', !problem, problem ?? 'The file on this PC is intact', status);
    }
    const limit = formats.page.limit;
    check(
      'copy',
      !!caption.trim() && caption.length <= limit && (comment?.length ?? 0) <= formats.page.comment && (!link || /^https:\/\/\S+$/.test(link)),
      !caption.trim() ? 'Caption not written yet.' : caption.length > limit ? 'Caption is over ' + limit + ' characters.' : 'Caption' + (comment ? ' and first comment' : '') + ' ready',
    );
    let scheduleAt = null;
    if (input.scheduleAt != null) {
      const t = typeof input.scheduleAt === 'number' ? input.scheduleAt : Date.parse(input.scheduleAt);
      const ok = Number.isFinite(t) && t - now() >= SCHEDULE_MIN && t - now() <= SCHEDULE_MAX;
      if (ok) scheduleAt = t;
      check('schedule', ok, ok ? 'Scheduled for ' + stamp.format(t) + ' CT' : 'Meta schedules between 10 minutes and 30 days ahead.');
    }
    const match = matchesPage(post,c?.page,aliases);
    const blockers = [];
    if (!c) blockers.push('No Page is connected.');
    else {
      if (!match) blockers.push('This post is addressed to ' + (post?.account ?? 'no account') + ' but the connected Page is ' + c.page.name + '.');
      if (!armed()) blockers.push('Live publishing is not armed.');
    }
    const ready = checks.every((x) => x.ok);
    const key = c && item.hash ? sha(item.hash + c.page.id) : null;
    const digest = sha(JSON.stringify([item.id, item.hash, c?.page.id ?? null, format, caption, comment, link, scheduleAt]));
    const timing = scheduleAt == null ? { published: true } : { published: false, scheduled_publish_time: Math.round(scheduleAt / 1000) };
    const target = c ? c.page.id : '{page_id}';
    const payload = {
      method: 'POST',
      host: graph.host,
      version: graph.version,
      path: '/' + target + (format === 'photo' ? '/photos' : '/feed'),
      fields: format === 'photo' ? { caption, ...timing } : { message: caption, ...(link ? { link } : {}), ...timing },
      file: format === 'photo' ? { field: 'source', sha256: item.hash, bytes: bytes?.length ?? null, type: item.type } : null,
      // The Graph API can post a first comment as the Page. It cannot pin one.
      then: comment ? { method: 'POST', path: '/{post_id}/comments', fields: { message: comment }, afterPublication: scheduleAt != null ? true : undefined } : null,
    };
    return { item, c, format, caption, comment, link, scheduleAt, bytes, checks, ready, gateBlocked, approved, match, blockers, key, digest, payload };
  }
  const view = (p) => ({
    mode: 'dry_run',
    delivered: false,
    network: 'none',
    item: p.item.id,
    title: p.item.title,
    state: p.c ? 'connected' : 'disconnected',
    ready: p.ready,
    gateBlocked: p.gateBlocked,
    approved: p.approved,
    checks: p.checks.map(({ id, ok, note }) => ({ id, ok, note })),
    live: { ready: p.ready && !p.blockers.length, blockers: p.blockers },
    payload: p.payload,
    idempotencyKey: p.key,
  });
  const about = (p) => ({ item: p.item.id, hash: p.item.hash ?? null, page: p.c?.page.id ?? null, key: p.key });

  async function preflight(input) {
    const p = await inspect(input);
    const out = view(p);
    out.confirm = null;
    if (p.ready && p.c && p.match) {
      for (const [k, v] of confirms) if (v.expires <= now()) confirms.delete(k);
      const once = randomBytes(18).toString('hex');
      confirms.set(once, { digest: p.digest, expires: now() + 10 * 60000 });
      out.confirm = { phrase: 'PUBLISH ' + p.c.page.name, confirmToken: once, expires: now() + 10 * 60000 };
    }
    record('preflight', p.ready ? 'ok' : 'refused', { mode: 'dry_run', status: 200, ...about(p), failed: p.checks.filter((x) => !x.ok).map((x) => x.id) });
    return [out];
  }

  async function publish(input, automatic) {
    const mode = input.mode ?? 'dry_run';
    requireValue(['dry_run', 'live'].includes(mode), 'Mode is dry_run or live.', 400);
    const p = await inspect(input);
    const refuse = (message, status, extra) => {
      record('publish', 'refused', { mode, status, ...about(p), reason: message });
      return [{ error: message, mode, delivered: false, ...extra }, status];
    };
    // Gate, approval and content hold in every mode. A held or unapproved item never gets a payload here.
    const bad = p.checks.find((x) => !x.ok);
    if (bad) return refuse(bad.note, bad.status);
    if (mode === 'dry_run') {
      record('publish', 'ok', { mode, status: 200, ...about(p) });
      return [view(p)];
    }
    if (!p.c) return refuse('No Page is connected. Publishing stays in dry run.', 412);
    if (p.c.valid === false) return refuse('The saved Facebook connection failed its last check. Test it first.', 412);
    if ((!automatic || automatic.mode==='instant') && !armed()) return refuse('Live publishing is not armed.', 412);
    if (!p.match) return refuse(p.blockers[0], 409);
    if (typeof input.idempotencyKey !== 'string' || input.idempotencyKey !== p.key) return refuse('Run the check for this post and Page again, then send the key it gives you.', 400);
    if (automatic) {
      if (!automatic.plan || automatic.plan!==session() || automatic.mode!==preference() || automatic.account!==p.c.page.id ||
          p.item.decision?.seq!==automatic.seq || (automatic.mode==='schedule' && p.scheduleAt==null)) return refuse('Check the Page and approval again.',409);
    } else {
      if (input.confirmPhrase !== 'PUBLISH ' + p.c.page.name) return refuse('Type the publish phrase exactly: PUBLISH ' + p.c.page.name, 403);
      const pending = typeof input.confirmToken === 'string' ? confirms.get(input.confirmToken) : null;
      if (pending) confirms.delete(input.confirmToken);
      if (!pending || pending.expires <= now() || pending.digest !== p.digest)
        return refuse('That confirmation expired or the post changed. Run the check again.', 403);
    }
    const draft = automatic?.mode === 'draft';
    const s = safe.open();
    known.add(s.appSecret).add(s.pageToken);
    const before = row(p.key);
    const retryComment = before?.state === 'published' && before.comment_state === 'failed' && !!before.post_id && !!p.comment && p.scheduleAt == null;
    if (before && !retryComment)
      return refuse(
        before.state === 'published'
          ? 'Already published to this Page. Nothing was sent again.'
          : 'An earlier attempt is in flight or has an unknown outcome. Check the Page before anything else. Nothing was sent again.',
        409,
        { duplicate: true, receipt: receipt(before) },
      );
    let out;
    if (retryComment) out = { postId: before.post_id, photoId: before.photo_id };
    else {
      try {
        db.prepare('INSERT INTO meta_publish(key,item,hash,page,page_name,state,format,scheduled,started) VALUES(?,?,?,?,?,?,?,?,?)').run(
          p.key, p.item.id, p.item.hash, p.c.page.id, p.c.page.name, 'started', p.format, p.scheduleAt, now(),
        );
      } catch {
        return refuse('This post is already being published.', 409, { duplicate: true });
      }
      try {
        out =
          p.format === 'text'
            ? await graph.feed({ pageId: p.c.page.id, credential: s.pageToken, message: p.caption, link: p.link, draft, scheduleAt: p.scheduleAt })
            : await graph.photo({
                pageId: p.c.page.id,
                credential: s.pageToken,
                bytes: p.bytes,
                type: p.item.type,
                name: 'photo.' + (p.item.type === 'image/png' ? 'png' : 'jpg'),
                caption: p.caption, draft,
                scheduleAt: p.scheduleAt,
              });
        if (!out.postId && !out.photoId) throw new GraphError('Meta returned no post ID.');
      } catch (e) {
        if (!(e instanceof GraphError)) {
          db.prepare('UPDATE meta_publish SET state=?,error=?,finished=? WHERE key=?').run('uncertain', 'internal error', now(), p.key);
          throw e;
        }
        const error = { error: e.message, code: e.code, subcode: e.subcode, trace: e.trace, http: e.status };
        if (e.definite) {
          // Meta answered and refused, so nothing exists. The key is free for a corrected retry.
          db.prepare('DELETE FROM meta_publish WHERE key=?').run(p.key);
          record('publish', 'failed', { mode, status: 502, ...about(p), ...error });
          return [{ error: 'Meta refused the post: ' + clean(e.message), mode, delivered: false, code: e.code ?? null }, 502];
        }
        db.prepare('UPDATE meta_publish SET state=?,error=?,finished=? WHERE key=?').run('uncertain', clean(e.message), now(), p.key);
        record('publish', 'uncertain', { mode, status: 502, ...about(p), ...error });
        return [{ error: 'No clear answer from Meta. The post may or may not exist. Check the Page before anything else.', mode, delivered: null, uncertain: true, idempotencyKey: p.key }, 502];
      }
      const due = !draft && p.scheduleAt!=null && !!p.comment;
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('UPDATE meta_publish SET state=?,post_id=?,photo_id=?,finished=?,comment_state=? WHERE key=?')
          .run(draft ? 'draft' : 'published',out.postId,out.photoId,now(),due?'pending_due':null,p.key);
        if (due) db.prepare('INSERT INTO due_comments VALUES (?,?)').run(p.key,p.comment);
        db.exec('COMMIT');
      } catch (e) {db.exec('ROLLBACK');throw e;}
    }
    let commentState = null,
      commentId = null,
      commentError = null;
    if (p.comment) {
      if (p.scheduleAt != null) commentState = 'pending_due';
      else if (draft || !out.postId) commentState = 'skipped';
      else
        try {
          ({ commentId } = await graph.comment({ postId: out.postId, credential: s.pageToken, message: p.comment }));
          commentState = commentId ? 'posted' : 'uncertain';
        } catch (e) {
          if (!(e instanceof GraphError)) throw e;
          commentState = e.definite ? 'failed' : 'uncertain';
          commentError = clean(e.message);
        }
      db.prepare('UPDATE meta_publish SET comment_id=?,comment_state=?,comment_error=?,finished=? WHERE key=?').run(commentId, commentState, commentError, now(), p.key);
    }
    const done = receipt(row(p.key));
    record('publish', commentState === 'failed' || commentState === 'uncertain' ? 'partial' : 'ok', {
      mode,
      status: 200,
      ...about(p),
      postId: done.postId,
      photoId: done.photoId,
      commentId: done.commentId,
      comment: done.comment,
      commentError,
      scheduledFor: done.scheduledFor,
      commentRetry: retryComment || undefined,
    });
    return [{ mode: draft ? 'draft':'live', delivered: true, network: graph.host, receipt: done }];
  }

  function optIn(c) {
    return c && db.prepare('SELECT * FROM page_optin WHERE page=? AND mode=?').get(c.page.id,preference());
  }
  function targets(item) {
    const c = safe.read();
    return matchesPage(item.post,c?.page,aliases)
      ? [{platform:'page',account:c.page.id,mode:preference(),enabled:!!session()}] : [];
  }
  function session() {
    const choice=optIn(safe.read());
    if (!choice || (choice.mode==='instant' && !armed())) return '';
    return choice.mode+'-'+choice.stamp+(choice.mode==='instant'?'-'+armedUntil:'');
  }
  function plan(item) {
    if (item.post?.platform!=='facebook' || item.kind==='video' || !item.package?.ready || !session()) return;
    const [target]=targets(item);
    if (!target?.enabled) return;
    item.plan=session();
    const label={schedule:'Approve & schedule',instant:'Approve & publish',draft:'Approve & save draft'}[target.mode];
    if (item.owner) {
      item.receipt=target.mode==='schedule' ? 'Facebook will post this at least 15 minutes from now.' :
        target.mode==='instant' ? 'Facebook will post this after the five-second undo window.' : 'This stays unpublished on Facebook.';
      item.verdict=item.receipt;
      item.recommendation={action:'approve',label,why:item.receipt};
    }
  }
  async function afterApproval(item,target) {
    if (!target.enabled || item.plan!==session() || target.mode!==preference()) return {state:'locked'};
    let slot=null;
    if (target.mode==='schedule') {
      const step=15*60000;
      slot=Math.ceil((now()+step)/60000)*60000;
      const occupied=db.prepare("SELECT scheduled FROM meta_publish WHERE page=? AND state!='cancelled' AND scheduled IS NOT NULL").all(target.account);
      while (occupied.some(r=>Math.abs(r.scheduled-slot)<step)) slot+=step;
    }
    const [out] = await publish({item:item.id,mode:'live',scheduleAt:slot,idempotencyKey:sha(item.hash+target.account)},
      {...target,seq:item.decision.seq,plan:item.plan});
    if (!out.delivered) return {state:out.uncertain || out.duplicate ? 'check':'failed'};
    const id=out.receipt.postId || out.receipt.photoId;
    return {state:slot?'scheduled':target.mode==='draft'?'saved':'posted',id,slot};
  }
  async function cancel(entry) {
    const c=safe.read();
    const target=db.prepare("SELECT * FROM meta_publish WHERE page=? AND scheduled=? AND state='published' AND coalesce(post_id,photo_id)=?").get(entry.account,entry.slot,entry.receipt);
    requireValue(target && target.scheduled>now()+60000 && c?.page.id===target.page,'Check the scheduled post on Facebook.',409);
    try {
      const credential=safe.open().pageToken;
      const story=target.post_id || await graph.story(target.photo_id,credential,target.page);
      await graph.cancel(story,credential,entry.slot);
    }
    catch {requireValue(false,'Could not confirm cancellation. Check the schedule on Facebook.',409);}
    db.prepare("UPDATE meta_publish SET state='cancelled',comment_state='cancelled' WHERE key=?").run(target.key);
    db.prepare('DELETE FROM due_comments WHERE key=?').run(target.key);
  }

  let commentRevision=0;
  function commentStatus(page,receipt,slot) {
    return db.prepare('SELECT comment_state FROM meta_publish WHERE page=? AND scheduled=? AND coalesce(post_id,photo_id)=?')
      .get(page,slot,receipt)?.comment_state;
  }
  async function dueComments() {
    const page=safe.read()?.page.id;
    if (!page) return;
    const next=db.prepare(`SELECT m.*,d.body FROM meta_publish m JOIN due_comments d ON m.key=d.key
      WHERE m.page=? AND m.state='published' AND m.comment_state='pending_due' AND m.scheduled<=?
      ORDER BY m.finished,m.scheduled LIMIT 8`).all(page,now());
    for (const job of next) {
      const c=safe.read();
      if (!c || c.valid===false || c.page.id!==job.page) continue;
      const credential=safe.open().pageToken;
      const postId=job.post_id || await graph.story(job.photo_id,credential,job.page).catch(()=>null);
      // A scheduled time alone does not prove the post is public. Rotate delayed rows.
      if (!postId || !await graph.visible(postId,credential).catch(()=>false)) {
        db.prepare("UPDATE meta_publish SET finished=? WHERE key=? AND comment_state='pending_due'").run(now(),job.key);
        continue;
      }
      if (safe.read()?.page.id!==job.page) continue;
      if (!db.prepare("UPDATE meta_publish SET comment_state='sending' WHERE key=? AND state='published' AND comment_state='pending_due'").run(job.key).changes) continue;
      let state='uncertain', id=null;
      try {
        const sent=await graph.comment({postId,credential,message:job.body});
        if (sent.commentId && /^[0-9_]+$/.test(sent.commentId)) {id=sent.commentId;state='posted';}
      } catch(e) { if(e.definite) state='failed'; }
      db.prepare('UPDATE meta_publish SET comment_state=?,comment_id=?,comment_error=? WHERE key=?')
        .run(state,id,id?null:'Check the first comment on Facebook.',job.key);
      if (id) db.prepare('DELETE FROM due_comments WHERE key=?').run(job.key);
      commentRevision++;
      record('comment',state,{item:job.item,key:job.key,page:job.page,commentId:id});
    }
  }
  async function handle(method, action, input) {
    let out;
    if (method === 'GET' || method === 'HEAD') {
      if (action === 'status') out = [status()];
      else if (action === 'audit') out = [{ rows: trail() }];
      else requireValue(false, 'Unknown route.', 404);
    } else {
      requireValue(method === 'POST', 'Unknown route.', 404);
      requireValue(input && typeof input === 'object' && !Array.isArray(input), 'Expected input.', 400);
      const routes = { preflight, publish, connect, verify, disconnect, arm, mode:setMode };
      requireValue(Object.hasOwn(routes, action), 'Unknown route.', 404);
      out = await routes[action](input);
    }
    // Last line of defense: no answer may ever carry a credential this process has seen.
    const text = JSON.stringify(out[0]);
    for (const value of known) requireValue(value.length < 16 || !text.includes(value), 'Blocked an answer that held a credential.', 500);
    return out;
  }
  return { handle, status, dueComments, commentStatus, revision:()=>commentRevision, session, plan, targets, afterApproval, cancel, close: () => db.close() };
}
