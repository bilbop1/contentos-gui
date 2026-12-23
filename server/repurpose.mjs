import { createHash, randomUUID } from 'node:crypto';
import { conceptPolicy } from './concepts.mjs';
import { existsSync } from 'node:fs';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { requireValue } from './model.mjs';
import { plain, SECRET_TEXT } from './blockers.mjs';
import { clean } from './voice.mjs';
import { packageReady } from './video-proof.mjs';
import { replaceState } from './replace-state.mjs';
import { zones } from './video.mjs';
import { formats } from '../studio/rules.mjs';

// Plans how one finished piece becomes four. It writes a single JSON file under the data folder
// and has no connector, so nothing here can upload, schedule or post.
const digest = /^[a-f0-9]{64}$/;
const slug = /^[a-z0-9][a-z0-9._-]{0,191}$/;
const sha = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const round = (n) => Math.round(n * 100) / 100;
const NAME = 'repurpose-kit.json';
const STILL_SECONDS = 12;
const SENT_BACK = 'This version was sent back. Replace the file before planning more posts from it.';
const UNFINISHED = 'Finish and review this piece before planning more posts from it.';

// Ceilings are planning estimates for an ordinary account. Platforms change them, so the person
// posting rechecks the limit in the app.
const FORMATS = [
  { id: 'instagram_reels_9x16', rule: 'reels', maxSeconds: 180 },
  { id: 'youtube_shorts_9x16', rule: 'shorts', maxSeconds: 180 },
  { id: 'tiktok_9x16', rule: 'tiktok', maxSeconds: 600 },
  { id: 'x_native_clip', rule: 'x', maxSeconds: 140 },
];
const SLOTS = [
  { slot: 'interrupt', role: '0-3s pattern interrupt', brief: 'Open on the most surprising moment. No logo, greeting or setup.' },
  { slot: 'payoff', role: 'payoff', brief: 'Deliver exactly what the opening promised.' },
  { slot: 'cta', role: 'comment-trigger CTA', brief: 'Ask one question a viewer can answer in a few words.' },
];

// The largest rectangle clear of the estimated app controls, in pixels.
function safeZone(rule, width, height) {
  const zone = zones[rule];
  let left = 0.05, top = 0.05, right = 0.95, bottom = 0.95;
  if (zone) {
    left = 0; top = 0; right = 1; bottom = 1;
    for (const [x, y, w, h] of zone.regions) {
      if (w === 1 && y === 0) top = Math.max(top, h);
      else if (w === 1) bottom = Math.min(bottom, y);
      else right = Math.min(right, x);
    }
  }
  const x = Math.ceil(left * width), y = Math.ceil(top * height);
  return { x, y, width: Math.floor(right * width) - x, height: Math.floor(bottom * height) - y, estimate: true };
}

// X shows the shape it is given. The other three are always vertical.
function canvas(rule, item) {
  if (rule !== 'x' || item.height > item.width) return { width: 1080, height: 1920 };
  return item.width === item.height ? { width: 1080, height: 1080 } : { width: 1920, height: 1080 };
}

function timing(seconds, impact) {
  const open = Math.min(3, seconds / 3), close = seconds - Math.min(4, seconds / 4);
  return {
    interrupt: { from: 0, to: round(open) },
    payoff: { from: round(open), to: round(close), ...(impact > open && impact < close ? { at: round(impact) } : {}) },
    cta: { from: round(close), to: round(seconds) },
  };
}

function templateStatus(folder, template) {
  if (!folder || !existsSync(join(folder, 'hyperframes.json'))) return 'not_set_up';
  return existsSync(join(folder, 'compositions', template + '.html')) ? 'ready' : 'template_missing';
}

