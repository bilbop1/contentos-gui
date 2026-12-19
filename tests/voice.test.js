const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
const { once } = require('node:events');
const { pathToFileURL } = require('node:url');
const { createDesk } = require('../server/index.mjs');
const { loadConfig } = require('../server/config.mjs');
const { centralInstant } = require('../studio/rules.mjs');
const { BANNED, PHRASES, jargon, clean, audit, ownerLines, report } = require('../server/voice.mjs');

// The desk talks to its owner like a producer talks to a teammate. These tests fail loudly the
// moment pipeline shorthand reaches a card, a button, a drawer or a toast.
const root = resolve(__dirname, '..');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 1350"><rect width="1080" height="1350" fill="#123"/></svg>';
const none = (hits) => assert.equal(hits.length, 0, '\n' + report(hits));

// The exact lines the owner complained about, plus the rest of the old shorthand.
const ROBOTIC = [
  'Clear the live replay rehearsal?',
  'Your call: clear the live replay rehearsal? It records nothing and uploads nothing.',
  'The cut itself is a Pass 10 draft with no blind win yet.',
  'Clear the rehearsal',
  'Approve as labeled test',
  'It has no blind test yet, so it goes out labeled as a test.',
  'Clears every gate rule.',
  'Won its blind test, but the 5:53 AM CT flight check replaced this cut with the native recut.',
  'Replaced by the native recut',
  'Pass 6 is a private review draft with no blind win yet.',
  'It stays out of the first live test batch.',
  'Approve for live test',
  'Agents keep recutting. Nothing changes.',
  'Operator Gate: this post still has an open gate rule.',
  'Gate passed · not blind-tested',
  'Gate hold',
  'Passes the copy gate',
  'Keep as control',
  'It stays the control. Nothing changes.',
  'Sound-on both-order test open',
  'First picture rejected · restaging',
  'Episode manifest title · final copy not written',
  // A note answered with a shrug. Banned for good on Dec 15, 2026.
  'Not sure what to change: "cut to motion"',
  "Heard a problem here but couldn't tell what to change. Nothing changed.",
  // Older product labels.
  'Open ContentOS UI',
  'ContentOS UI • local drafts only',
];
// The same shorthand wearing a different coat: case, hyphens, plurals and spelling.
const DISGUISED = [
  'clear the LIVE-REPLAY rehearsal',
  'Clearing the rehearsal now',
  'Approve as a labelled test',
  'two gate-rules are open',
  'Pre-flight check rejected it',
  'the flightcheck replaced it',
  'waiting on the native re-cut',
  'Private Review Drafts',
  'It is a review draft.',
  'NOT SURE  WHAT TO CHANGE',
  'I couldn’t tell what to change',
  'CONTENTOS UI',
  'contentos_ui backup',
  'contentos-ui',
  'held for the live  test  batch',
  'No   blind\u00a0win',
  'agents keep recutting',
  'operator-gate',
  'gate_passed',
  'kept as the control',
  'restaged yesterday',
  'see reviewed_at for details',
  // Assembled here so this file never holds a real-looking location itself.
  ['saved under C', ':', '\\work\\cut.mp4'].join(''),
  'ask in agent-thread://v2/abc',
  'score is `7.5`',
];
// Plain talk, including reworded versions of the same thought. None of it may trip the guard.
const HUMAN = [
  "Give this cut a watch. Think it's ready to post?",
  'Watch this cut. Ready to post?',
  "Approving doesn't upload anything, it just marks it green-lit.",
  "Approving won't post it. It only marks it ready.",
  'Before YouTube, the music still needs its license.',
  "It hasn't gone up against the top rival tutorial yet.",
  "It hasn't beaten the rival yet.",
  'It beat the 333-share rival post 4 of 4 in a blind test.',
  'No blind test yet, so it goes out as an experiment.',
  'Approve as an experiment',
  'It sits out the first batch of posts.',
  'The episode is being re-rendered, and this cut stays as the one to beat.',
  'Nothing changes. The next cut shows up here by itself.',
  "Can't approve this one yet. The caption isn't written.",
  'It passed every check.',
  'A check is still failing.',
  'Old cut · being re-rendered',
  'Being reshot',
  'The first rehearsal dinner photo is live now.',
  'Booked a flight. Check the gate number at the airport.',
  'A test batch of cookies, labeled by hand.',
  'Shorts controls · estimate',
  'The control room feed looks good.',
  'Both of them work in either order.',
  'Recut the ending and it wins.',
  'Review draft',
  'Open the draft and review it.',
  '4:5 feed post · 1080 × 1350',
  '24.5 g peak · 15.8 g second hit',
  '6,051 of 6,051',
  'Model busy. Your notes are saved. Hit Retry.',
  'Note for the lead: the colors feel weird',
  "I'm not sure about this take, change it if you want.",
  'ContentOS GUI',
  'Back up ContentOS GUI',
  'ContentOS GUI · Old workroom',
  'Pick a channel, then clear your desk.',
];

