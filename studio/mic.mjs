// Compress the measured envelope, not the audio. A quiet mic still gets useful travel.
export function signalLevel(peak) {
  if (!Number.isFinite(peak) || peak < .0015) return 0;
  return Math.min(16, Math.round((2 + Math.log2(peak / .0015) * 1.6) * 4) / 4);
}

const labels = {
  off: 'Mic off', paused: 'Mic paused', muted: 'Mic muted', denied: 'Mic blocked',
  offline: 'Transcriber offline', failed: 'Transcription failed', silent: 'No mic signal',
  suspended: 'Tap Auto to resume', unavailable: 'Mic unavailable', checking: 'Checking mic',
  ready: 'Listening', live: 'Hearing sound', transcribing: 'Transcribing', captured: 'Transcribed',
  recording: 'Recording', idle: 'Mic idle', monitor: 'Mic input',
};

export const bars = '<span class="mic" role="img" aria-label="Mic off" data-label="Mic off" title="Mic off" data-state="off">' +
  '<i></i>'.repeat(5) + '</span>';

export function micMeter(win, onStale) {
  let node, sticks, last, stale, until = 0;
  const history = [0, 0, 0, 0, 0];
  function paint(data) {
    const { state, reason, level } = data;
    const label = labels[reason] ?? labels[state] ?? labels.paused;
    if (node.dataset.state !== state) node.dataset.state = state;
    if (node.dataset.label !== label) node.dataset.label = label;
    const title = reason === 'captured' ? 'Last edit transcribed' : reason === 'transcribing' ? 'Transcribing now' :
      state === 'ready' && !reason ? 'Mic ready · listening' : state === 'live' && !reason ? 'Mic live · picking up sound' : label;
    if (node.title !== title) {
      node.title = title;
      node.setAttribute('aria-label', title);
    }
    for (let i = 0; i < 5; i++) {
      const height = level ? Math.max(2, history[i]) : 2;
      const transform = 'scaleY(' + height / 16 + ')';
      if (sticks[i].style.transform !== transform) sticks[i].style.transform = transform;
    }
  }
  function mount(root) {
    node = root.querySelector('.mic');
    sticks = node.children;
    if (last) paint(last);
  }
  function check() {
    stale = null;
    const remaining = until - Date.now();
    if (remaining > 0) stale = win.setTimeout(check, remaining);
    else if (until) disconnected();
  }
  function receive(data) {
    last = data;
    if (data.state === 'live' && data.level) {
      history.shift();
      history.push(data.level);
    } else history.fill(0);
    if (node) paint(data);
    if (data.state === 'ready' || data.state === 'live') {
      until = Date.now() + 1500;
      if (!stale) stale = win.setTimeout(check, 1500);
    } else until = 0;
  }
  function disconnected() {
    if (last?.state === 'off') return;
    receive({ state:'paused', level:0 });
    onStale?.();
  }
  function destroy() { win.clearTimeout(stale); until = 0; node = null; }
  return { markup:bars, mount, receive, disconnected, destroy };
}

// The desk only monitors the input. It never starts a recording.
export function followMic(win, meter) {
  if (!win.EventSource) return;
  let stream;
  function start() {
    if (stream || win.document.hidden) return;
    stream = new win.EventSource('/api/edit/mic-status?stream=1');
    stream.addEventListener('mic', (event) => {
      const data = JSON.parse(event.data);
      meter.receive(data.state === 'ready' && !data.reason ? { ...data, reason:'idle' } : data);
      if (data.state === 'off') stop();
    });
    stream.onerror = meter.disconnected;
  }
  function stop() {
    stream?.close();
    stream = null;
    meter.disconnected();
  }
  win.addEventListener('pagehide', stop);
  win.addEventListener('pageshow', start);
  win.document.addEventListener('visibilitychange', () => win.document.hidden ? stop() : start());
  start();
}
