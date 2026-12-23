import { readFile, stat } from 'node:fs/promises';

const flags = ['AI_BLIND_SPOT','FORMULA_FATIGUE','PRE_LAUNCH_PERFECTIONISM_ALERT'];
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const count = value => Number.isSafeInteger(value) && value >= 0;
const percent = value => Number.isFinite(value) && value >= 0 && value <= 100;
const list = value => Array.isArray(value) ? value : [];
const instant = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) &&
  Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : undefined;

// No raw records, notes, sources, arbitrary labels or platform identifiers cross
// the API. Percentages for separate posts cannot be averaged without weights.
function measured(row) {
  const analysis = row.analysis;
  const facts = object(row.facts) ? row.facts : {};
  const published = list(row.records).filter(r=>object(r) && r.published !== false &&
    (r.published === true || !!r.published_at));
  const metrics = {};
  for (const key of ['views','shares','reactions']) {
    if (count(facts[key])) metrics[key] = facts[key];
    else if (published.length && published.length === analysis.published_items &&
        published.every(r=>count(r[key]))) {
      const total = published.reduce((sum,r)=>sum+r[key],0);
      if (count(total)) metrics[key] = total;
    }
  }
  for (const [key,name] of [['ctr_pct','ctrPct'],['ret30_pct','ret30Pct'],['avd_pct','averageWatchedPct']]) {
    const value = facts[key] ?? (published.length === 1 && analysis.published_items === 1 ? published[0][key] : null);
    if (percent(value)) metrics[name] = value;
  }
  return metrics;
}

function summary(row) {
  const a = row?.analysis;
  if (!object(a) || row.error || !['ANALYZED','PUBLISHED_NO_TELEMETRY','PRE_LAUNCH_NO_VIEWER_DATA'].includes(row.status) ||
      (a.status && row.status !== a.status)) return {status:'unavailable'};
  const out = {status:row.status, flags:flags.filter(f=>list(a.flags).includes(f))};
  if (count(a.published_items)) out.published = a.published_items;
  if (count(a.items_with_viewer_data)) out.measured = a.items_with_viewer_data;
  if (row.status === 'ANALYZED') {
    Object.assign(out,measured(row));
    out.asOf = instant(row.facts?.as_of);
    const checks = list(row.facts?.claim_checks);
    const confirmed = checks.filter(c=>c?.result === 'CONFIRMED').length;
    const refuted = checks.filter(c=>c?.result === 'REFUTED').length;
    if (confirmed + refuted) out.claims = {confirmed,refuted,checked:confirmed+refuted};
    // This is a viewer disagreement signal, distinct from a formal score
    // calibration flag. Pending comparisons never count as losses.
    if (refuted && !confirmed && !out.flags.includes('AI_BLIND_SPOT')) {
      out.flags.push('AI_BLIND_SPOT');
      out.derivedFlags = ['AI_BLIND_SPOT'];
    }
  }
  if (out.flags.includes('FORMULA_FATIGUE')) {
    for (const run of list(a.formula_fatigue?.long_runs))
      if (count(run?.length) && run.length > (out.repeatCount ?? 0)) out.repeatCount = run.length;
  }
  if (out.flags.includes('PRE_LAUNCH_PERFECTIONISM_ALERT')) {
    for (const entry of list(a.pre_launch?.over_polish_limit)) {
      if (!count(entry?.polish_cycles) || entry.polish_cycles <= (out.polish?.rounds ?? 0)) continue;
      const episode = /^ep0*(\d{1,5})$/i.exec(entry.item_id);
      out.polish = {rounds:entry.polish_cycles,...(episode && {episode:Number(episode[1])})};
    }
  }
  return out;
}

export async function attentionHealth(config, channels) {
  for (const c of channels) delete c.attention;
  const file = config.attentionLedger;
  if (!file) return {status:'unconfigured'};
  try {
    const info = await stat(file);
    if (!info.isFile() || info.size > 4*1024*1024) throw Error();
    const data = JSON.parse((await readFile(file,'utf8')).replace(/^\uFEFF/,''));
    const generatedAt = instant(data?.generated_at);
    if (data?.schema_version !== 1 || !generatedAt || !object(data.channels)) throw Error();
    for (const c of channels) {
      const key = Object.hasOwn(data.channels,c.id) ? c.id : c.label;
      if (!Object.hasOwn(data.channels,key)) continue;
      if (key !== c.id && channels.some(other=>other !== c && (other.label === key || other.id === key))) continue;
      c.attention = summary(data.channels[key]);
    }
    return {status:'available',generatedAt};
  } catch (e) {
    return {status:e.code === 'ENOENT' ? 'unconfigured' : 'unavailable'};
  }
}
