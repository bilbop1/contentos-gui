const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join, basename } = require('node:path');
const { tmpdir } = require('node:os');
const { once } = require('node:events');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { cutLedger } = require('../server/cuts.mjs');
const { repurposer } = require('../server/repurpose.mjs');
const { createDesk } = require('../server/index.mjs');
const { loadConfig } = require('../server/config.mjs');
const { contract, packagingHash } = require('../server/video-proof.mjs');
const { clean } = require('../server/voice.mjs');
const { inspect } = require('../scripts/privacy-check.mjs');

const sha = (text) => createHash('sha256').update(text).digest('hex');
const temp = (t, name) => {
  const dir = fs.mkdtempSync(join(tmpdir(), name));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const kitsIn = (dir) => {
  const base = join(dir, 'repurpose');
  return fs.existsSync(base) ? fs.readdirSync(base, { recursive: true }).filter((f) => !fs.statSync(join(base, f)).isDirectory()) : [];
};

// A finished video for a fictional channel, with every check it needs to be ready.
function video(id, change = {}) {
  const hash = sha('review ' + id), post = { platform: 'shorts', title: 'Harbor ' + id, copy: 'A quiet harbor morning.' };
  return {
    id: 'harbor.' + id, kind: 'video', vertical: 'harbor', title: 'Harbor ' + id, hash, master: { hash: sha('master ' + id) }, post,
    width: 1920, height: 1080, seconds: 200, crops: { [hash]: { focal: 0.3 } }, markers: [{ kind: 'impact', seconds: 41.5, label: 'Splash' }],
    package: { ready: true, signature: sha('package ' + id),
      evidence: { contract, cut: sha('cut ' + id), packaging: sha('packaging ' + id), music: sha('music ' + id), payload: packagingHash(post, hash) } },
    ...change,
  };
}
function bench(t, items, options = {}) {
  const dir = temp(t, 'repurpose-'), db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const cuts = cutLedger(db), events = [];
  let clock = 1000;
  const kits = repurposer({ dir, cuts, events: () => events, now: () => ++clock,
    decisions: async () => ({ items, verticals: [{ id: 'harbor', label: 'Harbor Kitchen' }] }), ...options });
  return { dir, cuts, events, kits, plan: (item, extra) => kits.plan(item.id, { hash: item.hash, ...extra }) };
}
const conflict = (pattern) => (e) => e.status === 409 && pattern.test(e.message);

test('a finished video becomes four platform plans and a launch week with nothing automatic', async (t) => {
  const item = video('ferry'), b = bench(t, [item]);
  assert.deepEqual(await b.kits.read(item.id), { item: item.id, hash: item.hash, eligible: true, reason: null, kit: null, current: false });
  const { created, kit } = await b.plan(item, { slots: { interrupt: 'The ferry left without its captain.' } });
  assert.equal(created, true);
  assert.deepEqual(kit.formats.map((f) => f.id), ['instagram_reels_9x16', 'youtube_shorts_9x16', 'tiktok_9x16', 'x_native_clip']);
  const [reels, shorts, tiktok, x] = kit.formats;
  for (const f of [reels, shorts, tiktok]) assert.deepEqual([f.width, f.height, f.fit.reframe], [1080, 1920, true]);
  assert.deepEqual([x.width, x.height, x.fit.reframe], [1920, 1080, false]);
  assert.deepEqual(shorts.safeZone, { x: 0, y: 192, width: 907, height: 1305, estimate: true });
  for (const f of kit.formats) {
    const z = f.safeZone;
    assert.ok(z.x >= 0 && z.y >= 0 && z.width > 0 && z.height > 0 && z.x + z.width <= f.width && z.y + z.height <= f.height, f.id);
    assert.equal(f.fit.trimSeconds, Math.max(0, 200 - f.duration.maxSeconds), f.id);
    assert.deepEqual(f.hook.map((s) => s.role), ['0-3s pattern interrupt', 'payoff', 'comment-trigger CTA']);
    const [open, payoff, cta] = f.hook;
    assert.deepEqual([open.from, open.to, open.text], [0, 3, 'The ferry left without its captain.']);
    assert.ok(payoff.from === open.to && payoff.at === 41.5 && cta.from === payoff.to && cta.to === f.duration.planSeconds, f.id);
    assert.equal(cta.text, null);
    assert.equal(f.render.engine, 'hyperframes');
    assert.equal(f.render.status, 'not_set_up');
    assert.deepEqual([f.render.props.focalX, f.render.props.sourceSha256], [0.3, item.master.hash]);
    assert.ok(Object.values(f.render.props).every((v) => ['string', 'number'].includes(typeof v)));
  }
  assert.equal(kit.launchWeek.publishing, 'manual');
  assert.equal(kit.launchWeek.link, '/edit#item-harbor.ferry');
  assert.ok(kit.launchWeek.checklist.every((c) => c.link === kit.launchWeek.link && c.day >= 1 && c.day <= 7 && clean(c.task)));
  assert.ok(kit.formats.flatMap((f) => f.hook).every((s) => clean(s.brief)));
  const files = kitsIn(b.dir);
  assert.deepEqual(files.map((f) => basename(f)), ['repurpose-kit.json']);
  assert.deepEqual(JSON.parse(fs.readFileSync(join(b.dir, 'repurpose', files[0]), 'utf8')), kit);
  assert.deepEqual(await b.kits.read(item.id), { item: item.id, hash: item.hash, eligible: true, reason: null, kit, current: true });
});

test('planning again changes nothing, keeps written lines, and repairs a damaged file', async (t) => {
  const item = video('ferry'), b = bench(t, [item]);
  const [one, two] = await Promise.all([b.plan(item, { slots: { cta: 'Bow or stern?' } }), b.plan(item)]);
  assert.deepEqual([one.created, two.created], [true, false]);
  assert.deepEqual(two.kit, one.kit);
  const path = join(b.dir, 'repurpose', kitsIn(b.dir)[0]), before = fs.readFileSync(path);
  await b.plan(item);
  assert.deepEqual(fs.readFileSync(path), before);
  fs.writeFileSync(path, JSON.stringify({ ...one.kit, launchWeek: { publishing: 'automatic' } }));
  assert.equal((await b.kits.read(item.id)).kit, null);
  const fixed = await b.plan(item);
  assert.deepEqual([fixed.created, fixed.kit.signature, fixed.kit.slots.cta], [true, one.kit.signature, 'Bow or stern?']);
  fs.writeFileSync(path, '{ half a fi');
  assert.equal((await b.kits.read(item.id)).kit, null);
  assert.equal((await b.plan(item)).created, true);
  item.crops[item.hash].focal = 0.6;
  assert.equal((await b.kits.read(item.id)).current, false);
  assert.equal((await b.plan(item)).kit.formats[0].fit.focalX, 0.6);
  assert.equal(kitsIn(b.dir).length, 1);
});

test('a version that was sent back can never enter a kit, under any name or role', async (t) => {
  for (const state of ['rejected', 'queued', 'working', 'paused', 'done']) {
    const item = video('ferry'), b = bench(t, [item]);
    b.cuts.record(item, state, 'Fix the ending', 'owner', 1);
    await assert.rejects(b.plan(item), conflict(/sent back/), state);
    const seen = await b.kits.read(item.id);
    assert.deepEqual([seen.eligible, seen.kit], [false, null], state);
    assert.deepEqual(kitsIn(b.dir), [], state);
  }
  // The same bytes registered under another item, as the review file or as the upload original.
  const item = video('ferry');
  for (const other of [{ id: 'cove.copy', hash: item.hash }, { id: 'cove.copy', hash: item.master.hash }, { id: 'cove.copy', hash: sha('else'), master: { hash: item.hash } }]) {
    const b = bench(t, [item]);
    b.cuts.record(other, 'rejected', 'Wrong music', 'owner', 1);
    await assert.rejects(b.plan(item), conflict(/sent back/));
    assert.deepEqual(kitsIn(b.dir), []);
  }
  // A later approval of the same bytes does not clear the lock.
  const b = bench(t, [{ ...item, decision: { action: 'approve', seq: 9 } }]);
  b.cuts.record(item, 'rejected', 'Wrong music', 'owner', 1);
  await assert.rejects(b.plan(item), conflict(/sent back/));
});

test('sending a piece back after planning takes its kit off the disk', async (t) => {
  const item = video('ferry'), b = bench(t, [item]);
  await b.plan(item);
  assert.equal(kitsIn(b.dir).length, 1);
  b.cuts.record(item, 'rejected', 'Fix the ending', 'owner', 1);
  assert.equal((await b.kits.read(item.id)).kit, null);
  assert.deepEqual(kitsIn(b.dir), []);
  // Sent back while the file is being written: the third look is the one after the save.
  const late = video('late');
  let looks = 0;
  const race = bench(t, [late], { cuts: { locked: () => ++looks > 2 } });
  await assert.rejects(race.plan(late), conflict(/sent back/));
  assert.ok(looks > 2);
  assert.deepEqual(kitsIn(race.dir), []);
});

test('pictures follow the latest call on those exact bytes', async (t) => {
  const picture = { id: 'harbor.stew', kind: 'image', vertical: 'harbor', title: 'Harbor stew', hash: sha('stew'), width: 1080, height: 1350,
    package: { ready: true, signature: sha('stew package') } };
  const b = bench(t, [picture]);
  const { kit } = await b.plan(picture);
  assert.equal(kit.launchWeek.link, '/#/stage/harbor.stew');
  assert.ok(kit.formats.every((f) => f.fit.animate && f.duration.planSeconds === 12 && f.fit.trimSeconds === 0));
  const call = (seq, action, extra) => b.events.push({ seq, item: 'cove.stew', action, hash: picture.hash, ...extra });
  call(1, 'hold');
  await assert.rejects(b.plan(picture), conflict(/sent back/));
  call(2, 'fix', { revoked: 5 });
  assert.equal((await b.plan(picture)).ok, true);
  call(3, 'fix');
  call(4, 'note');
  await assert.rejects(b.plan(picture), conflict(/sent back/));
});

test('unfinished, blocked, hidden, changed and unknown pieces are refused', async (t) => {
  const cases = {
    'no package': { package: undefined }, 'not ready': { package: { ready: false, signature: sha('x') } },
    'no proof': { package: { ready: true, signature: sha('x') } }, blocked: { blocked: 'Waiting for a new cut.' },
    'cut blocked': { cut: { blocked: true, state: 'cooking' } }, held: { decision: { action: 'hold' } },
    'no length': { seconds: undefined }, 'no size': { width: undefined }, notice: { kind: 'notice' }, 'no file': { hash: undefined },
  };
  for (const [name, change] of Object.entries(cases)) {
    const item = video('ferry', change), b = bench(t, [item]);
    assert.equal((await b.kits.read(item.id)).eligible, false, name);
    await assert.rejects(b.kits.plan(item.id, { hash: item.hash }), (e) => [409, 422].includes(e.status), name);
    assert.deepEqual(kitsIn(b.dir), [], name);
  }
  const item = video('ferry'), hidden = video('hidden', { archived: true }), b = bench(t, [item, hidden]);
  await assert.rejects(b.plan(hidden), { status: 404 });
  for (const id of ['harbor.none', '../harbor.ferry', '..%2fharbor.ferry', '']) await assert.rejects(b.kits.plan(id, { hash: item.hash }), { status: 404 });
  await assert.rejects(b.kits.plan(item.id, { hash: sha('older') }), { status: 409 });
  for (const input of [{}, null, { hash: 'x' }]) await assert.rejects(b.kits.plan(item.id, input), { status: 422 });
  // A published piece stays usable after its upload details move on.
  const posted = video('posted', { cut: { state: 'posted', blocked: false }, package: { ready: false } });
  assert.equal((await bench(t, [posted]).plan(posted)).kit.source.stage, 'posted');
});

test('a kit holds no people, accounts, notes or locations', async (t) => {
  const place = ['D', ':'].join('') + '\\' + ['studio', 'cuts', 'ferry.mp4'].join('\\');
  const item = video('ferry', { title: 'Ferry from ' + place, decision: { action: 'approve', by: 'Sam Rivers', note: 'Sam says go' },
    notes: [{ seconds: 1, label: 'Sam note', author: 'Sam Rivers' }], receipt: 'Sam checked it' });
  item.post.account = 'sam-private-account';
  item.post.comment = 'Sam pinned this';
  item.package.evidence.payload = packagingHash(item.post, item.hash);
  const b = bench(t, [item], { hyperframes: temp(t, 'frames-') });
  const { kit } = await b.plan(item);
  const text = JSON.stringify(kit);
  assert.doesNotMatch(text, /sam|studio\\|frames-/i);
  assert.equal(kit.source.title, 'Ferry from ferry.mp4');
  assert.equal(inspect('kit.json', text), undefined);
  const key = ['pass', 'word'].join('') + ': correct-horse';
  for (const slots of [{ cta: key }, { cta: 'x'.repeat(201) }, { cta: 4 }, { other: 'x' }, [], { payoff: ['release', 'gate'].join(' ') }])
    await assert.rejects(b.plan(item, { slots }), { status: 422 }, JSON.stringify(slots));
});

test('the render plan is ready only when the template is really there', async (t) => {
  const dir = temp(t, 'frames-'), item = video('ferry'), b = bench(t, [item], { hyperframes: dir });
  const status = async () => (await b.plan(item)).kit.formats.map((f) => f.render.status);
  assert.deepEqual(await status(), Array(4).fill('not_set_up'));
  fs.writeFileSync(join(dir, 'hyperframes.json'), '{}');
  assert.deepEqual(await status(), Array(4).fill('template_missing'));
  fs.mkdirSync(join(dir, 'compositions'));
  fs.writeFileSync(join(dir, 'compositions', 'repurpose-tiktok-9x16.html'), '');
  assert.deepEqual(await status(), ['template_missing', 'template_missing', 'ready', 'template_missing']);
});

test('the local address plans a kit, refuses outsiders and honours a fix request', async (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'repurpose-desk-')), art = join(dir, 'card.svg'), adapter = join(dir, 'adapter.mjs');
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900"><rect width="1600" height="900" fill="#123"/></svg>';
  fs.writeFileSync(art, svg);
  fs.writeFileSync(adapter, `export async function read() { return { agents: [], verticals: [{ id: 'harbor', label: 'Harbor Kitchen' }], items: [
    { id: 'card', vertical: 'harbor', title: 'Card', file: ${JSON.stringify(art)}, owner: true, status: { tone: 'pass', label: 'Ready' },
      package: { sha256: '${sha(svg)}', readyForOwner: true, blindCouncilVerdict: 'pass' },
      post: { platform: 'facebook', format: 'text', account: 'Harbor Kitchen', copy: 'One pot.', rights: { tone: 'pass', label: 'Original' }, gate: [] } } ] }; }`);
  const config = loadConfig(dir, ''), serveHost = 'studio.example.' + 'ts.net';
  config.artifacts = adapter;
  config.operator.label = 'Sam Rivers';
  const server = createDesk(dir, { config, serveHost });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const port = server.address().port, url = 'http://127.0.0.1:' + port;
  // node:http has no blocked-port list, so a random port can never fail the run.
  const call = (path, { method = 'GET', body, headers = {} } = {}) => new Promise((done, fail) => {
    const req = require('node:http').request(url + '/api/' + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json', Origin: url } : {}), ...headers } }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; }).on('end', () => done({ status: res.statusCode, text, data: text && JSON.parse(text) }));
    }).on('error', fail);
    req.end(body && JSON.stringify(body));
  });
  const post = (path, body, headers) => call(path, { method: 'POST', body, headers });
  const first = await call('repurpose/harbor.card');
  assert.deepEqual([first.status, first.data.eligible, first.data.kit], [200, true, null]);
  const { hash } = first.data;
  assert.equal((await post('repurpose/harbor.card/plan', { hash }, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('repurpose/harbor.card/plan', { hash }, { Host: serveHost, Origin: 'https://' + serveHost, 'X-Forwarded-Proto': 'https' })).status, 403);
  assert.equal((await post('repurpose/harbor.card/plan', { hash }, { 'Content-Type': 'text/plain' })).status, 403);
  assert.equal((await post('repurpose/harbor.card/publish', { hash })).status, 404);
  assert.equal((await call('repurpose')).status, 404);
  assert.equal((await call('repurpose/harbor.none')).status, 404);
  assert.deepEqual(kitsIn(dir), []);
  const made = await post('repurpose/harbor.card/plan', { hash }), again = await post('repurpose/harbor.card/plan', { hash });
  assert.deepEqual([made.status, again.status], [201, 200]);
  assert.deepEqual(again.data.kit, made.data.kit);
  assert.equal(made.data.kit.source.channelLabel, 'Harbor Kitchen');
  assert.doesNotMatch(made.text, /Sam Rivers|repurpose-desk-|adapter/);
  const item = (await call('inbox')).data.items.find((i) => i.id === 'harbor.card');
  assert.equal((await post('inbox/harbor.card/decide', { action: 'fix', note: 'Brighter pot', hash }, { 'If-Match': String(item.rev) })).status, 200);
  assert.equal((await post('repurpose/harbor.card/plan', { hash })).status, 409);
  const after = await call('repurpose/harbor.card');
  assert.deepEqual([after.data.eligible, after.data.kit], [false, null]);
  assert.deepEqual(kitsIn(dir), []);
});

