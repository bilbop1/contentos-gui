const test = require('node:test'),
  assert = require('node:assert/strict');
const { mkdtempSync, rmSync, writeFileSync, mkdirSync } = require('node:fs');
const { join } = require('node:path'),
  { tmpdir } = require('node:os'),
  { once } = require('node:events');
const { createDesk } = require('../server/index.mjs');
const { loadConfig } = require('../server/config.mjs');
const { store } = require('../server/store.mjs');
const { mutate } = require('../server/model.mjs');
const { orderPair, score } = require('../server/blind.mjs');
const { sharedChannel } = require('../server/sources/shared-channel.mjs');
const { zones, framing } = require('../server/video.mjs');
const { frameAt, frameTime, timecode, zoneIssues, checks, centralInstant } = require('../studio/rules.mjs');

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'backend-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'desk-http-')),
    c = loadConfig(dir, '');
  const seed = store(dir);
  const brand = 'island',
    accounts = { youtube: '@island', instagram: '@bay', tiktok: '@sea', x: '@tide' };
  const media = {
    id: 'one',
    brand,
    type: 'video/mp4',
    name: 'old.mp4',
    hash: 'a'.repeat(64),
    fps: 25,
    frames: 200,
    width: 1280,
    height: 720,
    seconds: 8,
    bytes: 3,
    audio: [],
  };
  const next = { ...media, id: 'two', hash: 'b'.repeat(64), frames: 212 };
  for (const m of [media, next]) {
    const path = join(seed.files, 'cache', m.hash);
    mkdirSync(path, { recursive: true });
    const fp = Buffer.alloc(192 * m.frames);
    fp.fill(200, (m === media ? 137 : 149) * 192, (m === media ? 138 : 150) * 192);
    writeFileSync(join(path, 'frames.bin'), fp);
    writeFileSync(join(seed.files, m.hash), 'abc');
  }
  const draft = seed.commit('0', (s) => {
    s.brands.push({ id: brand, name: 'Island', accounts });
    s.media.push(media, next);
    return mutate(s, 'POST', ['drafts'], {
      brand,
      reviewer: 'Partner',
      title: 'Trial',
      caption: 'A',
      variants: [
        { platform: 'long', media: media.id },
        { platform: 'x', when: '2026-11-01T00:30' },
      ],
    });
  }).result;
  seed.close();
  const ctx = { rev: 1, draft, brand, media, next };
  let server, url;
  async function close() {
    server.close();
    server.closeAllConnections();
    await once(server, 'close');
  }
  ctx.start = async () => {
    if (server) await close();
    server = createDesk(dir, {
      config: c,
      now: () => centralInstant('2026-11-01T01:15', 1),
      readPortfolio: async () => ({
        sampledAt: 100,
        projects: [],
        queue: {
          available: true,
          nodes: [
            { name: 'a', reachable: true, gpuSlots: 1, gpuUsed: 0 },
            { name: 'b', reachable: false, gpuUsed: 0 },
          ],
        },
      }),
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    url = 'http://127.0.0.1:' + server.address().port + '/api/';
  };
  await ctx.start();
  t.after(async () => {
    await close();
    rmSync(dir, { recursive: true, force: true });
  });
  ctx.fetch = (path) => fetch(url + path);
  ctx.get = async (path) => {
    const r = await ctx.fetch(path);
    assert.equal(r.status, 200, path);
    return r.json();
  };
  ctx.post = async (path, data, status = 200, method = 'POST', rev = ctx.rev) => {
    const r = await fetch(url + path, {
      method,
      headers: { 'If-Match': String(rev) },
      body: JSON.stringify(data),
    });
    const row = await r.json();
    assert.equal(r.status, status, path + ' ' + JSON.stringify(row));
    if (r.ok) ctx.rev = row.rev;
    return row.result;
  };
  return ctx;
}

test('fractional and whole fps seek inside each frame and clamp the final sample', () => {
  for (const fps of [24000 / 1001, 25, 30000 / 1001, 30, 60]) {
    const m = { fps, frames: Math.round(fps * 10) };
    for (const n of [0, 1, 137, Math.floor(m.frames / 2), m.frames - 1])
      assert.equal(frameAt(m, frameTime(m, n)), n);
    assert.equal(frameAt(m, 15), m.frames - 1);
    assert.equal(timecode(Math.round(fps) * 2 + 5, fps), '00:00:02:05');
  }
});
test('notes pin a frame to the current draft hash, relink only to a confirmed match, retain history on restart', async (t) => {
  const { draft: d, post, get, start } = await setup(t);
  const data = {
    draft: d.id,
    media: 'one',
    platform: 'long',
    text: 'Watch the cut',
    frame: 137,
    x: 0.1,
    y: 0.4,
  };
  for (const frame of [-1, 200, 5.5]) await post('notes', { ...data, frame }, 422);
  await post('notes', { ...data, media: 'two' }, 422);
  const note = await post('notes', data);
  assert.equal(note.seconds, 137 / 25);
  assert.equal(note.mediaHash, 'a'.repeat(64));
  const ambiguous = await post('notes', { ...data, frame: 50 });
  await post('drafts/' + d.id, { ...d, variants: [{ platform: 'long', media: 'two' }] }, 200, 'PUT');
  assert.equal((await get('suggest/' + ambiguous.id + '/two')).frame, null);
  assert.equal((await get('suggest/' + note.id + '/two')).frame, 149);
  const move = { from: note.id, media: 'two', frame: 149 };
  await post('notes', move, 422);
  await post('notes', { ...move, accept: true, frame: 137 }, 422);
  const link = await post('notes', { ...move, accept: true });
  await post('notes', { ...move, accept: true }, 422);
  assert.equal(link.x, 0.1);
  assert.equal(link.text, note.text);
  await post('notes', { resolve: link.id });
  await start();
  const notes = await get('notes');
  assert.equal(notes.length, 3);
  assert.equal(notes[0].frame, 137);
  assert.ok(notes[2].resolvedAt);
  assert.equal(notes[2].relinkedFrom, note.id);
});
test('blind orders balance across 200 seeded sessions and strongest rival must lose', () => {
  let seed = 11,
    first = 0;
  for (let i = 0; i < 200; i++) {
    const pair = orderPair(() => (seed = (seed * 16807) % 2147483647) / 2147483647 < 0.5);
    first += pair[0] === 'A';
    assert.notEqual(...pair);
  }
  assert.ok(Math.abs(first - 100) <= 10);
  const pair = (p, opponent = 0) => ({
    opponent,
    order: ['A', 'B'],
    votes: p.map((pick) => ({ pick, reason: 'why' })),
  });
  const win = pair(['A', 'B']),
    split = pair(['A', 'A']),
    lose = pair(['neither', 'neither']);
  const rows = [win, win, win, split, lose];
  assert.equal(score(rows).rate, 0.6);
  assert.equal(score(rows).pass, true);
  assert.equal(score([...rows, split]).pass, false);
  assert.equal(score([win, win, pair(['A', 'B'], 1), split, lose]).pass, false);
  assert.equal(score([win, pair(['A'])]).pass, false);
});
test('blind API rejects maker, missing reasons, replay and repeat votes, hides setup and flips sides', async (t) => {
  const { post, get, brand } = await setup(t);
  const room = await post('rooms', {
    brand,
    maker: 'Editor',
    element: 'title',
    candidate: 'Pine',
    opponents: [{ name: 'Original', value: 'Oak' }],
  });
  const path = 'rooms/' + room.id + '/ballot';
  await post(path, { judge: ' EDITOR ' }, 422);
  const a = await post(path, { judge: 'Lead' });
  assert.deepEqual(Object.keys(a).sort(), ['choices', 'kind', 'session', 'ticket']);
  const vote = (x) => ({
    session: x.session,
    ticket: x.ticket,
    pick: x.choices[0] === 'Pine' ? 'A' : 'B',
    reason: 'Faster',
  });
  await post(path, { ...vote(a), reason: '' }, 422);
  const b = await post(path, vote(a));
  assert.deepEqual(b.choices, a.choices.reverse());
  await post(path, vote(a), 409);
  assert.ok((await post(path, vote(b))).done);
  assert.ok((await post(path, { judge: 'lead' })).done);
  const [r] = await get('rooms');
  assert.equal(r.total, 1);
  assert.equal(r.pass, true);
  assert.equal(JSON.stringify((await get('state')).rooms).includes('Pine'), false);
});
test('anonymous media streams use ballot URLs and expire after voting', async (t) => {
  const { brand, post, fetch } = await setup(t);
  const r = await post('rooms', {
    brand,
    maker: 'Editor',
    element: 'cut',
    candidate: 'one',
    opponents: [{ name: 'Rival', value: 'two' }],
  });
  const path = 'rooms/' + r.id + '/ballot',
    a = await post(path, { judge: 'Outer' });
  assert.doesNotMatch(JSON.stringify(a), /old\.mp4|aaaaaaa|Editor|Rival/);
  assert.equal(await (await fetch(a.choices[0].slice(5))).text(), 'abc');
  await post(path, { ...a, pick: 'neither', reason: 'Unclear' });
  assert.equal((await fetch(a.choices[0].slice(5))).status, 404);
});
test('pipeline reopens only the selected decision and reminders, rejects stale/drop into gap, distinguishes both fall slots', async (t) => {
  const { draft: d, brand, get, post, rev } = await setup(t);
  const path = 'drafts/' + d.id + '/x/',
    proof = { version: 1, brand, handle: '@tide', reviewer: 'Partner' };
  await post(path + 'check', proof);
  await post(path + 'review', { ...proof, status: 'approved' });
  await post(path + 'reminder', { ...proof, when: d.variants[1].when, closed: true });
  const data = {
    ...proof,
    confirm: true,
    before: d.variants[1].when,
    lane: 'Scheduled-local',
    when: '2026-11-01T01:30',
  };
  await post(path + 'move', { ...data, when: '2026-03-08T02:30' }, 422);
  await post(path + 'move', data, 422);
  await post(path + 'move', { ...data, fold: 0, confirm: false }, 422);
  const moved = await post(path + 'move', { ...data, fold: 1 });
  assert.equal(moved.decision, null);
  assert.equal(moved.checked, false);
  await post(path + 'move', { ...data, fold: 0 }, 409, 'POST', rev);
  const row = await get('drafts/' + d.id);
  assert.deepEqual(row.variants[0], d.variants[0]);
  assert.equal(row.variants[1].fold, 1);
  const reminders = await get('reminders');
  assert.equal(reminders.items[0].status, 'Due Soon');
  assert.equal(reminders.items[0].target - centralInstant(data.when, 0), 3600000);
  assert.equal((await get('pipeline')).items[1].lane, 'Scheduled-local');
});
test('pipeline shows hidden account conflicts and forbids approval by dragging', async (t) => {
  const { draft: d, post, get, brand } = await setup(t);
  const b = await post('brands', { name: 'Another', accounts: { x: '@Tide' } });
  await post('drafts', {
    brand: b.id,
    title: 'Other',
    variants: [{ platform: 'x', when: '2026-11-01T00:50' }],
  });
  const rows = await get('pipeline?brand=' + brand);
  assert.equal(rows.hidden, 1);
  assert.equal(rows.items[1].hiddenConflicts, 1);
  await post(
    'drafts/' + d.id + '/x/move',
    {
      version: 1,
      brand,
      handle: '@tide',
      confirm: true,
      before: d.variants[1].when,
      lane: 'Approved',
      when: '',
    },
    422,
  );
});
test('metadata, safe zones, crop bounds and platform-specific sound checks', async (t) => {
  const { get } = await setup(t);
  const m = await get('media/one/metadata');
  assert.deepEqual(await get('safe-zones'), zones);
  for (const platform of ['reels', 'tiktok', 'shorts']) {
    assert.equal(zoneIssues({ box: [0.1, 0.84, 0.2, 0.1] }, zones[platform]).length, 1);
    assert.deepEqual(zoneIssues({ box: [0.4, 0.4, 0.1, 0.1] }, zones[platform]), []);
  }
  for (const platform of ['reels', 'tiktok', 'x']) {
    const issues = checks({ platform, title: 'A', caption: 'B' }, m);
    assert.equal(issues.includes('No audio stream.'), platform !== 'x');
  }
  assert.equal(framing(m, { edge: [0.9, 0.4, 0.1, 0.1] }).lost, false);
  assert.equal(framing(m, { wide: [0, 0, 1, 1] }).lost, true);
});
test('executive counts deduplicate measured posts and distinguish unknown from idle', async (t) => {
  const { draft, brand, get, post } = await setup(t);
  for (const day of ['2026-01-02', '2026-01-03'])
    await post('drafts/' + draft.id + '/results', {
      version: 1,
      brand,
      handle: '@tide',
      platform: 'x',
      source: 'verified',
      views: 2,
      start: day,
      end: day,
    });
  const e = await get('executive');
  assert.deepEqual(
    e.nodes.map((n) => n.pulse),
    ['idle', 'unreachable'],
  );
  assert.equal(e.verticals[0].measured, 1);
  assert.equal(e.verticals[0].output, null);
  assert.equal((await get('hooks/' + brand)).items.length, 8);
});
test('shared contract reads both authors by hash, rejects mismatches and leaves unknown bytes unresolved', async (t) => {
  const repo = scratch(t),
    hash = 'd'.repeat(64),
    root = join(repo, 'contentos');
  for (const dir of ['episodes', 'cuts', 'reviews/' + hash]) mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, 'episodes', 'a.json'), JSON.stringify({ episode: 'a', cuts: [hash] }));
  writeFileSync(join(root, 'cuts', hash + '.json'), JSON.stringify({ hash, label: 'Video', bytes: 1 }));
  const write = (name, cutHash) =>
    writeFileSync(
      join(root, 'reviews', hash, name + '.jsonl'),
      JSON.stringify({ id: name, frame: 1, cutHash, text: 'ok' }),
    );
  write('first', hash);
  write('second', hash);
  const { episodes } = await sharedChannel({ repo });
  assert.equal(episodes[0].cuts[0].reviews.length, 2);
  assert.equal(episodes[0].cuts[0].media, null);
  write('third', 'bad');
  await assert.rejects(() => sharedChannel({ repo }), /mismatch/);
});
