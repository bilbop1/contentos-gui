import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { requireValue } from './model.mjs';
import { jargon } from './voice.mjs';
import { CLIS, harness } from './harness.mjs';

const HOUR = 3600000;
const central = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hourCycle: 'h23', hour: '2-digit' });
const hour = (t) => Number(central.format(t));
export function quiet(t, { quietStart: a = 1, quietEnd: b = 10 }) {
  const h = hour(t);
  return a < b ? h >= a && h < b : h >= a || h < b;
}
function midnight(t) {
  // Find the next Central midnight even on a clock change.
  let at = Math.floor(t / HOUR) * HOUR + HOUR;
  while (hour(at) !== 0) at += HOUR;
  return at;
}

export function waiting(inbox, needs) {
  const rows = [];
  function add(kind, row, identity) {
    // Lock screens can show notification text. Leave account details, links and raw
    // instructions on the desk. The model receives only numeric counts.
    const short = String(row.title ?? '').replace(/[\x00-\x1f]/g, ' ')
      .split(/\s+[\u2014\u2013\u00b7|]|\s+\(|\s+->|\s+\+ /)[0].trim();
    const sensitive = /@|https?:|www\.|\b(?:visa|amex|mastercard|password|token|secret|pin|account)\b|\d{4,}|\$|[A-Za-z0-9_-]{18,}/i;
    const title = sensitive.test(short) ? '' : short.length > 42 ? short.slice(0, 40).replace(/\s+\S*$/, '') + '\u2026' : short;
    const key = createHash('sha256').update(JSON.stringify([kind, row.id, identity])).digest('hex');
    rows.push({ key, kind, title: !title || jargon(title).length ? (kind === 'video' ? 'Untitled cut' : 'Open decision') : title });
  }
  for (const i of inbox.items ?? [])
    if (i.owner && i.kind === 'video' && i.hash && !i.blocked && !i.decision && !['run', 'fail'].includes(i.status?.tone)) add('video', i, i.hash);
  for (const b of needs.buckets ?? []) for (const i of b.items)
    if (['P0', 'P1'].includes(i.priority)) add(i.priority, i, i.title);
  const rank = { video: 0, P0: 1, P1: 2 };
  return rows.sort((a, b) => rank[a.kind] - rank[b.kind]);
}

export function nudgeComposer(config, setupOptions) {
  // Older installations chose the tool through the edit settings. Never reuse
  // its custom arguments, prompt, or model for reminders.
  const command = config.editInterpreter?.command?.split(/[\\/]/).pop().replace(/\.(exe|cmd|bat)$/i, '').toLowerCase();
  const provider = config.harness?.provider ?? CLIS.find((c) => c.command === command)?.id;
  const tool = harness({ harness: { provider, model: config.nudge?.model, timeoutMs: 12000 } }, setupOptions);
  return async ({ videos, P0, P1, hours }) => {
    const ask = await tool.reader({ type: 'object', properties: { line: { type: 'string' } }, required: ['line'], additionalProperties: false });
    if (!ask) return '';
    const answer = await ask('Write one fresh blunt friendly closing line for a creator who has edits or decisions waiting. Use plain English. No facts, names, counts, emoji, links, guilt or promises. Ask for one small next action. Under 56 characters. Return JSON with a line field. Counts only ' + JSON.stringify({ videos, P0, P1, hours }));
    return typeof answer?.line === 'string' ? answer.line.trim() : '';
  };
}

function message(rows, counts, line) {
  if (!rows.length) return "You're caught up.";
  const { videos, P0, P1, hours } = counts;
  const titles = (kind) => rows.filter((r) => r.kind === kind).map((r) => r.title);
  const facts = [];
  if (videos) {
    const clips = titles('video').slice(0, 2).join(' and ');
    facts.push(videos === 1 ? clips + ' is ready to watch.' : videos + ' videos waiting, including ' + clips + '.');
  }
  if (P0) facts.push(P0 + ' P0' + (P1 ? ' and ' + P1 + ' P1' : '') + ' waiting. First up, ' + titles('P0')[0] + '.');
  else if (P1) facts.push(P1 + ' P1 waiting. First up, ' + titles('P1')[0] + '.');
  const lead = hours ? hours + 'h since you checked in. ' : '';
  const fallback = P0 ? 'Handle the urgent one first.' : videos ? (hours % 4 < 2 ? 'Give the first cut a look.' : 'Watch one and call it.') : 'Make one call and move on.';
  const close = typeof line === 'string' && /^[a-z ,.!?'’-]{5,56}$/i.test(line) && !jargon(line).length && !/post|publish|upload|approve|https|www/i.test(line) ? line : fallback;
  return lead + facts.join(' ') + '\n' + close;
}

// One owner, one state file. Polls never count as activity. Only hashes of currently
// waiting work are kept, so a newly arrived video never inherits a previous cut's age.
export function createNudge({ dir, options = {}, read, now = Date.now, probe, send, compose = async () => '' }) {
  const file = join(dir, 'nudge.json');
  let state = { lastContentOSActivityAt: now(), since: {}, snoozedUntil: 0, lastSentAt: 0 };
  if (options.enabled) {
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      if (Number.isFinite(saved.lastContentOSActivityAt) && saved.since) state = saved;
    } catch {}
  }
  function save(change) {
    if (!options.enabled) return;
    const next = { ...state, ...change };
    const temp = file + '.' + randomUUID() + '.part';
    writeFileSync(temp, JSON.stringify(next), { mode: 0o600 });
    renameSync(temp, file);
    state = next;
  }
  const activity = () => {
    save({ lastContentOSActivityAt: now() });
    return { ok: true };
  };
  function snooze(duration) {
    requireValue(['1h', '3h', 'today'].includes(duration), 'Choose one hour, three hours or today.', 400);
    const t = now();
    save({ snoozedUntil: duration === 'today' ? midnight(t) : t + (duration === '1h' ? 1 : 3) * HOUR });
    return { snoozedUntil: state.snoozedUntil };
  }
  function reason(t, rows) {
    if (!options.enabled) return 'off';
    if (quiet(t, options)) return 'quiet';
    if (state.snoozedUntil > t) return 'snoozed';
    if (state.lastSentAt && t - state.lastSentAt < 2 * HOUR) return 'cooldown';
    if (!rows.length) return 'empty';
    if (t - state.lastContentOSActivityAt < 2 * HOUR || !rows.some((r) => t - state.since[r.key] >= 2 * HOUR)) return 'recent';
    return null;
  }
  async function snapshot() {
    const rows = await read();
    const t = now();
    const since = Object.fromEntries(rows.map(({ key }) => [key, state.since[key] ?? t]));
    if (JSON.stringify(since) !== JSON.stringify(state.since)) save({ since });
    const count = (kind) => rows.filter((r) => r.kind === kind).length;
    const counts = { videos: count('video'), P0: count('P0'), P1: count('P1'), hours: Math.max(0, Math.floor((t - state.lastContentOSActivityAt) / HOUR)) };
    const status = { enabled: !!options.enabled, lastContentOSActivityAt: state.lastContentOSActivityAt, snoozedUntil: state.snoozedUntil, lastSentAt: state.lastSentAt, ...counts, message: message(rows, counts), items: rows.map(({ title, kind }) => ({ title, kind })) };
    return { rows, counts, status };
  }
  async function check(deliver) {
    if (!options.enabled) return { enabled: false, reason: 'off', dryRun: true };
    let { rows, counts, status } = await snapshot();
    const result = (reason, hosts = []) => ({ ...status, reason, hosts, dryRun: !deliver });
    let stop = reason(now(), rows);
    const recent = !deliver && stop === 'cooldown' && now() - state.lastSentAt < 120000 && rows.length > 0;
    if (stop && !recent) return result(stop);
    const targets = async () => {
      const p = await probe().catch(() => null);
      if (p?.gaming !== false && !p?.macIndependent) return [];
      return (p.gaming ? ['mac'] : ['windows','mac']).filter((id) => p[id]?.fullscreen === false && !p[id].suppressed && Number.isFinite(p[id].idle) && p[id].idle >= 0 && p[id].idle < 300);
    };
    let hosts = await targets();
    if (recent) return { ...result(stop), recentDelivery: hosts.length > 0 && !quiet(now(), options) && state.snoozedUntil <= now() };
    if (!hosts.length || !deliver) return result(reason(now(), rows) ?? (hosts.length ? 'ready' : 'away'), hosts);
    const line = options.useModel ? await compose(counts).catch(() => '') : '';
    // A sign of life, a changed queue or the start of quiet hours during generation wins.
    ({ rows, counts, status } = await snapshot());
    hosts = await targets();
    stop = reason(now(), rows);
    if (stop || !hosts.length) return result(stop ?? 'away');
    status.message = message(rows, counts, line);
    // Reserve both hosts in one atomic write before dispatch, including ambiguous transport failures.
    save({ lastSentAt: now() });
    status.lastSentAt = state.lastSentAt;
    const sent = await Promise.allSettled(hosts.map((id) => send(id, status.message)));
    const accepted = hosts.filter((id, i) => sent[i].status === 'fulfilled' && sent[i].value === true);
    return result(accepted.length ? 'submitted' : 'undelivered', accepted);
  }
  let pending;
  const tick = () => pending ??= check(true).finally(() => { pending = null; });
  return { activity, snooze, tick, status: () => check(false) };
}
