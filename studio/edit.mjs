import {endRecording, confirmDelete} from './end-recording.mjs';
import {recorder} from './recordings.mjs';
import { createDock, createVoiceTransport, storedMode, voiceMarkup } from './voice-dock.mjs';
import { publishPanel } from './publish.mjs';
import { rail, scopeFrom } from './channels.mjs';
import { followCuts, historyOf, waiting } from './cuts.mjs';
import { episode, channelOf, roomHeader, episodeList, tabs } from './workspace.mjs';
import { micMeter } from './mic.mjs';
import { h, icon, api, el, ct } from './ui.mjs';
import { camera, captionAt, clock, cuts, duration, gain, layout, stillAt, toSource, toTimeline } from './timeline.mjs';

// Live edit studio. Watch the video straight through and say what is wrong. At the end the
// notes come in (from the deck, the countdown or the notes box), the picture dims, each note
// shows up as a row and as a pin on the scrubber, and when the last one lands the picture
// comes back already fixed. The preview plays the real source through the timeline: nothing
// is rendered until Export.
const $ = (s, root = document) => root.querySelector(s);
const pulseEl = $('#pulse'),
  mainEl = $('#edit'),
  toastsEl = $('#toasts');
const meter = micMeter(window);
let dock, ramp, narration, lastSignal;
let attenuation = 1;
const ORIGINAL = 'contentos_edit_original';
const store = {
  get: (k) => {
    try {
      return window.localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k, v) => {
    try {
      window.localStorage.setItem(k, v);
    } catch {
      // Private windows may refuse storage. The switch still works for this visit.
    }
  },
};
const S = {
  session: 'tab-' + (globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36) + Math.random().toString(36).slice(2)),
  projects: [],
  vids: [],
  capture: false,
  transcriber: null,
  view: null, // { project, timeline, canUndo, canRedo, exports, job }
  t: 0,
  playing: false,
  active: 0, // which of the two video elements is on screen
  holdFrom: 0,
  watched: 0, // seconds played since the last jump
  job: null, // the job on screen right now
  jobShownAt: 0,
  pin: null, // selected pin id
  auto: false,
  original: store.get(ORIGINAL) === 'on', // play the untouched file even when a lighter copy exists
  el: null, // the handful of elements a playing frame touches, looked up once
  still: null,
  parked: null, // the held frame the off-screen video is already sitting on
  meter: null, // how smooth this play is, measured while it runs
  smooth: null, // the last play's result
  countdown: null,
  exporting: false,
  audio: null,
};
const tl = () => S.view?.timeline;
const total = () => (tl() ? duration(tl()) : 0);
const post = (path, body) => api('edit/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });

function toast(text, tone = 'info') {
  const t = el(`<div class="toast t-${tone}" role="status">${icon(tone === 'fail' ? 'warn' : 'check')}<span class="msg">${h(text)}</span></div>`);
  toastsEl.append(t);
  while (toastsEl.children.length > 3) toastsEl.firstElementChild.remove();
  window.setTimeout(() => t.remove(), 3600);
}

// ---------- top bar ----------
function renderPulse() {
  pulseEl.innerHTML = `
    <a class="brand" href="/" aria-label="ContentOS GUI home"><span class="logo">${icon('play')}</span><span class="word">ContentOS GUI</span></a>
    <div class="grow"></div>
    ${meter.markup}`;
  if (S.inbox) rail(S.inbox, S.scope, pulseEl, true);
  meter.mount(pulseEl);
}

// ---------- page ----------
function renderEmpty(text) {
  mainEl.innerHTML = `<div class="empty">${icon('cut')}<p>${h(text)}</p></div>`;
}
function picker() {
  const groups = new Map();
  for (const p of S.projects) (groups.get(p.group ?? '') ?? groups.set(p.group ?? '', []).get(p.group ?? '')).push(p);
  return [...groups]
    .map(
      ([group, list]) =>
        `<div class="ed-group">${group ? `<span class="ed-gl">${h(group)}</span>` : ''}${list
          .map((p) => `<button type="button" class="ed-proj${p.id === S.view?.project.id ? ' on' : ''}" data-project="${h(p.id)}" ${p.available ? '' : 'disabled'} title="${h(p.available ? p.title : p.title + " (file can't be read)")}">${h(p.title)}</button>`)
          .join('')}</div>`,
    )
    .join('');
}
// The lighter copy when there is one (and the owner has not asked for the original).
const smoothReady = () => S.view?.project.preview?.state === 'ready';
const playing = () => (smoothReady() && !S.original ? S.view.project.preview.url : S.view.project.media);
function renderSmooth() {
  const box = $('.ed-smooth', mainEl);
  if (!box) return;
  const state = S.view.project.preview?.state ?? 'none';
  const last = S.smooth && S.smooth.projectId === S.view.project.id ? S.smooth : null;
  const count = (n) => h(n.toLocaleString('en-US'));
  const told = last && last.frames ? '<span class="num">Last play: ' + (last.dropped === 0 ? 'no' : count(last.dropped)) + ' dropped frame' + (last.dropped === 1 ? '' : 's') + ' out of ' + count(last.frames) + '.</span>' : '';
  const toggle = (label) => '<button type="button" class="link" data-ed="smooth">' + label + '</button>';
  const line =
    state === 'ready'
      ? S.original
        ? '<span>Playing your original file.</span>' + toggle('Play the lighter copy')
        : '<span>Playing a lighter copy so it stays smooth. Export always uses your original.</span>' + toggle('Play the original')
      : state === 'making'
        ? '<span><i class="ed-spin"></i>Making a lighter copy. Keep watching. It switches when you pause.</span>'
        : state === 'failed'
          ? "<span>Couldn't make a lighter copy, so this is your original file. Big files can stutter.</span>"
          : '';
  box.hidden = !line && !told;
  box.innerHTML = line + told;
}
// Swaps the file under the player without moving the playhead. Never while it is playing.
function swap() {
  if (!S.view || S.playing || !S.vids.length) return;
  const want = playing();
  if (S.vids[0].getAttribute('src') === want) return renderSmooth();
  for (const v of S.vids) {
    v.setAttribute('src', want);
    v.addEventListener('loadedmetadata', () => seek(S.t, false), { once: true });
    v.load?.();
  }
  // The same media elements keep their audio graph when the source changes.
  S.still = null;
  S.parked = null;
  renderSmooth();
  seek(S.t, false);
}
function render() {
  narration?.destroy(); narration=null;
  hideCount();lastSignal=null;
  dock?.destroy();
  dock = null;
  S.auto = storedMode(S.capture) === 'auto';
  renderPulse();
  if (!S.view) return renderEmpty(S.projects.length ? 'Pick a video to start.' : 'No videos here yet. Any video on the Now page can be opened here.');
  const p = S.view.project;
  const ratio = (p.width || 16) / (p.height || 9);
  mainEl.className = 'edit episode-room' + (ratio < 1 ? ' tall' : '');
  mainEl.innerHTML = `
    ${roomHeader(S)}
    <aside class="episode-list"><h2>Episodes <span>${S.projects.length}</span></h2><div class="ed-pick" aria-label="Videos">${S.inbox ? episodeList(S) : picker()}</div></aside>
    <section class="ed-main">
      <div class="ed-view" data-ed-view>
        <div class="ed-frame" data-ed-frame>
          <video class="ed-v on" playsinline preload="auto" src="${h(playing())}"></video>
          <video class="ed-v" playsinline preload="auto" src="${h(playing())}"></video>
          <p class="ed-cap" hidden></p>
        </div>
        <div data-showdown hidden></div>
        <div class="ed-shade" hidden></div>
        <div class="ed-count" hidden></div>
      </div>
      <p class="ed-smooth" hidden></p>
      <div class="ed-scrub" data-ed-scrub aria-label="Timeline"><div class="ed-track"><i class="ed-fill"></i></div><div class="ed-cuts"></div><div class="ed-pins"></div><i class="ed-head"></i></div>
      <div class="ed-bar">
        <button type="button" class="btn primary" data-ed="play" aria-label="Play">${icon('play')}<span>Play</span></button>
        <span class="ed-time num"><b data-ed-now>0:00.00</b><i>/</i><span data-ed-total>0:00.00</span></span>
        <span class="grow"></span>
        <button type="button" class="btn" data-ed="prev">${icon('left')}Prev fix</button>
        <button type="button" class="btn" data-ed="next">Next fix${icon('right')}</button>
        <button type="button" class="btn" data-ed="undo">${icon('undo')}Undo</button>
        <button type="button" class="btn" data-ed="redo">Redo</button>
        <button type="button" class="btn tint" data-ed="export">${icon('save')}<span>Export MP4</span></button>
      </div>
      ${!S.capture && S.transcriber && !S.transcriber.ready ? `<div class="ed-held" data-ed-transcriber role="status"><p><b>Voice-to-text isn't installed yet.</b><span>Recordings still save as raw audio on this computer so you can transcribe them later or download them.${S.transcriber.installHint ? ' ' + h(S.transcriber.installHint) : ''}</span></p></div>` : ''}
      ${voiceMarkup}
      <div class="ed-note" hidden></div>
      <div data-ed-unsent aria-live="polite" hidden></div>
      <div class="ed-held" data-ed-held hidden></div>
      <div data-ed-captures aria-live="polite" hidden></div>
    </section>
    <aside class="room-panel" data-review></aside>
    <aside class="room-panel" data-publish></aside>
    <aside class="room-panel" data-narration></aside>
    <aside class="ed-side">
      <div data-cut-info>${cutInfo()}</div>
      <form class="ed-notes" data-ed-form>
        <label for="ed-text">Type or paste edit notes</label>
        <textarea id="ed-text" rows="3" placeholder="Trim two seconds off the start. Cut the black frames at 0:12."></textarea>
        <div class="ed-row"><button type="submit" class="btn primary">${icon('send')}Send notes</button>${S.capture ? '<span class="muted small">Or just talk while you watch.</span>' : ''}</div>
      </form>
      <section class="ed-list" data-ed-fixes></section>
      <section class="ed-list" data-ed-earlier hidden></section>
      <section class="ed-list" data-ed-exports></section>
    </aside>`;
  const frame = $('[data-ed-frame]', mainEl);
  frame.style.aspectRatio = String(ratio);
  frame.parentElement.style.setProperty('--picture', String(ratio));
  S.audio?.ctx.close?.().catch(() => {});
  S.vids = [...mainEl.querySelectorAll('.ed-v')];
  S.active = 0;
  S.audio = null;
  S.still = null;
  S.parked = null;
  S.el = { now: $('[data-ed-now]', mainEl), fill: $('.ed-fill', mainEl), head: $('.ed-head', mainEl), cap: $('.ed-cap', mainEl), text: null, k: -1, vol: -1, capOn: false };
  for (const v of S.vids) {
    v.addEventListener('loadedmetadata', () => {
      if (!S.vids.includes(v) || !tl()) return;
      if (!S.playing && v === other()) cue();
      place();
    }, { once: true });
    v.addEventListener('seeked', () => settle(v));
  }
  dock = createDock({ root:$('.voice-shell',mainEl), desktop:S.capture, projectId:p.id, sessionId:S.session,
    transcriber:S.transcriber,
    onSavedCapture:()=>refresh(),
    duck, status:data=>{
      if(S.tab==='voice')return;
      lastSignal=data; meter.receive(data); S.countdown?.feed(data);
    }, apply:capture,
    ...createVoiceTransport({ api, refresh, hash: p.hash, win: window, fetchImpl: fetch }),
    onMode(mode) {
      S.auto = mode === 'auto';
      if (!S.auto) hideCount();
    } });
  S.onTab = tab => {
    narration?.destroy();narration=null;
    dock.show(tab === 'edit');
    if(tab==='voice'){
      pause();meter.receive({state:'off',level:0});
      narration=recorder($('[data-narration]',mainEl),{projectId:p.id,pause,sync:()=>S.syncCuts?.(),signal:data=>meter.receive(data)});
    }
    if (tab !== 'edit') hideCount();
    beat();
  };
  tabs(S, mainEl, pause, toast, publishPanel);
  renderSmooth();
  renderTimeline();
  seek(Math.min(S.t, total()));
}
// Everything that depends on the timeline: length, cut ticks, pins, the fix list.
function renderTimeline() {
  if (!tl()) return;
  const d = total();
  $('[data-ed-total]', mainEl).textContent = clock(d);
  $('.ed-cuts', mainEl).innerHTML = cuts(tl())
    .map((c) => `<i class="ed-cut" data-at="${c.at}" title="${h('Cut here · ' + c.removed.toFixed(2) + ' s out')}"></i>`)
    .join('');
  for (const c of mainEl.querySelectorAll('.ed-cut')) c.style.left = (100 * Number(c.dataset.at)) / (d || 1) + '%';
  renderPins();
  const undo = $('[data-ed="undo"]', mainEl),
    redo = $('[data-ed="redo"]', mainEl);
  undo.disabled = !S.view.canUndo;
  redo.disabled = !S.view.canRedo;
  // Notes that were recorded but never applied are never lost. They wait here.
  const missed = $('[data-ed-unsent]', mainEl);
  missed.hidden = !S.view.unsent?.length;
  missed.innerHTML = (S.view.unsent ?? []).map(p => `<div class="ed-held"><p><b>${h(deliveryLabel(p))}</b><span>${h(p.intent)}</span></p>${leadAction(p)}</div>`).join('');
  const earlier = $('[data-ed-earlier]', mainEl);
  earlier.hidden = !S.view.earlierNotes?.length;
  earlier.innerHTML = earlier.hidden ? '' : `<p class="ed-h">Earlier notes</p>` + S.view.earlierNotes.map(p =>
    `<p class="ed-ft"><b>${h(p.intent)}</b><span>${h(deliveryLabel(p))}</span></p>`).join('');
  const held = $('[data-ed-held]', mainEl);
  held.hidden = !S.view.waitingNotes;
  if (S.view.waitingNotes) held.innerHTML = `<p><b>${S.view.waitingNotes.reason === 'model_busy' ? 'Model busy. These notes are saved and not applied yet.' : 'Your last notes were saved but not applied yet.'}</b><span>"${h(S.view.waitingNotes.text)}"</span></p><button type="button" class="btn primary" data-ed="retry">${icon('send')}${S.view.waitingNotes.reason === 'model_busy' ? 'Retry' : 'Apply them now'}</button>`;
  if (S.view.waitingNotes?.reason === 'playback') {
    held.innerHTML = `<p><b>The mic picked up words from the video. Nothing sent.</b><span>${h(S.view.waitingNotes.text)}</span></p><button class="btn" data-ed="discard" data-id="${h(S.view.waitingNotes.id)}">Dismiss</button><button class="btn" data-ed="retry">Use as notes</button>`;
  }
  const caps = $('[data-ed-captures]', mainEl);
  const savedList = S.view.savedCaptures ?? [];
  caps.hidden = !savedList.length;
  caps.innerHTML = savedList.map((c) => {
    const secs = c.durationMs ? (c.durationMs / 1000).toFixed(1) + 's · ' : '';
    const when = c.createdAt ? ct(c.createdAt) : '';
    const msg = c.error || (c.status === 'transcribing' ? 'Transcribing saved audio…' : 'Saved on this computer. Ready to transcribe or download.');
    return `<div class="ed-held" data-capture="${h(c.id)}"><p><b>Saved audio${when ? ' · ' + h(when) : ''}</b><span>${h(secs + msg)}</span></p><div class="ed-row"><button type="button" class="btn primary" data-ed="retry-capture" data-id="${h(c.id)}">${icon('send')}Retry transcription</button><a class="btn" href="${h(c.downloadUrl)}" download>Download audio</a><button type="button" class="btn" data-ed="delete-capture" data-id="${h(c.id)}">Delete</button></div></div>`;
  }).join('');
  renderExports();
}
function deliveryLabel(p) {
  if (p.deliveryStatus === 'delivered') return p.queued ? "Sent to T3's queue" : 'Sent to your team';
  if (p.deliveryStatus === 'pending') return 'Sending to T3…';
  if (p.deliveryError === 'not_configured') return 'Saved on timeline · Copy note';
  if (p.deliveryError === 'route_changed') return 'The team changed. Check where this note goes.';
  if (p.deliveryError === 'unverified_history') return "Saved here. Can't confirm it reached T3.";
  return "Didn't reach T3 yet";
}
function leadAction(p) {
  if (p.deliveryStatus !== 'failed') return '';
  const copy = ['not_configured', 'unverified_history', 'route_changed'].includes(p.deliveryError);
  return `<button type="button" class="btn" data-ed="lead" data-id="${h(p.id)}">${icon('send')}${copy ? 'Copy note' : 'Retry'}</button>`;
}
const label = p => p.deliveryStatus ? deliveryLabel(p) : pinWord(p.status);
// Pins: every saved fix, plus the rows of the job that is running right now.
function pins() {
  const saved = (tl().markers ?? []).map((m) => ({ id: m.id, at: toTimeline(tl(), m.t), intent: m.intent, said: m.rawText, heard: m.heard, status: m.status, diff: m.diffSummary, brief: m.brief, kind: m.kind, deliveryStatus: m.deliveryStatus, deliveryError: m.deliveryError, queued: m.queued }));
  const live = (S.job?.items ?? []).filter((i) => !saved.some((m) => m.id === i.id)).map((i) => ({ id: i.id, at: Math.min(i.videoTimeSec, total()), intent: i.intent, said: i.rawText, heard: i.heard, status: i.status, diff: i.diffSummary, brief: i.brief, kind: i.kind, deliveryStatus: i.deliveryStatus, deliveryError: i.deliveryError }));
  const pipeline = (S.view.pipelineMarkers ?? []).filter((m) => !saved.some((x) => x.id === m.id)).map((m) => ({ id: m.id, at: toTimeline(tl(), m.t), intent: m.intent, said: m.rawText, status: m.status, diff: m.diffSummary, kind: m.kind, pipeline: true, pass: m.pass }));
  return [...saved, ...live, ...pipeline].sort((a, b) => a.at - b.at);
}
// The words he actually said, next to the tidy version, wherever a fix is shown.
const saidLine = (p) => (p.pipeline ? 'Fixed' + (p.pass ? ' in pass ' + p.pass : '') : p.said ? 'You said: "' + p.said + '"' : '');
const pinIcon = (s) => (s === 'done' ? icon('check') : s === 'upstream_flagged' ? icon('warn') : s === 'error' ? icon('close') : '<i class="ed-spin"></i>');
const pinWord = (s) => ({ done: 'Fixed', upstream_flagged: 'Needs new capture / VFX', error: 'Not changed', running: 'Working', pending: 'Waiting' })[s] ?? '';
function renderPins() {
  const list = pins();
  const d = total() || 1;
  const box = $('.ed-pins', mainEl);
  box.innerHTML = list.map((p) => `<button type="button" class="ed-pin s-${h(p.status)}${p.pipeline ? ' pipeline' : ''}${p.id === S.pin ? ' on' : ''}" data-pin="${h(p.id)}" title="${h(clock(p.at) + ' · ' + p.intent + (saidLine(p) ? '\n' + saidLine(p) : ''))}" aria-label="${h(label(p) + ': ' + p.intent)}">${pinIcon(p.status)}</button>`).join('');
  list.forEach((p, n) => (box.children[n].style.left = (100 * p.at) / d + '%'));
  const fixes = $('[data-ed-fixes]', mainEl);
  const done = list.filter((p) => p.status === 'done').length;
  fixes.innerHTML = list.length
    ? `<p class="ed-h">Fixes <span class="num">${done} of ${list.length} done</span></p>${list
        .map((p) => `<button type="button" class="ed-fix s-${h(p.status)}${p.id === S.pin ? ' on' : ''}" data-pin="${h(p.id)}"><span class="ed-fi">${pinIcon(p.status)}</span><span class="ed-ft"><b>${h(p.intent)}</b><span>${h(clock(p.at))}${p.deliveryStatus ? ' · ' + h(deliveryLabel(p)) : p.diff ? ' · ' + h(p.diff) : ''}</span>${saidLine(p) ? `<span class="ed-said">${h(saidLine(p))}</span>` : ''}</span></button>`)
        .join('')}`
    : `<p class="ed-h">Fixes</p><p class="muted small">Nothing fixed yet. Watch it through and say what's wrong.</p>`;
  renderNote();
}
function renderNote() {
  const box = $('.ed-note', mainEl);
  const p = pins().find((x) => x.id === S.pin);
  box.hidden = !p;
  if (!p) return;
  box.className = 'ed-note s-' + p.status;
  box.innerHTML = `<p class="ed-nh"><span class="ed-tag">${pinIcon(p.status)}${h(label(p))}</span><span class="num">${h(clock(p.at))}</span></p>
    <p class="ed-ni">${h(p.intent)}</p>
    ${p.diff ? `<p class="ed-nd">${h(p.diff)}</p>` : ''}
    ${p.brief && p.brief !== p.diff ? `<p class="ed-nd"><b>For the lead:</b> ${h(p.brief)}</p>` : ''}
    ${saidLine(p) ? `<p class="ed-ns">${h(saidLine(p))}</p>` : ''}
    ${leadAction(p)}`;
}
function renderExports() {
  const box = $('[data-ed-exports]', mainEl);
  const list = S.view.exports ?? [];
  const btn = $('[data-ed="export"]', mainEl);
  btn.disabled = S.exporting;
  $('span', btn).textContent = S.exporting ? 'Exporting…' : 'Export MP4';
  box.innerHTML = list.length
    ? `<p class="ed-h">Exports</p>${list
        .map((x, index) => `<div class="ed-ex"><p><a href="${h(x.url)}" target="_blank" rel="noopener">${h(x.name)}</a><span class="num">${x.durationSec != null ? h(clock(x.durationSec)) : ''}</span></p><button type="button" class="btn" data-path="${index}">Copy export path</button><button type="button" class="btn" data-ed="send-export" data-index="${index}">Use for upload</button></div>`)
        .join('')}`
    : '';
}

// ---------- playing the timeline ----------
const vid = () => S.vids[S.active];
const other = () => S.vids[1 - S.active];
const set = (v, time) => {
  try {
    if (Math.abs((v.currentTime || 0) - time) > 0.001) v.currentTime = time;
  } catch {
    // Not ready yet. The next frame sets it again.
  }
};
const start = (v) => {
  const p = v.play?.();
  p?.catch?.(() => {});
};
function row(index) {
  return layout(tl())[index];
}
// Lines the off-screen video up on whatever comes next, a held frame or a cut, so the switch is
// instant. Finding a frame takes a moment on a big file, so it is done ahead of time, never on
// the frame it is needed.
function cue() {
  const rows = layout(tl());
  const now = toSource(tl(), S.t);
  const row = rows[now.index];
  const hold = now.holding || !row ? null : (tl().freezes ?? []).filter((f) => f.t + f.sec > now.src && f.t < row.out).sort((a, b) => a.t - b.t)[0];
  if (hold) {
    S.cued = -1;
    S.parked = hold.t;
    other().pause?.();
    return set(other(), hold.t);
  }
  S.parked = null;
  for (let i = now.index + 1; i < rows.length; i++) {
    if (Math.abs(rows[i].in - rows[i - 1].out) > 0.5 / tl().fps || rows[i - 1].hold) {
      S.cued = i;
      other().pause?.();
      return set(other(), rows[i].in);
    }
  }
  S.cued = -1;
}
// A jump. While the pointer is dragging, "dragging" keeps it light: one frame request at a
// time, no work on the off-screen video, and no more than a few playhead reports a second.
function seek(t, jumped = true, dragging = false) {
  if (!tl()) return;
  S.t = Math.max(0, Math.min(total(), t));
  const now = toSource(tl(), S.t);
  S.index = now.index;
  if (dragging && vid().seeking) S.want = now.src; // asked again when the frame in flight lands
  else {
    S.want = null;
    set(vid(), now.src);
  }
  if (jumped) S.watched = 0;
  if (!dragging) cue();
  place();
  if (dragging) beatSoon();
  else beat();
}
// A requested frame has landed. If the pointer moved on meanwhile, go to where it is now.
function settle(v) {
  if (v === other() && S.still != null && !S.playing) return place();
  if (v !== vid() || S.want == null) return;
  const next = S.want;
  S.want = null;
  set(v, next);
}
// One frame of the picture: time label, scrubber, camera, level and caption. This runs sixty
// times a second while a video plays, so it looks nothing up, moves the playhead with a
// transform (no layout), and only writes what changed.
function place() {
  if (!tl() || !S.el) return;
  const E = S.el;
  const now = toSource(tl(), S.t);
  const label = clock(S.t);
  if (E.text !== label) E.now.textContent = E.text = label;
  const k = Math.max(0, Math.min(1, S.t / (total() || 1)));
  if (E.k !== k) {
    E.k = k;
    E.fill.style.transform = 'scaleX(' + k.toFixed(5) + ')';
    E.head.style.transform = 'translateX(' + (k * 100).toFixed(4) + '%)';
  }
  const cam = camera(tl(), now.src);
  const move = cam.scale === 1 && !cam.x && !cam.y ? '' : `translate(${(-cam.scale * cam.x * 100).toFixed(4)}%, ${(-cam.scale * cam.y * 100).toFixed(4)}%) scale(${cam.scale.toFixed(5)})`;
  if (E.move !== move) {
    E.move = move;
    for (const v of S.vids) v.style.transform = move;
  }
  const still = now.holding ? null : stillAt(tl(), now.src);
  if (still != null) {
    const o = other();
    S.still = still;
    if (S.parked !== still) {
      S.parked = still;
      o.pause?.();
    }
    // A seek issued before metadata arrived may have been ignored.
    if (!o.seeking && Math.abs((o.currentTime || 0) - still) >= 0.6 / tl().fps) set(o, still);
    // Shown only once it is really sitting on that frame. Until then the moving picture stays up,
    // so a frame from somewhere else in the video never flashes.
    const there = !o.seeking && Math.abs((o.currentTime || 0) - still) < 0.6 / tl().fps;
    if (there !== E.stillOn) o.classList.toggle('still', (E.stillOn = there));
  } else if (S.still != null) {
    S.still = null;
    E.stillOn = false;
    for (const v of S.vids) v.classList.remove('still');
    cue();
  }
  const g = gain(tl(), S.t);
  if (g > 1.001 && !S.audio && S.playing) wireAudio();
  const vol = (S.audio ? g : Math.max(0, Math.min(1, g))) * attenuation;
  if (Math.abs(vol - E.vol) > 0.0005) {
    E.vol = vol;
    if (S.audio) S.audio.gain.gain.value = vol;
    else for (const v of S.vids) v.volume = vol;
  }
  const cap = captionAt(tl(), now.src);
  if (!!cap !== E.capOn) E.cap.hidden = !(E.capOn = !!cap);
  if (cap && E.capText !== cap.text) E.cap.textContent = E.capText = cap.text;
}
// Levels above full volume need the audio graph, and nothing else does. Sound that goes through
// it comes out a little later than the picture, so it is only switched on for a video that was
// actually turned up past full.
const boosted = (t) => (t.audio?.gainDb ?? 0) > 0 || (t.audio?.ranges ?? []).some((r) => (t.audio.gainDb ?? 0) + r.gainDb > 0);
function duck(target) {
  if (ramp) window.clearInterval(ramp);
  const from = attenuation;
  const started = performance.now();
  const change = value => {
    attenuation = value;
    if (!S.el || !tl()) return;
    const g = gain(tl(),S.t);
    const volume = (S.audio ? g : Math.min(1,g)) * value;
    if (S.audio) S.audio.gain.gain.value = volume;
    else for (const v of S.vids) v.volume = volume;
    S.el.vol = volume;
  };
  if (target !== 1 || from === 1 || !S.playing) return change(target);
  ramp = window.setInterval(()=>{
    const t = Math.min(1,(performance.now()-started)/180);
    change(from+(target-from)*t);
    if (t === 1) window.clearInterval(ramp);
  },15);
}
function wireAudio() {
  if (S.audio || !window.AudioContext) return;
  try {
    const ctx = new window.AudioContext();
    const node = ctx.createGain();
    for (const v of S.vids) ctx.createMediaElementSource(v).connect(node);
    node.connect(ctx.destination);
    S.audio = { ctx, gain: node };
    for (const v of S.vids) v.volume = 1;
    if (S.el) S.el.vol = -1;
  } catch {
    S.audio = null;
  }
}
function play() {
  if (S.playing || !tl() || S.job) return;
  if (S.t >= total() - 0.02) seek(0);
  hideCount();
  if (boosted(tl())) wireAudio();
  S.audio?.ctx.resume?.();
  S.playing = true;
  S.last = performance.now();
  meterStart();
  if (!toSource(tl(), S.t).holding) start(vid());
  paintPlay();
  beat();
  S.frame = window.requestAnimationFrame(tick);
}
function pause() {
  const was = S.playing;
  S.playing = false;
  if (S.frame != null) window.cancelAnimationFrame(S.frame);
  S.frame = null;
  for (const v of S.vids) v.pause?.();
  paintPlay();
  beat();
  if (was) {
    meterStop();
    swap(); // a lighter copy that finished while this was playing comes in now
  }
}
// ---------- how smooth was that ----------
// Counted on the real screen while the video plays: frames the browser decoded and dropped, and
// how long each screen frame took to come round. Shown under the player for this tab only.
const quality = () => S.vids.map((v) => v.getVideoPlaybackQuality?.() ?? null);
function meterStart() {
  S.meter = { at: performance.now(), q: quality(), gaps: [], late: 0, source: smoothReady() && !S.original ? 'smooth' : 'original' };
}
function meterStop() {
  const m = S.meter;
  S.meter = null;
  if (!m || !S.view) return;
  const playedSec = (performance.now() - m.at) / 1000;
  if (playedSec < 2 || m.gaps.length < 30) return;
  const q = quality();
  const sum = (key) => (q.every(Boolean) && m.q.every(Boolean) ? q.reduce((n, x, i) => n + Math.max(0, x[key] - m.q[i][key]), 0) : null);
  const sorted = m.gaps.sort((a, b) => a - b);
  const at = (p) => Number(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))].toFixed(2));
  S.smooth = { projectId: S.view.project.id, source: m.source, playedSec: Number(playedSec.toFixed(2)), frames: sum('totalVideoFrames'), dropped: sum('droppedVideoFrames'), frameP95Ms: at(0.95), frameP99Ms: at(0.99), frameMaxMs: at(1), lateFrames: m.late };
  renderSmooth();
}
function paintPlay() {
  const b = $('[data-ed="play"]', mainEl);
  if (!b) return;
  b.innerHTML = icon(S.playing ? 'pause' : 'play') + '<span>' + (S.playing ? 'Pause' : 'Play') + '</span>';
  b.setAttribute('aria-label', S.playing ? 'Pause' : 'Play');
}
function tick(at) {
  if (!S.playing || !tl()) return;
  const gap = at - S.last;
  if (S.meter && gap > 0 && S.meter.gaps.length < 40000) {
    S.meter.gaps.push(gap);
    if (gap > 25) S.meter.late++; // a 60 Hz screen frame is 16.7 ms: this one was skipped
  }
  const dt = Math.min(0.1, gap / 1000);
  S.last = at;
  const rows = layout(tl());
  let r = rows[S.index] ?? rows[0];
  const before = S.t;
  if (S.t >= r.playEnd - 1e-6 && r.hold > 0) S.t += dt; // holding the last frame
  else {
    const src = vid().currentTime || 0;
    // Follow the real video while it moves. If it has not started yet, keep time honest by the clock.
    S.t = src > r.in - 0.02 && src < r.out + 0.2 && !vid().paused ? r.start + Math.min(src - r.in, r.out - r.in) : S.t + (vid().paused ? 0 : dt);
    if (S.t >= r.playEnd - 0.5 / tl().fps && r.hold > 0) {
      vid().pause?.();
      S.t = r.playEnd;
    }
  }
  S.watched += Math.max(0, S.t - before);
  if (S.t >= r.end - 0.5 / tl().fps) {
    const next = rows[r.index + 1];
    if (!next) {
      S.t = total();
      place();
      pause();
      return ended();
    }
    const straight = Math.abs(next.in - r.out) < 0.5 / tl().fps && !r.hold;
    S.index = next.index;
    S.t = Math.max(S.t, next.start);
    if (!straight) {
      // The other video is already parked on the first frame after the cut.
      const from = vid(),
        to = other();
      if (S.cued !== next.index) set(to, next.in);
      to.classList.add('on');
      from.classList.remove('on');
      from.pause?.();
      S.active = 1 - S.active;
      start(to);
      cue();
    } else if (vid().paused) start(vid());
  }
  place();
  S.frame = window.requestAnimationFrame(tick);
}

