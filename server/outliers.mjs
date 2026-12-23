import { readFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { plain, SECRET_TEXT } from './blockers.mjs';

// Reads the rival lists other tools keep beside each channel and says which ones are too old to
// trust. It never fetches anything: a list is only as fresh as the dates written in it.
const DAY = 86400000;
const MAX_AGE_DAYS = 7;
const MAX_BYTES = 2 * 1024 * 1024;
const PLACES = ['data', '.', 'contentos', 'benchmarks', 'research'].flatMap((dir) =>
  ['rival-pool.json', 'benchmark.json', 'benchmarks.json'].map((name) => join(dir, name)));
const LISTS = ['rivals', 'outliers', 'winners', 'videos'];
// Best evidence first. Different measures are never ranked against each other.
const METRICS = [
  { id: 'multiple', keys: ['multiple', 'outlier_score', 'multiplier'] },
  { id: 'views', keys: ['views', 'view_count'] },
  { id: 'shares', keys: ['shares'] },
  { id: 'reactions', keys: ['reactions', 'likes'] },
];
const pick = (row, keys) => keys.map((k) => row[k]).find((v) => v !== undefined && v !== null);
const object = (v) => v && typeof v === 'object' && !Array.isArray(v);

function median(values) {
  const v = [...values].sort((a, b) => a - b), n = v.length >> 1;
  return v.length % 2 ? v[n] : (v[n - 1] + v[n]) / 2;
}

// Whole days for a plain date, exact time for a timestamp. A date in the future proves nothing.
function ageOf(value, now, today) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d(T.+)?$/.test(value)) return null;
  const midnight = Date.parse(value.slice(0, 10));
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== value.slice(0, 10)) return null;
  const at = Date.parse(value);
  if (!Number.isFinite(at)) return null;
  const age = value.length === 10 ? (Date.parse(today) - midnight) / DAY : (now - at) / DAY;
  return age < -1 ? null : Math.max(0, age);
}

function webLink(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href.slice(0, 500) : undefined;
  } catch { return undefined; }
}

function summarize(data, now, today) {
  const list = LISTS.map((k) => data[k]).find((v) => Array.isArray(v) || object(v));
  if (!list) return null;
  const rows = (Array.isArray(list) ? list : Object.values(list)).filter(object);
  const poolAge = ageOf(pick(data, ['updated_at', 'captured_at', 'captured_end_utc', 'generated_at']), now, today);
  const coverage = METRICS.map((m) => ({ ...m, n: rows.filter((r) => Number.isFinite(pick(r, m.keys))).length }));
  const metric = coverage.reduce((best, m) => (m.n > best.n ? m : best));
  const rivals = rows.map((r) => {
    const value = metric.n ? pick(r, metric.keys) : null;
    const age = ageOf(pick(r, ['logged_at', 'captured_at', 'checked_at']), now, today);
    return {
      title: plain(pick(r, ['post', 'title']), 160), page: plain(pick(r, ['page', 'channel', 'channel_name']), 100),
      format: plain(pick(r, ['format', 'archetype', 'pattern']), 60) || 'unsorted',
      value: Number.isFinite(value) ? value : null, age, link: webLink(pick(r, ['post_url', 'url'])),
    };
  });
  // New dates on the file cannot refresh old rivals. The file's own date only counts when no rival has one.
  const dated = rivals.filter((r) => r.age !== null);
  const age = dated.length ? Math.min(...dated.map((r) => r.age)) : poolAge;
  const measured = rivals.filter((r) => r.value !== null);
  const middle = measured.length >= 3 ? median(measured.map((r) => r.value)) : 0;
  const fresh = (r) => (dated.length ? r.age : poolAge) !== null && (dated.length ? r.age : poolAge) <= MAX_AGE_DAYS;
  const groups = new Map();
  for (const r of rivals) groups.set(r.format, [...(groups.get(r.format) ?? []), r]);
  // Fresh proof first, then the stronger typical result.
  const archetypes = [...groups].map(([format, all]) => {
    const values = all.map((r) => r.value).filter((v) => v !== null);
    return { format, count: all.length, fresh: all.filter(fresh).length,
      best: values.length ? Math.max(...values) : null, median: values.length ? median(values) : null };
  }).sort((a, b) => !!b.fresh - !!a.fresh || (b.median ?? -1) - (a.median ?? -1) || b.count - a.count || a.format.localeCompare(b.format));
  const top = [...measured].sort((a, b) => fresh(b) - fresh(a) || b.value - a.value).slice(0, 5).map((r) => {
    const { age: days, ...row } = r;
    return { ...row, timesMedian: middle > 0 ? Math.round((r.value / middle) * 10) / 10 : null,
      ageDays: days === null ? null : Math.floor(days), fresh: fresh(r) };
  });
  return { age, rivals: rivals.length, freshRivals: rivals.filter(fresh).length, metric: metric.n ? metric.id : null,
    archetypes: archetypes.slice(0, 8), top };
}