// One of everything the desk can say, written the way the desk now talks.
function shelf(t, edit = (x) => x) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'voice-shelf-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const f = { clip: join(dir, 'take-one.mp4'), alt: join(dir, 'take-two.mp4'), card: join(dir, 'card.svg'), still: join(dir, 'still.png'), rival: join(dir, 'rival.svg') };
  fs.writeFileSync(f.clip, Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 251)));
  fs.writeFileSync(f.alt, Buffer.alloc(2048, 7));
  fs.writeFileSync(f.card, svg);
  fs.writeFileSync(f.rival, svg.replace('#123', '#321'));
  fs.writeFileSync(f.still, png);
  const data = edit({
    verticals: [
      { id: 'kitchen', label: 'Harbor Kitchen', priority: 2, tagline: 'Recipe cards · 2 launch posts' },
      { id: 'motors', label: 'Northlight Motors', priority: 1, tagline: 'Episode 2 · 2 renders across 1 scene' },
    ],
    items: [
      {
        id: 'guide',
        vertical: 'motors',
        title: 'Night guide',
        group: 'Pass 10',
        file: 'clip',
        owner: true,
        perimeter: true,
        status: { tone: 'hold', label: 'Your call' },
        receipt: 'Pass 10 · ready to post?',
        verdict: "Give this cut a watch. Think it's ready to post? Approving doesn't upload anything, it just marks it green-lit.",
        ifSkipped: "It waits here until you've watched it.",
        receipts: [
          { label: 'Frames that play', value: '6,051 of 6,051', tone: 'pass' },
          { label: 'Head-to-head', value: "Hasn't beaten the top rival yet", tone: 'hold' },
        ],
        recommendation: { action: 'approve', label: 'Mark it ready to post', why: 'Every frame plays clean. Green-lighting it is your call.' },
        takes: [
          { label: 'T1 · Chase', file: 'clip', markers: [{ seconds: 1, label: 'Impact · 24.5 g', kind: 'impact' }] },
          { label: 'T2 · Cabin', file: 'alt' },
        ],
        markers: [{ seconds: 1, label: 'Impact · 24.5 g', kind: 'impact' }],
        post: {
          platform: 'youtube',
          account: 'Northlight Motors',
          copyStatus: "Title and description aren't written yet",
          provenance: 'Our own capture, with your own voice on it.',
          rights: { tone: 'pass', label: 'Our footage', line: 'Captured on this PC' },
          gate: [
            { rule: 'Every frame plays', tone: 'pass', note: '6,051 of 6,051 frames' },
            { rule: 'Music license', tone: 'hold', note: 'Get the license before uploading' },
          ],
        },
      },
      {
        id: 'card', package:{sha256:require('node:crypto').createHash('sha256').update(svg).digest('hex'),readyForOwner:true,blindCouncilVerdict:'win'},
        vertical: 'kitchen',
        title: 'Harbor stew',
        group: 'Launch posts',
        file: 'card',
        owner: true,
        status: { tone: 'info', label: 'Not tested yet' },
        receipt: 'Passed the checks · no blind test yet',
        verdict: "The caption's written and it passed every check. It would go out as an experiment, not a proven winner.",
        ifSkipped: 'It sits out the first batch of posts.',
        receipts: [{ label: 'Blind test', value: 'Not run yet', tone: 'hold' }],
        recommendation: { action: 'approve', label: 'Approve as an experiment', why: "Nothing's wrong with it. It just hasn't beaten a rival post yet." },
        compare: { file: 'rival', label: 'Most-shared rival post', reveal: 'Rival · 333 shares' },
        post: {
          platform: 'facebook',format:'text',
          account: 'Harbor Kitchen',
          copy: 'One pot and one hour.\n\n1 cup stock\n\n1. Stir.',
          comment: 'Use the stock from the shells.',
          copyStatus: "Caption's clean",
          provenance: 'Our own card.',
          rights: { tone: 'pass', label: 'Original', line: 'No third-party image.' },
          gate: [{ rule: 'Recipe in the caption', tone: 'pass', note: 'Full ingredients and steps are in.' }],
        },
      },
      {
        id: 'still',
        vertical: 'kitchen',
        title: 'Dock photo',
        group: 'Launch posts',
        file: 'still',
        blocked: "Can't approve this one yet. The caption isn't written yet.",
        status: { tone: 'fail', label: 'Blocked' },
        receipt: "The caption isn't written yet.",
        verdict: "Can't approve this one yet. The caption isn't written yet.",
        recommendation: { action: 'fix', label: 'Finish the caption', why: 'The photo needs a caption.', note: 'Write the caption for this photo.' },
        post: { platform: 'facebook', account: 'Harbor Kitchen', copyStatus: "Caption isn't written yet", provenance: 'Our own photo.', gate: [{ rule: 'Caption wording', tone: 'hold', note: "The caption isn't written yet." }] },
      },
    ],
    agents: [{ vertical: 'motors', who: 'Night guide edit', line: 'Pass 11 is rendering. It swaps in here by itself once it checks out.', at: 1700000000000 }],
  });
  const adapter = join(dir, 'adapter.mjs');
  fs.writeFileSync(
    adapter,
    `const f = ${JSON.stringify(f)};
const file = (x) => (x && typeof x.file === 'string' ? { ...x, file: f[x.file] } : x);
export async function read() {
  const d = ${JSON.stringify(data)};
  d.items = d.items.map((i) => ({ ...file(i), takes: i.takes?.map(file), compare: file(i.compare) }));
  return d;
}`,
  );
  return { adapter, data };
}
async function desk(t, adapter, options = {}) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'voice-desk-'));
  const config = loadConfig(dir, '');
  config.artifacts = adapter;
  const server = createDesk(dir, { config, ...options });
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
  const get = async (path) => {
    const res = await fetch(url + '/api/' + path);
    assert.equal(res.status, 200, path);
    return res.json();
  };
  async function send(path, body, rev) {
    const res = await fetch(url + '/api/' + path, { method: 'POST', headers: { 'If-Match': String(rev), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const out = await res.json();
    assert.equal(res.status, 200, path + ' ' + JSON.stringify(out));
    return out;
  }
  return { url, get, send };
}

test('the guard catches every line the owner complained about and the rest of the old shorthand', () => {
  for (const line of ROBOTIC) assert.ok(jargon(line).length > 0, 'missed: ' + line);
  for (const line of DISGUISED) assert.ok(jargon(line).length > 0, 'missed the disguised form: ' + line);
  // The eight phrases named in the complaint each have their own rule.
  for (const [line, id] of [
    ['live replay rehearsal', 'live-replay-rehearsal'],
    ['labeled test', 'labeled-test'],
    ['gate rule', 'gate-rule'],
    ['flight check', 'flight-check'],
    ['native recut', 'native-recut'],
    ['private review draft', 'review-draft'],
    ['first live test batch', 'live-test-batch'],
    ['no blind win yet', 'blind-win'],
    ['Not sure what to change', 'dead-end'],
    ["couldn't tell what to change", 'dead-end'],
    ['ContentOS UI', 'old-name'],
    ['contentos-ui', 'old-name'],
  ])
    assert.ok(jargon(line).some((hit) => hit.id === id), line + ' should trip ' + id);
  assert.ok(BANNED.every((rule) => rule.id && rule.pattern instanceof RegExp && rule.say));
  assert.ok(PHRASES.length >= 12 && PHRASES.every((rule) => BANNED.includes(rule)));
});

test('plain talk passes, so rewording a line never trips the guard', () => {
  for (const line of HUMAN) assert.deepEqual(jargon(line), [], 'false alarm on: ' + line);
  assert.ok(clean('') && clean(undefined) && clean(null));
  assert.equal(clean('Gate hold'), false);
});

test('review issues use plain words on the card and keep the original for confirmation',()=>{
  const {checklist}=require('../studio/ui.mjs');
  const item={id:'film',package:{issues:['No complete both-order review.']}};
  assert.match(checklist(item),/No complete review in both viewing orders\./);
  assert.equal(item.package.issues[0],'No complete both-order review.');
  none(audit({items:[item]}));
  item.package.issues.push('Clear the live replay rehearsal?');
  assert.equal(audit({items:[item]})[0].path,'items[film].package.issues[1]');
});

test('a generated /api/inbox speaks plainly in every owner-facing field', async (t) => {
  const c = await desk(t, shelf(t).adapter);
  const box = await c.get('inbox');
  assert.equal(box.items.length, 3);
  const lines = ownerLines(box);
  // Every kind of field is really present, so a clean result is not an empty one.
  for (const part of ['.tagline', '.group', '.status.label', '.blocked', '.receipt', '.verdict', '.ifSkipped', '.recommendation.label', '.recommendation.why', '.recommendation.note', '.receipts[0].label', '.receipts[0].value', '.takes[0].label', '.markers[0].label', '.post.copyStatus', '.post.provenance', '.post.rights.label', '.post.rights.line', '.post.gate[0].rule', '.post.gate[0].note', '.compare.label', '.compare.reveal', '.who', '.line'])
    assert.ok(lines.some((l) => l.path.endsWith(part)), 'no ' + part + ' in the generated inbox');
  none(audit(box));
});

test('the sample desk a new install starts with speaks plainly too', async (t) => {
  const sample = join(root, 'local.example', 'artifacts.mjs');
  const raw = await (await import(pathToFileURL(sample).href)).read();
  none(audit(raw));
  const c = await desk(t, sample);
  const box = await c.get('inbox');
  assert.equal(box.items.length, 3);
  none(audit(box));
});

test('negative control: one robotic line in any owner-facing field fails the guard and names the field', async (t) => {
  const c = await desk(t, shelf(t).adapter);
  const box = await c.get('inbox');
  none(audit(box));
  const fields = ownerLines(box).map((l) => l.path);
  assert.ok(fields.length >= 50, String(fields.length));
  t.diagnostic('owner-facing fields planted one at a time: ' + fields.length);
  // Put the complaint's own sentence into each field in turn. Exactly that field must be named.
  const inject = (path, text) => {
    const copy = structuredClone(box);
    const m = /^(verticals|items|agents)\[([^\]]+)\]\.(.+)$/.exec(path);
    const list = copy[m[1]];
    let node = m[1] === 'agents' ? list[Number(m[2])] : list.find((x) => x.id === m[2]);
    const steps = m[3].split('.').flatMap((s) => {
      const k = /^(\w+)\[(\d+)\]$/.exec(s);
      return k ? [k[1], Number(k[2])] : [s];
    });
    for (const step of steps.slice(0, -1)) node = node[step];
    node[steps.at(-1)] = text;
    return copy;
  };
  for (const path of fields) {
    const hits = audit(inject(path, 'Clear the live replay rehearsal?'));
    assert.deepEqual([...new Set(hits.map((x) => x.path))], [path], path);
    assert.ok(hits.some((x) => x.id === 'live-replay-rehearsal'));
    // A plain rewording of the same thought in the same field passes.
    none(audit(inject(path, 'Watch this cut. Ready to post?')));
  }
  assert.match(report(audit(inject(fields[0], 'Approve as labeled test'))), /labeled test.*Plain version/);
  // The old product label is caught in every field too, and the fix it is told is the new name.
  for (const path of fields) for (const old of ['ContentOS UI', 'contentos-ui']) assert.deepEqual(audit(inject(path, 'Open ' + old + ' to see it')).map((x) => [x.path, x.id, x.say]), [[path, 'old-name', 'ContentOS GUI']], path);
  for (const path of fields) none(audit(inject(path, 'Open ContentOS GUI to see it')));
  // A shrug is caught in every field as well.
  for (const path of fields) assert.deepEqual(audit(inject(path, 'Not sure what to change: "cut"')).map((x) => [x.path, x.id]), [[path, 'dead-end']], path);
});

test('negative control: the old wording served through the real route is caught field by field', async (t) => {
  const old = (d) => {
    const [guide, card, still] = d.items;
    Object.assign(guide, {
      receipt: 'Clear the live replay rehearsal?',
      verdict: 'Your call: clear the live replay rehearsal? It records nothing and uploads nothing. The cut itself is a Pass 10 draft with no blind win yet.',
      ifSkipped: 'Agents keep recutting. Nothing changes.',
      recommendation: { action: 'approve', label: 'Clear the rehearsal', why: 'The flight check replaced this cut with the native recut.' },
    });
    guide.status.label = 'Control';
    Object.assign(card, {
      receipt: 'Gate passed · not blind-tested',
      verdict: 'Gate passed with the full caption written. Not blind-tested yet, so it would ship labeled as a test.',
      ifSkipped: 'It stays out of the first live test batch.',
      recommendation: { action: 'approve', label: 'Approve as labeled test', why: 'Clears every gate rule.' },
    });
    still.status.label = 'Gate hold';
    still.blocked = 'Operator Gate: this post still has an open gate rule.';
    d.verticals[0].tagline = 'Recipe cards · 2 gate-passed launch posts';
    d.agents[0].line = 'Pass 6 is a private review draft.';
    return d;
  };
  const adapter = shelf(t, old).adapter;
  const c = await desk(t, adapter);
  // Inspect original adapter copy as well as the live checklist that replaces incomplete calls.
  const raw = await (await import(pathToFileURL(adapter).href)).read();
  const hits = [...audit(await c.get('inbox')),...audit({...raw,items:raw.items.map(i=>({...i,id:i.vertical+'.'+i.id}))})];
  const found = new Set(hits.map((x) => x.path));
  for (const path of [
    'items[motors.guide].receipt',
    'items[motors.guide].verdict',
    'items[motors.guide].ifSkipped',
    'items[motors.guide].recommendation.label',
    'items[motors.guide].recommendation.why',
    'items[kitchen.card].receipt',
    'items[kitchen.card].verdict',
    'items[kitchen.card].ifSkipped',
    'items[kitchen.card].recommendation.label',
    'items[kitchen.card].recommendation.why',
    'items[kitchen.still].status.label',
    'items[kitchen.still].blocked',
    'verticals[kitchen].tagline',
    'agents[0].line',
  ])
    assert.ok(found.has(path), 'the guard missed ' + path);
  assert.throws(() => none(hits), /live replay rehearsal/);
});

test('the cards the desk writes itself speak plainly: clashes, shared channels and open blind tests', async (t) => {
  const when = '2027-05-04T14:00';
  const c = await desk(t, shelf(t).adapter, { now: () => centralInstant(when) - 3 * 3600000 });
  let rev = 0;
  const brand = async (name) => {
    const r = await c.send('brands', { name, accounts: { x: '@shared' } }, rev);
    rev = r.rev;
    return r.result;
  };
  const a = await brand('Northlight'),
    b = await brand('Harbor');
  for (const [id, time] of [[a.id, when], [b.id, '2027-05-04T14:20']]) rev = (await c.send('drafts', { title: 'Teaser ' + time, project: 'P', reviewer: 'R', brand: id, caption: 'C', variants: [{ platform: 'x', when: time }] }, rev)).rev;
  const box = await c.get('inbox');
  const clashes = box.items.filter((i) => i.id.startsWith('clash.'));
  assert.equal(clashes.length, 2);
  for (const card of clashes) {
    assert.match(card.receipt, /^Another brand is posting to @shared at /);
    assert.match(card.verdict, /within 30 minutes of each other/);
    assert.match(card.recommendation.label, /^Move one 30\+ min away$/);
    assert.ok(card.ifSkipped);
  }
  none(audit(box));
  // The lines built outside any adapter.
  const { inbox } = require('../server/inbox.mjs');
  const made = inbox({
    index: { verticals: [{ id: 'motors', label: 'Northlight Motors', priority: 1 }], items: [], agents: [], available: true },
    state: { brands: [], media: [], drafts: [], rooms: [{ brand: 'motors', element: 'thumbnail' }] },
    events: [],
    shared: [{ id: 'motors', unavailable: true }, { id: 'motors', episodes: [] }, { id: 'motors', episodes: [{ cuts: [1, 2] }] }],
  });
  assert.deepEqual(made.agents.map((x) => x.line), ["Couldn't read the shared files on this PC", 'No shared cuts on this PC yet', '2 shared cuts across 1 episode', 'A blind thumbnail test is still open']);
  none(audit(made));
  const localVideos = inbox({
    index: { verticals: [{ id:'motors', label:'Northlight Motors' }],
      items:[{ id:'motors.river', vertical:'motors', kind:'video', owner:true }], agents:[], available:true },
    state: { brands:[], media:[], drafts:[] }, events:[],
    shared: [{ id:'motors', episodes:[] }, { id:'motors', unavailable:true }],
  });
  assert.deepEqual(localVideos.agents.map(a=>a.line), ["Couldn't read the shared files on this PC"]);
});

function screenChecks(doc) {
  // Everything a person can read: text, tooltips, labels and placeholders.
  const said = () => {
    const out = [];
    const walker = doc.createTreeWalker(doc.body, 4);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.nodeValue.trim() && !n.parentElement.closest('script,style')) out.push(n.nodeValue.trim());
    for (const el of doc.body.querySelectorAll('[title],[aria-label],[placeholder]')) for (const a of ['title', 'aria-label', 'placeholder']) if (el.getAttribute(a)) out.push(el.getAttribute(a));
    return out;
  };
  const seen = new Set();
  const look = (where) => {
    assert.equal(doc.querySelector('kbd'), null, where);
    assert.doesNotMatch(doc.body.textContent, /keyboard shortcuts/i);
    const lines = said();
    assert.ok(lines.length > 5, where);
    for (const line of lines) {
      seen.add(line);
      const hits = jargon(line);
      assert.deepEqual(hits, [], where + ' shows "' + line + '"');
    }
  };
  return { look, seen };
}

