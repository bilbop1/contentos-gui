const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { once } = require('node:events');
const { request } = require('node:http');
const { createDesk } = require('../server/index.mjs');
const { portfolio } = require('../server/portfolio.mjs');
const { checks, centralInstant, formats } = require('../studio/rules.mjs');
const { connectors } = require('../server/connectors.mjs');

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  'base64',
);
const accounts = { youtube: '@north', instagram: '@studio', facebook: '@page', tiktok: '@clip', x: '@north' };
async function desk(t, options) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'desk-'));
  const ctx = { dir, rev: 0 };
  let server;
  async function stop() {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  }
  async function start() {
    server = createDesk(dir, options);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    ctx.url = 'http://127.0.0.1:' + server.address().port;
  }
  await start();
  t.after(async () => {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  ctx.restart = async () => {
    await stop();
    await start();
  };
  ctx.get = async (path) => (await fetch(ctx.url + '/api/' + path)).json();
  ctx.send = async (path, data = {}, method = 'POST', expected = 200, rev = ctx.rev) => {
    const res = await fetch(ctx.url + '/api/' + path, {
      method,
      headers: { 'If-Match': String(rev) },
      body: Buffer.isBuffer(data) ? data : JSON.stringify(data),
    });
    const response = await res.json();
    assert.equal(res.status, expected, path + ' ' + JSON.stringify(response));
    if (res.ok) ctx.rev = response.rev;
    return response.result;
  };
  ctx.brand = async (name = 'North') => ctx.send('brands', { name, accounts });
  ctx.upload = (brand) => ctx.send('media?name=cover.png&brand=' + brand, png, 'POST', 201);
  return ctx;
}
function post(brand, variants = [{ platform: 'x' }]) {
  return { title: 'Two takes', project: 'Field', reviewer: 'Partner', brand, caption: 'Shared', variants };
}
const proof = (d) => ({
  version: d.version,
  brand: d.brand,
  handle: '@north',
  reviewer: 'Partner',
  status: 'approved',
});
async function approve(c, d) {
  const path = 'drafts/' + d.id + '/x/';
  await c.send(path + 'check', proof(d));
  await c.send(path + 'review', proof(d));
}

test('portfolio reads only selected project and scheduler fields, with isolated state and shared probes', async (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'portfolio-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'MANIFEST.json');
  fs.writeFileSync(file, '\uFEFF' + JSON.stringify({
    project_id: 'north', display_name: 'North', repo: 'test/north',
    operator_gate: 'internal/Review.md', external_perimeter: 'No delivery', pitch_assets: 'internal',
  }));
  fs.mkdirSync(join(dir, 'state'));
  const original = join(dir, 'state', 'queue.json');
  const ticket = { name: 'Cut', lane: 'North', state: 'queued', kind: 'gpu', wrapper_pid: 44, args: 'internal' };
  const queue = JSON.stringify({ tickets: [ticket] });
  fs.writeFileSync(original, queue);
  const calls = [];
  let scratch;
  const execute = async (command, args, options) => {
    calls.push({ command, args, hidden: options.windowsHide });
    if (command === 'git') return { stdout: 'a'.repeat(40) + '\n' };
    scratch = options.env.SCHED_STATE_DIR;
    assert.notEqual(scratch, join(dir, 'state'));
    assert.equal(fs.readFileSync(join(scratch, 'queue.json'), 'utf8'), queue);
    fs.writeFileSync(join(scratch, 'queue.json'), '{}');
    return { stdout: JSON.stringify({
      primary: { gpu_slots: 0, gpu_used: 1, mode: 'STREAM', gpu_hold: 'internal' },
      secondary: { gpu_used: 0, reachable: false, metrics: { err: 'internal' } }, tickets: [ticket],
    }) };
  };
  const readPortfolio = portfolio({ sources: [{kind:'manifest',id:'north',label:'N',path:file},{kind:'git-head',id:'git',label:'Repo',repo:dir}], queue:{kind:'contentos-sched',path:dir} }, execute);
  const c = await desk(t, { readPortfolio });
  const [p, other] = await Promise.all([c.get('portfolio'), c.get('portfolio?path=internal')]);
  assert.deepEqual(p, other);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((c) => c.hidden));
  assert.deepEqual(calls.find((c) => c.command === 'python').args, ['-B', join(dir, 'sched.py'), 'status', '--json']);
  assert.equal(p.projects[0].gate, 'Review.md');
  assert.equal(p.projects[1].head, 'a'.repeat(40));
  assert.deepEqual(p.queue.tickets, [{ name: 'Cut', lane: 'North', state: 'queued', kind: 'gpu', node: null }]);
  assert.equal(p.queue.nodes[0].hold, true);
  assert.equal(p.queue.nodes[1].reachable, false);
  assert.doesNotMatch(JSON.stringify(p), /internal|wrapper_pid/);
  assert.equal(fs.readFileSync(original, 'utf8'), queue);
  assert.equal(fs.existsSync(scratch), false);
  assert.equal((await c.get('state')).rev, 0);
});

