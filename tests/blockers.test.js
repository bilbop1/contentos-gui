const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
const { once } = require('node:events');
const { pathToFileURL } = require('node:url');
const { createDesk } = require('../server/index.mjs');
const { loadConfig } = require('../server/config.mjs');
const { blockers, blocks, plain, keep } = require('../server/blockers.mjs');
const { jargon, report } = require('../server/voice.mjs');

// "Needs you" reads one local list of what waits on the owner and shows it in plain talk. It
// never writes, never follows a location the list names, and only shows copy-paste packs from
// folders the operator listed.
const root = resolve(__dirname, '..');
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900"><rect width="1600" height="900" fill="#123"/></svg>';
// Locations are assembled here so this file never holds a real-looking one itself.
const drive = (...parts) => ['D', ':'].join('') + '\\' + parts.join('\\');
const home = (...parts) => '/' + 'Users' + '/sam/' + parts.join('/');
const tick = '`';

// Every string a person could read in a response. Addresses and ids are not prose.
function said(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) said(v, out);
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) if (!['url', 'id', 'stamp', 'reason'].includes(k)) said(v, out);
  return out;
}
const hitsIn = (value) => said(value).flatMap((text) => jargon(text).map((hit) => ({ path: 'blockers', text, ...hit })));
const none = (hits) => assert.equal(hits.length, 0, '\n' + report(hits));

