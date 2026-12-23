const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { once } = require('node:events');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { createDesk } = require('../server/index.mjs');
const { loadConfig } = require('../server/config.mjs');
const { connectors } = require('../server/connectors.mjs');
const { metaConnector, matchesPage } = require('../server/connectors/meta.mjs');
const { fields, metaGraph, resolveBase, resolveVersion, scrub } = require('../server/connectors/meta-graph.mjs');

test('Page renames respect exact IDs and private aliases, including explicit conflicts', () => {
  const page = {name:'Old Page',id:'12345'}, aliases = {'New Brand':'12345'};
  const match = (account,pageId) => matchesPage({account,pageId},page,aliases);
  assert.equal(match(' Old  PAGE '),true);
  assert.equal(match('new brand'),true);
  assert.equal(match('Different','12345'),true);
  assert.equal(match('Different','99999'),false);
  assert.equal(match('Old Page','99999'),false);
  assert.equal(match('New Brand','99999'),false);
  assert.equal(match('Different'),false);
  assert.equal(matchesPage({account:'New Brand'},page),false);
  assert.equal(matchesPage({account:'New Brand'},{...page,id:'77777'},aliases),false);
});

// Fictional credentials for a local mock of the Graph API. Nothing here reaches Meta.
const APP = '4455667788990011';
const APP_SECRET = 'mock-app-' + 'c0ffee'.repeat(4);
const USER = 'mock-short-lived-user-' + 'u'.repeat(40);
const LONG = 'mock-long-lived-user-' + 'l'.repeat(40);
const PAGE = '700100200300';
const PAGE_TOKEN = 'mock-page-credential-' + 'p'.repeat(40);
const OTHER_TOKEN = 'mock-other-page-' + 'o'.repeat(40);
const ALL = [APP_SECRET, USER, LONG, PAGE_TOKEN, OTHER_TOKEN];
const clean = (text, where) => {
  for (const s of ALL) assert.ok(!String(text).includes(s), 'credential leaked in ' + where);
};
const sha = (b) => createHash('sha256').update(b).digest('hex');
const jpeg = Buffer.from(
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==',
  'base64',
);
const COPY = 'Harbor stew for a cold night.\n\n2 onions\n1 cup stock\n\n1. Soften the onions.\n2. Add the stock and simmer.';
const TIP = 'Tip: save the shells and simmer them for the stock.';
const GRANTED = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'pages_manage_engagement'];

// A stand-in for the Graph API on loopback. It records every request it receives.
async function mockGraph(t) {
  const log = [];
  const knobs = { photoError: null, commentError: null, drop: false, scopes: GRANTED, valid: true };
  let n = 1000;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const url = new URL(req.url, 'http://mock');
    const [version, ...rest] = url.pathname.split('/').filter(Boolean);
    const path = rest.join('/');
    const entry = { method: req.method, version, path, query: Object.fromEntries(url.searchParams), auth: req.headers.authorization ?? null, form: null };
    if (req.method === 'POST') {
      const form = await new Response(Buffer.concat(chunks), { headers: { 'content-type': req.headers['content-type'] } }).formData();
      entry.form = {};
      for (const [k, v] of form) entry.form[k] = typeof v === 'string' ? v : { name: v.name, type: v.type, bytes: Buffer.from(await v.arrayBuffer()) };
    }
    log.push(entry);
    const send = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    const refuse = (status, message, code = 190) => send(status, { error: { message, type: 'OAuthException', code, fbtrace_id: 'TRACEabc123' } });
    const q = entry.query,
      f = entry.form ?? {};
    if (path === 'oauth/access_token') {
      if (q.grant_type !== fields.exchange || q.client_id !== APP || q[fields.appKey] !== APP_SECRET || q[fields.exchange] !== USER)
        return refuse(400, 'Invalid OAuth access token. ' + fields.access + '=' + q[fields.exchange] + ' cannot be parsed.');
      return send(200, { [fields.access]: LONG, token_type: 'bearer', expires_in: 5183944 });
    }
    if (path === 'me/accounts') {
      if (entry.auth !== 'Bearer ' + LONG) return refuse(401, 'Bad user credential.');
      return send(200, {
        data: [
          { id: PAGE, name: 'Harbor Kitchen', tasks: ['CREATE_CONTENT', 'MODERATE'], [fields.access]: PAGE_TOKEN },
          { id: '700999888777', name: 'Northlight Motors', tasks: ['CREATE_CONTENT'], [fields.access]: OTHER_TOKEN },
        ],
        paging: { cursors: { before: 'a', after: 'b' } },
      });
    }
    if (path === 'debug_token') {
      if (q[fields.access] !== APP + '|' + APP_SECRET) return refuse(400, 'Bad app credential.');
      const valid = knobs.valid && q[fields.input] === PAGE_TOKEN;
      return send(200, { data: { app_id: APP, type: 'PAGE', is_valid: valid, expires_at: 0, data_access_expires_at: 0, profile_id: PAGE, scopes: knobs.scopes } });
    }
    if (req.method === 'GET' && path === PAGE)
      return entry.auth === 'Bearer ' + PAGE_TOKEN ? send(200, { id: PAGE, name: 'Harbor Kitchen' }) : refuse(401, 'Bad Page credential.');
    if (req.method==='GET' && q.fields==='page_story_id') return send(200,{page_story_id:PAGE+'_'+path});
    if (req.method==='GET' && q.fields==='is_published') return send(200,{is_published:!!knobs.alreadyLive});
    if (req.method==='GET' && q.fields==='is_published,scheduled_publish_time') {
      const photo=log.find(e=>e.form?.scheduled_publish_time);
      return send(200,{is_published:!!knobs.alreadyLive,scheduled_publish_time:photo?.form.scheduled_publish_time});
    }
    if (req.method === 'DELETE' && entry.auth === 'Bearer ' + PAGE_TOKEN) return send(200,{success:true});
    if (req.method === 'POST' && f[fields.access] !== PAGE_TOKEN) return refuse(401, 'Bad Page credential.');
    if (req.method === 'POST' && (path === PAGE + '/photos' || path === PAGE + '/feed')) {
      if (knobs.drop) return res.destroy();
      if (knobs.photoError) return refuse(400, knobs.photoError, 100);
      const id = String(++n);
      return send(200, path.endsWith('photos') ? { id, ...(f.published === 'true' ? { post_id: PAGE + '_' + id } : {}) } : { id: PAGE + '_' + id });
    }
    if (req.method === 'POST' && /^\d+_\d+\/comments$/.test(path)) {
      if (knobs.commentError) return refuse(400, knobs.commentError, 200);
      return send(200, { id: path.split('/')[0] + '_' + ++n });
    }
    if (req.method === 'POST' && path === '17840000000000000/media') return send(200, { id: '18000000000000001' });
    if (req.method === 'POST' && path === '17840000000000000/media_publish') return send(200, { id: '18000000000000002' });
    refuse(404, 'Unknown path in the mock.', 803);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const posts = (suffix) => log.filter((e) => e.method === 'POST' && e.path.endsWith(suffix));
  return { url: 'http://127.0.0.1:' + server.address().port, log, knobs, posts };
}

