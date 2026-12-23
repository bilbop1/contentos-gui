const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { once } = require('node:events');
const { pathToFileURL } = require('node:url');
const { createDesk } = require('../server/index.mjs');

// Node fetch does not supply the browser's same-origin POST header.
function browserOptions(url, opts) {
  return opts?.method === 'POST' ? { ...opts, headers: { ...opts.headers, Origin: url } } : opts;
}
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
      headers: { Origin: url, 'If-Match': String(rev), 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json();
    assert.equal(res.status, expected, path + ' ' + JSON.stringify(data));
    return data;
  }
  return { url, dir, get, send };
}

test('approval through Serve checks the browser origin and owner before saving', async (t) => {
  const host = 'studio.example.' + 'ts.net';
  const c = await desk(t, fixture(t).adapter, { serveHost: host, approvalOwner: 'creator' });
  const item = (await c.get('inbox')).items.find(i => i.id === 'second.card');
  const send = async (headers,path='/api/inbox/second.card/decide') => {
    const req = require('node:http').request(c.url + path, {
      method: 'POST', headers: { Host: host, 'Content-Type': 'application/json', 'If-Match': '0',
        'X-Forwarded-Proto': 'https', 'X-Forwarded-For': [100, 65, 1, 2].join('.'), 'Tailscale-User-Login': 'creator', ...headers },
    });
    req.end(JSON.stringify({ action: 'approve', hash: item.hash, packageHash: item.package.signature }));
    const [res] = await once(req, 'response');
    res.resume();
    return res.statusCode;
  };
  const Origin = 'https://' + host;
  assert.equal(await send({}), 403);
  assert.equal(await send({ Origin: 'https://evil.example' }), 403);
  assert.equal(await send({ Origin, 'X-Forwarded-For': '192.0.2.10' }), 403);
  assert.equal(await send({ Origin, 'Tailscale-User-Login': 'other' }), 403);
  for (const path of ['/api/cut-status','/api/cut-ping']) {
    assert.equal(await send({Origin:'https://evil.example'},path),403);
    assert.equal(await send({Origin,'Tailscale-User-Login':'other'},path),403);
    // Only the correct owner reaches note validation with this unrelated payload.
    assert.equal(await send({Origin},path),422);
  }
  assert.equal(await send({ Origin }), 200);
  assert.equal((await c.get('inbox')).items.find(i => i.id === item.id).decision.action, 'approve');
});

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
  // Re-index before streaming, so changed bytes retire the old URL even
  // if the client never opened the inbox again.
  assert.equal((await fetch(c.url + clip.stream)).status, 404);
  const refreshed = await c.get('artifacts');
  assert.ok(!refreshed.items.some(i => i.hash === clip.hash));
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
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
  const issue = 'The second scene cuts off early.';
  const digest = require('node:crypto').createHash('sha256').update(svg).digest('hex');
  fs.writeFileSync(join(f.dir,'finished','card.package.json'),JSON.stringify({
    sha256:digest,readyForOwner:true,blindCouncilVerdict:'pass',viral_edge_vs_rival:'Keep the bridge in view',
    anti_clone_genome_id:'river-04',competitor_recipe:{source:'Day at the harbor',verified:true,result:'3200 views',
      checked_at:'2025-01-03',borrowed_mechanics:'Start in the boat',upgrades:'Keep the entire launch'}}));
  fs.writeFileSync(join(f.dir,'attempts.jsonl'),'{"passed":false}');
  fs.writeFileSync(join(f.dir,'finished','take-one.BLIND-COUNCIL-VERDICT.json'),JSON.stringify({
    sha256:require('../server/connectors/oauth.mjs').hash(fs.readFileSync(f.files.clip)),blockingIssues:[issue]}));
  const c = await desk(t, f.adapter,{prepare(dir){
    fs.mkdirSync(join(dir,'local'));
    fs.writeFileSync(join(dir,'local','config.json'),JSON.stringify({attentionLedger:'viewer.json',
      yieldLedgers:[{id:'second',path:join(f.dir,'attempts.jsonl')},{id:'first',path:join(dir,'runs.json')}]}));
    fs.writeFileSync(join(dir,'runs.json'),JSON.stringify({
      runs:[{batch_date:'2026-01-05',planned:8,first_attempt_ready:1,final_ready:3}],
      health:{status:'POST_OVERHAUL_PROBATION',circuit_open:false,overhaul_certified:true,overhaul_after_date:'2026-01-04',
        window_runs:3,runs_evaluated:1,total_planned:8,total_first_attempt_ready:1,total_final_ready:3}}));
    fs.writeFileSync(join(dir,'viewer.json'),JSON.stringify({schema_version:1,generated_at:'2026-01-06T12:00:00Z',
      channels:{second:{status:'ANALYZED',facts:{views:112,shares:3,claim_checks:[{result:'REFUTED'}]},
        analysis:{flags:['FORMULA_FATIGUE']}}}}));
  }});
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
      return nativeFetch(new URL(path, c.url), browserOptions(c.url, opts));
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
  const health=doc.querySelector('.yield-strip').textContent;
  assert.match(health,/0 of 1 passed first try/);
  assert.match(health,/112 views · 3 shares/);
  assert.match(health,/Viewers confirmed 0\/1 predicted wins/);
  assert.match(health,/Format repeated too often/);
  assert.match(health,/On probation · 1 of 3 batches/);
  assert.match(health,/Jan 5 batch 1\/8 first try \(12\.5%\), 3 ready/);
  const recipe = doc.querySelector('.recipe');
  recipe.querySelector('summary').click();
  assert.ok(recipe.open);
  assert.match(recipe.textContent,/Keep the bridge in view/);
  assert.match(recipe.textContent,/river-04/);
  recipe.querySelector('summary').click();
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
  assert.ok(doc.querySelector('.card[data-id="first.scene"]').textContent.includes(issue));
  assert.equal(doc.querySelector('.card[data-id="first.scene"] a.btn').getAttribute('href'),'/edit?tab=publish#item-first.scene');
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
  await c.send('item-state',{itemId:video.id,sha256:video.hash,state:'working',activeWorker:'task-1',reason:'Fix the opening sound.'},0);
  await wait(()=>doc.querySelector('.sent-card[data-cut=paused]'));
  assert.match(doc.querySelector('.sent-card').textContent,/Paused.*Fix the opening sound\./s);
  assert.ok(doc.querySelector('.sent-card').textContent.includes(issue));
  assert.ok(!calls.some(([, p]) => p.includes('/api/undo') || p.includes('/restore')));
  assert.equal(doc.querySelectorAll('input, textarea, select').length, 0);
});

