import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile, stat, link, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { requireValue, find, field } from './model.mjs';
import { checksum, probe } from './media.mjs';
import { formats, zoneIssues } from '../studio/rules.mjs';
import { readJSON, root } from './config.mjs';

export const zones = readJSON(join(root, 'config/safezones.json'));
const cache = (files, m) => join(files, 'cache', m.hash);
export const thumb = (files, m, second) => join(cache(files, m), String(second + 1) + '.jpg');
const fingerprintSize = 16 * 12;
const jobs = new Map();
function once(key, fn) {
  if (!jobs.has(key))
    jobs.set(
      key,
      fn().finally(() => jobs.delete(key)),
    );
  return jobs.get(key);
}
export async function ffmpeg(c, name, args) {
  let tool = c.tools.ffmpeg;
  args = [
    '-nostdin',
    '-hide_banner',
    '-nostats',
    '-y',
    '-threads',
    '1',
    '-filter_threads',
    '1',
    '-protocol_whitelist',
    'file',
    ...args,
  ];
  if (c.queue.kind === 'contentos-sched') {
    args = [
      '-B',
      join(c.queue.path, 'sched.py'),
      'run',
      '--name',
      name,
      '--lane',
      'contentos-gui',
      '--weight',
      '1',
      '--kind',
      'gpu',
      '--threads',
      '2',
      '--',
      tool,
      ...args,
    ];
    tool = c.tools.python;
  } else if (c.queue.kind === 'module') {
    const { pathToFileURL } = await import('node:url');
    const mod = await import(pathToFileURL(c.queue.module));
    requireValue(typeof mod.run === 'function', 'Configure the media queue runner.', 503);
    return mod.run({ tool, args, name });
  }
  try {
    const { stdout, stderr } = await promisify(execFile)(tool, args, {
      windowsHide: true,
      maxBuffer: 8 * 1024 ** 2,
    });
    return stdout + stderr;
  } catch (e) {
    console.error(name, 'failed', e.code, String(e.stderr).slice(-600));
    requireValue(false, 'Media processing failed. Check the configured queue and FFmpeg.', 503);
  }
}
export function inspectVideo(c, files, m) {
  const dir = cache(files, m);
  return once(dir, async () => {
    await mkdir(dir, { recursive: true });
    const manifest = join(dir, 'strip.json');
    if (existsSync(manifest) && existsSync(thumb(files, m, 0)) && existsSync(join(dir, 'frames.bin')))
      return readJSON(manifest);
    const audio = m.audio.length
      ? ['-map', '0:a:0', '-af', 'ebur128=framelog=verbose', '-f', 'null', '-']
      : [];
    const log = await ffmpeg(c, 'review-strip-' + m.hash.slice(0, 8), [
      '-i',
      join(files, m.hash),
      '-map',
      '0:V:0',
      '-vf',
      'fps=1:start_time=0:round=up,scale=160:-2',
      '-q:v',
      '4',
      join(dir, '%d.jpg'),
      '-map',
      '0:V:0',
      '-vf',
      'scale=16:12,format=gray',
      '-fps_mode',
      'passthrough',
      '-f',
      'rawvideo',
      join(dir, 'frames.bin'),
      ...audio,
    ]);
    const frames = (await stat(join(dir, 'frames.bin'))).size / fingerprintSize;
    requireValue(
      Number.isSafeInteger(frames) && frames > 0 && existsSync(thumb(files, m, 0)),
      'No frames extracted.',
      422,
    );
    const lufs = log.match(/I[:]\s+(-?\d+\.?\d*) LUFS/)?.[1];
    let strip = 1;
    while (existsSync(thumb(files, m, strip))) strip++;
    const result = { frames, strip, lufs: lufs == null ? null : Number(lufs) };
    await writeFile(manifest, JSON.stringify(result));
    return result;
  });
}
export function cardFor(c, b) {
  return c.cards.find((x) => x.id === b.id || x.name.toLowerCase() === b.name.toLowerCase());
}
export async function analyze(c, files, m, b) {
  if (m.type !== 'video/mp4') return m;
  const analysis = await inspectVideo(c, files, m);
  const card = cardFor(c, b);
  Object.assign(m, analysis, { focal: card?.focalRegions ?? {}, target: card?.lufs });
  m.warnings = [];
  if (m.target != null && m.lufs != null && Math.abs(m.target - m.lufs) > 2)
    m.warnings.push('Loudness outside target.');
  if (m.variable || m.fps < 23 || m.fps > 120) m.warnings.push('Check frame timing.');
  if (!m.audio.length) m.warnings.push('No audio stream.');
  m.overlap = Object.fromEntries(Object.keys(zones).map((p) => [p, zoneIssues(m.focal, zones[p])]));
  return m;
}
function validFrame(m, n) {
  return m.fps > 0 && !m.variable && Number.isSafeInteger(n) && n >= 0 && n < m.frames;
}
export async function suggest(files, source, target, n) {
  if (!validFrame(source, n) || target.variable || !target.fps || source.brand !== target.brand) return null;
  if (![source, target].every((m) => existsSync(join(cache(files, m), 'frames.bin')))) return null;
  const [from, to] = await Promise.all(
    [source, target].map((m) => readFile(join(cache(files, m), 'frames.bin'))),
  );
  // Compare the pinned image itself. Never infer a match just from a clip's duration.
  if (from.length !== source.frames * fingerprintSize || to.length !== target.frames * fingerprintSize)
    return null;
  let best = Infinity,
    second = Infinity,
    frame = null;
  const start = n * fingerprintSize;
  for (let j = 0; j < to.length; j += fingerprintSize) {
    let diff = 0;
    for (let k = 0; k < fingerprintSize; k++) {
      diff += Math.abs(from[start + k] - to[j + k]);
      if (diff > second) break;
    }
    if (diff < best) {
      second = best;
      best = diff;
      frame = j / fingerprintSize;
    } else if (diff < second) second = diff;
  }
  return best / fingerprintSize <= 1.5 && second > best + 8 && validFrame(target, frame) ? frame : null;
}