// ---------- telling the server where the playhead is ----------
// While dragging, a report goes out at most every 150 ms, and the last position always does.
let beatPending = false;
let beatTimer = null,
  beatAt = 0;
function beatSoon() {
  if (beatTimer) return;
  beatTimer = window.setTimeout(() => {
    beatTimer = null;
    beat();
  }, Math.max(0, 150 - (Date.now() - beatAt)));
}
function beat(periodic = false) {
  if (!S.view || (periodic === true && beatPending)) return;
  beatPending = true;
  beatAt = Date.now();
  const now = tl() ? toSource(tl(), S.t) : { id: null };
  const visible = S.tab === 'edit' && document.visibilityState === 'visible';
  const owner = dock;
  const preview = visible && document.hasFocus() ? owner?.preview() : null;
  fetch('/api/edit/heartbeat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    keepalive: true,
    body: JSON.stringify({ sessionId: S.session, projectId: S.view.project.id, projectTitle: S.view.project.title, videoTimeSec: Number(S.t.toFixed(3)), frame: Math.round(S.t * (tl()?.fps ?? 0)), fps: tl()?.fps ?? 0, shotId: now.id, playing: S.playing, visible, preview, lowForeground: !dock?.foreground(), wallClockMs: Date.now(), }),
  }).then(async response => {
    if (preview == null || !response.ok) return;
    const data = await response.json();
    if (owner === dock && document.hasFocus()) owner.interim(data.interim,preview);
  }).catch(() => {}).finally(() => { beatPending = false; });
}