function workspace(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'needs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pack = join(dir, 'rebrand-pack');
  const shorts = join(dir, 'shorts-upload');
  fs.mkdirSync(pack);
  fs.mkdirSync(shorts);
  fs.writeFileSync(
    join(pack, '0-COPY-PASTE-FIRST.txt'),
    [
      '========================================================================',
      'NORTHLIGHT MOTORS REBRAND PACK',
      '========================================================================',
      '',
      '------------------------------------------------------------------------',
      'STEP 2 (60 SEC) — UPDATE CHANNEL NAME AND DESCRIPTION',
      '------------------------------------------------------------------------',
      '[CHANNEL NAME]',
      'Northlight Motors',
      '',
      '[HANDLE — pick first available]',
      'Primary:  @NorthlightMotors',
      'Backup 1: @NorthlightDrives',
      '',
      '[CHANNEL DESCRIPTION — copy everything between the lines]',
      '(Note: check the links first.)',
      '------------------------------------------------------------------------',
      'Night drives on empty coast roads.',
      '',
      'New film every Friday.',
      '------------------------------------------------------------------------',
      '',
    ].join('\n'),
  );
  fs.writeFileSync(join(pack, '1-Avatar.png'), Buffer.from([137, 80, 78, 71]));
  fs.writeFileSync(join(pack, 'notes.md'), '## 01 | Coast road\n\nTitle\n\n```\nThe Coast Road at Last Light\n```\n\nPinned comment\n\n```\nWhich bend would you take flat out?\n```\n');
  fs.writeFileSync(join(pack, 'login-token.txt'), 'not for anyone');
  fs.writeFileSync(join(pack, 'keys.txt'), ['pass', 'word'].join('') + ': correct-horse-battery');
  fs.writeFileSync(join(pack, 'huge.txt'), 'x'.repeat(300 * 1024));
  fs.writeFileSync(join(shorts, 'upload.txt'), '[TITLE]\nA Short About a Bridge\n');
  fs.writeFileSync(join(dir, 'outside.txt'), 'this file sits outside every listed folder');
  const list = join(dir, 'HUMAN-BLOCKERS.json');
  const art = join(dir, 'card.svg');
  fs.writeFileSync(art, svg);
  const adapter = join(dir, 'adapter.mjs');
  fs.writeFileSync(
    adapter,
    `export async function read() {
  return { verticals: [{ id: 'motors', label: 'Northlight Motors', priority: 1 }], items: [{ id: 'card', vertical: 'motors', title: 'Card', file: ${JSON.stringify(art)}, owner: true, status: { tone: 'pass', label: 'Ready' }, receipt: 'Ready to look at' }], agents: [] };
}`,
  );
  return { dir, pack, shorts, list, adapter };
}
// The list the way another tool writes it: markup, shouting, locations, links and finished rows.
function listOf(w, rows, extra = {}) {
  const body = {
    schema_version: 1,
    last_verified: '2027-03-02 6:47 PM CT (' + tick + 'deskPC' + tick + ' / ' + tick + 'Mac' + tick + ')',
    blockers: rows,
    personal_reminders: ['Plug the mic in with a ' + tick + 'USB' + tick + ' data cable.', 'Deck is ready: https://example.com/deck.'],
    ...extra,
  };
  fs.writeFileSync(w.list, '﻿' + JSON.stringify(body, null, 1));
  return body;
}
const rows = (w) => [
  { id: 'watch-film', bucket: 'eyes_on', priority: 'P1', title: 'Watch ' + tick + 'Night Run' + tick + ' (' + tick + 'Pass 10' + tick + ')', why: 'First-hand taste check before upload.', target: 'Stream: https://example.com/night-run.mp4 · Thumb: ' + tick + drive('films', 'night-run', 'thumb.png') + tick, status: 'open' },
  { id: 'pay-music', bucket: 'hands_on', priority: 'P0', deadline: 'TONIGHT', title: 'Buy the **music license** (' + tick + '$203.88/yr' + tick + ')', why: 'Required by ' + tick + drive('films', 'night-run', 'MUSIC-NOTE.txt') + tick + '. Do NOT buy the cheaper plan.', target: tick + 'https://example.com/pricing/' + tick, status: 'open' },
  { id: 'rebrand', bucket: 'hands_on', priority: 'P1', title: 'Rebrand the channel + upload episode 1', why: 'Copy-paste pack is in ' + tick + w.pack + '\\' + tick + ' (' + tick + '0-COPY-PASTE-FIRST.txt' + tick + ').', details: ['Thumbnail: ' + tick + drive('films', 'night-run', 'thumb.png') + tick + '.', 'On the Mac: ' + tick + home('Downloads', 'Launch') + '/' + tick + '.'], target: tick + 'https://studio.example.com/channel/editing' + tick, status: 'open', goal_ids: ['motors'] },
  { id: 'old-done', bucket: 'hands_on', priority: 'P0', title: 'Already handled', why: 'Finished yesterday.', target: 'nowhere', status: 'done', closed_evidence: 'done' },
  { id: 'old-killed', bucket: 'greenlight', priority: 'P0', title: 'Dropped idea', why: 'No longer wanted.', target: 'nowhere', status: 'killed' },
  { id: 'no-status', bucket: 'greenlight', priority: 'P0', title: 'Row with no status', why: 'Not marked open.', target: 'nowhere' },
  { id: 'say-yes', bucket: 'greenlight', priority: 'P2', deadline: 'Tue Mar 3', title: tick + 'approve Tue 18' + tick + ' (or ' + tick + 'hold Tue' + tick + ')', why: 'Stays ' + tick + 'past_due' + tick + ' until you answer.', target: 'Reply ' + tick + 'approve Tue 18' + tick + ' in chat', status: ' Open ' },
  { id: 'local-step', bucket: 'hands_on', priority: 'P2', deadline: '60 SEC', title: 'Switch the sign-in to a local account', why: 'Part of the security plan.', target: tick + 'Settings -> Accounts -> Your info' + tick, status: 'open' },
  { id: 'shorts', bucket: 'somewhere_new', priority: 'P9', title: 'Upload three Shorts', why: 'Titles are written.', target: 'http://plain.example.com/studio', status: 'open' },
];
async function desk(t, w, settings) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'needs-desk-'));
  const config = loadConfig(dir, '');
  config.artifacts = w.adapter;
  if (settings !== null) config.blockers = settings ?? { path: w.list, packets: [{ path: w.pack }, { path: w.shorts, for: ['shorts'] }] };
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
  const raw = (path, opts) => fetch(url + '/api/' + path, opts);
  const get = async (path) => {
    const res = await raw(path);
    assert.equal(res.status, 200, path);
    return res.json();
  };
  return { url, raw, get };
}
const all = (box) => box.buckets.flatMap((b) => b.items);
const find = (box, id) => all(box).find((i) => i.id === id);

