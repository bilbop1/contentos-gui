// The edit timeline, shared by the browser preview and the server. Everything here is pure
// arithmetic on one small JSON document, so the preview and the export read the same numbers.
//
// A timeline never touches its source file. It is a list of clips, each a frame-exact range of
// the source, plus layers that ride on source time so they stay glued to the picture when
// something earlier is cut: a camera move, audio levels, captions and the fix pins.
export const REACTION_MS = 800; // a person says it a beat after they see it

export const frame = (tl, sec) => Math.round(sec * tl.fps);
export const snap = (tl, sec) => frame(tl, sec) / tl.fps;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export function fresh({ id, title, fps, frames, width, height, endcardSec, sourceKey }) {
  const total = frames / fps;
  const tl = { version: 1, id, title, fps, width, height, sourceFrames: frames, sourceKey, rev: 0, clips: [], audio: { gainDb: 0, fadeIn: 0, fadeOut: 0, ranges: [] }, keyframes: [], freezes: [], captions: [], markers: [] };
  const card = Number.isFinite(endcardSec) && endcardSec > 0 && endcardSec < total ? snap(tl, total - endcardSec) : null;
  if (card) tl.clips.push({ id: 'main', in: 0, out: card, hold: 0 }, { id: 'endcard', in: card, out: total, hold: 0, role: 'endcard' });
  else tl.clips.push({ id: 'main', in: 0, out: total, hold: 0 });
  return tl;
}

// Where each clip sits on the edited timeline.
export function layout(tl) {
  let at = 0;
  return tl.clips.map((c, index) => {
    const length = c.out - c.in;
    const row = { index, id: c.id, role: c.role, in: c.in, out: c.out, hold: c.hold ?? 0, start: at, end: at + length + (c.hold ?? 0), playEnd: at + length };
    at = row.end;
    return row;
  });
}
export const duration = (tl) => layout(tl).at(-1)?.end ?? 0;

// Edited time -> the clip on screen and the source time being shown.
export function toSource(tl, t) {
  const rows = layout(tl);
  if (!rows.length) return { index: -1, id: null, src: 0, holding: false };
  const time = clamp(t, 0, rows.at(-1).end);
  const row = rows.find((r) => time < r.end) ?? rows.at(-1);
  const holding = time >= row.playEnd && row.hold > 0;
  return { index: row.index, id: row.id, src: holding ? row.out - 1 / tl.fps : Math.min(row.in + (time - row.start), row.out), holding };
}
// Source time -> edited time. A moment that was cut lands on the join where it used to be.
export function toTimeline(tl, src) {
  const rows = layout(tl);
  let best = 0;
  for (const r of rows) {
    if (src >= r.in && src < r.out) return r.start + (src - r.in);
    if (src >= r.out) best = r.playEnd;
    else if (src < r.in) return Math.max(best, r.start);
  }
  return best;
}
// The joins between clips where frames are missing in between. A join of two touching ranges
// is not a cut: it plays straight through.
export function cuts(tl) {
  const rows = layout(tl);
  const out = [];
  for (let i = 1; i < rows.length; i++) if (Math.abs(rows[i].in - rows[i - 1].out) > 0.5 / tl.fps || rows[i - 1].hold) out.push({ after: i - 1, before: i, at: rows[i].start, removed: rows[i].in - rows[i - 1].out });
  return out;
}

// ---------- camera ----------
// One easing set, written out by hand so the browser and the export compute identical values.
export const EASES = ['linear', 'in', 'out', 'inout'];
export function ease(kind, p) {
  const x = clamp(p, 0, 1);
  if (kind === 'in') return x * x * x;
  if (kind === 'out') return 1 - (1 - x) ** 3;
  if (kind === 'inout') return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
  return x;
}
const REST = { scale: 1, x: 0, y: 0 };
// The camera at a source time: zoom, and how far the view is shifted as a share of the frame.
export function camera(tl, src) {
  const k = tl.keyframes ?? [];
  if (!k.length) return REST;
  if (src <= k[0].t) return limit(k[0]);
  if (src >= k.at(-1).t) return limit(k.at(-1));
  let i = 1;
  while (k[i].t < src) i++;
  const a = k[i - 1],
    b = k[i];
  const p = ease(b.ease ?? 'linear', (src - a.t) / (b.t - a.t || 1));
  return limit({ scale: a.scale + (b.scale - a.scale) * p, x: a.x + (b.x - a.x) * p, y: a.y + (b.y - a.y) * p });
}
// The view can never slide past the edge of the picture.
function limit({ scale, x, y }) {
  const s = clamp(scale, 1, 4);
  const room = (1 - 1 / s) / 2;
  return { scale: s, x: clamp(x, -room, room), y: clamp(y, -room, room) };
}

// ---------- audio ----------
const RAMP = 0.08; // seconds of slope on each side of a level change, so nothing clicks
export const linear = (db) => 10 ** (db / 20);
// Level in dB at a source time, before the fades at the very start and end.
export function levelDb(tl, src) {
  let db = tl.audio?.gainDb ?? 0;
  for (const r of tl.audio?.ranges ?? []) {
    if (src <= r.from - RAMP || src >= r.to + RAMP) continue;
    const edge = Math.min(clamp((src - (r.from - RAMP)) / RAMP, 0, 1), clamp((r.to + RAMP - src) / RAMP, 0, 1));
    db += r.gainDb * edge;
  }
  return db;
}
// The full gain a listener hears at an edited time.
export function gain(tl, t) {
  const total = duration(tl);
  const { src, holding } = toSource(tl, t);
  if (holding) return 0;
  let g = linear(levelDb(tl, src));
  const fi = tl.audio?.fadeIn ?? 0,
    fo = tl.audio?.fadeOut ?? 0;
  if (fi > 0 && t < fi) g *= clamp(t / fi, 0, 1);
  if (fo > 0 && t > total - fo) g *= clamp((total - t) / fo, 0, 1);
  return g;
}
export { RAMP };

// A freeze holds the picture on one frame while the sound keeps running, so nothing shifts and
// nothing goes quiet. Returns the source time of the held frame, or null.
export function stillAt(tl, src) {
  const f = (tl.freezes ?? []).find((x) => src >= x.t && src < x.t + x.sec);
  return f ? f.t : null;
}
export const captionAt = (tl, src) => (tl.captions ?? []).find((c) => src >= c.t && src < c.t + c.dur) ?? null;

// 0:12.40 for people.
export function clock(sec, withFrames = true) {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  return m + ':' + (withFrames ? rest.toFixed(2).padStart(5, '0') : String(Math.floor(rest)).padStart(2, '0'));
}
