// Shared helpers for the studio. No inline style attributes: the page CSP forbids them.
export const h = (s) =>
  String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

const paths = {
  play: '<path d="M7.5 4.8v14.4a.8.8 0 0 0 1.2.7l11.4-7.2a.8.8 0 0 0 0-1.4L8.7 4.1a.8.8 0 0 0-1.2.7z" fill="currentColor" stroke="none"/>',
  pause: '<rect x="6.5" y="4.5" width="4" height="15" rx="1.2" fill="currentColor" stroke="none"/><rect x="13.5" y="4.5" width="4" height="15" rx="1.2" fill="currentColor" stroke="none"/>',
  back: '<path d="M17.5 6.2v11.6L9 12z" fill="currentColor" stroke="none"/><path d="M6.5 6v12"/>',
  fwd: '<path d="M6.5 6.2v11.6L15 12z" fill="currentColor" stroke="none"/><path d="M17.5 6v12"/>',
  check: '<path d="M5 12.6l4.3 4.3L19 7.2"/>',
  fix: '<path d="M4.5 19.5h4l10-10a2.1 2.1 0 0 0-3-3l-10 10z"/><path d="M13.5 8.5l2.9 2.9"/>',
  hold: '<circle cx="12" cy="12" r="8.5"/><path d="M10 9.2v5.6M14 9.2v5.6"/>',
  undo: '<path d="M9 14.5L4.5 10 9 5.5"/><path d="M4.5 10h10a5 5 0 0 1 0 10H11"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
  close: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  left: '<path d="M14.5 6l-6 6 6 6"/>',
  right: '<path d="M9.5 6l6 6-6 6"/>',
  up: '<path d="M6 14.5l6-6 6 6"/>',
  down: '<path d="M6 9.5l6 6 6-6"/>',
  spark: '<path d="M12 3.8l1.7 4.7a2 2 0 0 0 1.2 1.2l4.7 1.7-4.7 1.7a2 2 0 0 0-1.2 1.2L12 19l-1.7-4.7a2 2 0 0 0-1.2-1.2L4.4 11.4l4.7-1.7a2 2 0 0 0 1.2-1.2z" fill="currentColor" stroke="none"/>',
  cut: '<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><path d="M10 9.5v5l4.2-2.5z" fill="currentColor" stroke="none"/>',
  compare: '<rect x="3.5" y="5" width="7.5" height="14" rx="1.8"/><rect x="13" y="5" width="7.5" height="14" rx="1.8"/>',
  crop: '<path d="M6.5 3v13.5H21"/><path d="M3 6.5h13.5V21"/>',
  post: '<rect x="6.5" y="2.8" width="11" height="18.4" rx="2.8"/><path d="M10.5 18h3"/>',
  takes: '<rect x="3.5" y="7.5" width="13" height="10.5" rx="2"/><path d="M7.5 5h11a2 2 0 0 1 2 2v8.5"/>',
  safe: '<path d="M4 8.5V6a2 2 0 0 1 2-2h2.5M15.5 4H18a2 2 0 0 1 2 2v2.5M20 15.5V18a2 2 0 0 1-2 2h-2.5M8.5 20H6a2 2 0 0 1-2-2v-2.5"/><rect x="8" y="8" width="8" height="8" rx="1.2"/>',
  volume: '<path d="M4.5 9.5h3L12 6v12l-4.5-3.5h-3z"/><path d="M15.5 9.2a4 4 0 0 1 0 5.6M18 6.8a7.5 7.5 0 0 1 0 10.4"/>',
  mute: '<path d="M4.5 9.5h3L12 6v12l-4.5-3.5h-3z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>',
  loop: '<path d="M17 3.5l3 3-3 3"/><path d="M20 6.5H8.5a4.5 4.5 0 0 0-4.5 4.5"/><path d="M7 20.5l-3-3 3-3"/><path d="M4 17.5h11.5A4.5 4.5 0 0 0 20 13"/>',
  bolt: '<path d="M13.2 3L5.5 13.4h5.8L10.8 21l7.7-10.4h-5.8z" fill="currentColor" stroke="none"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 9.5h17M8 3v4M16 3v4"/>',
  grid: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
  share: '<circle cx="6.5" cy="12" r="2.5"/><circle cx="17.5" cy="6" r="2.5"/><circle cx="17.5" cy="18" r="2.5"/><path d="M8.7 10.8l6.6-3.6M8.7 13.2l6.6 3.6"/>',
  box: '<path d="M4 7.5l8-4 8 4v9l-8 4-8-4z"/><path d="M4 7.5l8 4 8-4M12 11.5v9"/>',
  external: '<path d="M14 4.5h5.5V10"/><path d="M19.5 4.5L11 13"/><path d="M18 14v4a2 2 0 0 1-2 2H6.5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.2"/><path d="M8.5 10.5V7.8a3.5 3.5 0 0 1 7 0v2.7"/>',
  warn: '<path d="M12 4.2l8.6 15a1 1 0 0 1-.9 1.5H4.3a1 1 0 0 1-.9-1.5z"/><path d="M12 10v4.2M12 17.2v.1"/>',
  shield: '<path d="M12 3.5l7 2.8v5.4c0 4.2-2.9 7.6-7 8.8-4.1-1.2-7-4.6-7-8.8V6.3z"/><path d="M9 12l2.2 2.2L15.5 10"/>',
  pin: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.4 3.5 5.2 3.5 8.5s-1.1 6.1-3.5 8.5c-2.4-2.4-3.5-5.2-3.5-8.5s1.1-6.1 3.5-8.5z"/>',
  like: '<path d="M7.5 10.5v9h-3v-9zM7.5 10.5L11 4a2 2 0 0 1 2.9 2.3L13 10h5.3a2 2 0 0 1 2 2.4l-1.3 5.6a2 2 0 0 1-2 1.5H7.5"/>',
  dislike: '<path d="M7.5 13.5v-9h-3v9zM7.5 13.5L11 20a2 2 0 0 0 2.9-2.3L13 14h5.3a2 2 0 0 0 2-2.4L19 6a2 2 0 0 0-2-1.5H7.5"/>',
  comment: '<path d="M20 12a8 8 0 0 1-11.7 7.1L4 20l1-4A8 8 0 1 1 20 12z"/>',
  send: '<path d="M20.5 3.5L10 14M20.5 3.5l-6.5 17-4-6.5-6.5-4z"/>',
  dots: '<circle cx="6" cy="12" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="18" cy="12" r="1.4" fill="currentColor"/>',
  remix: '<path d="M4 7h11l-3-3M20 17H9l3 3"/>',
  music: '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  enter: '<path d="M19 5.5v6a3 3 0 0 1-3 3H6"/><path d="M9.5 11L6 14.5 9.5 18"/>',
  arrow: '<path d="M4.5 12h15M13.5 6l6 6-6 6"/>',
  save: '<path d="M5.5 4.5h10.6l2.4 2.4v12.6h-13z"/><path d="M8.5 4.5v4.6h6V4.5M8.5 19.5v-6h7v6"/>',
  target: '<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3"/>',
  text: '<path d="M5 6.5h14M5 11h14M5 15.5h9"/>',
};
export const icon = (name, cls = '') =>
  `<svg class="i ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] ?? ''}</svg>`;

