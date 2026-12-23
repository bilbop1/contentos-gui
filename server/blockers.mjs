import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename, extname, join, sep } from 'node:path';
import { jargon } from './voice.mjs';
import { requireValue } from './model.mjs';

// Everything that waits on the owner outside this app, read from one local list. The list is
// written by other tools, so it is treated as data: it is never executed, never followed to a
// file it names, and every line is stripped of markup and locations before it is shown.
// Copy-paste packs come only from folders the operator listed in the private overlay.
const BUCKETS = [
  { key: 'hands_on', id: 'hands', label: 'Hands-on', note: 'Only you can click, pay or sign in for these.' },
  { key: 'eyes_on', id: 'watch', label: 'Watch / check', note: "Quick looks. Say if it's good." },
  { key: 'greenlight', id: 'green', label: 'Green light', note: 'One word from you and it gets done.' },
];
const OTHER = { id: 'other', label: 'Everything else', note: 'Also waiting on you.' };
const PRIORITIES = ['P0', 'P1', 'P2', 'P3'];
const TEXT = new Set(['.txt', '.md']);
const MAX_BYTES = 256 * 1024;
const SECRET_NAME = /(^|[._-])(env|secret|secrets|token|tokens|password|passwords|credential|credentials)([._-]|$)|\.(key|pem|pfx)$/i;
export const SECRET_TEXT =
  /-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\b(?:gh[pousr][_]|github[_]pat[_]|sk[-]|xox[baprs]-|AI[Z]a)[\w-]{16,}|\beyJ[\w-]{10,}\.[\w-]{10,}\.|\b(?:api[ _-]?key|access[ _-]?token|password|passwd|client[ _-]?secret)\b\s*[:=]\s*\S{4,}/i;