// ---------- notes in ----------
function shade() {
  const box = $('.ed-shade', mainEl);
  if (!box) return;
  const job = S.job;
  box.hidden = !job;
  $('[data-ed-view]', mainEl).classList.toggle('dim', !!job);
  if (!job) return;
  const items = job.items ?? [];
  const done = items.filter((i) => i.progressPct === 100).length;
  if (job.thinking && !items.length) {
    box.innerHTML = `<div class="ed-job"><p class="ed-jh"><span>Reading your notes</span><b class="num" data-ed-timer></b><span></span></p><p class="ed-think"><i class="ed-spin"></i>Working out what you meant${job.heard ? ' from ' + job.heard + (job.heard === 1 ? ' thing you said' : ' things you said') : ''}.</p></div>`;
    return timer();
  }
  box.innerHTML = `<div class="ed-job">
      <p class="ed-jh"><span>${items.every(i => i.status === 'done') ? 'All set' : done === items.length ? 'Notes saved' : 'Fixing your notes'}</span><b class="num" data-ed-timer></b><span class="num">${done} of ${items.length}</span></p>
      <ul class="ed-rows">${items
        .map(
          (i) => `<li class="ed-rowi s-${h(i.status)}"><span class="ed-fi">${pinIcon(i.status)}</span><span class="ed-ft"><b>${h(i.intent)}</b><span>${h(clock(Math.min(i.videoTimeSec, total())))}${i.status === 'upstream_flagged' ? ' · ' + h(label(i)) : i.diffSummary ? ' · ' + h(i.diffSummary) : ''}</span><i class="ed-prog"><i data-pct="${i.progressPct}"></i></i></span></li>`,
        )
        .join('')}</ul></div>`;
  for (const bar of box.querySelectorAll('[data-pct]')) bar.style.width = bar.dataset.pct + '%';
  timer();
}
function timer() {
  const t = $('[data-ed-timer]', mainEl);
  if (t && S.job) t.textContent = ((Date.now() - S.jobShownAt) / 1000).toFixed(1) + ' s';
}
function showJob(job) {
  if (!job.items?.length && !job.thinking) {
    // Nothing to show after all: put the picture back.
    if (S.job?.jobId === job.jobId) {
      S.job = null;
      shade();
    }
    return;
  }
  const same = S.job?.jobId === job.jobId;
  pause();
  hideCount();
  S.job = { ...job, items: [...(job.items ?? [])] };
  if (!same) S.jobShownAt = Date.now();
  shade();
  renderPins();
}
// The picture comes back once every row has landed, and never so fast that it only flashes.
function finishJob() {
  if (!S.job) return;
  const wait = Math.max(0, 900 - (Date.now() - S.jobShownAt));
  const closing = S.job;
  window.setTimeout(() => {
    if (S.job !== closing) return;
    const first = [...closing.items].sort((a, b) => a.videoTimeSec - b.videoTimeSec).find((i) => i.status === 'done') ?? [...closing.items].sort((a, b) => a.videoTimeSec - b.videoTimeSec)[0];
    S.job = null;
    shade();
    if (first) {
      S.pin = first.id;
      const p = pins().find((x) => x.id === first.id);
      if (p) seek(p.at);
    }
    renderPins();
  }, wait);
}
async function sendNotes(text) {
  if (!text.trim() || !S.view) return;
  try {
    const r = await post('yap', { text, hash:S.view.project.hash, source: 'manual', projectId: S.view.project.id, windowStartMs: Date.now(), windowEndMs: Date.now() });
    if (r.recorded || r.applied || r.pending) $('#ed-text', mainEl).value = '';
    else if (!S.job) toast("Didn't hear anything to change in that.", 'info');
  } catch (e) {
    toast(e.message, 'fail');
  }
}