const clock = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' });
export const ct = (ms) => clock.format(ms) + ' CT';
// Summarize an upload original to the nearest second. Keep the playback
// position and the review copy's exact frame count independent of this label.
export function dur(s, master) {
  if (Number.isFinite(master?.seconds)) s = Math.round(master.seconds);
  if (!Number.isFinite(s)) return '';
  const m = Math.floor(s / 60),
    r = Math.floor(s % 60);
  return m + ':' + String(r).padStart(2, '0');
}
export function tc(s, fps = 30) {
  if (!Number.isFinite(s)) s = 0;
  const f = Math.round(fps) || 30;
  const total = Math.floor(s * f + 1e-6);
  const ff = total % f,
    sec = Math.floor(total / f);
  const p = (n) => String(n).padStart(2, '0');
  return p(Math.floor(sec / 3600)) + ':' + p(Math.floor(sec / 60) % 60) + ':' + p(sec % 60) + ':' + p(ff);
}
export const aspect = (m) => {
  const w = m?.width,
    hgt = m?.height;
  if (!w || !hgt) return 'r169';
  const r = w / hgt;
  if (r > 1.5) return 'r169';
  if (r > 0.95) return 'r11';
  if (r > 0.7) return 'r45';
  return 'r916';
};
export const verbs = { approve: 'Approved', fix: 'Fix sent', hold: 'On hold' };
// One decision plan per item, shared by every surface: the filled primary button is the
// recommendation itself and Enter always triggers it. A, R and H stay direct shortcuts.
const plain = { approve: 'Approve', fix: 'Send fix', hold: 'Hold' };
const keys = { approve: 'A', fix: 'R', hold: 'H' };
// Keep the original verdict unchanged for the upload record.
export const issueLine = line => line.replace(/\bboth[- ]orders? (review|comparison|test)\b/gi,'$1 in both viewing orders');
export function checklist(i) {
  const lines = [...new Set([...(i.package?.issues ?? []), i.cut?.blocked && i.cut.reason,
    i.blocked, ...(i.package?.missing ?? [])].filter(Boolean))];
  const summary = i.reviewSummary && i.cut?.state === 'cooking' ? '<p>'+h(i.reviewSummary)+'</p>' : '';
  return summary + (lines.length ? '<ul class="package-list">'+lines.map(line=>'<li>'+h(issueLine(line))+'</li>').join('')+'</ul>' : '');
}
export const publishLink = i => i.kind === 'video'
  ? `<a class="btn" href="/edit?tab=publish#${h(encodeURIComponent(i.projectId || 'item-'+i.id))}">Open Publish</a>` : '';