test('portfolio distinguishes a broken queue from idle and retains working sources', async (t) => {
  const paths = { sources: [{kind:'manifest',id:'a',label:'A',path:'absent.json'},{kind:'git-head',id:'git',label:'Repo',repo:'.'}], queue:{kind:'contentos-sched',path:'absent'} };
  const readPortfolio = portfolio(paths, async () => ({ stdout: 'c'.repeat(40) }));
  const c = await desk(t, { readPortfolio });
  const p = await c.get('portfolio');
  assert.equal(p.projects[0].available, false);
  assert.equal(p.projects[1].available, true);
  assert.deepEqual(p.queue, { available: false });
  assert.equal((await fetch(c.url + '/api/portfolio', { headers: { Origin: 'https://example.org' } })).status, 403);
});

test('reminders follow elapsed time across the Central spring gap without writes or delivery', async (t) => {
  const when = '2027-03-14T03:15';
  let time = centralInstant('2027-03-14T01:14');
  const c = await desk(t, { now: () => time });
  const b = await c.brand();
  const d = await c.send('drafts', post(b.id, [{ platform: 'x', when }, { platform: 'page' }]));
  await approve(c, d);
  const before = await c.get('state');
  const later = await c.get('reminders');
  assert.equal(later.upcoming, 1);
  assert.deepEqual(later.items, []);
  for (const [offset, stage] of [[-3600000, 'Due Soon'], [-1, 'Due Soon'], [0, 'Overdue'],
    [3599999, 'Overdue'], [3600000, 'Missed Window']]) {
    time = centralInstant(when) + offset;
    const { items, rev } = await c.get('reminders');
    assert.equal(items.length, 1);
    assert.equal(rev, before.rev);
    assert.equal(items[0].id, d.id);
    assert.equal(items[0].platform, 'x');
    assert.equal(items[0].status, stage);
    assert.equal(items[0].when, when);
  }
  assert.deepEqual(await c.get('state'), before);
  assert.ok((await c.get('drafts/' + d.id + '/dry-run')).every((r) => r.delivery === 'disabled'));
  await c.send('drafts/' + d.id + '/publish', {}, 'POST', 404);
});

test('closing a reminder persists only for its destination and reopening or moving a target restores alerts', async (t) => {
  const when = '2027-07-02T14:00';
  const c = await desk(t, { now: () => centralInstant(when) });
  const b = await c.brand();
  const data = post(b.id, [{ platform: 'x', when }, { platform: 'page', when }]);
  const d = await c.send('drafts', data);
  await approve(c, d);
  const path = 'drafts/' + d.id + '/x/reminder';
  const close = { ...proof(d), when, closed: true };
  await c.send(path, { ...close, handle: '@other' }, 'POST', 409);
  await c.send(path, close);
  await c.restart();
  assert.deepEqual((await c.get('reminders')).items.map((r) => r.platform), ['page']);
  assert.equal((await c.get('drafts/' + d.id)).variants[0].decision.status, 'approved');
  await c.send(path, { ...close, closed: false });
  assert.equal((await c.get('reminders')).items.length, 2);
  await c.send(path, close);
  data.variants[0].when = '2027-07-02T14:30';
  data.variants[1].when = '';
  await c.send('drafts/' + d.id, data, 'PUT');
  await c.send(path, close, 'POST', 409);
  assert.deepEqual((await c.get('reminders')).items.map((r) => r.status), ['Due Soon']);
  assert.equal((await c.get('drafts/' + d.id)).variants[0].decision, null);
  await c.send('drafts/' + d.id, {}, 'DELETE');
  assert.deepEqual((await c.get('reminders')).items, []);
});

