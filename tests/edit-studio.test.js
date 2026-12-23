const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
const { once } = require('node:events');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { createDesk } = require('../server/index.mjs');
const { loadConfig } = require('../server/config.mjs');
const { exportArgs } = require('../server/edit.mjs');
const { accept, askCli, brief, cluster, hear, planByRules, spot, watchSpan, PLAN_SCHEMA } = require('../server/edit-brain.mjs');
const { amount, apply, clauses, removeTimeline, saidTime, understand, Flag } = require('../server/edit-ops.mjs');
const T = require('../studio/timeline.mjs');
const { jargon } = require('../server/voice.mjs');

// The live edit studio: watch a video, say what is wrong, and each note becomes a real change
// to a small timeline file. The source video is only ever read.
const root = resolve(__dirname, '..');
const FPS = 30;
const W0 = 1_800_000_000_000; // the wall clock every test starts from
const tick = '`';
// Locations are assembled here so this file never holds a real-looking one itself.
const drive = (...parts) => ['D', ':'].join('') + '\\' + parts.join('\\');

// One real video, made once: 8 seconds, with 3 black frames at 3.0 s, a 2-frame white flash at
// 5.0 s, one second of dead air at the start and two silent seconds at the end.
let made = null;
function fixture() {
  if (made) return made;
  const dir = fs.mkdtempSync(join(tmpdir(), 'edit-fixture-'));
  const file = join(dir, 'clip.mp4');
  execFileSync(
    'ffmpeg',
    ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30:duration=8', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=8',
      '-filter_complex', "[0:v]drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill:enable='between(n,90,92)',drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='between(n,150,151)'[v];[1:a]volume=enable='lt(t,1)+gte(t,6)':volume=0[a]",
      '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '15', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', file],
    { windowsHide: true },
  );
  const projects = join(dir, 'projects.mjs');
  fs.writeFileSync(projects, `export async function read() { return [{ id: 'clip-one', title: 'Clip One', group: 'Test reel', file: ${JSON.stringify(file)}, endcardSec: 1.5, item: 'motors.scene' }, { id: 'gone', title: 'Gone', file: ${JSON.stringify(file + '.absent')} }]; }`);
  const adapter = join(dir, 'adapter.mjs');
  fs.writeFileSync(
    adapter,
    `const f = ${JSON.stringify(file)};
export async function read() {
  return { verticals: [{ id: 'motors', label: 'Northlight Motors', priority: 1 }],
    items: [{ id: 'scene', vertical: 'motors', title: 'Scene', file: f, status: { tone: 'info', label: 'New' }, receipt: 'One take' }], agents: [] };
}`,
  );
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  return (made = { dir, file, projects, adapter });
}
async function desk(t, { capture, receiver, dir, withDesk = false, projects = true, interpreter, respondMs, projectsFile, preview = false } = {}) {
  const f = fixture();
  const home = dir ?? fs.mkdtempSync(join(tmpdir(), 'edit-desk-'));
  const config = loadConfig(home, '');
  if (receiver) config.leadDelivery = { targetThreadId: 'test-team' };
  if (projects) config.editProjects = projectsFile ?? f.projects;
  config.artifacts = withDesk ? f.adapter : undefined;
  const state = { now: W0 };
  const server = createDesk(home, { config, now: () => state.now, editCapture: capture, editReceiver: receiver, editInterpreter: interpreter, editRespondMs: respondMs, editPreview: preview });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  };
  t.after(async () => {
    await stop();
    if (!dir) fs.rmSync(home, { recursive: true, force: true });
  });
  const url = 'http://127.0.0.1:' + server.address().port;
  const get = async (path, expected = 200) => {
    const res = await fetch(url + '/api/edit/' + path);
    assert.equal(res.status, expected, path);
    return res.json();
  };
  const post = async (path, body = {}, expected = 200) => {
    const res = await fetch(url + '/api/edit/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const out = await res.json();
    assert.equal(res.status, expected, path + ' ' + JSON.stringify(out));
    return out;
  };
  // Plays the video on screen: one report every 250 ms from `from` to `to` seconds.
  const watch = async (from, to, more = {}) => {
    for (let s = from; s <= to + 1e-9; s += 0.25) {
      state.now = W0 + Math.round(s * 1000);
      await post('heartbeat', { sessionId: 'tab-000001', projectId: 'clip-one', projectTitle: 'Clip One', videoTimeSec: s, frame: Math.round(s * FPS), fps: FPS, shotId: 'main', playing: true, visible: true, wallClockMs: state.now, host: 'test', ...more });
    }
  };
  // Every event the page would hear, in order.
  const listen = async () => {
    const res = await fetch(url + '/api/edit/events');
    assert.equal(res.headers.get('content-type'), 'text/event-stream; charset=utf-8');
    const heard = [];
    (async () => {
      let buffer = '';
      try {
        for await (const chunk of res.body) {
          buffer += Buffer.from(chunk).toString('utf8');
          for (let cut = buffer.indexOf('\n\n'); cut >= 0; cut = buffer.indexOf('\n\n')) {
            const block = buffer.slice(0, cut);
            buffer = buffer.slice(cut + 2);
            const event = /^event: (.+)$/m.exec(block)?.[1];
            const data = /^data: (.+)$/m.exec(block)?.[1];
            if (event) heard.push([event, data ? JSON.parse(data) : null]);
          }
        }
      } catch {
        // The server closed the stream at the end of the test.
      }
    })();
    for (let i = 0; i < 200 && !heard.length; i++) await new Promise((r) => setTimeout(r, 5));
    return heard;
  };
  return { url, home, state, get, post, watch, listen, stop, file: f.file };
}
const probe = (file) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_packets', '-show_entries', 'stream=codec_type,codec_name,nb_read_packets,width,height:format=duration', '-of', 'json', file], { windowsHide: true, encoding: 'utf8' }));
const near = (actual, expected, slack, what) => assert.ok(Math.abs(actual - expected) <= slack, (what ?? 'value') + ' ' + actual + ' is not within ' + slack + ' of ' + expected);

test('timeline math: clips, cuts and holds map edited time to source time and back', () => {
  const tl = T.fresh({ id: 'x', title: 'X', fps: 30, frames: 240, width: 320, height: 180, endcardSec: 1.5, sourceKey: 'k' });
  assert.deepEqual(tl.clips.map((c) => [c.id, c.in, c.out, c.role]), [['main', 0, 6.5, undefined], ['endcard', 6.5, 8, 'endcard']]);
  assert.equal(T.duration(tl), 8);
  assert.deepEqual(T.cuts(tl), []); // the two clips touch, so the join is not a cut
  near(removeTimeline(tl, 3, 3.1), 0.1, 1e-9);
  near(T.duration(tl), 7.9, 1e-9);
  assert.equal(T.cuts(tl).length, 1);
  near(T.cuts(tl)[0].at, 3, 1e-9);
  near(T.cuts(tl)[0].removed, 0.1, 1e-9);
  // Just before the cut plays source 2.9; just after plays source 3.1 onward.
  near(T.toSource(tl, 2.9).src, 2.9, 1e-9);
  near(T.toSource(tl, 3.05).src, 3.15, 1e-9);
  near(T.toTimeline(tl, 5), 4.9, 1e-9);
  near(T.toTimeline(tl, 3.05), 3, 1e-9); // a moment that was cut lands on the join
  // A hold freezes the last frame and adds its length.
  tl.clips.at(-1).hold = 1;
  near(T.duration(tl), 8.9, 1e-9);
  const held = T.toSource(tl, 8.5);
  assert.equal(held.holding, true);
  near(held.src, 8 - 1 / 30, 1e-9);
  assert.equal(T.clock(72.5), '1:12.50');
  // Easing is the same handwritten curve everywhere, pinned at its ends and its middle.
  for (const kind of T.EASES) assert.deepEqual([T.ease(kind, 0), T.ease(kind, 1)], [0, 1], kind);
  assert.deepEqual([T.ease('inout', 0.5), T.ease('in', 0.5), T.ease('out', 0.5), T.ease('linear', 0.5)], [0.5, 0.125, 0.875, 0.5]);
});