// ---------- the Auto countdown ----------
function ended() {
  if (S.tab !== 'edit' || !S.auto || S.job || S.countdown) return;
  // Only after a real watch: scrubbing to the end and letting it run out does not count.
  if (S.watched < Math.min(3, total() * 0.3)) return;
  dock.pastEnd();
  S.countdown=endRecording($('.ed-count',mainEl),{initial:lastSignal,
    send(){hideCount();dock.submitAuto(true);},
    discard(){
      hideCount();
      dock.discard();
      if(S.capture) post('autocapture/cancel',{projectId:S.view.project.id,sessionId:S.session,discard:true})
        .catch(e=>toast(e.message,'fail'));
    }});
}
function hideCount() {
  S.countdown?.close();
  S.countdown=null;
}
async function capture() {
  hideCount();
  try {
    const r = await post('autocapture/run', { hash:S.view.project.hash, projectId: S.view.project.id, sessionId: S.session });
    dock?.result(r);
    if (r.reason === 'playback') return refresh();
    if (r.reason === 'capture_unavailable') toast("Can't reach the mic recorder. Type your notes instead.", 'fail');
    else if (r.reason === 'empty' || r.reason === 'nothing_to_change') toast("Didn't hear any notes, so nothing changed.", 'info');
  } catch (e) {
    toast(e.message, 'fail');
  }
}