export function plan(i) {
  if (i.blocked) return {act:null,label:i.status?.label || 'Still cooking',others:[]};
  const rec = i.recommendation;
  const act = ['approve', 'fix', 'hold'].includes(rec?.action) ? rec.action : 'approve';
  const label = act === rec?.action && rec.label ? rec.label : plain[act];
  const others = ['approve', 'fix', 'hold']
    .filter((a) => a !== act)
    .map((a) => ({ act: a, label: a === 'fix' ? 'Fix' : plain[a], key: keys[a], icon: a === 'approve' ? 'check' : a }));
  const skipped = i.ifSkipped ?? (i.owner ? 'It stays right here until you get to it.' : 'Nothing changes. The agents keep going.');
  return { act, label, icon: act === 'approve' ? 'check' : act, note: act === rec?.action ? rec.note : undefined, others, skipped };
}
// Keeps only the sentences of a recommendation that add something to the verdict shown above
// it, so two stacked cards never say the same thing twice.
const filler = new Set(['this', 'that', 'these', 'those', 'with', 'from', 'against', 'have', 'been', 'will', 'they', 'their', 'there', 'were', 'into', 'than', 'then', 'still', 'only', 'over']);
const stems = (s) =>
  new Set(
    (String(s ?? '').toLowerCase().match(/[a-z0-9][a-z0-9.'-]*/g) ?? [])
      .map((w) => w.replace(/[.'-]+$/, ''))
      .filter((w) => /\d/.test(w) || (w.length > 3 && !filler.has(w)))
      .map((w) => (w.length > 4 ? w.replace(/(ing|ed|es|s|d)$/, '') : w)),
  );
export function fresh(text, said) {
  const seen = stems(said);
  if (!text || !seen.size) return text ?? '';
  return String(text)
    .split(/(?<=[.!?])\s+/)
    .filter((line) => {
      const words = [...stems(line)];
      return !words.length || words.filter((w) => seen.has(w)).length / words.length < 0.6;
    })
    .join(' ');
}
// "2m ago" from epoch milliseconds. Returns '' when the time is unknown.
export function ago(at, now = Date.now()) {
  if (!Number.isFinite(at)) return '';
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 50) return 'just now';
  if (s < 3600) return Math.max(1, Math.round(s / 60)) + 'm ago';
  if (s < 86400) return Math.round(s / 3600) + 'h ago';
  return Math.round(s / 86400) + 'd ago';
}
// Shorten on a word boundary so nothing is ever cut mid-word.
export function clip(text, max = 96) {
  const t = String(text ?? '').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), Math.floor(max * 0.6))).replace(/[\s,.;:·-]+$/, '') + '…';
}
export const short = (hash) => (hash ? hash.slice(0, 8) : '');
export const isMac = () => /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '');
export function el(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}
export async function api(path, opts = {}) {
  const res = await fetch('/api/' + path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Request failed'), { status: res.status });
  return data;
}