test('/api/blockers reads the live list: only open rows, in plain buckets, most urgent first', async (t) => {
  const w = workspace(t);
  listOf(w, rows(w));
  const c = await desk(t, w);
  const box = await c.get('blockers');
  assert.equal(box.available, true);
  // Exactly the rows whose status is "open". Done, killed and unmarked rows never show.
  assert.deepEqual(all(box).map((i) => i.id).sort(), ['local-step', 'pay-music', 'rebrand', 'say-yes', 'shorts', 'watch-film']);
  assert.equal(box.open, 6);
  assert.equal(JSON.stringify(box).includes('Already handled'), false);
  assert.equal(JSON.stringify(box).includes('Dropped idea'), false);
  assert.equal(JSON.stringify(box).includes('Row with no status'), false);
  // Plain buckets in a fixed order, and inside each one the most urgent comes first.
  assert.deepEqual(box.buckets.map((b) => [b.label, b.items.map((i) => i.id)]), [
    ['Hands-on', ['pay-music', 'rebrand', 'local-step']],
    ['Watch / check', ['watch-film']],
    ['Green light', ['say-yes']],
    ['Everything else', ['shorts']],
  ]);
  assert.deepEqual(box.counts, { P0: 1, P1: 2, P2: 3 });
  assert.equal(box.urgent, 1);
  assert.deepEqual(box.top, { id: 'pay-music', priority: 'P0', title: 'Buy the music license ($203.88/yr)' });
  // Markup, shouting and code names are gone. The facts stay.
  const pay = find(box, 'pay-music');
  assert.deepEqual([pay.priority, pay.deadline, pay.title], ['P0', 'Tonight', 'Buy the music license ($203.88/yr)']);
  assert.equal(pay.why, 'Required by MUSIC-NOTE.txt. Do NOT buy the cheaper plan.');
  assert.equal(find(box, 'local-step').deadline, '60 sec');
  assert.equal(find(box, 'say-yes').title, 'approve Tue 18 (or hold Tue)');
  assert.equal(find(box, 'say-yes').why, 'Stays past due until you answer.');
  assert.equal(find(box, 'shorts').priority, 'P2');
  assert.equal(box.checked, '2027-03-02 6:47 PM CT (deskPC / Mac)');
  // A real https page gets a button. Plain http stays text.
  assert.deepEqual(pay.links, [{ url: 'https://example.com/pricing/', host: 'example.com' }]);
  assert.deepEqual(find(box, 'watch-film').links.map((l) => l.url), ['https://example.com/night-run.mp4']);
  assert.deepEqual(find(box, 'shorts').links, []);
  assert.equal(find(box, 'shorts').where, 'plain.example.com');
  assert.deepEqual(box.reminders, [
    { text: 'Plug the mic in with a USB data cable.', links: [] },
    { text: 'Deck is ready: example.com.', links: [{ url: 'https://example.com/deck', host: 'example.com' }] },
  ]);
  // No location on this machine reaches the browser, in any spelling.
  const wire = JSON.stringify(box);
  for (const leak of [w.dir, w.dir.replaceAll('\\', '/'), w.dir.replaceAll('\\', '\\\\'), drive('films'), home('Downloads'), 'thumb.png' + tick, tick])
    assert.equal(wire.includes(leak), false, 'leaked ' + leak);
  assert.equal(find(box, 'rebrand').details[0], 'Thumbnail: thumb.png.');
  assert.equal(find(box, 'rebrand').details[1], 'On the Mac: Launch folder.');
  assert.equal(find(box, 'watch-film').where, 'Stream: example.com · Thumb: thumb.png');
});

