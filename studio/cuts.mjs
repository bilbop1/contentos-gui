import { api, h, ct } from './ui.mjs';

export const waiting = i => ['working','rejected','paused','queued','awaiting_pickup','done'].includes(i?.cut?.state);
export function stamp(i) {
  if (!i?.cut) return '';
  return `<span class="cut-stamp" data-cut="${h(i.cut.state)}">${h(i.status.label)}</span>`;
}
const day = new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',month:'short',day:'numeric',year:'numeric'});
export function historyOf(i) {
  const rows = i?.cut?.history ?? [];
  if (rows.length < 2 && !waiting(i)) return '';
  return `<details class="cut-history"><summary>Cut history</summary>${rows.map(r=>
    `<div data-cut="${h(r.state)}"><b>${r.sha256 !== i.hash || r.state === 'rejected' ? 'Old cut · ' : ''}${h(r.label)}</b>
    ${r.reason !== r.label ? `<p>${h(r.reason)}</p>` : ''}
    ${r.canPing && r.sha256===i.hash ? `<button type="button" data-cut-ping="${h(r.clientRequestId)}" data-item="${h(i.id)}" data-hash="${h(i.hash)}">Ping again</button>` : ''}
    <small title="${h(r.sha256)}">${h(r.sha256.slice(0,10))}<br>${day.format(r.updatedAt)} · ${ct(r.updatedAt)}</small></div>`).join('')}</details>`;
}

// Check a small revision, not the entire catalog, while the tab is visible.
export function followCuts(version, refresh, win = window) {
  let busy = false;
  async function check() {
    if (busy || win.document.hidden || !version()) return;
    busy = true;
    try {
      const { version:next } = await api('cut-version',{signal:AbortSignal.timeout(5000)});
      if (next && next !== version()) await refresh();
    } catch { /* A restart can briefly interrupt the feed. Retry on the next tick. */ }
    finally { busy = false; }
  }
  win.setInterval(check,1500);
  win.document.addEventListener('visibilitychange',check);
  return check;
}

if (typeof document!=='undefined') document.addEventListener('click',async event=>{
  const button=event.target.closest?.('[data-cut-ping]');
  if (!button || button.disabled) return;
  event.stopPropagation();
  button.disabled=true;
  button.textContent='Sending...';
  const {cutPing:clientRequestId,item:itemId,hash:sha256}=button.dataset;
  try {
    await api('cut-ping',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({clientRequestId,itemId,sha256})});
    button.textContent='Reminder sent';
  } catch (error) {
    button.textContent=error.message;
  }
  setTimeout(()=>{button.disabled=false;button.textContent='Ping again';},60000);
},true);