function fixture(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'meta-shelf-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const names = ['card', 'held', 'gatefail', 'other', 'note', 'later', 'refused', 'lost', 'tip', 'changed', 'revoked', 'pair'];
  const files = {};
  for (const [n, name] of names.entries()) {
    files[name] = join(dir, name + '.jpg');
    fs.writeFileSync(files[name], Buffer.concat([jpeg, Buffer.from([n])]));
  }
  files.clip = join(dir, 'clip.mp4');
  fs.writeFileSync(files.clip, Buffer.alloc(512, 3));
  const adapter = join(dir, 'adapter.mjs');
  fs.writeFileSync(
    adapter,
    `const f = ${JSON.stringify(files)};
const hashes = ${JSON.stringify(Object.fromEntries(Object.entries(files).map(([k,v])=>[k,sha(fs.readFileSync(v))])))};
const post = (more = {}) => ({ platform: 'facebook', account: 'Harbor Kitchen', copy: ${JSON.stringify(COPY)}, comment: ${JSON.stringify(TIP)},
  gate: [{ rule: 'Recipe in caption', tone: 'pass', note: 'Full recipe' }], ...more });
const item = (id, more = {}, p) => ({ id, vertical: 'kitchen', title: 'Post ' + id, file: f[id], package:{sha256:hashes[id],readyForOwner:true,rights:'pass',blindCouncilVerdict:'win'}, owner: true, status: { tone: 'pass', label: 'Ready' }, post: post(p), ...more });
export async function read() {
  return {
    verticals: [{ id: 'kitchen', label: 'Harbor Kitchen', priority: 1 }],
    items: [
      item('card'),
      item('held', { blocked: 'Operator Gate rule 1 blocks approval.', status: { tone: 'fail', label: 'Gate hold' } }),
      item('gatefail', {}, { gate: [{ rule: 'No engagement bait', tone: 'fail', note: 'Banned phrasing' }] }),
      item('other', {}, { account: 'Northlight Motors' }),
      item('note', {}, { pageId:'${PAGE}', account:'Renamed Page', format: 'text', link: 'https://example.org/stew', comment: undefined }),
      item('later', {attributionRequired:true}, {account:'New Brand'}), item('refused'), item('lost'), item('tip'), item('changed'), item('revoked'),
      item('clip'),
      item('pair', { takes: [{ label: 'A', file: f.pair }, { label: 'B', file: f.other }] }),
      item('yt', { file: f.card }, { platform: 'youtube' }),
    ],
  };
}`,
  );
  return { dir, files, adapter };
}