test('loopback serves studio and workroom, denies external origins and unsupported routes', async (t) => {
  const c = await desk(t);
  for (const name of [
    '/',
    '/studio/main.mjs',
    '/studio/desk.css',
    '/studio/rules.mjs',
    '/app/index.html',
    '/app/ui.js',
  ])
    assert.equal((await fetch(c.url + name)).status, 200);
  assert.equal((await fetch(c.url + '/data/desk.sqlite')).status, 404);
  assert.equal(
    (await fetch(c.url + '/api/state', { headers: { Origin: 'https://example.org' } })).status,
    403,
  );
  assert.equal((await fetch(c.url + '/api/brands', { method: 'POST' })).status, 428);
  await c.send('publish', {}, 'POST', 404);
  await c.send('brands', Buffer.from('{'), 'POST', 400);
  assert.equal((await c.get('state')).rev, 0);
});

test('Serve is opt-in and keeps loopback and private HTTPS origins separate', async (t) => {
  const serveHost = ['studio','example','ts','net'].join('.');
  assert.throws(() => createDesk(undefined, { serveHost: '*' + serveHost.slice(6) }), /exact/);
  const local = await desk(t);
  const proxy = await desk(t, { serveHost });
  async function check(ctx, headers, expected, method = 'GET') {
    const req = request(ctx.url + '/api/brands', { method, headers });
    req.end();
    const [res] = await once(req, 'response');
    res.resume();
    assert.equal(res.statusCode, expected);
  }
  const forward = { Host: serveHost, 'X-Forwarded-Proto': 'https' };
  const Origin = 'https://' + serveHost;
  await check(local, forward, 403);
  await check(proxy, forward, 200);
  await check(proxy, { ...forward, Origin }, 428, 'POST');
  await check(proxy, { ...forward, Origin: proxy.url }, 403, 'POST');
  await check(proxy, { ...forward, Origin: 'https://other' + serveHost.slice(6) }, 403);
  await check(proxy, { ...forward, Host: 'other' + serveHost.slice(6) }, 403);
  await check(proxy, { Host: serveHost }, 403);
  await check(proxy, { Origin }, 403);
  await check(proxy, { Origin: proxy.url }, 200);
});

test('brand and draft CRUD survives restart and preserves identical titles', async (t) => {
  const c = await desk(t),
    b = await c.brand();
  await c.send('brands', { name: 'north', accounts }, 'POST', 422);
  const a = await c.send('drafts', post(b.id)),
    other = await c.send('drafts', post(b.id));
  await c.send('drafts/' + a.id, { ...a, caption: 'Changed' }, 'PUT');
  await c.restart();
  assert.equal((await c.get('drafts/' + a.id)).caption, 'Changed');
  assert.equal((await c.get('drafts/' + other.id)).caption, 'Shared');
  await c.send('brands/' + b.id, {}, 'DELETE', 422);
  for (const d of [a, other]) await c.send('drafts/' + d.id, {}, 'DELETE');
  await c.send('brands/' + b.id, {}, 'DELETE');
  assert.deepEqual(await c.get('brands'), []);
});