test('the export uses the same camera and level numbers as the preview', () => {
  const tl = T.fresh({ id: 'x', title: 'X', fps: 30, frames: 240, width: 320, height: 180, sourceKey: 'k' });
  tl.keyframes = [{ id: 'k1', t: 1, scale: 1, x: 0, y: 0, ease: 'linear' }, { id: 'k2', t: 2, scale: 1.4, x: 0.1, y: -0.05, ease: 'inout' }, { id: 'k3', t: 3, scale: 1.4, x: 0.1, y: -0.05, ease: 'linear' }, { id: 'k4', t: 4, scale: 1, x: 0, y: 0, ease: 'out' }];
  tl.audio.gainDb = -3;
  tl.audio.ranges = [{ id: 'a1', from: 2, to: 3, gainDb: -6 }];
  const graph = exportArgs(tl, 'in.mp4', 'out.mp4')[3];
  const js = (expr) => expr.replace(/\bif\(/g, 'IF(').replace(/\blt\(/g, 'LT(').replace(/\b(pow|max|min)\(/g, 'Math.$1(');
  const IF = (c, a, b) => (c ? a : b),
    LT = (a, b) => a < b;
  const z = new Function('it', 'IF', 'LT', 'return ' + js(/zoompan=z='([^']+)'/.exec(graph)[1]));
  const level = new Function('t', 'return ' + js(/volume='([^']+)'/.exec(graph)[1]));
  for (let t = 0; t <= 5; t += 0.05) {
    near(z(t, IF, LT), T.camera(tl, t).scale, 1e-6, 'zoom at ' + t.toFixed(2));
    near(level(t), T.linear(T.levelDb(tl, t)), 1e-6, 'level at ' + t.toFixed(2));
  }
  near(T.camera(tl, 1.5).scale, 1.2, 1e-9); // halfway through an in-and-out ease is halfway there
  assert.match(graph, /trim=start_frame=0:end_frame=240/);
});

test('spoken notes become one of a fixed set of real edits, or are honestly not understood', () => {
  const is = (said, op, args) => {
    const got = understand(said);
    assert.equal(got?.op, op, said);
    if (args) for (const [k, v] of Object.entries(args)) assert.deepEqual(got.args[k], v, said + ' ' + k);
    return got;
  };
  is('trim four seconds off the start', 'trimStart', { sec: 4 });
  is('the intro is dead air', 'trimStart', { find: 'silence' });
  is('cut everything before this', 'trimStart', { toMark: true });
  is('remove the two second dead silent tail', 'trimEnd', { sec: 2 });
  is('that ending drags', 'trimEnd', { find: 'silence' });
  is('cut those three black frames', 'cut', { find: 'black', frames: 3 });
  is('there is a white flash right there', 'cut', { find: 'flash' });
  is('cut 12 frames here', 'cut', { frames: 12 });
  is('that cut comes in late', 'slide', { frames: -3 });
  is('slide that cut two frames later', 'slide', { frames: 2 });
  is('that pan is way too stiff, ease it', 'ease', { how: 'inout' });
  is('humanize those keyframes', 'ease', { humanize: true, all: true });
  is('punch in a little here', 'punch', { scale: 1.08 });
  is('the caption comes in late', 'caption', { shift: -0.2 });
  is('that caption should say Watch the left lane', 'caption', { text: 'Watch the left lane' });
  is('the music is too loud right here', 'audio', { range: -4 });
  is('turn the whole thing down 6 db', 'audio', { gain: -6 });
  is('fade the audio out at the end', 'audio', { fadeOut: 1 });
  is('the end card is too long', 'endcard', { delta: -0.6 });
  is('make the end card three seconds', 'endcard', { set: 3 });
  assert.equal(is('we need to re-capture the real game menu', 'footage').kind, 'upstream');
  assert.equal(is('add a second car crash in the simulator', 'footage').kind, 'upstream');
  is('the colors feel weird', 'talk'); // feedback with no edit the rules know: kept word for word
  is('hold that frame for half a second', 'hold', { sec: 0.5 });
  is('add a beat here', 'hold', { sec: 0.3 });
  is('freeze frame right there', 'hold');
  is('hold the end card longer', 'endcard');
  assert.equal(understand('okay that part looks good'), null); // just talk
  assert.equal(understand(''), null);
  // Times said out loud are heard and taken out of the note.
  assert.deepEqual(saidTime('cut 3 frames at 0:12'), { at: 12, to: null, rest: 'cut 3 frames' });
  assert.deepEqual(saidTime('cut from 0:10 to 0:12.5 please'), { at: 10, to: 12.5, rest: 'cut please' });
  assert.deepEqual(saidTime('too loud at twelve seconds'), { at: 12, to: null, rest: 'too loud' });
  assert.deepEqual([amount('half a second'), amount('two and a half seconds'), amount('3 black frames'), amount('nothing here')], [{ sec: 0.5 }, { sec: 2.5 }, { frames: 3 }, {}]);
  // One long run of speech is split into its separate notes.
  assert.deepEqual(clauses('Trim two seconds off the start. Okay nice, and then cut those black frames, also the end card is too long!'), ['Trim two seconds off the start', 'Okay nice', 'cut those black frames', 'the end card is too long']);
  assert.deepEqual(clauses('trim one second off the start and fade the audio out at the end'), ['trim one second off the start', 'fade the audio out at the end']);
  assert.deepEqual(clauses('the black and white part is fine'), ['the black and white part is fine']);
});

test('a note that cannot be done in post is flagged, never faked', () => {
  const tl = T.fresh({ id: 'x', title: 'X', fps: 30, frames: 240, width: 320, height: 180, sourceKey: 'k' });
  const flagged = (said, status, words) => assert.throws(() => apply(structuredClone(tl), understand(said), 4), (e) => e instanceof Flag && e.status === status && words.test(e.message), said);
  flagged('ease that pan', 'upstream_flagged', /part of the rendered picture/);
  flagged('the caption is late', 'upstream_flagged', /burned into this render/);
  flagged('slide that cut two frames later', 'upstream_flagged', /never rendered/);
  flagged('re-capture the menu', 'upstream_flagged', /^Needs a new capture or VFX: re-capture the menu$/);
  flagged('the end card is too long', 'error', /don't know where the end card starts/);
  // Still time before motion is a hold: one frame waits while the sound and the length stay put.
  const held = structuredClone(tl);
  const hold = apply(held, understand('hold that frame for half a second'), 4);
  assert.deepEqual([held.freezes, T.duration(held), T.stillAt(held, 4.2), T.stillAt(held, 4.6), T.stillAt(held, 3.9)], [[{ id: 'f1', t: 4, sec: 0.5 }], 8, 4, null, null]);
  assert.match(hold.diffSummary, /holds still for 0\.50 s at 0:04\.00 before it moves\. The sound keeps going and the length is the same\./);
  assert.throws(() => apply(held, understand('add a beat here'), 4.2), (e) => e instanceof Flag && e.status === 'error' && /already holds still/.test(e.message));
  flagged('trim nine seconds off the start', 'error', /less than half a second/);
  // With a camera move, a caption and an end card really on the timeline, the same notes work.
  const rich = T.fresh({ id: 'x', title: 'X', fps: 30, frames: 240, width: 320, height: 180, endcardSec: 1.5, sourceKey: 'k' });
  rich.keyframes = [{ id: 'k1', t: 3, scale: 1, x: 0, y: 0, ease: 'linear' }, { id: 'k2', t: 5, scale: 1.3, x: 0, y: 0, ease: 'linear' }];
  rich.captions = [{ id: 'c1', t: 3.5, dur: 1, text: 'Old words' }];
  assert.match(apply(rich, understand('ease that pan'), 4).diffSummary, /now eases in and out \(was a straight line\)/);
  assert.equal(rich.keyframes[1].ease, 'inout');
  assert.match(apply(rich, understand('the caption comes in late'), 4).diffSummary, /"Old words" now comes in 0\.20 s sooner/);
  near(rich.captions[0].t, 3.3, 1e-9);
  assert.match(apply(rich, understand('that caption should say New words'), 4).diffSummary, /now says "New words" \(was "Old words"\)/);
  assert.match(apply(rich, understand('hold the end card one second longer'), 4).diffSummary, /now 2\.50 s \(was 1\.50 s\), holding its last frame for the extra 1\.00 s/);
  near(T.duration(rich), 9, 1e-9);
  assert.match(apply(rich, understand('make the end card one second'), 4).diffSummary, /now 1\.00 s \(was 2\.50 s\)\.$/);
  near(T.duration(rich), 7.5, 1e-9);
  assert.match(apply(rich, understand('punch in here'), 1).diffSummary, /15% punch-in at 0:01\.00/);
  assert.match(apply(rich, understand('the music is too loud right here'), 2).diffSummary, /Lowered the mix 4 dB for 2\.00 s starting at 0:01\.7\d/);
  // Every line a person reads from an edit is plain talk.
  for (const said of ['trim one second off the start', 'fade the audio out at the end', 'turn the whole thing down 6 db', 'cut 12 frames here']) {
    const done = apply(rich, understand(said), 2);
    for (const line of [done.intent, done.diffSummary]) assert.deepEqual(jargon(line), [], line);
  }
});

test('/api/edit/active is true while the editor is on screen and false when hidden, stale or never opened', async (t) => {
  const c = await desk(t);
  // Negative control first: nobody has opened the editor.
  assert.deepEqual(await c.get('active'), { active: false });
  assert.deepEqual(await c.get('active?windowStartMs=' + (W0 - 5000) + '&windowEndMs=' + W0), { active: false });
  await c.watch(0, 2);
  const on = await c.get('active');
  assert.deepEqual(on, { active: true, sessionId: 'tab-000001', projectId: 'clip-one', projectTitle: 'Clip One', videoTimeSec: 2, frame: 60, fps: 30, shotId: 'main', lastHeartbeatAgeMs: 0, matchedOverlapMs: 0 });
  const overlap = await c.get('active?windowStartMs=' + (W0 + 500) + '&windowEndMs=' + (W0 + 1500));
  assert.equal(overlap.active, true);
  near(overlap.matchedOverlapMs, 1000, 1);
  // Stale: the tab stopped reporting 6 seconds ago and the window does not touch its time on screen.
  c.state.now = W0 + 8100;
  assert.deepEqual(await c.get('active'), { active: false });
  assert.deepEqual(await c.get('active?windowStartMs=' + (W0 + 6000) + '&windowEndMs=' + (W0 + 8000)), { active: false });
  // But speech that overlapped its time on screen within the last 30 seconds still belongs to it.
  const late = await c.get('active?windowStartMs=' + W0 + '&windowEndMs=' + (W0 + 8000));
  assert.equal(late.active, true);
  near(late.matchedOverlapMs, 2250, 1);
  assert.equal(late.lastHeartbeatAgeMs, 6100);
  // Hidden: the tab is still reporting, but it is not on screen.
  await c.post('heartbeat', { sessionId: 'tab-000001', projectId: 'clip-one', projectTitle: 'Clip One', videoTimeSec: 2, frame: 60, fps: 30, shotId: 'main', playing: false, visible: false, wallClockMs: c.state.now });
  assert.deepEqual(await c.get('active'), { active: false });
  // More than 30 seconds later, even an overlapping window no longer counts.
  c.state.now = W0 + 40000;
  assert.deepEqual(await c.get('active?windowStartMs=' + W0 + '&windowEndMs=' + (W0 + 8000)), { active: false });
  // A report with a wild clock is filed under the time it arrived, not the time it claims.
  await c.post('heartbeat', { sessionId: 'tab-000002', projectId: 'clip-one', projectTitle: 'Clip One', videoTimeSec: 1, frame: 30, fps: 30, shotId: 'main', playing: true, visible: true, wallClockMs: W0 - 999999 });
  assert.equal((await c.get('active')).lastHeartbeatAgeMs, 0);
  await c.post('heartbeat', { sessionId: 'x', projectId: 'clip-one', videoTimeSec: 1 }, 400);
  await c.post('heartbeat', { sessionId: 'tab-000003', projectId: '../etc', videoTimeSec: 1 }, 400);
});

test('with no editor on screen a yap is handed back for the assistant and nothing is touched', async (t) => {
  const c = await desk(t);
  const first = (await c.get('projects/clip-one')).timeline;
  const out = await c.post('yap', { text: 'trim two seconds off the start', windowStartMs: W0 - 4000, windowEndMs: W0, source: 'external-deck' });
  assert.deepEqual(out, { ok: true, applied: false, fallback: 'assistant', reason: 'no_active_editor_on_screen' });
  assert.deepEqual((await c.get('projects/clip-one')).timeline, first);
  // The same words typed on the page name their video, so they apply with no tab report at all.
  const typed = await c.post('yap', { text: 'trim two seconds off the start', source: 'manual', projectId: 'clip-one' });
  assert.deepEqual([typed.applied, typed.itemCount, typed.items[0].status, typed.items[0].intent], [true, 1, 'done', 'Trim 2.00 s off the start']);
  near((await c.get('projects/clip-one')).durationSec, 6, 1e-9);
  // An empty press while the editor is up cancels the countdown and changes nothing.
  await c.watch(0, 1);
  assert.deepEqual(await c.post('yap', { text: '  ', windowStartMs: W0, windowEndMs: W0 + 1000, source: 'external-deck' }), { ok: true, applied: false, reason: 'empty', projectId: 'clip-one' });
});

test('one continuous yap becomes separate fixes at the moments they were said, applied in one batch with one undo', async (t) => {
  const c = await desk(t);
  const opened = await c.get('projects/clip-one');
  assert.deepEqual([opened.project.id, opened.project.title, opened.durationSec, opened.canUndo, opened.timeline.clips.length, opened.job], ['clip-one', 'Clip One', 8, false, 2, null]);
  // A camera move is already on this timeline, so easing it is a real post fix.
  const file = join(c.home, 'edit-studio', 'clip-one', 'timeline.json');
  const seeded = JSON.parse(fs.readFileSync(file, 'utf8'));
  seeded.keyframes = [{ id: 'k1', t: 4, scale: 1, x: 0, y: 0, ease: 'linear' }, { id: 'k2', t: 5.5, scale: 1.25, x: 0, y: 0, ease: 'linear' }];
  fs.writeFileSync(file, JSON.stringify(seeded));
  const before = (await c.get('projects/clip-one')).timeline;
  const heard = await c.listen();
  await c.watch(0, 8);
  // He talks straight through the watch. Each line is said a beat after he sees the problem.
  const said = [
    [1200, 2600, 'Trim one second off the start.'],
    [3800, 5000, 'There are black frames right there, cut those.'],
    [5600, 6400, 'That zoom is way too stiff, ease it.'],
    [6500, 7200, 'Okay that part looks good.'],
    [7300, 7900, 'We need to re-capture the real menu for this bit.'],
    [7900, 8000, 'The colors feel weird and remove the dead silent tail.'],
  ];
  const out = await c.post('yap', { text: said.map((s) => s[2]).join(' '), windowStartMs: W0, windowEndMs: W0 + 8000, source: 'external-deck', segments: said.map(([a, b, text]) => ({ startWallMs: W0 + a, endWallMs: W0 + b, text })) });
  assert.deepEqual([out.ok, out.applied, out.projectId, out.projectTitle, out.itemCount, out.postCount, out.upstreamCount, out.doneCount, out.planner, out.ignoredCount], [true, true, 'clip-one', 'Clip One', 6, 4, 2, 4, 'rules', 0]);
  assert.match(out.jobId, /^job-/);
  const rows = out.items.map((i) => [i.kind, i.status, i.intent]);
  assert.deepEqual(rows, [
    ['post', 'done', 'Trim 1.00 s off the start'],
    ['post', 'done', 'Cut 3 black frames at 0:03.00'],
    ['post', 'done', 'Ease the camera move at 0:04.00'],
    ['upstream', 'upstream_flagged', 'Needs a new capture or VFX: We need to re-capture the real menu for this bit'],
    ['upstream', 'upstream_flagged', 'Note for the lead: The colors feel weird'],
    ['post', 'done', 'Trim 2.00 s off the end'],
  ]);
  // Each note is stamped where the playhead was 0.8 s before he started saying it.
  const stamps = out.items.map((i) => i.videoTimeSec);
  for (const [n, want] of [[0, 0.4], [1, 3.0], [2, 4.8], [3, 6.5], [4, 7.1]]) near(stamps[n], want, 0.26, 'stamp ' + n);
  assert.ok(out.items.every((i) => i.progressPct === 100 && typeof i.diffSummary === 'string' && i.diffSummary && ['main', 'endcard'].includes(i.shotId)));
  assert.match(out.items[1].diffSummary, /^Cut 3 black frames at 0:0[23]\.\d\d\.$/);
  assert.match(out.items[2].diffSummary, /now eases in and out \(was a straight line\)/);
  assert.match(out.items[5].diffSummary, /Took 2\.00 s of silence off the end\. Now 4\.90 s long\./);
  // The timeline really changed: one second, three frames and two seconds are gone.
  const after = await c.get('projects/clip-one');
  near(after.durationSec, 8 - 1 - 3 / FPS - 2, 1e-6);
  assert.deepEqual(after.timeline.clips.map((x) => [x.in, x.out]), [[1, 3], [3.1, 6]]);
  assert.equal(after.timeline.keyframes[1].ease, 'inout');
  assert.equal(after.timeline.rev, before.rev + 1);
  assert.deepEqual([after.canUndo, after.canRedo], [true, false]);
  // The pins: one per note, at the source moment, with the plain intent and what changed.
  assert.deepEqual(after.timeline.markers.map((m) => [m.id, m.status, m.kind, m.intent]), out.items.map((i) => [i.id, i.status, i.kind, i.intent]));
  near(after.timeline.markers[1].t, 3.0, 0.26);
  assert.ok(after.timeline.markers.every((m) => m.jobId === out.jobId && m.rawText && m.diffSummary));
  // The page heard it live, in order: countdown cancelled, job, each row moving, the new timeline, done.
  for (let i = 0; i < 200 && !heard.some(([e]) => e === 'job_done'); i++) await new Promise((r) => setTimeout(r, 5));
  const names = heard.map(([e]) => e);
  assert.deepEqual(names.slice(0,4), ['hello', 'autocapture_cancelled', 'transcript', 'job_started']);
  assert.equal(heard[2][1].text,said.map(s=>s[2]).join(' '));
  assert.deepEqual(names.slice(-2), ['timeline', 'job_done']);
  const started = heard.find(([e]) => e === 'job_started')[1];
  assert.deepEqual(started.items.map((i) => [i.status, i.progressPct]), Array(6).fill(['pending', 0]));
  assert.deepEqual(started.items.map((i) => i.intent), ['Trim the start', 'Cut frames', 'Ease a camera move', 'Needs new footage', 'Note for the lead: The colors feel weird', 'Trim the end']);
  assert.equal(started.planner, 'rules');
  // Nothing is ever answered with a shrug, and no row is red.
  assert.equal(out.items.filter((i) => i.status === 'error').length, 0);
  assert.equal(/not sure what to change|couldn't tell what to change/i.test(JSON.stringify(out)), false);
  // Both notes for the lead were written to the lead's file the moment the job ran.
  const staged = fs.readFileSync(join(c.home, 'edit-studio', 'lead-notes.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(staged.map((l) => [l.videoTime, l.ask]), [['0:06.50', out.items[3].intent], ['0:07.10', 'Note for the lead: The colors feel weird']]);
  assert.match(staged[1].brief, /The colors feel weird and remove the dead silent tail\./);
  const moves = heard.filter(([e]) => e === 'item').map(([, d]) => [d.item.id.split('-').at(-1), d.item.status, d.item.progressPct]);
  assert.ok(moves.some(([n, s, p]) => n === '2' && s === 'running' && p === 25), 'the black-frame row never showed as running');
  for (const n of ['1', '2', '3', '6']) assert.deepEqual(moves.filter((m) => m[0] === n).at(-1).slice(1), ['done', 100], 'row ' + n);
  assert.deepEqual(moves.filter((m) => m[0] === '4').at(-1).slice(1), ['upstream_flagged', 100]);
  assert.deepEqual(heard.find(([e]) => e === 'timeline')[1], { projectId: 'clip-one', rev: after.timeline.rev, durationSec: after.durationSec });
  assert.deepEqual(heard.at(-1)[1].items, out.items);
  // Every line shown to him is plain talk.
  for (const i of out.items) for (const line of [i.intent, i.diffSummary]) assert.deepEqual(jargon(line.replace(/"[^"]*"/g, '')), [], line);
  // The job is on disk too, so a tab left open (or a restart) finds the rows and the pins.
  assert.deepEqual([after.job.jobId, after.job.state, after.job.items.length, after.job.source], [out.jobId, 'delivery_failed', 6, 'external-deck']);
  assert.deepEqual(JSON.parse(fs.readFileSync(join(c.home, 'edit-studio', 'clip-one', 'jobs.json'), 'utf8')).at(-1).items, out.items);
  // One undo puts back the exact timeline from before the whole batch. Redo brings it back.
  const undone = await c.post('projects/clip-one/undo');
  assert.deepEqual(undone.timeline, before);
  assert.deepEqual([undone.durationSec, undone.canUndo, undone.canRedo], [8, false, true]);
  assert.deepEqual((await c.post('projects/clip-one/redo')).timeline, after.timeline);
  await c.post('projects/clip-one/undo');
  await c.post('projects/clip-one/undo', {}, 409);
  // The source video was only read.
  assert.equal(fs.statSync(c.file).size, fs.statSync(fixture().file).size);
});

test('the 10-second auto-capture uses the same pipeline, and a silent rewatch changes nothing', async (t) => {
  let next = null;
  const c = await desk(t, { capture: async () => next });
  await c.watch(0, 8);
  const heard = await c.listen();
  // The recorder is not there.
  assert.deepEqual(await c.post('autocapture/run', { projectId: 'clip-one' }), { ok: true, applied: false, reason: 'capture_unavailable' });
  // He watched it again and said nothing.
  next = { empty: true, text: '', windowStartMs: W0, windowEndMs: W0 + 8000, segments: [] };
  assert.deepEqual(await c.post('autocapture/run', { projectId: 'clip-one' }), { ok: true, applied: false, reason: 'empty' });
  next = { empty: false, text: '   ', windowStartMs: W0, windowEndMs: W0 + 8000 };
  assert.deepEqual(await c.post('autocapture/run', { projectId: 'clip-one' }), { ok: true, applied: false, reason: 'empty' });
  assert.equal((await c.get('projects/clip-one')).timeline.rev, 0);
  // He said two things.
  next = { empty: false, text: 'There is a white flash, cut it. The end card is too long.', windowStartMs: W0, windowEndMs: W0 + 8000, segments: [{ startWallMs: W0 + 5800, endWallMs: W0 + 6600, text: 'There is a white flash, cut it.' }, { startWallMs: W0 + 7700, endWallMs: W0 + 8000, text: 'The end card is too long.' }] };
  const out = await c.post('autocapture/run', { projectId: 'clip-one' });
  assert.deepEqual(out.items.map((i) => [i.status, i.intent]), [['done', 'Cut 2 flash frames at 0:05.00'], ['done', 'Shorten the end card (0.90 s)']]);
  near(out.durationSec, 8 - 2 / FPS - 0.6, 1e-6);
  for (let i = 0; i < 200 && !heard.some(([e]) => e === 'job_done'); i++) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(heard.filter(([e]) => e === 'autocapture_empty').map(([, d]) => d.reason), ['capture_unavailable', 'empty', 'empty']);
  assert.equal(fs.existsSync(join(c.home, 'edit-studio', 'captures.json')), true);
  assert.equal(heard.find(([e]) => e === 'job_started')[1].source, 'autocapture');
  // The recorder only hands its audio over once, so the words were written down before use.
  const kept = JSON.parse(fs.readFileSync(join(c.home, 'edit-studio', 'captures.json'), 'utf8'));
  assert.deepEqual(kept.map((k) => [k.text, k.applied, k.jobId, k.lines.length, k.lines.map((l) => Number(l.t.toFixed(1)))]), [[next.text, true, out.jobId, 2, [5, 6.9]]]);
  assert.equal(out.captureId, kept[0].id);
  assert.equal((await c.get('projects/clip-one')).waitingNotes, null);
  await c.post('autocapture/retry', { projectId: 'clip-one' }, 404);
  // If applying them fails, they wait on disk and one press applies them, with no second recording.
  kept.push({ id: 'cap-lost', at: c.state.now, projectId: 'clip-one', text: 'Fade the audio out at the end.', windowStartMs: W0, windowEndMs: W0 + 8000, segments: [], applied: false });
  fs.writeFileSync(join(c.home, 'edit-studio', 'captures.json'), JSON.stringify(kept));
  assert.deepEqual((await c.get('projects/clip-one')).waitingNotes, { id: 'cap-lost', at: c.state.now, text: 'Fade the audio out at the end.', reason: null });
  next = null; // the recorder has nothing more to give
  const again = await c.post('autocapture/retry', { projectId: 'clip-one' });
  assert.deepEqual([again.applied, again.captureId, again.items.map((i) => i.intent)], [true, 'cap-lost', ['Fade the audio out at the end']]);
  assert.equal((await c.get('projects/clip-one')).waitingNotes, null);
  // Pressing Cancel on the pill tells every open tab.
  await c.post('autocapture/cancel', { projectId: 'clip-one' });
  for (let i = 0; i < 100 && heard.at(-1)[0] !== 'autocapture_cancelled'; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(heard.at(-1)[0], 'autocapture_cancelled');
});

test('Export Final MP4 runs real ffmpeg from the timeline and never touches the source', async (t) => {
  const c = await desk(t);
  const sizeBefore = fs.statSync(c.file).size,
    timeBefore = fs.statSync(c.file).mtimeMs;
  await c.post('yap', { source: 'manual', projectId: 'clip-one', text: 'Trim one second off the start. Cut the black frames at 0:03. Remove half a second off the end. Hold the end card one second longer. Punch in at 0:02. Fade the audio out at the end.' });
  const view = await c.get('projects/clip-one');
  assert.deepEqual(view.timeline.markers.map((m) => m.status), Array(6).fill('done'));
  const expected = view.durationSec;
  // The end card gets its trimmed half second back from the source, then holds its last frame for the rest.
  near(expected, 8 - 1 - 3 / FPS - 0.5 + 1, 1e-6);
  assert.deepEqual([view.timeline.clips.at(-1).role, view.timeline.clips.at(-1).out, view.timeline.clips.at(-1).hold], ['endcard', 8, 0.5]);
  const started = await c.post('projects/clip-one/export', { wait: true }, 202);
  assert.deepEqual([started.ok, started.started], [true, true]);
  const done = await c.get('projects/clip-one');
  assert.equal(done.exports.length, 1);
  const ex = done.exports[0];
  const { editStudio } = require('../server/edit.mjs');
  const config=loadConfig(c.home,'');
  config.editProjects=fixture().projects;
  const verify=editStudio({dir:c.home,config,preview:false});
  t.after(()=>verify.close());
  const item={id:'motors.scene',hash:await require('../server/media.mjs').checksum(c.file)};
  const saved=join(c.home,'edit-studio','clip-one','timeline.json');
  const original=fs.readFileSync(saved,'utf8');
  assert.equal(await verify.exported(item,ex.name),ex.path);
  assert.equal(await verify.exported({...item,hash:'old-source'},ex.name),null);
  fs.writeFileSync(saved,JSON.stringify({...JSON.parse(original),clips:[]}));
  assert.equal(await verify.exported(item,ex.name),null);
  fs.writeFileSync(saved,original);
  assert.equal(ex.name, started.name);
  assert.ok(ex.path.startsWith(join(c.home, 'edit-studio', 'clip-one', 'exports')) && fs.existsSync(ex.path));
  const info = probe(ex.path);
  const video = info.streams.find((s) => s.codec_type === 'video'),
    audio = info.streams.find((s) => s.codec_type === 'audio');
  assert.deepEqual([video.codec_name, video.width, video.height, audio.codec_name], ['h264', 320, 180, 'aac']);
  assert.equal(Number(video.nb_read_packets), Math.round(expected * FPS)); // frame for frame what the timeline says
  near(Number(info.format.duration), expected, 1.5 / FPS, 'export length');
  near(ex.durationSec, expected, 1.5 / FPS, 'reported length');
  assert.equal(ex.frames, Math.round(expected * FPS));
  // The black frames are really gone from the picture, and the first frame is no longer the source's.
  const luma = execFileSync('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-i', ex.path, '-an', '-vf', 'signalstats,metadata=mode=print:key=lavfi.signalstats.YAVG:file=-', '-f', 'null', '-'], { windowsHide: true, encoding: 'utf8' });
  const levels = [...luma.matchAll(/YAVG=([\d.]+)/g)].map((m) => Number(m[1]));
  assert.equal(levels.length, Math.round(expected * FPS));
  assert.equal(levels.filter((y) => y < 30).length, 0, 'black frames are still in the export');
  // The file streams back by name, in ranges, and only from the exports folder.
  const part = await fetch(c.url + ex.url, { headers: { Range: 'bytes=0-15' } });
  assert.deepEqual([part.status, part.headers.get('content-type'), (await part.arrayBuffer()).byteLength], [206, 'video/mp4', 16]);
  assert.equal((await fetch(c.url + '/api/edit/exports/clip-one/..%2Ftimeline.json')).status, 404);
  assert.equal((await fetch(c.url + '/api/edit/exports/clip-one/nope.mp4')).status, 404);
  assert.deepEqual([fs.statSync(c.file).size, fs.statSync(c.file).mtimeMs], [sizeBefore, timeBefore]);
});

test('any video on the desk opens in the studio, and saved fixes are still there after a restart', async (t) => {
  const home = fs.mkdtempSync(join(tmpdir(), 'edit-keep-'));
  const c = await desk(t, { dir: home, withDesk: true });
  const list = await c.get('projects');
  // The set-up video and the desk card for the same file are one project, not two.
  assert.deepEqual(list.projects.map((p) => [p.id, p.title, p.available, p.desk, p.item]), [['clip-one', 'Clip One', true, false, 'motors.scene'], ['gone', 'Gone', false, false, undefined]]);
  assert.equal(list.capture, false);
  assert.equal((await c.get('projects/item-motors.scene')).project.id, 'clip-one');
  await c.get('projects/gone', 409);
  await c.get('projects/nope', 404);
  // The video itself streams in ranges, by name only.
  const head = await fetch(c.url + '/api/edit/media/clip-one', { headers: { Range: 'bytes=4-11' } });
  assert.deepEqual([head.status, head.headers.get('accept-ranges'), Buffer.from(await head.arrayBuffer()).toString('latin1').slice(0, 4)], [206, 'bytes', 'ftyp']);
  assert.equal((await fetch(c.url + '/api/edit/media/..%2F..%2Fpackage.json')).status, 404);
  await c.post('yap', { source: 'manual', projectId: 'item-motors.scene', text: 'Trim one second off the start.' });
  const view = await c.get('projects/clip-one');
  assert.equal(JSON.stringify(view).includes(fixture().dir.replaceAll('\\', '\\\\')), false, 'a source location reached the page');
  // An unconfigured editor saves one copy without claiming a handoff.
  await c.post('yap', { source: 'manual', projectId: 'clip-one', text: 'We need a new capture of the menu at 0:02.' });
  await c.post('yap', { source:'manual', projectId:'clip-one',hash:'f'.repeat(64),text:'Wrong cut' },409);
  const flagged = (await c.get('projects/clip-one')).timeline.markers.at(-1);
  assert.equal(flagged.status, 'upstream_flagged');
  const cut = (await (await fetch(c.url + '/api/item-states')).json()).items[0];
  assert.equal(cut.state,'cooking');
  assert.equal(cut.sha256,list.projects[0].hash);
  const sent = await c.post('projects/clip-one/markers/' + flagged.id + '/lead');
  assert.equal(sent.note, 'Clip One at 0:02.00: Needs a new capture or VFX: We need a new capture of the menu (said: "We need a new capture of the menu at 0:02.")');
  assert.equal(JSON.parse(fs.readFileSync(join(home, 'edit-studio', 'lead-notes.jsonl'), 'utf8').trim()).ask, flagged.intent);
  assert.equal(sent.ok, false);
  assert.equal(sent.deliveryError, 'not_configured');
  assert.equal((await c.get('projects/clip-one')).timeline.markers.at(-1).sentAt, undefined);
  // The server stops and a new one starts on the same folder. It finds the timeline, the pins and the last job.
  await c.stop();
  const again = await desk(t, { dir: home, withDesk: true });
  const kept = await again.get('projects/clip-one');
  near(kept.durationSec, 7, 1e-9);
  assert.deepEqual(kept.timeline.markers.map((m) => m.status), ['done', 'upstream_flagged']);
  assert.deepEqual([kept.job.state, kept.job.items.length, kept.canUndo], ['delivery_failed', 1, true]);
  // With no set-up list at all, a desk video still opens, and its timeline is made on first open.
  const bare = await desk(t, { withDesk: true, projects: false });
  // Registered last so it runs after every server on this folder has stopped.
  t.after(async () => {
    await again.stop();
    fs.rmSync(home, { recursive: true, force: true });
  });
  assert.deepEqual((await bare.get('projects')).projects.map((p) => [p.id, p.desk, p.group]), [['item-motors.scene', true, 'Northlight Motors']]);
  const opened = await bare.get('projects/item-motors.scene');
  assert.deepEqual([opened.durationSec, opened.timeline.clips.length, opened.timeline.rev], [8, 1, 0]);
  assert.ok(fs.existsSync(join(bare.home, 'edit-studio', 'item-motors.scene', 'timeline.json')));
});

// ---------- the model reads first ----------
// The owner's real first session, exactly as it was captured at 3:48 AM CT on Dec 15: one line
// said in chat before the video was even playing, then one continuous thought said while paused
// on a single frame. The old code pinned the chat line at 0:00 and broke the thought into eight
// red rows.
const FIRST_SESSION = [
  [2000, 4000, "You shouldn't need my word"],
  [15781, 16900, "There should be at least some still time, even if it's hardly any, I feel like would be clean"],
  [17000, 21000, "cut to motion. We should never do that. It's it feels sloppy and unhuman."],
  [21500, 24000, 'Not cut, not jud, but move. cut.'],
  [24500, 27000, 'Needs codifying everywhere. It needs to all be human.'],
];
// He opened the tab at +10 s, played to 4.75 s, then sat paused on 0:03.415 while he talked.
async function firstSessionWatch(c) {
  const beat = (wallMs, t, playing) => {
    c.state.now = W0 + wallMs;
    return c.post('heartbeat', { sessionId: 'tab-000001', projectId: 'clip-one', projectTitle: 'Clip One', videoTimeSec: t, frame: Math.round(t * FPS), fps: FPS, shotId: 'main', playing, visible: true, wallClockMs: c.state.now, host: 'test' });
  };
  await beat(9000, 0, false); // the tab was open, sitting on the first frame
  await beat(9500, 0, false);
  for (let ms = 10000; ms <= 14750; ms += 250) await beat(ms, (ms - 10000) / 1000, true);
  for (let ms = 15250; ms <= 27250; ms += 250) await beat(ms, 3.415, false);
}
const firstSessionYap = () => ({ text: FIRST_SESSION.map((s) => s[2]).join(' '), windowStartMs: W0, windowEndMs: W0 + 27250, source: 'external-deck', segments: FIRST_SESSION.map(([a, b, text]) => ({ startWallMs: W0 + a, endWallMs: W0 + b, text })) });
const nulls = { atSec: null, toSec: null, sec: null, frames: null, db: null, pct: null, text: null };
const TITLE = 'Add a brief still beat before motion (never cut straight into motion; make it a rule everywhere)';
const LEAD = 'Pipeline rule for every pass: never cut straight into motion. Hold at least 0.2 s of still before any move, then re-render.';

test('the owner\'s real first session: the chat line is dropped and one thought becomes one clean card', async (t) => {
  const prompts = [];
  const model = async (prompt) => {
    prompts.push(prompt);
    return { notes: [{ lines: [1, 2, 3, 4], atSec: 3.42, title: TITLE, heard: 'There should be at least some still time, even if it is hardly any. Cutting straight to motion, we should never do that. It feels sloppy and unhuman. Not cut, cut, but move, then cut. This needs codifying everywhere. It all needs to feel human.', ops: [{ ...nulls, op: 'hold_frame', atSec: 3.42, sec: 0.2 }], lead: LEAD }] };
  };
  const c = await desk(t, { interpreter: model });
  const heard = await c.listen();
  await firstSessionWatch(c);
  const out = await c.post('yap', firstSessionYap());
  // 1. What he said in chat before the video played never reaches the timeline.
  assert.deepEqual([out.ignoredCount, out.ignored], [1, [{ text: "You shouldn't need my word", reason: 'before_watching' }]]);
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].includes("You shouldn't need my word"), false);
  // 2. The model was handed the whole thought, lined up, as one breath about one spot.
  const given = JSON.parse(prompts[0].slice(prompts[0].lastIndexOf('{\n "video"')));
  assert.deepEqual(given.lines.map((l) => [l.n, l.atSec, l.g]), [[1, 4.98, 1], [2, 3.42, 1], [3, 3.42, 1], [4, 3.42, 1]]);
  assert.deepEqual(given.lines.map((l) => l.text), FIRST_SESSION.slice(1).map((s) => s[2]));
  assert.deepEqual([given.video.title, given.video.lengthSec, given.video.endCardSec, given.video.fps], ['Clip One', 8, 1.5, 30]);
  assert.equal(/[A-Za-z]:[\\/]|edit-fixture/.test(prompts[0]), false, 'a file location was sent to the model');
  // 3. Eight broken red rows are now one card, in his meaning, pinned where he was paused.
  assert.deepEqual([out.applied, out.planner, out.itemCount, out.postCount, out.upstreamCount, out.doneCount], [true, 'model', 1, 1, 0, 0]);
  const card = out.items[0];
  assert.deepEqual([card.status, card.kind, card.intent, card.videoTimeSec, card.brief], ['upstream_flagged', 'post', TITLE, 3.415, LEAD]);
  assert.equal(card.rawText, FIRST_SESSION.slice(1).map((s) => s[2]).join(' ')); // his exact words, slips and all
  assert.match(card.rawText, /not jud, but move/);
  assert.match(card.heard, /Not cut, cut, but move/); // the tidy reading sits beside them
  // The hold snapped to the real cut a third of a second before where he paused.
  assert.match(card.diffSummary, /holds still for 0\.20 s at 0:03\.10, right on the cut, before it moves\. The sound keeps going and the length is the same\./);
  const view = await c.get('projects/clip-one');
  assert.equal(view.timeline.markers.length, 1);
  assert.equal(view.timeline.markers.filter((m) => m.t < 1).length, 0); // nothing at 0:00
  near(view.timeline.markers[0].t, 3.415, 0.02);
  assert.deepEqual([view.timeline.markers[0].intent, view.timeline.markers[0].rawText, view.timeline.markers[0].brief], [TITLE, card.rawText, LEAD]);
  assert.deepEqual(view.timeline.freezes.map((f) => [Number(f.t.toFixed(2)), f.sec]), [[3.1, 0.2]]);
  assert.equal(view.durationSec, 8);
  // 4. No red row, and no shrug anywhere in what was sent or saved.
  const everything = JSON.stringify([out, view, JSON.parse(fs.readFileSync(join(c.home, 'edit-studio', 'clip-one', 'jobs.json'), 'utf8'))]);
  assert.equal(/"status":"error"/.test(everything), false);
  assert.equal(/not sure what to change|couldn't tell what to change|heard a problem here/i.test(everything), false);
  for (const line of [card.intent, card.diffSummary, card.brief]) assert.deepEqual(jargon(line), [], line);
  // 5. The rule he asked for is already in the lead's file, with his words.
  const staged = JSON.parse(fs.readFileSync(join(c.home, 'edit-studio', 'lead-notes.jsonl'), 'utf8').trim());
  assert.deepEqual([staged.ask, staged.brief, staged.said], [TITLE, LEAD, card.rawText]);
  assert.match(staged.videoTime, /^0:03\.4[12]$/);
  // 6. The page heard "reading" before the rows, and the saved job can be replayed later.
  for (let i = 0; i < 200 && !heard.some(([e]) => e === 'job_done'); i++) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(heard.map(([e]) => e).filter((e) => e.startsWith('job_')), ['job_thinking', 'job_started', 'job_done']);
  assert.deepEqual(heard.find(([e]) => e === 'job_thinking')[1].heard, 4);
  assert.deepEqual(view.job.input.lines.map((l) => [l.text, Number(l.t.toFixed(3))]), FIRST_SESSION.slice(1).map((s, n) => [s[2], n ? 3.415 : 4.981]));
  assert.deepEqual(view.job.input.ignored, out.ignored);
  // One Undo takes the hold and the pin away together.
  const undone = await c.post('projects/clip-one/undo');
  assert.deepEqual([undone.timeline.markers.length, undone.timeline.freezes.length], [0, 0]);
});

test('the same session with no model at all: still one note, saved word for word', async (t) => {
  const c = await desk(t);
  await firstSessionWatch(c);
  const out = await c.post('yap', firstSessionYap());
  assert.deepEqual([out.planner, out.itemCount, out.ignoredCount, out.doneCount], ['rules', 1, 1, 0]);
  assert.deepEqual([out.applied, out.pending, out.timelineChanged, out.state], [true, true, false, 'delivery_failed']);
  const card = out.items[0];
  assert.deepEqual([card.status, card.kind, card.videoTimeSec], ['upstream_flagged', 'upstream', 3.415]);
  assert.equal(card.intent, "Note for the lead: There should be at least some still time, even if it's hardly any, I…");
  assert.equal(card.rawText, FIRST_SESSION.slice(1).map((s) => s[2]).join(' '));
  assert.equal(card.brief, card.rawText);
  assert.equal(/"status":"error"|not sure what to change/i.test(JSON.stringify(out)), false);
  // If every line was said before the watch, nothing is applied and the caller is told why.
  const chat = await c.post('yap', { ...firstSessionYap(), segments: [{ startWallMs: W0 + 2000, endWallMs: W0 + 4000, text: "You shouldn't need my word" }] });
  assert.deepEqual(chat, { ok: true, applied: false, reason: 'said_before_watching', projectId: 'clip-one', ignoredCount: 1, ignored: [{ text: "You shouldn't need my word", reason: 'before_watching' }] });
  assert.equal((await c.get('projects/clip-one')).timeline.markers.length, 1);
});

test('when the model is busy it says so, keeps every word, and one Retry finishes the job', async (t) => {
  let mode = 'busy';
  let asked = 0;
  const model = async () => {
    asked++;
    if (mode === 'busy') throw Object.assign(Error('The model took longer than 15 s.'), { busy: true });
    return { notes: [{ lines: [1, 2, 3, 4], atSec: 3.42, title: TITLE, heard: '', ops: [], lead: LEAD }] };
  };
  const c = await desk(t, { interpreter: model });
  await firstSessionWatch(c);
  const heard = await c.listen();
  // He also said one crisp thing. The backup rules do that much and guess at nothing else.
  const said = firstSessionYap();
  said.segments.push({ startWallMs: W0 + 27100, endWallMs: W0 + 27200, text: 'Trim one second off the start.' });
  const out = await c.post('yap', said);
  assert.deepEqual([out.applied, out.planner, out.saved, out.modelBusy, out.itemCount], [true, 'rules_model_busy', true, 'The model took longer than 15 s.', 1]);
  assert.deepEqual(out.items.map((i) => [i.status, i.intent]), [['done', 'Trim 1.00 s off the start']]);
  assert.equal(out.waitingText, FIRST_SESSION.slice(1).map((s) => s[2]).join(' '));
  let view = await c.get('projects/clip-one');
  assert.deepEqual([view.durationSec, view.timeline.markers.length], [7, 1]);
  assert.deepEqual([view.waitingNotes.reason, view.waitingNotes.text], ['model_busy', out.waitingText]);
  assert.equal(/"status":"error"|not sure what to change/i.test(JSON.stringify([out, view])), false);
  // The model comes back. Retry reads only the words it never got, already lined up with the video.
  mode = 'ok';
  const again = await c.post('autocapture/retry', { projectId: 'clip-one' });
  assert.deepEqual([again.planner, again.itemCount, again.items[0].status, again.items[0].intent, again.items[0].videoTimeSec, again.saved], ['model', 1, 'upstream_flagged', TITLE, 3.415, undefined]);
  assert.equal(again.items[0].diffSummary, LEAD);
  view = await c.get('projects/clip-one');
  assert.deepEqual([view.durationSec, view.waitingNotes, view.timeline.markers.map((m) => m.status)], [7, null, ['done', 'upstream_flagged']]); // the trim was not applied twice
  assert.equal(asked, 2);
  await c.post('autocapture/retry', { projectId: 'clip-one' }, 404);
  for (let i = 0; i < 200 && heard.filter(([e]) => e === 'job_done').length < 2; i++) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(heard.filter(([e]) => e === 'job_done').map(([, d]) => [d.planner, !!d.saved]), [['rules_model_busy', true], ['model', false]]);
  // A model that answers nonsense is treated the same way: nothing is trusted, everything is kept.
  mode = 'junk';
  const junk = await desk(t, { interpreter: async () => ({ notes: 'yes' }) });
  await firstSessionWatch(junk);
  const lost = await junk.post('yap', firstSessionYap());
  assert.deepEqual([lost.planner, lost.saved, lost.itemCount, lost.modelBusy], ['rules_model_busy', true, 0, 'The model did not answer.']);
});

test('a slow model never makes the deck give up: the caller is answered in time and the job finishes behind it', async (t) => {
  const model = () => new Promise((resolve) => setTimeout(() => resolve({ notes: [{ lines: [1], atSec: 0, title: 'Take one second off the start', heard: '', ops: [{ ...nulls, op: 'trim_start', sec: 1 }], lead: '' }] }), 500));
  const c = await desk(t, { interpreter: model, respondMs: 120 });
  await c.get('projects/clip-one'); // Measure the response deadline independently of cold media probes.
  const started = Date.now();
  const out = await c.post('yap', { text: 'Lose the first second.', source: 'manual', projectId: 'clip-one' });
  assert.ok(Date.now() - started < 450, 'the answer waited for the model');
  assert.deepEqual([out.ok, out.applied, out.pending, out.itemCount, out.projectId, out.items], [true, false, true, 0, 'clip-one', []]);
  assert.match(out.jobId, /^job-/);
  // Meanwhile the page can see it is still reading.
  const mid = await c.get('projects/clip-one');
  assert.deepEqual([mid.job.jobId, mid.job.state, mid.job.thinking], [out.jobId, 'running', true]);
  for (let i = 0; i < 300 && (await c.get('projects/clip-one')).job.state !== 'done'; i++) await new Promise((r) => setTimeout(r, 10));
  const end = await c.get('projects/clip-one');
  assert.deepEqual([end.job.state, end.job.planner, end.durationSec, end.timeline.markers.map((m) => m.intent)], ['done', 'model', 7, ['Take one second off the start']]);
});

test('the model plans, the code carries it out: real fixes, a real export, and one Undo', async (t) => {
  const model = async () => ({
    notes: [
      { lines: [1], atSec: 0, title: 'Lose the first second', heard: '', ops: [{ ...nulls, op: 'trim_start', sec: 1 }], lead: '' },
      { lines: [2], atSec: 3, title: 'Cut the black flash', heard: '', ops: [{ ...nulls, op: 'cut_black', atSec: 3 }], lead: '' },
      { lines: [3], atSec: 2, title: 'Let it sit still for a beat before it moves', heard: '', ops: [{ ...nulls, op: 'hold_frame', atSec: 2, sec: 0.2 }], lead: '' },
      { lines: [4], atSec: 7, title: 'Drop the dead air at the end and fade out', heard: '', ops: [{ ...nulls, op: 'trim_end' }, { ...nulls, op: 'fade_out', sec: 0.5 }, { ...nulls, op: 'made_up_move' }], lead: '' },
      { lines: [5], atSec: 6, title: 'Smooth out the zoom', heard: '', ops: [{ ...nulls, op: 'ease_zoom', atSec: 6 }], lead: '' },
      { lines: [99], atSec: 1, title: 'A note about lines that were never said', heard: '', ops: [], lead: 'ignored' },
      { lines: [5], atSec: 1, title: 'A note with nothing to do', heard: '', ops: [], lead: '' },
    ],
  });
  const c = await desk(t, { interpreter: model });
  const before = (await c.get('projects/clip-one')).timeline;
  const out = await c.post('yap', { source: 'manual', projectId: 'clip-one', text: 'one', segments: [0, 1, 2, 3, 4].map((n) => ({ startWallMs: W0 + n * 100, endWallMs: W0 + n * 100 + 50, text: ['The start drags.', 'Black flash there.', 'Too abrupt into the move.', 'The end just hangs.', 'That zoom is stiff.'][n] })) });
  assert.deepEqual(out.items.map((i) => [i.status, i.kind, i.intent]), [
    ['done', 'post', 'Lose the first second'],
    ['done', 'post', 'Cut the black flash'],
    ['done', 'post', 'Let it sit still for a beat before it moves'],
    ['done', 'post', 'Drop the dead air at the end and fade out'],
    ['upstream_flagged', 'upstream', 'Smooth out the zoom'], // that zoom is part of the picture
  ]);
  assert.match(out.items[1].diffSummary, /^Cut 3 black frames at 0:03\.00\.$/);
  assert.match(out.items[3].diffSummary, /Took 2\.00 s of silence off the end\. Now 4\.90 s long\. The audio now fades out over the last 0\.50 s\./);
  assert.match(out.items[4].diffSummary, /part of the rendered picture, so easing it needs a re-render/);
  const view = await c.get('projects/clip-one');
  near(view.durationSec, 8 - 1 - 3 / FPS - 2, 1e-6);
  assert.deepEqual(view.timeline.freezes, [{ id: 'f1', t: 2, sec: 0.2 }]);
  // Real ffmpeg, from the timeline. Frame count is exact, the black is gone, and the hold is real:
  // seven frames in a row are the same picture, and the one after is not.
  await c.post('projects/clip-one/export', { wait: true }, 202);
  const ex = (await c.get('projects/clip-one')).exports[0];
  const frames = Math.round(view.durationSec * FPS);
  assert.equal(Number(probe(ex.path).streams.find((s) => s.codec_type === 'video').nb_read_packets), frames);
  assert.ok(probe(ex.path).streams.some((s) => s.codec_type === 'audio'));
  // How much the picture changes from each frame to the next. A held frame barely changes at all.
  const stats = execFileSync('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-i', ex.path, '-an', '-vf', 'tblend=all_mode=difference,signalstats,metadata=mode=print:key=lavfi.signalstats.YAVG:file=-', '-f', 'null', '-'], { windowsHide: true, encoding: 'utf8' });
  const moved = [...stats.matchAll(/YAVG=(\S+)/g)].map(m=>Number(m[1]));
  // FFmpeg also prints near-zero differences in scientific notation.
  assert.ok(moved.every(Number.isFinite));
  assert.equal(moved.length, frames - 1); // entry k is the change from frame k to frame k + 1
  const at = Math.round((2 - 1) * FPS); // source 2.0 s sits one second earlier after the trim
  assert.ok(moved.slice(at, at + 6).every((d) => d < 0.6), 'the picture did not hold still: ' + moved.slice(at - 2, at + 9).map((d) => d.toFixed(2)).join(' '));
  assert.ok(moved[at - 1] > 1 && moved[at + 6] > 1, 'the picture should be moving on both sides of the hold: ' + moved.slice(at - 2, at + 9).map((d) => d.toFixed(2)).join(' '));
  const luma = execFileSync('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-i', ex.path, '-an', '-vf', 'signalstats,metadata=mode=print:key=lavfi.signalstats.YAVG:file=-', '-f', 'null', '-'], { windowsHide: true, encoding: 'utf8' });
  assert.equal([...luma.matchAll(/YAVG=([\d.]+)/g)].filter((m) => Number(m[1]) < 30).length, 0);
  assert.deepEqual((await c.post('projects/clip-one/undo')).timeline, before);
});

test('listening is plain arithmetic: what counts as the watch, where each line lands, what is one thought', () => {
  const ids = new Set(['v']);
  const s = (wall, t, playing, visible = true) => ({ wall, projectId: 'v', t, playing, visible });
  // The watch starts at the first report that is playing or has moved, not when the tab opened.
  const idle = [s(1000, 0, false), s(2000, 0, false), s(3000, 0, true), s(4000, 1, true), s(5000, 2, false)];
  assert.deepEqual(watchSpan(idle, ids), { from: 1500, to: 7000 });
  assert.deepEqual(watchSpan([s(1000, 0, false), s(2000, 4, false)], ids), { from: 500, to: 4000 }); // dragged, never played
  assert.deepEqual(watchSpan(idle, ids, 3500), { from: 2500, to: 7000 }); // only what came after the last job
  assert.equal(watchSpan(idle, new Set(['other'])), null);
  assert.equal(watchSpan([s(1000, 0, true, false)], ids), null);
  const lines = hear({ segments: [{ spoken: true, start: 100, end: 900, text: 'chat' }, { spoken: true, start: 3800, end: 4200, text: 'note' }, { spoken: true, start: 9000, end: 9500, text: 'later' }, { spoken: false, start: 0, end: 0, text: 'typed' }], span: { from: 1500, to: 7000 }, stamp: (wall) => ({ t: wall / 1000, shotId: 'main', exact: true }), typedAt: () => ({ t: 2, shotId: 'main', exact: true }) });
  assert.deepEqual(lines.ignored, [{ text: 'chat', reason: 'before_watching' }, { text: 'later', reason: 'after_watching' }]);
  assert.deepEqual(lines.kept.map((l) => [l.n, l.text, l.t]), [[1, 'note', 3], [2, 'typed', 2]]); // spoken lines look back 0.8 s
  // One thought: within 2.5 s of video of where it started, with no pause over 4 s.
  const L = (n, t, start, end, text = 'x'.repeat(10)) => ({ n, t, start, end, text });
  const groups = cluster([L(1, 4.98, 0, 1000, 'a'.repeat(40)), L(2, 3.415, 1100, 2000, 'b'.repeat(30)), L(3, 3.415, 2500, 3000, 'c'.repeat(30)), L(4, 3.415, 8000, 9000), L(5, 9, 9100, 9500), L(6, 11.4, 9600, 9900), L(7, 11.6, 10000, 10400)]);
  assert.deepEqual(groups.map((g) => [g.lines.map((l) => l.n), g.t]), [[[1, 2, 3], 3.415], [[4], 3.415], [[5, 6], 9], [[7], 11.6]]);
  assert.equal(spot([L(1, 1, 0, 0, 'long words here'), L(2, 2, 0, 0, 'short')]), 1);
  // The backup rules keep every word of a thought they cannot place, as one note.
  const plan = planByRules(cluster([{ n: 1, t: 3, start: 0, end: 1, text: 'This feels sloppy. Trim one second off the start. It needs to be human.' }]));
  assert.deepEqual(plan.map((n) => [n.ops.map((o) => o.op), n.raw]), [[[], 'This feels sloppy. Trim one second off the start. It needs to be human.'], [['trimStart'], 'Trim one second off the start']]);
  assert.deepEqual(plan[0].talk, ['This feels sloppy', 'It needs to be human']);
  // The model's answer is checked line by line. Anything malformed is dropped, never trusted.
  const said = [{ n: 1, t: 3, text: 'cut the black frames at 0:05' }, { n: 2, t: 3.2, text: 'and hold it' }];
  const ok = accept({ notes: [{ lines: [1, 2, 7], atSec: 5, title: ' Cut  the **black** frames ', heard: 'h', ops: [{ ...nulls, op: 'cut_black', atSec: 5 }, { ...nulls, op: 'hold_frame', sec: 99 }, { ...nulls, op: 'rm -rf' }, null], lead: '' }, { lines: [], atSec: 1, title: 'no lines', ops: [], lead: 'x' }, { lines: [1], atSec: 1, title: '', ops: [], lead: 'x' }, 'junk'] }, said);
  assert.deepEqual(ok.map((n) => [n.lines, n.at, n.title, n.ops.map((o) => [o.op, o.args, o.atSec])]), [[[1, 2], 5, 'Cut the black frames', [['cut', { find: 'black', frames: undefined }, 5], ['hold', { sec: 3 }, 5]]]]);
  assert.equal(accept({ notes: [{ lines: [2], atSec: 40, title: 'Hold it', ops: [{ ...nulls, op: 'hold_frame', sec: 0.2 }], lead: '' }] }, said)[0].at, 3.2); // no time was said, so the pin stays where he was looking
  assert.throws(() => accept({ notes: 'yes' }, said), /wrong shape/);
  assert.throws(() => accept(null, said), /wrong shape/);
  // What the model is sent: instructions, the allowed moves and the lines. Nothing else.
  const prompt = brief({ video: { title: 'Clip One' }, lines: [{ n: 1, atSec: 3, g: 1, text: 'hello' }] });
  for (const word of ['hold_frame', 'trim_start', 'cut_black', 'lead', 'One thought is ONE note', '"text": "hello"']) assert.ok(prompt.includes(word), word);
  assert.deepEqual(PLAN_SCHEMA.properties.notes.items.required, ['lines', 'atSec', 'title', 'heard', 'ops', 'lead']);
});

test('the model command is run once, fed on standard input, read from its answer file and cut off at the limit', async (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'edit-model-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, 'model.cjs');
  fs.writeFileSync(
    script,
    "const fs = require('fs'); const [mode, schema, out] = process.argv.slice(2); let said = ''; process.stdin.on('data', (d) => (said += d)).on('end', () => {" +
      " if (mode === 'slow') return setTimeout(() => {}, 60000);" +
      " if (mode === 'fail') process.exit(3);" +
      " const need = JSON.parse(fs.readFileSync(schema, 'utf8')).required[0];" +
      " if (mode === 'file') fs.writeFileSync(out, JSON.stringify({ [need]: [], echo: said, cwd: process.cwd() }));" +
      " if (mode === 'print') console.log('thinking...\\n' + JSON.stringify({ notes: [], printed: true }) + '\\nbye');" +
      " if (mode === 'junk') console.log('no braces here'); });",
  );
  const run = (mode, timeoutMs = 8000) => askCli({ command: process.execPath, args: [script, mode, '{schema}', '{out}'], timeoutMs }, 'the prompt');
  const viaFile = await run('file');
  assert.deepEqual([viaFile.notes, viaFile.echo], [[], 'the prompt']);
  assert.notEqual(viaFile.cwd, process.cwd()); // it runs in an empty scratch folder
  assert.equal(fs.existsSync(viaFile.cwd), false); // which is removed afterwards
  assert.equal((await run('print')).printed, true); // an answer on standard output works too
  await assert.rejects(run('junk'), /no JSON/);
  await assert.rejects(run('fail'), /stopped with code 3/);
  const started = Date.now();
  await assert.rejects(run('slow', 300), (e) => e.busy === true && /took longer than 0 s/.test(e.message));
  assert.ok(Date.now() - started < 3000);
  await assert.rejects(askCli({ command: join(dir, 'not-a-real-program'), args: [], timeoutMs: 2000 }, 'x'));
});

test('fixes the channel pipeline already made show as pins beside his own', async (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'edit-pipeline-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of ['one.mp4', 'two.mp4', 'three.mp4']) fs.copyFileSync(fixture().file, join(dir, name));
  const projects = join(dir, 'projects.mjs');
  fs.writeFileSync(projects, 'export async function read() { return ' + JSON.stringify(['one', 'two', 'three'].map((id) => ({ id: 'clip-' + id, title: 'Clip ' + id, file: join(dir, id + '.mp4') }))) + '; }');
  // Its own file beside the video wins. A shared file counts only when it does not name another video.
  fs.writeFileSync(join(dir, 'one.fix-markers.json'), JSON.stringify({ pass: 13, markers: [
    { id: 'b', t: 5, shotId: 's2', intent: 'Cut the ' + tick + 'white flash' + tick, rawText: 'see ' + drive('renders', 'pass-13', 'log.txt'), kind: 'post', status: 'done', diffSummary: '2 frames out' },
    { id: 'a', t: 3, shotId: 's1', intent: 'Cut 3 black frames', kind: 'post', status: 'done' },
    { id: 'a', t: 3.5, intent: 'the same id again' },
    { id: 'c', intent: 'no time' },
    { id: 'd', t: 6, intent: 'Needs a re-capture', kind: 'upstream', status: 'upstream_flagged' },
    { t: 7, intent: 'no id' },
  ] }));
  fs.writeFileSync(join(dir, 'fix-markers.json'), JSON.stringify({ video: 'two.mp4', markers: [{ id: 'shared', t: 1, intent: 'Shared file fix' }] }));
  const c = await desk(t, { projectsFile: projects });
  const one = await c.get('projects/clip-one');
  assert.deepEqual(one.pipelineMarkers.map((m) => [m.id, m.t, m.intent, m.status, m.kind, m.pass, m.pipeline]), [
    ['pipeline-a', 3, 'Cut 3 black frames', 'done', 'post', '13', true],
    ['pipeline-b', 5, 'Cut the white flash', 'done', 'post', '13', true],
    ['pipeline-d', 6, 'Needs a re-capture', 'upstream_flagged', 'upstream', '13', true],
  ]);
  assert.equal(one.pipelineMarkers[1].rawText, 'see log.txt'); // cleaned like any outside text
  assert.equal(JSON.stringify(one).includes('renders'), false);
  assert.deepEqual((await c.get('projects/clip-two')).pipelineMarkers.map((m) => m.intent), ['Shared file fix']);
  assert.deepEqual((await c.get('projects/clip-three')).pipelineMarkers, []); // the shared file is about another video
  assert.equal(one.timeline.markers.length, 0); // shown, never written into his timeline
  // On the page they are pins like any other, and Next fix walks his notes and theirs together.
  await c.post('yap', { source: 'manual', projectId: 'clip-one', text: 'Fade the audio out at the end.' });
  const p = await page(t, c, '#clip-one');
  await p.wait(() => p.all('.ed-pin').length === 4);
  assert.deepEqual(p.all('.ed-pin').map((b) => [b.className.replace(' on', ''), b.getAttribute('aria-label')]), [
    ['ed-pin s-done pipeline', 'Fixed: Cut 3 black frames'],
    ['ed-pin s-done pipeline', 'Fixed: Cut the white flash'],
    ['ed-pin s-upstream_flagged pipeline', 'Needs new capture / VFX: Needs a re-capture'],
    ['ed-pin s-done', 'Fixed: Fade the audio out at the end'],
  ]);
  assert.match(p.all('.ed-pin')[0].getAttribute('title'), /^0:03\.00 · Cut 3 black frames\nFixed in pass 13$/);
  assert.match(p.all('.ed-pin')[3].getAttribute('title'), /Fade the audio out at the end\nYou said: "Fade the audio out at the end\."$/);
  p.q('[data-ed="next"]').click();
  assert.deepEqual([p.q('.ed-pin.on').getAttribute('aria-label'), p.text('[data-ed-now]')], ['Fixed: Cut 3 black frames', '0:03.00']);
  p.q('[data-ed="next"]').click();
  assert.equal(p.text('[data-ed-now]'), '0:05.00');
  assert.match(p.text('.ed-note'), /Cut the white flash.*2 frames out.*Fixed in pass 13/);
  assert.match(p.text('[data-ed-fixes] .ed-h'), /Fixes ?3 of 4 done/);
});

// The real page in a DOM. The two video elements are stand-ins that keep time like a player
// running ten times faster, so a whole watch-through takes under a second.
async function page(t, c, hash = '#clip-one', SPEED = 10) {
  const { JSDOM } = require('jsdom');
  const html = await (await fetch(c.url + '/edit')).text();
  const win = new JSDOM(html, { url: c.url + '/edit' + hash, pretendToBeVisual: true }).window;
  const proto = win.HTMLMediaElement.prototype;
  Object.defineProperty(proto, 'paused', { configurable: true, get() { return this._playing !== true; } });
  Object.defineProperty(proto, 'currentTime', {
    configurable: true,
    get() { return (this._t ?? 0) + (this._playing ? ((performance.now() - this._from) / 1000) * SPEED : 0); },
    set(v) { this._t = v; this._from = performance.now(); },
  });
  proto.load = function () {};
  proto.play = function () { this._t = this.currentTime; this._from = performance.now(); this._playing = true; return Promise.resolve(); };
  proto.pause = function () { this._t = this.currentTime; this._playing = false; };
  const copied = [];
  Object.defineProperty(win.navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => void copied.push(text) } });
  const calls = [];
  const responses = [];
  const nativeFetch = global.fetch;
  const globals = {
    window: win,
    document: win.document,
    fetch: (to, opts) => {
      calls.push([opts?.method ?? 'GET', String(to)]);
      const r = nativeFetch(new URL(to, c.url), opts);
      if (String(to).endsWith('/lead')) r.then(response=>responses.push([response.status]),
        error=>responses.push([error.message,error.cause?.code]));
      return r;
    },
  };
  const old = Object.fromEntries(Object.keys(globals).map((k) => [k, global[k]]));
  Object.assign(global, globals);
  t.after(() => {
    win.dispatchEvent(new win.Event('pagehide'));
    win.close();
    Object.assign(global, old);
  });
  const doc = win.document;
  const wait = async (ok, ms = 6000) => {
    for (let i = 0; i < ms / 10 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(ok(), String(ok));
  };
  // Every class a pin or row ever had, so a state that only lasts a moment is still seen.
  const seen = new Set();
  new win.MutationObserver((records) => {
    for (const r of records) for (const n of r.addedNodes) if (n.nodeType === 1) for (const el of [n, ...n.querySelectorAll('*')]) if (/ed-pin|ed-rowi/.test(el.className)) seen.add(String(el.className).replace(' on', ''));
  }).observe(doc.body, { childList: true, subtree: true });
  await import(pathToFileURL(join(root, 'studio', 'edit.mjs')).href + '?page=' + Math.random());
  const q = (s) => doc.querySelector(s);
  const all = (s) => [...doc.querySelectorAll(s)];
  const text = (s) => q(s)?.textContent.replace(/\s+/g, ' ').trim();
  return { win, doc, wait, q, all, text, calls, copied, seen, responses };
}

test('the /edit page dims, shows each note as a row and a pin, then comes back with clickable green pins', async (t) => {
  const c = await desk(t, { withDesk: true });
  const p = await page(t, c);
  await p.wait(() => p.text('[data-ed-total]') === '0:08.00');
  assert.equal(p.doc.title, 'ContentOS GUI · Edit');
  assert.equal(p.text('.brand .word'), 'ContentOS GUI');
  assert.equal(p.q('.pulse .tabs'), null);
  assert.equal(p.q('.rail-nav a').getAttribute('href'), '/?channel=motors');
  assert.equal(p.q('[data-room="edit"]').getAttribute('aria-pressed'), 'true');
  assert.equal(p.text('[data-ed="export"]'), 'Export MP4');
  assert.deepEqual(p.all('.ed-proj').map((b) => [b.textContent.trim(), b.classList.contains('on'), b.disabled]), [['Clip OneStill cooking · 0:08', true, false]]);
  assert.equal(p.all('.ed-v').length, 2);
  assert.match(p.q('.ed-v').getAttribute('src'), /^\/api\/edit\/media\/clip-one\?k=/);
  assert.equal(p.text('[data-ed-fixes]'), "FixesNothing fixed yet. Watch it through and say what's wrong.");
  assert.deepEqual([p.q('[data-ed="undo"]').disabled, p.q('.ed-shade').hidden, p.q('.ed-count').hidden], [true, true, true]);
  // The tab reports itself, so the deck knows the editor is on screen.
  await p.wait(() => p.calls.some(([m, to]) => m === 'POST' && to === '/api/edit/heartbeat'));
  const active = await c.get('active');
  assert.deepEqual([active.active, active.projectId, active.projectTitle], [true, 'clip-one', 'Clip One']);
  // Notes typed into the box run through the same job as spoken ones.
  p.q('#ed-text').value = 'Trim one second off the start. Cut the black frames at 0:03. We need a new capture of the menu at 0:05.';
  p.q('[data-ed-form]').dispatchEvent(new p.win.Event('submit', { bubbles: true, cancelable: true }));
  await p.wait(() => !p.q('.ed-shade').hidden);
  assert.ok(p.q('[data-ed-view]').classList.contains('dim'));
  await p.wait(() => p.all('.ed-rowi').length === 3 && p.all('.ed-rowi.s-done').length === 2);
  assert.match(p.text('.ed-jh'), /^(Fixing your notes|Notes saved)\d+\.\d s\d of 3$/);
  assert.deepEqual(p.all('.ed-rowi b').map((b) => b.textContent), ['Trim 1.00 s off the start', 'Cut 3 black frames at 0:03.00', 'Needs a new capture or VFX: We need a new capture of the menu']);
  assert.match(p.all('.ed-rowi')[2].textContent, /Saved on timeline/);
  // While they ran, each note was a spinner pin on the scrubber and a waiting row in the list.
  for (const cls of ['ed-pin s-pending', 'ed-rowi s-pending', 'ed-pin s-done', 'ed-pin s-upstream_flagged']) assert.ok(p.seen.has(cls), 'never saw ' + cls + ' in ' + [...p.seen].join(' | '));
  // Then the picture comes back, already fixed, with a pin for every note.
  await p.wait(() => p.q('.ed-shade').hidden && !p.q('[data-ed-view]').classList.contains('dim'));
  assert.equal(p.text('[data-ed-total]'), '0:06.90');
  assert.deepEqual(p.all('.ed-pin').map((b) => b.className.replace(' on', '')), ['ed-pin s-done', 'ed-pin s-done', 'ed-pin s-upstream_flagged']);
  assert.deepEqual(p.all('.ed-pin').map((b) => b.getAttribute('aria-label')), ['Fixed: Trim 1.00 s off the start', 'Fixed: Cut 3 black frames at 0:03.00', 'Saved on timeline · Copy note: Needs a new capture or VFX: We need a new capture of the menu']);
  assert.deepEqual(p.all('.ed-pin').map((b) => !!b.querySelector('.ed-spin')), [false, false, false]);
  assert.equal(p.all('.ed-cut').length, 1);
  assert.match(p.text('[data-ed-fixes] .ed-h'), /Fixes ?2 of 3 done/);
  // It lands on the first fix, with the note open.
  assert.equal(p.q('.ed-pin.on').dataset.pin, p.all('.ed-pin')[0].dataset.pin);
  assert.match(p.text('.ed-note'), /Fixed ?0:00\.00 ?Trim 1\.00 s off the start ?Took 1\.00 s off the start\. Now 7\.00 s long\. ?You said: "Trim one second off the start"/);
  // Next fix and Prev fix walk the pins.
  p.q('[data-ed="next"]').click();
  assert.equal(p.q('.ed-pin.on').dataset.pin, p.all('.ed-pin')[1].dataset.pin);
  assert.equal(p.text('[data-ed-now]'), '0:02.00');
  p.q('[data-ed="next"]').click();
  assert.match(p.text('.ed-note'), /Saved on timeline.*Copy note/);
  p.q('[data-ed="prev"]').click();
  assert.equal(p.q('.ed-pin.on').dataset.pin, p.all('.ed-pin')[1].dataset.pin);
  p.all('.ed-pin')[2].click();
  assert.equal(p.text('[data-ed-now]'), '0:03.90');
  // A portable install can copy a note, never claim delivery.
  p.q('[data-ed="lead"]').click();
  await p.wait(() => p.copied.length === 1 && /Saved on timeline/.test(p.text('.ed-note') ?? ''));
  assert.equal(p.copied[0], 'Clip One at 0:03.90: Needs a new capture or VFX: We need a new capture of the menu (said: "We need a new capture of the menu at 0:05")');
  // Everything he reads here is plain talk under the one product name.
  const lines = [];
  const walker = p.doc.createTreeWalker(p.doc.body, 4);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.nodeValue.trim() && !n.parentElement.closest('script,style,.ed-ns,textarea')) lines.push(n.nodeValue.trim());
  for (const el of p.doc.body.querySelectorAll('[title],[aria-label],[placeholder]')) for (const a of ['title', 'aria-label', 'placeholder']) if (el.getAttribute(a)) lines.push(el.getAttribute(a));
  assert.ok(lines.length > 30);
  for (const line of lines) assert.deepEqual(jargon(line), [], 'the page shows "' + line + '"');
  assert.equal(p.doc.body.querySelectorAll('kbd').length, 0);
  // One Undo puts the whole batch back, pins and all.
  p.q('[data-ed="undo"]').click();
  await p.wait(() => p.text('[data-ed-total]') === '0:08.00' && p.all('.ed-pin').length === 0);
  assert.deepEqual([p.q('[data-ed="undo"]').disabled, p.q('[data-ed="redo"]').disabled], [true, false]);
  p.q('[data-ed="redo"]').click();
  await p.wait(() => p.text('[data-ed-total]') === '0:06.90' && p.all('.ed-pin').length === 3);
});

test('a real watch-through ends in a 30-second countdown, and scrubbing to the end does not', async (t) => {
  let next = null;
  const c = await desk(t, { capture: async () => next });
  const p = await page(t, c);
  await p.wait(() => p.text('[data-ed-total]') === '0:08.00');
  const auto = p.q('[data-talk="auto"]');
  assert.equal(auto.getAttribute('aria-pressed'), 'true');
  assert.equal(p.q('.pulse .ed-auto'), null);
  // Jump to just before the end and let it run out: that was not a watch, so nothing fires.
  const bar = p.q('[data-ed-scrub]');
  bar.getBoundingClientRect = () => ({ left: 0, width: 800, top: 0, height: 44, right: 800, bottom: 44 });
  const drag = (x) => {
    bar.dispatchEvent(new p.win.MouseEvent('pointerdown', { bubbles: true, clientX: x }));
    p.doc.dispatchEvent(new p.win.MouseEvent('pointerup', { bubbles: true }));
  };
  drag(790);
  assert.equal(p.text('[data-ed-now]'), '0:07.90');
  p.q('[data-ed="play"]').click();
  await p.wait(() => p.text('[data-ed-now]') === '0:08.00' && p.text('[data-ed="play"]') === 'Play');
  assert.equal(p.q('.ed-count').hidden, true);
  // Now watch it from the top, straight through.
  drag(0);
  p.q('[data-ed="play"]').click();
  assert.equal(p.text('[data-ed="play"]'), 'Pause');
  await p.wait(() => !p.q('.ed-count').hidden);
  assert.match(p.text('.ed-count'), /sending in (30|29)s/);
  assert.ok(p.q('.ed-count .mic'));
  assert.equal(p.text('[data-ed-now]'), '0:08.00');
  // While it played the tab reported a moving playhead.
  const beat = await c.get('active');
  assert.deepEqual([beat.active, beat.projectId], [true, 'clip-one']);
  // Keep talking without a deadline. Only a confirmed delete throws away notes.
  p.q('[data-ed="count-cancel"]').click();
  assert.equal(p.q('.ed-count').hidden, false);
  assert.match(p.text('.ed-count'), /auto-send off/);
  p.q('[data-ed="count-trash"]').click();
  assert.equal(p.doc.activeElement.textContent,'Keep recording');
  p.doc.activeElement.click();
  await p.wait(()=>!p.q('.take-confirm'));
  assert.equal(p.q('.ed-count').hidden,false);
  p.q('[data-ed="count-trash"]').click();
  p.q('[data-delete]').click();
  await p.wait(()=>p.q('.ed-count').hidden);
  assert.equal(p.calls.some(([, to]) => to === '/api/edit/autocapture/run'), false);
  // Move the mock wall clock past the discard and wait for its acknowledgement.
  await p.wait(()=>p.calls.some(([,to])=>to==='/api/edit/autocapture/cancel'));
  await c.get('active');
  c.state.now+=2000;
  // Watch again, then Send now: what he said during the watch is applied.
  next = { empty: false, text: 'The end card is too long.', windowStartMs: c.state.now - 500, windowEndMs: c.state.now, segments: [{ startWallMs: c.state.now - 500, endWallMs: c.state.now, text: 'The end card is too long.' }] };
  p.q('[data-ed="play"]').click();
  await p.wait(() => !p.q('.ed-count').hidden);
  p.q('[data-ed="count-now"]').click();
  await p.wait(() => p.all('.ed-pin.s-done').length === 1 && p.q('.ed-shade').hidden);
  assert.equal(p.text('[data-ed-total]'), '0:07.40');
  assert.equal(p.q('.ed-pin').getAttribute('aria-label'), 'Fixed: Shorten the end card (0.90 s)');
  assert.equal(p.q('.ed-count').hidden, true);
  // The picture came back parked on the fix. A silent rewatch from the top says so and changes nothing.
  assert.equal(p.text('[data-ed-now]'), '0:06.50');
  next = { empty: true, text: '' };
  drag(0);
  p.q('[data-ed="play"]').click();
  await p.wait(() => !p.q('.ed-count').hidden);
  p.q('[data-ed="count-now"]').click();
  await p.wait(() => p.all('.toast').some((x) => /Didn't hear any notes, so nothing changed\./.test(x.textContent)));
  assert.equal((await c.get('projects/clip-one')).timeline.rev, 1);
  // With the switch off, the end of the video is just the end of the video.
  p.q('[data-talk="off"]').click();
  assert.equal(auto.getAttribute('aria-pressed'), 'false');
  assert.equal(p.q('[data-talk="off"]').getAttribute('aria-pressed'), 'true');
  drag(0);
  p.q('[data-ed="play"]').click();
  await p.wait(() => p.text('[data-ed="play"]') === 'Play' && p.text('[data-ed-now]') === '0:07.40');
  assert.equal(p.q('.ed-count').hidden, true);
});

test('/edit serves the studio page under the one product name', async (t) => {
  const c = await desk(t);
  for (const path of ['/edit', '/edit/']) {
    const res = await fetch(c.url + path);
    assert.deepEqual([res.status, res.headers.get('content-type')], [200, 'text/html; charset=utf-8']);
    const html = await res.text();
    assert.match(html, /<title>ContentOS GUI · Edit<\/title>/);
    assert.doesNotMatch(html, /Legacy ?Desk|ContentOS UI/i);
  }
  for (const asset of ['/studio/edit.mjs', '/studio/timeline.mjs']) assert.equal((await fetch(c.url + asset)).status, 200, asset);
  assert.equal((await fetch(c.url + '/api/edit/nope')).status, 404);
  assert.equal((await fetch(c.url + '/api/edit/yap')).status, 404); // reading a write-only address
});

// ---------- smooth preview ----------
const { previewArgs } = require('../server/edit.mjs');
const keyTimes = (file) => execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-skip_frame', 'nokey', '-show_entries', 'frame=pts_time', '-of', 'csv=p=0', file], { windowsHide: true, encoding: 'utf8' }).trim().split(/\r?\n/).map(Number.parseFloat).filter(Number.isFinite);
const widest = (keys, end) => Math.max(...keys.slice(1).map((k, i) => k - keys[i]), end - keys.at(-1));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

test('a video whose keyframes are far apart gets a lighter copy with the very same frames, and a light one is left alone', async (t) => {
  const f = fixture();
  const dir = fs.mkdtempSync(join(tmpdir(), 'edit-heavy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // The same picture, encoded the way a render usually is: one keyframe for the whole clip.
  const heavy = join(dir, 'heavy.mp4');
  execFileSync('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', f.file, '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '300', '-bf', '2', '-pix_fmt', 'yuv420p', '-c:a', 'copy', heavy], { windowsHide: true });
  near(widest(keyTimes(heavy), 8), 8, 0.05, 'source keyframe gap');
  const projectsFile = join(dir, 'projects.mjs');
  fs.writeFileSync(projectsFile, 'export async function read() { return [{ id: "heavy-one", title: "Heavy One", file: ' + JSON.stringify(heavy) + ' }, { id: "light-one", title: "Light One", file: ' + JSON.stringify(f.file) + ' }]; }');
  const before = fs.statSync(heavy);
  const c = await desk(t, { projectsFile, preview: true });
  const heard = await c.listen();
  // Until the copy exists the page is given the original and told nothing is ready.
  const first = await c.get('projects/heavy-one');
  assert.ok(['none', 'making'].includes(first.project.preview.state), first.project.preview.state);
  assert.equal(first.project.preview.url, undefined);
  assert.match(first.project.media, /^\/api\/edit\/media\/heavy-one\?k=/);
  let view = first;
  for (let i = 0; i < 400 && view.project.preview.state !== 'ready' && view.project.preview.state !== 'failed'; i++) {
    await pause(50);
    view = await c.get('projects/heavy-one');
  }
  assert.equal(view.project.preview.state, 'ready');
  assert.match(view.project.preview.url, /^\/api\/edit\/media\/heavy-one\/preview\?k=/);
  assert.deepEqual(heard.filter(([e]) => e.startsWith('preview_')).map(([e, d]) => [e, d.projectId]), [['preview_making', 'heavy-one'], ['preview_ready', 'heavy-one']]);
  // It is served in ranges like any video, and says what it is.
  const res = await fetch(c.url + view.project.preview.url, { headers: { Range: 'bytes=0-99' } });
  assert.deepEqual([res.status, res.headers.get('content-type'), res.headers.get('accept-ranges'), res.headers.get('content-range').startsWith('bytes 0-99/'), !!res.headers.get('etag'), !!res.headers.get('last-modified')], [206, 'video/mp4', 'bytes', true, true, true]);
  await res.arrayBuffer();
  const url = c.url + view.project.preview.url;
  for (const [range, tag, status] of [['bytes=-48', res.headers.get('etag'), 206], ['bytes=0-9', '"older"', 200], ['bytes=3-1', '', 416]]) {
    const part = await fetch(url, { method: 'HEAD', headers: { Range: range, 'If-Range': tag } });
    assert.equal(part.status, status);
  }
  assert.equal((await fetch(url.replace(/k=.*/, 'k=old'))).status, 409);
  // Same frames, same length, same sound, and never more than half a second from a keyframe.
  const copy = fs.readdirSync(join(c.home, 'edit-studio', 'heavy-one')).filter((n) => /^preview-.+\.mp4$/.test(n));
  assert.equal(copy.length, 1);
  assert.ok(!copy[0].includes('.part.'));
  const made = probe(join(c.home, 'edit-studio', 'heavy-one', copy[0]));
  const source = probe(heavy);
  const video = (p) => p.streams.find((s) => s.codec_type === 'video');
  assert.deepEqual([video(made).nb_read_packets, video(made).width, video(made).height], [video(source).nb_read_packets, 320, 180]);
  assert.equal(video(made).nb_read_packets, '240');
  near(Number(made.format.duration), Number(source.format.duration), 0.05, 'copy length');
  assert.ok(made.streams.some((s) => s.codec_type === 'audio'));
  const gap = widest(keyTimes(join(c.home, 'edit-studio', 'heavy-one', copy[0])), 8);
  assert.ok(gap <= 0.41, 'keyframe gap in the copy is ' + gap);
  // The source is only ever read.
  const after = fs.statSync(heavy);
  assert.deepEqual([after.size, after.mtimeMs], [before.size, before.mtimeMs]);
  // Export still starts from the original, whatever the page is playing.
  const exp = await c.post('projects/heavy-one/export', { wait: true }, 202);
  assert.equal(probe(join(c.home, 'edit-studio', 'heavy-one', 'exports', exp.name)).streams.find((s) => s.codec_type === 'video').nb_read_packets, '240');
  // A video that already seeks quickly gets no copy at all.
  let light = await c.get('projects/light-one');
  for (let i = 0; i < 60; i++) {
    await pause(50);
    light = await c.get('projects/light-one');
  }
  assert.equal(light.project.preview.state, 'none');
  assert.deepEqual(fs.readdirSync(join(c.home, 'edit-studio', 'light-one')).filter((n) => n.startsWith('preview-')), []);
  assert.equal((await fetch(c.url + '/api/edit/media/light-one/preview')).status, 404);
  // With the copy switched off (as every other test here runs), nothing is ever made.
  const off = await desk(t, { projectsFile });
  assert.equal((await off.get('projects/heavy-one')).project.preview.state, 'none');
});

test('the lighter copy keeps every frame where it was and puts a keyframe every 12 frames', () => {
  const nv = previewArgs('in.mp4', 'out.mp4', { nvenc: true, audioCodec: 'aac', width: 1920, height: 1080 });
  const at = (list, flag) => list[list.indexOf(flag) + 1];
  assert.deepEqual([at(nv, '-c:v'), at(nv, '-g'), at(nv, '-bf'), at(nv, '-fps_mode'), at(nv, '-c:a'), nv.includes('-vf'), nv.at(-1)], ['h264_nvenc', '12', '0', 'passthrough', 'copy', false, 'out.mp4']);
  // Bigger than 1080 on the short side is brought down to it, wide or tall. Nothing smaller is touched.
  assert.equal(at(previewArgs('in.mp4', 'out.mp4', { nvenc: true, audioCodec: 'aac', width: 3840, height: 2160 }), '-vf'), 'scale=-2:1080');
  assert.equal(at(previewArgs('in.mp4', 'out.mp4', { nvenc: true, audioCodec: 'aac', width: 2160, height: 3840 }), '-vf'), 'scale=1080:-2');
  assert.equal(previewArgs('in.mp4', 'out.mp4', { nvenc: true, audioCodec: 'aac', width: 1080, height: 1920 }).includes('-vf'), false);
  // Without the queue's graphics card it still works, and sound a browser can't play is re-made.
  const cpu = previewArgs('in.mov', 'out.mp4', { nvenc: false, audioCodec: 'pcm_s16le', width: 1280, height: 720 });
  assert.deepEqual([at(cpu, '-c:v'), at(cpu, '-c:a'), at(cpu, '-g')], ['libx264', 'aac', '12']);
  assert.equal(previewArgs('in.mp4', 'out.mp4', { nvenc: false, audioCodec: null, width: 1280, height: 720 }).includes('-c:a'), false);
});

test('a held frame is lined up before it is needed, dragging stays light, and a play reports how smooth it was', async (t) => {
  const c = await desk(t);
  // A half-second still beat at 0:04, the way a "hold that frame" note leaves it.
  const made = await c.get('projects/clip-one');
  const file = join(c.home, 'edit-studio', 'clip-one', 'timeline.json');
  fs.writeFileSync(file, JSON.stringify({ ...made.timeline, freezes: [{ id: 'f1', t: 4, sec: 0.5 }] }));
  const p = await page(t, c, '#clip-one', 1);
  await p.wait(() => p.text('[data-ed-total]') === '0:08.00');
  const [main, spare] = p.all('.ed-v');
  // Before anything plays, the off-screen video is already sitting on the frame that will be held.
  assert.deepEqual([main.currentTime, spare.currentTime, spare.classList.contains('still')], [0, 4, false]);
  // The playhead and the fill move by transform alone: nothing here can cause layout.
  const bar = p.q('[data-ed-scrub]');
  const drag = (x, type = 'pointermove') => (type === 'pointerdown' ? bar : p.doc).dispatchEvent(new p.win.MouseEvent(type, { bubbles: true, clientX: x }));
  const beats = () => p.calls.filter(([m, to]) => m === 'POST' && to === '/api/edit/heartbeat').length;
  await pause(400);
  const quiet = beats();
  // If the frame is still being found when the hold begins, the moving picture stays up.
  Object.defineProperty(spare, 'seeking', { configurable: true, writable: true, value: true });
  drag(4.2 / 8, 'pointerdown');
  assert.equal(p.text('[data-ed-now]'), '0:04.20');
  assert.deepEqual([spare.currentTime, spare.classList.contains('still'), main.classList.contains('on')], [4, false, true]);
  // The moment it has landed, it is shown.
  spare.seeking = false;
  drag(4.25 / 8);
  assert.equal(spare.classList.contains('still'), true);
  assert.deepEqual([p.q('.ed-head').style.transform, p.q('.ed-fill').style.transform, p.q('.ed-head').style.left, p.q('.ed-fill').style.width], ['translateX(53.1250%)', 'scaleX(0.53125)', '', '']);
  // Sixty pointer moves in one burst: the playhead follows every one, the server hears about it once.
  for (let i = 1; i <= 60; i++) drag((4.25 + i * 0.02) / 8);
  assert.equal(p.text('[data-ed-now]'), '0:05.45');
  assert.equal(spare.classList.contains('still'), false); // past the hold: back to the moving picture
  assert.ok(beats() - quiet <= 1, 'reports while dragging: ' + (beats() - quiet));
  // Letting go lands exactly and reports where it stopped, straight away.
  const beforeUp = beats();
  drag(0, 'pointerup');
  assert.equal(beats(), beforeUp + 1);
  await pause(250);
  assert.ok(beats() - quiet <= 4, 'reports for the whole drag: ' + (beats() - quiet));
  // While a frame is in flight, a drag asks for one frame at a time and then goes to where the pointer is now.
  Object.defineProperty(main, 'seeking', { configurable: true, writable: true, value: true });
  drag(1 / 8, 'pointerdown');
  drag(2 / 8);
  drag(3 / 8);
  near(main.currentTime, 5.45, 0.001, 'the frame in flight is left alone');
  main.seeking = false;
  main.dispatchEvent(new p.win.Event('seeked'));
  near(main.currentTime, 3, 0.001, 'then it goes to the newest spot');
  drag(0, 'pointerup');
  // Playback measurements are local to this tab, never an activity log.
  drag(0, 'pointerdown');
  drag(0, 'pointerup');
  let frames = 0;
  for (const v of [main, spare]) v.getVideoPlaybackQuality = () => ({ totalVideoFrames: frames, droppedVideoFrames: 0 });
  p.q('[data-ed="play"]').click();
  await pause(2300);
  frames = 69;
  p.q('[data-ed="play"]').click();
  assert.match(p.text('.ed-smooth'), /no dropped frames out of 138/);
  assert.ok(!p.calls.some(([, to]) => to === '/api/edit/perf'));
  assert.ok(!fs.existsSync(join(c.home, 'edit-studio', 'playback.jsonl')));
});

test('the page plays the lighter copy when there is one, says so, and switches back on one click', async (t) => {
  const f = fixture();
  const dir = fs.mkdtempSync(join(tmpdir(), 'edit-heavy-page-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const heavy = join(dir, 'heavy.mp4');
  execFileSync('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', f.file, '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '300', '-pix_fmt', 'yuv420p', '-c:a', 'copy', heavy], { windowsHide: true });
  const projectsFile = join(dir, 'projects.mjs');
  fs.writeFileSync(projectsFile, 'export async function read() { return [{ id: "heavy-one", title: "Heavy One", file: ' + JSON.stringify(heavy) + ' }]; }');
  const c = await desk(t, { projectsFile, preview: true });
  const p = await page(t, c, '#heavy-one');
  await p.wait(() => p.text('[data-ed-total]') === '0:08.00');
  // It opens on the original straight away and moves to the copy by itself once that is made.
  await p.wait(() => /\/preview\?k=/.test(p.q('.ed-v').getAttribute('src')), 20000);
  assert.deepEqual(p.all('.ed-v').map((v) => /^\/api\/edit\/media\/heavy-one\/preview\?k=/.test(v.getAttribute('src'))), [true, true]);
  assert.equal(p.text('.ed-smooth'), 'Playing a lighter copy so it stays smooth. Export always uses your original.Play the original');
  p.q('[data-ed="smooth"]').click();
  assert.deepEqual(p.all('.ed-v').map((v) => /^\/api\/edit\/media\/heavy-one\?k=/.test(v.getAttribute('src'))), [true, true]);
  assert.equal(p.text('.ed-smooth'), 'Playing your original file.Play the lighter copy');
  p.q('[data-ed="smooth"]').click();
  assert.match(p.q('.ed-v').getAttribute('src'), /\/preview\?k=/);
  for (const line of [p.text('.ed-smooth'), 'Making a lighter copy. Keep watching. It switches when you pause.', "Couldn't make a lighter copy, so this is your original file. Big files can stutter.", 'Last play: no dropped frames out of 718.']) assert.deepEqual(jargon(line), [], line);
});

test('versioned marker files follow the matching cut only and update without restarting', async (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'mark-cuts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const markerFile = join(dir, 'draft-pins.json');
  const projectsFile = join(dir, 'projects.mjs');
  const list = ['first-v12', 'first-v13', 'second-v6'].map((id) => {
    const file = join(dir, id + '.mp4');
    fs.copyFileSync(fixture().file, file);
    return { id, file, markerFile: id.startsWith('first') ? markerFile : null };
  });
  fs.writeFileSync(projectsFile, 'export async function read() { return ' + JSON.stringify(list) + '; }');
  const c = await desk(t, { projectsFile });
  const pins = async (id) => (await c.get('projects/' + id)).pipelineMarkers.map((m) => [m.t, m.pass]);
  const markers = [{ id: 'first', t: 1.2 }, { id: 'late', t: 9 }];
  fs.writeFileSync(markerFile, JSON.stringify({ pass: 'Pass 13', markers }));
  assert.deepEqual(await pins('first-v12'), []);
  assert.deepEqual(await pins('first-v13'), [[1.2, '13']]);
  assert.deepEqual(await pins('second-v6'), []);
  fs.writeFileSync(join(dir, 'second-v6.fix-markers.json'), JSON.stringify({ pass: 6, markers }));
  assert.deepEqual(await pins('second-v6'), [[1.2, '6']]);
});

test('a new partner can open a watched video, edit by hand and undo without any private adapter or model', async (t) => {
  const home = fs.mkdtempSync(join(tmpdir(), 'review-folder-'));
  const clips = join(home, 'clips');
  fs.mkdirSync(clips);
  fs.copyFileSync(fixture().file, join(clips, 'sunset.mp4'));
  fs.writeFileSync(join(home, 'contentos.config.json'), JSON.stringify({ watchFolders: ['clips'], harness: { provider: 'off' } }));
  const c = await desk(t, { dir: home, projects: false });
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const list = (await c.get('projects')).projects;
  assert.equal(list.length, 1);
  const id = list[0].id;
  assert.equal(list[0].title, 'sunset');
  assert.ok(list[0].available);
  const out = await c.post('yap', { projectId: id, text: 'Trim one second off the start.' });
  assert.equal(out.doneCount, 1);
  near((await c.get('projects/' + id)).durationSec, 7, 0.01);
  await c.post('projects/' + id + '/undo', {});
  near((await c.get('projects/' + id)).durationSec, 8, 0.01);
  assert.deepEqual(fs.readdirSync(clips), ['sunset.mp4']);
  const p = await page(t, c, '#' + id);
  await p.wait(() => p.q('.ed-v'));
  assert.equal(p.q('[data-ed="auto"]'), null);
  assert.doesNotMatch(p.doc.body.textContent, /talk while you watch/);
});

test('a hold recovers from ignored seeks before metadata and after entering the hold', async (t) => {
  const c = await desk(t);
  const { timeline } = await c.get('projects/clip-one');
  fs.writeFileSync(join(c.home, 'edit-studio', 'clip-one', 'timeline.json'),
    JSON.stringify({ ...timeline, freezes: [{ id: 'f1', t: 4, sec: 0.5 }] }));
  const p = await page(t, c);
  await p.wait(() => p.all('.ed-v').length === 2);
  const spare = p.all('.ed-v')[1];
  assert.equal(spare.readyState, 0);
  spare.currentTime = 0; // The decoder discarded the initial request.
  Object.defineProperty(spare, 'readyState', { value: 1 });
  spare.dispatchEvent(new p.win.Event('loadedmetadata'));
  assert.equal(spare.currentTime, 4);
  spare.currentTime = 0;
  Object.defineProperty(spare, 'seeking', { writable: true, value: true });
  const bar = p.q('[data-ed-scrub]');
  bar.dispatchEvent(new p.win.MouseEvent('pointerdown', { bubbles: true, clientX: 4.2/8 }));
  assert.equal(spare.classList.contains('still'), false);
  assert.equal(spare.currentTime, 0);
  spare.seeking = false;
  spare.dispatchEvent(new p.win.Event('seeked'));
  assert.equal(spare.currentTime, 4);
  assert.equal(spare.classList.contains('still'), true);
});

test('the scrubber captures one pointer and stops on release, cancellation or capture loss', async (t) => {
  const p = await page(t, await desk(t));
  await p.wait(() => p.q('[data-ed-scrub]'));
  const bar = p.q('[data-ed-scrub]');
  const captured = [];
  bar.setPointerCapture = (id) => captured.push(id);
  const pointer = (type, id, x) => bar.dispatchEvent(Object.assign(new p.win.MouseEvent(type, {
    bubbles: true, clientX: x,
  }), { pointerId: id }));
  for (const end of ['pointercancel', 'lostpointercapture', 'pointerup']) {
    pointer('pointerdown', 7, 0.25);
    assert.equal(captured.pop(), 7);
    pointer('pointermove', 8, 0.75);
    assert.equal(p.text('[data-ed-now]'), '0:02.00');
    pointer('pointerup', 8, 0);
    pointer('pointermove', 7, 0.5);
    assert.equal(p.text('[data-ed-now]'), '0:04.00');
    pointer(end, 7, 0.5);
    pointer('pointermove', 7, 0.75);
    assert.equal(p.text('[data-ed-now]'), '0:04.00');
  }
});

test('export buttons copy the exact selected path without rendering the installation folder', async (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'Legacy' + 'Desk-'));
  const c = await desk(t, { dir });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const folder = join(dir, 'edit-studio', 'clip-one', 'exports');
  fs.mkdirSync(folder, { recursive: true });
  for (const name of ['lake.mp4', 'river.mp4']) fs.writeFileSync(join(folder, name), '');
  const p = await page(t, c);
  await p.wait(() => p.all('.ed-ex').length === 2);
  assert.doesNotMatch(p.doc.body.textContent, /legacy ?desk|contentos ui/i);
  assert.ok(!p.q('[data-ed-exports]').innerHTML.includes(dir));
  for (const row of p.all('.ed-ex')) {
    const button = row.querySelector('button');
    assert.equal(button.textContent, 'Copy export path');
    button.click();
    assert.equal(p.copied.pop(), join(folder, row.querySelector('a').textContent));
  }
});

test('a refresh during the final job write still sees the finished pins', async (t) => {
  const c = await desk(t);
  const { syncBuiltinESMExports } = require('node:module');
  const original = fs.promises.rename;
  const file = join(c.home, 'edit-studio', 'clip-one', 'jobs.json');
  let during;
  fs.promises.rename = async (from, to) => {
    if (to === file && JSON.parse(fs.readFileSync(from, 'utf8')).at(-1).state === 'done') {
      during = (await c.get('projects/clip-one')).job;
    }
    return original(from, to);
  };
  syncBuiltinESMExports();
  try {
    const out = await c.post('yap', { projectId: 'clip-one', text: 'Trim one second off the start.' });
    assert.equal(during.state, 'done');
    assert.deepEqual(during.items, out.items);
  } finally {
    fs.promises.rename = original;
    syncBuiltinESMExports();
  }
});

test('an exact typed tail trim stays on the final frame and undoes in one click', async (t) => {
  const c = await desk(t, { interpreter: async () => { throw Error('Unexpected model request'); } });
  const out = await c.post('yap', { source: 'manual', projectId: 'clip-one', text: 'Trim 2.5 seconds of dead air off the end' });
  assert.equal(out.planner, 'rules');
  assert.equal(out.doneCount, 1);
  const after = await c.get('projects/clip-one');
  assert.equal(after.durationSec, 5.5);
  assert.equal(after.timeline.clips[0].in, 0);
  near(after.timeline.markers[0].t, 5.5 - 1/FPS, .0001);
  assert.equal(after.timeline.markers[0].status, 'done');
  assert.equal((await c.post('projects/clip-one/undo')).durationSec, 8);
});

const leadInput = { projectId: 'clip-one', source: 'manual', text: 'We need a new capture of the menu at 0:02.' };
async function settled(c, state) {
  for (let n = 0; n < 200; n++) {
    const v = await c.get('projects/clip-one');
    if (v.job?.state === state) return v;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail('Expected ' + state);
}

test('T3 failure stays amber across restart, retry saves a verified receipt once', async t => {
  const seen = [];
  let online = false;
  const receiver = async request => {
    seen.push(request);
    if (!online) throw Error('unreachable');
    return { ...request, messageId: 'message-received', deliveredAt: W0 + 9000 };
  };
  const home = fs.mkdtempSync(join(tmpdir(), 'delivery-test-'));
  const c = await desk(t, { receiver, dir: home });
  const result = await c.post('yap', leadInput);
  assert.deepEqual([result.applied, result.doneCount, result.state], [false, 0, 'delivery_pending']);
  const v = await settled(c, 'delivery_failed');
  assert.equal(v.waitingNotes, null);
  assert.equal(v.job.items[0].status, 'upstream_flagged');
  assert.equal(v.job.items[0].deliveryError, 'no_receipt');
  assert.equal(v.timeline.markers[0].deliveredAt, null);
  const file = join(c.home, 'edit-studio', 'lead-notes.jsonl');
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(read().deliveryStatus, 'failed');
  await c.stop();
  const next = await desk(t, { dir: c.home, receiver });
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const p = await page(t, next);
  await p.wait(() => /Didn't reach T3 yet/.test(p.text('[data-ed-unsent]')));
  assert.equal(p.all('.ed-pin.s-done').length, 0);
  assert.doesNotMatch(p.text('[data-ed-fixes]'), /Sent to your team/);
  online = true;
  p.q('[data-ed-unsent] button').click();
  await p.wait(()=>p.responses.length);
  assert.equal(p.responses[0][0],200);
  await p.wait(() => /Sent to your team/.test(p.text('[data-ed-fixes]')));
  const delivered = await settled(next, 'delivered');
  assert.equal(delivered.unsent.length, 0);
  assert.match(seen[0].message, /new capture of the menu/);
  assert.deepEqual(seen[0], seen[1]);
  for (const r of [read(), delivered.job.items[0], delivered.timeline.markers[0]]) {
    assert.deepEqual([r.deliveryStatus, r.deliveredAt, r.messageId, r.deliveryError, r.targetThreadId, r.clientRequestId],
      ['delivered', W0 + 9000, 'message-received', null, 'test-team', seen[0].clientRequestId]);
  }
  const again = await next.post('projects/clip-one/markers/' + result.items[0].id + '/lead');
  assert.equal(again.messageId, 'message-received');
  assert.equal(seen.length, 2);
  const undone = await next.post('projects/clip-one/undo');
  assert.equal(undone.timeline.markers.length, 0);
  assert.equal(undone.earlierNotes[0].intent, delivered.job.items[0].intent);
  await p.wait(() => /Sent to your team/.test(p.text('[data-ed-earlier]')));
  const restored = await next.post('projects/clip-one/redo');
  assert.equal(restored.timeline.markers[0].deliveryStatus, 'delivered');
  assert.deepEqual(restored.earlierNotes, []);
});

test('T3 rejects mismatched or partial acknowledgments and auto-recovers a lost reply after restart', async t => {
  const accepted = new Map();
  let calls = 0;
  const receiver = async req => {
    calls++;
    const real = { ...req, messageId: 'message-one', deliveredAt: W0 };
    if (!accepted.has(req.clientRequestId)) accepted.set(req.clientRequestId, real);
    if (calls === 1) return { ...real, threadId: 'another-team' };
    if (calls === 2) return { ...real, messageId: '' };
    if (calls === 3) return { ...real, clientRequestId: 'not-this-request' };
    return accepted.get(req.clientRequestId);
  };
  const home = fs.mkdtempSync(join(tmpdir(), 'delivery-test-'));
  const c = await desk(t, { receiver, dir: home });
  const result = await c.post('yap', leadInput);
  await settled(c, 'delivery_failed');
  for (let i = 0; i < 2; i++) {
    const failed = await c.post('projects/clip-one/markers/' + result.items[0].id + '/lead');
    assert.equal(failed.deliveryStatus, 'failed');
    assert.equal(failed.messageId, null);
  }
  await c.stop();
  const next = await desk(t, { dir: c.home, receiver });
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  next.state.now += 200000;
  assert.equal((await settled(next, 'delivered')).job.items[0].messageId, 'message-one');
  assert.equal(calls, 4);
  assert.equal(accepted.size, 1);
});

test('speaker bleed waits for review without consuming a real typed note', async t => {
  const { file, dir } = fixture();
  const text = "We'll turn the wheel slowly and watch the lights come on.";
  const projectsFile = join(dir, 'spoken.mjs');
  const scriptFile = join(dir, 'spoken.txt');
  fs.writeFileSync(scriptFile, text.replace("'", "’"));
  fs.writeFileSync(projectsFile, 'export async function read() { return ' + JSON.stringify([{ id: 'clip-one', title: 'Clip', file, scriptFile }]) + '; }');
  const c = await desk(t, { projectsFile, capture: async () => ({ text: text + ' Cut the end.', windowStartMs: W0, windowEndMs: W0 + 5000 }) });
  await c.watch(0, 5);
  const r = await c.post('autocapture/run', { projectId: 'clip-one' });
  assert.equal(r.reason, 'playback');
  const v = await c.get('projects/clip-one');
  assert.equal(v.job, null);
  assert.match(v.waitingNotes.text, /Cut the end/);
  assert.equal(fs.existsSync(join(c.home, 'edit-studio', 'lead-notes.jsonl')), false);
  await c.post('autocapture/retry', { projectId: 'clip-one', captureId: 'wrong' }, 409);
  await c.post('autocapture/discard', { projectId: 'clip-one', captureId: 'wrong' }, 409);
  await c.post('autocapture/discard', { projectId: 'clip-one', captureId: r.captureId });
  assert.equal((await c.get('projects/clip-one')).waitingNotes, null);
  const typed = await c.post('yap', { ...leadInput, text: text + ' We need a new capture of the menu.' });
  assert.equal(typed.items[0].kind, 'upstream');
});

test('four quiet words from playback in Auto never create a job or pin',async t=>{
  const { file, dir } = fixture();
  const projectsFile = join(dir,'ambient.mjs'), scriptFile=join(dir,'ambient.txt');
  const text='Turn the wheel slowly';
  fs.writeFileSync(scriptFile,text+' toward the left.');
  fs.writeFileSync(projectsFile,'export async function read(){return '+JSON.stringify([{id:'clip-one',title:'Clip',file,scriptFile}])+';}');
  const c=await desk(t,{projectsFile,capture:async()=>({text,windowStartMs:W0,windowEndMs:W0+5000})});
  await c.watch(0,5,{lowForeground:true});
  const out=await c.post('autocapture/run',{projectId:'clip-one',sessionId:'tab-000001'});
  assert.equal(out.ignored[0].reason,'bleed_ignored');
  const view=await c.get('projects/clip-one');
  assert.equal(view.job,null);
  assert.equal(view.timeline.markers.length,0);
});

test('the same player keeps its frame across episode tabs', async t => {
  const c = await desk(t);
  const p = await page(t,c);
  await p.wait(() => p.q('.ed-v.on'));
  const v = p.q('.ed-v.on');
  v.currentTime = 3.45;
  for (const name of ['watch','publish','edit']) {
    p.q('[data-room="' + name + '"]').click();
    assert.equal(p.q('.ed-v.on'),v);
    assert.equal(v.currentTime,3.45);
    assert.equal(p.q('kbd'), null);
  }
});

test('a timed voice window rejects stale and cross-project requests and ignores out-of-window words',async t=>{
  const c=await desk(t,{capture:async ({startWallMs,endWallMs})=>({windowStartMs:startWallMs,windowEndMs:endWallMs,segments:[
    {startWallMs:startWallMs-1,endWallMs,text:'We need new footage.'},
    {startWallMs,endWallMs,text:'Trim one second off the start.'}]})});
  await c.watch(0,4);
  const request={projectId:'clip-one',sessionId:'tab-000001',mode:'hold',startWallMs:W0+3000,endWallMs:W0+4000};
  await c.post('voice/slice',{...request,projectId:'wrong'},409);
  await c.post('voice/slice',{...request,startWallMs:W0,endWallMs:W0+100},409);
  await c.post('voice/upload',{...request,audio:'AAAA'},415);
  const out=await c.post('voice/slice',request);
  assert.equal(out.transcript,'Trim one second off the start.');
  assert.equal(out.itemCount,1);
  assert.equal(out.items[0].status,'done');
  assert.equal(fs.existsSync(join(c.home,'edit-studio','lead-notes.jsonl')), false);
});


test('changing thumbnail preserves the note and refreshing Publish preserves text but clears live consent',async t=>{
  const c=await desk(t,{withDesk:true}), p=await page(t,c);
  await p.wait(()=>p.q('[data-room=watch]'));
  p.q('[data-room=watch]').click();
  p.q('[data-review] textarea').value='Tighten the opening';
  p.q('[data-ab]').click();
  p.q('[data-pick="1"]').click();
  assert.equal(p.q('[data-review] textarea').value,'Tighten the opening');
  p.q('[data-room=publish]').click();
  await p.wait(()=>p.q('[data-publish] [name=caption]'));
  const box=p.q('[data-publish] [name=caption]');
  box.value='A river through town';
  box.dispatchEvent(new p.win.Event('input',{bubbles:true}));
  p.q('[data-room=watch]').click();
  p.q('[data-room=publish]').click();
  await p.wait(()=>p.q('[data-publish] [name=caption]'));
  assert.equal(p.q('[data-publish] [name=caption]').value,'A river through town');
  assert.equal(p.q('[data-publish] [name=live], [data-publish] dialog'),null);
  assert.equal(p.q('[data-publish] [data-public]').open,false);
  assert.equal(p.calls.filter(([m,path])=>m==='GET' && path==='/api/oauth/status').length,2);
});

test('an open editor follows a send-back without replacing the player or the note draft', async t=>{
  const c = await desk(t,{withDesk:true});
  const p = await page(t,c);
  await p.wait(()=>p.q('.ed-v') && p.q('[data-room-stamp]'));
  const player = p.q('.ed-v');
  p.q('#ed-text').value = 'Keep this draft';
  const item = (await (await fetch(c.url+'/api/item-states')).json()).items[0];
  const post = state=>fetch(c.url+'/api/item-state',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({itemId:item.itemId,sha256:item.sha256,state,activeWorker:'task-one',reason:'The opening is too quiet.'})});
  assert.equal((await post('rejected')).status,200);
  await p.wait(()=>p.text('[data-room-stamp]') === 'Sent back');
  assert.match(p.text('.episode.on'),/Sent back/);
  assert.equal(p.q('.ed-v'),player);
  assert.equal(p.q('#ed-text').value,'Keep this draft');
  p.q('[data-room=publish]').click();
  assert.ok(p.q('[data-check]').disabled);
  assert.equal((await post('working')).status,200);
  await p.wait(()=>p.text('[data-publish] .cut-stamp') === 'Paused · could not confirm activity');
  assert.match(p.text('.cut-history'),/Old cut · Sent back/);
  assert.equal(p.q('[data-confirm]'),null);
  assert.equal(p.all('.rail-toggle').length,1);
});

test('Watch requires a reason and saves the permanent send-back on the exact cut',async t=>{
  const c=await desk(t,{withDesk:true});
  const p=await page(t,c);
  await p.wait(()=>p.q('[data-room=watch]'));
  p.q('[data-room=watch]').click();
  const reject=p.q('[data-review-action=reject]');
  const field=p.q('[data-review] textarea');
  reject.click();
  assert.equal(p.doc.activeElement,field);
  field.value='Give the opening time to land.';
  reject.click();
  await p.wait(()=>p.text('[data-room-stamp]')==='Sent back');
  assert.match(p.text('[data-review] .cut-history'),/Give the opening time to land/);
  assert.equal(p.q('[data-review-action=approve]'),null);
  assert.equal(p.q('[data-review-action=undo]'),null);
});

test('voice take PCM survives restart, punches by sample, undoes and delivers exactly once without clearing the cut',async t=>{
  const home=fs.mkdtempSync(join(tmpdir(),'take-'));
  const requests=[];
  const receiver=async r=>{requests.push(r);return {...r,messageId:'take-receipt',deliveredAt:W0+2};};
  let c=await desk(t,{dir:home,withDesk:true,receiver});
  t.after(async()=>{await c.stop();fs.rmSync(home,{recursive:true,force:true});});
  const path='voice-takes/clip-one';
  const orig=fs.readFileSync(c.file);
  const uuid=()=>require('node:crypto').randomUUID();
  const packet=(data,start,revision)=>({hash:d.hash,take:uuid(),part:uuid(),start,revision,offset:0,audio:Buffer.from(Int16Array.from(data).buffer).toString('base64')});
  const send=async(op,data={},expected=200)=>{
    const r=await fetch(c.url+'/api/edit/'+path+'/'+op,{method:'POST',headers:{Origin:c.url,'Content-Type':'application/json'},
      body:JSON.stringify({revision:d.revision,hash:d.hash,...data})});
    const out=await r.json();
    assert.equal(r.status,expected,JSON.stringify(out));return out;
  };
  let d=await c.get(path);
  await c.post(path+'/chunk',{},403);
  const first=packet([600,700,800,900],0,0);
  d=await send('chunk',first);
  assert.equal(d.frames,4);
  await c.stop();
  c=await desk(t,{dir:home,withDesk:true,receiver});
  d=await c.get(path);
  assert.equal(d.frames,4);
  assert.equal((await send('chunk',first)).revision,d.revision);
  await send('delete',{confirm:true,revision:0},409);
  await send('delete',{},409);
  await send('chunk',packet([500],6,d.revision),409);
  const preview=async()=>{
    const r=await fetch(c.url+'/api/edit/'+path+'/preview?hash='+d.hash+'&rev='+d.revision);
    assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');
    const wav=Buffer.from(await r.arrayBuffer());
    assert.equal(wav.toString('ascii',0,4),'RIFF');
    assert.equal(wav.readUInt32LE(24),48000);
    return [...new Int16Array(wav.buffer,wav.byteOffset+44,(wav.length-44)/2)];
  };
  d=await send('chunk',packet([1200,1300],1,d.revision));
  assert.deepEqual(await preview(),[600,1200,1300,900]);
  d=await send('undo');
  assert.deepEqual(await preview(),[600,700,800,900]);
  d=await send('chunk',packet([1500],4,d.revision));
  d=await send('stop',{take:d.active});
  assert.deepEqual(await preview(),[600,700,800,900,1500]);
  const sent=await send('send');
  assert.equal(sent.deliveryStatus,'delivered');
  await send('send');
  assert.equal(requests.length,1);
  assert.match(requests[0].message,/voice_swap\.py/);
  const row=JSON.parse(fs.readFileSync(join(home,'edit-studio','lead-notes.jsonl'),'utf8').trim());
  assert.equal(row.messageId,'take-receipt');
  assert.equal(row.kind,'voice-take');
  const manifest=JSON.parse(fs.readFileSync(row.voiceTake.manifest));
  assert.equal(manifest.hash,d.hash);
  assert.equal(manifest.frames,5);
  assert.equal(fs.readFileSync(manifest.wav).readInt16LE(52),1500);
  await send('delete',{confirm:true},409);
  const box=await (await fetch(c.url+'/api/inbox?refresh=1')).json();
  assert.equal(box.items.find(i=>i.id==='motors.scene').cut.state,'awaiting_pickup');
  const blocked=await fetch(c.url+'/api/publish/check',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({platform:'youtube',channel:'motors',hash:d.hash,item:'motors.scene'})});
  assert.equal(blocked.status,409);
  assert.ok(orig.equals(fs.readFileSync(c.file)));
  await c.stop();
});

test('a discarded watch excludes the earlier desktop speech and includes words 29 seconds past the last frame',async t=>{
  let got;
  const c=await desk(t,{capture:async()=>got});
  const sessionId='tab-000001',projectId='clip-one';
  await c.watch(0,8);
  await c.post('autocapture/cancel',{sessionId,projectId,discard:true});
  c.state.now+=30000;
  await c.post('heartbeat',{sessionId,projectId,videoTimeSec:8,visible:true,playing:false,wallClockMs:c.state.now});
  got={windowStartMs:W0,windowEndMs:c.state.now,text:'Bad. The end card is too long.',segments:[
    {startWallMs:W0+500,endWallMs:W0+700,text:'Bad.'},
    {startWallMs:c.state.now-1000,endWallMs:c.state.now-10,text:'The end card is too long.'}]};
  const result=await c.post('autocapture/run',{sessionId,projectId});
  assert.equal(result.transcript,'The end card is too long.');
  assert.equal(result.applied,true);
});

test('5-min RIFF WAV yap survives dead Python, downloads exact bytes, and retries cleanly when transcriber returns', async (t) => {
  const home = fs.mkdtempSync(join(tmpdir(), 'yap-survive-'));
  const f = fixture();
  const makeWav = (samples = 8000) => {
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + samples * 2, 4); h.write('WAVEfmt ', 8);
    h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
    h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32);
    h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(samples * 2, 40);
    const body = Buffer.alloc(samples * 2);
    for (let i = 0; i < samples; i++) body.writeInt16LE(Math.round(Math.sin(i / 20) * 8000), i * 2);
    return Buffer.concat([h, body]);
  };
  const wav = makeWav(4000);

  // 1. Start with a broken Python binary -> transcription fails, but audio MUST be saved to disk FIRST.
  const cfg1 = loadConfig(home, '');
  cfg1.editProjects = f.projects;
  cfg1.tools.python = 'nonexistent-python-binary-for-test';
  const state = { now: W0 + 305000 };
  const s1 = createDesk(home, { config: cfg1, now: () => state.now, editPreview: false });
  s1.listen(0, '127.0.0.1');
  await once(s1, 'listening');
  const stopServer = async (srv) => {
    const closed = once(srv, 'close');
    srv.close();
    srv.closeAllConnections();
    await closed;
  };
  let activeServer = s1;
  t.after(async () => {
    await stopServer(activeServer);
    fs.rmSync(home, { recursive: true, force: true });
  });
  const url1 = 'http://127.0.0.1:' + s1.address().port;

  // Report live heartbeat so session is valid for a 300s (5-minute) yap window
  await fetch(url1 + '/api/edit/heartbeat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: 'tab-5min', projectId: 'clip-one', projectTitle: 'Clip One', videoTimeSec: 2, frame: 60, fps: FPS, playing: true, visible: true, wallClockMs: state.now }),
  });

  // Upload 300s RIFF WAV via JSON base64
  const upRes = await fetch(url1 + '/api/edit/voice/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      projectId: 'clip-one',
      sessionId: 'tab-5min',
      mode: 'auto',
      startWallMs: state.now - 300000,
      endWallMs: state.now,
      audio: wav.toString('base64'),
    }),
  });
  assert.equal(upRes.status, 200);
  const up = await upRes.json();
  assert.equal(up.saved, true);
  assert.equal(up.status, 'failed');
  assert.ok(up.captureId?.startsWith('cap-'));
  assert.match(up.error, /Python|transcribe|saved/i);

  // Saved file MUST exist on disk with exact bytes
  const savedFile = join(home, 'edit-studio', 'clip-one', 'captures', up.captureId + '.wav');
  assert.ok(fs.existsSync(savedFile), 'audio file was not saved to disk');
  assert.ok(fs.readFileSync(savedFile).equals(wav));

  // Download endpoint returns exact bytes with attachment header
  const dl = await fetch(url1 + up.downloadUrl);
  assert.equal(dl.status, 200);
  assert.match(dl.headers.get('content-disposition') ?? '', /attachment;/);
  assert.ok(Buffer.from(await dl.arrayBuffer()).equals(wav));

  // Project view lists savedCaptures and transcriber reports not ready
  const list = await (await fetch(url1 + '/api/edit/projects')).json();
  assert.equal(list.transcriber.ready, false);
  const view1 = await (await fetch(url1 + '/api/edit/projects/clip-one')).json();
  assert.equal(view1.savedCaptures.length, 1);
  assert.equal(view1.savedCaptures[0].id, up.captureId);

  // Raw binary audio/wav upload also persists cleanly
  const binRes = await fetch(
    url1 + '/api/edit/voice/upload?projectId=clip-one&sessionId=tab-5min&mode=click&startWallMs=' + (state.now - 300000) + '&endWallMs=' + state.now,
    { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wav },
  );
  assert.equal(binRes.status, 200);
  const bin = await binRes.json();
  assert.equal(bin.saved, true);
  assert.ok(fs.existsSync(join(home, 'edit-studio', 'clip-one', 'captures', bin.captureId + '.wav')));

  // Delete requires projectId ownership and confirm: true
  const noProj = await fetch(url1 + '/api/edit/voice/captures/' + bin.captureId + '/delete', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true }),
  });
  assert.equal(noProj.status, 400);
  const wrongProjDel = await fetch(url1 + '/api/edit/voice/captures/' + bin.captureId + '/delete', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true, projectId: 'other-video' }),
  });
  assert.equal(wrongProjDel.status, 403);
  const wrongProjAudio = await fetch(url1 + '/api/edit/voice/captures/' + bin.captureId + '/audio?projectId=other-video');
  assert.equal(wrongProjAudio.status, 403);
  const noConfirm = await fetch(url1 + '/api/edit/voice/captures/' + bin.captureId + '/delete', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId: 'clip-one' }),
  });
  assert.equal(noConfirm.status, 409);
  const delOk = await fetch(url1 + '/api/edit/voice/captures/' + bin.captureId + '/delete', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true, projectId: 'clip-one' }),
  });
  assert.equal(delOk.status, 200);
  assert.equal(fs.existsSync(join(home, 'edit-studio', 'clip-one', 'captures', bin.captureId + '.wav')), false);

  // 2. Restart server with working transcriber and retry the saved capture -> applies edit!
  await stopServer(s1);
  const cfg2 = loadConfig(home, '');
  cfg2.editProjects = f.projects;
  const s2 = createDesk(home, {
    config: cfg2,
    now: () => state.now + 60000,
    editPreview: false,
    editCapture: async ({ startWallMs, endWallMs, bytes }) => {
      assert.ok(bytes.equals(wav));
      return {
        windowStartMs: startWallMs,
        windowEndMs: endWallMs,
        segments: [{ startWallMs, endWallMs: startWallMs + 2000, text: 'Trim one second off the start.' }],
      };
    },
  });
  s2.listen(0, '127.0.0.1');
  await once(s2, 'listening');
  activeServer = s2;
  const url2 = 'http://127.0.0.1:' + s2.address().port;

  // Cross-project retry must be rejected
  const wrongProjRetry = await fetch(url2 + '/api/edit/voice/captures/' + up.captureId + '/retry', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId: 'other-video' }),
  });
  assert.equal(wrongProjRetry.status, 403);

  const retryRes = await fetch(url2 + '/api/edit/voice/captures/' + up.captureId + '/retry', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId: 'clip-one' }),
  });
  assert.equal(retryRes.status, 200);
  const retried = await retryRes.json();
  assert.equal(retried.applied, true);
  assert.equal(retried.transcript, 'Trim one second off the start.');
  assert.ok(retried.audioFile, 'P1-4: audioFile must be preserved after successful transcription');
  // P1-4: WAV remains retrievable after successful transcription via owning projectId
  const dlAfter = await fetch(url2 + retried.audioUrl);
  assert.equal(dlAfter.status, 200);
  assert.ok(Buffer.from(await dlAfter.arrayBuffer()).equals(wav));
  const savedMeta = JSON.parse(
    fs.readFileSync(join(home, 'edit-studio', 'clip-one', 'captures', up.captureId + '.meta.json'), 'utf8'),
  );
  assert.equal(savedMeta.audioFile, retried.audioFile);
  const view2 = await (await fetch(url2 + '/api/edit/projects/clip-one')).json();
  near(view2.durationSec, 7, 1e-6);
  assert.equal(view2.savedCaptures.length, 0);
});

