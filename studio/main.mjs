import { h, icon, ct, dur, aspect, verbs, el, api, short, plan, ago, clip, checklist, publishLink } from './ui.mjs';
import { followCuts, stamp, waiting } from './cuts.mjs';
import { accounts } from './publish.mjs';
import { calendar, calendarHeader, rail, scoped, scopeFrom, scopeUrl } from './channels.mjs';
import { createStage } from './stage.mjs';
import { createRadial } from './radial.mjs';
import { metaPanel } from './meta.mjs';
import { createTour } from './tour.mjs';
import { micMeter, followMic } from './mic.mjs';
import { createNeeds } from './needs.mjs';

// Decisions wait this long on the client before they are saved, so U is a true cancel.
const DELAY = Number(document.documentElement.dataset.delay) || 5000;
const S = {
  data: null,
  portfolio: null,
  view: 'now',
  sel: null,
  pending: new Map(),
  fixing: null,
  confirm: null,
  agentsOpen: false,
  doneOpen: false,
  archivedOpen: false,
  last: null,
  error: null,
  sessionTotal: null,
  popAt: 0,
};
const $ = (s, root = document) => root.querySelector(s);
const esc = (s) => String(s).replace(/["\\]/g, '\\$&');
const uuid = () => globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
const later = (fn, ms) => window.setTimeout(fn, ms);
const meter = micMeter(window);
const pulseEl = $('#pulse'),
  viewEl = $('#view'),
  agentsEl = $('#agents'),
  toastsEl = $('#toasts'),
  layerEl = $('#layer');

const items = () => S.data?.items ?? [];
const byId = (id) => items().find((i) => i.id === id);
const lane = (id) => S.data?.verticals.find((v) => v.id === id);
const status = (i) => S.pending.get(i.id) ?? (i.decision ? { ...i.decision, saved: true } : null);
// A call is an item that waits on the owner. The headline counts exactly these.
const open = (i) => i.owner && !status(i);
const ownerLeft = () => items().filter(open).length;
const lower = (s) => s.slice(0, 1).toLowerCase() + s.slice(1);

const stage = createStage({
  items,
  lane,
  status,
  decide: (i, action, note, extra) => decide(i, action, note, extra),
  undo,
  close: () => closeStage(),
  go: (id, mode, take) => go(stageHash(id, mode, take), true),
  toast: (text, tone) => toast(text, tone),
  reload: () => load(true),
  radial: () => radial.openForSelected(),
});
const radial = createRadial({
  byId,
  status,
  selected: () => byId(S.sel),
  stageItem: () => (stage.isOpen() ? stage.current() : null),
  blocked: () => tour.active() || !layerEl.hidden,
  run(item, action) {
    if (action === 'open') return openStage(item);
    if (action === 'close') return closeStage();
    if (action === 'compare') return go(stageHash(item.id, 'compare'), true);
    if (action === 'undo') return undo(item);
    if (stage.isOpen() && stage.current()?.id === item.id) return stage.act(action);
    return explicit(item, action);
  },
});
const openStage = (i) => i && go(stageHash(i.id, stage.home(i)), true);
// Everything that waits on the owner outside this page. Read only.
const needs = createNeeds({
  panel: (title, body) => panel(title, body),
  layer: layerEl,
  toast: (text, tone) => toast(text, tone),
  onChange() {
    const slot = $('.needs-slot', viewEl);
    if (slot) slot.innerHTML = needs.bar();
  },
});

// ---------- data ----------
async function load(quiet) {
  try {
    const all = await api(S.archivedOpen ? 'inbox?archived=1' : 'inbox');
    S.archive = all.items.filter(i=>i.archived);
    all.items = all.items.filter(i=>!i.archived);
    S.all = all;
    S.scope = scopeFrom(all);
    const data = scoped(all, S.scope);
    const before = JSON.stringify(S.data);
    S.data = data;
    S.error = null;
    const openNow = items().filter(open).length;
    if (S.sessionTotal == null || openNow > S.sessionTotal) S.sessionTotal = openNow;
    if (!S.sel || !byId(S.sel)) S.sel = (items().find(open) ?? items()[0])?.id ?? null;
    // An empty calendar still shows the next seven days.
    if (!quiet || S.archivedOpen || before !== JSON.stringify(data)) render();
    else renderAgents();
    stage.refresh();
  } catch (e) {
    S.error = e.message;
    if (!S.data) render();
  }
}
async function loadPortfolio() {
  try {
    S.portfolio = await api('portfolio');
  } catch {
    S.portfolio = { queue: { available: false }, projects: [] };
  }
  renderPulse();
  renderAgents();
  const m = $('.nodes-m', viewEl);
  if (m) m.innerHTML = lease();
}

// ---------- pulse strip ----------
// Worker status in plain words. Job names stay in the tooltip and the drawer.
function nodes() {
  const q = S.portfolio?.queue;
  if (!q?.available) return [];
  return q.nodes.map((n) => {
    const jobs = (q.tickets ?? []).filter((t) => t.state === 'running' && String(t.node ?? '').toLowerCase() === n.name.toLowerCase());
    const state = !n.reachable ? 'off' : jobs.length || n.gpuUsed ? 'run' : n.hold ? 'hold' : 'idle';
    const what = !n.reachable ? 'offline' : jobs.length ? jobs.length + (jobs.length === 1 ? ' job running' : ' jobs running') : n.gpuUsed ? 'busy' : n.hold ? 'paused' : 'idle';
    return { name: n.name, state, what, jobs };
  });
}
function lease() {
  const q = S.portfolio?.queue;
  if (!S.portfolio) return `<span class="node"><i class="led wait"></i><span class="wait-t">Checking the machines</span></span>`;
  if (q?.configured === false) return '';
  if (!q?.available) return `<span class="node"><i class="led off"></i><span class="wait-t">Can't reach the render queue</span></span>`;
  return nodes()
    .map((n) => `<span class="node" title="${h(n.name + ': ' + (n.jobs.map((j) => j.name).join(', ') || n.what))}"><i class="led ${n.state}"></i><b>${h(n.name)}</b><span class="what">${h(n.what)}</span></span>`)
    .join('');
}
function renderPulse() {
  const d = S.data;
  const left = d ? ownerLeft() : null;
  const working = agentRows().length;
  pulseEl.innerHTML = `
    <a class="brand" href="#/now" aria-label="ContentOS GUI home"><span class="logo">${icon('play')}</span><span class="word">ContentOS GUI</span></a>
    <div class="grow"></div>
    ${meter.markup}
    <div class="lease" aria-label="Workers">${lease()}</div>
    ${working ? `<button type="button" class="agents-chip" data-act="agents" aria-expanded="${S.agentsOpen}" title="What agents are working on">${icon('bolt')}<b class="num">${working}</b> agents</button>` : ''}
    ${left != null ? `<button type="button" class="calls ${left ? 'on' : ''}" data-act="next-call" title="Decisions waiting for you"><b class="num">${left}</b>${left === 1 ? ' call' : ' calls'}</button>` : ''}
    <button type="button" class="cmdk" data-act="palette" aria-label="Search and commands">${icon('search')}<span class="lbl">Search</span></button>`;
  if (S.all) rail(S.all, S.scope, pulseEl);
  meter.mount(pulseEl);
}

// ---------- Now ----------
// Three roles, each with an icon and a word: yours (accent), agents (quiet) and blocked items (lock).
const isDecided = (i) =>
  !!status(i)?.saved ||
  ['approved', 'posted'].includes(i.cut?.state) ||
  !!i.drafts?.some((d) => ['saving', 'saved', 'scheduled', 'posted', 'thumbnail'].includes(d.state));
const role = (i) => i.archived ? 'archived' : i.blocked ? 'held' : isDecided(i) ? 'done' : i.owner ? 'call' : 'agent';
const archiveBtn = (i, restore = false) =>
  `<button type="button" class="btn" data-archive="${restore ? 'restore' : 'hide'}">${restore ? 'Restore' : 'Hide'}</button>`;
function badge(i) {
  const r = role(i);
  if (r === 'call')
    return `<span class="badge b-call tn-${h(i.status.tone)}">${icon(i.perimeter || i.blocked ? 'lock' : i.status.tone === 'pass' ? 'check' : 'spark')}${h(i.status.label || 'Your call')}</span>`;
  if (r === 'held') return `<span class="badge b-held">${icon('lock')}${h(i.status.label || 'Blocked')}</span>`;
  return `<span class="badge b-agent">${icon('bolt')}${h(i.status.label || 'Agents')}</span>`;
}
// Every video opens in the edit studio in one click: watch it, say what is wrong, see it fixed.
const editLink = (i) => (i.kind === 'video' ? `<a class="chip bl edit-go" href="/edit#${h(encodeURIComponent('item-' + i.id))}" title="${h('Open ' + i.title + ' in the edit studio')}">${icon('fix')}Edit &amp; Yap</a>` : '');
function stateOverlay(i) {
  const st = status(i);
  if (!st) return '';
  const pending = !st.saved;
  return `<div class="state s-${st.action}">${icon(st.action === 'approve' ? 'check' : st.action === 'fix' ? 'fix' : 'hold')}<b>${verbs[st.action]}</b><span>${pending ? 'Saving in 5s · click Undo' : st.at ? ct(st.at) : ''}</span></div>`;
}
// Decision strip under the artwork. Dense rows omit repetitive "if skipped" boilerplate.
function foot(i, solo) {
  if (i.blocked) return checklist(i) + publishLink(i);
  if (status(i)) return '';
  if (S.fixing === i.id)
    return `<div class="foot"><div class="fixline"><input class="fix-in" type="text" maxlength="500" aria-label="Fix note" placeholder="${h(i.recommendation?.note ?? 'What should change?')}"></div><div class="foot-2"><button type="button" class="act primary" data-do="sendfix">${icon('send')}<span class="lbl">Send fix</span></button><button type="button" class="act" data-do="cancelfix"><span class="lbl">Cancel</span></button></div></div>`;
  const p = plan(i);
  const armed = S.confirm === i.id;
  return `<div class="foot">
      <button type="button" class="act primary${armed ? ' armed' : ''}" data-do="accept">${icon(armed ? 'lock' : p.icon)}<span class="lbl">${h(armed ? 'Click again to confirm' : p.label)}</span></button>
      <div class="foot-2">${p.others.map((o) => `<button type="button" class="act" data-do="${o.act}">${icon(o.icon)}<span class="lbl">${o.label}</span></button>`).join('')}</div>
      ${solo ? `<p class="skip"><b>If you skip it:</b> ${h(lower(p.skipped))}</p>` : ''}
    </div>`;
}
function poster(i, eager) {
  const a = aspect(i);
  const box = a === 'r45' ? 'r45' : 'r169';
  const fit = a === 'r916' || a === 'r11';
  const src = i.poster ? h(i.poster) : '';
  const load = eager ? 'fetchpriority="high"' : 'loading="lazy"';
  return `<div class="poster ${box}${fit ? ' fit' : ''}${src ? '' : ' none'}" data-open role="button" tabindex="-1" aria-label="${h('Open ' + i.title)}">
      ${src && fit ? `<img class="bg" src="${src}" alt="" loading="lazy" decoding="async">` : ''}
      ${src ? `<img class="fg" src="${src}" alt="" ${load} decoding="async">` : `<span class="glyph">${icon('warn')}</span>`}
      <span class="shade"></span>
      ${badge(i)}
      ${i.takes?.length > 1 ? `<span class="chip tr" title="${i.takes.length} takes">${icon('takes')}<span class="num">${i.takes.length}</span></span>` : ''}
      ${i.seconds ? `<span class="chip br num">${dur(i.seconds, i.master)}</span>` : ''}
      ${editLink(i)}
      ${stateOverlay(i)}
      <span class="countdown"></span>
    </div>`;
}
function tone(i) {
  const t = i.status.tone;
  return t === 'pass' ? icon('check', 'ok') : i.blocked || i.perimeter ? icon('lock') : '';
}
// A call card: accent ring and a filled primary button for every open decision.
function comparison(i) {
  const proof = i.creativeProof, recipe = proof?.competitor_recipe;
  if (!recipe) return '';
  const edge = proof.viral_edge_vs_rival;
  const details = [
    ['Source',recipe.source],['Result',recipe.result],['Checked',recipe.checked_at.slice(0,10)],
    ['What worked',recipe.borrowed_mechanics],['Our changes',recipe.upgrades],
    ['Rival',edge?.rival_ref],['Opening',edge?.scroll_stop_hook],
    ['Our advantage',typeof edge === 'string' ? edge : edge?.why_this_beats_rival],['Structure ID',proof.anti_clone_genome_id],
  ];
  return '<details class="recipe"><summary>Competitor comparison</summary><dl>' +
    details.filter(([,value])=>value).map(([name,value])=>'<dt>'+h(name)+'</dt><dd>'+h(value)+'</dd>').join('') + '</dl></details>';
}

const healthDate = date => new Date(date).toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
const healthTime = value => new Date(value).toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',
  minute:'2-digit',timeZone:'America/Chicago'})+' CT';