async function desk(t, f, mock, options = {}) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'meta-desk-'));
  fs.writeFileSync(join(dir,'meta-page-aliases.json'),JSON.stringify({'New Brand':PAGE}));
  const config = loadConfig(dir, '');
  config.artifacts = f.adapter;
  let touched = 0;
  const spy = (...args) => {
    touched++;
    return fetch(...args);
  };
  const server = createDesk(dir, { config, ...options, meta: { baseUrl: mock?.url, fetch: spy } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const url = 'http://127.0.0.1:' + server.address().port;
  const seen = [];
  const read = async (res) => {
    const text = await res.text();
    seen.push(text);
    return [res.status, JSON.parse(text)];
  };
  const get = async (path) => (await read(await fetch(url + '/api/' + path)))[1];
  const meta = async (action, body = {}) =>
    read(await fetch(url + '/api/connectors/meta/' + action, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
  const item = async (id) => (await get('inbox')).items.find((i) => i.id === 'kitchen.' + id);
  async function decide(id, action = 'approve', expected = 200, hash) {
    const it = await item(id);
    const res = await fetch(url + '/api/inbox/kitchen.' + id + '/decide', {
      method: 'POST',
      headers: { Origin: url, 'If-Match': String(it.rev), 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, hash:hash??it.hash, packageHash:it.package.signature, plan:it.plan, note: action === 'fix' ? 'Fix it' : undefined }),
    });
    assert.equal(res.status, expected);
    return res.json();
  }
  const connect = () => meta('connect', { appId: APP, appSecret: APP_SECRET, userToken: USER, pageId: PAGE });
  async function confirmed(pre) {
    let grant = pre.confirm;
    for (const step of [1,2,3]) {
      assert.equal(grant.confirmToken,undefined);
      const [code,next] = await meta('step',{item:pre.item,idempotencyKey:pre.idempotencyKey,step,challenge:grant.challenge});
      assert.equal(code,200);
      grant=next;
    }
    return grant.confirmToken;
  }
  async function live(id, more = {}) {
    const [, pre] = await meta('preflight', { item: 'kitchen.' + id, ...more });
    assert.ok(pre.confirm, 'preflight gave no confirmation for ' + id);
    return meta('publish', {
      item: pre.item, mode: 'live', idempotencyKey: pre.idempotencyKey,
      confirmToken: more.scheduleAt ? pre.confirm.confirmToken : await confirmed(pre),
      ...more,
    });
  }
  const stores = () => fs.readdirSync(dir).filter((name) => name.startsWith('connectors.sqlite')).map((name) => fs.readFileSync(join(dir, name)).toString('latin1'));
  return { checkComments:server.checkComments, url, dir, seen, get, meta, item, decide, connect, confirmed, live, stores, touched: () => touched };
}

test('a short-lived login becomes a sealed permanent Page credential that no endpoint ever returns', async (t) => {
  const mock = await mockGraph(t);
  const c = await desk(t, fixture(t), mock);
  const before = await c.get('connectors/meta/status');
  assert.deepEqual([before.state, before.afterApproval, before.unlocked, before.label, before.mode, before.credential.stored], ['disconnected', 'draft', false, 'Disconnected · Dry-run ready', 'dry_run', false]);
  assert.deepEqual(before.api, { host: new URL(mock.url).host, version: 'v25.0', mock: true });

  for (const bad of [{ appId: 'abc' }, { appId: APP, appSecret: 'x' }, { appId: APP, appSecret: APP_SECRET, userToken: 'short' }])
    assert.equal((await c.meta('connect', bad))[0], 422);
  assert.equal(mock.log.length, 0);
  // A mistyped value that happens to match ordinary text must not break later answers.
  assert.equal((await c.meta('connect', { appId: APP, appSecret: 'disconnected', userToken: 'Disconnected-Dry-run-ready' }))[0], 422);
  assert.equal((await c.get('connectors/meta/status')).state, 'disconnected');
  mock.log.length = 0;
  // Meta refuses a bad login. Its message is passed on with the credential removed.
  const [refused, why] = await c.meta('connect', { appId: APP, appSecret: APP_SECRET, userToken: USER + 'x' });
  assert.equal(refused, 422);
  assert.match(why.error, /Meta refused the connection: Invalid OAuth access token\..*\[redacted\]/);
  // Two Pages and no choice: nothing is stored and only names come back.
  const [choose, list] = await c.meta('connect', { appId: APP, appSecret: APP_SECRET, userToken: USER });
  assert.equal(choose, 409);
  assert.deepEqual(list.pages, [{ id: PAGE, name: 'Harbor Kitchen' }, { id: '700999888777', name: 'Northlight Motors' }]);
  const file = join(c.dir, 'secrets/meta-graph.json');
  assert.equal(fs.existsSync(file), false);
  mock.knobs.scopes = ['pages_show_list', 'pages_read_engagement'];
  const [short, lacking] = await c.connect();
  assert.equal(short, 422);
  assert.match(lacking.error, /Missing permissions: pages_manage_posts, pages_manage_engagement/);
  assert.equal(fs.existsSync(file), false);
  mock.knobs.scopes = GRANTED;

  mock.log.length = 0;
  const [ok, on] = await c.connect();
  assert.equal(ok, 200);
  assert.deepEqual([on.state, on.label, on.mode, on.unlocked], ['connected', 'Connected · Dry run', 'dry_run', false]);
  assert.deepEqual([on.page, on.app], [{ id: PAGE, name: 'Harbor Kitchen' }, { id: APP }]);
  assert.deepEqual([on.credential.stored, on.credential.expires, on.credential.valid, on.credential.masked], [true, 'never', true, '••••••••••••']);
  // The exchange is exactly the three documented calls, in order.
  assert.deepEqual(mock.log.map((e) => e.method + ' ' + e.path), ['GET oauth/access_token', 'GET me/accounts', 'GET debug_token']);
  assert.ok(mock.log.every((e) => e.version === 'v25.0'));
  assert.equal(mock.log[0].query.grant_type, fields.exchange);
  assert.equal(mock.log[0].query[fields.exchange], USER);
  assert.equal(mock.log[1].auth, 'Bearer ' + LONG);
  assert.equal(mock.log[1].query[fields.access], undefined);
  assert.equal(mock.log[2].query[fields.input], PAGE_TOKEN);

  // On disk: sealed for this user and never plain on Windows, owner-only elsewhere.
  const raw = fs.readFileSync(file, 'utf8');
  if (process.platform === 'win32') {
    clean(raw, 'the stored file');
    assert.equal(JSON.parse(raw).protection, 'dpapi');
    assert.equal(on.credential.protection, 'dpapi');
    const acl = execFileSync('icacls.exe', [join(c.dir, 'secrets')], { encoding: 'utf8', windowsHide: true });
    assert.doesNotMatch(acl, /Everyone|BUILTIN\\Users|Authenticated Users/i);
  } else assert.equal(fs.statSync(file).mode & 0o077, 0);

  // A fresh process can open the sealed file and Meta confirms the credential.
  const again = metaConnector({ dir: c.dir, baseUrl: mock.url, items: async () => [], events: () => [], media: async () => null });
  mock.log.length = 0;
  const [health] = await again.handle('POST', 'verify', {}).finally(() => again.close());
  assert.deepEqual(health.health, { ok: true, valid: true, missing: [], expires: 'never' });
  assert.deepEqual(mock.log.map((e) => e.method + ' ' + e.path), ['GET debug_token', 'GET ' + PAGE]);
  assert.equal(mock.log[1].auth, 'Bearer ' + PAGE_TOKEN);
  clean(JSON.stringify(health), 'verify');
  // A revoked credential is reported, blocks publishing and is still never echoed.
  mock.knobs.valid = false;
  const [, sick] = await c.meta('verify');
  assert.deepEqual([sick.health.ok, sick.credential.valid, sick.unlocked], [false, false, false]);
  assert.equal((await c.meta('arm',{}))[0],404);
  mock.knobs.valid = true;
  assert.equal((await c.meta('verify'))[1].health.ok, true);

  const [, off] = await c.meta('disconnect');
  assert.deepEqual([off.state, off.credential.stored, off.page], ['disconnected', false, null]);
  assert.equal(fs.existsSync(file), false);
  assert.equal((await c.meta('verify'))[0], 412);
  assert.equal((await c.meta('disconnect'))[0], 200);
  const { rows } = await c.get('connectors/meta/audit');
  assert.ok(rows.some((r) => r.kind === 'connect' && r.outcome === 'ok') && rows.some((r) => r.kind === 'connect' && r.outcome === 'refused'));
  assert.ok(rows.some((r) => r.kind === 'disconnect') && rows.some((r) => r.kind === 'verify' && r.outcome === 'failed'));
  clean(c.seen.join('\n'), 'an API answer');
  clean(c.stores().join('\n'), 'the audit store');
});

test('disconnected preflight and dry run build the exact request and never touch the network', async (t) => {
  const mock = await mockGraph(t);
  const f = fixture(t);
  const c = await desk(t, f, mock);
  await c.decide('card');
  const it = await c.item('card');
  const [status, pre] = await c.meta('preflight', { item: 'kitchen.card' });
  assert.equal(status, 200);
  assert.deepEqual(
    [pre.mode, pre.delivered, pre.network, pre.state, pre.ready, pre.approved, pre.gateBlocked],
    ['dry_run', false, 'none', 'disconnected', true, true, false],
  );
  assert.deepEqual(pre.live, { ready: false, blockers: ['No Page is connected.'] });
  assert.deepEqual([pre.idempotencyKey, pre.confirm], [null, null]);
  assert.deepEqual(pre.payload.fields, { caption: COPY, published: true });
  assert.deepEqual([pre.payload.method, pre.payload.path, pre.payload.host], ['POST', '/{page_id}/photos', new URL(mock.url).host]);
  assert.deepEqual(pre.payload.file, { field: 'source', sha256: it.hash, bytes: jpeg.length + 1, type: 'image/jpeg' });
  assert.equal(sha(fs.readFileSync(f.files.card)), it.hash);
  assert.deepEqual(pre.payload.then, { method: 'POST', path: '/{post_id}/comments', fields: { message: TIP } });
  assert.ok(!JSON.stringify(pre).includes(f.dir.replaceAll('\\', '\\\\')) && !JSON.stringify(pre).includes('card.jpg'));
  // Publish defaults to a dry run. Asking for live while disconnected is refused.
  const [dry, run] = await c.meta('publish', { item: 'kitchen.card' });
  assert.deepEqual([dry, run.mode, run.delivered], [200, 'dry_run', false]);
  const [live, no] = await c.meta('publish', { item: 'kitchen.card', mode: 'live', idempotencyKey: 'x', confirmToken: 'y' });
  assert.deepEqual([live, no.delivered], [412, false]);
  assert.match(no.error, /No Page is connected/);
  assert.equal((await c.meta('arm',{}))[0],404);
  // An unapproved item still gets a readable preflight that says why it is not ready.
  const [, cold] = await c.meta('preflight', { item: 'kitchen.later' });
  assert.deepEqual([cold.ready, cold.approved, cold.checks.find((x) => x.id === 'approval').note], [false, false, "You haven't approved this one yet."]);
  assert.equal((await c.meta('preflight', { item: 'kitchen.absent' }))[0], 404);
  assert.equal((await c.meta('publish', { item: 'kitchen.card', mode: 'send' }))[0], 400);
  assert.equal((await c.meta('nothing'))[0], 404);
  assert.deepEqual([mock.log.length, c.touched()], [0, 0]);
  const { rows } = await c.get('connectors/meta/audit');
  assert.deepEqual(
    rows.filter((r) => r.item === 'kitchen.card').map((r) => [r.kind, r.mode, r.outcome, r.status]),
    [
      ['publish', 'live', 'refused', 412],
      ['publish', 'dry_run', 'ok', 200],
      ['preflight', 'dry_run', 'ok', 200],
    ],
  );
  assert.ok(rows.every((r) => Number.isFinite(r.at)));
  // The older preview adapters still cannot publish and the old routes still do not exist.
  for (const a of Object.values(connectors)) assert.deepEqual([a.publish, a.connected], [undefined, false]);
  assert.equal((await fetch(c.url + '/api/publish', { method: 'POST', headers: { 'If-Match': '0' }, body: '{}' })).status, 404);
});

test('unapproved, gate-held, misaddressed and unconfirmed posts are refused before any request leaves', async (t) => {
  const mock = await mockGraph(t);
  const f = fixture(t);
  let skew = 0;
  const c = await desk(t, f, mock, { now: () => Date.now() + skew });
  assert.equal((await c.connect())[0], 200);
  mock.log.length = 0;
  const publish = (id, more) => c.meta('publish', { item: 'kitchen.' + id, ...more });
  const said = async (id, more) => {
    const [status, body] = await publish(id, more);
    return [status, body.error];
  };
  // No approval on record: refused in every mode.
  for (const mode of ['dry_run', 'live']) {
    const [status, body] = await publish('card', { mode });
    assert.deepEqual([status, body.error, body.delivered], [403, "You haven't approved this one yet.", false]);
  }
  // A gate hold cannot be approved and cannot be published.
  await c.decide('held', 'approve', 409);
  assert.deepEqual(await said('held', { mode: 'live' }), [409, 'Operator Gate rule 1 blocks approval.']);
  assert.equal((await publish('held',{mode:'live',overrideIncomplete:true,visibility:'public'}))[0],409);
  assert.equal(mock.log.length,0);
  // A failing gate rule holds the post even when someone approved it.
  await c.decide('gatefail','approve',409);
  assert.deepEqual(await said('gatefail'), [409, 'Resolve No engagement bait']);
  // A fix is not an approval, and a revoked approval stops counting.
  await c.decide('later', 'fix');
  assert.equal((await publish('later'))[0], 403);
  const yes = await c.decide('revoked');
  assert.equal((await publish('revoked'))[0], 200);
  await fetch(c.url + '/api/inbox/kitchen.revoked/decision', { method: 'DELETE', headers: { 'If-Match': String(yes.rev) } });
  assert.equal((await publish('revoked'))[0], 403);
  // The approval covers exact bytes. A file that changed afterwards is refused.
  await c.decide('changed');
  fs.writeFileSync(f.files.changed, Buffer.concat([jpeg, Buffer.from([200])]));
  assert.deepEqual(await said('changed'), [409, 'Match the package to this file']);
  // Approving a different take is not an approval of the file that would be uploaded.
  await c.decide('pair', 'approve', 409, (await c.item('pair')).takes[1].hash);
  assert.deepEqual(await said('pair'), [403, "You haven't approved this one yet."]);
  await c.decide('clip','approve',409);
  assert.match((await publish('clip'))[1].error, /Verify the final MP4/);
  await c.decide('yt','approve',409);
  assert.deepEqual(await said('yt'), [422, 'This item is not a Facebook Page post.']);

  await c.decide('card');
  const [, pre] = await c.meta('preflight', { item: 'kitchen.card' });
  assert.deepEqual([pre.ready, pre.live.blockers], [true, []]);
  assert.equal(pre.idempotencyKey, sha((await c.item('card')).hash + PAGE));
  assert.equal(pre.payload.path, '/' + PAGE + '/photos');
  const full = { mode: 'live', idempotencyKey: pre.idempotencyKey };
  assert.equal((await publish('card',full))[0],409);
  assert.equal((await c.meta('step',{...full,item:pre.item,challenge:pre.confirm.challenge,step:3}))[0],409);
  assert.equal((await publish('card', { ...full, idempotencyKey: undefined }))[0], 400);
  assert.equal((await publish('card', { ...full, idempotencyKey: sha('other') }))[0], 400);
  await c.decide('tip');
  const [, tip] = await c.meta('preflight', { item: 'kitchen.tip' });
  assert.equal((await publish('card', { ...full, confirmToken:await c.confirmed(tip) }))[0],409);
  assert.equal((await publish('card', { ...full, scheduleAt: Date.now() + 3600000 }))[0],409);
  // A post addressed to another account never reaches the connected Page.
  await c.decide('other');
  const [, wrong] = await c.meta('preflight', { item: 'kitchen.other' });
  assert.deepEqual([wrong.confirm, wrong.live.ready], [null, false]);
  assert.deepEqual(
    await said('other', { mode: 'live', idempotencyKey: wrong.idempotencyKey, confirmToken: 'none' }),
    [409, 'This post is addressed to Northlight Motors but the connected Page is Harbor Kitchen.'],
  );
  const [, fresh] = await c.meta('preflight', { item: 'kitchen.card' });
  const confirmToken = await c.confirmed(fresh);
  skew = 3 * 60000;
  assert.equal((await publish('card', { ...full, confirmToken }))[0], 409);
  // Only the three connect calls ever left the desk.
  assert.deepEqual([mock.log.length, c.touched()], [0, 3]);
  clean(c.seen.join('\n'), 'an API answer');
});

test('an approved post uploads the real JPEG, posts the first comment, keeps a receipt and cannot be sent twice', async (t) => {
  const mock = await mockGraph(t);
  const f = fixture(t);
  const c = await desk(t, f, mock);
  await c.connect();
  for (const id of ['card', 'note', 'later']) await c.decide(id);
  mock.log.length = 0;
  const [status, out] = await c.live('card');
  assert.equal(status, 200, JSON.stringify(out));
  assert.deepEqual([out.mode, out.delivered, out.receipt.state, out.receipt.comment], ['live', true, 'published', 'posted']);
  const r = out.receipt;
  assert.match(r.postId, new RegExp('^' + PAGE + '_\\d+$'));
  assert.match(r.photoId, /^\d+$/);
  assert.match(r.commentId, new RegExp('^' + r.postId + '_\\d+$'));
  assert.deepEqual([r.item, r.page, r.format], ['kitchen.card', { id: PAGE, name: 'Harbor Kitchen' }, 'photo']);
  // Meta received exactly two writes: the binary photo, then the comment on the post it returned.
  assert.deepEqual(mock.log.map((e) => e.method + ' ' + e.path), ['POST ' + PAGE + '/photos', 'POST ' + r.postId + '/comments']);
  const [photo, comment] = mock.log;
  const sent = photo.form.source;
  assert.ok(sent.bytes.equals(fs.readFileSync(f.files.card)));
  assert.deepEqual([sent.bytes[0], sent.bytes[1], sent.type, sent.name], [0xff, 0xd8, 'image/jpeg', 'photo.jpg']);
  assert.equal(sha(sent.bytes), r.hash);
  assert.deepEqual([photo.form.caption, photo.form.published, photo.form.url, photo.form.scheduled_publish_time], [COPY, 'true', undefined, undefined]);
  assert.deepEqual([comment.form.message, comment.form[fields.access]], [TIP, PAGE_TOKEN]);
  // Credentials ride in the body, never in an address.
  assert.ok(mock.log.every((e) => !Object.keys(e.query).length));
  const { rows } = await c.get('connectors/meta/audit');
  const top = rows.find((x) => x.kind === 'publish');
  assert.deepEqual([top.mode, top.outcome, top.status, top.item, top.page, top.key], ['live', 'ok', 200, 'kitchen.card', PAGE, r.key]);
  assert.deepEqual([top.detail.postId, top.detail.photoId, top.detail.commentId], [r.postId, r.photoId, r.commentId]);

  // A second full, freshly confirmed attempt is stopped by the idempotency key.
  const [again, dup] = await c.live('card');
  assert.deepEqual([again, dup.duplicate, dup.delivered], [409, true, false]);
  assert.match(dup.error, /Already published to this Page\. Nothing was sent again\./);
  assert.deepEqual([dup.receipt.postId, dup.receipt.commentId], [r.postId, r.commentId]);
  assert.equal(mock.posts('/photos').length, 1);
  assert.equal(mock.posts('/comments').length, 1);

  // A double click: two identical live calls at once produce one post.
  const [, pre] = await c.meta('preflight', { item: 'kitchen.note' });
  assert.deepEqual(pre.payload.fields, { message: COPY, link: 'https://example.org/stew', published: true });
  const body = { item: 'kitchen.note', mode: 'live', idempotencyKey: pre.idempotencyKey, confirmToken:await c.confirmed(pre) };
  const pair = await Promise.all([c.meta('publish', body), c.meta('publish', body)]);
  assert.deepEqual(pair.map((x) => x[0]).sort(), [200, 409]);
  const feed = mock.posts('/feed');
  assert.equal(feed.length, 1);
  assert.deepEqual([feed[0].form.message, feed[0].form.link, feed[0].form.published], [COPY, 'https://example.org/stew', 'true']);
  assert.equal(pair.find((x) => x[0] === 200)[1].receipt.format, 'text');
  assert.equal((await c.live('note'))[0], 409);
  assert.equal(mock.posts('/feed').length, 1);

  // Scheduling sends published=false with the time. The comment waits because the post is not live.
  assert.equal((await c.meta('preflight', { item: 'kitchen.later', scheduleAt: Date.now() + 60000 }))[1].ready, false);
  assert.equal((await c.meta('publish', { item: 'kitchen.later', scheduleAt: Date.now() + 40 * 86400000 }))[0], 422);
  const when = Date.now() + 2 * 3600000;
  await c.meta('mode',{mode:'schedule',page:PAGE,enabled:true});
  const [sched, later] = await c.live('later', { scheduleAt: when });
  assert.deepEqual([sched, later.receipt.comment, later.receipt.commentId, later.receipt.scheduledFor], [200, 'pending_due', null, when]);
  const last = mock.posts('/photos').at(-1);
  assert.deepEqual([last.form.published, last.form.scheduled_publish_time], ['false', String(Math.round(when / 1000))]);
  assert.equal(mock.posts('/comments').length, 1);
  clean(c.seen.join('\n'), 'an API answer');
  clean(c.stores().join('\n'), 'the audit store');
});

test('a refusal frees the key, an unknown outcome locks it and a failed first comment is retried alone', async (t) => {
  const mock = await mockGraph(t);
  const c = await desk(t, fixture(t), mock);
  await c.connect();
  for (const id of ['refused', 'lost', 'tip']) await c.decide(id);
  mock.log.length = 0;
  // Meta answers no: nothing exists, the trace is kept and a corrected retry may go.
  mock.knobs.photoError = '(#100) Invalid image. ' + fields.access + '=' + PAGE_TOKEN;
  const [no, why] = await c.live('refused');
  assert.deepEqual([no, why.delivered, why.code], [502, false, 100]);
  assert.match(why.error, /^Meta refused the post: \(#100\) Invalid image\. .*\[redacted\]$/);
  const failed = (await c.get('connectors/meta/audit')).rows.find((x) => x.kind === 'publish');
  assert.deepEqual([failed.outcome, failed.detail.code, failed.detail.trace, failed.detail.http], ['failed', 100, 'TRACEabc123', 400]);
  mock.knobs.photoError = null;
  assert.equal((await c.live('refused'))[0], 200);

  // The connection dies mid-upload: the post may exist, so the key stays locked.
  mock.knobs.drop = true;
  const [lost, unsure] = await c.live('lost');
  assert.deepEqual([lost, unsure.delivered, unsure.uncertain], [502, null, true]);
  mock.knobs.drop = false;
  const sent = mock.posts('/photos').length;
  const [locked, held] = await c.live('lost');
  assert.deepEqual([locked, held.duplicate, held.receipt.state], [409, true, 'uncertain']);
  assert.match(held.error, /unknown outcome\. Check the Page/);
  assert.equal(mock.posts('/photos').length, sent);

  // The photo posts but the comment is refused: the receipt says so and only the comment is retried.
  mock.knobs.commentError = '(#200) Permissions error';
  const [half, part] = await c.live('tip');
  assert.deepEqual([half, part.delivered, part.receipt.comment, part.receipt.commentId], [200, true, 'failed', null]);
  assert.match(part.receipt.commentError, /Permissions error/);
  assert.equal((await c.get('connectors/meta/audit')).rows.find((x) => x.kind === 'publish').outcome, 'partial');
  mock.knobs.commentError = null;
  const photos = mock.posts('/photos').length;
  const [fixed, whole] = await c.live('tip');
  assert.deepEqual([fixed, whole.receipt.comment, whole.receipt.postId], [200, 'posted', part.receipt.postId]);
  assert.match(whole.receipt.commentId, /^\d+_\d+_\d+$/);
  assert.equal(mock.posts('/photos').length, photos);
  assert.equal((await c.live('tip'))[0], 409);
  clean(c.seen.join('\n'), 'an API answer');
  clean(c.stores().join('\n'), 'the audit store');
});

test('the client only talks to Meta or loopback, scrubs credentials and carries an Instagram scaffold', async (t) => {
  assert.deepEqual(resolveBase(), { base: 'https://graph.facebook.com', mock: false });
  assert.deepEqual(resolveBase('http://127.0.0.1:9'), { base: 'http://127.0.0.1:9', mock: true });
  for (const bad of ['https://graph.example.org', 'http://graph.facebook.com', 'https://127.0.0.1:9', 'http://127.0.0.1.example.org', 'nonsense'])
    assert.throws(() => resolveBase(bad));
  assert.throws(() => metaGraph({ baseUrl: 'https://example.org' }));
  for (const bad of ['v20.0', '21.0', 'latest', 'v2.12']) assert.throws(() => resolveVersion(bad));
  assert.deepEqual([resolveVersion(), resolveVersion('v21.0'), resolveVersion('v26.0')], ['v25.0', 'v21.0', 'v26.0']);
  assert.equal(
    scrub('GET /x?' + fields.access + '=abc123&q=1 and ' + PAGE_TOKEN, [PAGE_TOKEN]),
    'GET /x?' + fields.access + '=[redacted]&q=1 and [redacted]',
  );
  // With no override the client is aimed at Meta, but nothing is called until a method runs.
  let calls = 0;
  const real = metaGraph({ fetch: () => (calls++, Promise.reject(Error('offline'))) });
  assert.deepEqual([real.host, real.version, real.mock, calls], ['graph.facebook.com', 'v25.0', false, 0]);
  await assert.rejects(real.comment({ postId: '../me', credential: PAGE_TOKEN, message: 'x' }), /Invalid post ID/);
  assert.equal(calls, 0);

  const mock = await mockGraph(t);
  const g = metaGraph({ baseUrl: mock.url });
  const made = await g.instagram.container({
    igUserId: '17840000000000000',
    credential: PAGE_TOKEN,
    params: { media_type: 'REELS', caption: 'Later', upload_type: 'resumable' },
  });
  const live = await g.instagram.publish({ igUserId: '17840000000000000', credential: PAGE_TOKEN, creationId: made.creationId });
  assert.deepEqual([made.creationId, live.mediaId], ['18000000000000001', '18000000000000002']);
  assert.deepEqual(mock.log.map((e) => e.path), ['17840000000000000/media', '17840000000000000/media_publish']);
  assert.deepEqual([mock.log[0].form.media_type, mock.log[1].form.creation_id], ['REELS', '18000000000000001']);
  // A failed call never carries the credential in its message.
  const err = await g.page({ pageId: PAGE, credential: 'wrong-' + OTHER_TOKEN }).catch((e) => e);
  assert.deepEqual([err.name, err.status, err.definite, err.trace], ['GraphError', 401, true, 'TRACEabc123']);
  clean(err.message + err.stack, 'an error');

  // The vault lives under an ignored folder and nothing under the private folders is tracked.
  const git = (...args) => execFileSync('git', args, { cwd: join(__dirname, '..'), encoding: 'utf8', windowsHide: true });
  assert.deepEqual(git('check-ignore', 'data/secrets/meta-graph.json', 'data/connectors.sqlite').trim().split(/\s+/), [
    'data/secrets/meta-graph.json',
    'data/connectors.sqlite',
  ]);
  assert.equal(git('ls-files', 'data', 'local', 'private').trim(), '');
});

test('the connector drawer opens only from the palette, connects in place and never shows a credential', async (t) => {
  const { JSDOM } = require('jsdom');
  const mock = await mockGraph(t);
  const c = await desk(t, fixture(t), mock);
  const html = (await (await fetch(c.url + '/')).text()).replace('<html lang="en">', '<html lang="en" data-delay="120">');
  const win = new JSDOM(html, { url: c.url, pretendToBeVisual: true }).window;
  const nativeFetch = global.fetch;
  const globals = { window: win, document: win.document, fetch: (path, opts) => nativeFetch(new URL(path, c.url), opts) };
  const old = Object.fromEntries(Object.keys(globals).map((k) => [k, global[k]]));
  Object.assign(global, globals);
  t.after(() => {
    win.close();
    Object.assign(global, old);
  });
  const doc = win.document;
  const wait = async (ok, ms = 6000) => {
    for (let i = 0; i < ms / 10 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(ok());
  };
  await import(pathToFileURL(join(__dirname, '../studio/main.mjs')).href + '?meta=' + Math.random());
  await wait(() => doc.querySelectorAll('.card[data-id]').length > 3);
  // The landing screen carries no form and no mention of the connector.
  assert.equal(doc.querySelectorAll('input, textarea, select, form').length, 0);
  assert.doesNotMatch(doc.body.textContent, /Graph API|Connect Facebook/);
  doc.querySelector('[data-act="palette"]').click();
  const search = doc.querySelector('#pal');
  search.value = 'facebook';
  search.dispatchEvent(new win.Event('input', { bubbles: true }));
  const rows = [...doc.querySelectorAll('.pal-row')];
  assert.deepEqual(rows.map((r) => r.querySelector('.pal-t').textContent), ['Connect Facebook Page']);
  rows[0].click();
  await wait(() => doc.querySelector('.mg'));
  const panel = doc.querySelector('.panel');
  assert.equal(panel.getAttribute('aria-label'), 'Connect Facebook Page');
  assert.equal(panel.querySelector('.mg-state b').textContent, 'Disconnected · Dry-run ready');
  assert.deepEqual(
    [...panel.querySelectorAll('.mg-steps a')].map((a) => [a.host, a.target, a.rel]),
    [
      ['developers.facebook.com', '_blank', 'noopener noreferrer'],
      ['developers.facebook.com', '_blank', 'noopener noreferrer'],
    ],
  );
  assert.deepEqual(
    [...panel.querySelectorAll('.mg-form input')].map((i) => [i.dataset.mg, i.type, i.getAttribute('autocomplete')]),
    [
      ['appId', 'text', 'off'],
      ['appSecret', 'password', 'off'],
      ['userToken', 'password', 'off'],
    ],
  );
  assert.equal(panel.querySelectorAll('form, [style]').length, 0);
  // Dry run works while disconnected and names the block on each post.
  panel.querySelector('[data-mg-act="dry"]').click();
  await wait(() => doc.querySelectorAll('.mg-run').length === 13);
  assert.match(doc.querySelector('.mg-dry').textContent, /Blocked\s*Post held/);
  assert.equal(mock.log.length, 0);
  const type = (name, value) => {
    const input = doc.querySelector(`[data-mg="${name}"]`);
    input.value = value;
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
  };
  type('appId', APP);
  type('appSecret', APP_SECRET);
  type('userToken', USER);
  doc.querySelector('[data-mg-act="connect"]').click();
  await wait(() => doc.querySelectorAll('.mg-pages [data-page]').length === 2);
  assert.equal(doc.querySelector('[data-mg="appSecret"]').value, APP_SECRET);
  doc.querySelector(`.mg-pages [data-page="${PAGE}"]`).click();
  await wait(() => doc.querySelector('.mg-state b')?.textContent === 'Connected · Dry run');
  clean(doc.querySelector('.layer').innerHTML, 'the drawer');
  assert.match(doc.querySelector('.mg-rows').textContent, /Harbor Kitchen.*••••••••••••.*expires never.*Stored/s);
  assert.equal(doc.querySelectorAll('.mg-form input').length, 0);
  assert.equal(doc.querySelector('[data-mg-act="arm"],option[value="instant"]'),null);
  doc.querySelector('[data-mg-act="unlock"]').click();
  await wait(()=>doc.querySelector('[data-mg-act="lock"]'));
  assert.equal((await c.get('connectors/meta/status')).unlocked,true);
  doc.querySelector('[data-mg-act="verify"]').click();
  await wait(() => /Healthy/.test(doc.querySelector('.mg-rows')?.textContent ?? ''));
  doc.querySelector('[data-mg-act="disconnect"]').click();
  await wait(() => doc.querySelector('.mg-state b')?.textContent === 'Disconnected · Dry-run ready');
  assert.equal(fs.existsSync(join(c.dir, 'secrets/meta-graph.json')), false);
  assert.equal(mock.posts('').length, 0);
  clean(doc.documentElement.innerHTML + c.seen.join('\n'), 'the page');
});

test('Page approvals stay local until unlocked, then reserve cancellable slots or save explicit drafts',async t=>{
  const mock=await mockGraph(t), f=fixture(t), c=await desk(t,f,mock);
  await c.connect();
  const unlock=(mode='schedule')=>c.meta('mode',{mode,page:PAGE,enabled:true});
  const result=async id=>{
    for(let n=0;n<120;n++) {
      const d=(await c.item(id)).drafts?.[0];
      if(d && d.state!=='saving') return d;
      await new Promise(r=>setTimeout(r,30));
    }
    assert.fail('No Page receipt');
  };
  mock.log.length=0;
  await c.decide('card');
  assert.equal((await result('card')).state,'locked');
  assert.equal(mock.log.length,0);
  await unlock();
  const start=Date.now();
  for (const id of ['later','note']) assert.equal((await c.item(id)).recommendation.label,'Approve & schedule');
  assert.equal((await c.item('other')).plan,undefined);
  const approved=await c.decide('later');
  const first=await result('later');
  assert.equal(first.state,'scheduled');
  assert.ok(first.slot>=start+900000);
  assert.equal(mock.log[0].form.published,'false');
  assert.equal(mock.log[0].form.unpublished_content_type,'SCHEDULED');
  await c.decide('note');
  assert.ok((await result('note')).slot>=first.slot+3*3600000);
  const cancelSlot=()=>fetch(c.url+'/api/drafts/cancel',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({item:'kitchen.later',seq:approved.rev})});
  mock.knobs.alreadyLive=true;
  assert.equal((await cancelSlot()).status,409);
  assert.equal(mock.log.some(e=>e.method==='DELETE'),false);
  mock.knobs.alreadyLive=false;
  assert.equal((await cancelSlot()).status,200);
  assert.equal((await result('later')).state,'cancelled');
  assert.equal(mock.log.at(-1).method,'DELETE');
  assert.equal((await c.meta('mode',{mode:'draft'}))[1].unlocked,false);
  await unlock('draft');
  await c.decide('tip');
  assert.equal((await result('tip')).state,'saved');
  assert.equal((await c.item('tip')).drafts[0].state,'saved');
  assert.equal(mock.log.at(-1).form.published,'false');
  assert.equal(mock.log.at(-1).form.unpublished_content_type,'DRAFT');
  assert.equal((await unlock('instant'))[0],400);
  await c.meta('mode',{mode:'draft'});
  const count=mock.log.length;
  await c.decide('revoked');
  assert.equal((await result('revoked')).state,'locked');
  assert.equal(mock.log.length,count);
});

test('opted-in scheduling survives restart and credits a published photo exactly once, never a cancelled one',async t=>{
  let time=Date.now();
  const mock=await mockGraph(t), f=fixture(t), c=await desk(t,f,mock,{now:()=>time});
  await c.connect();
  assert.equal((await c.meta('mode',{mode:'schedule',page:PAGE,enabled:true}))[1].unlocked,true);
  const queue=async id=>{
    const a=await c.decide(id);
    for(let n=0;n<120;n++) {
      const d=(await c.item(id)).drafts?.[0];
      if (d?.state==='scheduled') return {...d,seq:a.rev};
      await new Promise(r=>setTimeout(r,25));
    }
    assert.fail('Missing slot');
  };
  const cancel=await queue('tip'), keep=await queue('later');
  const res=await fetch(c.url+'/api/drafts/cancel',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({item:'kitchen.tip',seq:cancel.seq})});
  assert.equal(res.status,200);
  await c.checkComments();
  assert.equal(mock.posts('/comments').length,0);
  const reopened=require('../server/connectors/meta.mjs').metaConnector({dir:c.dir,baseUrl:mock.url,now:()=>time});
  try {
    assert.equal(reopened.status().unlocked,true);
    time=keep.slot+1;
    await reopened.dueComments();
    assert.equal(mock.posts('/comments').length,0);
    mock.knobs.alreadyLive=true;
    await reopened.dueComments();
    await reopened.dueComments();
    assert.deepEqual(mock.posts('/comments').map(e=>e.form.message),[TIP]);
    assert.equal((await c.item('later')).drafts[0].comment,'posted');
    const refused=await queue('refused');
    time=refused.slot+1;
    mock.knobs.commentError='Refused';
    await reopened.dueComments();
    await reopened.dueComments();
    assert.equal((await c.item('refused')).drafts[0].comment,'failed');
    assert.equal(mock.posts('/comments').length,2);
  } finally { reopened.close(); }
});

test('a reserved slot reads as scheduled before its time and as published once that time has passed',async t=>{
  let time=Date.now();
  const mock=await mockGraph(t), f=fixture(t), c=await desk(t,f,mock,{now:()=>time});
  await c.connect();
  assert.equal((await c.meta('mode',{mode:'schedule',page:PAGE,enabled:true}))[1].unlocked,true);
  const queue=async id=>{
    const a=await c.decide(id);
    for(let n=0;n<120;n++) {
      const d=(await c.item(id)).drafts?.[0];
      if (d?.state==='scheduled') return {...d,seq:a.rev};
      await new Promise(r=>setTimeout(r,25));
    }
    assert.fail('Missing slot');
  };
  const version=async()=>(await c.get('cut-version')).version;
  const dropped=await queue('tip');
  const cancelled=await fetch(c.url+'/api/drafts/cancel',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({item:'kitchen.tip',seq:dropped.seq})});
  assert.equal(cancelled.status,200);
  const plain=await queue('note'), commented=await queue('later');
  assert.equal(plain.comment ?? null,null);
  assert.equal(commented.comment,'pending_due');
  const future=await c.item('note');
  assert.deepEqual([future.drafts[0].state,future.drafts[0].label],['scheduled','Scheduled on Facebook']);
  const before=await version();

  // One millisecond short of the slot is still a schedule.
  time=plain.slot-1;
  assert.equal((await c.item('note')).drafts[0].label,'Scheduled on Facebook');
  time=Math.max(plain.slot,commented.slot,dropped.slot)+3*3600000;
  const past=await c.item('note');
  assert.deepEqual([past.drafts[0].state,past.drafts[0].label,past.drafts[0].slot],['posted','Published on Facebook',plain.slot]);
  assert.notEqual(await version(),before,'open pages are told to refresh when a slot passes');
  // A first comment that is still waiting means Facebook has not shown the post yet.
  const waiting=await c.item('later');
  assert.deepEqual([waiting.drafts[0].state,waiting.drafts[0].label],['scheduled','Scheduled on Facebook']);
  // A cancelled slot never turns into a published post.
  const gone=await c.item('tip');
  assert.deepEqual([gone.drafts[0].state,gone.drafts[0].label],['cancelled','Schedule cancelled']);
  mock.knobs.alreadyLive=true;
  await c.checkComments();
  await c.checkComments();
  const done=await c.item('later');
  assert.deepEqual([done.drafts[0].state,done.drafts[0].label,done.drafts[0].comment],['posted','Posted on Facebook with the first comment','posted']);
});

test('posts approved in one sitting go out at least three hours apart and reuse a cancelled opening',async t=>{
  const HOUR=3600000;
  let time=Date.UTC(2026,11,22,15,0,20);
  const mock=await mockGraph(t), f=fixture(t), c=await desk(t,f,mock,{now:()=>time});
  await c.connect();
  assert.equal((await c.meta('mode',{mode:'schedule',page:PAGE,enabled:true}))[1].unlocked,true);
  const queue=async id=>{
    const a=await c.decide(id);
    for(let n=0;n<120;n++) {
      const d=(await c.item(id)).drafts?.[0];
      if (d?.state==='scheduled') return {...d,seq:a.rev};
      await new Promise(r=>setTimeout(r,25));
    }
    assert.fail('Missing slot');
  };
  const rows=[];
  for (const id of ['card','later','tip','changed']) { rows.push(await queue(id)); time+=5000; }
  const slots=rows.map(r=>r.slot);
  assert.equal(slots[0],Date.UTC(2026,11,22,15,16),'the first one keeps the 15-minute notice');
  assert.deepEqual(slots.slice(1).map((s,n)=>s-slots[n]),[3*HOUR,3*HOUR,3*HOUR]);
  assert.ok(slots.every(s=>s%60000===0),'every time lands on a whole minute');
  assert.deepEqual(mock.posts('/photos').map(e=>Number(e.form.scheduled_publish_time)*1000),slots,'Facebook gets the same times');

  const res=await fetch(c.url+'/api/drafts/cancel',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({item:'kitchen.card',seq:rows[0].seq})});
  assert.equal(res.status,200);
  assert.equal((await queue('note')).slot,slots[0],'a cancelled time opens up again');
  // A post that already went out still counts for three hours.
  time=slots[3]+HOUR;
  assert.equal((await queue('refused')).slot,slots[3]+3*HOUR);
});