test('the rendered studio shows no shorthand on any card, stage view, drawer or search row', async (t) => {
  const { JSDOM } = require('jsdom');
  const c = await desk(t, shelf(t).adapter);
  const html = (await (await fetch(c.url + '/')).text()).replace('<html lang="en">', '<html lang="en" data-delay="120">');
  const win = new JSDOM(html, { url: c.url + '/', pretendToBeVisual: true }).window;
  const nativeFetch = global.fetch;
  const globals = { window: win, document: win.document, fetch: (to, opts) => nativeFetch(new URL(to, c.url), opts) };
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
  await import(pathToFileURL(join(root, 'studio', 'main.mjs')).href + '?voice=' + Math.random());
  await wait(() => doc.querySelectorAll('.card[data-id]').length === 3);
  const { look, seen } = screenChecks(doc);
  assert.equal(doc.querySelector('.pulse .tabs'), null);
  look('Now');
  assert.equal(doc.querySelector('.card[data-id="motors.guide"] a.edit-go').getAttribute('href'), '/edit#item-motors.guide');
  assert.equal(doc.querySelector('.channel-row a[href*="channel=motors"]').getAttribute('href'), '/edit?channel=motors&tab=watch');
  // One name, everywhere a person can see it.
  assert.equal(doc.title, 'ContentOS GUI');
  assert.equal(doc.querySelector('.brand .word').textContent, 'ContentOS GUI');
  assert.equal(doc.querySelector('.brand').getAttribute('aria-label'), 'ContentOS GUI home');
  assert.ok([...seen].some((x) => x === 'Still cooking'));
  assert.ok(doc.querySelector('.package-list'));
  doc.querySelector('[data-act="agents"]').click();
  look('Agents drawer');
  win.location.hash = '#/week';
  await wait(() => doc.querySelector('.cal-days'));
  look('Calendar channels');
  for (const [layout,content] of [['grid','.week .day'],['lanes','.cal-days']]) {
    doc.querySelector('[data-layout="' + layout + '"]').click();
    assert.ok(doc.querySelector(content));
    const head = doc.querySelector('.calendar-head');
    assert.equal(head.querySelector('h1').textContent,'Calendar');
    assert.equal(head.querySelectorAll('[data-layout]').length,2);
    assert.equal(head.querySelector('[aria-pressed=true]').dataset.layout,layout);
    look('Calendar ' + layout);
  }
  win.location.hash = '#/channels';
  await wait(() => doc.querySelector('.account-view .account'));
  look('Accounts');
  win.location.hash = '#/now';
  await wait(() => doc.querySelector('.card[data-id]'));
  doc.querySelector('[data-act="palette"]').click();
  await wait(() => doc.querySelectorAll('.pal-row').length > 4);
  look('Search');
  assert.ok([...seen].some((x) => x === 'All files') && ![...seen].some((x) => /artifact/i.test(x)));
  doc.querySelector('[data-act="close-layer"]').click();
  const box = await c.get('inbox');
  let stages = 0;
  for (const item of box.items)
    for (const mode of item.modes) {
      // A still has nothing to cut or reframe, so the desk never opens those views for it.
      if (item.kind === 'image' && (mode === 'cut' || mode === 'crop')) continue;
      win.location.hash = '#/stage/' + encodeURIComponent(item.id) + '/' + mode;
      await wait(() => doc.querySelector('#stage .stage.m-' + mode)?.getAttribute('aria-label') === item.title);
      stages++;
      for (const d of doc.querySelectorAll('#stage details')) d.setAttribute('open', '');
      look('Stage ' + item.id + ' ' + mode);
    }
  assert.ok(stages >= 6, String(stages));
  for (const want of ['Details', "Where it's from", 'Pre-post checks', "What I'd do", 'Still cooking']) assert.ok([...seen].some((x) => x.includes(want)), 'never showed ' + want);
  // The negative control for this very scanner: a robotic line placed on screen is caught.
  doc.querySelector('#stage .v-line').textContent = 'Clear the live replay rehearsal?';
  assert.throws(() => look('Stage with a planted line'), /live replay rehearsal/);
});

