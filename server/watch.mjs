import { readdir, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';

// The built-in source for a fresh install: the videos inside the folders the user named in
// contentos.config.json. No adapter is needed. Folders are only ever read, and a location never
// leaves this module: the desk shows the folder's own name and the file's own name, nothing more.
export const VIDEO = new Set(['.mp4', '.m4v', '.mov', '.webm']);
const SKIP = /^(?:\.|\$|node_modules$|system volume information$)/i;
const tidy = (s) => s.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
const slugify = (s, max) =>
  s
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '');

// Newest first. Looks a few folders deep, never follows links, and skips anything in `skip`
// (the studio's own data folder, so an export is never listed as a new video).
export async function videosIn(folder, { depth = 3, limit = 60, skip = [] } = {}) {
  const avoid = skip.filter(Boolean).map((s) => resolve(s).toLowerCase());
  const inside = (p) => avoid.some((a) => p === a || p.startsWith(a + sep));
  const found = [];
  async function walk(dir, left) {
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
// folder like any other lane.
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
    const { files, total } = await videosIn(folder, options);
    report.push({ name: label, found: true, videos: total, shown: files.length });
    verticals.push({ id, label, priority: n + 1, tagline: total === 1 ? '1 video in this folder' : total + ' videos in this folder' });
    for (const f of files) {
      const rel = relative(folder, f.file);
      const stem = basename(f.name, extname(f.name));
      const within = dirname(rel) === '.' ? '' : tidy(dirname(rel).split(sep).join(' / '));
      items.push({
        id: (slugify(stem, 30) || 'video') + '-' + createHash('sha256').update(resolve(folder, rel)).digest('hex').slice(0, 8),
        vertical: id,
        title: tidy(stem).slice(0, 120) || 'Video',
        subtitle: within ? 'In ' + within : undefined,
        file: f.file,
        owner: true,
        status: { tone: 'info', label: 'Yours to check' },
        receipt: 'From your ' + label + ' folder',
        verdict: 'This one came straight from your ' + label + " folder. Watch it, then approve it, or open it in Edit and say what's wrong while it plays.",
        ifSkipped: 'It stays here until you decide.',
        recommendation: { action: 'watch', label: 'Watch it first' },
      });
    }
  }
  return { verticals, items, folders: report };
}
