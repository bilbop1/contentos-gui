import { readFile, readdir, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { hasMarkerFile, hasStemMarker, isDeprecated } from './passes.mjs';

// The built-in source for a fresh install: the videos inside the folders the user named in
// contentos.config.json. No adapter is needed. Folders are only ever read, and a location never
// leaves this module: the desk shows the folder's own name and the file's own name, nothing more.
export const VIDEO = new Set(['.mp4', '.m4v', '.mov', '.webm']);
const SKIP =
  /^(?:\.|\$|node_modules$|system volume information$|shelved$|deprecated$|archive$|archived$|old$|rejected$|superseded$|trash$|proxies$|proxy$|renders$|render$|cache$|temp$|tmp$|adobe premiere pro auto-save$|adobe premiere pro video previews$|adobe premiere pro audio previews$|peak files$|resolve project backups$|cacheclip$|optimizedmedia$)/i;
const VERSION_STEM = /^(.*?)(?:[\s._-]+)v(\d+)(?:[\s._-]+([a-z0-9][a-z0-9._-]*))?$/i;
const PASS_DIR = /^pass[-_\s]?(\d+)$/i;

const tidy = (s) => s.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
const slugify = (s, max) =>
  s
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '');

async function packageDeprecated(dir, stem) {
  for (const name of [stem + '.package.json', 'package.json']) {
    try {
      const text = await readFile(join(dir, name), 'utf8');
      const parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
      if (isDeprecated(parsed)) return true;
      return false;
    } catch {
      // missing or unreadable
    }
  }
  return false;
}

function parseVersion(rel, stem) {
  const segments = dirname(rel) === '.' ? [] : dirname(rel).split(sep);
  let passNum = null;
  const logicalSegs = [];
  for (const seg of segments) {
    const pm = PASS_DIR.exec(seg);
    if (pm) {
      passNum = Number(pm[1]);
      continue;
    }
    logicalSegs.push(seg);
  }
  const m = VERSION_STEM.exec(stem);
  const base = m && m[1].trim() ? m[1].trim() : stem;
  const version = m ? Number(m[2]) : passNum;
  const variant = m?.[3] ? m[3] : null;
  return {
    base,
    version: Number.isFinite(version) ? version : null,
    variant,
    logicalDir: logicalSegs.join(sep),
  };
}

// Newest first. Looks a few folders deep, never follows links, and skips anything in `skip`
// (the studio's own data folder, so an export is never listed as a new video), plus deprecated,
// archived, rejected, proxy, and NLE cache folders or marker files.
export async function videosIn(folder, { depth = 3, limit = 60, skip = [], retired } = {}) {
  const avoid = skip.filter(Boolean).map((s) => resolve(s).toLowerCase());
  const inside = (p) => avoid.some((a) => p === a || p.startsWith(a + sep));
  const found = [];
  async function walk(dir, left) {
    if (hasMarkerFile(dir)) return;
    let rows;
    try {
      rows = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const r of rows) {
      if (found.length >= 5000) return;
      const full = join(dir, r.name);
      if (r.isDirectory()) {
        if (left > 0 && !SKIP.test(r.name) && !inside(full.toLowerCase())) await walk(full, left - 1);
      } else if (r.isFile() && VIDEO.has(extname(r.name).toLowerCase())) {
        const stem = basename(r.name, extname(r.name));
        if (hasStemMarker(dir,stem) || await packageDeprecated(dir,stem)) {
          retired?.push({file:full,stem});
          continue;
        }
        const st = await stat(full).catch(() => null);
        if (st?.size) found.push({ file: full, name: r.name, bytes: st.size, mtimeMs: st.mtimeMs });
      }
    }
  }
  if (!inside(resolve(folder).toLowerCase())) await walk(folder, depth);
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return { files: found.slice(0, limit), total: found.length };
}