for (const visibility of ['unlisted','private']) test('incomplete '+visibility+' draft requires a current, explicit decision and stays out of approval',async t=>{
  const {JSDOM}=require('jsdom');
  const {hash,nonce}=require('../server/connectors/oauth.mjs');
  const {fields}=require('../server/connectors/meta-graph.mjs');
  const {plan}=require('../studio/ui.mjs');
  const {publishPanel}=require('../studio/publish.mjs');
  const {tabs}=require('../studio/workspace.mjs');
  const f=fixture(t), dir=join(f.dir,'finished'), calls=[];
  const sha256=hash(fs.readFileSync(f.files.clip));
  const issues=['The first <shot> is too dark.','The ending is silent.'];
  const verdict=(sha256,blockingIssues)=>fs.writeFileSync(join(dir,'BLIND-COUNCIL-VERDICT.json'),JSON.stringify({sha256,blockingIssues}));
  fs.writeFileSync(join(dir,'take-one.package.json'),JSON.stringify({sha256,title:'Ferry',description:'Crossing',voiceStatus:'guide'}));
  verdict(hash('other'),issues);
  const [clientSecret]=[nonce()];
  const transport=async(url,args)=>{
    calls.push({url,args});
    if(url.endsWith('/token'))return Response.json({[fields.access]:nonce()});
    if(url.includes('/channels?'))return Response.json({items:[{id:'river',snippet:{title:'Ferry Trips'}}]});
    if(url.includes('/videos?'))return new Response('',{headers:{location:'https://www.googleapis.com/upload/test-file'}});
    if(url.endsWith('/test-file'))return Response.json({id:'river-001'});
    throw Error('Unexpected call');
  };
  const c=await desk(t,f.adapter,{publishing:{transport,apps:{youtube:{clientId:'test',clientSecret}}}});
  const get=async()=> (await c.get('inbox?refresh=1')).items.find(i=>i.id==='first.scene');
  const stale=await get();
  assert.deepEqual(stale.package.issues,[]);
  verdict(sha256,issues);
  const base={channel:'first',item:stale.id,platform:'youtube',account:'river',hash:sha256};
  const reject=(path,data)=>c.send(path,data,0,'POST',409);
  const initial=await get();
  assert.deepEqual(initial.package.issues,issues);
  assert.notEqual(stale.package.signature,initial.package.signature);
  assert.equal(plan({...initial,recommendation:{action:'hold'}}).act,null);
  assert.ok(initial.package.missing.includes('Finish the voice track'));
  for(const action of ['approve','approve-only','decide'])
    await reject('inbox/'+base.item+'/'+action,{action:'approve',hash:sha256,packageHash:initial.package.signature,overrideIncomplete:true});
  const request={...base,sha256,packageSignature:initial.package.signature,overrideIncomplete:true,visibility,missing:initial.package.missing};
  await reject('publish/check',request);
  assert.equal(calls.length,0);
  const start=await c.send('oauth/youtube/start',base,0);
  const query=new URL(start.url).searchParams, callback=new URL(query.get('redirect_uri'));
  callback.searchParams.set('state',query.get('state'));callback.searchParams.set('code',nonce());
  assert.equal((await fetch(callback,{redirect:'manual'})).status,303);
  calls.length=0;
  if(visibility==='unlisted') await c.send('inbox/'+base.item+'/decide',{action:'hold',hash:sha256},0);
  else await c.send('item-state',{itemId:base.item,sha256,state:'working',activeWorker:'task-1',reason:'Change the opening.'},0);
  const item=await get();
  const grant=async()=> (await c.send('publish/check',request,0)).confirmToken;
  const consent={...request,confirmToken:await grant(),consent:true};
  for(const path of ['publish','publish/check','publish/confirm']) {
    await reject(path,base);
    for(const change of [{visibility:'public'},{visibility:undefined},{mode:'live'},{platform:'facebook'},
      {draftPrivacy:'public'},{sha256:hash('wrong')},{packageSignature:hash('wrong')},{missing:[]},{overrideIncomplete:'true'}])
      await reject(path,{...consent,...change});
  }
  await reject('publish',{...consent,visibility:visibility==='unlisted'?'private':'unlisted'});
  await reject('publish',consent);
  const changed={...consent,confirmToken:await grant()};
  verdict(sha256,['Different note.']);
  await reject('publish',changed);
  verdict(sha256,issues);
  const bytes=fs.readFileSync(f.files.clip);
  fs.unlinkSync(f.files.clip);
  await reject('publish',changed);
  fs.writeFileSync(f.files.clip,Buffer.concat([bytes,Buffer.from('changed')]));
  await reject('publish',changed);
  fs.writeFileSync(f.files.clip,bytes);
  assert.equal(calls.length,0);

  const win=new JSDOM('<main><aside data-review></aside><aside data-publish></aside><div data-showdown></div></main>',
    {url:c.url+'/edit?tab=watch#item-first.scene'}).window;
  win.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  const old={window:global.window,fetch:global.fetch};
  Object.assign(global,{window:win,fetch:(url,opts)=>old.fetch(new URL(url,c.url),opts)});
  t.after(()=>{Object.assign(global,old);win.close();});
  const root=win.document.querySelector('main'), q=css=>root.querySelector(css);
  const wait=async ok=>{
    for(let n=0;n<500 && !ok();n++)await new Promise(resolve=>setTimeout(resolve,10));
    assert.ok(ok(),root.textContent);
  };
  tabs({inbox:{items:[item]},view:{project:{item:item.id}}},root,()=>{},assert.fail,publishPanel);
  assert.ok(q('[data-review]').textContent.includes(issues[0]));
  assert.equal(q('[data-review-action=hold], [data-review-action=approve]'),null);
  if(visibility==='unlisted') assert.equal(q('[data-review-action=undo]').textContent,'Clear hold');
  q('[data-open-publish]').click();
  await wait(()=>q('[data-override]'));
  assert.ok(q('[data-check]').disabled && q('[data-public]').hidden && q('[data-live]').disabled);
  assert.equal(q('[data-override]').textContent,'Post Unlisted draft anyway');
  assert.ok(q('[data-info]').textContent.includes(issues[1]));
  if(visibility==='private') {
    q('[name=privacy]').value='private';
    q('[name=privacy]').onchange();
  }
  const open=async()=>{
    q('[data-override]').click();
    await wait(()=>q('dialog'));
    assert.equal(win.document.activeElement.textContent,'Cancel');
    assert.ok(q('dialog').textContent.includes('no subscriber notifications'));
    for(const reason of [...item.package.missing,...issues])assert.ok(q('dialog').textContent.includes(reason));
    assert.equal(q('dialog shot'),null);
    assert.equal(calls.length,0);
  };
  await open();
  q('[autofocus]').click();
  assert.equal(q('dialog'),null);
  await open();
  const confirm=q('[data-confirm-draft]');
  confirm.click();confirm.click();
  await wait(()=>q('[data-status]').textContent.includes('Draft saved'));
  assert.equal(calls.filter(c=>c.args.method==='PUT').length,1);
  const upload=calls.find(c=>c.url.includes('/videos?'));
  assert.equal(new URL(upload.url).searchParams.get('notifySubscribers'),'false');
  assert.equal(JSON.parse(upload.args.body).status.privacyStatus,visibility);
  const after=await get();
  assert.deepEqual([after.owner,after.package.ready,after.decision?.action,after.cut.state],
    [false,false,item.decision?.action,visibility==='unlisted'?'cooking':'paused']);
  const db=new (require('node:sqlite').DatabaseSync)(join(c.dir,'connectors.sqlite'),{readOnly:true});
  try {
    const rows=db.prepare('SELECT details FROM draft_overrides JOIN publish_jobs ON job=id WHERE state=?').all('accepted');
    assert.equal(rows.length,1);
    const log=JSON.parse(rows[0].details);
    assert.deepEqual([log.overrideIncomplete,log.visibility,log.missing,log.issues,log.by,log.sha256,log.packageSignature],
      [true,visibility,item.package.missing,issues,'owner',sha256,item.package.signature]);
    assert.ok(log.at>0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM approval_drafts').get().n,0);
  } finally {db.close();}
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
    fetch: (path, opts) => nativeFetch(new URL(path, c.url), browserOptions(c.url, opts)),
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
      const res=await fetch(url+path,{method:body?'POST':'GET',headers:{Origin:new URL(url).origin,'Content-Type':'application/json','If-Match':'0',...extra},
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
    assert.equal((await get()).cut.state,'paused');
    fs.writeFileSync(f.files.clip,bytes);
    assert.equal(await get(),undefined);
    assert.ok((await req('inbox?archived=1')).items.some(i=>i.hash===item.hash && i.lifecycle==='superseded'));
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
    assert.equal(next.cut.state,'rejected');
    assert.throws(()=>cuts.record(next,'ready','Watch it','lead',2),{status:409});
    assert.throws(()=>cuts.record(next,'approved','Save it','owner',2),{status:409});
    assert.match(next.blocked,/original/);
    assert.equal(cuts.blocked('second.film',item.hash),false);
    const fresh={...item,hash:next.hash,master:{hash:'e'.repeat(64)}};
    cuts.decorate(fresh,3);
    assert.equal(fresh.cut.blocked,false);
    assert.equal(fresh.cut.state,'ready');
    assert.equal(fresh.cut.history.at(-1).state,'rejected');
    // A preview with a ready event must still lose that status if its original rolls back.
    cuts.decorate(next,4);
    assert.equal(next.cut.state,'rejected');
    assert.equal(next.cut.master,master.hash);
    assert.equal(next.cut.blocked,true);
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
      "id: 'scene', reviewSummary:'The new ending won eight of ten votes.', musicLicense:'pass', package:fs.existsSync(inline)?JSON.parse(fs.readFileSync(inline)):undefined,"));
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
  const path='inbox/first.scene/decide';
  // The same episode moves between files without an operator resetting its state.
  const earlier=Buffer.concat([bytes,Buffer.from('earlier')]);
  fs.writeFileSync(media,earlier);
  const rejected=await get();
  for (const state of ['rejected','paused'])
    await c.send('item-state',{itemId:rejected.id,sha256:rejected.hash,state,reason:'Change the ending.'},0);
  write({...pack,readyForOwner:false});
  fs.writeFileSync(media,bytes);
  const cooking=await get();
  assert.equal(cooking.status.label,'Still cooking');
  assert.equal(cooking.cut.history.some(r=>r.sha256===cooking.hash && r.state==='ready'),false);
  assert.match(require('../studio/ui.mjs').checklist(cooking),/eight of ten votes/);
  await c.send(path,{action:'approve',hash:cooking.hash},0,'POST',409);
  await c.send('publish/check',{item:cooking.id,channel:'first',platform:'youtube',hash:cooking.hash},0,'POST',409);
  write(pack);
  const item=await get();
  assert.equal(item.status.label,'Ready to review');
  assert.equal(item.cut.state,'ready');
  assert.equal(item.decision,null);
  assert.ok(item.cut.history.some(r=>r.sha256===rejected.hash && r.state==='rejected'));
  fs.writeFileSync(media,earlier);
  assert.equal(await get(),undefined);
  assert.ok((await c.get('inbox?archived=1')).items.some(i=>i.hash===rejected.hash && i.lifecycle==='superseded'));
  await c.send(path,{action:'approve',hash:rejected.hash,packageHash:item.package.signature},0,'POST',404);
  fs.writeFileSync(media,bytes);
  assert.equal((await get()).status.label,'Ready to review');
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
  Object.assign(global,{window:win,document:win.document,fetch:(p,o)=>native(new URL(p,c.url),browserOptions(c.url,o))});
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

test('self-healing watchFolders collapses versions, filters deprecated/stale packages, and supports SQLite archive round-trip', async (t) => {
  const root = fs.mkdtempSync(join(tmpdir(), 'watch-heal-'));
  const home = fs.mkdtempSync(join(tmpdir(), 'watch-home-'));
  const folder = join(root, 'MyClips');
  fs.mkdirSync(join(folder, 'deprecated'), { recursive: true });
  const v1 = Buffer.from('v1-bytes-' + 'a'.repeat(512));
  const v2 = Buffer.from('v2-bytes-' + 'b'.repeat(512));
  const old = Buffer.from('dep-bytes-' + 'c'.repeat(512));
  const stale = Buffer.from('stale-bytes-' + 'd'.repeat(512));
  const marked = Buffer.from('marked-bytes-' + 'e'.repeat(512));
  fs.writeFileSync(join(folder, 'ep-v1.mp4'), v1);
  fs.writeFileSync(join(folder, 'ep-v2.mp4'), v2);
  fs.writeFileSync(join(folder, 'deprecated', 'old.mp4'), old);
  fs.writeFileSync(join(folder, 'stale.mp4'), stale);
  fs.writeFileSync(join(folder, 'stale.package.json'), JSON.stringify({ deprecated: true }));
  fs.writeFileSync(join(folder, 'marked.mp4'), marked);
  fs.writeFileSync(join(folder, 'marked.deprecated'), 'old');

  const cfgFile = join(home, 'contentos.config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ watchFolders: [folder], dataDir: home }));
  const config = loadConfig(home, '');
  let server = createDesk(home, { config, artifactTtl: 0 });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const stop = async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  };
  t.after(async () => {
    await stop();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  });
  const base = () => 'http://127.0.0.1:' + server.address().port;
  const get = async (p) => (await fetch(base() + '/api/' + p)).json();

  // 1. Only ep-v2 surfaces; deprecated/, stale.package.json, and marked.deprecated are all excluded.
  let box = await get('inbox?refresh=1');
  assert.equal(box.items.length, 1);
  const ep2 = box.items[0];
  assert.equal(ep2.title, 'ep');
  assert.equal(ep2.hash, require('node:crypto').createHash('sha256').update(v2).digest('hex'));

  // 2. Reject v2, then drop ep-v3.mp4 -> surfaces only ep-v3 as active hero under same stable ID, 0 files deleted!
  const rej = await fetch(base() + '/api/item-state', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ itemId: ep2.id, sha256: ep2.hash, state: 'rejected', reason: 'Fix pacing' }),
  });
  assert.equal(rej.status, 200);
  const v3 = Buffer.from('v3-bytes-' + 'f'.repeat(512));
  fs.writeFileSync(join(folder, 'ep-v3.mp4'), v3);
  box = await get('inbox?refresh=1');
  assert.equal(box.items.length, 1);
  assert.equal(box.items[0].id, ep2.id);
  assert.equal(box.items[0].hash, require('node:crypto').createHash('sha256').update(v3).digest('hex'));
  assert.notEqual(box.items[0].cut.state, 'rejected');
  // Source files are 100% untouched on disk
  for (const rel of ['ep-v1.mp4', 'ep-v2.mp4', 'ep-v3.mp4', 'stale.mp4', 'marked.mp4', join('deprecated', 'old.mp4')])
    assert.ok(fs.existsSync(join(folder, rel)), 'source file should not be deleted: ' + rel);

  // 3. Archive / unarchive round-trip persists in desk.sqlite across restart
  const arch = await fetch(base() + '/api/inbox/' + encodeURIComponent(ep2.id) + '/archive', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ archived: true }),
  });
  assert.equal(arch.status, 200);
  assert.equal((await get('inbox')).items.length,0);
  box = await get('inbox?archived=1');
  assert.ok(box.items.some(i=>i.id===ep2.id && i.archived && i.hash===ep2.hash));
  assert.equal(box.items[0].owner, false);
  await stop();
  server = createDesk(home, { config: loadConfig(home, ''), artifactTtl: 0 });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  assert.equal((await get('inbox')).items.length,0);
  box = await get('inbox?archived=1');
  assert.ok(box.items.some(i=>i.id===ep2.id && i.archived && i.hash===ep2.hash));
  const unarch = await fetch(base() + '/api/inbox/' + encodeURIComponent(ep2.id) + '/archive', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ archived: false }),
  });
  assert.equal(unarch.status, 200);
  box = await get('inbox');
  assert.ok(!box.items[0].archived);

  // 4. Hot-reload watchFolders when contentos.config.json mtime changes (no restart!)
  const folder2 = join(root, 'SecondBatch');
  fs.mkdirSync(folder2, { recursive: true });
  fs.writeFileSync(join(folder2, 'bonus.mp4'), Buffer.from('bonus-' + 'g'.repeat(512)));
  const future = Date.now() / 1000 + 5;
  fs.writeFileSync(cfgFile, JSON.stringify({ watchFolders: [folder, folder2, folder2], dataDir: home }));
  fs.utimesSync(cfgFile, future, future);
  box = await get('inbox');
  assert.equal(box.items.length, 2);
  assert.ok(box.items.some((i) => i.title === 'bonus'));
  // Invalid hot-reload (>24 unique folders or empty entry) is ignored gracefully, keeping prior valid config
  const tooMany = Array.from({ length: 25 }, (_, i) => join(root, 'Extra-' + i));
  fs.writeFileSync(cfgFile, JSON.stringify({ watchFolders: tooMany, dataDir: home }));
  fs.utimesSync(cfgFile, future + 5, future + 5);
  box = await get('inbox');
  assert.equal(box.items.length, 2);
  fs.writeFileSync(cfgFile, JSON.stringify({ watchFolders: [folder, ''], dataDir: home }));
  fs.utimesSync(cfgFile, future + 10, future + 10);
  box = await get('inbox');
  assert.equal(box.items.length, 2);
});