export function comment(s, input, operator) {
  const notes = (s.notes ??= []);
  if (input.resolve) {
    const old = find(notes, input.resolve);
    old.resolvedAt = Date.now();
    return old;
  }
  const { media, frame, x, y } = input;
  const m = find(s.media, media);
  requireValue(validFrame(m, frame), 'Choose an exact frame on constant-rate video.');
  const old = input.from && find(notes, input.from);
  const d = find(s.drafts, old?.draft ?? input.draft);
  requireValue(
    d.brand === m.brand &&
      d.variants.some((v) => v.media === media && v.platform === (old?.platform ?? input.platform)),
    'Select the current cut for this destination.',
  );
  if (old)
    requireValue(
      input.accept === true &&
        old.mediaHash !== m.hash &&
        !old.resolvedAt &&
        !notes.some((r) => r.relinkedFrom === old.id && r.mediaHash === m.hash),
      'Confirm a new link only once.',
    );
  requireValue(
    [x, y].every((v) => v == null || (Number.isFinite(v) && v >= 0 && v <= 1)),
    'Invalid position.',
  );
  const row = {
    id: randomUUID(),
    draft: d.id,
    platform: old?.platform ?? input.platform,
    media,
    mediaHash: m.hash,
    frame,
    fps: m.fps,
    seconds: frame / m.fps,
    x: old?.x ?? x,
    y: old?.y ?? y,
    author: operator,
    at: Date.now(),
    text: old?.text ?? field(input.text, 'note', 3000).trim(),
    relinkedFrom: old?.id,
  };
  notes.push(row);
  return row;
}