// The same shape a private adapter returns, so the desk and the edit studio treat a watched
// folder like any other lane. Sibling version stems (ep-v1.mp4, ep-v2.mp4, ep_v3.mp4, Pass-1..N)
// collapse into one item with a stable base ID whose hero is the newest version, touching 0 files.
export async function watched(folders, options = {}) {
  const verticals = [],
    items = [],
    report = [];
  const used = new Set();
  for (const [n, folder] of folders.entries()) {
    const label = tidy(basename(resolve(folder))).slice(0, 60) || 'Videos';
    const st = await stat(folder).catch(() => null);
    if (!st?.isDirectory()) {
      report.push({ name: label, found: false, videos: 0, shown: 0 });
      continue;
    }
    let id = 'folder-' + (slugify(label, 20) || 'videos');
    if (used.has(id)) id = id.slice(0, 24) + '-' + (n + 1);
    used.add(id);
    const retired = [];
    const { files, total } = await videosIn(folder, { ...options, retired, limit: 5000 });

    // Group sibling version stems (-vN / _vN / Pass-N) under one stable base ID.
    // Unversioned files never collapse with each other (so clip.mov and clip.mp4 stay separate)
    // and retain the exact legacy path-hash itemId format for upgrade compatibility.
    const legacyId = (rel, stem) =>
      (slugify(stem, 30) || 'video') +
      '-' +
      createHash('sha256').update(resolve(folder, rel)).digest('hex').slice(0, 8);
    for (const {file,stem} of retired) items.push({
      vertical:id,id:legacyId(relative(folder,file),stem),file,title:tidy(stem),deprecated:true,
    });
    const groups = new Map();
    // Once a numbered sibling is retired, don't let the older file win
    // simply because the last delivery was removed from the candidate set.
    const retiredVersions = retired.map(({file,stem})=>parseVersion(relative(folder,file),stem));
    for (const f of files) {
      const rel = relative(folder, f.file);
      const stem = basename(f.name, extname(f.name));
      const parsed = parseVersion(rel, stem);
      const key =
        parsed.version != null
          ? 'v\0' + parsed.logicalDir.toLowerCase() + '\0' + parsed.base.toLowerCase()
          : 'u\0' + rel.toLowerCase();
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ ...f, rel, stem, ...parsed });
    }

    const collapsed = [];
    for (const members of groups.values()) {
      members.sort((a, b) => {
        const av = a.version ?? -1;
        const bv = b.version ?? -1;
        if (bv !== av) return bv - av;
        if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;
        if (!a.variant && b.variant) return -1;
        if (a.variant && !b.variant) return 1;
        return a.name.localeCompare(b.name);
      });
      const hero = members[0];
      if (hero.version != null && retiredVersions.some(r=>r.version > hero.version &&
          r.logicalDir.toLowerCase()===hero.logicalDir.toLowerCase() && r.base.toLowerCase()===hero.base.toLowerCase())) continue;
      const sameVersion = hero.version != null
        ? members.filter((m) => m.version === hero.version)
        : [hero];
      collapsed.push({ hero, members, sameVersion, supersededCount: members.length - sameVersion.length });
    }
    collapsed.sort((a, b) => b.hero.mtimeMs - a.hero.mtimeMs);

    // Limit episodes only after resolving versions. Touching many old files
    // cannot evict a newer cut from its own group.
    collapsed.splice(options.limit ?? 60);
    report.push({ name: label, found: true, videos: total, shown: collapsed.length });
    verticals.push({
      id,
      label,
      priority: n + 1,
      tagline: collapsed.length === 1 ? '1 video in this folder' : collapsed.length + ' videos in this folder',
    });

    for (const { hero, members, sameVersion } of collapsed) {
      const within = hero.logicalDir ? tidy(hero.logicalDir.split(sep).join(' / ')) : '';
      const stableKey = resolve(folder, hero.logicalDir, hero.base.toLowerCase());
      const itemId =
        hero.version == null
          ? legacyId(hero.rel, hero.stem)
          : (slugify(hero.base, 30) || 'video') +
            '-' +
            createHash('sha256').update(stableKey).digest('hex').slice(0, 8);
      const legacyIds =
        hero.version == null
          ? []
          : [...new Set(members.map((m) => legacyId(m.rel, m.stem)).filter((lid) => lid !== itemId))];
      const subtitleParts = [within ? 'In ' + within : '', hero.version != null ? 'v' + hero.version : ''].filter(Boolean);
      const takes =
        sameVersion.length > 1
          ? sameVersion.map((m) => ({
              label: 'v' + m.version + (m.variant ? '-' + m.variant : ''),
              file: m.file,
            }))
          : undefined;
      items.push({
        id: itemId,
        vertical: id,
        watched: true, version: hero.version,
        ...(legacyIds.length ? { legacyIds } : {}),
        title: tidy(hero.base).slice(0, 120) || 'Video',
        subtitle: subtitleParts.length ? subtitleParts.join(' · ') : undefined,
        file: hero.file,
        ...(takes ? { takes } : {}),
        owner: true,
        status: { tone: 'info', label: 'Yours to check' },
        receipt: 'From your ' + label + ' folder',
        verdict:
          'This one came straight from your ' +
          label +
          " folder. Watch it, then approve it, or open it in Edit and say what's wrong while it plays.",
        ifSkipped: 'It stays here until you decide.',
        recommendation: { action: 'watch', label: 'Watch it first' },
      });
    }
  }
  return { verticals, items, folders: report };
}
