import { h, icon, api, dur, checklist } from './ui.mjs';
import { stamp, waiting, historyOf } from './cuts.mjs';
import { scopeUrl } from './channels.mjs';

export const episode = (data, project) => data?.items.find(i => project?.item === i.id || 'item-' + i.id === project?.id);
export function channelOf(data, project) {
  const exact = episode(data, project);
  if (exact) return exact.vertical;
  if (project.item || !project.group) return null;
  return data.verticals.filter(v => project.group === v.label || project.group.startsWith(v.label + ' '))
    .sort((a,b) => b.label.length - a.label.length)[0]?.id;
}
export function episodeList(s) {
  return [...s.projects].sort((a,b)=> Number(waiting(episode(s.inbox,a))) - Number(waiting(episode(s.inbox,b)))).map(p => {
    const i = episode(s.inbox, p);
    return `<button class="ed-proj episode${p.id === s.view.project.id ? ' on' : ''}" data-cut="${h(i?.cut?.state || '')}" data-project="${h(p.id)}" ${p.available ? '' : 'disabled'}>
      ${i?.poster ? `<img loading="lazy" alt="" src="${h(i.poster)}">` : icon('cut')}
      <span><b>${h(p.title)}</b><small>${h(waiting(i) ? i.cut.label : i?.decision?.action === 'approve' ? 'Approved' : i?.status?.label?.replace(/^Pass \d+ · /i,'') || p.group)} · ${dur(p.sourceSec, i?.master)}</small></span></button>`;
  }).join('');
}
export function roomHeader(s) {
  const p = s.view.project, i = episode(s.inbox, p);
  const name = s.inbox?.verticals.find(v => v.id === i?.vertical)?.label ?? p.group;
  return `<header class="room-title"><div><small>${h(name)}</small><span data-room-stamp>${stamp(i)}</span><h1>${h(p.title)}</h1></div>
    <button class="focus-view" type="button" aria-pressed="false" title="Toggle a larger preview">Larger preview</button>
    <nav aria-label="Episode" class="room-tabs">${[['watch','Watch & decide'],['edit','Edit & yap'],['voice','Voice'],['publish','Publish']].map(([id,label]) =>
      `<button data-room="${id}">${h(label)}</button>`).join('')}</nav></header>`;
}
export function tabs(s, root, pause, toast, publish) {
  let i = episode(s.inbox, s.view.project);
  const review = root.querySelector('[data-review]');
  const post = root.querySelector('[data-publish]');
  const takes = [...new Map([i, ...(i?.takes ?? [])].filter(t => t?.poster).map(t => [t.poster,t])).values()];
  if (takes.length === 1 && i.kind === 'video') takes.push({ ...i, hash:i.hash + '.alt', label:'Later frame', poster:i.poster + '-alt' });
  const key = 'thumb-' + i?.hash;
  let picked = 0, pending, replaced = false;
  const overlay = root.querySelector('[data-showdown]');
  const focus = root.querySelector('.focus-view');
  if (focus) focus.onclick = () => {
    const wide = root.classList.toggle('wide-picture');
    focus.setAttribute('aria-pressed',String(wide));
    focus.textContent = wide ? 'Show episodes' : 'Larger preview';
  };
  function compare() {
    pause();
    overlay.hidden = false;
    overlay.innerHTML = `<div class="showdown-head">Which one would you click?<button class="btn" data-close-ab>Close</button></div>
      <div class="pair">${[takes[0],takes[1]].map((t,k) => `<button data-pick="${k}" aria-pressed="${k === picked}"><img alt="" src="${h(t.poster)}"><b>${k ? 'B' : 'A'} · ${h(t.label || i.title)}</b></button>`).join('')}</div>`;
    overlay.querySelector('[data-close-ab]').onclick = () => overlay.hidden = true;
    overlay.querySelectorAll('[data-pick]').forEach(b => b.onclick = () => {
      picked = Number(b.dataset.pick);
      try { window.localStorage.setItem(key, takes[picked].hash); } catch {}
      overlay.hidden = true;
      const box = review.querySelector('textarea');
      const draft = box?.value;
      watch();
      if (draft) review.querySelector('textarea').value = draft;
    });
  }
  try { picked = takes[1] && window.localStorage.getItem(key) === takes[1].hash ? 1 : 0; } catch {}
  async function decide(action) {
    if (replaced || pending || !i || i.vertical !== channelOf(s.inbox,s.view.project)) return;
    const note = review.querySelector('textarea')?.value.trim() || '';
    if (['fix','reject'].includes(action) && !note) { review.querySelector('textarea').focus(); return; }
    const snapshot={hash:i.hash,packageHash:i.package?.signature};
    const target = 'inbox/' + encodeURIComponent(i.id);
    const headers = { 'Content-Type': 'application/json', 'If-Match': String(i.rev ?? 0) };
    const submit = async () => {
      try {
        const undo = action === 'undo';
        const r = await api(target + (undo ? '/decision' : '/decide'), { method: undo ? 'DELETE' : 'POST', headers,
          body: JSON.stringify({ action, note: note || null, ...snapshot, key: window.crypto.randomUUID() }) });
        i.rev = r.rev;
        if (action !== 'reject') i.decision = undo ? null : r.result;
        await s.syncCuts?.();
      } catch(e) { toast(e.message,'fail'); }
      pending = null;
      if (review.isConnected) watch();
    };
    if (action === 'undo' || (i.cut && ['fix','reject'].includes(action))) {
      pending = true;
      return submit();
    }
    pending = window.setTimeout(submit, 5000);
    review.querySelector('.decision-line').innerHTML = '<span>Saving in 5 seconds</span><button class="btn">Undo</button>';
    review.querySelector('.decision-line button').onclick = () => { window.clearTimeout(pending); pending = null; watch(); };
  }
  function watch() {
    if (pending) return;
    if (!i) { review.innerHTML = '<p>Open Edit &amp; yap to make changes to this clip.</p>'; return; }
    const link = scopeUrl(i.vertical) + '#/stage/' + encodeURIComponent(i.id) + '/';
    review.innerHTML = `<div class="review-info"><small data-cut="${h(i.cut?.state || '')}">${h(i.status.label)}</small><h2>${h(i.title)}</h2>
      ${i.blocked ? checklist(i) : `<p>${h(i.receipt || i.verdict)}</p>`}
      ${(i.drafts||[]).map(d=>'<p>'+h(d.label)+'</p>').join('')}
      <div class="review-links"><a href="${link}cut">Full review ${icon('right')}</a>
      ${i.master ? `<a href="${h(i.master.stream)}" target="_blank" rel="noopener">Watch the ${i.master.width === 3840 ? '4K ' : ''}original ${icon('right')}</a>` : ''}
      ${takes.length > 1 ? `<button data-ab>${icon('compare')} Compare thumbnails · ${picked ? 'B' : 'A'}</button>${takes[1].hash.endsWith('.alt') ? '' : `<a href="${link}compare">Compare takes</a>`}` : ''}</div>
      ${historyOf(i)}
      ${i?.cut?.rejected || i?.cut?.state === 'posted' ? '' : `<textarea placeholder="What needs fixing?" aria-label="What needs fixing?"></textarea>
      ${i.cut ? '<button class="btn send-back" data-review-action="reject">Send back this cut</button>' : ''}`}</div>
      <div class="decision-line">${i.blocked ? `<button class="btn" data-open-publish>Open Publish</button>
        ${i.decision?.action==='hold' ? '<button class="btn" data-review-action="undo">Clear hold</button>' :
          !waiting(i) && !i.decision ? '<button class="btn" data-review-action="fix">Send fix</button>' : ''}` :
      waiting(i) || i.cut?.state === 'posted' ? stamp(i) : i.decision ? `<b>${h(({ approve:'Marked ready', fix:'Changes requested', hold:'On hold' })[i.decision.action] || 'Saved')}</b><button class="btn" data-review-action="undo">Undo</button>` :
      `<small>Approve to save private drafts on connected accounts.</small><button class="btn primary" data-review-action="approve">${icon('check')} Approve</button><button class="btn" data-review-action="fix">Fix</button><button class="btn" data-review-action="hold">Hold</button>`}</div>`;
    const openPublish = review.querySelector('[data-open-publish]');
    if (openPublish) openPublish.onclick = () => set('publish');
    const ab = review.querySelector('[data-ab]');
    if (ab) ab.onclick = compare;
    review.querySelectorAll('[data-review-action]').forEach(b => b.onclick = () => decide(b.dataset.reviewAction));
  }
  s.paintCut = () => {
    const next = episode(s.inbox,s.view.project);
    const el = root.querySelector('[data-room-stamp]');
    if (i && (!next || next.hash !== i.hash || (s.view.project.hash && s.view.project.hash !== i.hash))) {
      replaced = true;
      el.innerHTML = '<button class="btn" data-reopen>Cut changed · Reopen</button>';
      el.firstChild.onclick = ()=>window.location.reload();
      post.currentRequest = null;
      review.textContent = post.textContent = 'This cut changed. Reopen it before deciding or uploading.';
      return;
    }
    if (!next || (!replaced && next.cut?.seq === i?.cut?.seq && next.blocked === i?.blocked && next.rev === i?.rev && next.package?.signature === i?.package?.signature && JSON.stringify(next.drafts)===JSON.stringify(i?.drafts))) return;
    replaced = false;
    i = next;
    el.innerHTML = stamp(i);
    if (review.firstChild && !pending) {
      const draft = review.querySelector('textarea')?.value;
      watch();
      if (draft && review.querySelector('textarea')) review.querySelector('textarea').value = draft;
    }
    if (s.tab === 'publish') publish?.(post, i, s, takes[picked]);
  };
  function set(name) {
    if (!['watch','edit','voice','publish'].includes(name)) name = 'edit';
    if (name !== 'publish') {
      post.currentRequest = null;
      post.querySelector('dialog')?.remove();
    }
    s.tab = name;
    root.dataset.roomMode = name;
    overlay.hidden = true;
    if (name === 'publish' && !replaced) {
      pause();
      publish?.(post, i, s, takes[picked]);
    }
    if (name === 'watch' && !review.firstChild) watch();
    for (const b of root.querySelectorAll('[data-room]')) b.setAttribute('aria-pressed', String(b.dataset.room === name));
    const u = new URL(window.location.href);
    if (name !== 'edit') u.searchParams.set('tab',name);
    else u.searchParams.delete('tab');
    window.history.replaceState(null,'',u.href);
    s.onTab?.(name);
  }
  for (const b of root.querySelectorAll('[data-room]')) b.onclick = () => set(b.dataset.room);
  if (i && s.view.project.hash && i.hash !== s.view.project.hash) s.paintCut();
  set(s.tab || new URL(window.location.href).searchParams.get('tab'));
}