test('/api/blockers follows the file on disk and never writes to it', async (t) => {
  const w = workspace(t);
  listOf(w, rows(w));
  const c = await desk(t, w);
  const first = await c.get('blockers');
  const before = [fs.readFileSync(w.list, 'utf8'), fs.statSync(w.list).mtimeMs];
  for (let n = 0; n < 5; n++) assert.equal((await c.get('blockers')).stamp, first.stamp);
  assert.deepEqual([fs.readFileSync(w.list, 'utf8'), fs.statSync(w.list).mtimeMs], before);
  // One row gets closed and one arrives. The very next read shows it, with a new stamp.
  const next = rows(w);
  next.find((r) => r.id === 'pay-music').status = 'done';
  next.push({ id: 'new-one', bucket: 'eyes_on', priority: 'P0', title: 'Look at the new banner', why: 'Just finished.', target: 'This page', status: 'open' });
  listOf(w, next);
  const second = await c.get('blockers');
  assert.notEqual(second.stamp, first.stamp);
  assert.equal(find(second, 'pay-music'), undefined);
  assert.equal(second.top.id, 'new-one');
  assert.equal(second.open, 6);
  // Nothing but a read is possible on this address.
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const res = await c.raw('blockers', { method, headers: { 'If-Match': '0', 'Content-Type': 'application/json' }, body: method === 'DELETE' ? undefined : '{}' });
    assert.ok(res.status >= 400, method + ' answered ' + res.status);
  }
  assert.equal((await c.get('blockers')).stamp, second.stamp);
});

test('a missing, broken or unconfigured list falls back calmly instead of failing', async (t) => {
  const w = workspace(t);
  // The file is not there.
  const c = await desk(t, w);
  const gone = await c.get('blockers');
  assert.deepEqual([gone.available, gone.reason, gone.open, gone.buckets, gone.packets], [false, 'missing', 0, [], []]);
  assert.equal(gone.note, "There's no list of things waiting on you on this PC.");
  // The file is not JSON, then JSON of the wrong shape.
  fs.writeFileSync(w.list, '{ not json');
  assert.deepEqual([(await c.get('blockers')).available, (await c.get('blockers')).reason], [false, 'unreadable']);
  fs.writeFileSync(w.list, JSON.stringify({ blockers: 'soon' }));
  const odd = await c.get('blockers');
  assert.deepEqual([odd.available, odd.reason, odd.note], [false, 'unreadable', "Couldn't read the list of things waiting on you."]);
  // Rows that are not objects are skipped, not fatal.
  fs.writeFileSync(w.list, JSON.stringify({ blockers: [null, 7, 'x', { id: 'ok', bucket: 'eyes_on', priority: 'P1', title: 'Look at this', status: 'open' }] }));
  assert.deepEqual(all(await c.get('blockers')).map((i) => i.id), ['ok']);
  // An empty list is a real answer with its own plain line.
  listOf(w, [{ id: 'x', bucket: 'eyes_on', title: 'Closed', status: 'done' }], { personal_reminders: [] });
  const empty = await c.get('blockers');
  assert.deepEqual([empty.available, empty.open, empty.empty, empty.buckets], [true, 0, "Nothing's waiting on you right now.", []]);
  // A fresh install has no list configured at all. The page still loads and the feed says so.
  const plainDesk = await desk(t, w, null);
  const off = await plainDesk.get('blockers');
  assert.deepEqual([off.available, off.reason, off.open], [false, 'off', 0]);
  assert.equal((await fetch(plainDesk.url + '/')).status, 200);
  assert.equal((await plainDesk.get('inbox')).items.length, 1);
  for (const answer of [gone, odd, empty, off]) none(hitsIn(answer));
});