test('a killed concept is permanently refused and any earlier kit is removed', async (t) => {
  const regDir = temp(t, 'killed-reg-'), regFile = join(regDir, 'KILLED-CONCEPTS.json');
  const legacy = video('post-7', { title: 'Legacy 1938 Archival Scan' });
  const fresh = video('fresh-01', { title: 'Modern Vivid Food Debate' });
  fs.writeFileSync(regFile, JSON.stringify({ schema_version: 1, killed_concepts: [{id:"other", banned_ids:["older"]}] }));
  const b = bench(t, [legacy, fresh], { killedConcepts: regFile });
  assert.equal((await b.plan(legacy)).created, true);
  assert.equal(kitsIn(b.dir).length, 1);

  fs.writeFileSync(regFile, JSON.stringify({
    schema_version: 1,
    killed_concepts: [{
      id: 'deprecated-archival',
      scope: 'harbor',
      banned_ids: ['harbor.post-7'],
      banned_patterns: ['\\b1938\\b'],
      replacement_mandate: 'Use modern vivid local debates.',
    }],
  }));
  const check = await b.kits.read(legacy.id);
  assert.equal(check.eligible, false);
  assert.match(check.reason, /permanently retired \(deprecated-archival\)/);
  assert.deepEqual(kitsIn(b.dir), []);
  await assert.rejects(() => b.plan(legacy), conflict(/permanently retired/));
  assert.equal((await b.kits.read(fresh.id)).eligible, true);
  await assert.rejects(() => b.kits.plan(fresh.id,{hash:fresh.hash,slots:{interrupt:'1938'}}), conflict(/permanently retired/));
});
