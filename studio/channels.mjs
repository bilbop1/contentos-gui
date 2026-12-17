import { h, icon, api } from './ui.mjs';

export const pref = {
  get(key) { try { return window.localStorage.getItem('contentos_' + key); } catch { return null; } },
  set(key, val) { try { window.localStorage.setItem('contentos_' + key, val); } catch { /* session only */ } }
};
export function initials(label) {
  const parts = label.replace(/^the /i, '').replace(/([a-z])([A-Z])/g, '$1 $2').match(/[\p{L}\p{N}]+/gu) ?? [];
  return ((parts[0]?.[0] || '') + (parts[1]?.[0] ?? parts[0]?.[1] ?? '·')).toUpperCase();
}
export function scoped(data, id) {
  if (!id) return data;
  const match = x => x.vertical === id;
  const days = data.week.days.map(d => ({ ...d, items: d.items.filter(match) }));
  const rows = days.flatMap(d => d.items);
  return { ...data, verticals: data.verticals.filter(v => v.id === id), items: data.items.filter(match),
    agents: data.agents.filter(match), week: { days, dated: rows.length, later: 0, earlier: 0,
      conflicts: rows.filter(r => r.conflicts).length, beforeMaster: rows.filter(r => r.beforeMaster).length } };
}

export function scopeFrom(data, project) {
  const url = new URL(window.location.href);
  const chosen = url.searchParams.get('channel');
  const linked = project && data.items.find(i => i.id === project.item || 'item-' + i.id === project.id);
  const id = chosen ?? linked?.vertical ?? (project || url.hash.startsWith('#/stage/') ? '' : pref.get('channel'));
  return id && id !== 'all' ? id : '';
}
export const scopeUrl = (id, path = '/') => path + '?channel=' + encodeURIComponent(id || 'all');