test('every line in the feed is plain talk: buckets, empty states, rows and reminders', async (t) => {
  const w = workspace(t);
  listOf(w, rows(w));
  const c = await desk(t, w);
  const box = await c.get('blockers');
  const lines = said(box);
  assert.ok(lines.length > 40, String(lines.length));
  none(hitsIn(box));
  // The headings the app writes itself.
  for (const b of box.buckets) for (const line of [b.label, b.note]) assert.deepEqual(jargon(line), [], line);
  assert.deepEqual(box.buckets.map((b) => b.note), ['Only you can click, pay or sign in for these.', "Quick looks. Say if it's good.", 'One word from you and it gets done.', 'Also waiting on you.']);
});

test('negative control: shorthand and the old product name in the list never reach the feed', async (t) => {
  const w = workspace(t);
  const dirty = [
    { id: 'tour', bucket: 'eyes_on', priority: 'P2', title: 'ContentOS UI (' + tick + 'ContentOS UI' + tick + ') tour', why: 'Walk through it once. Clears every gate rule. It is quick.', target: 'Open ContentOS UI on this PC', status: 'open' },
    { id: 'recut', bucket: 'eyes_on', priority: 'P1', title: 'Clear the live replay rehearsal', why: 'The flight check replaced this cut with the native recut. Watch the new one.', details: ['Pass 6 is a private review draft with no blind win yet.', 'It runs 1:40.'], target: 'Approve as labeled test in chat', status: 'open' },
  ];
  const body = listOf(w, dirty, { personal_reminders: ['Agents keep recutting. Bring coffee.'] });
  // The scanner itself is live: pointed at the raw list it finds the shorthand and the old name.
  const rawHits = hitsIn(body);
  for (const id of ['old-name', 'gate-rule', 'live-replay-rehearsal', 'flight-check', 'native-recut', 'review-draft', 'blind-win', 'labeled-test', 'keep-recutting', 'markup'])
    assert.ok(rawHits.some((h) => h.id === id), 'the raw list should trip ' + id);
  assert.throws(() => none(rawHits), /ContentOS UI/);
  // Served through the real route, none of it is left.
  const c = await desk(t, w);
  const box = await c.get('blockers');
  none(hitsIn(box));
  const tour = find(box, 'tour');
  assert.equal(tour.title, 'ContentOS GUI tour');
  assert.equal(tour.why, 'Walk through it once. It is quick.');
  assert.equal(tour.where, 'Open ContentOS GUI on this PC');
  assert.equal(tour.trimmed, true);
  const recut = find(box, 'recut');
  assert.doesNotMatch(recut.title, /rehearsal/i);
  assert.equal(recut.why, 'Watch the new one.');
  assert.deepEqual(recut.details, ['It runs 1:40.']);
  assert.equal(recut.where, undefined);
  assert.equal(recut.trimmed, true);
  assert.deepEqual(box.reminders, [{ text: 'Bring coffee.', links: [] }]);
  // The count of left-out sentences is reported, so the writer of the list can see it.
  assert.ok(box.left >= 6, String(box.left));
  // And a feed that skipped the cleaning would fail this same check.
  const unclean = structuredClone(box);
  unclean.buckets[0].items[0].why = dirty[1].why;
  assert.throws(() => none(hitsIn(unclean)), /flight check/);
  unclean.buckets[0].note = 'Blocked by a gate rule.';
  assert.ok(hitsIn(unclean).some((h) => h.id === 'gate-rule'));
});