test('P0-2 / P1-11: 10 simultaneous voice uploads across 2 projects retain 10/10 records and redactError never echoes raw stderr', async (t) => {
  const { redactError, classifyError, VOICE_ERRORS } = require('../server/voice-window.mjs');
  // P1-11: arbitrary stderr/secrets/paths never leak into client message
  const fakePath = drive('Secret', 'ClientFolder');
  const fakeTok = ['sk', 'demo', 'value', '999888777'].join('-');
  const leaky = 'RuntimeError: failed reading ' + fakePath + ' with ' + fakeTok;
  assert.equal(classifyError(new Error(leaky), leaky), 'transcription_failed');
  const redacted = redactError(new Error(leaky), leaky);
  assert.equal(redacted, VOICE_ERRORS.transcription_failed);
  assert.ok(!redacted.includes('Secret') && !redacted.includes(fakeTok) && !redacted.includes('RuntimeError'));
  assert.equal(classifyError({ code: 'ENOENT' }, ''), 'missing_python');
  assert.equal(classifyError(null, 'missing_model'), 'missing_model');
  assert.equal(classifyError(null, 'decode_failed'), 'decode_failed');

  // P0-2: 10 simultaneous POST /api/edit/voice/upload calls across 2 projects (5 pairs)
  const home = fs.mkdtempSync(join(tmpdir(), 'yap-concurrent-'));
  const f = fixture();
  const projects2 = join(home, 'projects2.mjs');
  fs.writeFileSync(
    projects2,
    `export async function read() { return [
      { id: 'clip-one', title: 'Clip One', file: ${JSON.stringify(f.file)} },
      { id: 'clip-two', title: 'Clip Two', file: ${JSON.stringify(f.file)} },
    ]; }`,
  );
  const cfg = loadConfig(home, '');
  cfg.editProjects = projects2;
  cfg.tools.python = 'nonexistent-python-binary-for-test';
  const server = createDesk(home, { config: cfg, now: () => W0 + 10000, editPreview: false });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const makeWav = (tag) => {
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + 64, 4); h.write('WAVEfmt ', 8);
    h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
    h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32);
    h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(64, 40);
    return Buffer.concat([h, Buffer.alloc(64, tag)]);
  };

  const uploads = Array.from({ length: 10 }, (_, idx) => {
    const projectId = idx % 2 === 0 ? 'clip-one' : 'clip-two';
    return fetch(base + '/api/edit/voice/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId,
        sessionId: 'sess-' + idx,
        mode: 'auto',
        startWallMs: W0 + 1000,
        endWallMs: W0 + 9000,
        audio: makeWav(idx + 1).toString('base64'),
      }),
    }).then((r) => r.json());
  });
  const results = await Promise.all(uploads);
  assert.equal(results.length, 10);
  assert.ok(results.every((r) => r.saved === true && r.captureId?.startsWith('cap-')));
  assert.equal(new Set(results.map((r) => r.captureId)).size, 10);

  // Every audio file exists on disk and all 10 remain indexed across fresh project views
  for (const r of results) {
    assert.ok(fs.existsSync(join(home, 'edit-studio', r.projectId, 'captures', r.captureId + '.wav')));
    assert.ok(fs.existsSync(join(home, 'edit-studio', r.projectId, 'captures', r.captureId + '.meta.json')));
  }
  const view1 = await (await fetch(base + '/api/edit/projects/clip-one')).json();
  const view2 = await (await fetch(base + '/api/edit/projects/clip-two')).json();
  assert.equal(view1.savedCaptures.length, 5);
  assert.equal(view2.savedCaptures.length, 5);
  const indexedIds = new Set([...view1.savedCaptures, ...view2.savedCaptures].map((c) => c.id));
  assert.equal(indexedIds.size, 10);
});