test('six generated variants and dry runs never take a caller-supplied account or consent', async (t) => {
  const c = await desk(t),
    b = await c.brand();
  const d = await c.send(
    'drafts',
    post(
      b.id,
      Object.keys(formats).map((platform) => ({
        platform,
        checked: true,
        handle: '@wrong',
        decision: { status: 'approved' },
      })),
    ),
  );
  assert.equal(d.variants.length, 6);
  for (const v of d.variants) {
    assert.equal(v.checked, false);
    assert.equal(v.decision, null);
    assert.equal(v.handle, accounts[formats[v.platform].network]);
    assert.equal(v.caption, 'Shared');
    assert.equal(connectors[v.platform].publish, undefined);
  }
  const runs = await c.get('drafts/' + d.id + '/dry-run');
  assert.ok(runs.every((r) => r.delivery === 'disabled'));
  assert.equal(runs.filter((r) => r.issues.length).length, 4);
  assert.equal(runs.find((r) => r.platform === 'x').payload.text, 'Shared');
  await c.send('drafts', post(b.id, [{ platform: 'x' }, { platform: 'x' }]), 'POST', 422);
  await c.send('drafts', post(b.id, [{ platform: 'other' }]), 'POST', 422);
});

test('real bytes, metadata, byte ranges, deduplication and cross-brand isolation', async (t) => {
  const c = await desk(t),
    b = await c.brand(),
    other = await c.brand('South');
  const file = await c.upload(b.id),
    twin = await c.upload(b.id);
  assert.equal(file.hash, twin.hash);
  assert.equal(file.width, 1);
  assert.equal(fs.readdirSync(join(c.dir, 'blobs')).length, 1);
  const url = c.url + '/api/media/' + file.id;
  const res = await fetch(url, { headers: { Range: 'bytes=1-7' } });
  assert.equal(res.status, 206);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), png.subarray(1, 8));
  assert.equal((await fetch(url, { headers: { Range: 'bytes=400-' } })).status, 416);
  await c.restart();
  assert.deepEqual(Buffer.from(await (await fetch(c.url + '/api/media/' + file.id)).arrayBuffer()), png);
  await c.send('drafts', post(other.id, [{ platform: 'x', media: file.id }]), 'POST', 422);
  await c.send('drafts', post(b.id, [{ platform: 'x', media: file.id }]));
  await c.send('media/' + file.id, {}, 'DELETE', 422);
  await c.send('media/' + twin.id, {}, 'DELETE');
  await c.send('media?brand=' + b.id + '&name=fake.mp4', Buffer.from('not video'), 'POST', 415);
  assert.equal(fs.readdirSync(join(c.dir, 'blobs')).length, 1);
});

test('concurrent writes have one winner and stale Undo cannot replace it', async (t) => {
  const c = await desk(t),
    b = await c.brand(),
    rev = c.rev;
  const statuses = await Promise.all(
    Array.from({ length: 8 }, (_, i) =>
      fetch(c.url + '/api/drafts', {
        method: 'POST',
        headers: { 'If-Match': String(rev) },
        body: JSON.stringify({ ...post(b.id), title: 'copy ' + i }),
      }).then((r) => r.status),
    ),
  );
  assert.deepEqual(statuses.sort(), [200, 409, 409, 409, 409, 409, 409, 409]);
  await c.send('undo', {}, 'POST', 409, rev);
  assert.equal((await c.get('drafts')).length, 1);
});