function yieldLine(y) {
  const parts = [];
  if (y.source === 'snapshot') parts.push('Saved copy from '+healthTime(y.asOf));
  if (y.status === 'POST_OVERHAUL_PROBATION')
    parts.push('On probation'+(y.windowRuns ? ' · '+y.runs+' of '+y.windowRuns+' batches' : ''));
  const batch = y.latestBatch;
  const percent = Math.round(y.rate*1000)/10+'%';
  if (y.starts && (!batch || y.runs > 1)) {
    parts.push(y.wins+' of '+y.starts+' passed first try ('+percent+')');
    if (y.finalWins != null && y.finalWins !== y.wins) parts.push(y.finalWins+' after revisions');
  } else if (!y.starts && y.status !== 'POST_OVERHAUL_PROBATION') parts.push('No usable attempt log');
  if (batch) parts.push(healthDate(batch.date)+' batch '+batch.wins+'/'+batch.starts+' first try'+
    (y.runs === 1 ? ' ('+percent+')' : '')+', '+batch.finalWins+' ready');
  if (y.status === 'FACTORY_OVERHAUL_REQUIRED' && y.source !== 'snapshot') parts.push('Review production before starting more');
  return parts.join(' · ');
}

function audienceLine(a, generatedAt) {
  if (a.status === 'unavailable') return 'Viewer numbers unavailable';
  const parts = [];
  if (a.views != null) parts.push(a.views.toLocaleString('en-US')+' views');
  if (a.shares != null) parts.push(a.shares.toLocaleString('en-US')+' shares');
  if (a.ctrPct != null) parts.push(a.ctrPct+'% click-through');
  if (a.ret30Pct != null) parts.push(a.ret30Pct+'% still watching at 30s');
  if (!parts.length) parts.push(a.status === 'PRE_LAUNCH_NO_VIEWER_DATA' ? 'Nothing published yet' : 'No viewer numbers yet');
  if (a.claims) parts.push('Viewers confirmed '+a.claims.confirmed+'/'+a.claims.checked+' predicted wins');
  if (a.flags.includes('AI_BLIND_SPOT') && !a.derivedFlags?.includes('AI_BLIND_SPOT'))
    parts.push('Review scores disagree with viewers');
  if (a.flags.includes('FORMULA_FATIGUE'))
    parts.push(a.repeatCount ? 'Same format '+a.repeatCount+' times in a row' : 'Format repeated too often');
  if (a.flags.includes('PRE_LAUNCH_PERFECTIONISM_ALERT')) {
    const episode = a.polish?.episode ? 'Episode '+a.polish.episode+' · ' : '';
    parts.push(a.polish ? episode+a.polish.rounds+' polish rounds, still unpublished' : 'Too many edits before release');
  }
  parts.push((a.asOf ? 'As of ' : 'Ledger ')+healthTime(a.asOf ?? generatedAt));
  return parts.join(' · ');
}