test('missing ffprobe returns 503 with clear FFmpeg install message instead of misleading 409', async (t) => {
  const home = fs.mkdtempSync(join(tmpdir(), 'edit-noffprobe-'));
  const cfg = loadConfig(home, '');
  cfg.editProjects = fixture().projects;
  cfg.tools.ffprobe = 'nonexistent-ffprobe-binary-for-test';
  const server = createDesk(home, { config: cfg, editPreview: false });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const url = 'http://127.0.0.1:' + server.address().port;
  const res = await fetch(url + '/api/edit/projects/clip-one');
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.match(body.error, /Install FFmpeg and ffprobe/i);
});

test('local voice-takes send without leadDelivery saves WAV cleanly without locking recorder or cut_events', async (t) => {
  const c = await desk(t, { withDesk: true }); // no receiver / leadDelivery
  const path = 'voice-takes/clip-one';
  const uuid = () => require('node:crypto').randomUUID();
  let d = await c.get(path);
  const sendOp = async (op, data = {}, expected = 200) => {
    const r = await fetch(c.url + '/api/edit/' + path + '/' + op, {
      method: 'POST',
      headers: { Origin: c.url, 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: d.revision, hash: d.hash, ...data }),
    });
    const out = await r.json();
    assert.equal(r.status, expected, JSON.stringify(out));
    return out;
  };
  const take = uuid();
  d = await sendOp('chunk', { take, part: uuid(), start: 0, offset: 0, audio: Buffer.from(Int16Array.from([800, 900, 1000, 1100]).buffer).toString('base64') });
  d = await sendOp('stop', { take });
  const res = await sendOp('send');
  assert.equal(res.deliveryStatus, 'local');
  assert.equal(res.savedLocal, true);
  assert.match(res.wavUrl, /download=1/);
  // Download WAV works with attachment header
  const dl = await fetch(c.url + res.wavUrl);
  assert.equal(dl.status, 200);
  assert.match(dl.headers.get('content-disposition') ?? '', /attachment;/);
  // cut_events MUST NOT be locked to working, and recorder MUST stay unlocked (no ticket)
  const states = await (await fetch(c.url + '/api/item-states')).json();
  assert.notEqual(states.items[0].state, 'working');
  assert.equal(states.items[0].state, 'cooking');
  const after = await c.get(path);
  assert.equal(after.ticket, undefined);
  // Recording another take still works!
  d = await sendOp('chunk', { take: uuid(), part: uuid(), start: 4, offset: 0, audio: Buffer.from(Int16Array.from([1200, 1300]).buffer).toString('base64') });
  assert.equal(d.frames, 6);
});