test('copy-paste packs come only from listed folders, open as text and never give away a location', async (t) => {
  const w = workspace(t);
  listOf(w, rows(w));
  const c = await desk(t, w);
  const box = await c.get('blockers');
  // The rebrand row names the listed folder, so its text files attach to it. The Shorts pack is tied by id.
  const rebrand = find(box, 'rebrand');
  assert.deepEqual(rebrand.packets.map((p) => p.name), ['0-COPY-PASTE-FIRST.txt', 'keys.txt', 'notes.md']);
  assert.deepEqual(find(box, 'shorts').packets.map((p) => p.name), ['upload.txt']);
  assert.deepEqual(box.packets, []);
  assert.ok(rebrand.packets.every((p) => /^[0-9a-f]{20}$/.test(p.id) && p.bytes > 0));
  // Pictures, secret-looking names, oversize files and files outside the folder are never offered.
  const names = JSON.stringify(box);
  for (const hidden of ['1-Avatar.png', 'login-token.txt', 'huge.txt', 'outside.txt']) assert.equal(names.includes(hidden), false, hidden);
  // One click opens the text, with each labelled piece ready to copy on its own.
  const pack = await c.get('blockers/packets/' + rebrand.packets[0].id);
  assert.equal(pack.name, '0-COPY-PASTE-FIRST.txt');
  assert.match(pack.text, /^=+\nNORTHLIGHT MOTORS REBRAND PACK/);
  assert.deepEqual(pack.blocks, [
    { section: 'Step 2 (60 sec) — update channel name and description', label: 'Channel name', text: 'Northlight Motors' },
    { section: 'Step 2 (60 sec) — update channel name and description', label: 'Handle', text: 'Primary:  @NorthlightMotors\nBackup 1: @NorthlightDrives' },
    { section: 'Step 2 (60 sec) — update channel name and description', label: 'Channel description', text: 'Night drives on empty coast roads.\n\nNew film every Friday.' },
  ]);
  const notes = await c.get('blockers/packets/' + rebrand.packets.find((p) => p.name === 'notes.md').id);
  assert.deepEqual(notes.blocks, [
    { section: '01 | Coast road', label: 'Title', text: 'The Coast Road at Last Light' },
    { section: '01 | Coast road', label: 'Pinned comment', text: 'Which bend would you take flat out?' },
  ]);
  assert.equal(JSON.stringify(pack).includes(w.dir.replaceAll('\\', '\\\\')), false);
  // A file that looks like it holds a password is refused, in plain words.
  const keys = await c.raw('blockers/packets/' + rebrand.packets.find((p) => p.name === 'keys.txt').id);
  assert.equal(keys.status, 422);
  const refusal = (await keys.json()).error;
  assert.match(refusal, /looks like a password or key/);
  assert.deepEqual(jargon(refusal), []);
  // An id is the only way in. A location, a made-up id or a climb out of the folder gets nothing.
  for (const bad of ['0'.repeat(20), 'f'.repeat(64), '..%2F..%2Foutside.txt', encodeURIComponent(join(w.dir, 'outside.txt')), 'outside.txt', '%2e%2e'])
    assert.equal((await c.raw('blockers/packets/' + bad)).status, 404, bad);
  assert.equal((await c.raw('blockers/packets/' + rebrand.packets[0].id + '/..')).status === 200, false);
  // A pack that is deleted stops opening.
  fs.rmSync(join(w.pack, 'notes.md'));
  assert.equal((await c.raw('blockers/packets/' + rebrand.packets.find((p) => p.name === 'notes.md').id)).status, 404);
  // A listed folder that does not exist is simply skipped.
  const lonely = blockers({ blockers: { path: w.list, packets: [{ path: join(w.dir, 'not-here') }, { path: join(w.shorts, 'upload.txt') }] } });
  const alone = await lonely.list();
  assert.deepEqual(alone.packets.map((p) => p.name), ['upload.txt']);
  assert.equal((await lonely.packet(alone.packets[0].id)).text, '[TITLE]\nA Short About a Bridge\n');
});

test('the helpers clean a note and find copy blocks the way the feed relies on', () => {
  assert.equal(plain(tick + 'ContentOS UI' + tick + ' is **live** at [the page](https://example.com/x).'), 'ContentOS GUI is live at the page.');
  assert.equal(plain('See ' + drive('a', 'b', 'file.txt') + ', then ' + home('Downloads', 'Pack') + '/.'), 'See file.txt, then Pack folder.');
  assert.equal(plain('Open https://www.example.com/a/b?c=1.'), 'Open example.com.');
  assert.equal(plain(42), '');
  assert.deepEqual(keep('Keep this. Clears every gate rule. And this!'), { text: 'Keep this. And this!', dropped: 1 });
  assert.deepEqual(blocks('[ONE]\nfirst\n\n[TWO — note]\nsecond\nline\n'), [
    { section: '', label: 'One', text: 'first' },
    { section: '', label: 'Two', text: 'second\nline' },
  ]);
  assert.deepEqual(blocks('nothing to copy here'), []);
  assert.deepEqual(blocks(undefined), []);
});

