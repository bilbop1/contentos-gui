import { api, h, ct } from './ui.mjs';

export const waiting = i => ['working','rejected'].includes(i?.cut?.state);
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
    ${r.activeWorker ? `<p>${h(r.activeWorker)}</p>` : ''}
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