function healthStrip(data) {
  const rows = data.verticals.filter(v=>v.yieldHealth || v.attention).map(v=>{
    const y = v.yieldHealth, a = v.attention;
    const low = a?.flags?.length || a?.status === 'unavailable' ||
      (y && (!['OK','HEALTHY'].includes(y.status) || y.source === 'snapshot'));
    const lines = [a && audienceLine(a,data.attention.generatedAt),y && yieldLine(y)].filter(Boolean);
    return '<li class="'+(low?'low':'')+'"><b>'+h(v.label)+'</b> '+lines.map(h).join('<br>')+'</li>';
  });
  if (data.attention?.status === 'unavailable') rows.push('<li>Viewer numbers could not be read.</li>');
  if (data.concepts?.source === 'unavailable') rows.unshift('<li class="low">Review paused. The retired concepts list could not be checked.</li>');
  return rows.length ? '<ul class="yield-strip" aria-label="Channel health">'+rows.join('')+'</ul>' : '';
}

function callCard(i, eager, solo) {
  if (waiting(i)) return `<article class="card sent-card" data-cut="${i.cut.state}" data-id="${h(i.id)}">
    <button class="sent-art" data-open aria-label="${h('Review ' + i.title)}"><img alt="" src="${h(i.poster)}">${stamp(i)}</button>
    <a href="/edit#${h(encodeURIComponent(i.projectId || 'item-' + i.id))}">
      <div class="sent-body"><h3>${h(i.title)}</h3><p>${h(i.cut.reason)}</p>
        <span>${i.cut.rejected ? 'Old cut · Sent back' : 'Waiting for a new cut'} ${icon('right')}</span></div>
    </a>${checklist(i)}${publishLink(i)}${clearHold(i)}${archiveBtn(i)}</article>`;
  const st = status(i);
  return `<article class="card call${solo ? ' solo' : ''}${S.sel === i.id ? ' sel' : ''}${st ? ' decided d-' + st.action : ''}${st && !st.saved ? ' pending' : ''}" data-id="${h(i.id)}">
    ${poster(i, eager)}
    <div class="body">
      <div class="meta">
        <h3 class="title">${h(i.title)}</h3>${comparison(i)}
        <p class="receipt">${tone(i)}${h(i.receipt ?? '')}</p>
        ${solo && (i.verdict || i.recommendation?.why) ? `<p class="why">${h(i.verdict ?? i.recommendation.why)}</p>` : ''}
      </div>
      ${foot(i, solo)}
    </div>
  </article>`;
}
// Quiet card for work that does not wait on the owner.
const clearHold = i => i.decision?.action === 'hold' ? '<button type="button" class="btn" data-do="clear-hold">Clear hold</button>' : '';
function miniCard(i) {
  const st = status(i);
  const a = aspect(i);
  const fit = a !== 'r169';
  const src = i.poster ? h(i.poster) : '';
  const r = role(i);
  const details = i.needsVoice ? `<button type="button" class="btn primary" data-record-voice="${h(i.projectId || 'item-'+i.id)}">Record voice</button>
    <a class="btn" href="/edit?tab=voice#${h(i.projectId || 'item-'+i.id)}">Open in Edit</a>
    ${['script','labels'].map(key=>i[key]?`<details class="voice-copy"><summary>${key==='script'?'Script':'Recording times'}</summary><pre>${h(i[key])}</pre></details>`:'').join('')}` : '';
  const drafts = (i.drafts || []).map(d=>`<p class="draft-note" role="status">${h(d.label)}
    ${d.slot ? h(ct(d.slot)) : ''}${d.link ? ` <a href="${h(d.link)}" target="_blank" rel="noopener">Open in Studio</a>` : ''}
    ${d.retry ? '<button class="btn" data-draft="retry">'+(i.plan?.startsWith('schedule-')?'Schedule on Facebook':i.kind==='video'?'Save private drafts':'Retry')+'</button>' : ''}
    ${d.state==='scheduled' && d.slot>Date.now()+60000 ? '<button class="btn" data-draft="cancel">Cancel schedule</button>':''}</p>`).join('');
  const done = i.cut && ['posted','approved'].includes(i.cut.state) ? stamp(i) : st ? `<span class="badge b-done s-${st.action}">${icon(st.action === 'approve' ? 'check' : st.action === 'fix' ? 'fix' : 'hold')}${verbs[st.action]}</span>` : badge(i);
  const canUndoDone = st?.saved && (st.action === 'hold' || (S.last?.id === i.id && Date.now() < S.last.until)) && !i.drafts?.some((d) => ['saving', 'scheduled', 'posted', 'saved', 'check', 'thumbnail'].includes(d.state));
  const doneActions = canUndoDone ? `<button type="button" class="btn" data-do="undo-item">${icon('undo')}Undo</button>` : '';
  const hideAction = i.archived ? archiveBtn(i, true) : r === 'held' ? archiveBtn(i, false) : '';
  return `<article class="card mini r-${r}${S.sel === i.id ? ' sel' : ''}${st ? ' decided d-' + st.action : ''}${st && !st.saved ? ' pending' : ''}" data-id="${h(i.id)}">
    <div class="poster r169${fit ? ' fit' : ''}${src ? '' : ' none'}" data-open role="button" tabindex="-1" aria-label="${h('Open ' + i.title)}">
      ${src && fit ? `<img class="bg" src="${src}" alt="" loading="lazy" decoding="async">` : ''}
      ${src ? `<img class="fg" src="${src}" alt="" loading="lazy" decoding="async">` : `<span class="glyph">${icon('warn')}</span>`}
      <span class="shade"></span>
      ${i.blocked ? badge(i) : done}
      ${i.seconds ? `<span class="chip br num">${dur(i.seconds, i.master)}</span>` : ''}
      ${editLink(i)}
      <span class="countdown"></span>
    </div>
    <div class="meta">
      <h3 class="title">${h(i.title)}</h3>${comparison(i)}
      ${details}
      ${i.archived ? `<p class="receipt">Hidden from your desk</p>${hideAction}` : i.blocked ? checklist(i) + (i.post?.rights?.tone === 'hold' ? '' : publishLink(i)) + clearHold(i) + hideAction : (drafts || `<p class="receipt">${st ? (st.saved ? (st.at ? 'Decided ' + ct(st.at) : 'Decided') : 'Saving in 5s · click Undo') : h(i.receipt ?? '')}</p>`) + doneActions}
    </div>
  </article>`;
}
function laneHead(v, right) {
  const initial = v.label.replace(/^The /, '').slice(0, 1);
  return `<header class="lane-info">
      <div class="lane-name"><span class="mark">${h(initial)}</span><h2>${h(v.label)}</h2>${v.priority === 1 ? '<span class="pri" title="Top priority">#1</span>' : ''}${v.sample ? '<span class="pri sample">Sample</span>' : ''}</div>
      ${v.tagline ? `<p class="tagline">${h(v.tagline)}</p>` : ''}
      ${right}
    </header>`;
}
// Zones in priority order: calls first, then blocked items, agent work and finished decisions.
function zones() {
  const d = S.data;
  const calls = items().filter((i) => !i.archived && i.owner && !isDecided(i));
  const by = (list) => d.verticals.map((v) => [v, list.filter((i) => i.vertical === v.id)]).filter(([, l]) => l.length);
  let eager = 8;
  const needs = by(calls)
    .map(([v, list]) => {
      const portrait = list.every((i) => !waiting(i) && aspect(i) === 'r45');
      const solo = list.length === 1 && !portrait && !waiting(list[0]);
      const need = list.filter(open).length;
      return `<section class="lane${solo ? ' has-solo' : ''}" data-lane="${h(v.id)}" aria-label="${h(v.label)}">
        ${laneHead(v, `<p class="need on"><b class="num">${need}</b> waiting</p>`)}
        <div class="cards ${solo ? 'c1' : portrait ? 'c6' : 'c4'}">${list.map((i) => callCard(i, eager-- > 0, solo)).join('')}</div>
      </section>`;
    })
    .join('');
  const laneGroups = (id, title, list) =>
    by(list)
      .map(
        ([v, l]) => `<section class="lane quiet" data-lane="${h(v.id)}" aria-label="${h(v.label + ' · ' + title)}">
        <header class="lane-info"><div class="lane-name"><span class="mark">${h(v.label.replace(/^The /, '').slice(0, 1))}</span><h3>${h(v.label)}</h3>${v.priority === 1 ? '<span class="pri" title="Top priority">#1</span>' : ''}</div>${v.tagline && id === 'agents' ? `<p class="tagline">${h(v.tagline)}</p>` : ''}</header>
        <div class="cards mini">${l.map(miniCard).join('')}</div>
      </section>`,
      )
      .join('');
  const quiet = (id, title, note, ic, list) =>
    list.length
      ? `<section class="zone z-${id}" aria-label="${title}">
        <header class="zone-h">${icon(ic)}<h2>${title}</h2><span class="zh-n num">${list.length}</span><span class="zh-s">${note}</span></header>
        ${laneGroups(id, title, list)}
      </section>`
      : '';
  const drawer = (id, key, title, note, ic, list, isOpen) =>
    list.length
      ? `<details class="zone z-${id} z-drawer" data-drawer="${key}"${isOpen ? ' open' : ''}>
        <summary class="zone-h">${icon(ic)}<h2>${title}</h2><span class="zh-n num">${list.length}</span><span class="zh-s">${note}</span><span class="zh-toggle">${isOpen ? 'Hide' : 'Show'}</span></summary>
        ${laneGroups(id, title, list)}
      </details>`
      : '';
  const hiddenCount = d.verticals.reduce((n,v)=>n+(v.archivedCount || 0),0);
  const archive = hiddenCount ? `<details class="zone z-archived z-drawer" data-drawer="archived"${S.archivedOpen ? ' open' : ''}>
    <summary class="zone-h">${icon('box')}<h2>Archived / Deprecated</h2><span class="zh-n num">${hiddenCount}</span>
      <span class="zh-toggle">${S.archivedOpen ? 'Hide' : 'Show'}</span></summary>
    ${S.archivedOpen ? (S.archive ?? []).filter(i=>!S.scope || i.vertical===S.scope).map(i=>
      `<div class="archive-row"><div><b>${h(i.title)}</b><p>${h(lane(i.vertical)?.label)} · ${h(i.lifecycle)}
      ${i.hash ? ' · '+h(i.hash.slice(0,12)) : ''}</p>
      ${i.kind==='notice' && i.receipt ? `<p>${h(i.receipt)}</p>` : ''}</div>
      ${i.restorable ? `<span data-id="${h(i.id)}">${archiveBtn(i,true)}</span>` : ''}</div>`).join('') : ''}
    </details>` : '';
  const active = items().filter((i) => !i.archived);
  const held = active.filter(waiting);
  const voice = active.filter((i) => i.needsVoice && !waiting(i));
  const rest = active.filter((i) => !calls.includes(i) && !waiting(i) && !voice.includes(i));
  const done = rest.filter((i) => role(i) === 'done');
  return (
    (needs ? `<section class="zone z-needs" aria-label="Needs you">${needs}</section>` : '') +
    quiet('voice','Needs your voice','The picture is ready. Record the final take.','play',voice) +
    (held.length ? '<section class="zone"><h2>Waiting for new cuts</h2><div class="cards c4">'+held.map(i=>callCard(i,false,false)).join('')+'</div></section>':'') +
    quiet('held', 'Still cooking', 'Here’s what’s missing.', 'lock', rest.filter((i) => role(i) === 'held')) +
    quiet('agents', 'Being worked on', 'Nothing you need to do.', 'bolt', rest.filter((i) => role(i) === 'agent')) +
    drawer('done', 'decided', 'Decided', 'Approved, scheduled and decided items stay tucked away here.', 'check', done, S.doneOpen) +
    archive
  );
}
function skeleton() {
  const row = (n, cls) => `<div class="cards ${cls}">${'<div class="card ghost"><div class="poster r169"></div><div class="meta"><i></i><i></i></div></div>'.repeat(n)}</div>`;
  return `<header class="now-head"><div><h1 class="ghost-line">Loading your desk</h1></div></header>
    ${[4, 6].map((n) => `<section class="lane"><header class="lane-info"><i class="ghost-line"></i></header>${row(n, n === 6 ? 'c6' : 'c4')}</section>`).join('')}`;
}
function nowView() {
  const d = S.data;
  if (!d) return S.error ? `<div class="empty">${icon('warn')}<p>${h(S.error)}</p></div>` : skeleton();
  const left = ownerLeft();
  const total = Math.max(S.sessionTotal ?? left, left);
  const cleared = Math.max(0, total - left);
  const pct = total ? Math.round((cleared / total) * 100) : 100;
  const freshPop = Date.now() - S.popAt < 650;
  const title = d.concepts?.source === 'unavailable' ? 'Review paused' : left
    ? `<b class="num">${left}</b> ${left === 1 ? 'call left' : 'calls left'}`
    : d.complete
      ? items().some(waiting) ? 'Waiting for new cuts'
        : items().some(i => i.post?.rights?.tone === 'hold') ? 'No decisions waiting'
        : `<span class="clear-word">${icon('check')}All clear</span>`
      : "Some folders didn't load";
  const meter =
    total > 0
      ? `<div class="momentum${left === 0 ? ' done' : ''}${freshPop ? ' pop' : ''}" data-pct="${pct}">
          <span class="mom-track" aria-hidden="true"><i class="mom-fill"></i></span>
          <span class="mom-lbl num">${cleared} of ${total} cleared${cleared === 0 ? ' · five seconds to undo' : ''}</span>
        </div>`
      : `<p class="sub">Last checked · <span class="nw">${ct(d.asOf)}</span></p>`;
  const body = zones();
  return `<header class="now-head${left === 0 && d.complete ? ' all-clear' : ''}">
      <div class="head-l"><h1>${title}</h1>${meter}</div>
      <p class="pointer-hint">Right-click or hold any card for quick actions</p>
    </header>
    ${healthStrip(d)}
    <p class="nodes-m" aria-label="Workers">${lease()}</p>
    ${S.scope ? '' : `<div class="needs-slot">${needs.bar()}</div>`}
    ${body || `<div class="empty">${icon('grid')}<p>Nothing finished to show yet.</p></div>`}`;
}