test('the Now view shows one calm strip, and the drawer opens links and copies a pack in one click', async (t) => {
  const { JSDOM } = require('jsdom');
  const w = workspace(t);
  listOf(w, rows(w));
  const c = await desk(t, w);
  const html = (await (await fetch(c.url + '/')).text()).replace('<html lang="en">', '<html lang="en" data-delay="120">');
  const win = new JSDOM(html, { url: c.url + '/', pretendToBeVisual: true }).window;
  const copied = [];
  Object.defineProperty(win.navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => void copied.push(text) } });
  const calls = [];
  const nativeFetch = global.fetch;
  const globals = {
    window: win,
    document: win.document,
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
  await import(pathToFileURL(join(root, 'studio', 'main.mjs')).href + '?needs=' + Math.random());
  await wait(() => doc.querySelector('.needs-bar'));
  const bar = doc.querySelector('.needs-bar');
  assert.equal(bar.tagName, 'BUTTON');
  assert.match(bar.textContent.replace(/\s+/g, ' '), /Needs you ?6 ?P0 1 ?P1 2 ?P2 3 ?First up: Buy the music license \(\$203\.88\/yr\) ?See all/);
  assert.ok(bar.classList.contains('hot'));
  bar.click();
  await wait(() => doc.querySelector('#layer .needs .nd-item'));
  const drawer = doc.querySelector('#layer .needs');
  assert.equal(doc.querySelector('#layer .panel h2').textContent, 'Needs you');
  assert.deepEqual([...drawer.querySelectorAll('.nd-bhead h3')].map((x) => x.textContent), ['Hands-on', 'Watch / check', 'Green light', 'Everything else', 'Small stuff']);
  assert.match(drawer.querySelector('.nd-sum').textContent, /6 things are waiting on you/);
  assert.match(drawer.querySelector('.nd-fresh').textContent, /Look only\. Nothing here posts, pays or changes a file\./);
  // Links: real https pages only, opened in a new tab without handing the page a way back.
  const anchors = [...drawer.querySelectorAll('a.nd-link')];
  assert.equal(anchors.length, 4);
  for (const a of anchors) {
    assert.match(a.getAttribute('href'), /^https:\/\//);
    assert.deepEqual([a.target, a.rel], ['_blank', 'noopener noreferrer']);
    assert.match(a.textContent, /^Open in browser/);
  }
  assert.equal(drawer.querySelector('[data-need="shorts"] a.nd-link'), null);
  // A pack loads the first time it is opened, then each piece copies with one click.
  const pack = drawer.querySelector('[data-need="rebrand"] .nd-pack');
  assert.match(pack.querySelector('summary').textContent, /0-COPY-PASTE-FIRST\.txt.*Preview and copy/);
  pack.open = true;
  pack.dispatchEvent(new win.Event('toggle'));
  await wait(() => doc.querySelectorAll('#layer [data-need="rebrand"] .nd-pack .nd-block').length === 3);
  const live = () => doc.querySelector('#layer [data-need="rebrand"] .nd-pack');
  assert.equal(live().open, true);
  assert.deepEqual([...live().querySelectorAll('.nd-bl')].map((x) => x.firstChild.textContent), ['Channel name', 'Handle', 'Channel description']);
  const buttons = [...live().querySelectorAll('.nd-copy')];
  assert.deepEqual(buttons.map((b) => b.textContent), ['Copy', 'Copy', 'Copy', 'Copy the whole file']);
  buttons[2].click();
  await wait(() => copied.length === 1);
  assert.equal(copied[0], 'Night drives on empty coast roads.\n\nNew film every Friday.');
  await wait(() => [...doc.querySelectorAll('.toast')].some((x) => /Copied · Channel description/.test(x.textContent)));
  live().querySelectorAll('.nd-copy')[3].click();
  await wait(() => copied.length === 2);
  assert.match(copied[1], /^=+\nNORTHLIGHT MOTORS REBRAND PACK/);
  // A refused pack says why, in plain words, and offers nothing to copy.
  const keys = [...doc.querySelectorAll('#layer [data-need="rebrand"] .nd-pack')].find((d) => /keys\.txt/.test(d.textContent));
  keys.open = true;
  keys.dispatchEvent(new win.Event('toggle'));
  await wait(() => doc.querySelector('#layer .nd-err'));
  assert.match(doc.querySelector('#layer .nd-err').textContent, /looks like a password or key/);
  // Everything a person can read in the drawer is plain talk, and no location is in the page.
  const lines = [];
  const walker = doc.createTreeWalker(doc.querySelector('#layer'), 4);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.nodeValue.trim() && !n.parentElement.closest('pre')) lines.push(n.nodeValue.trim());
  assert.ok(lines.length > 60);
  for (const line of lines) assert.deepEqual(jargon(line), [], 'the drawer shows "' + line + '"');
  assert.equal(doc.documentElement.outerHTML.includes(w.dir), false);
  // The whole visit only ever read. Not one request changed anything.
  assert.ok(calls.some(([, to]) => /\/api\/blockers$/.test(to)));
  assert.ok(calls.some(([, to]) => /\/api\/blockers\/packets\/[0-9a-f]{20}$/.test(to)));
  assert.deepEqual(calls.filter(([method]) => method !== 'GET'), []);
  // Search reaches the same list.
  doc.querySelector('#layer [data-act="close-layer"]').click();
  doc.querySelector('[data-act="palette"]').click();
  const input = doc.querySelector('#pal');
  input.value = 'needs';
  input.dispatchEvent(new win.Event('input', { bubbles: true }));
  assert.deepEqual([...doc.querySelectorAll('.pal-row .pal-t')].map((x) => x.textContent), ['Needs you']);
});