test('P1-5: route :projectId is authoritative on capture delete, retry, and audio (never overridden by body/query projectId)', async (t) => {
  const home = fs.mkdtempSync(join(tmpdir(), 'edit-p1-5-'));
  const f = fixture();
  const projectsFile = join(home, 'projects-p1-5.mjs');
  fs.writeFileSync(
    projectsFile,
    `export async function read() { return [
      { id: 'proj-3', title: 'Project 3', file: ${JSON.stringify(f.file)} },
      { id: 'proj-4', title: 'Project 4', file: ${JSON.stringify(f.file)} },
    ]; }`,
  );
  const cfg = loadConfig(home, '');
  cfg.editProjects = projectsFile;
  cfg.tools.python = 'nonexistent-python-binary-for-test';
  const server = createDesk(home, { config: cfg, now: () => W0 + 10000, editPreview: false });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const wav = (() => {
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + 64, 4); h.write('WAVEfmt ', 8);
    h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
    h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32);
    h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(64, 40);
    return Buffer.concat([h, Buffer.alloc(64, 7)]);
  })();

  // Create capture owned by proj-3
  const upRes = await fetch(base + '/api/edit/voice/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      projectId: 'proj-3',
      sessionId: 'sess-p1-5',
      mode: 'auto',
      startWallMs: W0 + 1000,
      endWallMs: W0 + 9000,
      audio: wav.toString('base64'),
    }),
  });
  assert.equal(upRes.status, 200);
  const up = await upRes.json();
  assert.equal(up.saved, true);
  const wavPath = join(home, 'edit-studio', 'proj-3', 'captures', up.captureId + '.wav');
  assert.equal(fs.existsSync(wavPath), true);

  // Cross-project delete via body.projectId override MUST return 403 and preserve WAV on disk
  const crossDel = await fetch(base + '/api/edit/projects/proj-4/captures/' + up.captureId + '/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId: 'proj-3', confirm: true }),
  });
  assert.equal(crossDel.status, 403);
  assert.equal(fs.existsSync(wavPath), true);

  // Cross-project retry & audio with mismatched body/query projectId MUST return 403
  const crossRetry = await fetch(base + '/api/edit/projects/proj-4/captures/' + up.captureId + '/retry', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId: 'proj-3' }),
  });
  assert.equal(crossRetry.status, 403);
  const crossAudio = await fetch(base + '/api/edit/projects/proj-4/captures/' + up.captureId + '/audio?projectId=proj-3');
  assert.equal(crossAudio.status, 403);

  // Same-route (proj-3) with mismatched body or query projectId (proj-4) MUST ALSO return 403
  const sameRouteDelBody = await fetch(base + '/api/edit/projects/proj-3/captures/' + up.captureId + '/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId: 'proj-4', confirm: true }),
  });
  assert.equal(sameRouteDelBody.status, 403);
  assert.equal(fs.existsSync(wavPath), true);

  const sameRouteDelQuery = await fetch(base + '/api/edit/projects/proj-3/captures/' + up.captureId + '/delete?projectId=proj-4', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm: true }),
  });
  assert.equal(sameRouteDelQuery.status, 403);
  assert.equal(fs.existsSync(wavPath), true);

  const sameRouteRetryBody = await fetch(base + '/api/edit/projects/proj-3/captures/' + up.captureId + '/retry', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId: 'proj-4' }),
  });
  assert.equal(sameRouteRetryBody.status, 403);

  const sameRouteRetryQuery = await fetch(base + '/api/edit/projects/proj-3/captures/' + up.captureId + '/retry?projectId=proj-4', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(sameRouteRetryQuery.status, 403);

  const sameRouteAudioQuery = await fetch(base + '/api/edit/projects/proj-3/captures/' + up.captureId + '/audio?projectId=proj-4');
  assert.equal(sameRouteAudioQuery.status, 403);

  // Legitimate owner route (proj-3) works cleanly
  const okAudio = await fetch(base + '/api/edit/projects/proj-3/captures/' + up.captureId + '/audio');
  assert.equal(okAudio.status, 200);
  assert.ok(Buffer.from(await okAudio.arrayBuffer()).equals(wav));
  const okDel = await fetch(base + '/api/edit/projects/proj-3/captures/' + up.captureId + '/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm: true }),
  });
  assert.equal(okDel.status, 200);
  assert.equal(fs.existsSync(wavPath), false);
});