test('review is specific to account, reviewer, cut and time, with sibling independence', async (t) => {
  const c = await desk(t),
    b = await c.brand();
  const d = await c.send(
    'drafts',
    post(b.id, [{ platform: 'x', when: '2027-02-02T13:30' }, { platform: 'page' }]),
  );
  const base = 'drafts/' + d.id;
  assert.equal((await c.get('calendar'))[0].status, 'held');
  await c.send(base + '/x/review', proof(d), 'POST', 422);
  await c.send(base + '/x/check', { ...proof(d), handle: '@wrong' }, 'POST', 409);
  await c.send(base + '/x/check', proof(d));
  await c.send(base + '/x/review', { ...proof(d), reviewer: 'Other' }, 'POST', 422);
  await c.send(base + '/x/review', { ...proof(d), status: 'changes', note: 'Try again' });
  await c.send(base + '/x/review', proof(d));
  d.variants[1].caption = 'New page copy';
  const edited = await c.send(base, d, 'PUT');
  assert.equal(edited.variants[0].decision.version, 1);
  assert.equal(edited.history.length, 2);
  assert.equal((await c.get('calendar'))[0].status, 'ready locally');
  edited.variants[0].when = '2027-02-02T13:35';
  const changed = await c.send(base, edited, 'PUT');
  assert.equal(changed.variants[0].decision, null);
  assert.equal((await c.get('calendar'))[0].status, 'held');
  await c.send(base + '/x/check', proof(d), 'POST', 409);
  await approve(c, changed);
  await c.send('brands/' + b.id, { ...b, accounts: { ...accounts, x: '@different' } }, 'PUT');
  assert.equal((await c.get(base)).variants[0].checked, false);
});
test('unresolved warnings prevent approval, even over HTTP', async (t) => {
  const c = await desk(t),
    b = await c.brand();
  const d = await c.send('drafts', post(b.id, [{ platform: 'x', caption: 'a'.repeat(281) }]));
  await c.send('drafts/' + d.id + '/x/check', proof(d));
  await c.send('drafts/' + d.id + '/x/review', proof(d), 'POST', 422);
});
test('backup restores missing media, resets approval and rejects a damaged copy', async (t) => {
  const c = await desk(t),
    b = await c.brand(),
    m = await c.upload(b.id);
  const d = await c.send('drafts', post(b.id, [{ platform: 'x', media: m.id }]));
  await approve(c, d);
  const copy = await c.send('backups', {}, 'POST', 201);
  await c.send('drafts/' + d.id, {}, 'DELETE');
  fs.unlinkSync(join(c.dir, 'blobs', m.hash));
  await c.restart();
  const restore = 'backups/' + copy.id + '/restore';
  await c.send(restore);
  assert.deepEqual(fs.readFileSync(join(c.dir, 'blobs', m.hash)), png);
  assert.equal((await c.get('drafts/' + d.id)).variants[0].decision, null);
  fs.appendFileSync(join(c.dir, 'backups', copy.id, 'workspace.json'), 'x');
  await c.send(restore, {}, 'POST', 409);
  assert.equal((await c.get('state')).rev, c.rev);
  await c.send('undo');
  assert.equal((await c.get('drafts')).length, 0);
});

test('measurements retain the original caption, source and period through edits', async (t) => {
  const c = await desk(t),
    b = await c.brand(),
    d = await c.send('drafts', post(b.id));
  const data = {
    ...proof(d),
    source: 'item-9',
    platform: 'x',
    start: '2026-11-01',
    end: '2026-11-02',
    views: 0,
  };
  const path = 'drafts/' + d.id + '/results';
  for (const bad of [{ views: null }, { views: -1 }, { start: '2026-02-30' }, { end: '2026-10-31' }])
    await c.send(path, { ...data, ...bad }, 'POST', 422);
  await c.send(path, data);
  await c.send(path, data, 'POST', 409);
  d.variants[0].caption = 'Next';
  await c.send('drafts/' + d.id, d, 'PUT');
  const [row] = await c.get('results');
  assert.equal(row.caption, 'Shared');
  assert.equal(row.views, 0);
  assert.equal(row.version, 1);
});
test('format checks reject wrong crops, long Shorts, excess tags, comments and ambiguous CT slots', () => {
  const v = { title: 'Story', caption: 'Caption', comment: '', platform: 'shorts' };
  const m = { width: 720, height: 1280, seconds: 180, type: 'video/mp4' };
  assert.deepEqual(checks(v, m), []);
  assert.ok(checks(v, { ...m, seconds: 181 }).length);
  assert.ok(checks({ ...v, platform: 'long' }, m).length);
  assert.ok(checks({ ...v, platform: 'reels', caption: '#a #b #c #d #e', comment: '#f' }, m).length);
  assert.ok(checks({ ...v, platform: 'tiktok', comment: 'test' }, m).length);
  assert.equal(centralInstant('2026-11-01T01:30'), null);
  assert.equal(centralInstant('2026-03-08T02:20'), null);
  assert.ok(centralInstant('2026-11-01T02:30'));
});

