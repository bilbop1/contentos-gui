const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { once } = require('node:events');
const { pathToFileURL } = require('node:url');
const { createDesk } = require('../server/index.mjs');
const { loadConfig } = require('../server/config.mjs');
const { centralInstant } = require('../studio/rules.mjs');

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  'base64',
);
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900"><rect width="1600" height="900" fill="#123"/></svg>';

// A private adapter lists finished files. The desk must never echo their locations.
function fixture(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'shelf-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const media = join(dir, 'finished');
  fs.mkdirSync(media);
  const clip = join(media, 'take-one.mp4');
  const alt = join(media, 'take-two.mp4');
  fs.writeFileSync(clip, Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 251)));
  fs.writeFileSync(alt, Buffer.alloc(2048, 7));
  fs.writeFileSync(join(media, 'card.svg'), svg);
  fs.writeFileSync(join(media, 'still.png'), png);
  const adapter = join(dir, 'adapter.mjs');
  const files = { clip, alt, card: join(media, 'card.svg'), still: join(media, 'still.png') };
  fs.writeFileSync(
    adapter,
    `const f = ${JSON.stringify(files)};
export async function read() {
  return {
    verticals: [{ id: 'second', label: 'Harbor Kitchen', priority: 2 }, { id: 'first', label: 'Northlight Motors', priority: 1 }],
    items: [
      { id: 'card', package:{sha256:'${require('node:crypto').createHash('sha256').update(svg).digest('hex')}',readyForOwner:true,blindCouncilVerdict:'pass'}, vertical: 'second', title: 'Card', file: f.card, owner: true, status: { tone: 'pass', label: 'Ready' },
        receipt: 'Gate clear', recommendation: { action: 'approve', label: 'Approve for the test', why: 'Clears the gate.' },
        verdict: 'Gate passed with the full caption written.', ifSkipped: 'It stays out of the batch.',
        post: { platform: 'facebook', format:'text', account: 'Harbor Kitchen', copy: 'Hook line for the feed.\\n\\n1 cup stock\\n2 onions\\n\\n1. Step one.\\n2. Step two is the last line.',
          comment: 'Pinned note about the stock.', copyStatus: 'Passes the copy gate', provenance: 'Original card',
          rights: { tone: 'pass', label: 'Original', line: 'No third-party image' }, gate: [{ rule: 'Recipe in caption', tone: 'pass', note: 'Full recipe' }] } },
      { id: 'still', vertical: 'second', title: 'Still', file: f.still, owner: true, blocked: 'Gate rule 1 blocks approval.',
        status: { tone: 'fail', label: 'Gate hold' }, recommendation: { action: 'hold', label: 'Swap image' } },
      { id: 'scene', vertical: 'first', title: 'Scene', file: f.clip, takes: [{ label: 'T1', file: f.clip }, { label: 'T2', file: f.alt }],
        markers: [{ seconds: 1, label: 'Impact', kind: 'impact' }], status: { tone: 'hold', label: 'Control' } },
      { id: 'missing', vertical: 'first', title: 'Gone', file: f.clip + '.absent' },
    ],
    agents: [{ vertical: 'first', who: 'Lead', line: 'Rendering the recut', at: 1700000000000 }],
  };
}`,
  );
  return { dir, files, adapter };
}
async function desk(t, adapter, options = {}) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'desk-'));
  options.prepare?.(dir);
  const config = loadConfig(dir, '');
  config.artifacts = adapter;
  const server = createDesk(dir, { config, ...options });
  server.keepAliveTimeout = 30000; // Longer than the approval undo window.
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
  const get = async (path) => (await fetch(url + '/api/' + path)).json();
  async function send(path, body, rev, method = 'POST', expected = 200) {
    if (body?.action==='approve' && !body.packageHash) {
      const item=(await get('inbox')).items.find(i=>i.id===path.split('/')[1]);
      body={hash:item.hash,packageHash:item.package?.signature,...body};
    }
    const res = await fetch(url + '/api/' + path, {
      method,
      headers: { 'If-Match': String(rev), 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json();
    assert.equal(res.status, expected, path + ' ' + JSON.stringify(data));
    return data;
  }
  return { url, dir, get, send };
}

test('artifact index streams bytes by hash with ranges and never exposes file locations', async (t) => {
  const f = fixture(t);
  const c = await desk(t, f.adapter);
  const raw = await (await fetch(c.url + '/api/artifacts')).text();
  assert.ok(!raw.includes(f.dir.replaceAll('\\', '\\\\')) && !raw.includes('take-one') && !raw.includes('"file"'));
  const index = JSON.parse(raw);
  assert.equal(index.items.length, 4);
  assert.ok(index.items.every((a) => /^[0-9a-f]{64}$/.test(a.hash)));
  const clip = index.items.find((a) => a.item === 'first.scene' && !a.label);
  const res = await fetch(c.url + clip.stream, { headers: { Range: 'bytes=10-19' } });
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('accept-ranges'), 'bytes');
  assert.deepEqual([...Buffer.from(await res.arrayBuffer())], Array.from({ length: 10 }, (_, i) => (i + 10) % 251));
  assert.equal((await fetch(c.url + clip.stream, { headers: { Range: 'bytes=9000-' } })).status, 416);
  assert.equal((await fetch(c.url + '/api/artifacts/' + 'f'.repeat(64) + '/stream')).status, 404);
  assert.equal((await fetch(c.url + '/api/artifacts/..%2F..%2Fsecret/stream')).status, 404);
  const card = index.items.find((a) => a.item === 'second.card');
  assert.equal(card.width, 1600);
  const poster = await fetch(c.url + card.poster);
  assert.equal(poster.status, 200);
  assert.equal(poster.headers.get('content-type'), 'image/svg+xml');
  const still = await fetch(c.url + index.items.find((a) => a.item === 'second.still').poster);
  assert.equal(still.status, 200);
  assert.equal(still.headers.get('content-type'), 'image/jpeg');
  fs.appendFileSync(f.files.clip, 'changed');
  assert.equal((await fetch(c.url + clip.stream)).status, 409);
});

test('inbox decisions are scoped, idempotent, revision-checked and never revive consent', async (t) => {
  const f = fixture(t);
  const c = await desk(t, f.adapter);
  const box = await c.get('inbox');
  assert.deepEqual(box.verticals.map((v) => v.id), ['first', 'second']);
  assert.equal(box.items[0].vertical, 'first');
  assert.equal(box.owner, 1);
  assert.equal(box.complete, true);
  assert.equal(box.week.dated, 0);
  const scene = box.items.find((i) => i.id === 'first.scene');
  assert.equal(scene.takes.length, 2);
  assert.deepEqual(scene.modes, ['cut', 'compare', 'crop']);
  assert.equal(scene.notes[0].label, 'Impact');
  assert.ok(box.agents.some((a) => a.line === 'Rendering the recut'));
  await c.send('inbox/first.scene/decide',{action:'approve',hash:'a'.repeat(64)},0,'POST',409);
  const key = 'decision-key-0001';
  const first = await c.send('inbox/second.card/decide', { action: 'approve', key }, 0);
  assert.equal((await c.send('inbox/second.card/decide', { action: 'approve', key }, 0)).rev, first.rev);
  await c.send('inbox/second.card/decide', { action: 'hold' }, 0, 'POST', 409);
  await c.send('inbox/second.still/decide', { action: 'approve' }, 0, 'POST', 409);
  await c.send('inbox/second.still/decide', { action: 'fix' }, 0, 'POST', 422);
  const held = await c.send('inbox/second.still/decide', { action: 'hold', note: 'Swap the photo' }, 0);
  let now = await c.get('inbox');
  assert.equal(now.owner, 0);
  assert.equal(now.items.find((i) => i.id === 'second.card').decision.action, 'approve');
  await c.send('inbox/second.card/decision', undefined, held.rev, 'DELETE', 409);
  await c.send('inbox/second.card/decision', undefined, first.rev, 'DELETE');
  now = await c.get('inbox');
  assert.equal(now.items.find((i) => i.id === 'second.card').decision, null);
  assert.equal(now.items.find((i) => i.id === 'second.still').decision.action, 'hold');
  const again = await c.send('inbox/second.card/decide', { action: 'approve' }, first.rev);
  const later = await c.send('inbox/second.card/decide', { action: 'hold' }, again.rev);
  await c.send('inbox/second.card/decision', undefined, later.rev, 'DELETE');
  assert.equal((await c.get('inbox')).items.find((i) => i.id === 'second.card').decision, null);
  const pinned = await c.send('inbox/first.scene/decide', { action: 'fix', note: 'Camera dips', seconds: 1.5, x: 0.4, y: 0.6, hash: scene.takes[1].hash }, 0);
  const note = (await c.get('inbox')).items.find((i) => i.id === 'first.scene').notes.find((n) => n.label === 'Camera dips');
  assert.deepEqual([note.seconds, note.x, note.y, note.hash], [1.5, 0.4, 0.6, scene.takes[1].hash]);
  assert.ok(pinned.rev > later.rev);
  assert.equal((await c.get('state')).rev, 0);
  const brand = await c.send('brands', { name: 'Harbor', accounts: { x: '@harbor' } }, 0);
  await c.send('undo', {}, brand.rev);
  assert.equal((await c.get('inbox')).items.find((i) => i.id === 'second.still').decision.action, 'hold');
});

test('inbox surfaces a cross-brand same-handle clash and dates the week in Central Time', async (t) => {
  const f = fixture(t);
  const when = '2027-05-04T14:00';
  const c = await desk(t, f.adapter, { now: () => centralInstant(when) - 3 * 3600000 });
  let rev = 0;
  const brand = async (name) => {
    const r = await c.send('brands', { name, accounts: { x: '@shared' } }, rev);
    rev = r.rev;
    return r.result;
  };
  const a = await brand('Northlight'),
    b = await brand('Harbor');
  for (const [id, time] of [[a.id, when], [b.id, '2027-05-04T14:20']]) {
    const r = await c.send('drafts', { title: 'Teaser ' + time, project: 'P', reviewer: 'R', brand: id, caption: 'C', variants: [{ platform: 'x', when: time }] }, rev);
    rev = r.rev;
  }
  const box = await c.get('inbox');
  const clashes = box.items.filter((i) => i.id.startsWith('clash.'));
  assert.equal(clashes.length, 2);
  assert.ok(clashes.every((i) => i.owner && i.status.tone === 'fail' && /Another brand is posting to @shared/.test(i.receipt)));
  assert.equal(box.week.dated, 2);
  assert.equal(box.week.conflicts, 2);
  const today = box.week.days[0];
  assert.equal(today.label, 'Today');
  assert.deepEqual(today.items.map((r) => [r.time, r.hiddenConflicts]), [['2:00 PM CT', 1], ['2:20 PM CT', 1]]);
});

test('studio landing has no form fields, delays each decision and U cancels without saving', async (t) => {
  const { JSDOM } = require('jsdom');
  const f = fixture(t);
  const c = await desk(t, f.adapter);
  const html = (await (await fetch(c.url + '/')).text()).replace('<html lang="en">', '<html lang="en" data-delay="120">');
  const win = new JSDOM(html, { url: c.url, pretendToBeVisual: true }).window;
  const calls = [];
  const nativeFetch = global.fetch;
  const globals = {
    window: win,
    document: win.document,
    confirm: () => assert.fail('confirm() is not allowed'),
    fetch: (path, opts) => {
      calls.push([opts?.method ?? 'GET', String(path)]);
      return nativeFetch(new URL(path, c.url), opts);
    },
  };
  const old = Object.fromEntries(Object.keys(globals).map((k) => [k, global[k]]));
  Object.assign(global, globals);
  t.after(() => {
    win.close();
    Object.assign(global, old);
  });
  const doc = win.document;
  const wait = async (ok, ms = 3000) => {
    for (let i = 0; i < ms / 10 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(ok());
  };
  await import(pathToFileURL(join(__dirname, '../studio/main.mjs')).href + '?landing=' + Math.random());
  await wait(() => doc.querySelectorAll('.card[data-id]').length === 3);
  assert.equal(doc.querySelectorAll('input, textarea, select, form').length, 0);
  assert.ok([...doc.querySelectorAll('.card img.fg')].every((img) => img.getAttribute('src').startsWith('/api/artifacts/')));
  // Calls come first and agent-owned work sits in its own quiet zone below them.
  assert.deepEqual([...doc.querySelectorAll('.z-needs .lane')].map((l) => l.dataset.lane), ['second']);
  assert.deepEqual([...doc.querySelectorAll('.z-held .lane')].map((l) => l.dataset.lane), ['first','second']);
  assert.ok(doc.querySelector('.z-needs').compareDocumentPosition(doc.querySelector('.z-held')) & win.Node.DOCUMENT_POSITION_FOLLOWING);
  // Open calls come first with a live momentum meter and no numbered badge clutter.
  assert.match(doc.querySelector('.now-head h1').textContent, /1 call left/);
  assert.ok(doc.querySelector('.now-head .momentum .mom-track'));
  assert.deepEqual([...doc.querySelectorAll('.card.call')].map((c) => c.dataset.id), ['second.card']);
  assert.equal(doc.querySelectorAll('.card.call .ord').length, 0);
  assert.equal(doc.querySelector('.card[data-id="first.scene"]').classList.contains('call'), false);
  assert.equal(doc.querySelector('.card[data-id="first.scene"] [data-do]'), null);
  // Actions live under the artwork, never on it. Zero visible keybind chrome (<kbd>) anywhere.
  assert.equal(doc.querySelectorAll('kbd').length, 0);
  assert.equal(doc.querySelectorAll('.poster button, .poster .act').length, 0);
  const primary = doc.querySelector('.card[data-id="second.card"] .act.primary');
  assert.match(primary.textContent, /Approve/);
  assert.match(doc.querySelector('.card[data-id="second.card"] .skip').textContent,/stays here until you decide/);
  assert.match(doc.querySelector('.card[data-id="second.still"]').textContent, /Still cooking/);
  assert.equal(doc.querySelector('.card.sel').dataset.id, 'second.card');
  assert.equal(doc.querySelector('.card[data-id="second.still"] [data-do="approve"]'), null);
  // Pointer-first right-click opens the tactile Radial Action Wheel with 0 keycaps and closes cleanly.
  const firstCardEl = doc.querySelector('.card[data-id="second.card"]');
  firstCardEl.dispatchEvent(new win.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
  assert.ok(doc.querySelector('.radial .rad-wheel'));
  assert.equal(doc.querySelectorAll('.radial .rad-slot').length, 4);
  assert.equal(doc.querySelectorAll('kbd').length, 0);
  doc.querySelector('.rad-scrim').click();
  assert.equal(doc.querySelector('.radial'), null);
  primary.click();
  assert.ok(doc.querySelector('.card[data-id="second.card"]').classList.contains('pending'));
  assert.match(doc.querySelector('.momentum .mom-lbl').textContent, /1 of 1 cleared/);
  assert.match(doc.getElementById('toasts').textContent, /Approved · Card/);
  assert.equal(doc.querySelectorAll('kbd').length, 0);
  doc.querySelector('#toasts [data-act="undo"]').click();
  assert.ok(!doc.querySelector('.card[data-id="second.card"]').classList.contains('pending'));
  await new Promise((r) => setTimeout(r, 250));
  assert.equal((await c.get('inbox')).items.find((i) => i.id === 'second.card').decision, null);
  assert.ok(!calls.some(([m, p]) => m === 'POST'));
  doc.querySelector('.card[data-id="second.card"] .act.primary').click();
  await wait(() => calls.some(([m, p]) => m === 'POST' && p.includes('second.card/decide')));
  await wait(() => doc.querySelector('.card[data-id="second.card"]').classList.contains('d-approve') && !doc.querySelector('.card.pending'));
  const saved = (await c.get('inbox')).items.find((i) => i.id === 'second.card').decision;
  assert.equal(saved.action, 'approve');
  const video = (await c.get('inbox')).items.find(i=>i.id==='first.scene');
  await c.send('item-state',{itemId:video.id,sha256:video.hash,state:'working',reason:'Fix the opening sound.'},0);
  await wait(()=>doc.querySelector('.sent-card[data-cut=working]'));
  assert.match(doc.querySelector('.sent-card').textContent,/Being fixed.*Fix the opening sound\./s);
  assert.ok(!calls.some(([, p]) => p.includes('/api/undo') || p.includes('/restore')));
  assert.equal(doc.querySelectorAll('input, textarea, select').length, 0);
});

test('a crop preset is a local framing note per take that never touches a decision', async (t) => {
  const f = fixture(t);
  const c = await desk(t, f.adapter);
  const scene = (await c.get('inbox')).items.find((i) => i.id === 'first.scene');
  const hash = scene.takes[1].hash;
  assert.deepEqual(scene.crops, {});
  await c.send('inbox/first.scene/decide', { action: 'crop', hash }, 0, 'POST', 422);
  await c.send('inbox/first.scene/decide', { action: 'crop', x: 1.4, hash }, 0, 'POST', 422);
  await c.send('inbox/first.scene/decide', { action: 'crop', x: 0.42, hash }, 0);
  await c.send('inbox/first.scene/decide', { action: 'crop', x: 0.61, hash }, 99);
  const box = await c.get('inbox');
  const now = box.items.find((i) => i.id === 'first.scene');
  assert.deepEqual(Object.keys(now.crops), [hash]);
  assert.equal(now.crops[hash].focal, 0.61);
  assert.ok(Number.isFinite(now.crops[hash].at));
  assert.deepEqual([now.rev, now.decision, box.owner], [0, null, 1]);
  assert.ok(!now.notes.some((n) => /crop/i.test(n.label)));
  const held = await c.send('inbox/first.scene/decide', { action: 'hold' }, 0);
  assert.equal((await c.get('inbox')).items.find((i) => i.id === 'first.scene').rev, held.rev);
  assert.equal((await c.get('state')).rev, 0);
  await c.send('inbox/first.scene/publish', { action: 'crop', x: 0.5, hash }, 0, 'POST', 404);
});

test('the stage gives a still one verdict, its whole caption and the same primary action, with no video tabs', async (t) => {
  const { JSDOM } = require('jsdom');
  const f = fixture(t);
  const c = await desk(t, f.adapter);
  const box = await c.get('inbox');
  const card = box.items.find((i) => i.id === 'second.card');
  assert.equal(card.verdict, 'Check the caption and photo before you approve.');
  assert.equal(card.post.comment, 'Pinned note about the stock.');
  assert.deepEqual(card.modes, ['cut', 'crop', 'post']);
  assert.equal(box.agents.find((a) => a.who === 'Lead').at, 1700000000000);
  const html = (await (await fetch(c.url + '/')).text()).replace('<html lang="en">', '<html lang="en" data-delay="120">');
  const win = new JSDOM(html, { url: c.url, pretendToBeVisual: true }).window;
  const nativeFetch = global.fetch;
  const globals = {
    window: win,
    document: win.document,
    confirm: () => assert.fail('confirm() is not allowed'),
    fetch: (path, opts) => nativeFetch(new URL(path, c.url), opts),
  };
  const old = Object.fromEntries(Object.keys(globals).map((k) => [k, global[k]]));
  Object.assign(global, globals);
  t.after(() => {
    win.close();
    Object.assign(global, old);
  });
  const doc = win.document;
  const wait = async (ok, ms = 3000) => {
    for (let i = 0; i < ms / 10 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(ok());
  };
  await import(pathToFileURL(join(__dirname, '../studio/main.mjs')).href + '?stage=' + Math.random());
  await wait(() => doc.querySelectorAll('.card[data-id]').length === 3);
  doc.querySelector('.card[data-id="second.card"] [data-open]').click();
  await wait(() => doc.querySelector('.stage'));
  // A still opens on its post. Cut and Crop are video tools, so no mode switcher is drawn at all.
  assert.ok(doc.querySelector('.stage.m-post'));
  assert.equal(doc.querySelector('.modes'), null);
  assert.equal(doc.querySelectorAll('.stage video, .stage input').length, 0);
  assert.equal(doc.querySelectorAll('.r-verdict .v-line').length, 1);
  assert.equal(doc.querySelector('.v-line').textContent, 'Check the caption and photo before you approve.');
  assert.equal(doc.querySelector('.r-more').open, false);
  assert.doesNotMatch(doc.querySelector('.r-head').textContent, /[0-9a-f]{8}/);
  // The complete caption is on screen beside the preview, last line and pinned comment included.
  const sheet = doc.querySelector('.copy-sheet');
  assert.match(sheet.querySelector('.copy-body').textContent, /Hook line for the feed\..*2 onions.*Step two is the last line\./s);
  assert.match(sheet.querySelector('.cs-block.pinned').textContent, /Pinned note about the stock\./);
  assert.doesNotMatch(doc.querySelector('.rail').textContent, /packet|placeholder/i);
  const primary = doc.querySelector('.rail-foot .btn.primary');
  assert.match(primary.textContent, /Approve/);
  assert.equal(doc.querySelectorAll('kbd').length, 0);
  assert.match(doc.querySelector('.rail-foot .skip').textContent, /If you skip it: it stays here until you decide/);
  primary.click();
  await wait(() => /Approved/.test(doc.querySelector('.rail-foot').textContent));
  for (let i = 0; i < 300; i++) {
    if ((await c.get('inbox')).items.find((x) => x.id === 'second.card').decision) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal((await c.get('inbox')).items.find((x) => x.id === 'second.card').decision.action, 'approve');
});

test('a fresh install paints three offline sample artworks with no brand or setup form', async (t) => {
  const c = await desk(t, join(__dirname, '../local.example/artifacts.mjs'));
  const box = await c.get('inbox');
  assert.equal(box.items.length, 3);
  assert.ok(box.verticals.every((v) => v.sample));
  assert.deepEqual(box.items.map((i) => [i.kind, i.width > i.height]), [['image', true], ['image', false], ['image', false]]);
  for (const i of box.items) {
    const res = await fetch(c.url + i.poster);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/svg+xml');
  }
  assert.equal(box.owner, 0);
});


test('video desk HTTP returns one loopback redirect, traps account details and blocks unapproved uploads',async t=>{
  const f=fixture(t);
  const {nonce}=require('../server/connectors/oauth.mjs');
  const {fields}=require('../server/connectors/meta-graph.mjs');
  const [clientSecret]=[nonce()];
  let calls=0;
  const publishing={apps:{youtube:{clientId:'sample',clientSecret}},transport:async(url)=>{
    calls++;
    if (url.endsWith('/token')) return Response.json({[fields.access]:nonce()});
    return Response.json({items:[{id:clientSecret,snippet:{title:'Test'}}]});
  }};
  const c=await desk(t,f.adapter,{publishing});
  const item=(await c.get('inbox')).items.find(i=>i.id==='first.scene');
  const params={channel:'first',platform:'youtube',item:item.id,hash:item.hash};
  await c.send('publish/check',params,0,'POST',409);
  await c.send('publish/confirm',{...params,mode:'live',consent:true},0,'POST',409);
  assert.equal(calls,0);
  const start=await c.send('oauth/youtube/start',params,0);
  const query=new URL(start.url).searchParams;
  const callback=new URL(query.get('redirect_uri'));
  assert.equal(callback.origin,c.url);
  callback.searchParams.set('state',query.get('state'));
  callback.searchParams.set('code',nonce());
  const denied=await fetch(callback);
  assert.equal(denied.status,500);
  assert.equal((await denied.text()).includes(clientSecret),false);
  assert.equal(denied.headers.get('location'),null);
  const replay = await fetch(callback,{redirect:'manual'});
  assert.equal(replay.status,303);
  assert.equal(replay.headers.get('location'),'/?channel=all&oauth_error=expired#/channels');
  assert.equal(calls,2);
  assert.equal(JSON.stringify(await c.get('oauth/status')).includes(clientSecret),false);
});

test('callback returns to the saved channel with a safe notice and consumes denied requests',async t=>{
  const { JSDOM }=require('jsdom');
  const { accounts }=require('../studio/publish.mjs');
  const { nonce }=require('../server/connectors/oauth.mjs');
  const { fields }=require('../server/connectors/meta-graph.mjs');
  const [clientSecret,grant]=[nonce(),nonce()];
  let calls=0, response='wrong';
  const publishing={apps:{youtube:{clientId:'sample',clientSecret,accounts:{first:'expected'}}},
    transport:async url=>{
      calls++;
      if (response==='refused') return Response.json({error:clientSecret},{status:403});
      if (response==='invalid') return Response.json({error_description:clientSecret});
      if (url.endsWith('/token')) return Response.json({[fields.access]:grant});
      return Response.json({items:[{id:'other',snippet:{title:'Another channel'}}]});
    }};
  const c=await desk(t,fixture(t).adapter,{publishing});
  const start=async()=>{
    const {url}=await c.send('oauth/youtube/start',{channel:'first'},0);
    const query=new URL(url).searchParams;
    const target=new URL(query.get('redirect_uri'));
    target.searchParams.set('state',query.get('state'));
    target.searchParams.set('code',nonce());
    target.searchParams.set('channel','second');
    return target;
  };
  const check=async(target,reason,expected,channel='first')=>{
    const res=await fetch(target,{redirect:'manual'});
    const location=res.headers.get('location');
    assert.equal(res.status,303);
    assert.equal(res.headers.get('referrer-policy'),'no-referrer');
    assert.equal(location,'/?channel='+channel+'&oauth_error='+reason+'#/channels');
    assert.equal(await res.text(),'');
    const win=new JSDOM('<main></main>',{url:new URL(location,c.url).href}).window;
    const original={window:global.window,fetch:global.fetch};
    global.window=win;
    global.fetch=(p,o)=>original.fetch(new URL(p,c.url),o);
    try {
      const root=win.document.querySelector('main');
      await accounts(root,channel==='all' ? '' : channel);
      const alert=root.querySelector('[role=alert]');
      assert.match(alert.textContent,expected);
      for (const value of [clientSecret,grant,target.searchParams.get('state'),target.searchParams.get('code')])
        assert.equal((location+root.innerHTML).includes(value),false);
      alert.querySelector('button').click();
      assert.equal(root.querySelector('[role=alert]'),null);
      assert.equal(win.location.search,'?channel='+channel);
      assert.equal(win.location.hash,'#/channels');
      win.history.replaceState(null,'','/?channel=first&oauth_error='+clientSecret+'#/channels');
      await accounts(root,'first');
      assert.equal(root.innerHTML.includes(clientSecret),false);
      assert.equal(win.location.href.includes(clientSecret),false);
    } finally {win.close();Object.assign(global,original);}
  };
  const wrong=await start();
  await check(wrong,'wrong_account',/different channel.*Connect.*Northlight Motors/);
  assert.equal(calls,2);
  assert.equal((await c.get('oauth/status')).channels.find(c=>c.id==='first').platforms[0].connected,false);
  const denied=await start();
  denied.searchParams.set('error','access_denied');
  denied.searchParams.set('error_description',clientSecret);
  await check(denied,'cancelled',/Sign-in stopped/);
  denied.searchParams.delete('error');
  await check(denied,'expired',/expired/,'all');
  assert.equal(calls,2);
  response='invalid';
  await check(await start(),'retry',/verify that account/);
  response='refused';
  const failure=await fetch(await start(),{redirect:'manual'});
  assert.equal(failure.status,502);
  assert.equal(failure.headers.get('location'),null);
  assert.equal((await failure.text()).includes(clientSecret),false);
});

test('cut history survives restart, replacement, and putting the exact old bytes back',async t=>{
  const f=fixture(t);
  fs.writeFileSync(f.adapter,fs.readFileSync(f.adapter,'utf8').replace(
    "status: { tone: 'hold', label: 'Control' }", "owner:true, status: { tone: 'pass', label: 'Ready to watch' }"));
  const dir=fs.mkdtempSync(join(tmpdir(),'cuts-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const config=loadConfig(dir,'');
  config.artifacts=f.adapter;
  let uploads=0;
  async function start() {
    const server=createDesk(dir,{config,publishing:{transport(){uploads++;throw Error();}}});
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const url='http://127.0.0.1:'+server.address().port+'/api/';
    async function request(path,body,expected=200,extra={}) {
      const res=await fetch(url+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json','If-Match':'0',...extra},
        body:body && JSON.stringify(body)});
      const data=await res.json();
      assert.equal(res.status,expected,JSON.stringify(data).slice(0,160));
      return data;
    }
    return {request,stop:()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();})};
  }
  let run=await start();
  try {
    const req=(...args)=>run.request(...args);
    const get=async()=> (await req('inbox?refresh=1')).items.find(i=>i.id==='first.scene');
    const item=await get();
    const payload={itemId:item.id,sha256:item.hash,reason:'The intro needs a stronger beat.',updatedBy:'lead',state:'rejected'};
    const upload={item:item.id,channel:item.vertical,hash:item.hash,platform:'youtube'};
    await req('item-state',{...payload,sha256:'a'.repeat(64)},409);
    await req('item-state',{...payload,reason:'Live replay rehearsal'},422);
    await req('item-state',payload,403,{Origin:'https://elsewhere.example'});
    await req('item-states',undefined,403,{'x-forwarded-proto':'https'});
    await req('inbox/'+item.id+'/decide',{action:'reject',hash:item.hash,note:payload.reason});
    assert.equal((await get()).cut.state,'rejected');
    await req('publish/check',upload,409);
    await run.stop();
    run=await start();
    assert.equal((await get()).status.label,'Sent back');
    await req('item-state',{...payload,state:'ready'},409);
    await req('item-state',{...payload,state:'approved'},409);
    const work={...payload,state:'working',activeWorker:'Sound team'};
    const result=await req('item-state',work);
    assert.equal((await req('item-state',work)).seq,result.seq);
    assert.equal(result.rejected,true);
    assert.equal(result.activeWorker,'Sound team');
    assert.equal((await get()).owner,false);
    await req('publish/check',upload,409);
    await req('publish/confirm',{...upload,consent:true},409);
    await req('inbox/'+item.id+'/decide',{action:'approve',hash:item.hash},409);
    assert.equal(uploads,0);
    const bytes=fs.readFileSync(f.files.clip);
    fs.appendFileSync(f.files.clip,'new cut');
    const fresh=await get();
    assert.notEqual(fresh.hash,item.hash);
    assert.equal(fresh.cut.state,'cooking');
    assert.equal(fresh.status.label,'Still cooking');
    assert.equal(fresh.owner,false);
    assert.equal(fresh.cut.blocked,true);
    assert.equal(fresh.cut.rejected,false);
    assert.ok(fresh.cut.history.some(r=>r.state==='rejected' && r.sha256===item.hash));
    await req('item-state',work,409);
    await req('inbox/'+item.id+'/decide',{action:'fix',hash:fresh.hash,note:'Cut the pause'});
    assert.equal((await get()).cut.state,'working');
    fs.writeFileSync(f.files.clip,bytes);
    assert.equal((await get()).cut.rejected,true);
    await req('publish/check',upload,409);
  } finally {await run.stop();}
});

test('a rejected original cannot hide behind a new preview, and the block stays scoped to the item',()=>{
  const { DatabaseSync }=require('node:sqlite');
  const {cutLedger}=require('../server/cuts.mjs');
  const db=new DatabaseSync(':memory:');
  try {
    const cuts=cutLedger(db),master={hash:'a'.repeat(64)};
    const item={id:'first.film',hash:'b'.repeat(64),kind:'video',master,owner:true,status:{tone:'pass'}};
    cuts.record(item,'rejected','New sound needed','owner',1);
    const next={...item,hash:'c'.repeat(64)};
    cuts.decorate(next,2);
    assert.equal(next.cut.blocked,true);
    assert.match(next.blocked,/original/);
    assert.equal(cuts.blocked('second.film',item.hash),false);
    const fresh={...item,hash:next.hash,master:{hash:'e'.repeat(64)}};
    cuts.decorate(fresh,3);
    assert.equal(fresh.cut.blocked,false);
    assert.equal(fresh.cut.state,'ready');
    assert.equal(fresh.cut.history.at(-1).state,'rejected');
  } finally {db.close();}
});

test('an in-progress caption cannot stamp a replacement cut as sent back',()=>{
  const { DatabaseSync }=require('node:sqlite');
  const { cutLedger }=require('../server/cuts.mjs');
  const db=new DatabaseSync(':memory:');
  try {
    const cuts=cutLedger(db);
    const old={id:'first.film',hash:'a'.repeat(64),kind:'video'};
    cuts.record(old,'rejected','Rewrite the opening','owner',1);
    const next={...old,hash:'b'.repeat(64),owner:false,status:{tone:'run',label:'In progress'}};
    cuts.decorate(next,2);
    assert.equal(next.owner,false);
    assert.equal(next.cut.blocked,false);
    const promoted={...next,owner:true,status:{tone:'pass',label:'New cut'}};
    cuts.decorate(promoted,3);
    assert.equal(promoted.status.label,'Ready to watch');
    assert.deepEqual(promoted.cut.history.map(r=>r.state),['ready','rejected']);
    cuts.record(promoted,'working','Fix the ending','lead',4);
    cuts.decorate(promoted,5);
    assert.equal(promoted.cut.blocked,true);
    assert.throws(()=>cuts.record(promoted,'ready','Watch it','lead',6),{status:409});
  } finally {db.close();}
});

test('every required field gates approval, drafts, and counts for the exact cut', async t=>{
  const f=fixture(t);
  const {hash,nonce}=require('../server/connectors/oauth.mjs');
  const {fields}=require('../server/connectors/meta-graph.mjs');
  const media=f.files.clip, dir=require('node:path').dirname(media);
  require('node:child_process').execFileSync('ffmpeg',['-nostdin','-loglevel','error','-f','lavfi','-i','color=s=160x90:d=1','-threads','1','-y',media],{windowsHide:true});
  const bytes=fs.readFileSync(media);
  const inline=join(dir,'inline.json');
  fs.writeFileSync(f.adapter,"import fs from 'node:fs';\nconst inline="+JSON.stringify(inline)+";\n"+
    fs.readFileSync(f.adapter,'utf8').replace("id: 'scene',",
      "id: 'scene', musicLicense:'pass', package:fs.existsSync(inline)?JSON.parse(fs.readFileSync(inline)):undefined,"));
  const pack={sha256:hash(bytes),title:'Night ferry',description:'A ferry on the river',tags:['river','night ferry'],
    thumbnail:'still.png',categoryId:'22',madeForKids:false,voiceStatus:'final',readyForOwner:true};
  const {contract,packagingHash}=require('../server/video-proof.mjs');
  const payload=packagingHash({...pack,platform:'youtube',copy:pack.description,thumbnail:{hash:hash(png)}},pack.sha256);
  const common={contract,item:'first.scene',writer:'author',verifier:'review-team'};
  const rival=hash('rival');
  const review={...common,blind:true,criticalVeto:false,unresolvedSplit:false,strongestSha256:rival};
  const pairs=subjectSha256=>['one','two'].map(reviewer=>({reviewer,subjectSha256,
    opponent:'other',opponentSha256:rival,ab:'A',ba:'B',criticalVeto:false}));
  const cut={...review,kind:'cut',scope:'master',masterSha256:pack.sha256,encodeSha256:pack.sha256,
    derivation:'original',frames:25,pairs:pairs(pack.sha256).map(pair=>({...pair,framesReceived:25,
      continuous:true,audioOn:true,omissions:0,calibration:{samePicture:true,mutedSha256:hash('muted'),ab:'A',ba:'B'}}))};
  const packaging={...review,kind:'packaging',payloadSha256:payload,pairs:pairs(payload)};
  const rights={...common,kind:'music',masterSha256:pack.sha256,platform:'youtube',licenseId:'original',
    evidenceSha256:hash('permission'),cleared:true};
  let receipts;
  function deposit(value) {
    const data=JSON.stringify(value), receiptSha256=hash(data);
    fs.writeFileSync(join(receipts,receiptSha256+'.json'),data);
    return {receiptSha256};
  }
  function prepare(home) {
    receipts=join(home,'verifier-receipts');
    fs.mkdirSync(receipts);
    fs.writeFileSync(join(receipts,rights.evidenceSha256+'.license'),'permission');
    Object.assign(pack,{cutVerdict:deposit(cut),packagingVerdict:deposit(packaging),musicLicense:deposit(rights)});
    write(pack);
  }
  const write=data=>fs.writeFileSync(join(dir,'take-one.package.json'),JSON.stringify(data));
  const calls=[],[clientSecret]=[nonce()],app={clientId:'test',clientSecret,accounts:{first:'river'}};
  const transport=async(url,args)=>{
    if(args.method==='PUT') args={...args,body:Buffer.from(await args.body.arrayBuffer())};
    calls.push({url,args});
    if(url.endsWith('/token'))return Response.json({[fields.access]:nonce()});
    if(url.includes('/channels?'))return Response.json({items:[{id:'river',snippet:{title:'Night ferry'}}]});
    if(url.includes('/videos?'))return new Response('',{headers:{location:'https://www.googleapis.com/upload/test-file'}});
    if(url.endsWith('/test-file'))return Response.json({id:'river-001'});
    if(url.includes('thumbnails/set'))return Response.json({});
    throw Error('Unexpected call');
  };
  const c=await desk(t,f.adapter,{prepare,publishing:{transport,apps:{youtube:app}}});
  const get=async()=> (await c.get('inbox?refresh=1')).items.find(i=>i.id==='first.scene');
  const item=await get(), path='inbox/first.scene/decide';
  const approve={action:'approve',hash:item.hash,packageHash:item.package.signature,key:'night-approval'};
  const params={item:item.id,channel:'first',platform:'youtube',hash:item.hash};
  assert.equal(item.owner,true,JSON.stringify(item.package.missing));
  for(const k of Object.keys(pack).concat(['gate','bad-image','guide','failed-test','stale','outside'])) {
    const p={...pack};delete p[k];
    if(k==='gate')p.gate=[{rule:'Music',tone:'hold'}];
    if(k==='guide')p.voiceStatus='guide';
    if(k==='failed-test')p.blindCouncilVerdict='loss';
    if(k==='bad-image'){fs.writeFileSync(join(dir,'bad.jpg'),'bad');p.thumbnail='bad.jpg';}
    if(k==='stale')p.sha256='b'.repeat(64);
    if(k==='outside')p.thumbnail='../still.png';
    write(p);
    const box=await c.get('inbox?refresh=1'), current=box.items.find(i=>i.id===item.id);
    assert.equal(current.owner,false,k);
    assert.equal(current.status.label,k==='guide'?'Needs your voice':'Still cooking',k);
    assert.equal(box.verticals.find(v=>v.id==='first').owner,0,k);
    assert.equal(box.owner,1,k);
    await c.send(path,approve,0,'POST',409);
    await c.send('publish/check',params,0,'POST',409);
    await c.send('publish/confirm',params,0,'POST',409);
  }
  const failClosed=async label=>{
    const current=await get();
    assert.equal(current.status.label,'Still cooking',label);
    assert.equal(current.owner,false,label);
    assert.equal(current.drafts,undefined,label);
    await c.send(path,{...approve,packageHash:current.package?.signature},0,'POST',409);
    for(const action of ['check','confirm']) {
      const result=await c.send('publish/'+action,{...params,consent:true},0,'POST',409);
      assert.equal(result.confirmToken,undefined,label);
    }
    assert.equal(calls.length,0,label);
  };
  fs.unlinkSync(join(dir,'take-one.package.json'));
  await failClosed('absent package');
  const {cutVerdict,...packagingOnly}=pack;
  write(packagingOnly);
  await failClosed('packaging only');
  assert.equal((await get()).package.evidence.packaging,pack.packagingVerdict.receiptSha256);
  fs.unlinkSync(join(dir,'take-one.package.json'));
  for (const sha256 of [undefined,rival]) {
    fs.writeFileSync(inline,JSON.stringify({...pack,sha256}));
    await failClosed('inline media mismatch');
  }
  fs.writeFileSync(inline,JSON.stringify(pack));
  assert.equal((await get()).package.signature,item.package.signature);
  fs.unlinkSync(inline);
  for(const [label,override] of Object.entries({
    contradictory:{cutVerdict:deposit({...cut,result:'fail'})},
    legacy:{cutVerdict:'pass'}, alias:{blindCouncilVerdict:'win'}, injected:{musicLicense:'pass'},
    unmatched:{musicLicense:deposit({...rights,masterSha256:rival})},
    swapped:{cutVerdict:pack.packagingVerdict,packagingVerdict:pack.cutVerdict},
    renamed:{cutVerdict:deposit({...packaging,kind:'cut'})},
    opening:{cutVerdict:deposit({...cut,scope:'opening'})},
    changed:{cutVerdict:deposit({...cut,masterSha256:rival})},
    self:{cutVerdict:deposit({...cut,verifier:cut.writer})},
    other:{cutVerdict:deposit({...cut,strongestSha256:hash('unbeaten')})},
    veto:{packagingVerdict:deposit({...packaging,criticalVeto:true})},
    copy:{title:'Edited ferry'}, comment:{pinnedComment:'Different'}, tags:{tags:['boats']},
  })) {
    write({...pack,...override});
    await failClosed(label);
  }
  for(const change of [{ba:undefined},{ba:'A'},{ab:'B',ba:'A'},{audioOn:'true'},{continuous:false},
    {calibration:null},{criticalVeto:true},{reviewer:'author'},{reviewer:'two'},{framesReceived:1},
    {opponentSha256:pack.sha256},{subjectSha256:rival}]) {
    const bad=structuredClone(cut);
    Object.assign(bad.pairs[0],change);
    write({...pack,cutVerdict:deposit(bad)});
    await failClosed(Object.keys(change)[0]);
  }
  const threshold=structuredClone(cut);
  threshold.pairs=Array.from({length:5},(_,n)=>({...cut.pairs[0],reviewer:'judge-'+n,
    ...(n>=3 ? {ab:'B',ba:'A'} : {})}));
  write({...pack,cutVerdict:deposit(threshold)});
  assert.equal((await get()).package.ready,true,'three of five wins');
  threshold.pairs[2].ab='B';
  threshold.pairs[2].ba='A';
  write({...pack,cutVerdict:deposit(threshold)});
  await failClosed('two of five wins');
  write(pack);
  fs.appendFileSync(join(receipts,pack.cutVerdict.receiptSha256+'.json'),' ');
  await failClosed('receipt changed on disk');
  deposit(cut);
  const license=join(receipts,rights.evidenceSha256+'.license');
  fs.unlinkSync(license);
  await failClosed('missing license despite injected pass');
  fs.writeFileSync(license,'different');
  await failClosed('changed license');
  fs.writeFileSync(license,'permission');
  fs.writeFileSync(join(dir,'still.png'),Buffer.concat([png,Buffer.from('changed')]));
  await failClosed('same thumbnail path, new bytes');
  fs.writeFileSync(join(dir,'still.png'),png);
  const old=hash(JSON.stringify([item.id,item.hash,item.hash,'youtube',null,{title:pack.title,description:pack.description,
    tags:pack.tags,categoryId:'22',madeForKids:false,thumbnail:item.post.thumbnail},'',[]]));
  await c.send(path,{...approve,packageHash:old},0,'POST',409);
  const queued=()=>{
    const db=new (require('node:sqlite').DatabaseSync)(join(c.dir,'connectors.sqlite'),{readOnly:true});
    try { return db.prepare('SELECT count(*) AS n FROM approval_drafts').get().n; }
    finally { db.close(); }
  };
  assert.equal(queued(),0);
  fs.writeFileSync(join(dir,'script.txt'),'Read the ferry line.');
  fs.writeFileSync(join(dir,'Audacity-labels.txt'),'0 1 Ferry');
  write({...pack,cutVerdict:undefined,packagingVerdict:undefined,musicLicense:undefined,voiceStatus:'guide_voice_pending_swap',pictureLocked:true,readyForOwner:false});
  const voice=await get();
  assert.deepEqual([voice.status.label,voice.needsVoice,voice.owner,voice.script,voice.labels],['Needs your voice',true,false,'Read the ferry line.','0 1 Ferry']);
  await c.send(path,approve,0,'POST',409);
  await c.send('publish/check',params,0,'POST',409);
  write({...pack,title:'A different ferry'});
  await c.send(path,approve,0,'POST',409);
  assert.equal(calls.length,0);
  write(pack);
  const saved=await c.send(path,approve,0);
  assert.equal((await get()).drafts[0].state,'waiting');
  assert.equal(calls.length,0);
  await c.send(path.replace('decide','decision'),undefined,saved.rev,'DELETE');
  const start=await c.send('oauth/youtube/start',params,0);
  const query=new URL(start.url).searchParams;
  const callback=new URL(query.get('redirect_uri'));
  callback.searchParams.set('state',query.get('state'));callback.searchParams.set('code',nonce());
  assert.equal((await fetch(callback,{redirect:'manual'})).status,303);
  calls.length=0;
  const manual=path.replace('decide','approve-only');
  const ready=await get();
  const only=await c.send(manual,{...approve,key:'manual-approval'},ready.rev);
  assert.equal((await get()).decision.action,'approve');
  assert.equal(queued(),0);
  assert.equal(calls.length,0);
  await c.send(path.replace('decide','decision'),undefined,only.rev,'DELETE');
  const win=new (require('jsdom').JSDOM)(await (await fetch(c.url)).text(),{url:c.url,pretendToBeVisual:true}).window;
  const original={window:global.window,document:global.document,fetch:global.fetch};
  const native=global.fetch;
  Object.assign(global,{window:win,document:win.document,fetch:(p,o)=>native(new URL(p,c.url),o)});
  const wait=async ok=>{for(let j=0;j<500;j++){if(await ok())return;await new Promise(r=>setTimeout(r,40));}assert.fail(String(ok));};
  try {
    await import(require('node:url').pathToFileURL(join(__dirname,'../studio/main.mjs')).href+'?approved='+Math.random());
    const primary=()=>win.document.querySelector('.card[data-id="first.scene"] .act.primary');
    await wait(primary);
    primary().click();
    assert.ok(win.document.querySelector('.card.pending'));
    win.document.querySelector('#toasts [data-act="undo"]').click();
    assert.equal((await get()).decision,null);
    primary().click();
    win.dispatchEvent(new win.Event('pagehide'));
    win.dispatchEvent(new win.PageTransitionEvent('pageshow',{persisted:true}));
    assert.equal((await get()).decision,null);
    assert.equal(calls.length,0);
    primary().click();
    assert.ok(win.document.querySelector('.card.pending'));
    // Even another passing receipt changes what the owner saw during the undo window.
    write({...pack,cutVerdict:deposit({...cut,verifier:'other-verifier'})});
    await wait(()=>!win.document.querySelector('.card.pending'));
    const changed=await get();
    assert.equal(changed.package.ready,true);
    assert.notEqual(changed.package.signature,item.package.signature);
    assert.equal(changed.decision,null);
    assert.equal(calls.length,0);
    assert.equal(queued(),0);
    await wait(()=>win.document.querySelector('.toast.t-fail'));
    const before=Date.now();
    primary().click();
    await new Promise(r=>setTimeout(r,500));
    assert.equal(calls.length,0);
    await wait(async()=> (await get()).drafts?.[0]?.state==='saved');
    assert.ok(Date.now()-before>=4950);
    const item2=await get();
    assert.equal(item2.drafts[0].link,'https://studio.youtube.com/video/river-001/edit');
    const payload=JSON.parse(calls.find(c=>c.url.includes('/videos?')).args.body);
    assert.deepEqual(payload.status,{privacyStatus:'private',selfDeclaredMadeForKids:false});
    assert.deepEqual(payload.snippet,{title:pack.title,description:pack.description,tags:pack.tags,categoryId:'22'});
    assert.ok(calls.find(c=>c.args.method==='PUT').args.body.equals(bytes));
    assert.ok(calls.find(c=>c.url.includes('thumbnails/set')).args.body.equals(png));
    await c.send('drafts/retry',{item:item.id,seq:item2.decision.seq,packageHash:item.package.signature},0,'POST',409);
    assert.equal(calls.filter(c=>c.args.method==='PUT').length,1);
    await c.send('publish/confirm',{...params,account:'river',mode:'live',consent:true},0,'POST',409);
    write({...pack,cutVerdict:deposit({...cut,verifier:'other-verifier'}),
      packagingVerdict:deposit({...packaging,verifier:'new-review'})});
    assert.equal((await get()).decision,null);
    write({...pack,description:'Updated after approval'});
    assert.equal((await get()).decision,null);
    write(pack);
    await c.send('item-state',{itemId:item.id,sha256:item.hash,state:'rejected',reason:'Replace the opening.'},0);
    await c.send('publish/check',params,0,'POST',409);
  } finally {win.close();Object.assign(global,original);}
});

test('a channel created on the desk remains available without media and rejects duplicate names',async t=>{
  const c=await desk(t,fixture(t).adapter);
  const r=await c.send('channels',{label:'River Town'},0,'POST',201);
  assert.equal(r.id,'river-town');
  await c.send('channels',{label:'River Town'},0,'POST',409);
  assert.ok((await c.get('inbox')).verticals.some(v=>v.id===r.id && v.owner===0));
  assert.ok((await c.get('oauth/status')).channels.some(v=>v.id===r.id));
  const {calendarHeader}=require('../studio/channels.mjs');
  assert.match(calendarHeader(false,'America/Denver'),/America\/Denver/);
});

test('import reads one workspace, leaves its database intact and cannot approve imported copy',async t=>{
  const f=fixture(t),src=join(require('node:path').dirname(f.adapter),'backup.db');
  const db=new (require('node:sqlite').DatabaseSync)(src);
  db.exec(`CREATE TABLE profiles(id,name,workspace_id);
    CREATE TABLE drafts(id,profile_id,title,shared,workspace_id);
    INSERT INTO profiles VALUES (1,'River Cabin','a'),(2,'Other','b');
    INSERT INTO drafts VALUES (1,1,'River sunset','{"caption":"Evening light","hashtags":["river"],"private":"excluded"}','a'),
    (2,2,'Hidden draft','{}','b');`);
  db.close();
  const before=fs.readFileSync(src);
  const {migrate}=require('../scripts/import-publisher-dashboard.mjs');
  const c=await desk(t,f.adapter,{prepare:dir=>{
    assert.equal(migrate(src,'a',dir),1);
    assert.throws(()=>migrate(src,'a',dir),{code:'EEXIST'});
    assert.doesNotMatch(fs.readFileSync(join(dir,'local/publisher-import.json'),'utf8'),/excluded|Hidden draft|Other/);
  }});
  assert.deepEqual(fs.readFileSync(src),before);
  const box=await c.get('inbox');
  const card=box.items.find(i=>i.title==='River sunset');
  assert.deepEqual([card.owner,card.status.label,card.post.copy],[false,'Still cooking','Evening light']);
  await c.send('inbox/'+card.id+'/decide',{action:'approve',key:'import-approval'},0,'POST',409);
});
