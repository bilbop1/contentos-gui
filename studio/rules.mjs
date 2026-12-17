// Editorial limits for a disconnected desk. Recheck with the account before delivery.
export const formats = {
  long: { label: 'YouTube Long', network: 'youtube', limit: 5000, shape: 'Landscape', video: true },
  shorts: {
    label: 'YouTube Shorts',
    network: 'youtube',
    limit: 5000,
    shape: 'Vertical or square',
    video: true,
  },
  reels: {
    label: 'Instagram Reels',
    network: 'instagram',
    limit: 2200,
    shape: 'Vertical',
    video: true,
    comment: 2200,
  },
  tiktok: { label: 'TikTok', network: 'tiktok', limit: 2200, shape: 'Vertical', video: true },
  page: { label: 'Facebook Page', network: 'facebook', limit: 5000, shape: 'Flexible', comment: 5000 },
  x: { label: 'X', network: 'x', limit: 280, shape: 'Flexible' },
};

// Local approximation. Canonical URL parsing and final acceptance belong to X.
export function captionLength(v) {
  if (v.platform !== 'x') return Array.from(v.caption).length;
  const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });
  return v.caption
    .normalize('NFC')
    .split(/(https?:\/\/[^\s]+)/gi)
    .reduce((n, part, i) => {
      if (i % 2) return n + 23;
      for (const { segment } of graphemes.segment(part)) {
        if (/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(segment)) n += 2;
        else
          for (const c of segment)
            n += /[\u0000-\u10ff\u2000-\u200d\u2010-\u201f\u2032-\u2037]/u.test(c) ? 1 : 2;
      }
      return n;
    }, 0);
}
export function checks(v, media) {
  const rule = formats[v.platform],
    issues = [];
  if (v.generation) {
    if (!v.generation.copyReady) issues.push('Copy needed. Confirm the copy review.');
    if (v.generation.checks.length !== 8) issues.push('Complete the hook and crop checklist.');
    if (v.generation.lost) issues.push('The crop loses a focal region.');
  }
  if (media?.type === 'video/mp4') {
    if (media.variable || (media.fps != null && (media.fps < 23 || media.fps > 120)))
      issues.push('Check frame rate or variable timing.');
    if (['reels', 'tiktok'].includes(v.platform) && media.audio?.length === 0)
      issues.push('No audio stream.');
    if (media.overlap?.[v.platform]) issues.push(...media.overlap[v.platform]);
  }
  const count = (s) => Array.from(s).length;
  if (!v.caption.trim()) issues.push('Write a caption.');
  if (captionLength(v) > rule.limit) issues.push('Caption exceeds ' + rule.limit + ' characters.');
  if (rule.network === 'youtube' && (!v.title.trim() || count(v.title) > 100 || /[<>]/.test(v.title)))
    issues.push('Use a YouTube title of 1–100 characters without angle brackets.');
  if (rule.network === 'youtube' && /[<>]/.test(v.caption))
    issues.push('Remove angle brackets from the description.');
  if (v.comment && (!rule.comment || count(v.comment) > rule.comment))
    issues.push(
      rule.comment ? 'Shorten first comment to ' + rule.comment + '.' : 'First comment unavailable.',
    );
  const tags = (s = '') => (s.match(/#[\p{L}\p{M}\p{N}_]+/gu) || []).length;
  if (v.platform === 'reels' && tags(v.caption) + tags(v.comment) > 5)
    issues.push('Keep at most five hashtags including the first comment.');
  if (rule.video && !media?.type.startsWith('video/')) issues.push('Choose a video.');
  if (media?.missing) issues.push('File missing or incomplete. Restore a backup.');
  if (media) {
    const { width: w, height: h, seconds } = media;
    if (v.platform === 'long' && w <= h) issues.push('Choose a landscape master.');
    if (v.platform === 'shorts' && (w > h || seconds > 180))
      issues.push('Choose a square or vertical cut up to 180 seconds.');
    if (['reels', 'tiktok'].includes(v.platform) && w >= h) issues.push('Choose a vertical cut.');
  }
  return issues;
}

const central = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/Chicago',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
// Require exactly one matching instant. Refuse the spring gap and fall overlap.
export function centralInstant(value, fold) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) return null;
  const hits = ['-05:00', '-06:00']
    .map((offset) => Date.parse(value + offset))
    .filter((ms) => Number.isFinite(ms) && central.format(ms).replace(' ', 'T') === value);
  return hits.length === 1 ? hits[0] : hits.length === 2 && [0, 1].includes(fold) ? hits[fold] : null;
}

export function zoneIssues(regions, zone) {
  const issues = [];
  for (const [name, [x, y, w, h]] of Object.entries(regions)) {
    if (zone.regions.some(([a, b, u, v]) => x < a + u && x + w > a && y < b + v && y + h > b))
      issues.push(name + ' overlaps estimated controls at opening, decisive frame or payoff.');
  }
  return issues;
}
export function timecode(frame, fps) {
  const base = Math.round(fps),
    seconds = Math.floor(frame / base);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60, frame % base]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}
export function frameAt(m, time) {
  return Math.max(0, Math.min(m.frames - 1, Math.floor((time - (m.start || 0)) * m.fps + 0.0001)));
}
export const frameTime = (m, n) => (m.start || 0) + (n + 0.5) / m.fps;
