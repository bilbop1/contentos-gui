import { readFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { SECRET_TEXT, plain } from './blockers.mjs';
import { clean } from './voice.mjs';

const object = x => !!x && typeof x === 'object' && !Array.isArray(x);
function line(value) {
  if (typeof value === 'number' && Number.isFinite(value)) value = String(value);
  if (Array.isArray(value)) value = value.filter(v=>typeof v === 'string').join(', ');
  if (typeof value !== 'string' || value.length > 512 || !clean(value) || SECRET_TEXT.test(value) ||
      /(?:\b[a-z]:[\\/]|\\\\|\/(?:home|users|tmp)\/|[\w.+-]+@[\w.-]+\.\w+|\b(?:tbd|todo|placeholder|unknown|none|n\/a)\b)/i.test(value)) return '';
  return plain(value,180).trim().slice(0,180);
}

// A producer's verification record, never an independent judgment by the desk.
export function creativeProof(p, hash, now = Date.now()) {
  const r = p?.competitor_recipe ?? p?.competitorRecipe;
  const check = p?.checks?.competitor_recipe_and_gravity ?? p?.checks?.competitor_recipe;
  if (!object(r) || (r.verified !== true && check?.status !== 'PASS') ||
      r.verified === false || (check && check.status !== 'PASS') ||
      (r.sha256 && r.sha256 !== hash) || (check?.sha256 && check.sha256 !== hash)) return;
  const raw = r.source ?? r.source_url;
  let source = line(raw);
  if (source && /^https?:/i.test(raw)) {
    try {
      const url = new URL(raw);
      if (url.username || url.password || url.pathname === '/' && !url.searchParams.has('v')) return;
      const video = url.searchParams.get('v');
      url.search = url.hash = '';
      if (/^(www\.)?youtube\.com$/i.test(url.hostname) && /^[\w-]{11}$/.test(video ?? '')) url.searchParams.set('v',video);
      source = url.href;
    } catch { return; }
  }
  const mechanics = line(r.borrowed_mechanics ?? r.mechanics);
  const upgrades = line(r.upgrades);
  const result = line(r.result ?? r.verified_result ?? (Number.isSafeInteger(r.views) && r.views > 0 ? r.views+' views' : ''));
  const stamp = r.checked_at ?? r.verified_at ?? r.observed_date;
  const checked = typeof stamp === 'string' && /^\d{4}-\d{2}-\d{2}/.test(stamp) ? Date.parse(stamp) : NaN;
  if (!source || !result || !mechanics || !upgrades || !Number.isFinite(checked) || checked > now) return;
  const claim = p.viral_edge_vs_rival ?? r.viral_edge_vs_rival;
  let edge = line(claim);
  if (object(claim)) {
    const rival = line(claim.rival_ref), why = line(claim.why_this_beats_rival), hook = line(claim.scroll_stop_hook);
    if (rival.length >= 4 && why.length >= 15 && hook.length >= 10)
      edge = {rival_ref:rival,why_this_beats_rival:why,scroll_stop_hook:hook};
  }
  const genome = p.anti_clone_genome_id ?? p.genome_id ?? p.genome_sha256 ?? p.anti_clone_genome?.id;
  return { competitor_recipe:{source, result, checked_at:new Date(checked).toISOString(), borrowed_mechanics:mechanics, upgrades},
    ...(edge && {viral_edge_vs_rival:edge}),
    ...(typeof genome === 'string' && /^[a-z0-9][a-z0-9_.-]{0,95}$/i.test(genome) && line(genome) && {anti_clone_genome_id:genome}) };
}

export function proofDiagnostics(items) {
  const gaps = [];
  for (const i of items) {
    if (i.archived || i.source !== 'artifact' || !['image','video'].includes(i.kind)) continue;
    const missing = ['competitor_recipe','viral_edge_vs_rival','anti_clone_genome_id'].filter(k=>!i.creativeProof?.[k]);
    if (missing.length) gaps.push({id:i.id, missing});
  }
  return gaps;
}

const windowSize = 12;
function firstWin(row) {
  if (!object(row) || row.retry_of || row.retry || row.retried || row.crashed || row.error || row.evidence_missing ||
      row.first_attempt === false || row.passed === false || row.success === false ||
      row.first_attempt_pass === false || row.first_attempt_success === false) return false;
  const attempt = row.attempt_number ?? row.attempt_no ?? row.attempt ?? 1;
  if (Number(attempt) !== 1) return false;
  if ('first_attempt_passed' in row && row.first_attempt_passed !== true) return false;
  if (row.evidence === false || row.final_pass === false || row.missing_evidence || row.retries > 0) return false;
  const outcome = row.outcome ?? row.result ?? row.status;
  if (outcome != null) return /^(?:pass|passed|win|won|accepted|success)$/i.test(String(outcome));
  return row.first_attempt_passed === true || row.final_pass === true || row.first_attempt_pass === true || row.first_attempt_success === true ||
    row.passed === true || row.success === true;
}

export function rollingYield(rows) {
  if (!Array.isArray(rows) || !rows.length) return {status:'UNKNOWN', starts:0};
  const recent = rows.slice(-windowSize);
  const starts = recent.length, wins = recent.filter(firstWin).length;
  return {windowSize,...rate(starts,wins)};
}

function rate(starts,wins) {
  return {starts,wins,rate:wins/starts,status:wins*3 < starts ? 'FACTORY_OVERHAUL_REQUIRED' : 'OK'};
}

// Batch ledgers report counts, not individual attempts. Weight each start
// equally and never use the final count to fill a missing first-pass count.
export function batchYield({runs, window_runs = 3}) {
  const unknown = {status:'UNKNOWN'};
  if (!Array.isArray(runs) || !runs.length || !Number.isSafeInteger(window_runs) || window_runs < 1) return unknown;
  const recent = [...runs].sort((a,b)=>String(a?.batch_date).localeCompare(String(b?.batch_date))).slice(-window_runs);
  let starts=0, wins=0, final=0;
  for (const row of recent) {
    const {planned:n,first_attempt_ready:first,final_ready:last} = row ?? {};
    if (!Number.isSafeInteger(n) || n < 1 || !Number.isSafeInteger(first) || first < 0 || first > n ||
        (last != null && (!Number.isSafeInteger(last) || last < 0 || last > n))) return unknown;
    starts += n;
    wins += first;
    final += last ?? NaN;
  }
  if (!Number.isSafeInteger(starts)) return unknown;
  return {windowRuns:window_runs, runs:recent.length,...rate(starts,wins),
    ...(Number.isSafeInteger(final) && {finalWins:final,finalRate:final/starts})};
}

const names = ['yield_ledger.json','yield-ledger.json','yield_ledger.jsonl','yield-ledger.jsonl',
  'attempts.jsonl','attempt_log.jsonl','attempts.json','attempt_log.json'];
async function readLedger(config,{id,priority}) {
  const override = config.yieldLedgers?.find(row=>row.id===id);
  const source = config.sources?.find(s=>s.id===id);
  const home = source?.repo ?? (source?.path && dirname(source.path)) ??
    (id.startsWith('folder-') ? config.watchFolders?.[priority-1] : undefined);
  const files = override ? [override.path] : home
    ? ['','data','contentos'].flatMap(dir=>names.map(name=>join(home,dir,name))) : [];
  for (const file of files) {
    try {
      const info = await stat(file);
      if (!info.isFile() || info.size > 4*1024*1024) throw Error();
      const text = (await readFile(file,'utf8')).replace(/^\uFEFF/,'');
      const log = /\.jsonl$/i.test(file) ? text.split(/\r?\n/).filter(s=>s.trim()).map(s=>JSON.parse(s)) : JSON.parse(text);
      const rows = Array.isArray(log) ? log : log?.attempts ?? log?.starts;
      if (log?.channel && log.channel !== id) return {status:'UNKNOWN'};
      return log?.runs != null ? batchYield(log) : rollingYield(rows);
    } catch (e) {
      if (e.code !== 'ENOENT') return {status:'UNKNOWN'};
    }
  }
  if (override) return {status:'UNKNOWN'};
}

export async function channelHealth(config, channels) {
  const extra = new Map();
  for (const source of [...(config.sources ?? []),...(config.yieldLedgers ?? [])]) {
    if (!channels.some(c=>c.id===source.id) && !extra.has(source.id))
      extra.set(source.id,{id:source.id,label:source.label ?? source.id,owner:0,total:0});
  }
  await Promise.all([...channels,...extra.values()].map(async channel => {
    const health = await readLedger(config, channel);
    if (health) channel.yieldHealth = health;
    else delete channel.yieldHealth;
  }));
  for (const c of extra.values()) if (c.yieldHealth) channels.push(c);
}