export function framing(m, focal = {}) {
  const width = 2 * Math.floor((m.height * 9) / 32);
  const regions = Object.values(focal);
  const left = regions.length ? Math.min(...regions.map((r) => r[0])) : 0.5;
  const right = regions.length ? Math.max(...regions.map((r) => r[0] + r[2])) : 0.5;
  const x =
    2 * Math.floor(Math.max(0, Math.min(m.width - width, ((left + right) * m.width) / 2 - width / 2)) / 2);
  const transformed = Object.fromEntries(
    Object.entries(focal).map(([name, [a, b, w, h]]) => [
      name,
      [(a * m.width - x) / width, b, (w * m.width) / width, h],
    ]),
  );
  return {
    width,
    x,
    focal: transformed,
    lost: regions.length > 0 && (left * m.width < x || right * m.width > x + width),
  };
}
export async function generate(c, files, s, id, input) {
  const d = find(s.drafts, id),
    brand = find(s.brands, d.brand);
  const m = find(s.media, d.variants.find((v) => v.platform === 'long')?.media);
  const { platforms, start = 0, end = m.seconds } = input;
  requireValue(m.type === 'video/mp4' && m.width > m.height && m.height >= 32, 'Choose a landscape master.');
  requireValue(
    Array.isArray(platforms) &&
      platforms.length &&
      platforms.length <= 3 &&
      new Set(platforms).size === platforms.length &&
      platforms.every((p) => ['shorts', 'reels', 'tiktok'].includes(p) && brand.accounts[formats[p].network]),
    'Choose configured vertical destinations.',
  );
  requireValue(
    Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end <= m.seconds && end > start,
    'Check excerpt times.',
  );
  const crop = framing(m, m.focal);
  const master = join(files, m.hash);
  requireValue((await checksum(master)) === m.hash, 'Restore the original master.', 409);
  const created = [];
  for (const platform of platforms) {
    const key = createHash('sha256')
      .update(JSON.stringify([m.hash, platform, crop, start, end]))
      .digest('hex');
    const prev = d.variants.find((v) => v.platform === platform);
    if (prev?.generation?.key === key) continue;
    requireValue(!prev, 'A destination already exists. Keep or remove it explicitly.', 409);
    const item = await once(join(files, key), async () => {
      const temp = join(files, randomUUID() + '.mp4');
      try {
        const encoder = c.queue.kind === 'contentos-sched' ? 'h264_nvenc' : 'libx264';
        await ffmpeg(c, 'vertical-' + platform + '-' + key.slice(0, 8), [
          '-ss',
          String(start),
          '-i',
          master,
          '-t',
          String(end - start),
          '-map',
          '0:V:0',
          '-map',
          '0:a:0?',
          '-map_metadata',
          '-1',
          '-vf',
          'crop=' + crop.width + ':ih:' + crop.x + ':0,scale=1080:1920,setsar=1',
          '-c:v',
          encoder,
          '-threads',
          '2',
          '-pix_fmt',
          'yuv420p',
          '-c:a',
          'aac',
          '-movflags',
          '+faststart',
          temp,
        ]);
        const hash = await checksum(temp),
          target = join(files, hash);
        if (!existsSync(target)) await link(temp, target);
        requireValue((await checksum(target)) === hash, 'Existing media failed integrity check.', 409);
        const data = await probe(target, c.tools.ffprobe);
        requireValue(
          data.width === 1080 && data.height === 1920 && (!m.audio.length || data.audio.length),
          'Incomplete crop.',
        );
        return { hash, bytes: (await stat(target)).size, ...data };
      } finally {
        await unlink(temp).catch(() => {});
      }
    });
    const video = await analyze(
      c,
      files,
      { ...item, id: randomUUID(), brand: d.brand, name: platform + '-' + key.slice(0, 8) + '.mp4' },
      brand,
    );
    video.focal = crop.focal;
    video.overlap[platform] = zoneIssues(crop.focal, zones[platform]);
    const generation = { key, master: m.hash, start, end, lost: crop.lost, checks: [], copyReady: false };
    created.push({
      video,
      variant: {
        platform,
        handle: brand.accounts[formats[platform].network],
        media: video.id,
        title: d.title,
        caption: d.caption,
        captionCustom: false,
        titleCustom: false,
        comment: '',
        when: '',
        checked: false,
        decision: null,
        generation,
      },
    });
  }
  return created;
}