function formatFor(spec, item, slots, hyperframes) {
  const rule = formats[spec.rule], size = canvas(spec.rule, item), still = item.kind === 'image';
  const length = still ? STILL_SECONDS : Math.min(item.seconds, spec.maxSeconds);
  const impact = item.markers?.find((m) => m.kind === 'impact')?.seconds;
  const at = timing(length, impact), focalX = item.crops?.[item.hash]?.focal ?? null;
  const template = 'repurpose-' + spec.id.replaceAll('_', '-');
  return {
    id: spec.id, label: rule.label, ...size,
    safeZone: safeZone(spec.rule, size.width, size.height),
    duration: { maxSeconds: spec.maxSeconds, planSeconds: round(length), estimate: true },
    captionLimit: rule.limit,
    fit: {
      animate: still,
      reframe: Math.abs(item.width / item.height - size.width / size.height) > 0.01,
      trimSeconds: still ? 0 : round(Math.max(0, item.seconds - spec.maxSeconds)),
      focalX,
    },
    hook: SLOTS.map((s) => ({ ...s, ...at[s.slot], text: slots[s.slot] })),
    // Props are flat so they can be handed over as composition variables unchanged.
    render: {
      engine: 'hyperframes', template, status: templateStatus(hyperframes, template),
      props: {
        sourceSha256: item.master?.hash ?? item.hash, ...size, durationSeconds: round(length), focalX: focalX ?? 0.5,
        interruptText: slots.interrupt ?? '', payoffText: slots.payoff ?? '', ctaText: slots.cta ?? '',
      },
    },
  };
}

function checklist(link) {
  const post = (day, id, label) => ({ day, id: 'post-' + id, format: id, task: 'Post the ' + label + ' version by hand, then answer the first comments.', link });
  return [
    { day: 1, id: 'approve', format: null, task: 'Check that this version is approved and the rights cover every platform.', link },
    { day: 1, id: 'hooks', format: null, task: 'Write the opening, the payoff and the closing question.', link },
    { day: 2, id: 'cuts', format: null, task: 'Make the four cuts and send each one back through review.', link },
    { day: 2, id: 'phone', format: null, task: 'Watch every cut on a phone with the app buttons showing.', link },
    post(3, 'youtube_shorts_9x16', 'YouTube Shorts'),
    post(4, 'instagram_reels_9x16', 'Instagram Reels'),
    post(5, 'tiktok_9x16', 'TikTok'),
    post(6, 'x_native_clip', 'X'),
    { day: 7, id: 'results', format: null, task: 'Write down the results and choose the next piece from the winner.', link },
  ];
}

function sealed(kit) {
  if (!kit || typeof kit !== 'object' || Array.isArray(kit)) return false;
  const { signature, createdAt, ...content } = kit;
  return Number.isFinite(createdAt) && signature === sha(content);
}

