import { bars, micMeter, signalLevel } from './mic.mjs';
import { pref } from './channels.mjs';

const modes = ['auto','hold','click','off'];
export const voiceMarkup = `<div class="voice-shell">
  <div class="voice-line">${bars}<span data-transcript aria-live="polite"></span><button type="button" data-apply>Apply now</button></div>
  <div class="voice-console" aria-label="Voice controls">
    <button type="button" data-talk="auto">Auto</button>
    <button type="button" data-talk="hold">Hold to talk</button>
    <button type="button" data-talk="click">Click to talk</button>
    <button type="button" data-talk="off">Off</button>
  </div></div>`;

export function storedMode(desktop) {
  const saved = pref.get('voice_mode');
  return modes.includes(saved) ? saved : desktop && pref.get('edit_autocapture') !== 'off' ? 'auto' : 'off';
}
export function createDock({ root, desktop, projectId, sessionId, duck, send, apply, status, now = Date.now, onMode }) {
  const find = css => root.querySelector(css);
  const ribbon = find('[data-transcript]'), hold = find('[data-talk=hold]'), click = find('[data-talk=click]');
  const win = root.ownerDocument.defaultView;
  const applyButton = find('[data-apply]');
  let mode = storedMode(desktop), active, busy = false, destroyed = false, enabled = false;
  let release, ticker, ceiling, lastMic, monitor, micStream, context, recorder, startAuto, generation = 0;
  let message, expiry, noSignal, track, soundUntil = 0, interim = '', revision = 0, ducked = false;
  const meter = micMeter(win, () => feed({state:'paused',level:0}));
  meter.mount(root);
  const line = text => {
    if (!destroyed && ribbon.textContent !== text) { ribbon.textContent = text; ribbon.title = text; }
  };
  const warning = () => lastMic?.state === 'paused' ? ({
    muted:'Mic muted', offline:'Transcriber offline', denied:'Mic blocked. Allow access in your browser.',
    suspended:'Mic paused. Tap Auto to resume.', silent:'No mic signal. Check your input.',
    failed:'Last recording didn’t transcribe', unavailable:'Mic unavailable. Check your input.',
  }[lastMic.reason] || 'Mic paused') : null;
  const listening = () => enabled && !destroyed && !busy && (mode === 'auto' || !!active);
  function quiet() {
    if (mode === 'off') return 'Voice off';
    if (warning()) return warning();
    if (interim) return 'Hearing · ' + interim.slice(-70);
    if (message) return message;
    if (busy) return 'Transcribing…';
    if (active) {
      const age = (now()-active.start)/1000;
      const cue = !desktop && !recorder ? 'Waiting for mic' : active.mode === 'hold' ? 'Release to finish' : 'Click to finish';
      return cue + ' · ' + age.toFixed(1) + 's' + (age >= 165 ? ' · Stops at 3 minutes' : '');
    }
    if (mode === 'hold') return 'Hold while you talk';
    if (mode === 'click') return 'Click once to start';
    if (!desktop && !recorder) return 'Tap Auto to allow the mic';
    if (!lastMic || lastMic.state === 'off') return 'Checking mic…';
    if (lastMic.reason === 'transcribing') return 'Transcribing…';
    return now() < soundUntil ? 'Hearing sound' : 'Listening';
  }
  function notice(text, duration = 5500) {
    if (destroyed || mode === 'off') return;
    win.clearTimeout(expiry);
    interim = '';
    message = text;
    line(quiet());
    expiry = win.setTimeout(()=>{message = ''; line(quiet());},duration);
  }
  function update() {
    if (destroyed) return;
    line(quiet());
    const disabled = busy || lastMic?.reason === 'denied';
    if (applyButton.disabled !== disabled) applyButton.disabled = disabled;
  }
  const paint = () => {
    root.dataset.mode = mode;
    root.classList.toggle('recording',!!active);
    for (const b of root.querySelectorAll('[data-talk]')) b.setAttribute('aria-pressed',String(b.dataset.talk === mode));
    click.textContent = active?.mode === 'click' ? 'Click to finish' : 'Click to talk';
    find('[data-apply]').hidden = mode !== 'auto';
    update();
  };
  const strong = () => lastMic?.state === 'live' && lastMic.level >= 7 && lastMic.foreground !== false;
  function feed(data) {
    if (destroyed || mode === 'off') return;
    if (!enabled) {
      if (desktop) status(data.state === 'ready' || data.state === 'live' ? {...data,reason:'monitor'} : data);
      return;
    }
    lastMic = data;
    if (data.state === 'paused') { interim = ''; soundUntil = 0; }
    else if (data.level >= 6) soundUntil = now() + 220;
    const shown = data.state === 'paused' || data.state === 'off' ? data :
      {...data,reason:busy ? 'transcribing' : active ? 'recording' : mode !== 'auto' ? 'monitor' :
        data.reason === 'transcribing' ? 'transcribing' : now() < soundUntil ? 'live' : 'ready'};
    meter.receive(shown);
    status(shown);
    if (mode === 'auto' && !busy && strong()) {
      if (!ducked) duck(.316);
      ducked = true;
      win.clearTimeout(release);
      release = win.setTimeout(()=>{ducked = false; duck(1);},380);
    }
    update();
  }
  function browserMeter(stream) {
    track = stream.getAudioTracks?.()[0] ?? stream.getTracks()[0];
    const issue = reason => feed({state:'paused',level:0,reason});
    track.onended = () => { cancel(); issue('unavailable'); };
    track.onmute = () => issue('muted');
    if (!win.AudioContext) return issue('unavailable');
    const ctx = context = new win.AudioContext();
    const analyser = ctx.createAnalyser(), samples = new Float32Array(1024);
    analyser.fftSize = samples.length;
    ctx.createMediaStreamSource(stream).connect(analyser);
    if (ctx.state === 'suspended') ctx.resume().catch(()=>{ if (context === ctx) issue('suspended'); });
    let previous = -Infinity;
    function sample(ts) {
      if (ctx !== context || destroyed) return;
      monitor = win.requestAnimationFrame(sample);
      if (ts - previous < 15) return;
      previous = ts;
      if (track.muted || track.enabled === false) return issue('muted');
      if (ctx.state !== 'running') return issue('suspended');
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const x of samples) sum += x*x;
      const rms = Math.sqrt(sum / samples.length);
      if (!rms) {
        noSignal ??= ts;
        if (ts - noSignal > 2200) return issue('silent');
      } else noSignal = null;
      const level = signalLevel(rms);
      feed({state:level ? 'live':'ready', level, foreground:rms >= .038});
    }
    monitor = win.requestAnimationFrame(sample);
  }
  function stopStream() {
    generation++;
    if (track) track.onended = track.onmute = null;
    track = noSignal = null;
    micStream?.getTracks().forEach(t=>t.stop());
    micStream = null;
    context?.close().catch(()=>{});
    context = null;
    win.cancelAnimationFrame?.(monitor);
    if (recorder) {
      recorder.onstop = null;
      if (recorder.state !== 'inactive') recorder.stop();
      recorder = null;
    }
  }
  async function browserStart(take) {
    const id = ++generation;
    try {
      if (!win.MediaRecorder || !win.navigator.mediaDevices?.getUserMedia) throw Error();
      if (!micStream) {
        const stream = await win.navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true}});
        if (id !== generation || destroyed || !enabled || (take && active !== take)) {
          stream.getTracks().forEach(t=>t.stop()); return;
        }
        micStream = stream;
        browserMeter(stream);
      }
      const chunks = [];
      const rec = recorder = new win.MediaRecorder(micStream,{audioBitsPerSecond:64000});
      rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
      rec.onstop = () => rec.finish?.(new win.Blob(chunks));
      rec.start(1000);
      if (take) take.start = now();
      else {
        startAuto = now();
        win.clearTimeout(ceiling);
        // Expiry never submits a note. Only Apply now or a completed watch does.
        ceiling = win.setTimeout(()=>{
          if (rec !== recorder || !enabled || mode !== 'auto') return;
          rec.onstop = null;
          rec.stop();
          recorder = null;
          browserStart().then(()=>{ if (recorder) line('New 3-minute window. Tap Apply now to keep a note.'); });
        },179000);
        line(quiet());
      }
    } catch (error) {
      if (destroyed || id !== generation) return;
      cancel();
      feed({state:'paused',level:0,reason:error.name === 'NotAllowedError' ? 'denied' : 'unavailable'});
    }
  }
  function cancel() {
    active = null;
    revision++;
    message = interim = '';
    lastMic = null;
    soundUntil = 0;
    ducked = false;
    win.clearTimeout(expiry);
    meter.receive({state:'off',level:0});
    if (!desktop) status({state:'off',level:0});
    win.clearInterval(ticker); win.clearTimeout(ceiling); win.clearTimeout(release);
    stopStream(); duck(1); paint();
  }
  function modeTo(next, explicit = true) {
    if (!modes.includes(next) || destroyed) return;
    cancel();
    mode = next;
    if (explicit) pref.set('voice_mode',next);
    onMode(mode);
    if (mode === 'off' || !desktop) status({state:'off',level:0});
    if (mode === 'auto' && !desktop && enabled && explicit) browserStart();
    paint();
  }
  function begin(kind, pointer) {
    if (active || !enabled || busy || destroyed) return;
    modeTo(kind);
    const take = active = {mode:kind,start:now(),pointer};
    duck(.15849);
    paint();
    ticker = win.setInterval(update,100);
    ceiling = win.setTimeout(()=>finish(),180000);
    if (!desktop) browserStart(take);
  }
  async function submit(take, end) {
    if (busy || end <= take.start) { if (!desktop) stopStream(); return; }
    busy = true; revision++; interim = message = ''; paint();
    const body = { projectId,sessionId,mode:take.mode,startWallMs:take.mode==='auto'?take.start:Math.max(take.start,end-180000),endWallMs:end };
    try {
      if (!desktop) {
        const rec = recorder;
        if (!rec) { generation++; throw Error('Allow microphone access first, then try again.'); }
        recorder = null;
        const blob = await new Promise(resolve => { rec.finish = resolve; rec.stop(); });
        if (mode !== 'auto') {
          stopStream();
          meter.receive({state:'off',level:0});
          status({state:'off',level:0});
        }
        if (!blob.size || destroyed || !enabled || mode === 'off') return;
        const encoded = await new Promise((resolve,reject)=>{
          const reader = new win.FileReader();
          reader.onload = () => resolve(reader.result.split(',')[1]);
          reader.onerror = reject; reader.readAsDataURL(blob);
        });
        body.audio = encoded;
        if (mode === 'auto' && enabled && !destroyed) browserStart();
      }
      if (destroyed || !enabled || mode === 'off') return;
      const response = await send(desktop ? 'voice/slice':'voice/upload',body);
      result(response);
    } catch(e) { notice(e.message || 'Couldn’t hear that. Try again.'); }
    finally { busy = false; update(); }
  }
  function result(response) {
    if (!response || destroyed || !enabled || mode === 'off') return;
    if (response.reason === 'playback') return notice('Sounds like the video. Check the recording.');
    if (response.reason === 'capture_unavailable') return notice('Mic unavailable. Type your note.');
    if (response.reason === 'empty' || response.reason === 'nothing_to_change') return notice('No clear words came through.');
    if (response.transcript) notice('Heard · ' + response.transcript);
    if (response.recorded && !response.pending && response.itemCount) {
      const heard = message?.replace(/^Heard · /,'');
      notice('Note saved' + (heard && !heard.startsWith('Note saved') ? ' · ' + heard : ''));
    } else if (response.pending && !response.transcript && !message) notice('Reading your notes…');
  }
  function finish(e) {
    if (!active || (e && active.pointer !== e.pointerId)) return;
    const take = active;
    active = null;
    win.clearInterval(ticker); win.clearTimeout(ceiling);
    duck(1); paint();
    return submit(take,now());
  }
  function submitAuto(automatic=false) {
    if (!enabled || mode !== 'auto' || busy) return;
    if (desktop) {
      busy = true; revision++; interim = message = ''; paint();
      return Promise.resolve(apply()).then(result).finally(()=>{ busy = false; update(); });
    }
    if (recorder) return submit({start:startAuto,mode:'auto'},now());
    if(automatic===true)return notice('No recording. Tap Auto to allow the mic.');
    return browserStart();
  }
  hold.onpointerdown = e => {
    if (e.button > 0 || active) return;
    e.preventDefault(); hold.setPointerCapture?.(e.pointerId); begin('hold',e.pointerId);
  };
  for (const evt of ['pointerup','pointercancel','lostpointercapture']) hold.addEventListener(evt,finish);
  hold.oncontextmenu = e=>e.preventDefault();
  click.onclick = () => active?.mode === 'click' ? finish() : begin('click');
  find('[data-talk=auto]').onclick = () => {
    if (context?.state === 'suspended') return context.resume().catch(()=>update());
    if (mode !== 'auto' || (!desktop && !recorder)) modeTo('auto');
  };
  find('[data-talk=off]').onclick = () => modeTo('off');
  find('[data-apply]').onclick = submitAuto;
  function show(value) {
    enabled = !!value;
    if (!enabled) return cancel();
    if (mode === 'auto' && !desktop && !recorder && win.navigator.permissions) {
      win.navigator.permissions.query({name:'microphone'}).then(p=>{
        if (p.state === 'denied' && enabled && mode === 'auto' && !recorder) feed({state:'paused',level:0,reason:'denied'});
        if (p.state === 'granted' && enabled && !destroyed && mode === 'auto' && !recorder) browserStart();
      }).catch(()=>{});
    }
    paint();
  }
  modeTo(mode,false);
  return { show, feed, modeTo, submitAuto,
    pastEnd(){win.clearTimeout(ceiling);},
    discard(){
      if(mode!=='auto')return;
      revision++;interim=message='';
      if(!desktop){stopStream();if(enabled)browserStart();}
      notice('Recording deleted.');
    },
    mode:()=>mode, foreground:strong,
    preview:()=> desktop && listening() && lastMic && ['ready','live'].includes(lastMic.state) ? revision : null,
    interim(text, rev) {
      if (!listening() || revision !== rev || warning()) return;
      interim = text || '';
      update();
    },
    transcript(text) { if (text && !active && enabled) notice('Heard · ' + text); },
    result,
    destroy() { destroyed = true; enabled = false; cancel(); meter.destroy(); } };
}