async function load(file) {
  const info = await stat(file);
  if (!info.isFile() || info.size > MAX_BYTES) throw Error('Unreadable');
  const raw = (await readFile(file, 'utf8')).replace(/^\uFEFF/, '');
  const data = JSON.parse(raw);
  if (!object(data) || SECRET_TEXT.test(raw)) throw Error('Unreadable');
  return data;
}

const EMPTY = { ageDays: null, rivals: 0, freshRivals: 0, metric: null, archetypes: [], top: [] };
const days = (n) => n + (n === 1 ? ' day' : ' days');

export function outliers(config, { now = Date.now, channels = async () => [] } = {}) {
  async function pool(id, now_, today) {
    const chosen = config.rivalPools?.filter((p) => p.id === id).map((p) => p.path) ?? [];
    const source = config.sources.find((s) => s.id === id);
    const home = source?.repo ?? (source?.path && dirname(source.path));
    const files = chosen.length ? chosen : home ? PLACES.map((p) => join(home, p)) : [];
    let found = null, unreadable = false;
    for (const file of files) {
      try {
        const out = summarize(await load(file), now_, today);
        if (!out) unreadable = true;
        // Several lists can sit side by side. The one with the newest proof speaks for the channel.
        else if (!found || (out.age ?? Infinity) < (found.age ?? Infinity)) found = out;
      } catch (e) {
        if (!['ENOENT', 'ENOTDIR'].includes(e.code)) unreadable = true;
      }
    }
    if (!found) return unreadable
      ? { ...EMPTY, status: 'unreadable', note: 'The rival list could not be read. Check the file.' }
      : { ...EMPTY, status: 'missing', note: 'No rival list yet.' };
    const { age, ...rest } = found, ageDays = age === null ? null : Math.floor(age);
    if (!rest.rivals) return { ...rest, ageDays, status: 'empty', note: 'The rival list is empty.' };
    if (age === null) return { ...rest, ageDays, status: 'undated', note: 'The rivals have no usable dates, so treat them as old.' };
    if (age > MAX_AGE_DAYS) return { ...rest, ageDays, status: 'stale', note: 'The newest rival was checked ' + days(ageDays) + ' ago. Find new ones this week.' };
    return { ...rest, ageDays, status: 'fresh', note: 'The newest rival was checked ' + (ageDays ? days(ageDays) + ' ago.' : 'today.') };
  }
  return async function read() {
    const at = now(), today = new Intl.DateTimeFormat('en-CA', { timeZone: config.operator.timeZone,
      year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
    const known = new Map();
    for (const c of [...await channels(), ...config.sources]) if (!known.has(c.id)) known.set(c.id, c.label);
    for (const p of config.rivalPools ?? []) if (!known.has(p.id)) known.set(p.id, p.id);
    const rows = await Promise.all([...known].map(async ([id, label]) => {
      const row = await pool(id, at, today);
      return { id, label, needsRefresh: row.status !== 'fresh', ...row };
    }));
    const count = (status) => rows.filter((r) => r.status === status).length;
    return { asOf: at, timeZone: config.operator.timeZone, maxAgeDays: MAX_AGE_DAYS,
      summary: { channels: rows.length, fresh: count('fresh'), stale: count('stale'), missing: count('missing'),
        needsRefresh: rows.filter((r) => r.needsRefresh).length }, channels: rows };
  };
}