// ---------- staying in step with the server ----------
let refreshTicket = 0, lastRendered = 0;
async function refresh(keep = true) {
  if (!S.view || S.closed) return;
  const ticket = ++refreshTicket;
  const old = tl();
  const src = old ? toSource(old, S.t).src : 0;
  const was = S.playing;
  let view;
  try {
    view = await api('edit/projects/' + encodeURIComponent(S.view.project.id));
  } catch {
    return; // the server is away for a moment; the next event tries again
  }
  if (S.closed || !mainEl.isConnected || S.view?.project.id !== view.project.id || ticket < lastRendered) return;
  lastRendered = ticket;
  if (old && old.sourceKey !== view.timeline.sourceKey) {
    // Never show new pins over the previous render.
    pause();
    S.view = view;
    S.t = 0;
    S.pin = null;
    S.smooth = null;
    render();
    return;
  }
  const changed = !old || old.rev !== view.timeline.rev || old.sourceKey !== view.timeline.sourceKey;
  S.view = view;
  S.exporting = !!view.exporting;
  if (changed) {
    // Same moment of the picture, wherever it now sits on the edited timeline.
    S.t = keep ? Math.min(toTimeline(view.timeline, src), duration(view.timeline)) : 0;
    S.index = toSource(view.timeline, S.t).index;
    renderTimeline();
    seek(S.t, false);
    if (was && !S.job && S.playing && !toSource(tl(), S.t).holding) start(vid());
  } else renderTimeline();
  // A job that is still running (or finished while this tab was away) is picked up here.
  if (view.job?.state === 'running' && (!S.job || S.job.jobId !== view.job.jobId || (S.job.thinking && view.job.items?.length))) showJob(view.job);
  else if (S.job && view.job?.jobId === S.job.jobId && view.job.state !== 'running') {
    S.job.items = view.job.items;
    shade();
    finishJob();
  }
}
const mine = (d) => S.view && d?.projectId === S.view.project.id;
function hear(event, d) {
  if (event === 'mic') {
    if (!S.capture || dock?.mode() === 'off') return;
    return dock?.feed(d);
  }
  if (event === 'hello') return refresh();
  if (!mine(d)) return;
  if (event === 'autocapture_cancelled') return hideCount();
  if (event === 'transcript') return dock?.transcript(d.text);
  if (event === 'autocapture_empty') return hideCount();
  if (event === 'job_thinking') return showJob({ jobId: d.jobId, thinking: true, heard: d.heard, items: [] });
  if (event === 'job_started') return showJob(d);
  if (event === 'job_failed') {
    if (S.job?.jobId === d.jobId) {
      S.job = null;
      shade();
    }
    toast(d.error, 'fail');
    return refresh();
  }
  if (event === 'item' && S.job?.jobId === d.jobId) {
    const n = S.job.items.findIndex((i) => i.id === d.item.id);
    if (n >= 0) S.job.items[n] = d.item;
    shade();
    return renderPins();
  }
  if (event === 'lead_delivery') {
    if (d.deliveryStatus !== 'pending') toast(deliveryLabel(d), d.deliveryError === 'not_configured' ? 'info' : d.deliveryStatus === 'failed' ? 'fail' : 'ok');
    return refresh();
  }
  if (event === 'timeline') return refresh();
  if (event === 'job_done') {
    if (d.source !== 'manual') dock?.result(d);
    if (S.job?.jobId === d.jobId) {
      S.job.items = d.items;
      shade();
      refresh().then(finishJob, finishJob);
    }
    if (d.saved) toast('Model busy. Your notes are saved. Hit Retry.', 'fail');
    else if (!d.itemCount) toast("Didn't hear anything to change in that.", 'info');
    if (!d.itemCount && S.job?.jobId === d.jobId) {
      S.job = null;
      shade();
      refresh();
    }
    return;
  }
  if (event === 'preview_ready') return refresh().then(swap, () => {});
  if (event === 'preview_making' || event === 'preview_failed') return refresh().then(renderSmooth, () => {});
  if (event === 'export_started') {
    S.exporting = true;
    return renderExports();
  }
  if (event === 'export_done') {
    S.exporting = false;
    toast('Export saved · ' + clock(d.durationSec), 'ok');
    return refresh();
  }
  if (event === 'export_failed') {
    S.exporting = false;
    renderExports();
    return toast(d.error, 'fail');
  }
}
// The live stream, read by hand so it reconnects by itself and works the same everywhere.
async function listen() {
  const win = window;
  while (!S.closed) {
    const abort = new AbortController();
    let last = Date.now();
    const watchdog = win.setInterval(() => {
      if (S.closed || Date.now() - last > (S.capture ? 6500 : 30000)) abort.abort();
    }, 1000);
    try {
      const res = await fetch('/api/edit/events?mic=1', { signal:abort.signal });
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        last = Date.now();
        buffer += decoder.decode(value, { stream: true });
        for (let cut = buffer.indexOf('\n\n'); cut >= 0; cut = buffer.indexOf('\n\n')) {
          const block = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          const event = /^event: (.+)$/m.exec(block)?.[1];
          const data = /^data: (.+)$/m.exec(block)?.[1];
          if (event) hear(event, data ? JSON.parse(data) : null);
        }
      }
    } catch {
      // The server went away for a moment. Try again shortly.
    }
    win.clearInterval(watchdog);
    abort.abort();
    if (S.closed) return;
    if (S.capture) dock?.feed({state:'paused',level:0});
    await new Promise((r) => win.setTimeout(r, 1000));
  }
}