// ---------- Week ----------
function showAccounts() {
  const root=$('[data-accounts]',viewEl);
  accounts(root,S.scope).then(()=>{
    const button=document.createElement('button');
    button.className='btn';button.textContent='Facebook Page settings';
    button.onclick=()=>metaPanel({ panel, layer: layerEl, items, toast });
    root.append(button);
  });
}
function weekView() {
  const w = S.data?.week;
  if (!w) return skeleton();
  const cols = w.days
    .map(
      (d) => `<section class="day${d.label === 'Today' ? ' today' : ''}">
      <header><b>${h(d.label)}</b><span class="num">${d.items.length || ''}</span></header>
      ${d.items
        .map(
          (r) => `<article class="slot${r.conflicts ? ' clash' : ''}">
          <div class="thumb${r.portrait ? ' tall' : ''}">${r.poster ? `<img src="${h(r.poster)}" alt="" loading="lazy">` : icon('calendar')}</div>
          <div class="slot-meta"><p class="t">${h(r.title)}</p><p class="m"><span class="num">${h(r.time)}</span> · ${h(r.platform)}</p><p class="m">${h(r.brand)} · ${h(r.handle)}</p>
          <p class="flags">${r.conflicts ? `<span class="flag fail">${icon('warn')}Clash ×${r.conflicts}</span>` : ''}${r.hiddenConflicts ? `<span class="flag fail">Other brand</span>` : ''}${r.beforeMaster ? `<span class="flag hold">Ahead of main video</span>` : ''}</p></div>
        </article>`,
        )
        .join('') || '<p class="free">Open</p>'}
    </section>`,
    )
    .join('');
  return `${calendarHeader(true,S.data.timeZone)}<p class="sub calendar-summary">${w.conflicts} clash${w.conflicts === 1 ? '' : 'es'} · ${w.beforeMaster} ahead of the main video${w.later ? ' · ' + w.later + ' later' : ''}</p>
    <div class="week">${cols}</div>`;
}