const URL_RE = /https?:\/\/[^\s<>"'`)\]]+/gi;
// A drive letter, a home shortcut, a network share, or a rooted path with at least two parts.
const PATH_RE = /(?<![A-Za-z0-9])(?:[A-Za-z]:[\\/]|~[\\/]|\\\\)[^\s"'<>|*?`]*|(?<![\w:/.])\/(?:[\w.~+-]+\/)+[\w.~+-]*/g;
const OLD_NAMES = /\bcontentos[\s_-]+ui\b/gi;
const NAME = 'ContentOS GUI';
const trail = (s) => /[).,;:!]+$/.exec(s)?.[0] ?? '';
const host = (url) => {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return '';
  }
};
// The last part of a location, so a folder or file is named without saying where it lives.
function leaf(path) {
  const end = trail(path);
  const core = end ? path.slice(0, -end.length) : path;
  const parts = core.split(/[\\/]+/).filter((p) => p && p !== '~' && !/^[A-Za-z]:$/.test(p));
  const name = parts.at(-1) ?? '';
  return (name ? name + (/[\\/]$/.test(core) ? ' folder' : '') : 'a local folder') + end;
}
// One line of someone else's note, made safe and readable: no markup, no locations, no code names.
export function plain(raw, max = 600) {
  if (typeof raw !== 'string') return '';
  const text = raw
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/```/g, ' ')
    .replace(/[`*]/g, '')
    .replace(/\b[a-z0-9-]+-thread:\/\/\S+/gi, '')
    .replace(URL_RE, (u) => {
      const end = trail(u);
      return (host(end ? u.slice(0, -end.length) : u) || 'a link') + end;
    })
    .replace(PATH_RE, leaf)
    .replace(/([a-z])_(?=[a-z])/g, '$1 ')
    .replace(OLD_NAMES, NAME)
    .replace(/ContentOS GUI\s*\(\s*ContentOS GUI\s*\)/g, NAME)
    .replace(/^\s*#+\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? text.slice(0, text.lastIndexOf(' ', max)).replace(/[\s,;:·-]+$/, '') + '…' : text;
}
// Keeps the sentences that are plain talk. Returns what was kept and how many were left out.
export function keep(raw, max) {
  const text = plain(raw, max);
  if (!text) return { text: '', dropped: 0 };
  const parts = text.split(/(?<=[.!?])\s+/);
  const ok = parts.filter((p) => jargon(p).length === 0);
  return { text: ok.join(' '), dropped: parts.length - ok.length };
}
// A title is one phrase, so a banned phrase is cut out of it instead of dropping the title.
function headline(raw) {
  let text = plain(raw, 180);
  let dropped = 0;
  for (let n = 0; n < 6; n++) {
    const hit = jargon(text)[0];
    if (!hit) break;
    text = text.replace(hit.match, ' ').replace(/\s+/g, ' ').replace(/\s+([,.;:)])/g, '$1').trim();
    dropped++;
  }
  return { text, dropped };
}
// A shouted label reads calmer in sentence case. Mixed-case text is left alone.
function calm(s) {
  if (!s) return s;
  const letters = s.replace(/[^A-Za-z]/g, '');
  const caps = letters.replace(/[^A-Z]/g, '').length;
  return letters.length >= 3 && caps / letters.length > 0.7 ? s.slice(0, 1).toUpperCase() + s.slice(1).toLowerCase() : s;
}
function links(raw) {
  const seen = new Set();
  const out = [];
  for (const m of String(raw ?? '').matchAll(URL_RE)) {
    const end = trail(m[0]);
    const url = end ? m[0].slice(0, -end.length) : m[0];
    // Only real https pages get a button. A plain-http or local address stays text.
    if (!/^https:\/\//i.test(url) || !host(url) || seen.has(url)) continue;
    seen.add(url);
    out.push({ url, host: host(url) });
    if (out.length === 4) break;
  }
  return out;
}

// Labelled copy blocks inside a pack: a bracketed label, or a label above a fenced block.
export function blocks(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const out = [];
  let section = '';
  const rule = (l) => /^\s*[-=_]{8,}\s*$/.test(l ?? '');
  const bracket = (l) => /^\s*\[([^\]]{2,90})\]\s*$/.exec(l ?? '');
  const label = (s) => calm(plain(String(s).split(/\s+[—–-]\s+/)[0], 60).replace(/:$/, ''));
  const push = (name, body) => {
    const t = body.join('\n').replace(/^\n+|\s+$/g, '');
    if (t.trim() && out.length < 60) out.push({ section, label: label(name) || 'Text', text: t });
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const head = /^#{1,3}\s+(.+)$/.exec(line);
    if (head) {
      section = plain(head[1], 80);
      continue;
    }
    if (rule(line) && lines[i + 1]?.trim() && !rule(lines[i + 1]) && rule(lines[i + 2])) {
      section = calm(plain(lines[i + 1], 80));
      i += 2;
      continue;
    }
    if (/^\s*```/.test(line)) {
      let name = '';
      for (let k = i - 1; k >= 0 && k >= i - 3; k--)
        if (lines[k].trim()) {
          name = lines[k].trim();
          break;
        }
      const body = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) body.push(lines[i]);
      push(name, body);
      continue;
    }
    const b = bracket(line);
    if (b) {
      const body = [];
      let k = i + 1;
      // A ruled-off block may sit under a short note line or two. The block is what gets copied.
      let open = -1;
      for (let j = k; j <= k + 2 && j < lines.length && lines[j].trim() && !bracket(lines[j]); j++)
        if (rule(lines[j])) {
          open = j;
          break;
        }
      if (open >= 0) {
        for (k = open + 1; k < lines.length && !rule(lines[k]); k++) body.push(lines[k]);
        k++;
      } else for (; k < lines.length && lines[k].trim() && !bracket(lines[k]) && !rule(lines[k]); k++) body.push(lines[k]);
      push(b[1], body);
      i = k - 1;
    }
  }
  return out;
}

const off = (reason, note) => ({ available: false, reason, note, open: 0, urgent: 0, counts: {}, buckets: [], reminders: [], packets: [], left: 0 });

export function blockers(config) {
  const settings = config?.blockers;
  let files = new Map(); // pack id -> { file, name, bytes }
  let pending = null;

  // Text files directly inside a listed folder (or a listed file). Nothing else is ever read.
  async function packs() {
    const map = new Map();
    const list = [];
    for (const entry of settings?.packets ?? []) {
      let base;
      try {
        base = await realpath(entry.path);
      } catch {
        continue;
      }
      const info = await stat(base).catch(() => null);
      if (!info) continue;
      const names = info.isDirectory() ? (await readdir(base, { withFileTypes: true }).catch(() => [])).filter((r) => r.isFile()).map((r) => r.name) : [basename(base)];
      const dir = info.isDirectory() ? base : join(base, '..');
      for (const name of names.sort().slice(0, 40)) {
        if (!TEXT.has(extname(name).toLowerCase()) || SECRET_NAME.test(name)) continue;
        let file;
        try {
          file = await realpath(join(dir, name));
        } catch {
          continue;
        }
        // A link that points out of the listed folder is not followed.
        if (info.isDirectory() && !file.startsWith(base + sep)) continue;
        const st = await stat(file).catch(() => null);
        if (!st?.isFile() || !st.size || st.size > MAX_BYTES) continue;
        const id = createHash('sha256').update(file).digest('hex').slice(0, 20);
        if (map.has(id)) continue;
        map.set(id, { file, name, bytes: st.size });
        list.push({ id, name, bytes: st.size, for: Array.isArray(entry.for) ? entry.for : [], folder: dir.replaceAll('\\', '/').toLowerCase() });
      }
    }
    files = map;
    return list;
  }

  async function build() {
    if (!settings?.path) return off('off', '');
    let raw, info;
    try {
      info = await stat(settings.path);
      raw = JSON.parse((await readFile(settings.path, 'utf8')).replace(/^﻿/, ''));
    } catch (e) {
      return e?.code === 'ENOENT'
        ? off('missing', "There's no list of things waiting on you on this PC.")
        : off('unreadable', "Couldn't read the list of things waiting on you.");
    }
    const rows = Array.isArray(raw) ? raw : Array.isArray(raw?.blockers) ? raw.blockers : null;
    if (!rows) return off('unreadable', "Couldn't read the list of things waiting on you.");
    const available = await packs();
    const used = new Set();
    let left = 0;
    const items = [];
    rows.forEach((row, n) => {
      if (!row || typeof row !== 'object' || String(row.status ?? '').trim().toLowerCase() !== 'open') return;
      const title = headline(row.title);
      const why = keep(row.why, 700);
      const where = keep(row.target, 300);
      const details = (Array.isArray(row.details) ? row.details : []).slice(0, 6).map((d) => keep(d, 400));
      const dropped = title.dropped + why.dropped + where.dropped + details.reduce((s, d) => s + d.dropped, 0);
      left += dropped;
      const id = /^[\w.-]{1,80}$/.test(row.id ?? '') ? row.id : 'item-' + (n + 1);
      const said = [row.title, row.why, row.target, ...(Array.isArray(row.details) ? row.details : [])].filter((x) => typeof x === 'string').join('\n').replaceAll('\\', '/').toLowerCase();
      const mine = available.filter((p) => p.for.includes(row.id) || said.includes(p.folder));
      for (const p of mine) used.add(p.id);
      const priority = PRIORITIES.includes(String(row.priority).toUpperCase()) ? String(row.priority).toUpperCase() : 'P2';
      items.push({
        id,
        bucket: BUCKETS.find((b) => b.key === row.bucket)?.id ?? OTHER.id,
        priority,
        deadline: calm(plain(row.deadline, 60)) || undefined,
        title: title.text || 'Untitled',
        why: why.text || undefined,
        details: details.map((d) => d.text).filter(Boolean),
        where: where.text || undefined,
        links: links([row.target, row.why, ...(Array.isArray(row.details) ? row.details : [])].filter((x) => typeof x === 'string').join(' ')),
        packets: mine.map(({ id: pid, name, bytes }) => ({ id: pid, name, bytes })),
        trimmed: dropped > 0,
        order: n,
      });
    });
    const rank = (i) => PRIORITIES.indexOf(i.priority) * 1000 + i.order;
    const buckets = [...BUCKETS, OTHER]
      .map((b) => ({ id: b.id, label: b.label, note: b.note, items: items.filter((i) => i.bucket === b.id).sort((x, y) => rank(x) - rank(y)).map(({ order, bucket, ...rest }) => rest) }))
      .filter((b) => b.items.length);
    const counts = Object.fromEntries(PRIORITIES.map((p) => [p, items.filter((i) => i.priority === p).length]).filter(([, c]) => c));
    const reminders = (Array.isArray(raw?.personal_reminders) ? raw.personal_reminders : [])
      .slice(0, 12)
      .map((r) => {
        const k = keep(r, 300);
        left += k.dropped;
        return { text: k.text, links: links(r) };
      })
      .filter((r) => r.text);
    const first = [...items].sort((x, y) => rank(x) - rank(y))[0];
    const body = {
      available: true,
      asOf: info.mtimeMs,
      checked: plain(raw?.last_verified, 80) || undefined,
      open: items.length,
      urgent: counts.P0 ?? 0,
      counts,
      top: first ? { id: first.id, priority: first.priority, title: first.title } : undefined,
      empty: items.length ? undefined : "Nothing's waiting on you right now.",
      buckets,
      reminders,
      packets: available.filter((p) => !used.has(p.id)).map(({ id, name, bytes }) => ({ id, name, bytes })),
      left,
    };
    return { ...body, stamp: createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 16) };
  }

  // Read fresh every time, so a change on disk shows up on the very next look. Calls that
  // arrive together share one read.
  function list() {
    if (!pending)
      pending = build().finally(() => {
        pending = null;
      });
    return pending;
  }

  // One pack by its opaque id. The id only ever maps to a file found in a listed folder.
  async function packet(id) {
    requireValue(/^[0-9a-f]{20}$/.test(id ?? ''), 'No such file.', 404);
    if (!files.has(id)) await packs();
    const f = files.get(id);
    requireValue(f, 'No such file.', 404);
    const st = await stat(f.file).catch(() => null);
    requireValue(st?.isFile() && st.size <= MAX_BYTES, 'That file is gone or too big to show here.', 404);
    const text = (await readFile(f.file, 'utf8')).replace(/^﻿/, '');
    requireValue(!text.includes('\0'), "That file isn't plain text.", 422);
    requireValue(!SECRET_TEXT.test(text), "That file has something that looks like a password or key in it, so it isn't shown here.", 422);
    return { id, name: f.name, bytes: st.size, text, blocks: blocks(text) };
  }

  return { list, packet };
}