test('Idempotent clientCaptureId upsert: beacon partial + complete send, out-of-order stale beacon, rejected retry, cross-project isolation, and malformed ID rejection', async (t) => {
  const home = fs.mkdtempSync(join(tmpdir(), 'edit-upsert-'));
  const f = fixture();
  const projectsFile = join(home, 'projects-upsert.mjs');
  fs.writeFileSync(
    projectsFile,
    `export async function read() { return [
      { id: 'proj-a', title: 'Project A', file: ${JSON.stringify(f.file)} },
      { id: 'proj-b', title: 'Project B', file: ${JSON.stringify(f.file)} },
    ]; }`,
  );
  const cfg = loadConfig(home, '');
  cfg.editProjects = projectsFile;
  const transcribedSizes = [];
  const server = createDesk(home, {
    config: cfg,
    now: () => W0 + 10000,
    editPreview: false,
    editCapture: async ({ startWallMs, endWallMs, bytes }) => {
      transcribedSizes.push(bytes.length);
      return {
        windowStartMs: startWallMs,
        windowEndMs: endWallMs,
        segments: [{ startWallMs, endWallMs: startWallMs + 1000, text: 'Trim one second off the start.' }],
      };
    },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + server.address().port;

  // Build a realistic 1,004-byte WAV (44 B RIFF header declaring 960 B data + 960 B PCM)
  // and its 804-byte partial prefix (44 B header + first 760 B PCM).
  const full1004 = (() => {
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + 960, 4); h.write('WAVEfmt ', 8);
    h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
    h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32);
    h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(960, 40);
    return Buffer.concat([h, Buffer.alloc(760, 0x11), Buffer.alloc(200, 0x22)]);
  })();
  const partial804 = full1004.subarray(0, 804);
  const wavFilesIn = (proj) => {
    const dir = join(home, 'edit-studio', proj, 'captures');
    return fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.wav')) : [];
  };

  // (0) Malformed clientCaptureId returns 400 cleanly
  const badIdRes = await fetch(base + '/api/edit/voice/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      projectId: 'proj-a',
      sessionId: 'sess-bad',
      mode: 'auto',
      startWallMs: W0 + 1000,
      endWallMs: W0 + 9000,
      clientCaptureId: '../evil-traversal',
      audio: full1004.toString('base64'),
    }),
  });
  assert.equal(badIdRes.status, 400);

  // (iii) Real HTTP beacon (804 B raw audio/wav partial=1) + complete send (1,004 B) -> EXACTLY 1 capture of 1,004 B
  const cid1 = 'cap_session_beacon_complete_01';
  const beaconRes1 = await fetch(
    base + '/api/edit/voice/upload?projectId=proj-a&sessionId=sess-1&mode=auto&startWallMs=' + (W0 + 1000) + '&endWallMs=' + (W0 + 9000) + '&clientCaptureId=' + cid1 + '&partial=1',
    { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: partial804 },
  );
  assert.equal(beaconRes1.status, 200);
  const b1 = await beaconRes1.json();
  assert.equal(b1.saved, true);
  assert.equal(b1.partial, true);
  assert.equal(b1.audioBytes, 804);
  // Partial upload must NOT run transcription prematurely
  assert.equal(transcribedSizes.length, 0);

  const finalRes1 = await fetch(base + '/api/edit/voice/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      projectId: 'proj-a',
      sessionId: 'sess-1',
      mode: 'auto',
      startWallMs: W0 + 1000,
      endWallMs: W0 + 9000,
      clientCaptureId: cid1,
      partial: false,
      audio: full1004.toString('base64'),
    }),
  });
  assert.equal(finalRes1.status, 200);
  const f1 = await finalRes1.json();
  assert.equal(f1.saved, true);
  assert.equal(f1.captureId, b1.captureId, 'final upload must replace partial capture in place');
  const projAWavs1 = wavFilesIn('proj-a');
  assert.equal(projAWavs1.length, 1);
  assert.ok(fs.readFileSync(join(home, 'edit-studio', 'proj-a', 'captures', projAWavs1[0])).equals(full1004));
  const viewA1 = await (await fetch(base + '/api/edit/projects/proj-a')).json();
  assert.equal(viewA1.savedCaptures.length, 1);
  assert.equal(viewA1.savedCaptures[0].id, b1.captureId);
  assert.equal(viewA1.savedCaptures[0].audioBytes, 1004);
  assert.equal(viewA1.savedCaptures[0].partial, false);

  // (iv) Out-of-order: complete 1,004 B arrives FIRST, then stale 804 B beacon arrives SECOND ->
  // 1,004 B capture stays untouched, returns 200, no duplicate created.
  const cid2 = 'cap_session_out_of_order_02';
  const finalFirst = await fetch(base + '/api/edit/voice/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      projectId: 'proj-a',
      sessionId: 'sess-2',
      mode: 'auto',
      startWallMs: W0 + 1000,
      endWallMs: W0 + 9000,
      clientCaptureId: cid2,
      partial: false,
      audio: full1004.toString('base64'),
    }),
  });
  assert.equal(finalFirst.status, 200);
  const ff2 = await finalFirst.json();
  assert.equal(ff2.saved, true);

  const staleBeacon = await fetch(
    base + '/api/edit/voice/upload?projectId=proj-a&sessionId=sess-2&mode=auto&startWallMs=' + (W0 + 1000) + '&endWallMs=' + (W0 + 9000) + '&clientCaptureId=' + cid2 + '&partial=1',
    { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: partial804 },
  );
  assert.equal(staleBeacon.status, 200);
  const sb2 = await staleBeacon.json();
  assert.equal(sb2.captureId, ff2.captureId);
  assert.equal(sb2.duplicate, true);
  assert.equal(sb2.audioBytes, 1004);
  // Still exactly 2 captures total in proj-a (cid1 and cid2), and cid2's file on disk is still 1,004 B
  assert.equal(wavFilesIn('proj-a').length, 2);
  assert.ok(fs.readFileSync(join(home, 'edit-studio', 'proj-a', 'captures', ff2.captureId + '.wav')).equals(full1004));

  // (ii-http) End-to-end dock + real HTTP server: 804 B partial succeeds, first 1,004 B send fails,
  // retryPendingFlushes succeeds -> leaves EXACTLY 1 indexed capture of 1,004 B for that session.
  const { JSDOM } = require('jsdom');
  const { voiceMarkup, createDock } = require('../studio/voice-dock.mjs');
  const win = new JSDOM(voiceMarkup, { url: base + '/edit' }).window;
  const prevWin = global.window;
  global.window = win;
  t.after(() => { win.close(); global.window = prevWin; });
  const recorders = [];
  win.navigator.mediaDevices = { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) };
  win.MediaRecorder = class {
    constructor() { this.state = 'inactive'; this.mimeType = 'audio/wav'; this.pendingTail = null; this._stopped = false; recorders.push(this); }
    start() { this.state = 'recording'; }
    requestData() {}
    stop() {
      if (this._stopped) return;
      this._stopped = true;
      this.state = 'inactive';
      setTimeout(() => {
        if (this.pendingTail) {
          const tail = this.pendingTail;
          this.pendingTail = null;
          this.ondataavailable?.({ data: new win.Blob([tail], { type: 'audio/wav' }) });
        }
        this.onstop?.();
      }, 25);
    }
  };
  let failFinalOnce = true;
  let capturedCid = null;
  let finalAttempts = 0;
  const dock = createDock({
    root: win.document.body.firstChild,
    desktop: false,
    projectId: 'proj-b',
    sessionId: 'sess-e2e-retry',
    now: () => W0 + 10000,
    send: async (path, body) => {
      capturedCid = body.clientCaptureId;
      if (!body.partial) {
        finalAttempts++;
        if (failFinalOnce) {
          failFinalOnce = false;
          throw new Error('503 temporary error');
        }
      }
      const res = await fetch(base + '/api/edit/' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      return res.json();
    },
    onMode() {}, duck() {}, status() {},
  });
  t.after(() => dock.destroy());
  dock.show(true);
  dock.modeTo('auto');
  await Promise.resolve();
  recorders[0].ondataavailable({ data: new win.Blob([partial804], { type: 'audio/wav' }) });
  recorders[0].pendingTail = full1004.subarray(804);
  win.dispatchEvent(new win.Event('pagehide'));
  for (let i = 0; i < 150 && !(finalAttempts === 1 && dock.pendingRetries().length === 1); i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(dock.pendingRetries().length, 1);
  assert.equal(dock.pendingRetries()[0].bytes, 1004);
  assert.equal(wavFilesIn('proj-b').length, 1);
  // Now retry succeeds -> upserts the single capture in place to 1,004 B
  await dock.retryPendingFlushes();
  assert.equal(dock.pendingRetries().length, 0);
  assert.equal(wavFilesIn('proj-b').length, 1);
  const projBFile = wavFilesIn('proj-b')[0];
  assert.ok(fs.readFileSync(join(home, 'edit-studio', 'proj-b', 'captures', projBFile)).equals(full1004));

  // (v) Cross-project isolation: proj-a and proj-b sending the EXACT same clientCaptureId
  // create 2 distinct captures with zero cross-project overwrite!
  const sharedCid = 'cap_shared_cross_project_05';
  const aBytes = full1004;
  const bBytes = Buffer.concat([full1004.subarray(0, 44), Buffer.alloc(960, 0x77)]);
  const resA = await fetch(base + '/api/edit/voice/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      projectId: 'proj-a',
      sessionId: 'sess-iso-a',
      mode: 'auto',
      startWallMs: W0 + 1000,
      endWallMs: W0 + 9000,
      clientCaptureId: sharedCid,
      partial: false,
      audio: aBytes.toString('base64'),
    }),
  });
  const resB = await fetch(base + '/api/edit/voice/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      projectId: 'proj-b',
      sessionId: 'sess-iso-b',
      mode: 'auto',
      startWallMs: W0 + 1000,
      endWallMs: W0 + 9000,
      clientCaptureId: sharedCid,
      partial: false,
      audio: bBytes.toString('base64'),
    }),
  });
  assert.equal(resA.status, 200);
  assert.equal(resB.status, 200);
  const outA = await resA.json();
  const outB = await resB.json();
  assert.notEqual(outA.captureId, outB.captureId);
  assert.ok(fs.readFileSync(join(home, 'edit-studio', 'proj-a', 'captures', outA.captureId + '.wav')).equals(aBytes));
  assert.ok(fs.readFileSync(join(home, 'edit-studio', 'proj-b', 'captures', outB.captureId + '.wav')).equals(bBytes));
});