// ---------- agents strip ----------
// Live queue first (sampled seconds ago), then each lead's latest line with its real age.
function agentRows() {
  const rows = [];
  const running = (S.portfolio?.queue?.tickets ?? []).filter((t) => t.state === 'running');
  if (running.length && !S.scope) {
    const on = nodes().filter((n) => n.jobs.length).map((n) => n.name);
    rows.push({
      who: 'Render queue',
      line: running.length + (running.length === 1 ? ' job running' : ' jobs running') + (on.length ? ' on ' + on.join(' and ') : ''),
      detail: running.map((t) => t.name).join(' · '),
      at: S.portfolio.sampledAt,
      live: true,
    });
  }
  return [...rows, ...(S.data?.agents ?? [])];
}
function renderAgents() {
  const rows = agentRows();
  if (!rows.length) {
    agentsEl.innerHTML = '';
    agentsEl.hidden = true;
    return;
  }
  agentsEl.hidden = false;
  agentsEl.className = 'agents' + (S.agentsOpen ? ' open' : '');
  const tag = (v) => (v ? lane(v)?.label ?? '' : '');
  const when = (r) => (r.live && Date.now() - r.at < 90000 ? 'live' : ago(r.at));
  agentsEl.innerHTML = `
    <button type="button" class="agents-bar" data-act="agents" aria-expanded="${S.agentsOpen}">
      <span class="bolt">${icon('bolt')}</span><b>Agents working</b><span class="count num">${rows.length}</span>
      <span class="ticker">${rows
        .slice(0, 5)
        .map((r) => `<span class="tk"><b>${h(tag(r.vertical) || r.who)}</b>${h(clip(r.line, 92))}${when(r) ? `<time class="${r.live ? 'live' : ''}">${when(r)}</time>` : ''}</span>`)
        .join('')}</span>
      <span class="more">${S.agentsOpen ? 'Hide' : 'Show'}${icon(S.agentsOpen ? 'down' : 'up')}</span>
    </button>
    ${S.agentsOpen ? `<div class="agents-list">${rows.map((r) => `<div class="agent"><span class="led ${r.live ? 'run' : 'idle'}"></span><div><p class="who">${h(r.who)}${r.vertical ? ` <span class="tag">${h(tag(r.vertical))}</span>` : ''}${when(r) ? `<time>${when(r)}</time>` : ''}</p><p class="line">${h(r.line)}</p>${r.detail ? `<p class="detail mono">${h(r.detail)}</p>` : ''}</div></div>`).join('')}</div>` : ''}`;
}

// ---------- render ----------
function render() {
  renderPulse();
  const y = window.scrollY;
  const focusFix = S.fixing && document.activeElement?.classList.contains('fix-in') ? document.activeElement.value : null;
  viewEl.innerHTML = S.view === 'week' ? S.grid ? weekView() : calendar(S.data) : S.view === 'channels' ? '<section data-accounts></section>' : nowView();
  if (S.view === 'channels') showAccounts();
  if (S.scope && S.view === 'now') {
    const first = items().find(i => i.kind === 'video');
    if (first) viewEl.insertAdjacentHTML('afterbegin', `<a class="open-room" href="${scopeUrl(S.scope, '/edit')}&amp;tab=watch">${icon('play')} Watch &amp; decide ${icon('right')}</a>`);
  }
  viewEl.className = 'view ' + (S.view === 'week' ? 'calendar-view' : S.view);
  renderAgents();
  if (Math.abs(window.scrollY - y) > 1) window.scrollTo?.(0, y);
  const fi = $('.fix-in', viewEl);
  if (fi) {
    if (focusFix) fi.value = focusFix;
    fi.focus();
  }
  for (const c of viewEl.querySelectorAll('.card.pending .countdown')) {
    const p = S.pending.get(c.closest('.card').dataset.id);
    if (p) c.style.animationDuration = Math.max(0, DELAY - (Date.now() - p.at)) + 'ms';
  }
  const mom = $('.momentum', viewEl);
  if (mom) {
    const fill = $('.mom-fill', mom);
    if (fill) fill.style.width = (mom.dataset.pct ?? 0) + '%';
  }
}

// ---------- decisions ----------
function decide(i, action, note, extra = {}) {
  if (!i || !byId(i.id) || S.pending.has(i.id)) return;
  if (action === 'approve' && i.blocked) return toast(i.blocked, 'fail');
  if (action === 'fix' && !note) note = i.recommendation?.note;
  if (action === 'fix' && !note) return startFix(i);
  if (action==='approve' && i.package) extra = {...extra,hash:i.hash,packageHash:i.package.signature,plan:i.plan};
  if (i.cut) extra = { hash:i.hash, ...extra };
  const p = { item: i, action, note, extra, key: uuid(), at: Date.now() };
  if (i.cut && action === 'fix') {
    S.fixing = null;
    S.pending.set(i.id,p);
    return commit(p);
  }
  p.timer = later(() => commit(p), DELAY);
  S.pending.set(i.id, p);
  S.fixing = null;
  S.confirm = null;
  S.popAt = Date.now();
  if (S.sel === i.id) {
    const next = items().find((x) => x !== i && open(x));
    if (next && !stage.isOpen()) S.sel = next.id;
  }
  render();
  stage.refresh();
  toast(`${verbs[action]} · ${i.title}`, 'pending', p);
}
async function commit(p) {
  if (S.pending.get(p.item.id) !== p) return;
  try {
    const r = await api('inbox/' + encodeURIComponent(p.item.id) + '/decide', {
      method: 'POST',
      headers: { 'If-Match': String(p.item.rev ?? 0), 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: p.action, note: p.note ?? null, key: p.key, ...p.extra }),
    });
    const live = byId(p.item.id) ?? p.item;
    live.rev = r.rev;
    live.decision = { seq: r.result.seq, action: r.result.action, note: r.result.note, at: r.result.at };
    S.last = p.item.cut && p.action === 'fix' ? null : { id: live.id, seq: r.result.seq, until: Date.now() + 30000 };
    dropToast(p);
  } catch (e) {
    toast(e.message + (e.status === 409 ? '' : ' · nothing saved'), 'fail');
  } finally {
    S.pending.delete(p.item.id);
    render();
    stage.refresh();
    load(true);
  }
}
async function undo(item) {
  const p = item ? S.pending.get(item.id) : [...S.pending.values()].at(-1);
  if (p) {
    window.clearTimeout(p.timer);
    S.pending.delete(p.item.id);
    dropToast(p);
    S.sel = p.item.id;
    render();
    stage.refresh();
    return toast('Undone · nothing was saved', 'info');
  }
  const target = item?.decision?.action === 'hold' ? {id:item.id,seq:item.decision.seq}
    : S.last && (!item || S.last.id === item.id) && Date.now() < S.last.until && S.last;
  if (target) {
    const { id, seq } = target;
    if (S.last?.id === id) S.last = null;
    try {
      await api('inbox/' + encodeURIComponent(id) + '/decision', { method: 'DELETE', headers: { 'If-Match': String(seq) } });
      toast('Undone · only this item changed', 'info');
    } catch (e) {
      toast(e.message, 'fail');
    }
    return load(true);
  }
  toast('Nothing to undo', 'info');
}
function flush() {
  for (const p of S.pending.values()) {
    window.clearTimeout(p.timer);
    // Closing the tab must never shorten the approval undo window.
    if (p.action === 'approve') {dropToast(p);continue;}
    fetch('/api/inbox/' + encodeURIComponent(p.item.id) + '/decide', {
      method: 'POST',
      keepalive: true,
      headers: { 'If-Match': String(p.item.rev ?? 0), 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: p.action, note: p.note ?? null, key: p.key, ...p.extra }),
    }).catch(() => {});
  }
  S.pending.clear();
}
function startFix(i) {
  if (!i || status(i)) return;
  if (!i.owner) return openStage(i);
  S.sel = i.id;
  S.fixing = i.id;
  render();
}
// A call with no default needs the same key or click twice before it is saved.
function armed(i, label) {
  if (!i.perimeter || S.confirm === i.id) return true;
  S.confirm = i.id;
  render();
  later(() => {
    if (S.confirm === i.id) {
      S.confirm = null;
      render();
    }
  }, 4000);
  toast('Your call. Click once more to ' + lower(label) + '.', 'hold');
  return false;
}