let opening = 0;
async function open(id, quiet) {
  if (S.scope && !S.projects.some(p => p.id === id || 'item-' + p.item === id)) return;
  const attempt = ++opening;
  try {
    pause();
    hideCount();
    S.job = null;
    S.pin = null;
    S.t = 0;
    const view = await api('edit/projects/' + encodeURIComponent(id));
    if (attempt !== opening || S.closed) return;
    lastRendered = ++refreshTicket;
    S.view = view;
    S.exportChoice = null;
    S.exporting = !!S.view.exporting;
    if (window.location.hash.slice(1) !== S.view.project.id) window.history.replaceState(null, '', '#' + S.view.project.id);
    render();
    if (S.view.job?.state === 'running') showJob(S.view.job);
    beat();
  } catch (e) {
    if (attempt !== opening || S.closed) return;
    if (!quiet) toast(e.message, 'fail');
    S.view = null;
    render();
  }
}
function requestedProject() {
  try {
    const id = decodeURIComponent(window.location.hash.slice(1));
    return /^[a-z0-9][a-z0-9._-]{0,79}$/.test(id) ? id : '';
  } catch { return ''; }
}
function cutInfo() {
  const i = episode(S.inbox,S.view?.project);
  if (!i?.cut) return '';
  return (waiting(i) ? `<div class="cut-alert" data-cut="${i.cut.state}"><b>${h(i.cut.label)}</b><p>${h(i.cut.reason)}</p></div>` : '') + historyOf(i);
}
async function syncCuts() {
  const data = await api('inbox');
  if (S.closed || !data?.verticals) return;
  const before = S.view?.project;
  const list = await api('edit/projects');
  if (S.closed || before !== S.view?.project) return;
  S.inbox = data;
  S.projects = list.projects.filter(p=>!S.scope || channelOf(data,p)===S.scope);
  renderPulse();
  if (!before) {
    const first = S.projects.find(p=>p.available);
    if (first) await open(first.id,true);
    return;
  }
  const current = S.projects.find(p=>p.id===before.id);
  if (before.hash && current?.hash!==before.hash) {
    const draft = $('#ed-text',mainEl)?.value;
    pause();
    if (current) await open(current.id,true);
    else {
      ++opening;
      S.view = null;
      render();
      mainEl.insertAdjacentHTML('beforeend',picker());
    }
    if (draft) {
      const note=document.createElement('textarea');
      note.readOnly=true;
      note.value=draft;
      note.setAttribute('aria-label','Unsent notes from the previous cut');
      mainEl.prepend(note);
    }
    toast('The cut changed. Check the current video before sending notes.','info');
    return;
  }
  $('.ed-pick',mainEl).innerHTML = episodeList(S);
  $('[data-cut-info]',mainEl).innerHTML = cutInfo();
  S.paintCut?.();
}
async function boot() {
  renderPulse();
  try {
    const list = await api('edit/projects');
    S.projects = list.projects;
    S.inbox = await api('inbox').catch(() => null);
    if (S.inbox?.verticals) {
      S.scope = scopeFrom(S.inbox, S.projects.find(p => p.id === requestedProject() || 'item-' + p.item === requestedProject()));
      if (S.scope) S.projects = S.projects.filter(p => channelOf(S.inbox,p) === S.scope);
    } else S.inbox = null;
    S.capture = list.capture && ['127.0.0.1','localhost'].includes(window.location.hostname);
    S.transcriber = list.transcriber ?? null;
  } catch {
    S.projects = [];
  }
  S.syncCuts = syncCuts;
  followCuts(()=>S.inbox?.cutVersion,syncCuts);
  const want = requestedProject();
  const first = S.projects.find((p) => p.id === want || 'item-' + p.item === want) ?? (want && !S.scope ? { id: want } : S.projects.find(p=>p.available && !waiting(episode(S.inbox,p))) ?? S.projects.find((p) => p.available));
  if (first) await open(first.id, true);
  if (!S.view) render();
  listen();
}