export function rail(data, id, pulse, isEditor = false) {
  const doc = pulse.ownerDocument, root = doc.documentElement;
  const cols = data?.verticals ?? [];
  if (!doc.querySelector('.channel-rail')) {
    const side = doc.createElement('aside');
    side.className = 'channel-rail';
    side.setAttribute('aria-label', 'Channels');
    doc.body.prepend(side);
    root.classList.toggle('folded', pref.get('folded') === 'yes');
    root.dataset.theme = pref.get('theme') === 'light' ? 'light' : 'dark';
  }
  const side = doc.querySelector('.channel-rail');
  root.classList.add('with-rail');
  const change = new URL(window.location.href);
  if (id || change.searchParams.has('channel')) {
    change.searchParams.set('channel', id || 'all');
    window.history.replaceState(window.history.state, '', change.href);
    pref.set('channel', id || '');
  }
  for (const a of pulse.querySelectorAll('a[href="/"],a[href="/edit"]')) {
    if (id) a.href = scopeUrl(id, a.getAttribute('href'));
  }
  pulse.insertAdjacentHTML('afterbegin', `<button class="rail-toggle" title="Show or hide channels" aria-label="Show or hide channels"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="2" y="4" width="20" height="16" rx="3"/><path d="M9 4v16"/></svg></button>`);
  pulse.insertAdjacentHTML('beforeend', `<button class="daylight" aria-label="Switch light or dark theme" title="Switch light or dark theme"><svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.6" fill="none"><circle cx="12" cy="12" r="9"/><path fill="currentColor" d="M12 3a9 9 0 0 0 0 18Z"/></svg></button>`);
  pulse.querySelector('.rail-toggle').onclick = () => {
    if (window.innerWidth < 960) root.classList.toggle('rail-open');
    else pref.set('folded', root.classList.toggle('folded') ? 'yes' : 'no');
  };
  pulse.querySelector('.daylight').onclick = () => {
    root.dataset.theme = root.dataset.theme === 'light' ? 'dark' : 'light';
    pref.set('theme', root.dataset.theme);
  };
  const pins = new Set((pref.get('stars') || '').split('|').filter(Boolean));
  function draw() {
    const groups = new Map();
    const row = v => {
      const list = data.items.filter(i => i.vertical === v.id);
      const open = list.filter(i => i.owner && !i.decision).length;
      const link = list.some(i => i.kind === 'video' && i.hash) ? scopeUrl(v.id, '/edit') + '&tab=watch' : scopeUrl(v.id);
      const index = cols.indexOf(v) % 6;
      return `<div class="channel-row tone-${index}${v.id === id ? ' selected' : ''}"><a href="${h(link)}" title="${h(v.label)}"><span class="monogram">${h(initials(v.label))}</span><span class="channel-name">${h(v.label)}</span><small>${open}</small></a><button data-star="${h(v.id)}" aria-label="Pin ${h(v.label)}" aria-pressed="${pins.has(v.id)}">${pins.has(v.id) ? '★' : '☆'}</button></div>`;
    };
    for (const v of cols) {
      const name = pins.has(v.id) ? 'Pinned' : cols.length < 6 ? 'Channels' : v.niche || v.category || 'Other channels';
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(row(v));
    }
    const home = scopeUrl(id);
    side.innerHTML = `<div class="rail-nav">
      <a href="${home}" class="${!isEditor && !/week|channels/.test(change.hash) ? 'selected' : ''}">${icon('takes')}<span>Desk</span></a>
      <a href="${home}#/week" class="${change.hash === '#/week' ? 'selected' : ''}">${icon('calendar')}<span>Calendar</span></a>
      <a href="${home}#/channels" class="${change.hash === '#/channels' ? 'selected' : ''}">${icon('safe')}<span>Accounts</span></a>
      <button type="button" class="add-channel" aria-label="Add channel">+ <span>Add channel</span></button>
    </div><a class="all-channels ${!id ? 'selected' : ''}" href="/?channel=all">${icon('grid')}<span>All channels</span></a>
    ${cols.length >= 5 ? '<input type="search" class="rail-find" aria-label="Filter channels" placeholder="Find a channel">' : ''}
    ${[...groups].sort(([a],[b]) => Number(b === 'Pinned') - Number(a === 'Pinned')).map(([name, rows]) =>
      `<details open><summary>${h(name)}</summary>${rows.join('')}</details>`).join('')}`;
    const search = side.querySelector('input');
    if (search) search.oninput = () => {
      for (const item of side.querySelectorAll('.channel-row')) item.hidden = !item.textContent.toLowerCase().includes(search.value.trim().toLowerCase());
    };
  }
  side.onclick = e => {
    if (e.target.closest('.add-channel')) {
      const dialog=doc.createElement('dialog');
      dialog.className='channel-create';
      dialog.innerHTML='<form><h2>Add channel</h2><label>Channel name<input required maxlength="60" autofocus></label><p role="alert"></p><button type="button" class="btn">Cancel</button> <button class="btn primary" type="submit">Add channel</button></form>';
      doc.body.append(dialog);
      dialog.onclose=()=>dialog.remove();
      dialog.querySelector('button').onclick=()=>dialog.close();
      dialog.querySelector('form').onsubmit=async event=>{
        event.preventDefault();
        const submit=dialog.querySelector('[type=submit]');
        submit.disabled=true;
        try {
          const {id}=await api('channels',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({label:dialog.querySelector('input').value})});
          window.location.assign(scopeUrl(id)+'#/channels');
        } catch(err) {dialog.querySelector('p').textContent=err.message;submit.disabled=false;}
      };
      dialog.showModal();
      return;
    }
    const v = e.target.closest('[data-star]')?.dataset.star;
    if (v) {
      if (pins.has(v)) pins.delete(v); else pins.add(v);
      pref.set('stars', [...pins].join('|'));
      draw();
    } else if (e.target.closest('a')) root.classList.remove('rail-open');
  };
  draw();
}
export function calendarHeader(grid,timeZone='America/Chicago') {
  return `<div class="calendar-head"><h1>Calendar</h1><span>${h(timeZone)}</span><div class="grow"></div><button class="btn" data-layout="lanes" aria-pressed="${!grid}">Channels</button><button class="btn" data-layout="grid" aria-pressed="${grid}">Grid</button></div>`;
}
export function calendar(data) {
  const days = data.week.days;
  const lanes = new Map(data.verticals.map(v=>[v.id,v]));
  for (const row of days.flatMap(d=>d.items)) {
    if (!lanes.has(row.vertical)) lanes.set(row.vertical,{id:row.vertical,label:row.brand});
  }
  const cell = r => `<article class="cal-slot"><b>${h(r.time)}</b> ${h(r.title)}<small>${h(r.platform)} · ${h(r.handle)}</small>${r.conflicts ? '<strong>Posting clash</strong>' : ''}${r.hiddenConflicts ? '<strong>Other channel</strong>' : ''}${r.beforeMaster ? '<strong>Before main video</strong>' : ''}</article>`;
  return `${calendarHeader(false,data.timeZone)}
    <div class="cal-scroll"><div class="cal-days"><span>Channel</span>${days.map(d => `<b>${h(d.label)}</b>`).join('')}
    ${[...lanes.values()].map(v => `<b>${h(v.label)}</b>${days.map(d => `<div>${d.items.filter(r => r.vertical === v.id).map(cell).join('')}</div>`).join('')}`).join('')}</div></div>
    ${data.week.dated ? '' : '<p class="empty-week">Nothing scheduled this week.</p>'}`;
}