// ---------- toasts ----------
function toast(text, tone = 'info', p) {
  const t = el(`<div class="toast t-${tone}" role="status">
    ${p ? `<svg class="ring" viewBox="0 0 20 20"><circle cx="10" cy="10" r="8"/><circle class="run" cx="10" cy="10" r="8"/></svg>` : icon(tone === 'fail' ? 'warn' : tone === 'hold' ? 'lock' : 'check')}
    <span class="msg">${h(text)}</span>
    ${p ? `<button type="button" class="undo" data-act="undo">${icon('undo')}Undo</button>` : ''}</div>`);
  if (p) {
    t.querySelector('.run').style.animationDuration = DELAY + 'ms';
    p.toast = t;
  }
  toastsEl.append(t);
  while (toastsEl.children.length > 3) toastsEl.firstElementChild.remove();
  if (!p) later(() => t.remove(), 3200);
}
function dropToast(p) {
  p.toast?.remove();
}

// ---------- palette and panels ----------
function closeLayer() {
  layerEl.innerHTML = '';
  layerEl.hidden = true;
}
function panel(title, body) {
  layerEl.hidden = false;
  layerEl.innerHTML = `<div class="scrim" data-act="close-layer"></div><div class="panel" role="dialog" aria-modal="true" aria-label="${h(title)}"><header><h2>${h(title)}</h2><button type="button" class="ib" data-act="close-layer" aria-label="Close">${icon('close')}</button></header><div class="panel-body">${body}</div></div>`;
}
const tools = [
  { id: 'needs', label: 'Needs you', hint: 'Everything waiting on you outside this page, in one list', icon: 'spark' },
  { id: 'tour', label: 'Take the walkthrough', hint: 'An 8-step look around · open /tut any time', keywords: 'start walkthrough tour', icon: 'spark' },
  { id: 'meta', label: 'Connect Facebook Page', hint: "Choose drafts or scheduling for a connected Facebook Page", icon: 'share' },
  { id: 'shared', label: 'Shared channel', hint: 'Episodes and cuts shared with collaborators, plus their notes', icon: 'share' },
  { id: 'artifacts', label: 'All files', hint: 'Every file this desk knows about', icon: 'grid' },
  { id: 'backup', label: 'Back up this desk', hint: 'Saves a copy and double-checks every file in it', icon: 'box' },
  { id: 'legacy', label: 'Old workroom', hint: 'Drafts, accounts and the calendar forms', icon: 'external' },
  { id: 'storyboard', label: 'Storyboard workroom', hint: 'Opens in a new tab', icon: 'external' },
];
function paletteEntries(q) {
  const t = q.trim().toLowerCase();
  const match = (s) => !t || s.toLowerCase().includes(t);
  const out = [];
  for (const i of items())
    if (match(i.title + ' ' + (lane(i.vertical)?.label ?? '') + ' ' + (i.subtitle ?? '') + ' ' + i.status.label))
      out.push({ kind: 'item', id: i.id, label: i.title, hint: (lane(i.vertical)?.label ?? '') + ' · ' + i.status.label, poster: i.poster });
  for (const v of S.data?.verticals ?? []) if (match(v.label)) out.push({ kind: 'lane', id: v.id, label: v.label, hint: 'Channel', icon: 'grid' });
  for (const v of [['now', 'Now'], ...(S.data?.week?.dated ? [['week', 'Week']] : [])])
    if (match(v[1])) out.push({ kind: 'view', id: v[0], label: v[1], hint: 'View', icon: v[0] === 'week' ? 'calendar' : 'grid' });
  for (const tool of tools) if ((!S.scope || tool.id === 'tour') && match(tool.label + ' ' + tool.hint + ' ' + (tool.keywords ?? ''))) out.push({ kind: 'tool', ...tool });
  return out.slice(0, 40);
}
let palSel = 0;
function palette() {
  layerEl.hidden = false;
  layerEl.innerHTML = `<div class="scrim" data-act="close-layer"></div>
    <div class="palette" role="dialog" aria-modal="true" aria-label="Search and commands">
      <div class="pal-in">${icon('search')}<input id="pal" type="text" placeholder="Jump to a cut, channel or tool" autocomplete="off" spellcheck="false" aria-label="Search"><button type="button" class="ib" data-act="close-layer" aria-label="Close">${icon('close')}</button></div>
      <div class="pal-list" role="listbox"></div>
    </div>`;
  palSel = 0;
  const input = $('#pal');
  const draw = () => {
    const list = paletteEntries(input.value);
    palSel = Math.min(palSel, Math.max(0, list.length - 1));
    $('.pal-list', layerEl).innerHTML =
      list
        .map(
          (e, n) => `<button type="button" class="pal-row${n === palSel ? ' on' : ''}" data-pal="${n}" role="option" aria-selected="${n === palSel}">
          ${e.poster ? `<img src="${h(e.poster)}" alt="" loading="lazy">` : `<span class="pal-ic">${icon(e.icon ?? 'grid')}</span>`}
          <span class="pal-t">${h(e.label)}</span><span class="pal-h">${h(e.hint ?? '')}</span></button>`,
        )
        .join('') || '<p class="pal-none">No matches</p>';
    layerEl._list = list;
  };
  input.addEventListener('input', () => {
    palSel = 0;
    draw();
  });
  input.addEventListener('keydown', (e) => {
    const list = layerEl._list ?? [];
    if (e.key === 'ArrowDown') palSel = Math.min(list.length - 1, palSel + 1);
    else if (e.key === 'ArrowUp') palSel = Math.max(0, palSel - 1);
    else if (e.key === 'Enter') return runEntry(list[palSel]);
    else return;
    e.preventDefault();
    draw();
    $('.pal-row.on', layerEl)?.scrollIntoView({ block: 'nearest' });
  });
  draw();
  input.focus();
}
async function runEntry(e) {
  if (!e) return;
  closeLayer();
  if (e.kind === 'item') return openStage(byId(e.id));
  if (e.kind === 'view') return go('#/' + e.id);
  if (e.kind === 'lane') {
    go('#/now');
    return document.querySelector(`[data-lane="${esc(e.id)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  if (e.id === 'needs') return needs.open();
  if (e.id === 'tour') return tour.start();
  if (e.id === 'meta') return metaPanel({ panel, layer: layerEl, items, toast });
  if (e.id === 'legacy') return window.open('/studio/legacy.html', '_blank', 'noopener');
  if (e.id === 'storyboard') return window.open('/app/index.html', '_blank', 'noopener');
  if (e.id === 'backup') {
    try {
      const r = await api('backups', { method: 'POST', headers: { 'If-Match': String(S.data.rev) } });
      return toast('Backup saved and checked · ' + short(r.result.id), 'ok');
    } catch (err) {
      return toast(err.message, 'fail');
    }
  }
  if (e.id === 'shared') {
    panel('Shared channel', '<p class="muted">Reading shared episodes…</p>');
    const rows = await api('shared').catch(() => []);
    return panel(
      'Shared channel',
      rows.length
        ? rows
            .map(
              (s) => `<section class="shared"><h3>${h(s.label)}</h3>${
                s.unavailable
                  ? "<p class=\"muted\">Couldn't read the shared files on this PC.</p>"
                  : s.episodes
                      .map(
                        (ep) => `<div class="ep"><b>${h(ep.episode)}</b><span class="muted">${ep.cuts.length} shared cut${ep.cuts.length === 1 ? '' : 's'}</span>${ep.cuts
                          .map((c) => `<p class="cut"><span class="mono">#${short(c.hash)}</span>${h(c.label ?? '')}<span class="muted">${c.media ? 'On this PC' : 'Not on this PC'} · ${c.reviews.length} notes</span></p>`)
                          .join('')}</div>`,
                      )
                      .join('') || '<p class="muted">No shared episodes yet.</p>'
              }</section>`,
            )
            .join('')
        : '<p class="muted">No shared channel set up yet.</p>',
    );
  }
  if (e.id === 'artifacts') {
    panel('All files', '<p class="muted">Loading…</p>');
    const r = await api('artifacts').catch(() => ({ items: [] }));
    panel(
      'All files · ' + r.items.length,
      `<div class="raw">${r.items
        .map(
          (a) => `<button type="button" class="raw-cell" data-raw="${h(a.item)}" data-take="${h(a.hash)}"><img src="${h(a.poster)}" alt="" loading="lazy"><span class="t">${h(a.title)}${a.label ? ' · ' + h(a.label) : ''}</span><span class="mono">#${short(a.hash)} · ${a.width ?? '?'}×${a.height ?? '?'}${a.seconds ? ' · ' + dur(a.seconds) : ''}</span></button>`,
        )
        .join('')}</div>`,
    );
  }
}

// ---------- routing ----------
const stageHash = (id, mode = 'cut', take) => '#/stage/' + encodeURIComponent(id) + '/' + mode + (take != null ? '/' + take : '');
let pushed = false;
function go(hash, push) {
  if (window.location.hash === hash) return route();
  if (push) pushed = true;
  window.location.hash = hash;
}
// Moves the desk without adding history, for the walkthrough.
function quiet(hash) {
  if (window.location.hash !== hash) window.history.replaceState(window.history.state, '', hash);
  route();
}
const tour = createTour({
  items,
  stageHash,
  nav: quiet,
  palette,
  closeLayer,
  toast,
  openMeta: () => metaPanel({ panel, layer: layerEl, items, toast }),
  showRadialDemo() {
    const card = viewEl.querySelector('.card.call') ?? viewEl.querySelector('.card[data-id]');
    const it = card ? byId(card.dataset.id) : items()[0];
    if (!it) return;
    const W = document.documentElement.clientWidth || window.innerWidth || 1280;
    const H = window.innerHeight || 800;
    if (W <= 720) {
      return radial.open(it, Math.round(W / 2), Math.max(480, Math.round(H * 0.72)), { demo: true });
    }
    const posterEl = card?.querySelector('.poster') ?? card;
    const r = posterEl?.getBoundingClientRect();
    const x = r && r.width ? r.left + r.width / 2 : undefined;
    const y = r && r.height ? r.top + r.height / 2 : undefined;
    radial.open(it, x, y, { demo: true });
  },
  hideRadialDemo: () => radial.close(),
  home() {
    radial.close();
    closeLayer();
    quiet('#/now');
    if (S.agentsOpen || S.fixing) {
      S.agentsOpen = false;
      S.fixing = null;
      render();
    }
  },
  sel: () => S.sel,
  restore(id) {
    if (id && byId(id)) select(id, false);
  },
});
function closeStage() {
  if (pushed && window.history.length > 1) {
    pushed = false;
    window.history.back();
  } else go('#/' + S.view);
}
function route() {
  const parts = window.location.hash.replace(/^#\/?/, '').split('/');
  if (parts[0] === 'stage' && parts[1]) {
    const id = decodeURIComponent(parts[1]);
    if (!S.data) return;
    if (!byId(id)) return go('#/now');
    S.sel = id;
    return stage.open(id, parts[2] || 'cut', parts[3] != null ? Number(parts[3]) : undefined);
  }
  const stageWasOpen = stage.isOpen();
  if (stageWasOpen) stage.close();
  const view = ['week','channels'].includes(parts[0]) ? parts[0] : 'now';
  if (view !== S.view) {
    S.view = view;
    render();
  }
  if (stageWasOpen) focusSel();
}
function focusSel() {
  const c = S.sel && viewEl.querySelector(`.card[data-id="${esc(S.sel)}"]`);
  if (c && !stage.isOpen()) {
    const r = c.getBoundingClientRect();
    if (r.top < 48 || r.bottom > window.innerHeight - 48) c.scrollIntoView?.({ block: 'nearest' });
  }
}

// ---------- input ----------
function select(id, scroll = true) {
  if (!id || id === S.sel) return;
  S.sel = id;
  for (const c of viewEl.querySelectorAll('.card.sel')) c.classList.remove('sel');
  viewEl.querySelector(`.card[data-id="${esc(id)}"]`)?.classList.add('sel');
  if (scroll) focusSel();
}
// Arrow keys follow what is on screen: calls first, then the quiet zones.
function step(dir) {
  const list = [...viewEl.querySelectorAll('.card[data-id]')].map((c) => c.dataset.id);
  const n = list.indexOf(S.sel);
  const next = list[Math.max(0, Math.min(list.length - 1, n + dir))];
  if (next) select(next);
}
function stepRow(dir) {
  const cards = [...viewEl.querySelectorAll('.card[data-id]')];
  const cur = cards.find((c) => c.dataset.id === S.sel);
  if (!cur) return step(dir);
  const r = cur.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const rows = cards
    .map((c) => ({ c, r: c.getBoundingClientRect() }))
    .filter((x) => (dir > 0 ? x.r.top > r.top + 4 : x.r.top < r.top - 4));
  if (!rows.length) return;
  const edge = dir > 0 ? Math.min(...rows.map((x) => x.r.top)) : Math.max(...rows.map((x) => x.r.top));
  const best = rows
    .filter((x) => Math.abs(x.r.top - edge) < 4)
    .sort((a, b) => Math.abs(a.r.left + a.r.width / 2 - cx) - Math.abs(b.r.left + b.r.width / 2 - cx))[0];
  if (best) select(best.c.dataset.id);
}
// Enter and the filled button do the same thing everywhere: the item's own recommendation.
function accept(i) {
  if (!i) return;
  if (!i.owner || status(i)) return openStage(i);
  const p = plan(i);
  if (!p.act) return openStage(i);
  if (!armed(i, p.label)) return;
  decide(i, p.act, p.note);
}
function explicit(i, action) {
  if (!i || status(i)) return;
  if (!i.owner) return openStage(i);
  if (action === 'fix') return startFix(i);
  if (action === 'approve') {
    if (i.blocked) return toast(i.blocked, 'fail');
    if (!armed(i, 'Approve ' + i.title)) return;
    return decide(i, 'approve');
  }
  if (!i.blocked) decide(i, 'hold', i.recommendation?.action === 'hold' ? i.recommendation.note : null);
}

document.addEventListener('click', (e) => {
  const voice=e.target.closest('[data-record-voice]');
  if(voice){
    const id=voice.dataset.recordVoice;
    const panel=document.createElement('dialog');
    panel.className='voice-room';
    panel.setAttribute('aria-label','Record voice');
    panel.innerHTML='<button class="btn" data-close-voice>Close</button><div><video controls playsinline preload="metadata"></video><section data-narration></section></div>';
    document.body.append(panel);
    const video=panel.querySelector('video');
    video.src='/api/edit/media/'+encodeURIComponent(id);
    let take;
    panel.onclose=()=>{video.pause();take?.destroy();panel.remove();};
    panel.querySelector('button').onclick=()=>panel.close();
    panel.showModal();
    import('./recordings.mjs').then(({recorder})=>{
      if(panel.open)take=recorder(panel.querySelector('section'),{projectId:id,pause:()=>video.pause(),sync:()=>load(true)});
    }).catch(()=>toast('Could not open the recorder.','fail'));
    return;
  }
  const arch = e.target.closest('[data-archive]');
  if (arch) {
    e.stopPropagation();
    const card = arch.closest('[data-id]');
    const i = card && (arch.dataset.archive === 'restore'
      ? S.archive?.find(x=>x.id===card.dataset.id && x.restorable) : byId(card.dataset.id));
    if (!i) return;
    arch.disabled = true;
    const hide = arch.dataset.archive === 'hide';
    return api('inbox/' + encodeURIComponent(i.id) + '/archive', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ archived: hide, hash:i.hash }),
    })
      .then(() => {
        toast(hide ? 'Hidden in Archived · ' + i.title : 'Restored · ' + i.title, 'info');
        return load(true);
      })
      .catch((err) => {
        arch.disabled = false;
        toast(err.message, 'fail');
      });
  }
  const btn=e.target.closest('[data-draft]');
  if (btn) {
    const i=byId(btn.closest('[data-id]').dataset.id);
    btn.disabled=true;
    return api('drafts/'+btn.dataset.draft,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({item:i.id,seq:i.decision.seq,packageHash:i.package.signature,plan:i.plan})})
      .then(()=>load(true)).catch(err=>{btn.disabled=false;toast(err.message,'fail');});
  }
  const layout = e.target.closest('[data-layout]');
  if (layout) { S.grid = layout.dataset.layout === 'grid'; return render(); }
  if (e.target.closest('a[href]')) return; // a real link goes where it says
  if (e.target.closest('.recipe')) return;
  const t = e.target.closest('[data-act],[data-do],[data-open],[data-pal],[data-raw],.card');
  if (!t) return;
  const act = t.dataset.act;
  if (act === 'palette') return palette();
  if (act === 'close-layer') return closeLayer();
  if (act === 'undo') return undo();
  if (act === 'needs') return needs.open();
  if (act === 'agents') {
    S.agentsOpen = !S.agentsOpen;
    renderPulse();
    return renderAgents();
  }
  if (act === 'next-call') {
    const n = items().find(open);
    if (n) {
      go('#/now');
      select(n.id);
      viewEl.querySelector(`.card[data-id="${esc(n.id)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
    return;
  }
  if (t.dataset.pal != null) return runEntry(layerEl._list?.[Number(t.dataset.pal)]);
  if (t.dataset.raw) {
    closeLayer();
    const it = byId(t.dataset.raw);
    const take = it?.takes?.findIndex((x) => x.hash === t.dataset.take);
    return go(stageHash(t.dataset.raw, 'cut', take >= 0 ? take : undefined), true);
  }
  const c = t.closest('.card[data-id]');
  if (!c || !viewEl.contains(c)) return;
  const i = byId(c.dataset.id);
  select(i.id, false);
  if (t.dataset.do) {
    e.stopPropagation();
    if (t.dataset.do === 'clear-hold' || t.dataset.do === 'undo-item') return undo(i);
    if (t.dataset.do === 'sendfix') {
      const note = c.querySelector('.fix-in')?.value?.trim() || i.recommendation?.note;
      if (note) decide(i, 'fix', note);
      return;
    }
    if (t.dataset.do === 'cancelfix') {
      S.fixing = null;
      return render();
    }
    return t.dataset.do === 'accept' ? accept(i) : explicit(i, t.dataset.do);
  }
  if (t.hasAttribute('data-open')) return openStage(i);
});
viewEl.addEventListener('toggle', (e) => {
  const details = e.target;
  if (!details?.matches?.('[data-drawer]')) return;
  const openNow = !!details.open;
  if (details.dataset.drawer === 'decided') S.doneOpen = openNow;
  else if (details.dataset.drawer === 'archived' && S.archivedOpen !== openNow) {
    S.archivedOpen = openNow;
    if (!openNow) S.archive = [];
    load(true);
  }
  const toggleLbl = details.querySelector('.zh-toggle');
  if (toggleLbl) toggleLbl.textContent = openNow ? 'Hide' : 'Show';
}, true);
viewEl.addEventListener('keydown', (e) => {
  if (!e.target.classList.contains('fix-in')) return;
  e.stopPropagation();
  const i = byId(S.fixing);
  if (e.key === 'Escape') {
    S.fixing = null;
    render();
  } else if (e.key === 'Enter' && i) {
    const note = e.target.value.trim() || i.recommendation?.note;
    if (note) decide(i, 'fix', note);
  }
});
let g = 0;
document.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    return layerEl.hidden ? palette() : closeLayer();
  }
  if (!layerEl.hidden) {
    if (e.key === 'Escape') closeLayer();
    return;
  }
  if (typing || e.altKey || e.metaKey || e.ctrlKey) return;
  if (stage.isOpen()) return stage.key(e);
  const k = e.key;
  const i = byId(S.sel);
  if (g && Date.now() - g < 800) {
    g = 0;
    if (k === 'w' && S.data?.week?.dated) return go('#/week');
    if (k === 'n') return go('#/now');
  }
  if (k === 'g') return (g = Date.now());
  if (k === '/') {
    e.preventDefault();
    return palette();
  }
  if (S.view !== 'now') return;
  if (k === 'ArrowRight' || k === 'j') step(1);
  else if (k === 'ArrowLeft' || k === 'k') step(-1);
  else if (k === 'ArrowDown') stepRow(1);
  else if (k === 'ArrowUp') stepRow(-1);
  else if (k === 'Enter') accept(i);
  else if (k === ' ' || k === 'o') openStage(i);
  else if (k === 'r') explicit(i, 'fix');
  else if (k === 'h') explicit(i, 'hold');
  else if (k === 'a') explicit(i, 'approve');
  else if (k === 'u') undo();
  else if (k === 'Escape' && (S.fixing || S.agentsOpen)) {
    S.fixing = null;
    S.agentsOpen = false;
    render();
  } else return;
  e.preventDefault();
});
window.addEventListener('hashchange', route);
window.addEventListener('pagehide', flush);
window.addEventListener('pageshow',e=>{if(e.persisted){render();stage.refresh();}});

render();
followMic(window, meter);
await load();
followCuts(()=>S.all?.cutVersion,()=>load(true));
route();
loadPortfolio();
needs.load();
tour.boot();
window.setInterval(() => {
  if (!document.hidden && !S.fixing && !S.pending.size) load(true);
}, 30000);
window.setInterval(() => !document.hidden && loadPortfolio(), 20000);
window.setInterval(() => !document.hidden && needs.load(), 15000);