// ---------- pointer ----------
function jump(dir) {
  const list = pins();
  if (!list.length) return toast('No fixes on this one yet.', 'info');
  const p = dir > 0 ? (list.find((x) => x.at > S.t + 0.05) ?? list[0]) : ([...list].reverse().find((x) => x.at < S.t - 0.05) ?? list.at(-1));
  S.pin = p.id;
  pause();
  seek(p.at);
  renderPins();
}
document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-ed],[data-project],[data-pin],[data-path]');
  if (!t) return;
  if (t.dataset.project) return open(t.dataset.project);
  if (t.dataset.pin) {
    const p = pins().find((x) => x.id === t.dataset.pin);
    if (!p) return;
    S.pin = p.id;
    if (!S.job) {
      pause();
      seek(p.at);
    }
    return renderPins();
  }
  if (t.dataset.path != null) {
    try {
      await window.navigator.clipboard.writeText(S.view.exports[Number(t.dataset.path)].path);
      toast('Copied the file location', 'ok');
    } catch {
      toast('Allow clipboard access and try again.', 'info');
    }
    return;
  }
  const act = t.dataset.ed;
  if (act === 'smooth') {
    S.original = !S.original;
    store.set(ORIGINAL, S.original ? 'on' : 'off');
    pause();
    return swap();
  }
  if (!S.view) return;
  if (act === 'play') return S.playing ? pause() : play();
  if (act === 'prev') return jump(-1);
  if (act === 'next') return jump(1);
  if (act?.startsWith('count-')) return;
  try {
    if (act === 'undo' || act === 'redo') {
      await post('projects/' + encodeURIComponent(S.view.project.id) + '/' + act);
      toast(act === 'undo' ? 'Undone' : 'Redone', 'ok');
      return refresh();
    }
    if (act === 'retry') {
      await post('autocapture/retry', { projectId: S.view.project.id, captureId: S.view.waitingNotes?.id });
      return refresh();
    }
    if (act === 'retry-capture') {
      const r = await post('voice/captures/' + encodeURIComponent(t.dataset.id) + '/retry', { projectId: S.view.project.id });
      if (r.status === 'failed') toast(r.error || 'Still could not transcribe. Your audio is still saved.', 'fail');
      else if (r.transcript) toast('Transcribed · ' + r.transcript, 'ok');
      else toast(r.error || 'No clear words came through. Your audio is still saved.', 'info');
      return refresh();
    }
    if (act === 'delete-capture') {
      if (await confirmDelete(mainEl, true)) {
        await post('voice/captures/' + encodeURIComponent(t.dataset.id) + '/delete', { confirm: true, projectId: S.view.project.id });
        toast('Saved audio deleted.', 'info');
        return refresh();
      }
      return;
    }
    if (act === 'send-export') {
      S.exportChoice = S.view.exports[Number(t.dataset.index)]?.name;
      return $('[data-room="publish"]',mainEl).click();
    }
    if (act === 'export') {
      S.exporting = true;
      renderExports();
      await post('projects/' + encodeURIComponent(S.view.project.id) + '/export');
      return toast('Exporting. The original file is not touched.', 'info');
    }
    if (act === 'discard') {
      await post('autocapture/discard', { projectId: S.view.project.id, captureId: t.dataset.id });
      return refresh();
    }
    if (act === 'lead') {
      const r = await post('projects/' + encodeURIComponent(S.view.project.id) + '/markers/' + encodeURIComponent(t.dataset.id) + '/lead');
      if (['not_configured', 'unverified_history', 'route_changed'].includes(r.deliveryError)) {
        if (!window.navigator.clipboard) throw Error('Could not copy. Your note is still here.');
        await window.navigator.clipboard.writeText(r.note);
        toast('Copied. Still saved here.', 'info');
      } else toast(deliveryLabel(r), r.ok ? 'ok' : 'fail');
      return refresh();
    }
  } catch (err) {
    if (act === 'export') {
      S.exporting = false;
      renderExports();
    }
    toast(err.message, 'fail');
  }
});
document.addEventListener('submit', (e) => {
  if (!e.target.matches('[data-ed-form]')) return;
  e.preventDefault();
  sendNotes($('#ed-text', mainEl).value);
});
// Drag anywhere on the scrubber to move through the video.
let dragPointer = null;
const scrubTo = (e) => {
  const bar = $('[data-ed-scrub]', mainEl);
  const r = bar.getBoundingClientRect();
  seek(Math.max(0, Math.min(1, (e.clientX - r.left) / (r.width || 1))) * total(), true, true);
};
document.addEventListener('pointerdown', (e) => {
  const bar = e.target.closest?.('[data-ed-scrub]');
  if (!bar || e.target.closest('[data-pin]') || S.job || dragPointer !== null) return;
  bar.setPointerCapture?.(e.pointerId);
  dragPointer = e.pointerId;
  pause();
  hideCount();
  scrubTo(e);
});
document.addEventListener('pointermove', (e) => dragPointer !== null && e.pointerId === dragPointer && scrubTo(e));
function endScrub(e) {
  if (dragPointer === null || e.pointerId !== dragPointer) return;
  dragPointer = null;
  seek(S.t, false); // Land exactly on the last frame even if the gesture was interrupted.
}
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) document.addEventListener(type, endScrub);
document.addEventListener('visibilitychange', () => {
  dock?.show(!document.hidden && S.tab === 'edit');
  if (document.hidden) hideCount();
  beat();
});
window.addEventListener('blur', () => { dock?.interim('',dock?.preview()); beat(); });
window.addEventListener('hashchange', () => {
  const id = requestedProject();
  if (id && id !== S.view?.project.id) open(id);
});
window.addEventListener('beforeunload', (e) => {
  if (dock?.hasPendingAudio?.() || narration?.isRecording?.()) {
    e.preventDefault();
    e.returnValue = '';
  }
});
window.addEventListener('pagehide', () => { S.closed = true; hideCount(); Promise.resolve(dock?.flush?.({ keepalive: true })).catch(() => {}); narration?.destroy(); dock?.destroy(); });
window.setInterval(() => {
  if (document.visibilityState === 'visible') beat(true);
  timer();
}, 250);

boot();