test('P0-1 / P1-7 / P1-8: legacy path-hash rejections survive upgrade, same-stem extensions stay separate, and archive pins to sha256', async (t) => {
  const { DatabaseSync } = require('node:sqlite');
  const { createHash } = require('node:crypto');
  const { resolve } = require('node:path');
  const sha = (v) => createHash('sha256').update(v).digest('hex');

  const root = fs.mkdtempSync(join(tmpdir(), 'watch-compat-'));
  const home = fs.mkdtempSync(join(tmpdir(), 'watch-compat-home-'));
  const folder = join(root, 'MyClips');
  fs.mkdirSync(folder, { recursive: true });

  const sceneBytes = Buffer.from('scene-legacy-payload-' + 'a'.repeat(512));
  const epV1Bytes = Buffer.from('ep-v1-legacy-payload-' + 'b'.repeat(512));
  const clipMp4Bytes = Buffer.from('clip-mp4-payload-' + 'c'.repeat(512));
  const clipMovBytes = Buffer.from('clip-mov-payload-' + 'd'.repeat(512));
  const archV1Bytes = Buffer.from('arch-v1-payload-' + 'e'.repeat(512));

  const sceneFile = join(folder, 'scene.mp4');
  const epV1File = join(folder, 'ep-v1.mp4');
  const clipMp4File = join(folder, 'clip.mp4');
  const clipMovFile = join(folder, 'clip.mov');
  const archV1File = join(folder, 'arch-v1.mp4');

  fs.writeFileSync(sceneFile, sceneBytes);
  fs.writeFileSync(epV1File, epV1Bytes);
  fs.writeFileSync(clipMp4File, clipMp4Bytes);
  fs.writeFileSync(clipMovFile, clipMovBytes);
  fs.writeFileSync(archV1File, archV1Bytes);

  // Seed legacy 54fc5e9 path-hashed rejection rows in desk.sqlite BEFORE starting the server
  const legacySceneId = 'folder-myclips.scene-' + sha(resolve(sceneFile)).slice(0, 8);
  const legacyEpV1Id = 'folder-myclips.ep-v1-' + sha(resolve(epV1File)).slice(0, 8);
  const db = new DatabaseSync(join(home, 'desk.sqlite'));
  db.exec(`CREATE TABLE IF NOT EXISTS cut_events(
    seq INTEGER PRIMARY KEY, itemId TEXT NOT NULL, sha256 TEXT NOT NULL, master TEXT,
    state TEXT NOT NULL, reason TEXT NOT NULL, updatedAt INTEGER NOT NULL,
    updatedBy TEXT NOT NULL, activeWorker TEXT);`);
  db.prepare('INSERT INTO cut_events VALUES(NULL,?,?,?,?,?,?,?,?)').run(
    legacySceneId, sha(sceneBytes), null, 'rejected', 'Legacy rejection on unversioned scene', 1700000000000, 'owner', null,
  );
  db.prepare('INSERT INTO cut_events VALUES(NULL,?,?,?,?,?,?,?,?)').run(
    legacyEpV1Id, sha(epV1Bytes), null, 'rejected', 'Legacy rejection on ep-v1', 1700000000001, 'owner', null,
  );
  db.close();

  const cfgFile = join(home, 'contentos.config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ watchFolders: [folder], dataDir: home }));
  const server = createDesk(home, { config: loadConfig(home, ''), artifactTtl: 0 });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const get = async (p) => (await fetch(base + '/api/' + p)).json();

  let box = await get('inbox?refresh=1');
  // P1-7: clip.mp4 and clip.mov (unversioned, same stem, different extension) MUST stay two separate items
  const clips = box.items.filter((i) => i.title === 'clip');
  assert.equal(clips.length, 2, 'clip.mp4 and clip.mov must not collapse');
  assert.equal(new Set(clips.map((i) => i.id)).size, 2);
  assert.deepEqual(new Set(clips.map((i) => i.hash)), new Set([sha(clipMp4Bytes), sha(clipMovBytes)]));

  // P0-1a: unversioned scene.mp4 keeps exact legacy path-hash ID and preserves rejected + blocked
  const scene = box.items.find((i) => i.hash === sha(sceneBytes));
  assert.ok(scene);
  assert.equal(scene.id, legacySceneId);
  assert.equal(scene.cut.rejected, true);
  assert.equal(scene.cut.blocked, true);
  assert.equal(scene.cut.state, 'rejected');
  assert.equal(scene.owner, false);

  // P0-1b: versioned ep-v1.mp4 preserves prior rejected + blocked state from legacy itemId
  const ep = box.items.find((i) => i.hash === sha(epV1Bytes));
  assert.ok(ep);
  assert.equal(ep.cut.rejected, true);
  assert.equal(ep.cut.blocked, true);
  assert.equal(ep.cut.state, 'rejected');
  assert.equal(ep.owner, false);
  // Cannot bypass legacy rejection via item-state -> ready
  const bypass = await fetch(base + '/api/item-state', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ itemId: ep.id, sha256: ep.hash, state: 'ready', reason: 'Try bypass' }),
  });
  assert.equal(bypass.status, 409);

  // P1-8: Archiving incomplete arch-v1 pins to sha256 and MUST NOT hide fresh replacement arch-v2
  const archItem = box.items.find((i) => i.hash === sha(archV1Bytes));
  assert.ok(archItem);
  const archRes = await fetch(base + '/api/inbox/' + encodeURIComponent(archItem.id) + '/archive', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ archived: true }),
  });
  assert.equal(archRes.status, 200);
  assert.ok(!(await get('inbox?refresh=1')).items.some(i=>i.id===archItem.id));
  box = await get('inbox?archived=1');
  assert.equal(box.items.find((i) => i.id === archItem.id).archived, true);

  // Drop a fresh replacement cut arch-v2.mp4 with different sha256 under the same item ID
  const archV2Bytes = Buffer.from('arch-v2-fresh-replacement-' + 'f'.repeat(512));
  fs.writeFileSync(join(folder, 'arch-v2.mp4'), archV2Bytes);
  box = await get('inbox?refresh=1');
  const replaced = box.items.find((i) => i.id === archItem.id);
  assert.equal(replaced.hash, sha(archV2Bytes));
  assert.ok(!replaced.archived, 'fresh replacement cut with new sha256 must NOT stay hidden by archived_items');
});

