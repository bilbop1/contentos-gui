import { replaceState } from './replace-state.mjs';
import {
  BROWSER_WINDOW_MS,
  MAX_BASE64_CHARS,
  MAX_UPLOAD_BYTES,
  detectAudioFormat,
  probeTranscriber,
  transcribeAudio,
  voiceWindow,
} from './voice-window.mjs';
import { previewWords } from './preview-words.mjs';
import { micFeed } from './mic.mjs';
import { execFile } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs';
import {voiceTakes} from './voice-takes.mjs';
import { deliveryState, leadOutbox, prepare, receipt } from './lead-delivery.mjs';
import { readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import { createHash, randomUUID } from 'node:crypto';
import { checksum } from './media.mjs';

const fingerprint = timeline => createHash('sha256').update(JSON.stringify(timeline)).digest('hex');
import { requireValue } from './model.mjs';
import { ffmpeg as queued } from './video.mjs';
import { Flag, apply, probeFor } from './edit-ops.mjs';
import { dialogueGuard, accept, askCli, brief as briefing, cluster, hear, planByRules, watchSpan } from './edit-brain.mjs';
import { plain } from './blockers.mjs';
import { RAMP, clock, duration, fresh, layout, snap, toSource, toTimeline } from '../studio/timeline.mjs';

// Live edit studio. A browser tab on /edit reports where its playhead is four times a second.
// Speech captured while that tab was on screen is lined up against those reports, split into
// separate notes, and each note is applied to a small timeline file. The source video is only
// ever read. Everything the studio writes lives in its own folder under the data directory.
const run = promisify(execFile);
const RING_MS = 5 * 60 * 1000;
const FRESH_MS = 5000;
const RECENT_MS = 30000;
const slug = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const CLIENT_CAPTURE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const WAITING = { trimStart: 'Trim the start', trimEnd: 'Trim the end', cut: 'Cut frames', slide: 'Move a cut', ease: 'Ease a camera move', punch: 'Punch in', unzoom: 'Remove a zoom', caption: 'Fix a caption', audio: 'Fix the audio', endcard: 'Fix the end card', hold: 'Hold the picture still', footage: 'Needs new footage' };

// A source is too heavy to scrub when a second of it is this big, or its keyframes are this far apart.
const HEAVY_MBPS = 12;
const HEAVY_KEY_GAP_SEC = 1.2;
const mediaTypes = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm' };

// Hold the whole recording for a decision if nine consecutive words match the
// local script. Never discard a real comment mixed in with speaker audio.
export function playbackMatch(text, script) {
  const words = s => s.toLowerCase().replace(/['’]/g, '').match(/[\p{L}\p{N}]+/gu) ?? [];
  const runs = s => {
    const w = words(s), set = new Set();
    for (let i = 0; i + 9 <= w.length; i++) set.add(w.slice(i, i + 9).join(' '));
    return set;
  };
  const known = runs(script);
  return [...runs(text)].some(line => known.has(line));
}

export function editStudio({ config, dir, now = Date.now, observe, receiveLead, capture, shelf, onUpstream, interpreter, respondWithinMs = 10000, preview = true, brain = null }) {
  const home = join(dir, 'edit-studio');
  mkdirSync(home, { recursive: true });
  const tools = config.tools;
  const sessions = new Map(); // sessionId -> { samples: [], project }
  const clients = new Set();
  const mic = micFeed(config);
  const words = process.platform === 'win32' && mic.current ? previewWords({now}) : null;
  const meters = new Set();
  const probes = new Map(); // file|size|mtime -> media facts
  const exporting = new Map(); // projectId -> { startedAt }
  const running = new Map(); // projectId -> the job being worked on right now
  let listed = null,
    listedAt = 0,
    chain = Promise.resolve();

  // ---------- projects ----------
  async function facts(file) {
    const st = await stat(file).catch(() => null);
    if (!st?.isFile() || !st.size) return null;
    const key = file + '|' + st.size + '|' + st.mtimeMs;
    if (!probes.has(key)) {
      try {
        const ask = (more) => run(tools.ffprobe, ['-v', 'error', '-select_streams', 'v:0', ...more, '-show_entries', 'stream=width,height,r_frame_rate,nb_frames,nb_read_packets:format=duration,bit_rate', '-of', 'json', file], { windowsHide: true, timeout: 60000 }).then((r) => JSON.parse(r.stdout));
        let { streams = [], format = {} } = await ask([]);
        if (!Number(streams[0]?.nb_frames)) ({ streams = [], format = {} } = await ask(['-count_packets']));
        const s = streams[0] ?? {};
        const [a, b] = String(s.r_frame_rate ?? '0/1').split('/').map(Number);
        const fps = b ? a / b : 0;
        const frames = Number(s.nb_frames) || Number(s.nb_read_packets) || Math.round(Number(format.duration) * fps);
        if (!(fps > 0) || !(frames > 0)) throw Error('unreadable');
        const audioCodec = await run(tools.ffprobe, ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', file], { windowsHide: true, timeout: 30000 }).then((r) => r.stdout.trim().split(/\s+/)[0] || null, () => null);
        const seconds = Number(format.duration) || frames / fps;
        probes.set(key, { fps, frames, width: s.width, height: s.height, audio: !!audioCodec, audioCodec, mbps: Number(format.bit_rate) > 0 ? Number(format.bit_rate) / 1e6 : (st.size * 8) / 1e6 / seconds, sourceKey: st.size + '-' + Math.round(st.mtimeMs) });
      } catch (err) {
        probes.set(key, err?.code === 'ENOENT' ? { missingTool: true } : null);
      }
    }
    return probes.get(key);
  }
  async function projects(refresh=false) {
    const active = shelf ? await shelf.items(refresh) : [];
    if (listed && now() - listedAt < 4000 && listed.every(p=>!p.hash ||
        active.some(i=>i.id===p.item && i.hash===p.hash)) &&
        active.every(i=>i.kind!=='video' || listed.some(p=>p.item===i.id))) return listed;
    let raw = [];
    if (config.editProjects) {
      try {
        raw = await (await import(pathToFileURL(config.editProjects).href)).read();
      } catch {
        raw = [];
      }
    }
    const out = [];
    for (const p of Array.isArray(raw) ? raw : []) {
      if (!p || !slug.test(p.id ?? '') || typeof p.file !== 'string' || out.some((x) => x.id === p.id)) continue;
      // A linked setup entry may name an older file. Resolve the active
      // bytes first and drop stale script and marker links on replacement.
      if (p.item && shelf && (existsSync(config.artifacts ?? '') || config.watchFolders?.length || shelf.registered?.(p.item)) && !active.some(i=>i.id===p.item)) continue;
      const media = await facts(p.file);
      out.push({ id: p.id, title: String(p.title ?? p.id).slice(0, 120), group: p.group ? String(p.group).slice(0, 80) : undefined, item: typeof p.item === 'string' ? p.item : undefined, file: p.file, scriptFile: typeof p.scriptFile === 'string' ? p.scriptFile : null, markerFile: typeof p.markerFile === 'string' ? p.markerFile : null, endcardSec: Number(p.endcardSec) || undefined, media });
    }
    // Every video on the desk can be opened here too. Its timeline is made the first time it is opened.
    for (const it of active) {
      const id = it.projectId && !out.some(x => x.id === it.projectId) ? it.projectId : 'item-' + it.id;
      if (it.kind !== 'video' || !slug.test(id)) continue;
      const existing = out.find(x=>x.item === it.id);
      const found = await shelf.file(it.hash).catch(() => null);
      if (existing) {
        if (!found?.file) { out.splice(out.indexOf(existing),1); continue; }
        if (existing.file !== found.file) Object.assign(existing,{file:found.file,media:await facts(found.file),
          title:it.title,scriptFile:null,markerFile:null,endcardSec:undefined});
        existing.hash = it.hash;
        existing.master = it.master;
        continue;
      }
      if (out.some(x=>x.id === id)) continue;
      if (!found?.file || out.some((x) => x.file === found.file)) continue;
      out.push({ id, title: String(it.title ?? it.id).slice(0, 120), group: it.lane ? String(it.lane).slice(0, 80) : undefined, item: it.id, hash:it.hash, master:it.master, file: found.file, media: await facts(found.file), desk: true });
    }
    listed = out;
    listedAt = now();
    return out;
  }
  async function project(id, refresh = false) {
    requireValue(slug.test(id ?? ''), 'No such video.', 404);
    const all = await projects(refresh);
    // A desk card links by its own id. If that video is also one of the set-up ones, they are the same project.
    const p = all.find((x) => x.id === id) ?? all.find((x) => id.startsWith('item-') && x.item === id.slice(5));
    requireValue(p, 'No such video.', 404);
    requireValue(!p.media?.missingTool, 'Install FFmpeg and ffprobe to open videos in Edit.', 503);
    requireValue(p.media, "That video file is missing or can't be read.", 409);
    return p;
  }
  const folder = (id) => {
    const d = join(home, id);
    mkdirSync(join(d, 'exports'), { recursive: true });
    return d;
  };
  const readJson = async (file, fallback) => {
    try {
      return JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
    } catch {
      return fallback;
    }
  };
  async function writeJson(file, data) {
    const temp = file + '.' + randomUUID() + '.part';
    await writeFile(temp, JSON.stringify(data, null, 1));
    await replaceState(temp, file);
  }
  // The timeline for a video. A new render of the source starts a fresh timeline, and the old
  // one is kept beside it under the name of the render it belonged to.
  async function timeline(p) {
    const file = join(folder(p.id), 'timeline.json');
    const tl = await readJson(file, null);
    if (tl && tl.sourceKey === p.media.sourceKey) return tl;
    if (tl) {
      await writeJson(join(folder(p.id), 'timeline.' + tl.sourceKey + '.json'), tl);
      await writeJson(join(folder(p.id), 'history.json'), { past: [], future: [] });
    }
    const made = fresh({ id: p.id, title: p.title, fps: p.media.fps, frames: p.media.frames, width: p.media.width, height: p.media.height, endcardSec: p.endcardSec, sourceKey: p.media.sourceKey });
    await writeJson(file, made);
    return made;
  }
  const history = (id) => readJson(join(folder(id), 'history.json'), { past: [], future: [] });

  // ---------- a lighter copy for the preview ----------
  // A big render with a keyframe every few seconds plays, but every jump (a scrub, a pin, a held
  // frame) has to decode its way there, and that is the lag. So a heavy source gets one lighter
  // copy with the same frames and a keyframe every fifth of a second, made once through the
  // queue and kept in the studio's own folder. The page plays the copy. Export never does.
  const copies = new Map(); // projectId -> { key, state: 'checking' | 'making' | 'ready' | 'none' | 'failed', work }
  const copyFile = (p) => join(folder(p.id), 'preview-' + p.media.sourceKey + '.mp4');
  async function keyGap(p) {
    try {
      const { stdout } = await run(tools.ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-skip_frame', 'nokey', '-show_entries', 'frame=pts_time', '-read_intervals', '%+12', '-of', 'csv=p=0', p.file], { windowsHide: true, timeout: 30000 });
      const keys = stdout.trim().split(/\r?\n/).map(Number.parseFloat).filter(Number.isFinite);
      const seen = Math.min(12, p.media.frames / p.media.fps);
      return keys.length < 2 ? seen : Math.max(...keys.slice(1).map((k, i) => k - keys[i]), seen - keys.at(-1));
    } catch {
      return 0;
    }
  }
  async function smooth(p) {
    if (!preview) return { state: 'none' };
    const key = p.media.sourceKey;
    const out = copyFile(p);
    if (existsSync(out)) return { state: 'ready', file: out };
    const known = copies.get(p.id);
    if (known?.key === key) return known;
    const job = { key, state: p.media.mbps > HEAVY_MBPS ? 'making' : 'checking' };
    copies.set(p.id, job);
    const temp = out.replace(/\.mp4$/, '.part.mp4');
    job.work = (async () => {
      try {
        const gap = p.media.mbps > HEAVY_MBPS ? null : await keyGap(p);
        if (gap != null && gap <= HEAVY_KEY_GAP_SEC) return void (job.state = 'none');
        if (job.state !== 'making') {
          job.state = 'making';
          send('preview_making', { projectId: p.id });
        }

        await queued(config, 'edit-preview-' + p.id.slice(0, 24), previewArgs(p.file, temp, { nvenc: config.queue.kind === 'contentos-sched', audioCodec: p.media.audioCodec, width: p.media.width, height: p.media.height, mbps: p.media.mbps }));
        // The copy is only used if it has exactly the frames the source has.
        const { stdout } = await run(tools.ffprobe, ['-v', 'error', '-count_packets', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', temp], { windowsHide: true, timeout: 60000 });
        if (Number(stdout.trim().split(/\s+/)[0]) !== p.media.frames) throw Error('frame count differs');
        if (copies.get(p.id) !== job || (await facts(p.file))?.sourceKey !== key) throw Error('Source changed');
        await rename(temp, out);
        for (const name of await readdir(folder(p.id)).catch(() => [])) if (/^preview-\d+-\d+\.mp4$/.test(name) && join(folder(p.id), name) !== out) await unlink(join(folder(p.id), name)).catch(() => {});
        job.state = 'ready';
        job.file = out;
        send('preview_ready', { projectId: p.id });
      } catch {
        await unlink(temp).catch(() => {});
        job.state = 'failed';
        send('preview_failed', { projectId: p.id });
      }
    })();
    return job;
  }
  const copyView = (c) => ({ state: c.state === 'checking' ? 'none' : c.state });
  async function commit(p, tl, before) {
    const h = await history(p.id);
    if (before) {
      h.past.push(before);
      h.past = h.past.slice(-60);
      h.future = [];
      await writeJson(join(folder(p.id), 'history.json'), h);
    }
    tl.rev = (before?.rev ?? tl.rev ?? 0) + (before ? 1 : 0);
    await writeJson(join(folder(p.id), 'timeline.json'), tl);
    send('timeline', { projectId: p.id, rev: tl.rev, durationSec: duration(tl) });
    return h;
  }
  async function step(id, direction) {
    const p = await project(id);
    const tl = await timeline(p);
    const h = await history(id);
    const from = direction === 'undo' ? h.past : h.future;
    requireValue(from.length, direction === 'undo' ? 'Nothing to undo.' : 'Nothing to redo.', 409);
    const next = from.pop();
    (direction === 'undo' ? h.future : h.past).push(tl);
    await writeJson(join(folder(id), 'history.json'), h);
    await writeJson(join(folder(id), 'timeline.json'), next);
    send('timeline', { projectId: id, rev: next.rev, durationSec: duration(next), why: direction });
    return view(p, next, h);
  }
  async function exportsOf(id) {
    const d = join(folder(id), 'exports');
    const rows = [];
    for (const name of (await readdir(d).catch(() => [])).filter((n) => /^[\w.-]+\.mp4$/.test(n) && !n.endsWith('.part.mp4'))) {
      const st = await stat(join(d, name)).catch(() => null);
      const meta = await readJson(join(d, name + '.json'), {});
      if (st) rows.push({ name, bytes: st.size, at: st.mtimeMs, durationSec: meta.durationSec, frames: meta.frames, path: join(d, name), url: '/api/edit/exports/' + id + '/' + name });
    }
    return rows.sort((a, b) => b.at - a.at).slice(0, 12);
  }
  // The last few jobs for a video, kept on disk so a tab left open (or reopened) finds them.
  const jobsFile = (id) => join(folder(id), 'jobs.json');
  async function saveJob(job) {
    const list = (await readJson(jobsFile(job.projectId), [])).filter((j) => j.jobId !== job.jobId);
    list.push(job);
    await writeJson(jobsFile(job.projectId), list.slice(-20));
  }
  async function lastJob(id) {
    if (running.has(id)) return running.get(id);
    const j = (await readJson(jobsFile(id), [])).at(-1);
    // A job that was still marked as running when the server stopped never finished.
    return j && j.state === 'running' ? { ...j, state: 'interrupted' } : (j ?? null);
  }
  const brief = (p) => {
    const m = p.media && !p.media.missingTool ? p.media : null;
    return { id: p.id, title: p.title, group: p.group, item: p.item, hash:p.hash, desk: !!p.desk, available: !!m, ...(p.media?.missingTool ? { missingTool: true } : {}), fps: m?.fps, width: m?.width, height: m?.height, sourceSec: m ? m.frames / m.fps : undefined };
  };
  // Fixes the channel's own pipeline already made, listed in a small file beside the video. They
  // show as pins next to the owner's own notes. Read only, cleaned like any outside text, and a
  // pin whose id is already on the timeline is not shown twice.
  async function pipelineMarks(p, tl) {
    const dir = dirname(p.file);
    const own = join(dir, basename(p.file, extname(p.file)) + '.fix-markers.json');
    const doc = (await readJson(own, null)) ?? (await readJson(join(dir, 'fix-markers.json'), null)) ?? (p.markerFile && await readJson(p.markerFile, null));
    if (!doc || !Array.isArray(doc.markers)) return [];
    // A shared file can say which video it is about. One about another video is not ours.
    const about = doc.video ?? doc.file;
    if (typeof about === 'string' && basename(about) !== basename(p.file)) return [];
    const version = /-v(\d+)$/i.exec(basename(p.file, extname(p.file)))?.[1];
    const pass = /^(?:pass[ -]?)?(\d+)$/i.exec(String(doc.pass))?.[1];
    if (version && pass && Number(version) !== Number(pass)) return [];
    const taken = new Set((tl.markers ?? []).map((m) => m.id));
    const out = [];
    for (const m of doc.markers.slice(0, 400)) {
      const id = typeof m?.id === 'string' || typeof m?.id === 'number' ? 'pipeline-' + String(m.id).replace(/[^\w.-]/g, '-').slice(0, 60) : null;
      if (!id || !Number.isFinite(m.t) || m.t < 0 || m.t >= p.media.frames / p.media.fps || taken.has(id) || taken.has(String(m.id))) continue;
      taken.add(id);
      out.push({ id, t: m.t, shotId: typeof m.shotId === 'string' ? m.shotId.slice(0, 60) : null, intent: plain(m.intent, 200) || 'Fixed by the pipeline', rawText: plain(m.rawText, 400) || undefined, kind: m.kind === 'upstream' ? 'upstream' : 'post', status: ['done', 'upstream_flagged', 'error'].includes(m.status) ? m.status : 'done', diffSummary: plain(m.diffSummary, 400) || undefined, pass: Number.isFinite(doc.pass) || typeof doc.pass === 'string' ? String(doc.pass).replace(/^pass[ -]*/i, '').slice(0, 20) : undefined, pipeline: true });
    }
    return out.sort((a, b) => a.t - b.t);
  }
  async function view(p, tl, h) {
    h ??= await history(p.id);
    const notes = (await outbox.rows()).filter(r => r.projectId === p.id);
    for (const m of tl.markers) {
      const note = notes.find(r => r.itemId === m.id);
      if (note) {
        delete m.sentAt;
        Object.assign(m, receipt(note), { status: 'upstream_flagged' });
      }
    }
    // A replacement render clears the pins. Keep its earlier handoffs visible
    // without attaching an outdated timecode to the new picture.
    const pinned = new Set(tl.markers.map(m => m.id));
    const earlierNotes = notes.filter(r => r.deliveryStatus === 'delivered' && !pinned.has(r.itemId))
      .reverse().map(r => ({ intent: r.ask, deliveryStatus: r.deliveryStatus, queued: r.queued }));
    const unsent = notes.filter(r => r.deliveryStatus !== 'delivered').map(r => ({ id: r.itemId, intent: r.ask, ...receipt(r) }));
    const held = await waiting(p.id);
    const savedCaptures = await savedAudioCaptures(p.id);
    const copy = copyView(await smooth(p));
    return { unsent, earlierNotes, project: { ...brief(p), media: '/api/edit/media/' + p.id + '?k=' + encodeURIComponent(p.media.sourceKey), preview: { ...copy, url: copy.state === 'ready' ? '/api/edit/media/' + p.id + '/preview?k=' + encodeURIComponent(p.media.sourceKey) : undefined } }, waitingNotes: held ? { id: held.id, at: held.at, text: held.text.slice(0, 600), reason: held.reason ?? null } : null, savedCaptures, pipelineMarkers: await pipelineMarks(p, tl), timeline: tl, durationSec: duration(tl), canUndo: h.past.length > 0, canRedo: h.future.length > 0, exports: await exportsOf(p.id), exporting: exporting.has(p.id), job: await lastJob(p.id) };
  }

  // ---------- who is watching what ----------
  function heartbeat(b) {
    requireValue(b && typeof b === 'object' && typeof b.sessionId === 'string' && /^[\w-]{6,80}$/.test(b.sessionId), 'Check the session.', 400);
    requireValue(slug.test(b.projectId ?? '') && Number.isFinite(b.videoTimeSec) && b.videoTimeSec >= 0, 'Check the playhead.', 400);
    const at = now();
    // The tab's own clock is used when it agrees with this machine's. A phone or laptop with a
    // drifting clock falls back to the time the report arrived.
    const wall = Number.isFinite(b.wallClockMs) && Math.abs(b.wallClockMs - at) <= 1500 ? b.wallClockMs : at;
    let s = sessions.get(b.sessionId);
    if (!s) sessions.set(b.sessionId, (s = { samples: [] }));
    const sample = { wall, projectId: b.projectId, title: typeof b.projectTitle === 'string' ? b.projectTitle.slice(0, 120) : '', t: b.videoTimeSec, frame: Number.isFinite(b.frame) ? b.frame : 0, fps: Number.isFinite(b.fps) ? b.fps : 0, shotId: typeof b.shotId === 'string' ? b.shotId.slice(0, 60) : null, playing: !!b.playing, lowForeground: b.lowForeground === true, visible: !!b.visible };
    if (s.samples.length && s.samples.at(-1).wall > wall) return { ok: true };
    s.samples.push(sample);
    while (s.samples.length && s.samples[0].wall < at - RING_MS) s.samples.shift();
    for (const [id, other] of sessions) if (other !== s && (other.samples.at(-1)?.wall ?? 0) < at - RING_MS) sessions.delete(id);
    return { ok: true };
  }
  // Milliseconds the editor was visibly on screen inside a window.
  function overlap(s, from, to) {
    let ms = 0;
    for (let i = 0; i < s.samples.length; i++) {
      const a = s.samples[i];
      if (!a.visible || a.wall > to) continue;
      const end = Math.min(s.samples[i + 1]?.wall ?? a.wall + 250, a.wall + 1000, to);
      const start = Math.max(a.wall, from);
      if (end > start) ms += end - start;
    }
    return ms;
  }
  function watching(windowStartMs, windowEndMs) {
    const at = now();
    let best = null;
    for (const [sessionId, s] of sessions) {
      const last = s.samples.at(-1);
      if (!last) continue;
      const age = at - last.wall;
      const live = last.visible && age < FRESH_MS;
      const from = Math.max(Number.isFinite(windowStartMs) ? windowStartMs : at, at - RING_MS);
      const to = Number.isFinite(windowEndMs) ? Math.min(windowEndMs, at) : at;
      const matched = Number.isFinite(windowStartMs) && Number.isFinite(windowEndMs) && to >= at - RECENT_MS ? overlap(s, Math.max(from, Math.min(to, at) - RING_MS), to) : 0;
      if (!live && !matched) continue;
      const row = { sessionId, s, last, age, matched, live };
      if (!best || row.matched > best.matched || (row.matched === best.matched && row.age < best.age)) best = row;
    }
    return best;
  }
  function active(query) {
    const ws = Number(query.get('windowStartMs')),
      we = Number(query.get('windowEndMs'));
    const m = watching(query.has('windowStartMs') ? ws : NaN, query.has('windowEndMs') ? we : NaN);
    if (!m) return { active: false };
    const l = m.last;
    return { active: true, sessionId: m.sessionId, projectId: l.projectId, projectTitle: l.title, videoTimeSec: l.t, frame: l.frame, fps: l.fps, shotId: l.shotId, lastHeartbeatAgeMs: Math.max(0, m.age), matchedOverlapMs: m.matched };
  }
  // Where the playhead was at a wall-clock moment, for one video.
  function playhead(s, ids, wall) {
    const rows = s.samples.filter((x) => ids.has(x.projectId));
    if (!rows.length) return null;
    let i = rows.findLastIndex((x) => x.wall <= wall);
    if (i < 0) return { t: rows[0].t, shotId: rows[0].shotId, exact: false };
    // Speech from a moment when the tab was hidden belongs to the last thing that was on screen.
    while (i > 0 && !rows[i].visible) i--;
    const a = rows[i];
    const gap = wall - a.wall;
    const moved = a.playing ? Math.min(gap, (rows[i + 1]?.wall ?? a.wall + 1000) - a.wall, 1000) / 1000 : 0;
    return { t: a.t + moved, shotId: a.shotId, exact: gap <= 1500 };
  }

  // ---------- looking at the real file ----------
  const quiet = ['-nostdin', '-hide_banner', '-threads', '1', '-filter_threads', '1', '-protocol_whitelist', 'file'];
  async function luma(file, fps, from, length) {
    const start = Math.max(0, Math.round(from * fps));
    const { stdout } = await run(tools.ffmpeg, [...quiet, '-loglevel', 'error', '-ss', (start / fps).toFixed(6), '-t', length.toFixed(3), '-i', file, '-an', '-vf', 'scale=96:-2,signalstats,metadata=mode=print:key=lavfi.signalstats.YAVG:file=-', '-f', 'null', '-'], { windowsHide: true, timeout: 60000, maxBuffer: 16 * 1024 ** 2 });
    return [...stdout.matchAll(/lavfi\.signalstats\.YAVG=([\d.]+)/g)].map((m, n) => ({ frame: start + n, y: Number(m[1]) }));
  }
  // Runs of bad frames. A flicker is taken whole: one or two good frames stranded between two
  // bad runs would only blink, so they go with it.
  const runsOf = (rows, test, most) => {
    const runs = [];
    for (let i = 0; i < rows.length; i++) {
      if (!test(rows, i)) continue;
      let j = i;
      while (j + 1 < rows.length && test(rows, j + 1)) j++;
      const last = runs.at(-1);
      if (last && rows[i].frame - last[1] <= 3) last[1] = rows[j].frame;
      else runs.push([rows[i].frame, rows[j].frame]);
      i = j;
    }
    return runs.filter(([a, b]) => b - a + 1 <= most);
  };
  const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0;
  async function measure(kind, p, tl, mark) {
    const fps = tl.fps,
      file = p.file;
    if (kind === 'black' || kind === 'flash') {
      const rows = await luma(file, fps, mark - 1.5, 3);
      const typical = median(rows.map((r) => r.y));
      // Black means black next to what surrounds it. A night scene is dark, not a fault.
      if (kind === 'black') return { runs: runsOf(rows, (r, i) => r[i].y <= 26 && r[i].y < typical * 0.5, Math.round(fps * 2)) };
      return { runs: runsOf(rows, (r, i) => r[i].y - typical > 45 && r[i].y > 150, 8) };
    }
    if (kind === 'silenceHead' || kind === 'silenceTail') {
      const rows = layout(tl);
      const head = kind === 'silenceHead';
      const clip = head ? rows[0] : rows.at(-1);
      // Listen across clips that play straight into each other, up to ten seconds.
      const order = head ? rows : [...rows].reverse();
      let reach = clip.out - clip.in;
      for (let i = 1; i < order.length; i++) {
        const touching = Math.abs(head ? order[i].in - order[i - 1].out : order[i - 1].in - order[i].out) < 0.5 / fps;
        if (!touching || order[head ? i - 1 : i].hold) break;
        reach += order[i].out - order[i].in;
      }
      const length = Math.min(10, reach);
      if (!p.media.audio) return { sec: 0 };
      const from = head ? clip.in : clip.out - length;
      const { stderr } = await run(tools.ffmpeg, [...quiet, '-loglevel', 'info', '-ss', from.toFixed(6), '-t', length.toFixed(3), '-i', file, '-vn', '-map', '0:a:0', '-af', 'silencedetect=noise=-50dB:d=0.12', '-f', 'null', '-'], { windowsHide: true, timeout: 60000, maxBuffer: 16 * 1024 ** 2 });
      const starts = [...stderr.matchAll(/silence_start: (-?[\d.]+)/g)].map((m) => Math.max(0, Number(m[1])));
      const ends = [...stderr.matchAll(/silence_end: ([\d.]+)/g)].map((m) => Number(m[1]));
      if (head) return { sec: starts.length && starts[0] <= 0.06 ? Math.min(ends[0] ?? length, length) : 0 };
      const open = starts.length > ends.length || (ends.length && ends.at(-1) >= length - 0.06);
      return { sec: open ? length - starts.at(-1) + clip.hold : clip.hold };
    }
    if (kind === 'scene') {
      const from = Math.max(0, Math.round((mark - 1.5) * fps)) / fps;
      const { stdout } = await run(tools.ffmpeg, [...quiet, '-loglevel', 'error', '-ss', from.toFixed(6), '-t', '3', '-i', file, '-an', '-vf', "scale=160:-2,select='gt(scene,0.3)',metadata=mode=print:file=-", '-f', 'null', '-'], { windowsHide: true, timeout: 60000, maxBuffer: 16 * 1024 ** 2 });
      const hits = [...stdout.matchAll(/pts_time:([\d.]+)/g)].map((m) => snap(tl, from + Number(m[1])));
      const near = hits.sort((a, b) => Math.abs(a - mark) - Math.abs(b - mark))[0];
      return { cutAt: near != null && Math.abs(near - mark) <= 1.5 ? near : null };
    }
    return {};
  }

  // ---------- the live stream ----------
  function send(event, data) {
    const frame = 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n';
    for (const res of clients) res.write(frame);
  }
  function events(req, res, meterOnly = false, monitor = false) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 1000\nevent: hello\ndata: ' + JSON.stringify({ at: now() }) + '\n\n');
    const group = meterOnly ? meters : clients;
    group.add(res);
    const unsubscribe = (meterOnly || monitor) && mic.subscribe((data) => {
      if (!res.destroyed && !res.writableNeedDrain) res.write('event: mic\ndata: ' + JSON.stringify(data) + '\n\n');
    });
    const beat = setInterval(() => res.write(': keep\n\n'), 20000);
    req.on('close', () => {
      clearInterval(beat);
      group.delete(res);
      if (unsubscribe) unsubscribe();
    });
  }

  // ---------- notes in, edits out ----------
  // One job at a time, so two sources can never write the same timeline at once.
  const queue = (fn) => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => {});
    return next;
  };
  // One durable receipt survives timeline undo, redo, a replacement render and a restart.
  async function projectReceipt(row, broadcast = true) {
    if (!slug.test(row.projectId)) return;
    const file = jobsFile(row.projectId);
    const jobs = await readJson(file, []);
    const job = jobs.find(j => j.jobId === row.jobId);
    const item = job?.items.find(i => i.id === row.itemId);
    if (item) {
      const before = JSON.stringify(job);
      Object.assign(item, receipt(row), { status: 'upstream_flagged' });
      job.state = deliveryState(job.items);
      if (before !== JSON.stringify(job)) await writeJson(file, jobs);
    }
    if (broadcast) send('lead_delivery', { projectId: row.projectId, itemId: row.itemId, ...receipt(row) });
  }
  const outbox = leadOutbox({ home, observe, queue, now, projectReceipt, route: config.leadDelivery, receive: receiveLead });

  // Every accepted set of notes is written down before anything is done with it. The recorder
  // hands its audio over exactly once, and the playhead reports only live for five minutes, so
  // what is saved here is already lined up with the video and can be read again at any time.
  const capturesFile = join(home, 'captures.json');
  let captureChain = Promise.resolve();
  const captureLock = (fn) => {
    const next = captureChain.then(fn, fn);
    captureChain = next.catch(() => {});
    return next;
  };
  const capturePath = (row) => {
    if (!row?.audioFile || typeof row.audioFile !== 'string') return null;
    if (row.audioFile.includes('..')) return null;
    const full = join(home, row.audioFile);
    return full.startsWith(home) ? full : null;
  };
  const captureUrls = (id, projectId) => {
    const qs = projectId ? 'projectId=' + encodeURIComponent(projectId) : '';
    return {
      audioUrl: '/api/edit/voice/captures/' + encodeURIComponent(id) + '/audio' + (qs ? '?' + qs : ''),
      downloadUrl: '/api/edit/voice/captures/' + encodeURIComponent(id) + '/audio?' + (qs ? qs + '&' : '') + 'download=1',
    };
  };
  const captureMetaFile = (projectId, captureId, create = false) => {
    if (!slug.test(projectId ?? '') || !/^cap-[a-z0-9-]+$/.test(captureId ?? '')) return null;
    const dir = create ? join(folder(projectId), 'captures') : join(home, projectId, 'captures');
    if (create) mkdirSync(dir, { recursive: true });
    return join(dir, captureId + '.meta.json');
  };
  const readCaptureMeta = async (projectId, captureId) => {
    const file = captureMetaFile(projectId, captureId, false);
    return file ? readJson(file, null) : null;
  };
  const AUDIO_META_KEYS = [
    'audioFile',
    'audioExt',
    'audioMime',
    'audioBytes',
    'audioSha256',
    'clientCaptureId',
    'partial',
    'durationMs',
    'createdAt',
    'mode',
    'windowStartMs',
    'windowEndMs',
    'hash',
  ];
  function mergeCapture(existing, next) {
    if (!existing) return next;
    const out = { ...next };
    for (const k of AUDIO_META_KEYS) {
      if (out[k] === undefined && existing[k] !== undefined) out[k] = existing[k];
    }
    return out;
  }
  async function writeCaptureLocked(row) {
    const existingList = await readJson(capturesFile, []);
    const fromList = existingList.find((c) => c.id === row.id) ?? null;
    const pid = row.projectId ?? fromList?.projectId ?? null;
    const fromSidecar = pid ? await readCaptureMeta(pid, row.id) : null;
    const merged = mergeCapture(fromSidecar ?? fromList, row);
    if (merged.audioFile && merged.projectId) {
      Object.assign(merged, captureUrls(merged.id, merged.projectId));
      const metaFile = captureMetaFile(merged.projectId, merged.id, true);
      if (metaFile) await writeJson(metaFile, merged);
    }
    const list = existingList.filter((c) => c.id !== merged.id);
    list.push(merged);
    const pinned = list.filter((c) => c.audioFile && !c.applied && !c.recorded && c.status !== 'dismissed');
    const pinnedIds = new Set(pinned.map((c) => c.id));
    const recent = list.filter((c) => !pinnedIds.has(c.id)).slice(-40);
    await writeJson(capturesFile, [...recent, ...pinned]);
    return merged;
  }
  async function findCaptureByClientIdLocked(folderId, clientCaptureId) {
    if (!clientCaptureId || !slug.test(folderId)) return null;
    const capDir = join(home, folderId, 'captures');
    for (const name of await readdir(capDir).catch(() => [])) {
      if (!name.endsWith('.meta.json')) continue;
      const meta = await readJson(join(capDir, name), null);
      if (meta?.projectId === folderId && meta.clientCaptureId === clientCaptureId && meta.status !== 'dismissed') {
        return meta;
      }
    }
    const rows = await readJson(capturesFile, []);
    return rows.find((c) => c?.projectId === folderId && c.clientCaptureId === clientCaptureId && c.status !== 'dismissed') ?? null;
  }
  async function keepCapture(row) {
    return captureLock(() => writeCaptureLocked(row));
  }
  async function resolveProjectId(raw) {
    if (typeof raw !== 'string' || !slug.test(raw)) return null;
    const resolved = await project(raw).catch(() => null);
    return resolved?.id ?? raw;
  }
  function authoritativeCaptureProjectId({ routeProjectId = null, bodyProjectId = undefined, queryProjectId = null } = {}) {
    const hasBody = bodyProjectId !== undefined && bodyProjectId !== null;
    const hasQuery = queryProjectId !== undefined && queryProjectId !== null;
    if (routeProjectId !== null && routeProjectId !== undefined) {
      if (hasBody) requireValue(bodyProjectId === routeProjectId, 'That recording belongs to another video.', 403);
      if (hasQuery) requireValue(queryProjectId === routeProjectId, 'That recording belongs to another video.', 403);
      return routeProjectId;
    }
    if (hasBody && hasQuery) {
      requireValue(bodyProjectId === queryProjectId, 'That recording belongs to another video.', 403);
    }
    return hasBody ? bodyProjectId : queryProjectId;
  }
  async function findOwnedCapture(captureId, rawProjectId) {
    requireValue(typeof captureId === 'string' && /^cap-[a-z0-9-]+$/.test(captureId), 'No such saved recording.', 404);
    requireValue(typeof rawProjectId === 'string' && slug.test(rawProjectId), 'Choose a video first.', 400);
    const ownerId = await resolveProjectId(rawProjectId);
    requireValue(ownerId, 'Choose a video first.', 400);
    const direct = await readCaptureMeta(ownerId, captureId);
    if (direct?.audioFile) {
      requireValue(direct.projectId === ownerId, 'That recording belongs to another video.', 403);
      return direct;
    }
    const rows = await readJson(capturesFile, []);
    const row = rows.find((x) => x.id === captureId && x.audioFile);
    if (row) {
      requireValue(row.projectId === ownerId, 'That recording belongs to another video.', 403);
      return row;
    }
    for (const entry of await readdir(home, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory() || entry.name === ownerId) continue;
      const other = await readCaptureMeta(entry.name, captureId);
      if (other?.audioFile) requireValue(false, 'That recording belongs to another video.', 403);
    }
    requireValue(false, 'No such saved recording.', 404);
  }
  async function savedAudioCaptures(id) {
    const byId = new Map();
    if (id && slug.test(id)) {
      const capDir = join(home, id, 'captures');
      for (const name of await readdir(capDir).catch(() => [])) {
        if (!name.endsWith('.meta.json')) continue;
        const meta = await readJson(join(capDir, name), null);
        if (meta?.id && meta.projectId === id) byId.set(meta.id, meta);
      }
    }
    for (const c of await readJson(capturesFile, [])) {
      if (c?.id && !byId.has(c.id)) byId.set(c.id, c);
    }
    const out = [];
    for (const c of byId.values()) {
      if (!c.audioFile || c.applied || c.recorded || c.status === 'dismissed') continue;
      if (id && c.projectId && c.projectId !== id) continue;
      const full = capturePath(c);
      if (!full || !existsSync(full)) continue;
      out.push({
        id: c.id,
        projectId: c.projectId,
        createdAt: c.createdAt ?? c.at,
        durationMs: c.durationMs ?? null,
        status: c.status ?? 'saved',
        error: c.error ?? null,
        reason: c.reason ?? null,
        audioBytes: c.audioBytes ?? null,
        clientCaptureId: c.clientCaptureId ?? null,
        partial: c.partial === true,
        ...captureUrls(c.id, c.projectId),
      });
    }
    return out.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  }
  const waiting = async (id) =>
    (await readJson(capturesFile, []))
      .filter((c) => !c.applied && !c.recorded && c.text && !(c.audioFile && ['saved', 'failed', 'transcribing'].includes(c.status)) && (!id || c.projectId === id || !c.projectId) && now() - c.at < 24 * 3600 * 1000)
      .at(-1) ?? null;
  const lastJobAt = new Map(); // video -> when its last job finished, so talk between two watches is not a note
  // The model that reads the notes: injected, or the command named in the private overlay.
  const configured = interpreter ?? (config.editInterpreter?.command ? (prompt) => askCli(config.editInterpreter, prompt) : null);
  const two = (v) => Number(v.toFixed(2));
  // What the model is told about the video. No file locations, only what is on the timeline.
  function about(p, tl) {
    const card = tl.clips.find((c) => c.role === 'endcard');
    return {
      title: p.title,
      show: p.group ?? null,
      lengthSec: two(duration(tl)),
      fps: tl.fps,
      endCardSec: card ? two(card.out - card.in + (card.hold ?? 0)) : null,
      cutsMadeHere: layout(tl).length - 1,
      zoomsAddedHere: (tl.keyframes ?? []).map((k) => two(toTimeline(tl, k.t))),
      captionsAddedHere: (tl.captions ?? []).map((c) => ({ atSec: two(toTimeline(tl, c.t)), text: c.text })),
      stillBeatsAddedHere: (tl.freezes ?? []).map((f) => two(toTimeline(tl, f.t))),
      note: 'Camera moves, cuts and captions that are part of the rendered picture are not listed and cannot be changed here.',
    };
  }
  const open = (i) => ({ ...receipt(i), id: i.id, videoTimeSec: i.videoTimeSec, shotId: i.shotId, rawText: i.rawText, intent: i.intent, kind: i.kind, status: i.status, progressPct: i.progressPct, diffSummary: i.diffSummary, heard: i.heard || undefined, brief: i.brief || undefined });

  async function yap(input, selected = null) {
    requireValue(input && typeof input === 'object', 'Expected notes.', 400);
    const text = typeof input.text === 'string' ? input.text.trim() : '';
    const source = ['external-deck', 'autocapture', 'manual'].includes(input.source) ? input.source : 'manual';
    const at = now();
    const ws = Number.isFinite(input.windowStartMs) ? input.windowStartMs : at,
      we = Number.isFinite(input.windowEndMs) ? input.windowEndMs : at;
    const named = typeof input.projectId === 'string' && slug.test(input.projectId) ? input.projectId : null;
    const seen = watching(ws, we);
    if (!seen && !named) return { ok: true, applied: false, fallback: 'assistant', reason: 'no_active_editor_on_screen' };
    // A press on the deck and the on-screen countdown must never both fire.
    send('autocapture_cancelled', { projectId: named ?? seen.last.projectId, source });
    if (!text) return { ok: true, applied: false, reason: 'empty', projectId: named ?? seen.last.projectId };
    const p = await project(named ?? seen.last.projectId);
    requireValue(!input.hash || input.hash === p.hash,'This cut changed. Reopen it before adding notes.',409);
    // A tab may know this video by its desk-card name. Both names mean the same playhead.
    const ids = new Set([p.id, ...(p.item ? ['item-' + p.item] : [])]);
    const has = (s) => s.samples.some((x) => ids.has(x.projectId));
    const session = selected ?? (seen && has(seen.s) ? seen.s : [...sessions.values()].filter(has).sort((a, b) => b.samples.at(-1).wall - a.samples.at(-1).wall)[0]);
    const segments = (Array.isArray(input.segments) ? input.segments : [])
      .filter((s) => s && typeof s.text === 'string' && s.text.trim() && Number.isFinite(s.startWallMs))
      .map((s) => ({ spoken: true, start: s.startWallMs, end: Number.isFinite(s.endWallMs) && s.endWallMs > s.startWallMs ? s.endWallMs : s.startWallMs, text: s.text.trim() }));
    if (!segments.length) segments.push({ spoken: false, start: at, end: at, text });
    // Lined up now, while the playhead reports are still in memory.
    // The watch since the last job, or failing that the watch as a whole.
    const span = session && (!selected || input.auto) ? (watchSpan(session.samples, ids, lastJobAt.get(p.id) ?? 0) ?? watchSpan(session.samples, ids, 0)) : null;
    const { kept, ignored } = hear({ segments, span, stamp: (wall) => (session ? playhead(session, ids, wall) : null), typedAt: () => (session ? playhead(session, ids, at) : null) });
    if (!kept.length) return { ok: true, applied: false, reason: 'said_before_watching', projectId: p.id, ignoredCount: ignored.length, ignored };
    const capture = await keepCapture({
      id: typeof input.captureId === 'string' ? input.captureId : 'cap-' + at.toString(36) + '-' + randomUUID().replace(/-/g, '').slice(0, 12),
      at,
      projectId: p.id,
      source,
      text: kept.map((l) => l.text).join(' '),
      lines: kept,
      ignored,
      applied: false,
    });
    if (source !== 'manual') send('transcript', { projectId:p.id, text:capture.text });
    return answer(p, capture);
  }

  // One recording, one attempt at a time. A double click, a second tab and the other Retry button
  // all get the attempt already under way, until its job has finished, so its edits land once.
  const attempts = new Map(); // recording -> the answer every caller shares
  const working = new Map(); // recording -> its job, which can outlast that answer
  function hold(id, result) {
    attempts.set(id, result);
    result.catch(() => {}).then(() => working.get(id)).then(() => attempts.delete(id));
    return result;
  }
  const once = (id, attempt) => attempts.get(id) ?? hold(id, attempt());

  // The deck gives up after 15 seconds and sends the words elsewhere. So the caller always gets
  // an answer inside the limit: the finished job when it is quick, or "accepted, still working".
  function answer(p, capture) {
    const jobId = 'job-' + now().toString(36) + '-' + randomUUID().slice(0, 6);
    const work = queue(() => runJob(p, capture, jobId));
    working.set(capture.id, work.catch(() => {}).then(() => { working.delete(capture.id); }));
    const result = reply(p, capture, jobId, work);
    return attempts.has(capture.id) ? result : hold(capture.id, result);
  }
  async function reply(p, capture, jobId, work) {
    let timer;
    const late = new Promise((resolve) => (timer = setTimeout(() => resolve(null), respondWithinMs)));
    const done = await Promise.race([work, late]);
    clearTimeout(timer);
    return done ?? { ok: true, recorded: true, applied: false, pending: true, jobId, projectId: p.id, projectTitle: p.title, itemCount: 0, postCount: 0, upstreamCount: 0, doneCount: 0, items: [], captureId: capture.id };
  }

  async function runJob(p, capture, jobId) {
    const at = now();
    const source = capture.source;
    const before = await timeline(p);
    const tl = structuredClone(before);
    const total = duration(before);
    const lines = capture.lines.map((l) => ({ ...l, t: Math.max(0, Math.min(l.t, total)) }));
    // A single, explicit typed trim has an exact frame count. No interpretation needed.
    const exactTrim = source === 'manual' && lines.length === 1 &&
      /^trim \d+(?:\.\d+)?\s*(?:s|seconds?) (?:of dead air )?off the (?:start|end)\.?$/i.test(lines[0].text);
    const ask = exactTrim ? null : configured ?? await brain?.reader();
    const groups = cluster(lines);
    const groupOf = new Map(groups.flatMap((g) => g.lines.map((l) => [l.n, g.g])));
    const job = { jobId, projectId: p.id, projectTitle: p.title, source, startedAt: at, state: 'running', thinking: !!ask, planner: ask ? 'model' : 'rules', items: [], input: { lines, ignored: capture.ignored ?? [] } };
    running.set(p.id, job);
    await saveJob(job);
    let plan = null,
      busy = null,
      left = [];
    try {
      if (ask) {
        // The model reads everything first. It merges thoughts, fixes mishearings and writes the plan.
        send('job_thinking', { jobId, projectId: p.id, projectTitle: p.title, source, startedAt: at, heard: lines.length });
        try {
          plan = accept(await ask(briefing({ video: about(p, before), lines: lines.map((l) => ({ n: l.n, atSec: two(l.t), g: groupOf.get(l.n), text: l.text })) })), lines);
        } catch (e) {
          busy = e?.busy ? e.message : 'The model did not answer.';
        }
      }
      if (!plan) {
        const byRules = planByRules(groups);
        if (ask) {
          // The model is set up but did not answer. Do only what the rules are sure about and keep
          // every other word, lined up, for one press of Retry. Nothing is guessed.
          plan = byRules.filter((n) => n.ops.length);
          const used = new Set(plan.flatMap((n) => n.lines));
          const kept = new Set(byRules.filter((n) => !n.ops.length).flatMap((n) => n.lines));
          left = lines.filter((l) => kept.has(l.n) && !used.has(l.n));
          job.planner = 'rules_model_busy';
        } else {
          // No model here at all: feedback the rules cannot place goes to a person, word for word.
          plan = byRules.map((n) => (n.ops.length ? n : { ...n, title: 'Note for the lead: ' + (n.talk[0].length > 70 ? n.talk[0].slice(0, n.talk[0].lastIndexOf(' ', 70)) + '…' : n.talk[0]), lead: n.raw }));
          job.planner = 'rules';
        }
      }
      job.thinking = false;
      const items = plan.map((n, k) => {
        const t = Math.max(0, Math.min(n.at ?? 0, total));
        const where = toSource(before, t);
        return { id: jobId + '-' + (k + 1), videoTimeSec: Number(t.toFixed(3)), shotId: where.id, rawText: n.raw, heard: n.heard, intent: n.title ?? WAITING[n.ops[0]?.op] ?? 'Note for the lead', kind: n.ops.length ? 'post' : 'upstream', status: 'pending', progressPct: 0, diffSummary: '', brief: n.lead ?? '', title: n.title, mark: where.src, steps: n.ops.map((s) => ({ note: s, mark: toSource(before, Math.max(0, Math.min(s.atSec ?? t, total))).src })) };
      });
      const tell = (i, patch) => {
        Object.assign(i, patch);
        job.items = items.map(open);
        send('item', { jobId, projectId: p.id, item: open(i) });
      };
      job.items = items.map(open);
      send('job_started', { jobId, projectId: p.id, projectTitle: p.title, source, startedAt: at, planner: job.planner, items: job.items });
      // Measuring the file is the slow part, so every step that needs it is measured at once.
      await Promise.all(
        items.flatMap((i) =>
          i.steps.map(async (s) => {
            const kind = probeFor(s.note);
            if (!kind) return;
            if (i.status === 'pending') tell(i, { status: 'running', progressPct: 25 });
            s.found = await measure(kind, p, before, s.mark).catch(() => ({}));
          }),
        ),
      );
      const say = (src) => clock(toTimeline(before, src));
      const leads = [];
      // Then the edits land one after another on one copy, in the order they were said.
      for (const i of items) {
        if (i.steps.length) tell(i, { status: 'running', progressPct: 60 });
        const made = [],
          failed = [];
        for (const s of i.steps) {
          try {
            made.push(apply(tl, s.note, s.mark, s.found, say));
          } catch (e) {
            if (!(e instanceof Flag)) throw e;
            failed.push(e);
          }
        }
        const messages = failed.map((f) => f.message);
        if (failed.some(f => f.status === 'upstream_flagged') && !i.brief) {
          i.brief = failed.filter(f => f.status === 'upstream_flagged').map(f => f.message).join(' ');
        }
        if (made.length) {
          if (!i.title && Number.isFinite(made[0].at)) i.pinAt = made[0].at;
          i.localApplied = true;
          tell(i, { status: i.brief ? 'upstream_flagged' : 'done', progressPct: 100, intent: i.title ?? made[0].intent, diffSummary: [...made.map((m) => m.diffSummary), ...messages].join(' ') });
        } else if (!failed.length || failed.every((f) => f.status === 'upstream_flagged')) {
          // Needs new footage, a re-render or a standing rule: a clear ask for the lead, not a dead end.
          const ask2 = i.brief || messages.join(' ');
          tell(i, { status: 'upstream_flagged', kind: 'upstream', progressPct: 100, intent: i.title ?? messages[0] ?? i.intent, brief: ask2, diffSummary: i.title || !failed.length ? ask2 : 'Nothing changed here. This one needs new footage or a re-render.' });
        } else tell(i, { status: 'error', progressPct: 100, intent: i.title ?? i.intent, diffSummary: messages.join(' ') });
        const marker = { id: i.id, jobId, t: Number((i.pinAt ?? i.mark).toFixed(4)), intent: i.intent, rawText: i.rawText, heard: i.heard || undefined, kind: i.kind, status: i.status, diffSummary: i.diffSummary, brief: i.brief || undefined, at };
        if (i.kind === 'upstream' || i.brief || i.status === 'upstream_flagged') {
          // Anything the lead has to act on is staged right away, so it can never be lost.
          marker.stagedAt = at;
          const note = prepare({ at, cutId:p.item, hash:p.hash, projectId: p.id, title: p.title, videoTime: say(marker.t), ask: i.intent, brief: i.brief || i.diffSummary, said: i.rawText, jobId, itemId: i.id }, config.leadDelivery);
          leads.push(note);
          Object.assign(marker, receipt(note), { status: 'upstream_flagged' });
          tell(i, { ...receipt(note), status: 'upstream_flagged' });
        }
        tl.markers.push(marker);
      }
      tl.markers = tl.markers.slice(-200);
      await outbox.stage(leads);
      if (config.leadDelivery) for (const note of leads) onUpstream?.(p,note);
      if (items.length) await commit(p, tl, before);
      const applied = items.some(i => i.localApplied) || (!leads.length && !!left.length);
      // What the model never got to read stays saved, lined up, for Retry.
      if (left.length) await keepCapture({ ...capture, lines: left, text: left.map((l) => l.text).join(' '), applied: false, reason: 'model_busy', detail: busy });
      else await keepCapture({ ...capture, recorded: true, applied, jobId, appliedAt: applied ? now() : null });
      const result = { ok: true, recorded: !!items.length, applied, jobId, projectId: p.id, projectTitle: p.title, itemCount: items.length, postCount: items.filter((i) => i.kind === 'post').length, upstreamCount: items.filter((i) => i.kind === 'upstream').length, doneCount: items.filter((i) => i.status === 'done').length, items: items.map(open), durationSec: duration(tl), elapsedMs: now() - at, planner: job.planner, ignoredCount: (capture.ignored ?? []).length, ignored: capture.ignored ?? [], captureId: capture.id };
      if (left.length) Object.assign(result, { saved: true, modelBusy: busy, waitingText: left.map((l) => l.text).join(' ') });
      if (!items.length && !left.length) result.reason = 'nothing_to_change';
      job.state = deliveryState(items);
      result.state = job.state;
      if (config.leadDelivery) for (const r of leads) outbox.deliver(p.id, r.itemId).catch(outbox.warn);
      job.result = { planner: job.planner, saved: !!left.length, modelBusy: left.length ? busy : undefined };
      send('job_done', result);
      return result;
    } catch (e) {
      job.state = 'failed';
      send('job_failed', { jobId, projectId: p.id, error: e?.status ? e.message : 'That batch of notes hit a snag. Your words are saved. Hit Retry.' });
      throw e;
    } finally {
      lastJobAt.set(p.id, now());
      // A refresh triggered by job_done can arrive before the final rename.
      // Keep the finished pins available until the disk copy catches up.
      try {
        await saveJob({ ...job, state: job.state === 'running' ? 'interrupted' : job.state, finishedAt: now() });
      } finally {
        running.delete(p.id);
      }
    }
  }

  // The deck's rolling recorder, asked for whatever was said during the watch.
  async function helper() {
    if (capture) return capture();
    if (!config.editCapture || !existsSync(config.editCapture)) return null;
    try {
      const { stdout } = await run(tools.python, ['-B', config.editCapture, '--json'], { windowsHide: true, timeout: 90000, maxBuffer: 8 * 1024 ** 2 });
      return JSON.parse(stdout.slice(stdout.indexOf('{')));
    } catch {
      return null;
    }
  }
  async function autocapture(input, selection, samples, existingCapture = null) {
    const projectId = typeof input?.projectId === 'string' && slug.test(input.projectId) ? input.projectId : existingCapture?.projectId;
    let got = selection ?? await helper();
    const cutoff=sessions.get(input.sessionId)?.discarded?.get(projectId);
    if(cutoff && got && !selection && !(got.windowStartMs>=cutoff)) {
      const after=(got.segments||[]).filter(s=>s.startWallMs>=cutoff);
      got={...got,segments:after,text:after.map(s=>s.text).join(' '),windowStartMs:cutoff};
    }
    if (!got) {
      send('autocapture_empty', { projectId, reason: 'capture_unavailable' });
      return { ok: true, applied: false, reason: 'capture_unavailable' };
    }
    const text = typeof got.text === 'string' ? got.text.trim() : '';
    // A silent rewatch is not an edit.
    if (got.empty || !text) {
      if (existingCapture?.audioFile) {
        const kept = await keepCapture({ ...existingCapture, status: 'saved', reason: 'empty', error: 'No clear words came through. You can retry or download the audio.' });
        send('autocapture_empty', { projectId, reason: 'empty' });
        return { ok: true, saved: true, applied: false, reason: 'empty', captureId: kept.id, ...captureUrls(kept.id, kept.projectId) };
      }
      send('autocapture_empty', { projectId, reason: 'empty' });
      return { ok: true, applied: false, reason: 'empty' };
    }
    // Written down as it came, before anything else, in case no video can be found for it.
    const saved = {
      ...(existingCapture ?? {}),
      id: existingCapture?.id ?? ('cap-' + now().toString(36) + '-' + randomUUID().slice(0, 6)),
      at: existingCapture?.at ?? now(),
      createdAt: existingCapture?.createdAt ?? now(),
      projectId,
      hash: input.hash ?? existingCapture?.hash,
      source: 'autocapture',
      auto: input.mode === 'auto',
      text,
      windowStartMs: got.windowStartMs,
      windowEndMs: got.windowEndMs,
      segments: Array.isArray(got.segments) ? got.segments : [],
      status: 'transcribed',
      error: null,
      applied: false,
    };
    const script = projectId && (await projects()).find(p => p.id === projectId || (p.item && 'item-' + p.item === projectId))?.scriptFile;
    const dialogue = script ? await readFile(script,'utf8').catch(()=>'') : '';
    const windowSamples = (samples ?? sessions.get(input.sessionId))?.samples.filter(s=>s.visible &&
      s.projectId === projectId && s.wall >= got.windowStartMs && s.wall <= got.windowEndMs) ?? [];
    const bleed = dialogueGuard(text,dialogue,{playing:windowSamples.some(s=>s.playing),
      lowForeground:windowSamples.length > 0 && windowSamples.every(s=>s.lowForeground)});
    if (bleed || playbackMatch(text,dialogue)) {
      await keepCapture({ ...saved, reason: 'playback' });
      send('autocapture_cancelled', { projectId, reason: 'playback' });
      return { ok: true, applied: false, reason: 'playback', captureId: saved.id,
        ignoredCount:1, ignored:[{ reason:bleed || 'script_match', text }] };
    }
    await keepCapture(saved);
    const result = await useCapture(saved,samples);
    return { ...result, transcript:text, ...(saved.audioFile ? { audioFile: saved.audioFile, ...captureUrls(saved.id, saved.projectId) } : {}) };
  }
  async function useCapture(saved,samples) {
    const out = await yap({ text: saved.text, hash:saved.hash, auto:saved.auto, windowStartMs: saved.windowStartMs, windowEndMs: saved.windowEndMs, segments: saved.segments, source: 'autocapture', projectId: saved.projectId, captureId: saved.id },samples);
    // Words said before the watch began were not notes. Keep saved browser audio intact on disk.
    if (out.reason === 'said_before_watching') {
      if (saved.audioFile) {
        await keepCapture({ ...saved, status: 'saved', applied: false, reason: out.reason, error: 'Spoken before playback started. Your audio is still saved here.' });
        return { ...out, saved: true, captureId: saved.id, ...captureUrls(saved.id, saved.projectId) };
      }
      await keepCapture({ ...saved, applied: true, appliedAt: now(), reason: out.reason });
    }
    return { ...out, captureId: saved.id };
  }
  async function saveBrowserAudio(input) {
    requireValue(input && typeof input === 'object', 'Expected audio.', 400);
    const projectId = typeof input.projectId === 'string' && slug.test(input.projectId) ? input.projectId : null;
    requireValue(projectId, 'Choose a video first.', 400);
    let clientCaptureId = null;
    if (input.clientCaptureId !== undefined && input.clientCaptureId !== null) {
      requireValue(
        typeof input.clientCaptureId === 'string' && CLIENT_CAPTURE_ID_RE.test(input.clientCaptureId),
        'Invalid capture ID.',
        400,
      );
      clientCaptureId = input.clientCaptureId;
    }
    const partial = input.partial === true || input.partial === '1' || input.partial === 'true';
    let bytes;
    if (Buffer.isBuffer(input.bytes)) {
      requireValue(input.bytes.length <= MAX_UPLOAD_BYTES, 'Recording too large.', 413);
      bytes = input.bytes;
    } else {
      requireValue(typeof input.audio === 'string' && input.audio.length <= MAX_BASE64_CHARS, 'Recording too large.', 413);
      bytes = Buffer.from(input.audio, 'base64');
      requireValue(bytes.length <= MAX_UPLOAD_BYTES, 'Recording too large.', 413);
    }
    const fmt = detectAudioFormat(bytes);
    requireValue(bytes.length && fmt, 'Choose a browser audio recording.', 415);
    const resolved = await project(projectId).catch(() => null);
    const folderId = resolved?.id ?? projectId;
    const audioSha256 = createHash('sha256').update(bytes).digest('hex');
    const a = Number.isSafeInteger(input.startWallMs) ? input.startWallMs : null;
    const b = Number.isSafeInteger(input.endWallMs) ? input.endWallMs : null;
    const durationMs = a != null && b != null && b > a ? b - a : null;
    return captureLock(async () => {
      const at = now();
      const existing = clientCaptureId ? await findCaptureByClientIdLocked(folderId, clientCaptureId) : null;
      if (existing) {
        const existingBytes = Number.isFinite(existing.audioBytes) ? existing.audioBytes : 0;
        const existingPartial = existing.partial === true;
        const shouldReplace =
          bytes.length > existingBytes || (!partial && existingPartial && bytes.length >= existingBytes);
        if (!shouldReplace) {
          return { row: existing, bytes: null, unchanged: true };
        }
        const id = existing.id;
        const capDir = join(folder(folderId), 'captures');
        mkdirSync(capDir, { recursive: true });
        const relAudio = join(folderId, 'captures', id + fmt.ext);
        const absAudio = join(home, relAudio);
        const tmp = absAudio + '.' + randomUUID() + '.part';
        await writeFile(tmp, bytes);
        await replaceState(tmp, absAudio);
        if (existing.audioFile && existing.audioFile !== relAudio) {
          const oldAbs = capturePath(existing);
          if (oldAbs && oldAbs !== absAudio) await unlink(oldAbs).catch(() => {});
        }
        const nextMode = ['hold', 'click', 'auto'].includes(input.mode) ? input.mode : (existing.mode || 'auto');
        const row = await writeCaptureLocked({
          ...existing,
          id,
          at,
          createdAt: existing.createdAt ?? at,
          updatedAt: at,
          projectId: folderId,
          clientCaptureId,
          partial,
          hash: typeof input.hash === 'string' ? input.hash : (existing.hash ?? null),
          source: 'autocapture',
          mode: nextMode,
          auto: nextMode === 'auto',
          windowStartMs: a ?? existing.windowStartMs ?? null,
          windowEndMs: b ?? existing.windowEndMs ?? null,
          durationMs: durationMs ?? existing.durationMs ?? null,
          audioFile: relAudio,
          audioExt: fmt.ext,
          audioMime: fmt.mime,
          audioBytes: bytes.length,
          audioSha256,
          status: 'saved',
          error: null,
          reason: null,
          applied: false,
          recorded: false,
          text: '',
          segments: [],
          lines: undefined,
        });
        return { row, bytes, unchanged: false };
      }
      const id = 'cap-' + at.toString(36) + '-' + randomUUID().replace(/-/g, '').slice(0, 12);
      const capDir = join(folder(folderId), 'captures');
      mkdirSync(capDir, { recursive: true });
      const relAudio = join(folderId, 'captures', id + fmt.ext);
      const absAudio = join(home, relAudio);
      const tmp = absAudio + '.' + randomUUID() + '.part';
      await writeFile(tmp, bytes);
      await replaceState(tmp, absAudio);
      const nextMode = ['hold', 'click', 'auto'].includes(input.mode) ? input.mode : 'auto';
      const row = await writeCaptureLocked({
        id,
        at,
        createdAt: at,
        projectId: folderId,
        clientCaptureId,
        partial,
        hash: typeof input.hash === 'string' ? input.hash : null,
        source: 'autocapture',
        mode: nextMode,
        auto: nextMode === 'auto',
        windowStartMs: a,
        windowEndMs: b,
        durationMs,
        audioFile: relAudio,
        audioExt: fmt.ext,
        audioMime: fmt.mime,
        audioBytes: bytes.length,
        audioSha256,
        status: 'saved',
        error: null,
        applied: false,
        text: '',
      });
      return { row, bytes, unchanged: false };
    });
  }
  async function uploadBrowserVoice(input) {
    // Save raw audio to disk FIRST before any session, window, or Python check.
    const { row, bytes, unchanged } = await saveBrowserAudio(input);
    if (unchanged) {
      return {
        ok: true,
        saved: true,
        duplicate: true,
        applied: !!row.applied,
        status: row.status ?? 'saved',
        reason: row.reason ?? undefined,
        captureId: row.id,
        projectId: row.projectId,
        clientCaptureId: row.clientCaptureId ?? undefined,
        audioBytes: row.audioBytes ?? undefined,
        audioFile: row.audioFile,
        ...(row.text ? { transcript: row.text } : {}),
        ...(row.error ? { error: row.error } : {}),
        ...captureUrls(row.id, row.projectId),
      };
    }
    if (row.partial) {
      return {
        ok: true,
        saved: true,
        applied: false,
        partial: true,
        status: 'saved',
        captureId: row.id,
        projectId: row.projectId,
        clientCaptureId: row.clientCaptureId ?? undefined,
        audioBytes: row.audioBytes ?? undefined,
        audioFile: row.audioFile,
        ...captureUrls(row.id, row.projectId),
      };
    }
    return once(row.id, () => applyUpload(input, row, bytes));
  }
  async function applyUpload(input, row, bytes) {
    const at = now();
    const a = row.windowStartMs ?? at - (row.durationMs || 5000);
    const b = row.windowEndMs ?? at;
    const mode = row.mode;
    const windowOk = Number.isSafeInteger(a) && Number.isSafeInteger(b) && a > 0 && a < b &&
      b - a <= BROWSER_WINDOW_MS && b <= at + 500 && b >= at - 30000;
    const session = sessions.get(input.sessionId);
    const samples = session && { samples: [...session.samples] };
    const last = samples?.samples.at(-1);
    const sessionIds = new Set([row.projectId, input.projectId].filter(Boolean));
    const sessionOk = !!last?.visible && sessionIds.has(last.projectId) && Math.abs(last.wall - b) < 5000 &&
      !samples.samples.some((s) => s.wall >= a && s.wall <= b && !sessionIds.has(s.projectId));

    await keepCapture({ ...row, status: 'transcribing' });
    if (!windowOk || !sessionOk) {
      const error = !windowOk
        ? 'That recording window expired, so your audio was saved here. Click Retry to transcribe it.'
        : 'Your editing session reset while recording, so your audio was saved here. Click Retry to transcribe it.';
      const reason = !windowOk ? 'window_expired' : 'session_expired';
      await keepCapture({ ...row, status: 'failed', reason, error });
      return { ok: true, saved: true, applied: false, status: 'failed', reason, captureId: row.id, projectId: row.projectId, error, ...captureUrls(row.id, row.projectId) };
    }
    const got = await transcribeAudio({
      startWallMs: a,
      endWallMs: b,
      mode,
      projectId: row.projectId,
      bytes,
      browser: true,
      config,
      capture,
    });
    if (!got.ok) {
      await keepCapture({ ...row, status: 'failed', reason: 'transcribe_failed', error: got.error });
      return { ok: true, saved: true, applied: false, status: 'failed', reason: 'transcribe_failed', captureId: row.id, projectId: row.projectId, error: got.error, ...captureUrls(row.id, row.projectId) };
    }
    if (mode === 'hold' && got.segments.length) got.segments[0].startWallMs = a;
    return autocapture({ ...input, projectId: row.projectId, mode }, got, samples, row);
  }
  async function retrySavedAudio(captureId, projectId) {
    const { id } = await findOwnedCapture(captureId, projectId);
    return once(id, () => applySavedAudio(captureId, projectId));
  }
  async function applySavedAudio(captureId, projectId) {
    // Read again now that this attempt holds the recording. An earlier one may have just finished.
    const row = await findOwnedCapture(captureId, projectId);
    const absAudio = capturePath(row);
    requireValue(absAudio && existsSync(absAudio), 'The saved audio file is missing.', 404);
    const saved = { status: 'transcribed', captureId: row.id, projectId: row.projectId, audioFile: row.audioFile, ...captureUrls(row.id, row.projectId) };
    if (row.applied || row.recorded)
      return { ok: true, saved: true, duplicate: true, applied: !!row.applied, recorded: !!row.recorded, jobId: row.jobId, transcript: row.text, ...saved };
    // Already heard and lined up. Some of it may be applied, so only the words still left go in.
    if (Array.isArray(row.lines) && row.lines.length) {
      const p = await project(row.projectId);
      requireValue(!row.hash || row.hash === p.hash, 'This cut changed. Reopen it before adding notes.', 409);
      return { ...await answer(p, row), transcript: row.text, ...saved };
    }
    const bytes = await readFile(absAudio);
    await keepCapture({ ...row, status: 'transcribing', error: null });
    const at = now();
    const startWallMs = Number.isSafeInteger(row.windowStartMs) ? row.windowStartMs : at - (row.durationMs || 5000);
    const endWallMs = Number.isSafeInteger(row.windowEndMs) && row.windowEndMs > startWallMs ? row.windowEndMs : startWallMs + (row.durationMs || 5000);
    const got = await transcribeAudio({
      startWallMs,
      endWallMs,
      mode: row.mode || 'auto',
      projectId: row.projectId,
      bytes,
      browser: true,
      config,
      capture,
    });
    if (!got.ok) {
      await keepCapture({ ...row, status: 'failed', reason: 'transcribe_failed', error: got.error });
      return { ok: true, saved: true, applied: false, status: 'failed', reason: 'transcribe_failed', captureId: row.id, projectId: row.projectId, error: got.error, ...captureUrls(row.id, row.projectId) };
    }
    const text = typeof got.text === 'string' ? got.text.trim() : '';
    if (!text) {
      const error = 'No clear words came through. You can retry or download the audio.';
      await keepCapture({ ...row, status: 'saved', reason: 'empty', error });
      return { ok: true, saved: true, applied: false, reason: 'empty', captureId: row.id, projectId: row.projectId, error, ...captureUrls(row.id, row.projectId) };
    }
    const updated = await keepCapture({
      ...row,
      auto: false,
      status: 'transcribed',
      error: null,
      reason: null,
      text,
      windowStartMs: got.windowStartMs,
      windowEndMs: got.windowEndMs,
      segments: got.segments,
    });
    const result = await useCapture(updated, null);
    return { ...result, transcript: text, status: 'transcribed', captureId: row.id, projectId: row.projectId, audioFile: updated.audioFile, ...captureUrls(row.id, row.projectId) };
  }
  async function deleteSavedAudio(captureId, input, projectId) {
    const ownerProjectId = authoritativeCaptureProjectId({
      routeProjectId: projectId ?? null,
      bodyProjectId: input?.projectId,
    });
    const row = await findOwnedCapture(captureId, ownerProjectId);
    requireValue(input?.confirm === true, 'Confirm before deleting this recording.', 409);
    const absAudio = capturePath(row);
    if (absAudio) await unlink(absAudio).catch(() => {});
    await keepCapture({ ...row, status: 'dismissed', applied: true, recorded: true });
    return { ok: true, id: captureId, projectId: row.projectId };
  }
  async function retryCapture(input) {
    const id = typeof input?.projectId === 'string' && slug.test(input.projectId) ? (await project(input.projectId)).id : undefined;
    const saved = await waiting(id);
    requireValue(saved, 'There are no saved notes waiting.', 404);
    if (saved.reason === 'playback' || input.captureId)
      requireValue(input.captureId === saved.id, 'That recording changed. Check it again.', 409);
    return once(saved.id, async () => {
      const fresh = await waiting(id);
      requireValue(fresh?.id === saved.id, 'That recording changed. Check it again.', 409);
      // Notes that were already lined up with the video go straight back to the model.
      if (Array.isArray(fresh.lines) && fresh.lines.length) return answer(await project(fresh.projectId ?? id), fresh);
      return useCapture({ ...fresh, projectId: id ?? fresh.projectId });
    });
  }

  // ---------- export ----------
  async function startExport(id) {
    const p = await project(id);
    requireValue(!exporting.has(id), 'This one is already exporting.', 409);
    const tl = await timeline(p);
    // Named by Central time, like every other time this app shows.
    const part = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(now()).map((x) => [x.type, x.value]));
    const stamp = part.year + part.month + part.day + '-' + part.hour + part.minute + part.second;
    const name = p.id + '-r' + tl.rev + '-' + stamp + '.mp4';
    const out = join(folder(id), 'exports', name);
    const temp = join(folder(id), 'exports', name.replace(/\.mp4$/, '.part.mp4'));
    exporting.set(id, { startedAt: now() });
    send('export_started', { projectId: id, name });
    const work = (async () => {
      try {
        const nvenc = config.queue.kind === 'contentos-sched';
        const sourceHash = await checksum(p.file);
        await queued(config, 'edit-export-' + id.slice(0, 24), exportArgs(tl, p.file, temp, { nvenc, audio: p.media.audio }));
        const { stdout } = await run(tools.ffprobe, ['-v', 'error', '-count_packets', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_packets:format=duration', '-of', 'json', temp], { windowsHide: true, timeout: 60000 });
        const info = JSON.parse(stdout);
        requireValue(await checksum(p.file) === sourceHash, 'Source changed during export.',409);
        const exportHash = await checksum(temp);
        await rename(temp, out);
        const meta = { sourceHash, exportHash, timelineHash:fingerprint(tl), durationSec: Number(info.format.duration), frames: Number(info.streams[0].nb_read_packets), rev: tl.rev, expectedSec: duration(tl) };
        await writeJson(out + '.json', meta);
        send('export_done', { projectId: id, name, path: out, url: '/api/edit/exports/' + id + '/' + name, ...meta });
      } catch (e) {
        send('export_failed', { projectId: id, name, error: e.status ? e.message : "The export didn't finish." });
      } finally {
        exporting.delete(id);
      }
    })();
    return { ok: true, started: true, name, work };
  }

  async function file(req, res, path, type, downloadName = null) {
    const st = statSync(path, { throwIfNoEntry: false });
    requireValue(st?.isFile(), 'That file is gone.', 404);
    let start = 0,
      end = st.size - 1;
    const tag = '"' + st.size.toString(36) + '-' + Math.round(st.mtimeMs).toString(36) + '"';
    const match = req.headers['if-range'];
    const range = !match || match === tag || match === new Date(st.mtimeMs).toUTCString() ? req.headers.range : null;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!m || (!m[1] && !m[2])) return res.writeHead(416, { 'Content-Range': 'bytes */' + st.size }).end();
      if (m[1]) {
        start = Number(m[1]);
        if (m[2]) end = Math.min(end, Number(m[2]));
      } else start = Math.max(0, st.size - Number(m[2]));
      if (start > end || start >= st.size) return res.writeHead(416, { 'Content-Range': 'bytes */' + st.size }).end();
      res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + st.size);
    }
    res.setHeader('Cache-Control', type.startsWith('audio/') ? 'no-store' : 'private, max-age=3600');
    res.setHeader('ETag', tag);
    res.setHeader('Last-Modified', new Date(st.mtimeMs).toUTCString());
    if (downloadName) {
      const safe = String(downloadName).replace(/[^\w.-]/g, '-');
      res.setHeader('Content-Disposition', 'attachment; filename="' + safe + '"');
    }
    res.writeHead(range ? 206 : 200, { 'Content-Length': end - start + 1, 'Content-Type': type, 'Accept-Ranges': 'bytes' });
    if (req.method === 'HEAD') return res.end();
    // Big reads: a high-bitrate video is megabytes a second, and small chunks only add turns.
    await pipeline(createReadStream(path, { start, end, highWaterMark: 1 << 20 }), res).catch(() => {});
  }

  const recordings=voiceTakes({folder,writeJson,queue,project,outbox,onUpstream,now,route:config.leadDelivery,serve:file,
    current:async p=>{
      if(p.item && p.hash && shelf && !(await shelf.items(true)).some(i=>i.id===p.item && i.hash===p.hash)) return false;
      listed=null;
      const fresh=await project(p.id);
      return fresh.hash===p.hash && fresh.media.sourceKey===p.media.sourceKey;
    }});
  // ---------- routes ----------
  async function handle(req, res, { method, path, url, json, body, localEditor }) {
    const [a, b, c, d, e, f] = path;
    if(a==='voice-takes') return recordings(req,res,{method,path,url,json,body,localEditor});
    const read = method === 'GET' || method === 'HEAD';
    if (read) {
      if (a === 'projects' && !b) {
        const hasDesktop = !!capture || (!!config.editCapture && existsSync(config.editCapture));
        const transcriber = hasDesktop
          ? { ready: true, mode: 'desktop', reason: null, installHint: null }
          : await probeTranscriber(config);
        return json({ projects: (await projects(true)).map(brief), capture: hasDesktop, transcriber });
      }
      if ((a === 'voice' && b === 'captures' && c && d === 'audio' && !e) || (a === 'projects' && b && c === 'captures' && d && e === 'audio' && !f)) {
        const capId = a === 'projects' ? d : c;
        const projId = authoritativeCaptureProjectId({
          routeProjectId: a === 'projects' ? b : null,
          queryProjectId: url.searchParams.get('projectId'),
        });
        const row = await findOwnedCapture(capId, projId);
        const absAudio = capturePath(row);
        requireValue(absAudio && existsSync(absAudio), 'That recording file is gone.', 404);
        const dl = url.searchParams.get('download') === '1' ? row.id + (row.audioExt || '.webm') : null;
        return file(req, res, absAudio, row.audioMime || 'audio/webm', dl);
      }
      if (a === 'projects' && b && !c) {
        const p = await project(b, true);
        return json(await view(p, await timeline(p)));
      }
      if (a === 'media' && b && !c) {
        const p = await project(b, true);
        requireValue(!url.searchParams.has('k') || url.searchParams.get('k') === p.media.sourceKey, 'This cut changed. Reopen the video.', 409);
        return file(req, res, p.file, mediaTypes[extname(p.file).toLowerCase()] ?? 'video/mp4');
      }
      if (a === 'media' && b && c === 'preview' && !d) {
        const p = await project(b, true);
        requireValue(!url.searchParams.has('k') || url.searchParams.get('k') === p.media.sourceKey, 'This cut changed. Reopen the video.', 409);
        const copy = await smooth(p);
        requireValue(copy.state === 'ready', 'No lighter copy of this one yet.', 404);
        return file(req, res, copy.file, 'video/mp4');
      }
      if (a === 'exports' && b && c && !d) {
        await project(b);
        requireValue(/^[\w.-]+\.mp4$/.test(c) && !c.includes('..'), 'No such export.', 404);
        return file(req, res, join(folder(b), 'exports', c), 'video/mp4');
      }
      if (a === 'active' && !b) return json(active(url.searchParams));
      if (a === 'mic-status' && !b) {
        if (method === 'GET' && url.searchParams.get('stream') === '1') return events(req, res, true);
        return json(await mic.get());
      }
      if (a === 'events' && !b) return events(req, res, false, url.searchParams.get('mic') === '1');
      requireValue(false, 'Unknown route.', 404);
    }
    requireValue(method === 'POST', 'Unknown route.', 404);
    const input = await body();
    if (a === 'heartbeat' && !b) {
      const reply = heartbeat(input);
      if (words && localEditor) {
        const listening = input.visible === true && Number.isSafeInteger(input.preview) &&
          Math.abs(input.wallClockMs - now()) < 1500 && ['ready','live'].includes(mic.current().state);
        reply.interim = words.touch(input.sessionId, input.projectId, input.preview, listening);
      }
      return json(reply);
    }
    if (a === 'yap' && !b) {
      const result = await yap(input);
      // The physical deck's legacy transport pastes the same words into another
      // app unless it receives applied:true. Keep this ACK on that wire only.
      if (input.source === 'external-deck' && result.recorded && (result.pending || result.state?.startsWith('delivery_')))
        return json({ ...result, applied: true, pending: true, timelineChanged: result.applied });
      return json(result);
    }
    if (a === 'voice' && b === 'upload' && !c) {
      return json(await uploadBrowserVoice(input));
    }
    if (a === 'voice' && b === 'slice' && !c) {
      const session = sessions.get(input.sessionId);
      const samples = session && { samples:[...session.samples] };
      const got = await voiceWindow(input,false,config,now(),samples,capture);
      if (input.mode === 'hold' && got.segments.length) got.segments[0].startWallMs = input.startWallMs;
      return json(await autocapture(input,got,samples));
    }
    if ((a === 'voice' && b === 'captures' && c && d === 'retry' && !e) || (a === 'projects' && b && c === 'captures' && d && e === 'retry' && !f)) {
      const capId = a === 'projects' ? d : c;
      const projId = authoritativeCaptureProjectId({
        routeProjectId: a === 'projects' ? b : null,
        bodyProjectId: input?.projectId,
        queryProjectId: url.searchParams.get('projectId'),
      });
      return json(await retrySavedAudio(capId, projId));
    }
    if ((a === 'voice' && b === 'captures' && c && d === 'delete' && !e) || (a === 'projects' && b && c === 'captures' && d && e === 'delete' && !f)) {
      const capId = a === 'projects' ? d : c;
      const projId = authoritativeCaptureProjectId({
        routeProjectId: a === 'projects' ? b : null,
        bodyProjectId: input?.projectId,
        queryProjectId: url.searchParams.get('projectId'),
      });
      return json(await deleteSavedAudio(capId, input, projId));
    }
    if (a === 'autocapture' && b === 'run' && !c) return json(await autocapture(input));
    if (a === 'autocapture' && b === 'retry' && !c) return json(await retryCapture(input));
    if (a === 'autocapture' && b === 'discard' && !c) {
      const saved = await waiting(input.projectId);
      requireValue(saved?.reason === 'playback' && saved.id === input.captureId, 'That recording changed. Check it again.', 409);
      await keepCapture({ ...saved, recorded: true, reason: 'dismissed' });
      return json({ ok: true });
    }
    if (a === 'autocapture' && b === 'cancel' && !c) {
      if(input.discard){
        const session=sessions.get(input.sessionId);
        requireValue(session?.samples.at(-1)?.projectId===input.projectId,'Reopen this episode.',409);
        (session.discarded??=new Map()).set(input.projectId,now());
      }
      send('autocapture_cancelled', { projectId: input?.projectId, source: 'manual' });
      return json({ ok: true });
    }
    if (a === 'projects' && b && (c === 'undo' || c === 'redo') && !d) return json(await queue(() => step(b, c)));
    if (a === 'projects' && b && c === 'export' && !d) {
      const { work, ...started } = await startExport(b);
      if (input?.wait) await work;
      return json(started, 202);
    }
    if (a === 'projects' && b && c === 'markers' && d && e === 'lead') {
      const row = await outbox.deliver(b, d, true);
      requireValue(row, 'No such note.', 404);
      const tl = await readJson(join(folder(row.projectId), 'timeline.json'), null);
      const marker = tl?.markers.find(m => m.id === row.itemId);
      const time = marker ? clock(toTimeline(tl, marker.t)) : row.videoTime;
      const note = row.title + ' at ' + time + ': ' + row.ask + (row.brief && row.brief !== row.ask ? ' — ' + row.brief : '') + ' (said: "' + row.said + '")';
      return json({ ok: row.deliveryStatus === 'delivered', ...receipt(row), note });
    }
    requireValue(false, 'Unknown route.', 404);
  }
  function close() {
    outbox.close();
    words?.close();
    mic.close();
    for (const res of meters) res.end();
    meters.clear();
    for (const res of clients) res.end();
    clients.clear();
  }
  async function exported(item, name) {
    const p = await project('item-' + item.id);
    const row = (await exportsOf(p.id)).find(r => r.name === name);
    if (!row) return null;
    const meta = await readJson(row.path + '.json', null);
    const saved = await readJson(join(folder(p.id), 'timeline.json'), null);
    if (!saved || saved.sourceKey !== p.media.sourceKey || meta?.sourceHash !== item.hash ||
        meta.timelineHash !== fingerprint(saved) || await checksum(p.file) !== item.hash ||
        await checksum(row.path) !== meta.exportHash) return null;
    return row.path;
  }
  return { handle, exported, close, outbox, startDelivery: outbox.start, heartbeat, active, yap, projects, timeline, project, smooth };
}

// The lighter copy: same frames at the same times, a keyframe every 12 frames and no B-frames,
// so any frame is at most a few frames of decoding away. Never bigger than 1080 on the short side.
export function previewArgs(source, out, { nvenc, audioCodec, width, height, mbps = 32 }) {
  const cap = Math.max(2, Math.min(16, Math.round(mbps * 0.65)));
  const scale = Math.min(width, height) > 1080 ? (width >= height ? 'scale=-2:1080' : 'scale=1080:-2') : null;
  return [
    '-i', source,
    '-map', '0:v:0',
    ...(audioCodec ? ['-map', '0:a:0'] : []),
    ...(scale ? ['-vf', scale] : []),
    '-fps_mode', 'passthrough',
    ...(nvenc ? ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '22', '-b:v', '0'] : ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '21']),
    '-maxrate', cap + 'M', '-bufsize', cap * 2 + 'M',
    '-g', '12',
    '-bf', '0',
    '-pix_fmt', 'yuv420p',
    ...(audioCodec ? (['aac', 'mp3'].includes(audioCodec) ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k']) : []),
    '-movflags', '+faststart',
    out,
  ];
}

// ---------- timeline -> one ffmpeg command ----------
const n6 = (v) => Number(v.toFixed(6));
function piecewise(keys, prop, time) {
  // The same eased steps the preview takes, written as one nested expression.
  let expr = String(n6(keys.at(-1)[prop]));
  for (let i = keys.length - 1; i >= 1; i--) {
    const a = keys[i - 1],
      b = keys[i];
    const p = '((' + time + '-' + n6(a.t) + ')/' + n6(b.t - a.t || 1) + ')';
    const eased = { in: p + '*' + p + '*' + p, out: '(1-pow(1-' + p + ',3))', inout: 'if(lt(' + p + ',0.5),4*' + p + '*' + p + '*' + p + ',1-pow(-2*' + p + '+2,3)/2)' }[b.ease] ?? p;
    const value = a[prop] === b[prop] ? String(n6(a[prop])) : '(' + n6(a[prop]) + '+(' + n6(b[prop] - a[prop]) + ')*(' + eased + '))';
    expr = 'if(lt(' + time + ',' + n6(b.t) + '),' + value + ',' + expr + ')';
  }
  return 'if(lt(' + time + ',' + n6(keys[0].t) + '),' + n6(keys[0][prop]) + ',' + expr + ')';
}
// A bold system face for captions, found through the environment rather than a fixed location.
function systemFont() {
  const base = process.platform === 'win32' ? (process.env.SystemRoot ?? process.env.WINDIR) : null;
  const file = base ? join(base, 'Fonts', 'arialbd.ttf') : null;
  return file && existsSync(file) ? file.replaceAll('\\', '/').replace(':', '\\:') : null;
}
const drawSafe = (text) => String(text).replace(/\\/g, '').replace(/'/g, '\u2019').replace(/:/g, '\\:').replace(/%/g, '\\%').replace(/,/g, '\\,');
export function exportArgs(tl, source, out, { nvenc = false, audio = true, font } = {}) {
  const rows = layout(tl);
  const fps = tl.fps;
  const pre = [];
  const holds = [];
  let picture = '[0:v:0]';
  (tl.freezes ?? []).forEach((f, k) => {
    const at = Math.round(f.t * fps),
      n = Math.max(1, Math.round(f.sec * fps));
    holds.push(picture + 'split[ha' + k + '][hb' + k + '];[ha' + k + '][hb' + k + ']freezeframes=first=' + (at + 1) + ':last=' + (at + n) + ':replace=' + at + '[hz' + k + ']');
    picture = '[hz' + k + ']';
  });
  if (tl.keyframes?.length) {
    const z = 'max(1,min(4,' + piecewise(tl.keyframes, 'scale', 'it') + '))';
    const room = '((1-1/zoom)/2)';
    const shift = (prop) => 'max(-' + room + ',min(' + room + ',' + piecewise(tl.keyframes, prop, 'it') + '))';
    pre.push("zoompan=z='" + z + "':x='iw/2+(" + shift('x') + ")*iw-iw/zoom/2':y='ih/2+(" + shift('y') + ")*ih-ih/zoom/2':d=1:s=" + tl.width + 'x' + tl.height + ':fps=' + fps);
  }
  const face = font ?? systemFont();
  for (const c of tl.captions ?? [])
    pre.push("drawtext=text='" + drawSafe(c.text) + "'" + (face ? ":fontfile='" + face + "'" : '') + ':fontcolor=white:fontsize=h/22:borderw=h/360:bordercolor=black@0.9:x=(w-text_w)/2:y=h*0.84-text_h/2' + ":enable='between(t," + n6(c.t) + ',' + n6(c.t + c.dur) + ")'");
  const v = [...holds, picture + (pre.length ? pre.join(',') + ',' : '') + 'split=' + rows.length + rows.map((r) => '[vs' + r.index + ']').join('')];
  const a = [];
  if (audio) {
    const terms = (tl.audio?.ranges ?? []).map((r) => n6(r.gainDb) + '*min(max(0,min(1,(t-' + n6(r.from - RAMP) + ')/' + RAMP + ')),max(0,min(1,(' + n6(r.to + RAMP) + '-t)/' + RAMP + ')))');
    const db = [String(n6(tl.audio?.gainDb ?? 0)), ...terms].join('+');
    a.push("[0:a:0]aresample=48000,volume=eval=frame:volume='pow(10,(" + db + ")/20)',asplit=" + rows.length + rows.map((r) => '[as' + r.index + ']').join(''));
  }
  for (const r of rows) {
    const f0 = Math.round(r.in * fps),
      f1 = Math.round(r.out * fps);
    v.push('[vs' + r.index + ']trim=start_frame=' + f0 + ':end_frame=' + f1 + ',setpts=PTS-STARTPTS' + (r.hold > 0 ? ',tpad=stop_mode=clone:stop_duration=' + n6(r.hold) : '') + ',fps=' + fps + ',format=yuv420p,setsar=1[v' + r.index + ']');
    if (audio) a.push('[as' + r.index + ']atrim=start=' + n6(f0 / fps) + ':end=' + n6(f1 / fps) + ',asetpts=PTS-STARTPTS' + (r.hold > 0 ? ',apad=pad_dur=' + n6(r.hold) : '') + '[a' + r.index + ']');
  }
  const total = duration(tl);
  const joined = rows.map((r) => '[v' + r.index + ']' + (audio ? '[a' + r.index + ']' : '')).join('') + 'concat=n=' + rows.length + ':v=1:a=' + (audio ? 1 : 0) + '[vout]' + (audio ? '[ac]' : '');
  const graph = [...v, ...a, joined];
  if (audio) {
    const fades = [];
    if (tl.audio?.fadeIn > 0) fades.push('afade=t=in:st=0:d=' + n6(tl.audio.fadeIn));
    if (tl.audio?.fadeOut > 0) fades.push('afade=t=out:st=' + n6(Math.max(0, total - tl.audio.fadeOut)) + ':d=' + n6(tl.audio.fadeOut));
    graph.push('[ac]' + (fades.length ? fades.join(',') : 'anull') + '[aout]');
  }
  return [
    '-i', source,
    '-filter_complex', graph.join(';'),
    '-map', '[vout]', ...(audio ? ['-map', '[aout]'] : []),
    '-map_metadata', '-1',
    ...(nvenc ? ['-c:v', 'h264_nvenc', '-preset', 'p5', '-cq', '19'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18']),
    '-pix_fmt', 'yuv420p', '-r', String(fps),
    ...(audio ? ['-c:a', 'aac', '-b:a', '192k', '-ar', '48000'] : []),
    '-t', n6(total).toString(),
    '-movflags', '+faststart', '-f', 'mp4', out,
  ];
}
