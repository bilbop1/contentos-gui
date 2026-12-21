import { createReadStream, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, basename, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import { randomUUID } from 'node:crypto';
import { checksum } from './media.mjs';
import { requireValue } from './model.mjs';
import { watched } from './watch.mjs';
import { episodeManifests } from './sources/shared-channel.mjs';
import { packageFor } from './package.mjs';
import { hasMarkerFile, hasStemMarker, isDeprecated } from './passes.mjs';

// Read-only index of finished work on disk. The browser only ever sees opaque SHA-256 keys.
// Operator adapters list files; paths never leave this module.
const run = promisify(execFile);
const types = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};
export const digest = /^[0-9a-f]{64}$/;
const slug = /^[a-z0-9][a-z0-9._-]{0,95}$/;
const tones = new Set(['pass', 'hold', 'fail', 'info', 'run']);
const actions = new Set(['approve', 'fix', 'hold', 'watch']);
const text = (v, max = 400) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const num = (v) => (Number.isFinite(v) ? v : undefined);

function tone(v) {
  return tones.has(v) ? v : 'info';
}
function status(s) {
  if (!s || typeof s !== 'object') return undefined;
  return { tone: tone(s.tone), label: text(s.label, 40) ?? '' };
}

// Only compare explicit version siblings of the same deliverable. A newer
// render is a reason to stop, never permission to borrow the old package.
function versionOf(file) {
  const m = /^(.*?[._ -])v(\d+)([._ -].*)$/i.exec(basename(file));
  return m && { family: (m[1]+m[3]).toLowerCase(), number: Number(m[2]) };
}

async function newerSibling(file) {
  const current = versionOf(file);
  if (!current) return false;
  const names = await readdir(dirname(file), {withFileTypes:true}).catch(()=>null);
  if (!names) return true;
  return names.some(entry => {
    if (!entry.isFile()) return false;
    const other = versionOf(entry.name);
    return other?.family === current.family && other.number > current.number;
  });
}