test('Watch, Edit and Publish render plain controls with no keycaps or duplicate voice switch',async t=>{
  const { JSDOM } = require('jsdom');
  const { adapter } = shelf(t);
  const { read } = await import(pathToFileURL(adapter).href);
  const video = (await read()).items.find(i => i.id === 'guide');
  require('node:child_process').execFileSync('ffmpeg', [
    '-nostdin','-loglevel','error','-f','lavfi','-i','color=s=160x90:d=1','-threads','1','-y',video.file,
  ], { windowsHide:true });
  const digest = file => require('node:crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const master = join(require('node:path').dirname(adapter), 'master.mp4');
  require('node:child_process').execFileSync('ffmpeg', [
    '-nostdin','-loglevel','error','-f','lavfi','-i','color=s=320x180:d=1','-threads','1','-y',master,
  ], { windowsHide:true });
  const { dur } = await import(pathToFileURL(join(root,'studio','ui.mjs')).href);
  assert.equal(dur(119.8, {seconds:119.8}), '2:00');
  assert.equal(dur(119.8), '1:59');
  const pair = { ...video, project:'night-guide', expectedHash:digest(video.file),
    master:{ file:master, expectedHash:digest(master) },
    post:{ platform:'youtube', title:'Driving after dark', copy:'0:00 At the bridge', comment:'Would you cross?' } };
  const mock = join(require('node:path').dirname(adapter),'paired.mjs');
  fs.writeFileSync(mock, `export async function read(){return ${JSON.stringify({
    verticals:[{ id:'motors', label:'Northlight Motors' }],
    items:[pair,{...pair,id:'replaced',expectedHash:'0'.repeat(64)},
      {...pair,id:'missing',master:{...pair.master,expectedHash:'0'.repeat(64)}}]
  })}}`);
  const c = await desk(t, mock, { editPreview:false, editCapture:async()=>({empty:true}) });
  const {items} = await c.get('inbox');
  assert.deepEqual(items.map(i=>i.id),['motors.guide','motors.missing']);
  assert.equal(items[0].master.hash,pair.master.expectedHash);
  assert.equal(items[1].master,null);
  assert.match(items[1].blocked,/original/);
  assert.ok(!JSON.stringify(items).includes(master));
  const view = await c.get('edit/projects/night-guide');
  assert.equal(view.project.width,160);
  assert.equal(view.project.item,'motors.guide');
  const html = await (await fetch(c.url + '/edit')).text();
  const win = new JSDOM(html, { url:c.url + '/edit?channel=motors#item-motors.guide', pretendToBeVisual:true }).window;
  const doc = win.document;
  const old = { window:global.window, document:global.document, fetch:global.fetch };
  Object.assign(global,{ window:win, document:doc, fetch:(url,opts)=>old.fetch(new URL(url,c.url),opts) });
  win.HTMLMediaElement.prototype.pause = win.HTMLMediaElement.prototype.load = () => {};
  t.after(()=>{
    win.dispatchEvent(new win.Event('pagehide'));
    win.close();
    Object.assign(global,old);
  });
  const wait = async css => {
    for (let i=0;i<400 && !doc.querySelector(css);i++) await new Promise(r=>setTimeout(r,10));
    assert.ok(doc.querySelector(css),css);
  };
  await import(pathToFileURL(join(root,'studio','edit.mjs')).href + '?voice=' + Math.random());
  await wait('.room-tabs');
  const { look } = screenChecks(doc);
  for (const [tab,css] of [['watch','[data-review-action]'],['edit','[data-talk=auto]'],['voice','[data-narration] [data-record]'],['publish','[data-check]']]) {
    doc.querySelector('[data-room=' + tab + ']').click();
    await wait(css);
    assert.equal(doc.querySelector('.episode-room').dataset.roomMode,tab);
    assert.equal(doc.querySelector('.pulse .tabs,.ed-auto,[data-ed=auto]'),null);
    assert.equal(doc.querySelectorAll('.pulse .mic i').length,5);
    look(tab);
  }
  assert.equal(win.location.hash,'#night-guide');
  assert.equal(doc.querySelector('[data-preview]').getAttribute('href'),items[0].master.stream);
  assert.equal(doc.querySelector('[name=title]').value,pair.post.title);
  assert.equal(doc.querySelector('[name=caption]').value,pair.post.copy);
  assert.ok(doc.querySelector('[data-fields]').textContent.includes(pair.post.comment));
  const button = doc.querySelector('[data-check]');
  button.insertAdjacentHTML('beforeend','<kbd>P</kbd>');
  assert.throws(()=>look('planted keycap'),/planted keycap/);
  button.querySelector('kbd').remove();
  button.title='Approved FIFO buffer';
  assert.throws(()=>look('planted tooltip'),/Approved FIFO buffer/);
});

test('no screen, toast or error message in the source carries a banned phrase', () => {
  const files = [];
  const walk = (dir) => {
    for (const row of fs.readdirSync(join(root, dir), { withFileTypes: true })) {
      const name = dir + '/' + row.name;
      if (row.isDirectory()) walk(name);
      else if (/\.(mjs|js|html)$/.test(row.name)) files.push(name);
    }
  };
  for (const dir of ['studio', 'server', 'app', 'local.example', 'agent']) walk(dir);
  assert.ok(files.length > 25);
  const hits = [];
  for (const name of files) {
    if (name === 'server/voice.mjs') continue;
    const code = fs
      .readFileSync(join(root, name), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .split(/\r?\n/)
      .map((line) => line.replace(/(^|\s)\/\/.*$/, ''));
    code.forEach((text, n) => {
      const line = text;
      for (const hit of jargon(line.replace(/\b\w+(?:_\w+)+\b/g, ' '), PHRASES)) hits.push({ path: name + ':' + (n + 1), text: line.trim().slice(0, 160), ...hit });
    });
  }
  none(hits);
  // The scanner itself sees a planted phrase in code and ignores one in a comment.
  assert.equal(jargon("toast('Approve as labeled test')", PHRASES).length, 1);
  assert.equal(jargon("title = 'ContentOS UI'", PHRASES)[0].id, 'old-name');
  assert.equal(jargon("intent: 'Not sure what to change: ' + raw", PHRASES)[0].id, 'dead-end');
  // Every page a person can open carries the one name in its title.
  for (const page of ['studio/index.html', 'studio/legacy.html', 'app/index.html']) assert.match(fs.readFileSync(join(root, page), 'utf8'), /<title>ContentOS GUI(?: · [^<]+)?<\/title>/, page);
  assert.equal(jargon("x = 1; // the old gate rule lived here".replace(/(^|\s)\/\/.*$/, ''), PHRASES).length, 0);
});

// The real desk on this machine. It only runs where a private overlay exists.
const overlay = join(root, 'local', 'config.json');
const local = fs.existsSync(overlay) ? JSON.parse(fs.readFileSync(overlay, 'utf8').replace(/^\uFEFF/, '')) : null;

test('the real desk on this machine speaks plainly, straight from its own adapter', { skip: !local?.artifacts && 'no private overlay here' }, async () => {
  const raw = await (await import(pathToFileURL(resolve(root, local.artifacts)).href)).read();
  assert.ok(raw.items.length > 0, 'the adapter listed nothing');
  none(audit(raw));
  // A question for the owner always says what approving does, and never asks about a rehearsal.
  for (const item of raw.items.filter((i) => i.owner && i.perimeter)) {
    assert.match(item.receipt, /\?$/, item.id);
    // Connected YouTube channels can save a private draft on approval.
    assert.match(item.verdict, /doesn't (upload|post)|Approving saves a private draft on YouTube\.$/, item.id);
    assert.doesNotMatch(item.verdict, /approving [^.]*\b(public|unlisted)\b/i, item.id);
    assert.doesNotMatch(JSON.stringify([item.receipt, item.verdict, item.recommendation, item.ifSkipped]), /rehears/i, item.id);
  }
  for (const item of raw.items) {
    assert.ok(['approve', 'fix', 'hold', 'watch'].includes(item.recommendation?.action), item.id);
    for (const line of [item.verdict, item.receipt]) assert.ok(line && line.length <= 240, item.id);
  }
});

test('the live /api/inbox on this machine speaks plainly', { skip: !local?.server?.port && 'no private overlay here' }, async (t) => {
  const url = 'http://127.0.0.1:' + local.server.port;
  let res;
  try {
    res = await fetch(url + '/api/inbox', { signal: AbortSignal.timeout(20000) });
  } catch {
    return t.skip('the desk is not running on this machine right now');
  }
  assert.equal(res.status, 200);
  const box = await res.json();
  assert.ok(box.items.length > 0);
  none(audit(box));
});

test('each imported phrase fails at the exact field', () => {
  for (const receipt of ['Release gate holds', 'ON · Autopilot', 'Approved FIFO buffer', 'Blind Council / QA notes',
    'Pipeline notes', 'Drop schedule', 'Account Vault Locked', 'Live 5s telemetry']) {
    const hits = audit({ items: [{ id: 'episode', receipt }] });
    assert.ok(hits.some(hit => hit.path.endsWith('.receipt')), receipt);
  }
  assert.deepEqual(audit({ items: [{ receipt: 'Saved here. Ready to watch?' }] }), []);
});