export function repurposer({ dir, decisions, cuts, events, hyperframes, killedConcepts, killedConceptsSnapshot, killedConceptsLocal, now = Date.now }) {
  const base = join(dir, 'repurpose');
  const folder = (item) => join(base, item.id + '.' + item.hash.slice(0, 16));
  let pending = Promise.resolve();

  const killedReason = item => item.conceptBlock ? item.blocked :
    conceptPolicy({killedConcepts,killedConceptsSnapshot,killedConceptsLocal}).reason(item);

  // Reads the permanent cut history and the owner's latest call for these exact bytes, on any item.
  function sentBack(item) {
    const hashes = [item.hash, item.master?.hash].filter(Boolean);
    if (item.cut?.rejected || hashes.some((hash) => cuts.locked(hash))) return true;
    const latest = new Map();
    for (const e of events()) if (['approve', 'fix', 'hold'].includes(e.action)) latest.set(e.item, e);
    return [...latest.values()].some((e) => !e.revoked && e.action !== 'approve' && hashes.includes(e.hash));
  }
  // Anything not positively finished is refused.
  function refusal(item) {
    if (!digest.test(item.hash ?? '') || !['video', 'image'].includes(item.kind)) return 'Add a finished video or picture first.';
    const killed = killedReason(item);
    if (killed) return killed;
    if (sentBack(item)) return SENT_BACK;
    if (item.archived || item.blocked || item.cut?.blocked || ['fix', 'hold'].includes(item.decision?.action) || !stage(item)) return UNFINISHED;
    if (!(item.width > 0 && item.height > 0) || (item.kind === 'video' && !(item.seconds > 0))) return 'Check the picture size and length of this file first.';
    return null;
  }
  function stage(item) {
    if (item.cut?.state === 'posted' || item.drafts?.some((d) => d.state === 'posted')) return 'posted';
    if (!packageReady(item)) return null;
    return item.decision?.action === 'approve' ? 'approved' : 'ready';
  }
  async function current(id) {
    requireValue(slug.test(id ?? ''), 'No such item.', 404);
    const index = await decisions(true,true);
    const item = index.items.find((i) => i.id === id && !i.archived) ??
      index.items.find(i=>i.id===id && i.conceptBlock);
    requireValue(item, 'No such item.', 404);
    return { item, label: index.verticals.find((v) => v.id === item.vertical)?.label ?? item.vertical };
  }
  async function saved(item) {
    try { return JSON.parse(await readFile(join(folder(item), NAME), 'utf8')); }
    catch (e) {
      if (e.code === 'ENOENT' || e instanceof SyntaxError) return null;
      throw e;
    }
  }
  // A kit planned before the piece was sent back must not stay on disk for another tool to pick up.
  const withdraw = (item) => unlink(join(folder(item), NAME)).catch((e) => { if (e.code !== 'ENOENT') throw e; });

  // Only listed fields enter the kit. Names of people, accounts, notes and file locations never do.
  function build(item, label, slots) {
    const link = item.kind === 'video' ? '/edit#' + encodeURIComponent(item.projectId || 'item-' + item.id) : '/#/stage/' + encodeURIComponent(item.id);
    return {
      schemaVersion: 1,
      kind: 'repurpose-kit',
      source: {
        item: item.id, sha256: item.hash, masterSha256: item.master?.hash ?? null, kind: item.kind, stage: stage(item),
        title: plain(item.title, 120), channel: item.vertical, channelLabel: plain(label, 60),
        width: item.width, height: item.height, seconds: item.kind === 'video' ? round(item.seconds) : null,
      },
      slots,
      formats: FORMATS.map((spec) => formatFor(spec, item, slots, hyperframes)),
      launchWeek: { publishing: 'manual', link, checklist: checklist(link) },
    };
  }
  function slotsFrom(input, previous) {
    requireValue(input === undefined || (input && typeof input === 'object' && !Array.isArray(input) &&
      Object.keys(input).every((k) => SLOTS.some((s) => s.slot === k))), 'Use the interrupt, payoff and cta lines.');
    return Object.fromEntries(SLOTS.map(({ slot }) => {
      const value = input && Object.hasOwn(input, slot) ? input[slot] : (previous?.slots?.[slot] ?? null);
      if (value === null) return [slot, null];
      requireValue(typeof value === 'string' && value.length <= 200 && clean(value) && !SECRET_TEXT.test(value),
        'Keep each line short, plain and free of private details.');
      return [slot, plain(value, 200) || null];
    }));
  }

  async function read(id) {
    const { item, label } = await current(id);
    const reason = refusal(item);
    if (reason) {
      if (reason === SENT_BACK || reason.startsWith('This concept is permanently retired')) await withdraw(item);
      return { item: item.id, hash: item.hash ?? null, eligible: false, reason, kit: null, current: false };
    }
    const old = await saved(item), kit = sealed(old) ? old : null;
    if (kit && killedReason({...item,metadata:kit.slots})) {
      await withdraw(item);
      return {item:item.id,hash:item.hash,eligible:true,reason:null,kit:null,current:false};
    }
    return { item: item.id, hash: item.hash, eligible: true, reason: null, kit,
      current: !!kit && kit.signature === sha(build(item, label, kit.slots)) };
  }

  async function write(id, input) {
    requireValue(input && typeof input === 'object' && digest.test(input.hash ?? ''), 'Choose the exact version.');
    const { item, label } = await current(id);
    requireValue(item.hash === input.hash, 'That version changed. Check the latest one.', 409);
    const reason = refusal(item);
    if (reason === SENT_BACK || reason?.startsWith('This concept is permanently retired')) await withdraw(item);
    requireValue(!reason, reason, 409);
    const old = await saved(item);
    const slots = slotsFrom(input.slots, old);
    const blocked = killedReason({...item,metadata:slots});
    requireValue(!blocked,blocked,409);
    const content = build(item, label, slots);
    const signature = sha(content);
    if (sealed(old) && old.signature === signature) return { ok: true, created: false, kit: old };
    const kit = { ...content, signature, createdAt: now() };
    const home = folder(item), temp = join(home, randomUUID() + '.part');
    await mkdir(home, { recursive: true });
    await writeFile(temp, JSON.stringify(kit, null, 2) + '\n', { flush: true });
    await replaceState(temp, join(home, NAME));
    // The owner can send a piece back while the file is being written.
    const retired = killedReason({...item,metadata:slots});
    if (retired || sentBack(item)) {
      await withdraw(item);
      requireValue(false, retired || SENT_BACK, 409);
    }
    return { ok: true, created: true, kit };
  }
  // One writer at a time, so two clicks cannot interleave.
  function plan(id, input) {
    const job = pending.then(() => write(id, input));
    pending = job.catch(() => {});
    return job;
  }
  return { read, plan };
}