test('P0-3b shipped transport (beacon fetch fallback + sendBeacon finalization): aborted fetch, HTTP 500, HTTP 200, and 0-extra-byte finalization against real HTTP server', async (t) => {
  const { JSDOM } = require('jsdom');
  const { voiceMarkup, createDock, createVoiceTransport } = require('../studio/voice-dock.mjs');
  const home = fs.mkdtempSync(join(tmpdir(), 'edit-transport-'));
  const f = fixture();
  const projectsFile = join(home, 'projects-transport.mjs');
  fs.writeFileSync(
    projectsFile,
    `export async function read() { return [
      { id: 'proj-a', title: 'Project A', file: ${JSON.stringify(f.file)} },
      { id: 'proj-b', title: 'Project B', file: ${JSON.stringify(f.file)} },
      { id: 'proj-c', title: 'Project C', file: ${JSON.stringify(f.file)} },
      { id: 'proj-d', title: 'Project D', file: ${JSON.stringify(f.file)} },
    ]; }`,
  );
  const cfg = loadConfig(home, '');
  cfg.editProjects = projectsFile;
  cfg.tools.python = 'nonexistent-python-binary-for-test';
  const server = createDesk(home, { config: cfg, now: () => W0 + 10000, editPreview: false });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const full1004 = (() => {
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + 960, 4); h.write('WAVEfmt ', 8);
    h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
    h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32);
    h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(960, 40);
    return Buffer.concat([h, Buffer.alloc(760, 0x31), Buffer.alloc(200, 0x32)]);
  })();
  const partial804 = full1004.subarray(0, 804);
  const tail200 = full1004.subarray(804);
  const wavFilesIn = (proj) => {
    const dir = join(home, 'edit-studio', proj, 'captures');
    return fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.wav')) : [];
  };
  const readJsdomBlob = (win, blob) => new Promise((resolve, reject) => {
    const fr = new win.FileReader();
    fr.onload = () => resolve(Buffer.from(String(fr.result || '').split(',')[1] || '', 'base64'));
    fr.onerror = reject;
    fr.readAsDataURL(blob);
  });
  const wait = async (ok, ms = 2500) => {
    for (let i = 0; i < ms / 10 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(ok(), String(ok));
  };

  async function mountShippedDock({ projectId, sendBeaconFn, fetchOverride }) {
    const win = new JSDOM(voiceMarkup, { url: base + '/edit' }).window;
    const prevWin = global.window;
    global.window = win;
    t.after(() => { win.close(); global.window = prevWin; });
    if (sendBeaconFn) Object.defineProperty(win.navigator, 'sendBeacon', { configurable: true, value: sendBeaconFn });
    const recorders = [];
    win.navigator.mediaDevices = { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) };
    win.MediaRecorder = class {
      constructor() { this.state = 'inactive'; this.mimeType = 'audio/wav'; this.pendingTail = null; this._stopped = false; recorders.push(this); }
      start() { this.state = 'recording'; }
      requestData() {}
      stop() {
        if (this._stopped) return;
        this._stopped = true;
        this.state = 'inactive';
        setTimeout(() => {
          if (this.pendingTail) {
            const tail = this.pendingTail;
            this.pendingTail = null;
            this.ondataavailable?.({ data: new win.Blob([tail], { type: 'audio/wav' }) });
          }
          this.onstop?.();
        }, 25);
      }
    };
    const realFetch = async (url, init = {}) => {
      let body = init.body;
      if (body && typeof body === 'object' && !Buffer.isBuffer(body) && !(body instanceof Uint8Array) && typeof body.size === 'number') {
        body = await readJsdomBlob(win, body);
      }
      if (fetchOverride) {
        const intercepted = await fetchOverride(url, { ...init, body });
        if (intercepted !== undefined) return intercepted;
      }
      return fetch(new URL(url, base), { ...init, body });
    };
    const api = async (path, init) => {
      const r = await realFetch('/api/' + path, init);
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
      return data;
    };
    const transport = createVoiceTransport({ api, refresh: async () => {}, hash: null, win, fetchImpl: realFetch });
    const dock = createDock({
      root: win.document.body.firstChild,
      desktop: false,
      projectId,
      sessionId: 'sess-' + projectId,
      now: () => W0 + 10000,
      ...transport,
      onMode() {}, duck() {}, status() {},
    });
    t.after(() => dock.destroy());
    dock.show(true);
    dock.modeTo('auto');
    await Promise.resolve();
    return { win, dock, recorders };
  }

  // (a) sendBeacon returns false -> 804 B partial fetch returns 200, 1,004 B final fetch aborts ->
  // pendingRetries holds 1,004 B, hasPendingAudio() === true -> online recovers to 1 indexed WAV of 1,004 B.
  {
    let abortNextFinal = true;
    let finalFetchHits = 0;
    let partialDone = false;
    const { win, dock, recorders } = await mountShippedDock({
      projectId: 'proj-a',
      sendBeaconFn: () => false,
      fetchOverride: async (url, init) => {
        if (url.includes('/api/edit/voice/upload') && url.includes('partial=1')) {
          const r = await fetch(new URL(url, base), init);
          assert.equal(r.status, 200);
          partialDone = true;
          return r;
        }
        if (url.includes('/api/edit/voice/upload') && !url.includes('partial=1')) {
          finalFetchHits++;
          if (abortNextFinal) {
            abortNextFinal = false;
            throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
          }
        }
        return undefined;
      },
    });
    recorders[0].ondataavailable({ data: new win.Blob([partial804], { type: 'audio/wav' }) });
    recorders[0].pendingTail = tail200;
    win.dispatchEvent(new win.Event('pagehide'));
    await wait(() => partialDone && finalFetchHits === 1 && dock.pendingRetries().length === 1);
    assert.equal(dock.hasPendingAudio(), true);
    assert.equal(dock.pendingRetries()[0].bytes, 1004);
    assert.equal(wavFilesIn('proj-a').length, 1);

    win.dispatchEvent(new win.Event('online'));
    await wait(() => dock.pendingRetries().length === 0);
    assert.equal(dock.hasPendingAudio(), false);
    assert.equal(wavFilesIn('proj-a').length, 1);
    const saved = wavFilesIn('proj-a')[0];
    assert.ok(fs.readFileSync(join(home, 'edit-studio', 'proj-a', 'captures', saved)).equals(full1004));
  }

  // (b) sendBeacon absent -> 804 B partial fetch returns 200, 1,004 B final fetch returns HTTP 500 ->
  // held in pendingRetries, retryPendingFlushes() recovers to 1 indexed WAV of 1,004 B.
  {
    let fail500Once = true;
    let finalFetchHits = 0;
    let partialDone = false;
    const { win, dock, recorders } = await mountShippedDock({
      projectId: 'proj-b',
      sendBeaconFn: null,
      fetchOverride: async (url, init) => {
        if (url.includes('/api/edit/voice/upload') && url.includes('partial=1')) {
          const r = await fetch(new URL(url, base), init);
          assert.equal(r.status, 200);
          partialDone = true;
          return r;
        }
        if (url.includes('/api/edit/voice/upload') && !url.includes('partial=1')) {
          finalFetchHits++;
          if (fail500Once) {
            fail500Once = false;
            return new Response(JSON.stringify({ error: 'Temporary outage' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
          }
        }
        return undefined;
      },
    });
    recorders[0].ondataavailable({ data: new win.Blob([partial804], { type: 'audio/wav' }) });
    recorders[0].pendingTail = tail200;
    win.dispatchEvent(new win.Event('pagehide'));
    await wait(() => partialDone && finalFetchHits === 1 && dock.pendingRetries().length === 1);
    assert.equal(dock.hasPendingAudio(), true);
    assert.equal(dock.pendingRetries()[0].bytes, 1004);
    assert.equal(wavFilesIn('proj-b').length, 1);

    await dock.retryPendingFlushes();
    assert.equal(dock.pendingRetries().length, 0);
    assert.equal(dock.hasPendingAudio(), false);
    assert.equal(wavFilesIn('proj-b').length, 1);
    const saved = wavFilesIn('proj-b')[0];
    assert.ok(fs.readFileSync(join(home, 'edit-studio', 'proj-b', 'captures', saved)).equals(full1004));
  }

  // (c) sendBeacon returns false, fetch returns 200 -> pendingRetries empty, hasPendingAudio() === false, 1 WAV of 1,004 B.
  {
    const { win, dock, recorders } = await mountShippedDock({
      projectId: 'proj-c',
      sendBeaconFn: () => false,
    });
    recorders[0].ondataavailable({ data: new win.Blob([partial804], { type: 'audio/wav' }) });
    recorders[0].pendingTail = tail200;
    win.dispatchEvent(new win.Event('pagehide'));
    await wait(() => {
      const files = wavFilesIn('proj-c');
      return files.length === 1 && fs.statSync(join(home, 'edit-studio', 'proj-c', 'captures', files[0])).size === 1004 && !dock.hasPendingAudio();
    });
    assert.equal(dock.pendingRetries().length, 0);
    assert.equal(dock.hasPendingAudio(), false);
    const saved = wavFilesIn('proj-c')[0];
    assert.ok(fs.readFileSync(join(home, 'edit-studio', 'proj-c', 'captures', saved)).equals(full1004));
  }

  // (d) sendBeacon returns true for 804 B partial=1 and onstop fires with 0 extra bytes ->
  // partial: false finalization STILL runs so the capture is finalized (not stuck partial).
  {
    const beaconPosts = [];
    const { win, recorders } = await mountShippedDock({
      projectId: 'proj-d',
      sendBeaconFn: (url, blob) => {
        const p = (async () => {
          const bytes = await readJsdomBlob(win, blob);
          const res = await fetch(new URL(url, base), {
            method: 'POST',
            headers: { 'Content-Type': 'audio/wav' },
            body: bytes,
          });
          return { url, status: res.status, body: await res.json() };
        })();
        beaconPosts.push(p);
        return true;
      },
    });
    recorders[0].ondataavailable({ data: new win.Blob([partial804], { type: 'audio/wav' }) });
    // No pendingTail -> onstop fires with 0 extra bytes
    win.dispatchEvent(new win.Event('pagehide'));
    await wait(() => beaconPosts.length === 2);
    const results = await Promise.all(beaconPosts);
    assert.match(results[0].url, /partial=1/);
    assert.doesNotMatch(results[1].url, /partial=1/);
    assert.equal(results[1].body.captureId, results[0].body.captureId);
    const viewD = await (await fetch(base + '/api/edit/projects/proj-d')).json();
    assert.equal(viewD.savedCaptures.length, 1);
    assert.equal(viewD.savedCaptures[0].partial, false);
    assert.equal(viewD.savedCaptures[0].audioBytes, 804);
  }
});

test('edit keeps all 400 characters, waits for pickup and binds a pause to the exact note',async t=>{
  const requests=[];
  const c=await desk(t,{withDesk:true,receiver:async req=>{
    requests.push(req);
    return {...req,messageId:'test-message',deliveredAt:W0};
  }});
  const text='We need a new capture of the menu at 0:02 with '.padEnd(399,'x')+'.';
  await c.post('yap',{...leadInput,text});
  await settled(c,'delivered');
  const read=async()=> (await (await fetch(c.url+'/api/item-states')).json()).items[0];
  const row=await read();
  assert.equal(row.reason,text);
  assert.equal(row.state,'awaiting_pickup');
  assert.match(requests[0].message,/cut-status\.mjs/);
  const {clientRequestId,itemId,sha256}=row;
  const post=(path,values,origin=c.url)=>fetch(c.url+'/api/'+path,{method:'POST',
    headers:{origin,'Content-Type':'application/json'},body:JSON.stringify({clientRequestId,itemId,sha256,...values})});
  for (const path of ['cut-status','cut-ping'])
    assert.equal((await post(path,{},'https://other.invalid')).status,403);
  assert.equal((await post('cut-status',{state:'working',activeWorker:' '})).status,422);
  assert.equal((await post('cut-status',{state:'paused'})).status,422);
  assert.equal((await post('cut-status',{state:'paused',reason:'Need a new recording.'})).status,200);
  assert.equal((await read()).reason,'Need a new recording.');
  assert.equal((await post('cut-ping',{})).status,409);
  assert.equal((await post('cut-status',{state:'ready'})).status,200);
  assert.equal((await read()).state,'done');
  assert.equal((await read()).blocked,true);
  assert.equal(requests.length,1);
});

// The smallest recording the upload route accepts as real audio.
function tinyWav() {
  const h = Buffer.alloc(44 + 3200);
  h.write('RIFF', 0); h.writeUInt32LE(36 + 3200, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(3200, 40);
  return h.toString('base64');
}
const TRIM = 'Trim one second off the start.';
const hearTrim = async ({ startWallMs, endWallMs }) => ({ windowStartMs: startWallMs, windowEndMs: endWallMs, segments: [{ startWallMs, endWallMs: startWallMs + 1000, text: TRIM }] });
// No open tab reported in, so the recording is saved and waits for Retry.
const saveOnly = async (c) => {
  c.state.now = W0 + 60000;
  const up = await c.post('voice/upload', { projectId: 'clip-one', sessionId: 'tab-gone', mode: 'click', startWallMs: W0 + 50000, endWallMs: W0 + 60000, audio: tinyWav() });
  assert.deepEqual([up.saved, up.applied, up.reason], [true, false, 'session_expired']);
  return 'voice/captures/' + up.captureId + '/retry';
};
const cutState = async (c) => {
  const view = await c.get('projects/clip-one');
  return [view.durationSec, view.timeline.markers.length, view.savedCaptures.length];
};

test('retrying saved audio applies its edit once, on a double click, a later click and after a restart', async (t) => {
  const home = fs.mkdtempSync(join(tmpdir(), 'retry-once-'));
  let heard = 0;
  const capture = async (got) => { heard++; return hearTrim(got); };
  const c = await desk(t, { capture, dir: home });
  let next;
  t.after(async () => {
    await c.stop();
    await next?.stop();
    fs.rmSync(home, { recursive: true, force: true });
  });
  const retry = await saveOnly(c);
  assert.deepEqual(await cutState(c), [8, 0, 1]);
  const both = await Promise.all([c.post(retry, { projectId: 'clip-one' }), c.post(retry, { projectId: 'clip-one' })]);
  assert.deepEqual(both.map((r) => [r.applied, r.transcript]), [[true, TRIM], [true, TRIM]]);
  assert.equal(both[0].jobId, both[1].jobId, 'both clicks report the same job');
  assert.deepEqual(await cutState(c), [7, 1, 0]);
  const later = await c.post(retry, { projectId: 'clip-one' });
  assert.deepEqual([later.ok, later.duplicate, later.applied, later.transcript], [true, true, true, TRIM]);
  // Sharing an attempt never skips the ownership check.
  await c.post(retry, { projectId: 'other-video' }, 403);
  await c.stop();
  next = await desk(t, { capture, dir: home });
  next.state.now = W0 + 120000;
  assert.equal((await next.post(retry, { projectId: 'clip-one' })).duplicate, true);
  assert.deepEqual(await cutState(next), [7, 1, 0]);
  assert.equal(heard, 1);
});

test('a retry whose edit is still being worked out is not started a second time', async (t) => {
  let release, asked = 0;
  const gate = new Promise((resolve) => (release = resolve));
  t.after(() => release());
  const interpreter = async () => {
    asked++;
    await gate;
    return { notes: [{ lines: [1], atSec: 0, title: 'Take one second off the start', heard: '', ops: [{ ...nulls, op: 'trim_start', sec: 1 }], lead: '' }] };
  };
  const c = await desk(t, { capture: hearTrim, interpreter, respondMs: 40 });
  const retry = await saveOnly(c);
  const first = await c.post(retry, { projectId: 'clip-one' });
  assert.equal(first.pending, true, 'the first click was answered before the edit landed');
  const second = await c.post(retry, { projectId: 'clip-one' });
  assert.deepEqual([second.pending, second.jobId], [true, first.jobId]);
  // The other Retry button reads the same saved words.
  const other = await c.post('autocapture/retry', { projectId: 'clip-one' });
  assert.equal(other.jobId, first.jobId);
  release();
  for (let n = 0; n < 300 && (await c.get('projects/clip-one')).job.state !== 'done'; n++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(await cutState(c), [7, 1, 0]);
  assert.equal((await c.post(retry, { projectId: 'clip-one' })).duplicate, true);
  assert.deepEqual(await cutState(c), [7, 1, 0]);
  assert.equal(asked, 1);
});

test('retrying audio that was partly applied only finishes the words that were left', async (t) => {
  const vague = 'cut to motion. We should never do that. It feels sloppy and unhuman.';
  let busy = true;
  const prompts = [];
  const interpreter = async (prompt) => {
    prompts.push(prompt);
    if (busy) throw Object.assign(Error('The model took longer than 15 s.'), { busy: true });
    const trim = JSON.stringify(prompt).includes('Trim one second');
    return { notes: [{ lines: [1], atSec: 2, title: 'Tighten the middle', heard: '', ops: [], lead: 'Tighten the middle.' },
      ...(trim ? [{ lines: [2], atSec: 0, title: 'Trim the start', heard: '', ops: [{ ...nulls, op: 'trim_start', sec: 1 }], lead: '' }] : [])] };
  };
  const capture = async ({ startWallMs, endWallMs }) => ({ windowStartMs: startWallMs, windowEndMs: endWallMs,
    segments: [{ startWallMs: W0 + 2000, endWallMs: W0 + 2500, text: vague }, { startWallMs: W0 + 6000, endWallMs: W0 + 6500, text: TRIM }] });
  const c = await desk(t, { capture, interpreter });
  await c.watch(0, 7);
  const up = await c.post('voice/upload', { projectId: 'clip-one', sessionId: 'tab-000001', mode: 'click', startWallMs: W0 + 500, endWallMs: c.state.now, audio: tinyWav() });
  assert.deepEqual([up.applied, up.modelBusy, up.waitingText], [true, 'The model took longer than 15 s.', vague]);
  assert.deepEqual(await cutState(c), [7, 1, 1]);
  busy = false;
  const retry = 'voice/captures/' + up.captureId + '/retry';
  const done = await c.post(retry, { projectId: 'clip-one' });
  assert.deepEqual([done.transcript, done.itemCount, done.items[0].intent], [vague, 1, 'Tighten the middle']);
  assert.equal(JSON.stringify(prompts.at(-1)).includes('Trim one second'), false);
  assert.deepEqual(await cutState(c), [7, 2, 0]);
  assert.equal((await c.post(retry, { projectId: 'clip-one' })).duplicate, true);
  assert.deepEqual(await cutState(c), [7, 2, 0]);
});