test('with nothing waiting the strip says so, and with no list there is no strip at all', async (t) => {
  const { JSDOM } = require('jsdom');
  const w = workspace(t);
  listOf(w, [{ id: 'x', bucket: 'eyes_on', title: 'Closed', status: 'done' }], { personal_reminders: [] });
  const c = await desk(t, w);
  const html = await (await fetch(c.url + '/')).text();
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
  await import(pathToFileURL(join(root, 'studio', 'main.mjs')).href + '?calm=' + Math.random());
  await wait(() => doc.querySelector('.needs-bar'));
  const bar = doc.querySelector('.needs-bar');
  assert.ok(bar.classList.contains('calm'));
  assert.match(bar.textContent, /Needs you\s*Nothing's waiting on you right now\./);
  bar.click();
  await wait(() => doc.querySelector('#layer .needs'));
  assert.match(doc.querySelector('#layer .nd-sum').textContent, /Nothing's waiting on you right now\./);
  assert.equal(doc.querySelectorAll('#layer .nd-item').length, 0);
  // The list goes away on disk. The drawer says so plainly the next time it is opened.
  fs.rmSync(w.list);
  doc.querySelector('#layer [data-act="close-layer"]').click();
  doc.querySelector('[data-act="palette"]').click();
  const input = doc.querySelector('#pal');
  input.value = 'needs you';
  input.dispatchEvent(new win.Event('input', { bubbles: true }));
  doc.querySelector('.pal-row').click();
  await wait(() => /no list of things waiting on you/.test(doc.querySelector('#layer .needs')?.textContent ?? ''));
  await wait(() => !doc.querySelector('.needs-bar'));
  assert.equal(doc.querySelector('.needs-slot').innerHTML, '');
});