export function artifacts(config, dir, { ttl = 30000, tools = config.tools, cuts } = {}) {
  const posters = join(dir, 'posters');
  const cacheFile = join(dir, 'artifacts.json');
  mkdirSync(posters, { recursive: true });
  let cache = null,
    pending = null,
    index = null,
    builtAt = 0,
    warm = null;
  let lastConfigMtime = config._configFile
    ? statSync(config._configFile, { throwIfNoEntry: false })?.mtimeMs ?? 0
    : 0;
  let files = new Map(); // hash -> { file, bytes, mtimeMs, type }
  const jobs = new Map();

  function syncWatchFolders() {
    const cfgFile = config._configFile;
    if (!cfgFile || !config.watchFolders) return false;
    const st = statSync(cfgFile, { throwIfNoEntry: false });
    if (!st || st.mtimeMs === lastConfigMtime) return false;
    lastConfigMtime = st.mtimeMs;
    try {
      const parsed = JSON.parse(readFileSync(cfgFile, 'utf8').replace(/^\uFEFF/, ''));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
      const raw = parsed.watchFolders;
      if (!Array.isArray(raw) || !raw.every((x) => typeof x === 'string' && x.trim().length > 0)) return false;
      const base = config._configBase ?? process.cwd();
      const seen = new Set();
      const unique = [];
      for (const entry of raw) {
        const full = resolve(base, entry.trim());
        const key = process.platform === 'win32' ? full.toLowerCase() : full;
        if (seen.has(key)) continue;
        seen.add(key);
        unique.push(full);
      }
      if (unique.length > 24) return false;
      config.watchFolders = unique;
      return true;
    } catch {
      // keep previous watchFolders if file is mid-edit or invalid
    }
    return false;
  }

  async function loadCache() {
    if (cache) return cache;
    try {
      cache = JSON.parse(await readFile(cacheFile, 'utf8'));
      if (!cache || typeof cache !== 'object' || Array.isArray(cache)) cache = {};
    } catch {
      cache = {};
    }
    return cache;
  }
  async function saveCache() {
    const temp = cacheFile + '.' + randomUUID() + '.part';
    await writeFile(temp, JSON.stringify(cache));
    await rename(temp, cacheFile);
  }

  async function probe(file, type) {
    if (type === 'image/svg+xml') {
      const head = (await readFile(file, 'utf8')).slice(0, 2000);
      const box = /viewBox="\s*[\d.-]+[\s,]+[\d.-]+[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(head);
      return box ? { width: Math.round(+box[1]), height: Math.round(+box[2]) } : {};
    }
    try {
      const { stdout } = await run(
        tools.ffprobe,
        [
          '-v',
          'error',
          '-threads',
          '1',
          '-select_streams',
          'v:0',
          '-show_entries',
          'stream=width,height,avg_frame_rate,r_frame_rate,nb_frames:stream_side_data=rotation:format=duration',
          '-of',
          'json',
          file,
        ],
        { windowsHide: true, timeout: 15000 },
      );
      const { streams = [], format = {} } = JSON.parse(stdout);
      const s = streams[0] ?? {};
      let { width, height } = s;
      if (s.side_data_list?.some((d) => Math.abs(d.rotation) === 90)) [width, height] = [height, width];
      const rate = (v) => {
        const [x, y] = String(v ?? '0/0').split('/').map(Number);
        return y ? x / y : 0;
      };
      const avg = rate(s.avg_frame_rate),
        nominal = rate(s.r_frame_rate);
      const fps = nominal && Math.abs(nominal - avg) / nominal < 0.02 ? nominal : avg;
      const seconds = type.startsWith('video/') ? Number(format.duration) || 0 : 0;
      return {
        width,
        height,
        ...(seconds && { seconds, fps: fps > 0 && fps <= 1000 ? fps : undefined, frames: Number(s.nb_frames) || undefined }),
      };
    } catch {
      return {};
    }
  }

  async function fingerprint(file, map, expectedHash) {
    const type = types[extname(file).toLowerCase()];
    if (!type) return null;
    let st;
    try {
      st = await stat(file);
    } catch {
      return null;
    }
    if (!st.isFile() || !st.size) return null;
    const key = file + '|' + st.size + '|' + st.mtimeMs;
    const c = await loadCache();
    if (!c[key]) {
      const hash = await checksum(file);
      c[key] = { hash, probe: 2, ...(await probe(file, type)) };
      c.dirty = true;
    } else if (c[key].probe !== 2) {
      c[key] = { hash: c[key].hash, probe: 2, ...(await probe(file, type)) };
      c.dirty = true;
    }
    const meta = c[key];
    if (expectedHash != null && meta.hash !== expectedHash) return null;
    map.set(meta.hash, { file, bytes: st.size, mtimeMs: st.mtimeMs, type });
    return { hash: meta.hash, type, bytes: st.size, ...meta };
  }

  const media = (m, extra = {}) =>
    m && {
      hash: m.hash,
      type: m.type,
      kind: m.type.startsWith('video/') ? 'video' : 'image',
      width: m.width,
      height: m.height,
      seconds: m.seconds,
      fps: m.fps,
      frames: m.frames,
      poster: '/api/artifacts/' + m.hash + '/poster',
      stream: '/api/artifacts/' + m.hash + '/stream',
      ...extra,
    };

  function markers(list) {
    return (Array.isArray(list) ? list : [])
      .filter((m) => m && Number.isFinite(m.seconds) && m.seconds >= 0 && text(m.label))
      .slice(0, 64)
      .map((m) => ({
        seconds: m.seconds,
        label: text(m.label, 200),
        kind: ['note', 'beat', 'impact'].includes(m.kind) ? m.kind : 'note',
        author: text(m.author, 60),
      }));
  }

  async function build() {
    if (!config.artifacts && !config.watchFolders) return { available: true, verticals: [], items: [], agents: [], total: 0 };
    let raw;
    try {
      raw = config.watchFolders
        ? await watched(config.watchFolders, { skip: [config.dataDir] })
        : await (await import(pathToFileURL(config.artifacts).href)).read({
            // Let adapters skip broken candidates without indexing discarded files.
            verifyMedia: (file, expected) => fingerprint(file, new Map(), expected),
          });
    } catch {
      files = new Map();
      return { available: false, verticals: [], items: [], agents: [], total: 0 };
    }
    const map = new Map(), archived = [], freshness = [];
    const verticals = (raw?.verticals ?? [])
      .filter((v) => v && slug.test(v.id) && text(v.label))
      .map((v, i) => ({
        id: v.id,
        label: text(v.label, 60),
        priority: Number.isFinite(v.priority) ? v.priority : 100 + i,
        ...(v.niche || v.category ? { niche: text(v.niche || v.category, 60) } : {}),
        tagline: text(v.tagline, 140),
        sample: !!v.sample,
      }));
    const known = new Set(verticals.map((v) => v.id));
    const items = [];
    const candidates = new Map(), shelved = new Set();
    // Read the episode decision before indexing any stream. The shared list
    // contains previews and masters, so its last hash is not a version number.
    const retired = new Map();
    for (const source of config.sources ?? []) {
      if (source.kind !== 'shared-channel' || !known.has(source.id)) continue;
      const manifests = await episodeManifests(source).catch(()=>null);
      if (!manifests) {
        freshness.push({id:source.id,reason:'The episode list could not be checked.'});
        retired.set(source.id,'unavailable');
        continue;
      }
      for (const [key,episode] of manifests) {
        if (isDeprecated(episode)) retired.set(source.id+'.'+key,
          episode.shelved || episode.status==='shelved' || episode.lifecycle==='shelved' ? 'shelved' : 'deprecated');
      }
    }
    const archive = (it, lifecycle, hash, receipt) => {
      const id = it.vertical + '.' + it.id;
      if (hash && archived.some(row=>row.id===id && row.hash===hash)) return;
      archived.push({ id, vertical:it.vertical, title:text(it.title,120) ?? it.id,
        archived:true, owner:false, lifecycle, hash:digest.test(hash) ? hash : undefined, receipt, kind:'notice' });
    };
    for (const it of raw?.items ?? []) {
      if (!it || !slug.test(it.id ?? '') || !known.has(it.vertical) || typeof it.file !== 'string') continue;
      const id = it.vertical + '.' + it.id;
      if (retired.has(it.vertical)) continue;
      if (retired.has(id)) {
        archive(it,retired.get(id),it.expectedHash);
        continue;
      }
      if (isDeprecated(it) || hasMarkerFile(dirname(it.file)) || hasStemMarker(dirname(it.file),basename(it.file,extname(it.file)))) {
        const state = it.lifecycle ?? it.state ?? it.status?.label ?? it.status;
        const lifecycle = it.shelved ? 'shelved' : it.superseded ? 'superseded' :
          ['shelved','superseded','archived','rejected'].includes(state) ? state : 'deprecated';
        if (lifecycle==='shelved') shelved.add(id);
        archive(it, lifecycle, it.expectedHash, text(it.archiveReason,160));
        continue;
      }
      const version = Number.isSafeInteger(it.version) ? it.version : versionOf(it.file)?.number ?? null;
      const old = candidates.get(id);
      if (old && old.version > version) {
        archive(it,'superseded',it.expectedHash);
        continue;
      }
      if (old) archive(old.it,'superseded',old.it.expectedHash);
      candidates.set(id,{it,version});
    }
    for (const [id,{it,version}] of candidates) {
      if (shelved.has(id)) continue;
      const stale = reason => {
        freshness.push({id,reason});
        archive(it,'superseded',it.expectedHash,reason);
      };
      if (!it.watched && types[extname(it.file).toLowerCase()]?.startsWith('video/') && (await newerSibling(it.file) || (it.master?.file && await newerSibling(it.master.file)))) {
        stale('A newer render needs verification.');
        continue;
      }
      const main = await fingerprint(it.file, map, it.expectedHash);
      if (!main) {
        if (it.expectedHash) stale('The registered file is missing or changed.');
        continue;
      }
      // A review copy can have a separate upload original. Both are pinned by the
      // operator, and a missing or changed original must never fall back to the preview.
      let master;
      if (it.master) {
        const m = it.expectedHash && it.master.expectedHash && typeof it.master.file === 'string' &&
          await fingerprint(it.master.file, map, it.master.expectedHash);
        if (m && m.type === 'video/mp4' &&
            main.frames && main.frames === m.frames && main.fps && main.fps === m.fps &&
            main.width * m.height === main.height * m.width) {
          master = media(m);
        }
      }
      const takes = [];
      const seenTakes = new Set();
      for (const t of Array.isArray(it.takes) ? it.takes : []) {
        if (!t || isDeprecated(t) || typeof t.file !== 'string') continue;
        const m = t.file === it.file ? main : await fingerprint(t.file, map);
        if (!m || seenTakes.has(m.hash)) continue;
        seenTakes.add(m.hash);
        takes.push(media(m, { label: text(t.label, 24) ?? '', posterAt: num(t.posterAt), markers: markers(t.markers) }));
      }
      const extra = async (file) => (typeof file === 'string' ? media(await fingerprint(file, map)) : undefined);
      const post = it.post && typeof it.post === 'object'
        ? {
            platform: ['facebook', 'youtube', 'shorts', 'instagram', 'x'].includes(it.post.platform) ? it.post.platform : 'youtube',
            account: text(it.post.account, 80),
            pageId: it.post.pageId == null ? undefined : text(it.post.pageId, 32) ?? '',
            avatar: await extra(it.post.avatar),
            title: text(it.post.title, 200),
            copy: text(it.post.copy, 5000),
            comment: text(it.post.comment, 2000),
            format: it.post.format === 'text' ? 'text' : undefined,
            link: /^https:\/\/\S+$/.test(it.post.link ?? '') ? text(it.post.link, 500) : undefined,
            copyStatus: text(it.post.copyStatus, 160),
            provenance: text(it.post.provenance, 300),
            rights: status(it.post.rights) && { ...status(it.post.rights), line: text(it.post.rights.line, 200) },
            gate: (Array.isArray(it.post.gate) ? it.post.gate : [])
              .map((g) => ({ rule: text(g.rule, 80) ?? '', tone: tone(g.tone), note: text(g.note, 200) })),
          }
        : undefined;
      const compare =
        it.compare &&
        typeof it.compare === 'object' &&
        !isDeprecated(it.compare) &&
        typeof it.compare.file === 'string' &&
        it.compare.file !== it.file
          ? { media: await extra(it.compare.file), label: text(it.compare.label, 80), reveal: text(it.compare.reveal, 120) }
          : undefined;
      items.push({
        id: it.vertical + '.' + it.id,
        vertical: it.vertical,
        title: text(it.title, 120) ?? it.id,
        subtitle: text(it.subtitle, 160),
        group: text(it.group, 60),
        ...media(main),
        ...(it.master ? { master: master ?? null } : {}),
        ...(typeof it.project === 'string' && slug.test(it.project) && !it.project.startsWith('item-') &&
          it.project.length <= 80 ? { projectId: it.project } : {}),
        posterAt: num(it.posterAt),
        owner: !!it.owner,
        perimeter: !!it.perimeter,
        blocked: it.master && !master ? 'The upload original is missing or changed. Check the file first.' : text(it.blocked, 160),
        status: status(it.status) ?? { tone: 'info', label: '' },
        receipt: text(it.receipt, 160),
        receipts: (Array.isArray(it.receipts) ? it.receipts : [])
          .slice(0, 12)
          .map((r) => ({ label: text(r.label, 40) ?? '', value: text(r.value, 120) ?? '', tone: r.tone ? tone(r.tone) : undefined })),
        recommendation: it.recommendation && {
          action: actions.has(it.recommendation.action) ? it.recommendation.action : 'watch',
          label: text(it.recommendation.label, 80) ?? '',
          why: text(it.recommendation.why, 240),
          note: text(it.recommendation.note, 240),
        },
        verdict: text(it.verdict, 240),
        ifSkipped: text(it.ifSkipped, 200),
        markers: markers(it.markers),
        takes: takes.length ? takes : undefined,
        hero: Number.isInteger(it.hero) && takes[it.hero] ? it.hero : 0,
        post,
        compare: compare?.media ? compare : undefined,
        modes: ['cut', ...(compare?.media || takes.length > 1 ? ['compare'] : []), 'crop', ...(post ? ['post'] : [])],
      });
      const item = items.at(-1);
      const legacyIds = Array.isArray(it.legacyIds)
        ? it.legacyIds.filter((lid) => typeof lid === 'string' && slug.test(lid)).map((lid) => it.vertical + '.' + lid)
        : [];
      if (it.watched || legacyIds.length) {
        Object.defineProperties(item, {
          _watched: { value: !!it.watched },
          _legacyIds: { value: legacyIds },
        });
      }
      await packageFor(it,item,map,join(dir,'verifier-receipts'));
      if (item._deprecated) {
        archive(it,'deprecated',item.hash);
        items.pop();
        continue;
      }
      if (item.kind === 'video' && cuts) {
        if (it.master && !master && it.requirePair) {
          stale('The registered master is missing or changed.');
          items.pop();
          continue;
        }
        const verified = (!item._mismatchedPackage || !!it.expectedHash) && (!it.master || !!master);
        const {older,history} = cuts.registerCut(item,version,verified);
        for (const row of history) archive({...it,title:it.historyTitle ?? it.title},'superseded',row.sha256);
        if (older) {
          freshness.push({id,reason:'An earlier cut was withheld. Check the latest registration.'});
          items.pop();
          continue;
        }
        const previous = new Set(history.flatMap(r=>[r.sha256,r.master]).filter(Boolean));
        if (item.takes) {
          item.takes = item.takes.filter(t=>t.hash===item.hash || !previous.has(t.hash));
          if (!item.takes.some(t=>t.hash===item.hash)) item.takes.unshift(media(main));
          item.hero = Math.max(0,item.takes.findIndex(t=>t.hash===item.hash));
        }
        if (previous.has(item.compare?.media.hash)) delete item.compare;
        if (!item.compare && !(item.takes?.length>1)) item.modes=item.modes.filter(m=>m!=='compare');
      }
      if (item.post?.thumbnail?.poster) item.poster += '?at=' + item.posterAt.toFixed(3);
    }
    const agents = (raw?.agents ?? [])
      .filter((a) => a && known.has(a.vertical) && text(a.line))
      .slice(0, 24)
      .map((a) => ({ vertical: a.vertical, who: text(a.who, 80), line: text(a.line, 200), at: num(a.at) }));
    // Failed and displaced candidates must not retain a direct stream URL.
    const live = new Set(items.flatMap(i=>[i,i.master,i.post?.avatar,i.post?.thumbnail,i.compare?.media,...(i.takes??[])])
      .filter(Boolean).map(m=>m.hash));
    files = new Map([...map].filter(([hash])=>live.has(hash)));
    if (cache?.dirty) {
      delete cache.dirty;
      await saveCache().catch(() => {});
    }
    return { available: true, verticals, items, agents, total:files.size, archived, freshness };
  }

  async function list(refresh = false) {
    if (syncWatchFolders()) refresh = true;
    if (!refresh && !pending && index && Date.now() - builtAt < ttl) return index;
    if (!pending)
      pending = build()
        .then((result) => {
          index = result;
          builtAt = Date.now();
          return result;
        })
        .finally(() => {
          pending = null;
        });
    return pending;
  }

  function entry(hash) {
    requireValue(digest.test(hash ?? ''), 'No such artifact.', 404);
    const f = files.get(hash);
    requireValue(f, 'No such artifact.', 404);
    return f;
  }

  // One small frame grab at a time with one thread. Never a render.
  async function poster(hash, at, alternate = false) {
    const f = entry(hash);
    if (f.type === 'image/svg+xml') return { file: f.file, type: f.type };
    const cacheKey = hash + (alternate ? '.alt' : Number.isFinite(at) ? '.' + at.toFixed(3) : '');
    const out = join(posters, cacheKey + '.jpg');
    if (existsSync(out)) return { file: out, type: 'image/jpeg' };
    if (!jobs.has(cacheKey)) {
      const previous = [...jobs.values()].at(-1) ?? Promise.resolve();
      jobs.set(
        cacheKey,
        previous
          .catch(() => {})
          .then(async () => {
            const meta = cache && Object.values(cache).find((m) => m?.hash === hash);
            if (alternate) at = (meta?.seconds ?? 0) * .72;
            const portrait = meta && meta.height > meta.width;
            const seek = f.type.startsWith('video/')
              ? Math.max(0, Math.min(at ?? (meta?.seconds ?? 0) * 0.45, Math.max(0, (meta?.seconds ?? 0) - 0.1)))
              : null;
            const temp = join(posters, hash + '.' + randomUUID() + '.jpg');
            const scale = portrait ? 'scale=-2:min(ih\\,1280)' : 'scale=min(iw\\,1280):-2';
            await run(
              tools.ffmpeg,
              [
                '-nostdin',
                '-hide_banner',
                '-loglevel',
                'error',
                '-threads',
                '1',
                '-filter_threads',
                '1',
                ...(seek != null ? ['-ss', seek.toFixed(3)] : []),
                '-i',
                f.file,
                '-frames:v',
                '1',
                '-vf',
                scale,
                '-q:v',
                '3',
                '-y',
                temp,
              ],
              { windowsHide: true, timeout: 30000 },
            );
            await rename(temp, out).catch(async (e) => {
              await unlink(temp).catch(() => {});
              if (!existsSync(out)) throw e;
            });
          })
          .finally(() => jobs.delete(cacheKey)),
      );
    }
    try {
      await jobs.get(cacheKey);
    } catch (err) {
      if (err?.code === 'ENOENT') requireValue(false, 'Install FFmpeg to generate video thumbnails.', 503);
      requireValue(false, 'Poster unavailable.', 503);
    }
    return { file: out, type: 'image/jpeg' };
  }

  // Extract every poster once in the background so the first visit paints from cache.
  function prewarm() {
    if (warm) return warm;
    warm = list()
      .then(async (idx) => {
        for (const it of idx.items) {
          for (const m of [it, ...(it.takes ?? []), it.post?.avatar, it.compare?.media].filter(Boolean))
            await poster(m.hash, m.posterAt ?? (m === it ? it.posterAt : undefined)).catch(() => {});
        }
      })
      .catch(() => {})
      .finally(() => {
        warm = null;
      });
    return warm;
  }

  async function send(req, res, hash, kind) {
    await list();
    const f = entry(hash);
    let file = f.file,
      type = f.type,
      bytes = f.bytes;
    if (kind === 'poster' || kind === 'poster-alt') {
      const idx = await list();
      const owner = idx.items.find((i) => i.hash === hash);
      const take = idx.items.flatMap((i) => i.takes ?? []).find((t) => t.hash === hash);
      ({ file, type } = await poster(hash, owner?.post?.thumbnail?.poster ? owner.posterAt : take?.posterAt ?? owner?.posterAt, kind === 'poster-alt'));
      bytes = statSync(file).size;
    } else {
      const st = statSync(file, { throwIfNoEntry: false });
      requireValue(st && st.size === f.bytes && st.mtimeMs === f.mtimeMs, 'File changed. Reload to re-index.', 409);
    }
    let start = 0,
      end = bytes - 1;
    const range = kind === 'stream' ? req.headers.range : undefined;
    if (range) {
      const pair = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!pair || (!pair[1] && !pair[2])) return res.writeHead(416, { 'Content-Range': 'bytes */' + bytes }).end();
      if (pair[1]) {
        start = Number(pair[1]);
        if (pair[2]) end = Math.min(end, Number(pair[2]));
      } else start = Math.max(0, bytes - Number(pair[2]));
      if (start > end || start >= bytes) return res.writeHead(416, { 'Content-Range': 'bytes */' + bytes }).end();
      res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + bytes);
    }
    res.setHeader('Cache-Control', kind === 'stream' ? 'private, no-store' : 'private, max-age=86400, immutable');
    res.writeHead(range ? 206 : 200, {
      'Content-Length': end - start + 1,
      'Content-Type': type,
      'Accept-Ranges': 'bytes',
    });
    if (req.method === 'HEAD') return res.end();
    await pipeline(createReadStream(file, { start, end }), res);
  }

  // Local location of an indexed file, for server-side readers only. Never sent to a browser.
  async function file(hash) {
    await list();
    return entry(hash);
  }

  return { list, send, prewarm, file, poster };
}
