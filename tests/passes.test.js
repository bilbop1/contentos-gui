const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { once } = require('node:events');
const { createHash } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { createDesk } = require('../server/index.mjs');
const { loadConfig } = require('../server/config.mjs');
const { scanVerifiedPasses } = require('../server/passes.mjs');

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function writePass(root, passNum, subdir, payload, verification, { stale = false, marker } = {}) {
  const passDir = join(root, 'Pass-' + passNum);
  const cutDir = join(passDir, subdir);
  fs.mkdirSync(cutDir, { recursive: true });
  const name = subdir + '-v' + passNum + '.mp4';
  const file = join(cutDir, name);
  const bytes = Buffer.from(payload);
  fs.writeFileSync(file, bytes);
  if (verification !== null) {
    const checkPath = join(cutDir, 'Verification.json');
    fs.writeFileSync(checkPath, JSON.stringify({ name, ...verification }));
    const now = Date.now() / 1000;
    if (stale) {
      fs.utimesSync(checkPath, now - 60, now - 60);
      fs.utimesSync(file, now, now);
    } else {
      fs.utimesSync(file, now - 10, now - 10);
      fs.utimesSync(checkPath, now, now);
    }
  }
  if (marker) fs.writeFileSync(join(cutDir, marker), 'deprecated');
  return { file, hash: sha256(bytes) };
}

async function startDesk(t, adapter, options = {}) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'desk-passes-'));
  const config = loadConfig(dir, '');
  config.artifacts = adapter;
  const server = createDesk(dir, { config, artifactTtl: 0, ...options });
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
  return { url, dir, get };
}