test('approved items automatically hide from main panel into collapsed Decided drawer and persist across restart', async (t) => {
  const { JSDOM } = require('jsdom');
  const f = fixture(t);
  const dir = fs.mkdtempSync(join(tmpdir(), 'autohide-'));
  const startServer = async () => {
    const config = loadConfig(dir, '');
    config.artifacts = f.adapter;
    const s = createDesk(dir, { config, artifactTtl: 0 });
    s.listen(0, '127.0.0.1');
    await once(s, 'listening');
    return s;
  };
  let server = await startServer();
  const stop = async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  };
  t.after(async () => {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const url = () => 'http://127.0.0.1:' + server.address().port;

  // Approve second.card via real browser flow
  const html = (await (await fetch(url() + '/')).text()).replace('<html lang="en">', '<html lang="en" data-delay="60">');
  const win = new JSDOM(html, { url: url() + '/', pretendToBeVisual: true }).window;
  const nativeFetch = global.fetch;
  const old = { window: global.window, document: global.document, fetch: global.fetch };
  Object.assign(global, { window: win, document: win.document, fetch: (p, o) => nativeFetch(new URL(p, url()), browserOptions(url(), o)) });
  const wait = async (ok, ms = 3000) => {
    for (let i = 0; i < ms / 10 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(ok());
  };
  try {
    await import(pathToFileURL(join(__dirname, '../studio/main.mjs')).href + '?autohide=' + Math.random());
    await wait(() => win.document.querySelector('.z-needs .card[data-id="second.card"]'));
    win.document.querySelector('.z-needs .card[data-id="second.card"] .act.primary').click();
    // After 60ms delay, decision saves -> removed from .z-needs and placed in collapsed <details class="zone z-done">
    await wait(() => !win.document.querySelector('.z-needs .card[data-id="second.card"]') && win.document.querySelector('details.z-done'));
    const drawer = win.document.querySelector('details.z-done');
    assert.equal(drawer.open, false);
    assert.ok(drawer.querySelector('.card[data-id="second.card"].d-approve'));
    assert.equal(win.document.querySelector('.z-needs'), null);
  } finally {
    win.close();
    Object.assign(global, old);
  }

  // Restart server and verify approval persists and owner count stays 0
  await stop();
  server = await startServer();
  const after = await (await fetch(url() + '/api/inbox')).json();
  assert.equal(after.owner, 0);
  const card = after.items.find((i) => i.id === 'second.card');
  assert.equal(card.decision?.action, 'approve');
  assert.equal(card.owner, false);
});

test('a retirement cuts off approval, edit media and new ready events without touching other channels',async t=>{
  const f=fixture(t);
  const c=await desk(t,f.adapter);
  const first=await c.get('inbox');
  const card=first.items.find(i=>i.id==='second.card');
  const video=first.items.find(i=>i.id==='first.scene');
  assert.equal(card.owner,true);
  const rules=join(f.dir,'rules.json');
  const registry=rows=>fs.writeFileSync(rules,JSON.stringify({schema_version:1,killed_concepts:rows}));
  registry([{id:'winter',scope:'second',banned_ids:['card']},{id:'retired',scope:'global',banned_patterns:['secret winter'] }]);
  const controlled=await desk(t,f.adapter,{prepare:dir=>{
    fs.mkdirSync(join(dir,'local'));
    fs.writeFileSync(join(dir,'local','config.json'),JSON.stringify({killedConcepts:rules}));
  }});
  fs.writeFileSync(join(f.dir,'finished','take-one.package.json'),JSON.stringify({metadata:{concept:'secret winter'}}));
  const box=await controlled.get('inbox');
  assert.deepEqual(box.items.map(i=>i.id),['second.still']);
  assert.equal(box.owner,0);
  const archive=await controlled.get('inbox?archived=1');
  assert.equal(archive.items.filter(i=>i.conceptBlock==='KILLED_CONCEPT_RESURFACED' && i.archived && !i.stream).length,2);
  assert.equal((await controlled.get('edit/projects')).projects.length,0);
  for(const action of ['decide','approve-only']) await controlled.send('inbox/second.card/'+action,
    {action:'approve',hash:card.hash,packageHash:card.package.signature},0,'POST',404);
  for(const state of ['ready','approved']) await controlled.send('item-state',
    {itemId:video.id,sha256:video.hash,state,reason:'Review'},0,'POST',409);
  assert.equal((await fetch(controlled.url+video.stream)).status,404);
  assert.equal((await controlled.get('repurpose/second.card')).eligible,false);
  registry([{id:'other',scope:'garden',banned_ids:['card']}]);
  assert.equal((await controlled.get('inbox')).owner,1);
  fs.writeFileSync(rules,'{');
  const broken=await controlled.get('inbox');
  assert.equal(broken.concepts.source,'unavailable');
  assert.equal(broken.items.length,0);
  assert.notEqual(broken.cutVersion,box.cutVersion);
});

test('exact-package proof and optional channel health reach the desk without granting approval', async t=>{
  const f=fixture(t);
  const ledger=join(f.dir,'ledger.json');
  fs.writeFileSync(ledger,JSON.stringify({attempts:[{passed:true},{status:'crash'},{},{passed:false}]}));
  const c=await desk(t,f.adapter,{prepare:dir=>{
    fs.mkdirSync(join(dir,'local'));
    fs.writeFileSync(join(dir,'local','config.json'),JSON.stringify({attentionLedger:join(f.dir,'audience.json'),
      yieldLedgers:[{id:'second',path:ledger}]}));
  }});
  const info=await c.get('channel-health');
  assert.equal(info.attention.status,'unconfigured');
  fs.writeFileSync(join(f.dir,'audience.json'),JSON.stringify({schema_version:1,generated_at:'2026-01-06T12:00:00Z',
    channels:{'Harbor Kitchen':{status:'ANALYZED',analysis:{flags:[]},facts:{views:30},notes:['hidden text']}}}));
  const refreshed=await c.get('channel-health');
  const feed=await c.get('inbox');
  assert.equal(refreshed.attention.status,'available');
  const current=refreshed.channels.find(v=>v.id==='second');
  assert.equal(current.attention.views,30);
  assert.deepEqual(feed.verticals.find(v=>v.id==='second').attention,current.attention);
  assert.doesNotMatch(JSON.stringify(refreshed),/hidden text|audience\.json/);
  assert.equal(info.channels.find(v=>v.id==='second').yieldHealth.status,'FACTORY_OVERHAUL_REQUIRED');
  assert.equal(info.channels.find(v=>v.id==='first').yieldHealth,undefined);
  assert.ok(info.diagnostics.missingProof.some(i=>i.id==='second.card'));
  const card=(await c.get('inbox')).items.find(i=>i.id==='second.card');
  assert.equal(card.owner,true);
  const save=sha256=>fs.writeFileSync(join(f.dir,'finished','card.package.json'),JSON.stringify({
    sha256,readyForOwner:true,blindCouncilVerdict:'pass',viral_edge_vs_rival:'Stay for the full crossing',
    anti_clone_genome_id:'sail-01',competitor_recipe:{source:'A day at sea',verified:true,result:'40000 plays',
      checked_at:'2025-01-03',borrowed_mechanics:'Start underwater',upgrades:'End on the bridge'}}));
  save(card.hash);
  const box=await c.get('inbox');
  assert.equal(box.items.find(i=>i.id===card.id).creativeProof.anti_clone_genome_id,'sail-01');
  assert.ok(!box.diagnostics.missingProof.some(i=>i.id===card.id));
  assert.equal(box.owner,1);
  save('a'.repeat(64));
  const stale=(await c.get('inbox')).items.find(i=>i.id===card.id);
  assert.equal(stale.creativeProof,undefined);
  assert.equal(stale.owner,false);
});

test('scoped inbox hides retired bytes even under a new name and keeps archive access explicit',async t=>{
  const f=fixture(t);
  const rules=join(f.dir,'extra.json');
  const hash=require('node:crypto').createHash('sha256').update(fs.readFileSync(f.files.card)).digest('hex');
  const put=h=>fs.writeFileSync(rules,JSON.stringify({schema_version:1,killed_concepts:[
    {id:'old-cover',scope:'second',banned_hashes:[h]}]}));
  put(hash);
  const c=await desk(t,f.adapter,{prepare(dir){
    fs.mkdirSync(join(dir,'local'));
    fs.writeFileSync(join(dir,'local','config.json'),JSON.stringify({killedConceptsLocal:rules}));
  }});
  const scoped=await c.get('inbox?channel=harbor-kitchen');
  assert.deepEqual(scoped.items.map(i=>i.id),['second.still']);
  assert.equal(scoped.owner,0);
  assert.equal(scoped.archivedCount,1);
  assert.equal(scoped.agents.length,0);
  assert.deepEqual(scoped.verticals.map(v=>v.id),['second']);
  assert.equal((await fetch(c.url+'/api/artifacts/'+hash+'/stream')).status,404);
  const archive=await c.get('inbox?channel=second&archived=1');
  const retired=archive.items.find(i=>i.id==='second.card');
  assert.ok(retired.archived && !retired.owner && !retired.stream && !retired.restorable);
  const other=await c.get('inbox?channel=first');
  assert.equal(other.archivedCount,0);
  assert.equal(other.concepts.withheld.length,0);
  assert.ok(other.items.length && other.items.every(i=>i.vertical==='first'));
  assert.equal((await fetch(c.url+'/api/inbox?channel=missing')).status,404);
  put('b'.repeat(64));
  const live=await c.get('inbox?channel=second');
  assert.equal(live.owner,1);
  assert.notEqual(live.cutVersion,scoped.cutVersion);
});
