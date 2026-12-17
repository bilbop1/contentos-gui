// No page, pointer coordinates, keystrokes or window information are sent.
const post = (action, data = {}) => fetch('/api/nudge/' + action, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), keepalive: true,
}).then((r) => { if (!r.ok) throw Error(); return r.json(); });
let enabled = false, last = 0;
const toastSnooze = location.hash === '#snooze-3h';
let handled = false;
const card = document.createElement('aside');
card.className = 'review-reminder';
card.setAttribute('aria-live', 'polite');
function display(text) {
  const p = document.createElement('p');
  p.textContent = text;
  card.replaceChildren(p);
  document.body.append(card);
}
function button(label, click) {
  const b = document.createElement('button');
  b.className = 'btn';
  b.textContent = label;
  b.onclick = click;
  card.append(b);
}
async function snooze(duration) {
  try {
    await post('snooze', { duration });
    display(duration === 'today' ? 'Quiet for the rest of today.' : 'Snoozed for ' + duration + '.');
    setTimeout(() => card.remove(), 3000);
  } catch { display("Couldn't snooze. Try again."); button('Retry', () => snooze(duration)); }
}
function show(s) {
  display(s.message);
  for (const d of ['1h', '3h', 'today']) button('Snooze ' + d, () => snooze(d));
  button('Dismiss', () => { card.remove(); touch(); });
}
const touch = () => {
  if (enabled && Date.now() - last >= 15000) {
    last = Date.now();
    post('activity').catch(() => { last = 0; });
  }
};
for (const type of ['pointerdown', 'input', 'wheel']) document.addEventListener(type, (e) => {
  if (e.isTrusted && !card.contains(e.target) && !e.target.closest?.('[data-reminder-preview]')) touch();
}, { passive: true, capture: true });
document.addEventListener('click', (e) => {
  if (e.target.closest?.('[data-reminder-preview]')) post('test').then((s) => {
    if (s.enabled) show(s);
  }).catch(() => { display("Couldn't load reminders."); button('Close', () => card.remove()); });
});
async function refresh() {
  const s = await fetch('/api/nudge/status').then((r) => r.json());
  enabled = s.enabled;
  document.documentElement.classList.toggle('reminders-on', !!enabled);
  if (!enabled) return;
  if (toastSnooze && !handled) {
    handled = true;
    history.replaceState(null, '', location.pathname);
    return snooze('3h');
  }
  const justSent = s.recentDelivery && s.lastContentOSActivityAt < s.lastSentAt;
  if (document.visibilityState === 'visible' && !document.querySelector('video:not([hidden]).on') &&
      location.pathname === '/' && !card.isConnected && (s.reason === 'ready' || justSent)) show(s);
  if (card.isConnected && (s.reason === 'quiet' || s.reason === 'away')) card.remove();
}
refresh().catch(() => {});
setInterval(() => { if (enabled && document.visibilityState === 'visible') refresh().catch(() => card.remove()); }, 60000);
if (location.pathname === '/') fetch('/api/setup/status').then((r) => r.json()).then((s) => {
  if (!s.portable || card.isConnected || (s.folders && !s.guiOnly)) return;
  display([!s.folders && 'Add a video folder to watchFolders in contentos.config.json, then restart.', s.guiOnly && s.explain].filter(Boolean).join(' '));
  if (s.guiOnly) for (const c of s.installChoices) button(c.label, () => {
    display('Ask your setup assistant to install ' + c.label + ' if you want it. Nothing installs until you say yes. You can keep editing without it.');
    button('Copy setup request', async () => {
      const request = 'Please install ' + c.label + ' for ContentOS GUI using ' + c.command + '. Leave model reading off until I sign in and choose it.';
      try {
        await navigator.clipboard.writeText(request);
        display('Copied. Share it with your setup assistant when you want to install ' + c.label + '.');
      } catch { display(request); }
      button('Close', () => card.remove());
    });
    button('Got it', () => card.remove());
  });
  button('Got it', () => card.remove());
}).catch(() => {});