test('self-healing pass promotion purges Pass 3 / Pass 2 / v1 / superseded cuts and auto-promotes newer verified Pass-N', async (t) => {
  const root = fs.mkdtempSync(join(tmpdir(), 'passes-tree-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const subdir = '01-Guide';
  // Legacy v1 first cut (rejected)
  const v1Dir = join(root, subdir);
  fs.mkdirSync(v1Dir, { recursive: true });
  const v1Bytes = Buffer.from('v1-first-cut-payload-' + 'a'.repeat(512));
  fs.writeFileSync(join(v1Dir, subdir + '.mp4'), v1Bytes);
  const v1Hash = sha256(v1Bytes);

  // Pass 2 & Pass 3: legacy rejected vocal-song drafts (no clean audio screen)
  const p2 = writePass(root, 2, subdir, 'pass-2-rejected-song-' + 'b'.repeat(512), { full_decode: 6000, black_frames: [] });
  const p3 = writePass(root, 3, subdir, 'pass-3-rejected-song-' + 'c'.repeat(512), { full_decode: 6000, black_frames: [] });

  // Pass 4: clean audio, but superseded by Pass 5
  const p4 = writePass(root, 4, subdir, 'pass-4-clean-older-' + 'd'.repeat(512), {
    full_decode: 6000,
    black_frames: [],
    music_track: 'ES_Clean_Track.mp3',
    one_time_control_effects_vs_rejected_song_peak_normalized_xcorr: { value: 0.0636 },
  });

  // Pass 5: latest clean verified pass
  const p5 = writePass(root, 5, subdir, 'pass-5-active-verified-' + 'e'.repeat(512), {
    full_decode: 5998,
    black_frames: [],
    music_track: 'ES_Clean_Track.mp3',
    music_note: 'PRIVATE DRAFT - license before upload',
    archive_audio_references_in_pass5_scripts: {},
    effects_minus_music_minus_game_sfx_max_abs: 0,
    game_sfx_screen_no_music_no_voice: { whisper: [], voice_activity: [] },
  });

  // Adapter wired to scanVerifiedPasses dynamically on every read()
  const passesMod = pathToFileURL(join(__dirname, '../server/passes.mjs')).href;
  const adapter = join(root, 'adapter.mjs');
  fs.writeFileSync(
    adapter,
    `import { scanVerifiedPasses } from ${JSON.stringify(passesMod)};
export async function read() {
  const found = await scanVerifiedPasses(${JSON.stringify(root)}, ${JSON.stringify(subdir)}, { minCleanPass: 4, requireCleanAudio: true });
  const best = found.active;
  const items = best ? [{
    id: 'guide-a',
    vertical: 'northlight',
    title: 'Guide A',
    group: 'Pass ' + best.n + ' cut',
    file: best.file,
    takes: [{ label: 'v' + best.n + ' · Pass ' + best.n, file: best.file }],
    status: { tone: 'run', label: 'Pass ' + best.n + ' draft' },
    receipt: 'Pass ' + best.n + ' clean verified cut',
    post: { platform: 'youtube', account: 'Northlight' },
  }] : [];
  return {
    verticals: [{ id: 'northlight', label: 'Northlight', priority: 1 }],
    items,
    agents: found.building ? [{ vertical: 'northlight', who: 'Pass ' + found.building + ' recut', line: 'Building Pass ' + found.building }] : [],
  };
}`,
  );

  const desk = await startDesk(t, adapter);

  // 1. Verify Pass 5 is active and Pass 4, Pass 3, Pass 2, v1 are completely absent everywhere
  let inbox = await desk.get('inbox');
  let arts = await desk.get('artifacts');
  const item5 = inbox.items.find((i) => i.id === 'northlight.guide-a');
  assert.ok(item5);
  assert.equal(item5.hash, p5.hash);
  assert.equal(item5.group, 'Pass 5 cut');
  assert.deepEqual(item5.takes.map((x) => x.label), ['v5 · Pass 5']);
  assert.equal(item5.compare, undefined);
  assert.ok(!item5.modes.includes('compare'), 'Single clean active pass must not open a polluted Compare picker');

  const artHashes5 = arts.items.map((a) => a.hash);
  assert.deepEqual(artHashes5, [p5.hash]);
  const statusOf = async (path) => {
    const res = await fetch(desk.url + path);
    await res.arrayBuffer();
    return res.status;
  };
  for (const purged of [p4.hash, p3.hash, p2.hash, v1Hash]) {
    assert.ok(!artHashes5.includes(purged), 'Purged hash must never appear in /api/artifacts');
    assert.equal(await statusOf('/api/artifacts/' + purged + '/stream'), 404);
  }
  assert.equal(await statusOf('/api/artifacts/' + p5.hash + '/stream'), 200);

  // Also verify Compare tab & deprecated takes never render in the browser stage
  const { JSDOM } = require('jsdom');
  const html = await (await fetch(desk.url + '/')).text();
  const win = new JSDOM(html, { url: desk.url, pretendToBeVisual: true }).window;
  const nativeFetch = global.fetch;
  const globals = {
    window: win,
    document: win.document,
    fetch: (p, o) => nativeFetch(new URL(p, desk.url), o),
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
  await import(pathToFileURL(join(__dirname, '../studio/main.mjs')).href + '?passes=' + Math.random());
  await wait(() => doc.querySelector('.card[data-id="northlight.guide-a"]'));
  doc.querySelector('.card[data-id="northlight.guide-a"] [data-open]').click();
  await wait(() => doc.querySelector('.stage'));
  assert.equal(doc.querySelector('[data-mode="compare"]'), null);
  assert.doesNotMatch(doc.querySelector('.stage').textContent, /Pass 3|Pass 2|First cut|v3|v2|v1/i);

  // 2. Drop an unverified Pass 6 (missing Verification.json): Pass 5 stays active, building=6 reported
  writePass(root, 6, subdir, 'pass-6-in-progress-' + 'f'.repeat(512), null);
  inbox = await desk.get('inbox');
  assert.equal(inbox.items[0].hash, p5.hash);
  assert.ok(inbox.agents.some((a) => a.who === 'Pass 6 recut'));

  // 3. Complete & verify Pass 6 on disk with zero manual edits: Pass 6 auto-promotes, Pass 5 auto-excluded
  const p6 = writePass(root, 6, subdir, 'pass-6-active-verified-' + 'g'.repeat(512), {
    full_decode: 6100,
    black_frames: [],
    music_track: 'ES_Clean_Track.mp3',
    archive_audio_references_in_pass6_scripts: {},
    effects_minus_music_minus_game_sfx_max_abs: 0,
  });
  inbox = await desk.get('inbox');
  arts = await desk.get('artifacts');
  const item6 = inbox.items.find((i) => i.id === 'northlight.guide-a');
  assert.equal(item6.hash, p6.hash);
  assert.equal(item6.group, 'Pass 6 cut');
  assert.deepEqual(item6.takes.map((x) => x.label), ['v6 · Pass 6']);
  assert.deepEqual(arts.items.map((a) => a.hash), [p6.hash]);
  assert.equal(await statusOf('/api/artifacts/' + p5.hash + '/stream'), 404);
  assert.equal(inbox.agents.length, 0);

  // 4. Drop a Pass 7 that fails audio screening or is marked deprecated: Pass 6 remains active
  const p7Dirty = writePass(root, 7, subdir, 'pass-7-dirty-audio-' + 'h'.repeat(512), {
    full_decode: 6100,
    black_frames: [],
    rejected_song_peak_normalized_xcorr: 0.72,
  });
  const p8Deprecated = writePass(root, 8, subdir, 'pass-8-deprecated-' + 'i'.repeat(512), {
    full_decode: 6100,
    black_frames: [],
    deprecated: true,
    archive_audio_references_in_pass8_scripts: {},
  });
  const scan = await scanVerifiedPasses(root, subdir, { minCleanPass: 4, requireCleanAudio: true });
  assert.equal(scan.active.n, 6);
  assert.deepEqual(scan.excluded.map((e) => e.n), [8, 7, 3, 2]);
  inbox = await desk.get('inbox');
  arts = await desk.get('artifacts');
  assert.equal(inbox.items[0].hash, p6.hash);
  assert.ok(!arts.items.some((a) => a.hash === p7Dirty.hash || a.hash === p8Deprecated.hash));
});

test('self-healing pass scanner auto-promotes variant subfolders (Pass-8 A/B) and promotes standard Pass-9 over them', async (t) => {
  const root = fs.mkdtempSync(join(tmpdir(), 'passes-variants-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const subdir = '01-Guide';
  // Pass 6 standard cut
  const p6 = writePass(root, 6, subdir, 'pass-6-standard-' + 'a'.repeat(512), {
    full_decode: 6000,
    black_frames: [],
    archive_audio_references_in_pass6_scripts: {},
    effects_minus_music_minus_game_sfx_max_abs: 0,
  });

  // Pass 8 sibling variants: 01-Guide-A-Clean and 01-Guide-B-TSideCam
  const writeVariant = (passNum, folder, mp4Name, payload, verification) => {
    const cutDir = join(root, 'Pass-' + passNum, folder);
    fs.mkdirSync(cutDir, { recursive: true });
    const file = join(cutDir, mp4Name);
    const bytes = Buffer.from(payload);
    fs.writeFileSync(file, bytes);
    const checkPath = join(cutDir, 'Verification.json');
    fs.writeFileSync(checkPath, JSON.stringify({ name: mp4Name, ...verification }));
    const now = Date.now() / 1000;
    fs.utimesSync(file, now - 10, now - 10);
    fs.utimesSync(checkPath, now, now);
    return { file, hash: sha256(bytes) };
  };

  const p8A = writeVariant(8, subdir + '-A-Clean', subdir + '-v8-A.mp4', 'pass-8-a-clean-' + 'b'.repeat(512), {
    full_decode: 6051,
    black_frames: [],
    music_track: 'ES_Clean_Track.mp3',
    archive_audio_references_in_pass8_scripts: {},
    effects_minus_music_minus_game_sfx_max_abs: 0,
  });
  // Also add an unreferenced 720p proxy beside it to prove only the verified master is picked
  fs.writeFileSync(join(root, 'Pass-8', subdir + '-A-Clean', subdir + '-v8-A-720p.mp4'), Buffer.from('proxy-720p'));

  const p8B = writeVariant(8, subdir + '-B-TSideCam', subdir + '-v8-B.mp4', 'pass-8-b-tside-' + 'c'.repeat(512), {
    full_decode: 6051,
    black_frames: [],
    music_track: 'ES_Clean_Track.mp3',
    archive_audio_references_in_pass8_scripts: {},
    effects_minus_music_minus_game_sfx_max_abs: 0,
  });

  // Pass 8 variants must beat Pass 6 and expose both A & B takes for blind Compare
  let scan = await scanVerifiedPasses(root, subdir, { minCleanPass: 4, requireCleanAudio: true });
  assert.equal(scan.active.n, 8);
  assert.equal(scan.active.file, p8A.file);
  assert.deepEqual(
    scan.list.map((p) => [p.n, p.label, p.file]),
    [
      [8, 'v8-A · Clean', p8A.file],
      [8, 'v8-B · TSideCam', p8B.file],
    ],
  );
  assert.deepEqual(scan.superseded.map((p) => p.n), [6]);
  assert.ok(!scan.list.some((p) => p.file === p6.file));

  // Dropping standard Pass-9/01-Guide/01-Guide-v9.mp4 automatically supersedes Pass-8 A & B
  const p9 = writePass(root, 9, subdir, 'pass-9-standard-' + 'd'.repeat(512), {
    full_decode: 6100,
    black_frames: [],
    archive_audio_references_in_pass9_scripts: {},
    effects_minus_music_minus_game_sfx_max_abs: 0,
  });
  scan = await scanVerifiedPasses(root, subdir, { minCleanPass: 4, requireCleanAudio: true });
  assert.equal(scan.active.n, 9);
  assert.equal(scan.active.file, p9.file);
  assert.deepEqual(scan.list.map((p) => [p.n, p.label]), [[9, 'v9 · Pass 9']]);
  assert.deepEqual(scan.superseded.map((p) => p.n), [8, 8, 6]);
});

test('artifact indexer strips deprecated/rejected items, takes, and Compare targets as defense in depth', async (t) => {
  const root = fs.mkdtempSync(join(tmpdir(), 'artifacts-strip-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const cleanFile = join(root, 'clean-v5.mp4');
  const rejectedFile = join(root, 'rejected-v3.mp4');
  const supersededFile = join(root, 'superseded-v2.mp4');
  const cleanBytes = Buffer.from('clean-v5-' + 'x'.repeat(512));
  const rejectedBytes = Buffer.from('rejected-v3-' + 'y'.repeat(512));
  const supersededBytes = Buffer.from('superseded-v2-' + 'z'.repeat(512));
  fs.writeFileSync(cleanFile, cleanBytes);
  fs.writeFileSync(rejectedFile, rejectedBytes);
  fs.writeFileSync(supersededFile, supersededBytes);

  const adapter = join(root, 'adapter.mjs');
  fs.writeFileSync(
    adapter,
    `export async function read() {
  return {
    verticals: [{ id: 'studio', label: 'Studio', priority: 1 }],
    items: [
      {
        id: 'active-cut',
        vertical: 'studio',
        title: 'Active cut',
        file: ${JSON.stringify(cleanFile)},
        takes: [
          { label: 'v5 · Pass 5', file: ${JSON.stringify(cleanFile)} },
          { label: 'v3 · Pass 3', file: ${JSON.stringify(rejectedFile)}, rejected: true },
          { label: 'v2 · Pass 2', file: ${JSON.stringify(supersededFile)}, status: 'deprecated' },
        ],
        compare: { file: ${JSON.stringify(rejectedFile)}, label: 'Old draft', deprecated: true },
      },
      {
        id: 'old-draft',
        vertical: 'studio',
        title: 'Deprecated draft',
        file: ${JSON.stringify(rejectedFile)},
        deprecated: true,
      },
    ],
  };
}`,
  );

  const desk = await startDesk(t, adapter);
  const inbox = await desk.get('inbox');
  const arts = await desk.get('artifacts');

  assert.deepEqual(inbox.items.map((i) => i.id), ['studio.active-cut']);
  const item = inbox.items[0];
  assert.equal(item.hash, sha256(cleanBytes));
  assert.deepEqual(item.takes.map((x) => x.label), ['v5 · Pass 5']);
  assert.equal(item.compare, undefined);
  assert.ok(!item.modes.includes('compare'));
  assert.deepEqual(arts.items.map((a) => a.hash), [sha256(cleanBytes)]);
  assert.equal((await fetch(desk.url + '/api/artifacts/' + sha256(rejectedBytes) + '/stream')).status, 404);
  assert.equal((await fetch(desk.url + '/api/artifacts/' + sha256(supersededBytes) + '/stream')).status, 404);
});