test('live panel follows the clock without losing edits and opens the exact same-title destination across brands', async (t) => {
  const { JSDOM } = require('jsdom');
  const when = '2027-04-07T11:00';
  let time = centralInstant(when) - 1000;
  const c = await desk(t, {
    now: () => time,
    readPortfolio: async () => ({
      sampledAt: time, projects: [{ name: '<img src=x>', available: true, head: 'a'.repeat(40) }],
      queue: { available: true, nodes: [{ name: 'Studio', reachable: true, gpuUsed: 1, gpuSlots: 2 }],
        tickets: [{ name: 'Clip', lane: 'Stage', kind: 'gpu', state: 'running', node: 'Studio' }] },
    }),
  });
  const north = await c.brand(), south = await c.brand('South');
  await c.send('drafts', post(north.id));
  const draft = await c.send('drafts', post(south.id, [{ platform: 'x' }, { platform: 'page', when }]));
  const html = await (await fetch(c.url + '/studio/legacy.html')).text();
  const win = new JSDOM(html, { url: c.url, pretendToBeVisual: true }).window;
  const doc = win.document;
  const nativeFetch = global.fetch;
  let tick;
  win.setInterval = (fn) => { tick = fn; };
  const globals = { window: win, document: doc, Event: win.Event, confirm: () => false,
    fetch: (path, opts) => nativeFetch(new URL(path, c.url), opts) };
  const old = Object.fromEntries(Object.keys(globals).map((k) => [k, global[k]]));
  Object.assign(global, globals);
  t.after(() => {
    win.close();
    Object.assign(global, old);
  });
  async function until(ok) {
    for (let i = 0; i < 300 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
    assert.ok(ok(), doc.getElementById('notice').textContent);
  }
  await import('../studio/legacy.mjs?panel=' + Math.random());
  const reminders = doc.getElementById('reminders');
  await until(() => reminders.textContent.includes('Due Soon') && doc.getElementById('jobs'));
  assert.match(doc.getElementById('sources').textContent, /1 \/ 2 in use/);
  assert.equal(doc.querySelector('#sources img'), null);
  doc.querySelector('[data-action="new"]').click();
  await until(() => !doc.getElementById('shell').inert);
  const title = doc.getElementById('title');
  title.value = 'Keep this';
  title.dispatchEvent(new win.Event('input', { bubbles: true }));
  time += 2000;
  tick();
  await until(() => reminders.textContent.includes('Overdue'));
  reminders.querySelector('button').click();
  await until(() => !doc.getElementById('shell').inert);
  assert.equal(doc.getElementById('title').value, 'Keep this');
  global.confirm = () => true;
  reminders.querySelector('button').click();
  await until(() => !doc.getElementById('shell').inert);
  assert.equal(win.location.hash, '#draft/' + draft.id);
  assert.equal(doc.getElementById('brand').value, south.id);
  assert.equal(doc.activeElement.id, 'destination-page');
  doc.querySelector('[data-action="reminder"]').click();
  await until(() => reminders.textContent.includes('No open alerts'));
  assert.ok((await c.get('drafts/' + draft.id)).variants[1].reminderClosedAt);
});

test('DOM controller through HTTP keeps custom captions, exact reload target and review holds', async (t) => {
  const { JSDOM } = require('jsdom');
  const c = await desk(t);
  const nativeFetch = global.fetch;
  const html = await (await fetch(c.url + '/studio/legacy.html')).text();
  let win;
  const $ = (id) => win.document.getElementById(id);
  async function mount(url) {
    win?.close();
    win = new JSDOM(html, { url }).window;
    Object.assign(global, {
      window: win,
      document: win.document,
      confirm: () => true,
      Event: win.Event,
      fetch: (path, opts) => nativeFetch(new URL(path, c.url), opts),
    });
    await import('../studio/legacy.mjs?mount=' + Math.random());
  }
  t.after(() => {
    global.fetch = nativeFetch;
    win.close();
  });
  function fill(id, value) {
    $(id).value = value;
    $(id).dispatchEvent(new win.Event('input', { bubbles: true }));
  }
  async function click(a, id = '', expectedError = false) {
    const btn = win.document.querySelector('[data-action="' + a + '"][data-id="' + id + '"]');
    assert.ok(btn, 'missing ' + a + ' ' + id + ' ' + $('notice').textContent);
    btn.click();
    for (let i = 0; i < 500 && $('shell').inert; i++) await new Promise((r) => setTimeout(r, 5));
    assert.ok(!$('shell').inert);
    assert.equal($('notice').className === 'error', expectedError, $('notice').textContent);
  }
  await mount(c.url);
  fill('name', 'North');
  fill('x', '@north');
  fill('facebook', '@page');
  await click('brand');
  await click('go', 'Media');
  Object.defineProperty($('file'), 'files', { value: [new File([png], 'cover.png')] });
  await click('upload');
  const [file] = await c.get('media');
  await click('from', file.id);
  fill('title', 'Same');
  fill('base', 'Base');
  $('use-x').click();
  $('use-page').click();
  fill('reviewer', 'Partner');
  fill('x-caption', 'Custom');
  fill('x-time', '2027-03-23T12:30');
  await click('save');
  const url = win.location.href;
  const [d] = await c.get('drafts');
  assert.equal(d.variants[0].media, file.id);
  await click('check', 'x');
  await click('approved', 'x');
  await click('edit', d.id);
  fill('base', 'Custom');
  await click('save');
  await mount(url);
  await click('edit', d.id);
  fill('base', 'New');
  assert.equal($('x-caption').value, 'Custom');
  assert.equal($('page-caption').value, 'New');
  await click('save');
  await click('go', 'Drafts');
  await click('new');
  fill('title', 'Same');
  fill('base', 'Other');
  $('use-x').click();
  await click('save');
  await mount(url);
  assert.ok($('shell').textContent.includes('Custom'));
  await click('dry', d.id);
  assert.match($('payload').textContent, /disabled/);
  await click('edit', d.id);
  fill('x-caption', 'Changed');
  await click('save');
  await click('go', 'Calendar');
  assert.match($('shell').textContent, /held/);
  await click('open', d.id);
  await click('edit', d.id);
  fill('x-caption', 'Do not lose this');
  await c.send('brands', { name: 'New brand', accounts }, 'POST', 200, (await c.get('state')).rev);
  await click('save', '', true);
  assert.equal($('x-caption').value, 'Do not lose this');
  assert.match($('notice').textContent, /newer save/);
});

test('tampered or missing media blocks signoff, dry run and local queue', async (t) => {
  const c = await desk(t),
    b = await c.brand(),
    m = await c.upload(b.id);
  const d = await c.send('drafts', post(b.id, [{ platform: 'x', media: m.id, when: '2027-02-02T13:30' }]));
  const file = join(c.dir, 'blobs', m.hash);
  await approve(c, d);
  fs.writeFileSync(file, Buffer.alloc(m.bytes));
  const path = 'drafts/' + d.id;
  assert.equal((await fetch(c.url + '/api/' + path + '/dry-run')).status, 409);
  await c.send(path + '/x/review', proof(d), 'POST', 409);
  fs.unlinkSync(file);
  assert.equal((await c.get('calendar'))[0].status, 'held');
});
test('X estimates weighted emoji and links and rejects a long variant', () => {
  const v = { platform: 'x', caption: '🟢'.repeat(140), comment: '' };
  assert.deepEqual(checks(v), []);
  assert.ok(checks({ ...v, caption: v.caption + 'a' }).length);
  assert.deepEqual(checks({ ...v, caption: 'https://example.org/' + 'a'.repeat(300) }), []);
});

test('a result can seed a new draft only in its original workspace', async (t) => {
  const c = await desk(t),
    a = await c.brand(),
    b = await c.brand('South');
  const d = await c.send('drafts', post(a.id));
  const result = await c.send('drafts/' + d.id + '/results', {
    ...proof(d),
    source: 'post-17',
    platform: 'x',
    start: '2026-11-01',
    end: '2026-11-02',
    views: 42,
  });
  await c.send('drafts', { ...post(b.id), sourceResult: result.id }, 'POST', 422);
  const next = await c.send('drafts', { ...post(a.id), sourceResult: result.id });
  await c.send('drafts/' + d.id, {}, 'DELETE');
  const retained = await c.send('drafts/' + next.id, { ...next, sourceResult: '' }, 'PUT');
  assert.equal(retained.sourceResult, result.id);
  assert.equal((await c.get('results/' + result.id)).draft, d.id);
});

test('channel lock survives reload and excludes other episodes, shortcuts and actions', async t => {
  const { JSDOM } = require('jsdom');
  const { scoped, scopeFrom, rail, calendar } = require('../studio/channels.mjs');
  const { channelOf } = require('../studio/workspace.mjs');
  const win = new JSDOM('<body><header></header>', { url: 'http://localhost/?channel=alpha' }).window;
  const before = global.window;
  global.window = win;
  t.after(() => { global.window = before; win.close(); });
  const d = { items: [{ id: 'a', vertical: 'alpha', owner: true }, { id: 'b', vertical: 'beta', title: 'Other title' }],
    verticals: ['alpha','beta','c','d','e','f'].map(id => ({ id, label: id, niche: id === 'beta' ? 'Travel' : 'Food' })),
    week: { days: Array.from({length:7}, () => ({ items: [{ vertical: 'beta', title: 'Other title' }] })) }, agents: [] };
  rail(d, scopeFrom(d), win.document.querySelector('header'));
  win.history.replaceState(null, '', '/');
  assert.equal(scopeFrom(d), 'alpha');
  const list = scoped(d, scopeFrom(d));
  assert.deepEqual(list.items.map(i => i.id), ['a']);
  assert.equal(channelOf(d,{ item: 'b', group:'alpha' }), 'beta');
  assert.doesNotMatch(calendar(list), /Other title/);
  assert.match(calendar({...d,verticals:[]}), /Other title/);
  assert.equal(win.document.querySelectorAll('details').length, 2);
  const check = doc => {
    assert.equal(doc.querySelector('kbd'), null);
    assert.doesNotMatch(doc.body.textContent, /keyboard shortcuts/i);
  };
  check(win.document);
  win.document.body.insertAdjacentHTML('beforeend', '<kbd>A</kbd>');
  assert.throws(() => check(win.document));
  win.document.querySelector('kbd').replaceWith('Keyboard shortcuts');
  assert.throws(() => check(win.document));
});

test('retiring a workspace concept holds the calendar and prevents a second approval',async t=>{
  const c=await desk(t), b=await c.brand();
  const d=await c.send('drafts',post(b.id,[{platform:'x',caption:'Frozen atlas',when:'2027-02-02T13:30'}]));
  await approve(c,d);
  assert.equal((await c.get('calendar'))[0].status,'ready locally');
  fs.writeFileSync(join(c.dir,'KILLED-CONCEPTS.json'),JSON.stringify({schema_version:1,
    killed_concepts:[{id:'cold',scope:'global',banned_patterns:['frozen atlas']}]}));
  await c.restart();
  assert.equal((await c.get('calendar'))[0].status,'held');
  const row=await c.get('drafts/'+d.id);
  assert.equal(row.history.length,1);
  assert.equal(row.variants[0].decision,undefined);
  await c.send('drafts/'+d.id+'/x/review',proof(d),'POST',409);
  await c.send('drafts',{...post(b.id),metadata:{concept:'Frozen atlas'}},'POST',409);
  await c.send('drafts/'+d.id,{...row,concept_id:'cold'},'PUT',409);
});
