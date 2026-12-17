const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { once } = require('node:events');
const { pathToFileURL } = require('node:url');
const { createDesk } = require('../server/index.mjs');
const { loadConfig } = require('../server/config.mjs');
const { scan } = require('../scripts/privacy-check.mjs');
const { fresh } = require('../studio/ui.mjs');

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  'base64',
);
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 1350"><rect width="1080" height="1350" fill="#123"/></svg>';

// A fictional desk with one of everything the walkthrough shows: a tested post with a gate, an
// untested post, a no-default call and an agent-owned scene with two takes and an impact.
function fixture(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'tour-shelf-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const f = { clip: join(dir, 'take-one.mp4'), alt: join(dir, 'take-two.mp4'), card: join(dir, 'card.svg'), still: join(dir, 'still.png') };
  fs.writeFileSync(f.clip, Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 251)));
  fs.writeFileSync(f.alt, Buffer.alloc(2048, 7));
  fs.writeFileSync(f.card, svg);
  fs.writeFileSync(f.still, png);
  const adapter = join(dir, 'adapter.mjs');
  fs.writeFileSync(
    adapter,
    `const f = ${JSON.stringify(f)};
const post = (more) => ({ platform: 'facebook', account: 'Harbor Kitchen', copy: 'Hook line for the feed.\\n\\n1 cup stock\\n\\n1. Stir.', comment: 'Pinned note.',
  copyStatus: 'Passes the copy gate', provenance: 'Original card', rights: { tone: 'pass', label: 'Original', line: 'No third-party image' }, ...more });
export async function read() {
  return {
    verticals: [{ id: 'kitchen', label: 'Harbor Kitchen', priority: 2 }, { id: 'motors', label: 'Northlight Motors', priority: 1 }],
    items: [
      { id: 'card', package:{sha256:'${require('node:crypto').createHash('sha256').update(svg).digest('hex')}',readyForOwner:true,blindCouncilVerdict:'pass'}, vertical: 'kitchen', title: 'Card', file: f.card, owner: true, status: { tone: 'pass', label: 'Ready' }, receipt: 'Gate clear',
        verdict: 'Gate passed and it won its blind test 4 of 4 against the 333-share rival.', ifSkipped: 'It stays out of the batch.',
        recommendation: { action: 'approve', label: 'Approve for the test', why: 'Won 4 of 4 blind pairs against the 333-share rival post. It lost to the list format.' },
        post: post({ format:'text',gate: [{ rule: 'Recipe in caption', tone: 'pass', note: 'Full recipe' }, { rule: 'No bait', tone: 'pass', note: 'Clean' }] }) },
      { id: 'plain', vertical: 'kitchen', title: 'Plain', file: f.still, owner: true, status: { tone: 'info', label: 'Untested' },
        recommendation: { action: 'approve', label: 'Approve as a test' }, post: post({ gate: [{ rule: 'No bait', tone: 'fail', note: 'Banned phrasing' }] }) },
      { id: 'ask', vertical: 'kitchen', title: 'Ask', file: f.still, owner: true, perimeter: true, status: { tone: 'hold', label: 'Your call' } },
      { id: 'scene', vertical: 'motors', title: 'Scene', file: f.clip, status: { tone: 'hold', label: 'Control' },
        takes: [{ label: 'T1', file: f.clip, markers: [{ seconds: 1, label: 'Impact', kind: 'impact' }] }, { label: 'T2', file: f.alt }],
        markers: [{ seconds: 1, label: 'Impact', kind: 'impact' }] },
    ],
    agents: [{ vertical: 'motors', who: 'Lead', line: 'Rendering the recut', at: 1700000000000 }],
  };
}`,
  );
  return adapter;
}
async function desk(t, adapter) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'tour-desk-'));
  const config = loadConfig(dir, '');
  config.artifacts = adapter;
  const server = createDesk(dir, { config });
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
  return { url, get: async (path) => (await fetch(url + '/api/' + path)).json() };
}
// Loads the real studio into a DOM at the given address and records every request it makes.
async function open(t, c, path, before) {
  const { JSDOM } = require('jsdom');
  const html = (await (await fetch(c.url + path)).text()).replace('<html lang="en">', '<html lang="en" data-delay="120">');
  const win = new JSDOM(html, { url: c.url + path, pretendToBeVisual: true }).window;
  before?.(win);
  const calls = [];
  const nativeFetch = global.fetch;
  const globals = {
    window: win,
    document: win.document,
    confirm: () => assert.fail('confirm() is not allowed'),
    fetch: (to, opts) => {
      calls.push([opts?.method ?? 'GET', String(to)]);
      return nativeFetch(new URL(to, c.url), opts);
    },
  };
  const old = Object.fromEntries(Object.keys(globals).map((k) => [k, global[k]]));
  Object.assign(global, globals);
  t.after(() => {
    win.close();
    Object.assign(global, old);
  });
  const doc = win.document;
  const wait = async (ok, ms = 4000) => {
    for (let i = 0; i < ms / 10 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(ok(), String(ok));
  };
  await import(pathToFileURL(join(__dirname, '../studio/main.mjs')).href + '?tour=' + Math.random());
  await wait(() => doc.querySelectorAll('.card[data-id]').length === 4);
  const tour = () => doc.getElementById('tour');
  const at = (n) => wait(() => tour()?.dataset.step === String(n) && tour().dataset.ready === '1');
  const press = (key) => doc.body.dispatchEvent(new win.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  const click = (name) => tour().querySelector(`[data-tour="${name}"]`).click();
  return { win, doc, calls, wait, tour, at, press, click };
}
const frozen = (box) => JSON.stringify([box.rev, box.owner, box.items.map((i) => [i.id, i.rev, i.decision, i.crops, i.notes])]);

test('/tut and ?tut=1 serve the studio itself, with the tour module beside it and nothing else new', async (t) => {
  const c = await desk(t, fixture(t));
  const home = await (await fetch(c.url + '/')).text();
  for (const path of ['/tut', '/tut/', '/?tut=1', '/tut?x=1']) {
    const res = await fetch(c.url + path);
    assert.deepEqual([path, res.status, res.headers.get('content-type')], [path, 200, 'text/html; charset=utf-8']);
    assert.equal(await res.text(), home);
  }
  const mod = await fetch(c.url + '/studio/tour.mjs');
  assert.deepEqual([mod.status, mod.headers.get('content-type')], [200, 'text/javascript; charset=utf-8']);
  // The module has no decision route in it at all: it cannot save, vote or crop.
  const source = await mod.text();
  assert.ok(!/\/decide|method:|\bfetch\(|\bapi\(|XMLHttpRequest|sendBeacon/.test(source));
  for (const path of ['/tutorial', '/tut/x', '/studio/tut']) assert.equal((await fetch(c.url + path)).status, 404);
  assert.equal((await fetch(c.url + '/tut', { method: 'POST', headers: { 'If-Match': '0' } })).status, 404);
  // The page is still served with the policy that forbids inline script and style.
  assert.match((await fetch(c.url + '/tut')).headers.get('content-security-policy'), /default-src 'self'/);
});

test('a first visit gets a quiet offer and still no form field; status pills carry their own tint', async (t) => {
  const c = await desk(t, fixture(t));
  const before = frozen(await c.get('inbox'));
  const s = await open(t, c, '/');
  const { doc, win } = s;
  await s.wait(() => doc.querySelector('.tour-invite'));
  assert.equal(doc.getElementById('tour'), null);
  assert.equal(doc.querySelectorAll('input, textarea, select, form').length, 0);
  assert.equal(doc.querySelectorAll('.tour-invite button').length, 2);
  assert.doesNotMatch(doc.body.textContent, /Graph API|Connect Facebook/);
  // Only the complete post gets a green call. Missing fields and failed checks stay quiet.
  const tone = (id) => [...doc.querySelector(`.card[data-id="kitchen.${id}"] .badge`).classList].find((x) => x.startsWith('tn-'));
  assert.equal(tone('card'),'tn-pass');
  for (const id of ['plain','ask']) assert.match(doc.querySelector('.z-held .card[data-id="kitchen.'+id+'"] .badge').textContent,/Still cooking/);
  assert.equal(doc.querySelectorAll('.card.call .ord').length, 0);
  doc.querySelector('.tour-invite [data-tour="later"]').click();
  assert.equal(doc.querySelector('.tour-invite'), null);
  assert.equal(win.localStorage.getItem('contentos_tour_done'), 'later');
  // The palette lists the tour, and a Facebook search still finds only the connector.
  doc.querySelector('[data-act="palette"]').click();
  const search = doc.querySelector('#pal');
  const find = (q) => {
    search.value = q;
    search.dispatchEvent(new win.Event('input', { bubbles: true }));
    return [...doc.querySelectorAll('.pal-row .pal-t')].map((r) => r.textContent);
  };
  assert.deepEqual(find('facebook'), ['Connect Facebook Page']);
  assert.deepEqual(find('walkthrough'), ['Take the walkthrough']);
  doc.querySelector('.pal-row').click();
  await s.at(1);
  assert.equal(doc.getElementById('layer').hidden, true);
  s.press('Escape');
  assert.equal(doc.getElementById('tour'), null);
  assert.equal(win.localStorage.getItem('contentos_tour_done'), 'exit');
  assert.ok(!s.calls.some(([m]) => m !== 'GET'));
  assert.equal(frozen(await c.get('inbox')), before);
});

test('/tut replays all 8 pointer-first steps on the real desk, renders 0 <kbd> elements and never writes', async (t) => {
  const c = await desk(t, fixture(t));
  const before = frozen(await c.get('inbox'));
  // A finished tour never blocks a replay from the address bar.
  const s = await open(t, c, '/tut', (win) => win.localStorage.setItem('contentos_tour_done', 'done'));
  const { doc, win } = s;
  const stage = () => doc.querySelector('#stage .stage');
  const mode = () => (doc.getElementById('stage').hidden ? null : [...stage().classList].find((x) => x.startsWith('m-')));
  const seenTitles = [];
  const forbidden = /headline count|numbered card|pill counts|press Q|Hit Enter|Ctrl K|⌘K|A · Enter|U undoes|\bEsc\b/i;
  const expect = {
    1: () => assert.equal(mode(), null),
    2: () => {
      // Radial wheel demo is visible and look-only; decision keys never reach the desk while the tour is up.
      assert.ok(doc.querySelector('.radial.demo .rad-wheel'));
      assert.doesNotMatch(doc.querySelector('.radial.demo').textContent, forbidden);
      for (const k of ['a', 'r', 'h', 'u', 'q', 'j', '/']) s.press(k);
      assert.equal(doc.querySelectorAll('.card.pending, .card.decided, .fix-in').length, 0);
      assert.equal(doc.getElementById('toasts').children.length, 0);
      assert.equal(doc.getElementById('layer').hidden, true);
      assert.match(s.tour().querySelector('.tc-fine').textContent, /Nothing was approved/);
    },
    3: () => {
      assert.equal(doc.querySelector('.radial.demo'), null);
      assert.deepEqual([mode(), doc.querySelector('#stage .crumb-t').textContent], ['m-cut', 'Scene']);
      assert.ok(doc.querySelector('#stage .strip') && doc.querySelectorAll('#stage .take').length === 2 && doc.querySelector('#stage .mk.k-impact'));
      assert.equal(doc.querySelector('#stage .r-more').open, true);
    },
    4: () => {
      assert.equal(mode(), 'm-compare');
      for (const k of ['1', '2', '0']) s.press(k);
      assert.equal(doc.querySelectorAll('#stage .cmp-cell.won, #stage .cmp-cell.lost').length, 0);
      assert.match(doc.querySelector('#stage .under').textContent, /Name hidden until you vote/);
    },
    5: () => assert.ok(mode() === 'm-crop' && doc.querySelector('#stage [data-crop="save"]') && /Not saved yet/.test(doc.querySelector('#stage [data-cropstate]').textContent)),
    6: () => {
      assert.deepEqual([mode(), doc.querySelector('#stage .crumb-t').textContent], ['m-post', 'Card']);
      assert.ok(doc.querySelector('#stage .phone.fb') && doc.querySelector('#stage .copy-sheet .pinned') && doc.querySelector('#stage .r-prov'));
    },
    7: () => assert.ok(mode() === null && doc.querySelector('.z-held') && !doc.getElementById('agents').hidden),
    8: () => assert.ok(doc.querySelector('#layer .mg-form') && doc.querySelectorAll('#layer .mg-form input').length === 3 && /Disconnected · Dry-run ready/.test(doc.querySelector('#layer .mg-state').textContent)),
  };
  for (let n = 1; n <= 8; n++) {
    await s.at(n);
    if (n === 8) await s.wait(() => doc.querySelector('#layer .mg-form'));
    const card = s.tour().querySelector('.tour-card');
    assert.equal(doc.querySelectorAll('kbd').length, 0, 'Zero <kbd> elements allowed in DOM on step ' + n);
    assert.equal(card.querySelector('.tc-pill').textContent, `Step ${n} of 8`);
    assert.equal(card.getAttribute('role'), 'dialog');
    // Never a trap: every step can go on, go back and leave.
    const names = [...card.querySelectorAll('.tc-foot [data-tour], .tc-exit')].map((b) => b.dataset.tour);
    assert.deepEqual(names, ['exit', 'back', n === 8 ? 'replay' : 'skip', n === 8 ? 'done' : 'next']);
    assert.equal(card.querySelector('[data-tour="back"]').disabled, n === 1);
    assert.equal(card.querySelector('.tc-exit').textContent.trim(), 'Exit');
    // Two plain pointer-first sentences, zero internal jargon or keybind instructions.
    const body = card.querySelector('.tc-body').textContent;
    assert.equal(body.split(/(?<=[.!?])\s+/).length, 2, body);
    assert.ok(body.length < 250 && !/[—–]/.test(body), body);
    assert.doesNotMatch(card.textContent, forbidden);
    assert.equal(card.querySelectorAll('.tc-bar i').length, 8);
    assert.equal(card.querySelectorAll('.tc-bar i.past').length, n - 1);
    seenTitles.push(card.querySelector('h2').textContent);
    expect[n]?.();
    if (n === 3) s.click('skip');
    else if (n < 8) s.click('next');
  }
  assert.equal(new Set(seenTitles).size, 8);
  // The skipped step is offered again on the last card.
  assert.deepEqual([...s.tour().querySelectorAll('.tc-jump')].map((b) => b.textContent), ['3 · Full-screen Stage & takes']);
  // Back walks the real views in reverse: home agents, then post preview.
  s.click('back');
  await s.at(7);
  assert.equal(doc.getElementById('layer').hidden, true);
  s.click('back');
  await s.at(6);
  assert.equal(mode(), 'm-post');
  for (const n of [7, 8]) {
    s.click('next');
    await s.at(n);
  }
  s.tour().querySelector('.tc-jump').click();
  await s.at(3);
  s.click('exit');
  assert.equal(doc.getElementById('tour'), null);
  assert.equal(doc.querySelector('.radial.demo'), null);
  assert.deepEqual([mode(), doc.getElementById('layer').hidden, win.location.pathname + win.location.hash], [null, true, '/#/now']);
  // The desk works again the moment the tour is gone.
  doc.querySelector('[data-act="palette"]').click();
  assert.ok(doc.querySelector('#layer .palette'));
  assert.equal(doc.querySelectorAll('kbd').length, 0);
  doc.querySelector('#layer [data-act="close-layer"]').click();
  // Nothing was sent but reads, and no decision, vote, note or crop exists.
  assert.deepEqual(s.calls.filter(([m]) => m !== 'GET'), []);
  assert.ok(s.calls.some(([, p]) => p.includes('/api/connectors/meta/status')));
  assert.equal(frozen(await c.get('inbox')), before);
  assert.equal(doc.querySelectorAll('.card.pending, .card.decided').length, 0);
});

test('the post stage keeps the Operator Gate above the decision bar and never repeats the verdict', async (t) => {
  const c = await desk(t, fixture(t));
  const s = await open(t, c, '/', (win) => win.localStorage.setItem('contentos_tour_done', 'done'));
  const { doc } = s;
  assert.equal(doc.querySelector('.tour-invite'), null);
  doc.querySelector('.card[data-id="kitchen.card"] [data-open]').click();
  await s.wait(() => doc.querySelector('#stage .stage.m-post'));
  const rail = doc.querySelector('#stage .rail');
  assert.deepEqual([...rail.children].map((x) => x.className.split(' ')[0]), ['rail-scroll', 'gate-dock', 'rail-foot']);
  const dock = rail.querySelector('.gate-dock');
  // Every rule passed: one line that opens on demand, outside the scrolling area.
  assert.deepEqual([dock.open, dock.classList.contains('g-clear'), dock.querySelector('.gd-n').textContent], [false, true, '2 of 2 good']);
  assert.equal(dock.querySelectorAll('.gate li').length, 2);
  assert.equal(rail.querySelector('.rail-scroll .gate'), null);
  assert.ok(rail.querySelector('.tag.t-call.tn-pass'));
  // The recommendation keeps only what the verdict above it did not already say.
  assert.equal(rail.querySelector('.r-pick .why'),null);
  doc.querySelector('#stage [data-s="close"]').click();
  doc.querySelector('.card[data-id="kitchen.plain"] [data-open]').click();
  await s.wait(() => doc.querySelector('#stage .crumb-t')?.textContent === 'Plain');
  // A failing rule opens the gate by itself.
  const open2 = doc.querySelector('#stage .gate-dock');
  assert.deepEqual([open2.open, open2.classList.contains('g-open'), open2.querySelector('.gd-n').textContent], [true, true, '0 of 1 good']);
  assert.match(doc.querySelector('#stage .tag.t-held').textContent,/Still cooking/);
  assert.equal(doc.querySelector('#stage [data-do="approve"]'),null);
});

test('a recommendation drops only the sentences that repeat the verdict', () => {
  const verdict = 'Gate passed and it won its blind test 4 of 4 against the 333-share rival. Ready for the live test.';
  assert.equal(fresh('Won 4 of 4 blind pairs against the 333-share rival post. It lost all 4 against the list format.', verdict), 'It lost all 4 against the list format.');
  assert.equal(fresh('The native recut replaces these scenes. New cuts are judged against this one.', 'The flight check replaced this cut with the native recut.'), 'New cuts are judged against this one.');
  assert.equal(fresh('Clears every gate rule.', 'Gate passed. No blind test yet.'), 'Clears every gate rule.');
  assert.equal(fresh('Anything at all.', ''), 'Anything at all.');
  assert.equal(fresh(undefined, verdict), '');
});

test('the privacy check finds nothing in any tracked file, the tour included', () => {
  const report = scan(join(__dirname, '..'));
  assert.deepEqual(report.issues, []);
  assert.ok(report.files > 80);
});
