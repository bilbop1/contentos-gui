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
export function createVoiceTransport({ api, refresh = async () => {}, hash = null, win = globalThis.window, fetchImpl = globalThis.fetch } = {}) {
  const safeRefresh = () => Promise.resolve(refresh?.()).catch(() => {});
  return {
    beacon(blob, meta) {
      const qs = new URLSearchParams({
        projectId: meta.projectId,
        sessionId: meta.sessionId,
        mode: meta.mode || 'auto',
        startWallMs: String(meta.startWallMs),
        endWallMs: String(meta.endWallMs),
        ...(meta.clientCaptureId ? { clientCaptureId: meta.clientCaptureId } : {}),
        ...(meta.partial ? { partial: '1' } : {}),
        ...(hash ? { hash } : {}),
      });
      const url = '/api/edit/voice/upload?' + qs.toString();
      const mime = blob.type && blob.type.startsWith('audio/') ? blob.type : 'audio/webm';
      const BlobCtor = win?.Blob ?? globalThis.Blob;
      const typed = blob.type === mime ? blob : new BlobCtor([blob], { type: mime });
      if (win?.navigator?.sendBeacon && typed.size <= 60 * 1024 && win.navigator.sendBeacon(url, typed)) {
        return true;
      }
      return fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': mime },
        body: typed,
        ...(typed.size <= 60 * 1024 ? { keepalive: true } : {}),
      }).then(async (r) => {
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.error || `Upload failed (${r.status})`);
        if (data.reason === 'playback' || data.saved) await safeRefresh();
        return data;
      });
    },
    async send(path, body, opts) {
      const payload = JSON.stringify({ ...body, hash });
      const init = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        ...(opts?.keepalive && payload.length <= 60 * 1024 ? { keepalive: true } : {}),
      };
      const r = await api('edit/' + path, init);
      if (r.reason === 'playback' || r.saved) await safeRefresh();
      return r;
    },
  };
}
export function createDock({ root, desktop, projectId, sessionId, duck, send, beacon = null, apply, status, now = Date.now, onMode, transcriber = null, onSavedCapture = null }) {
  const find = css => root.querySelector(css);
  const ribbon = find('[data-transcript]'), hold = find('[data-talk=hold]'), click = find('[data-talk=click]');
  const win = root.ownerDocument.defaultView;
  const applyButton = find('[data-apply]');
  const maxWindowMs = desktop ? 180000 : 900000;
  let mode = storedMode(desktop), active, inflight = 0, destroyed = false, enabled = false;
  let release, ticker, ceiling, lastMic, monitor, micStream, context, currentRec = null, startAuto, generation = 0;
  let message, expiry, noSignal, track, soundUntil = 0, interim = '', revision = 0, ducked = false, captureSeq = 0;
  const pendingFlushes = new Set();
  const pendingRetries = new Map();
  const hasActiveRecorder = (s) => !!s && !s.dispatched && (s.chunks.length > 0 || !s.stopped || s.rec.state !== 'inactive');
  const blobSizeOf = (chunks) => chunks.reduce((sum, c) => sum + (c?.size || 0), 0);
  const newCaptureId = () => {
    try {
      const id = win.crypto?.randomUUID?.();
      if (id && /^[A-Za-z0-9_-]{8,64}$/.test(id)) return id;
    } catch {}
    return 'cap_' + now().toString(36) + '_' + Math.random().toString(36).slice(2, 12) + '_' + (++captureSeq).toString(36);
  };
  const meter = micMeter(win, () => feed({state:'paused',level:0}));
  meter.mount(root);
  const busy = () => inflight > 0;
  const line = text => {
    if (!destroyed && ribbon.textContent !== text) { ribbon.textContent = text; ribbon.title = text; }
  };
  const warning = () => lastMic?.state === 'paused' ? ({
    muted:'Mic muted', offline:'Transcriber offline', denied:'Mic blocked. Allow access in your browser.',
    suspended:'Mic paused. Tap Auto to resume.', silent:'No mic signal. Check your input.',
    failed:'Last recording didn’t transcribe', unavailable:'Mic unavailable. Check your input.',
  }[lastMic.reason] || 'Mic paused') : null;
  const listening = () => enabled && !destroyed && !busy() && (mode === 'auto' || !!active);
  const transcriberOffline = () => !desktop && transcriber && transcriber.ready === false;
  function quiet() {
    if (mode === 'off') return 'Voice off';
    if (warning()) return warning();
    if (interim) return 'Hearing · ' + interim.slice(-70);
    if (message) return message;
    if (busy()) return transcriberOffline() ? 'Saving audio…' : 'Transcribing…';
    if (pendingRetries.size) return 'Recording held here · waiting to retry upload';
    if (active) {
      const age = (now()-active.start)/1000;
      const cue = !desktop && !currentRec ? 'Waiting for mic' : active.mode === 'hold' ? 'Release to finish' : 'Click to finish';
      const limitSec = maxWindowMs / 1000;
      const warnAt = limitSec - 15;
      return cue + ' · ' + age.toFixed(1) + 's' + (age >= warnAt ? ' · Stops at ' + Math.round(limitSec / 60) + ' minutes' : '');
    }
    if (mode === 'hold') return transcriberOffline() ? 'Hold to save an audio note (voice-to-text not installed)' : 'Hold while you talk';
    if (mode === 'click') return transcriberOffline() ? 'Click to save an audio note (voice-to-text not installed)' : 'Click once to start';
    if (!desktop && !currentRec) return transcriberOffline() ? 'Tap Auto to record raw audio (voice-to-text not installed)' : 'Tap Auto to allow the mic';
    if (!lastMic || lastMic.state === 'off') return 'Checking mic…';
    if (lastMic.reason === 'transcribing') return 'Transcribing…';
    if (transcriberOffline()) return 'Recording audio only · voice-to-text not installed yet';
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
    const disabled = (desktop && busy()) || lastMic?.reason === 'denied';
    if (applyButton.disabled !== disabled) applyButton.disabled = disabled;
  }
  const paint = () => {
    if (destroyed) return;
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
      {...data,reason:busy() ? 'transcribing' : active ? 'recording' : mode !== 'auto' ? 'monitor' :
        data.reason === 'transcribing' ? 'transcribing' : now() < soundUntil ? 'live' : 'ready'};
    meter.receive(shown);
    status(shown);
    if (mode === 'auto' && !busy() && strong()) {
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
  function stopStream({ discardRecorder = true } = {}) {
    generation++;
    if (track) track.onended = track.onmute = null;
    track = noSignal = null;
    micStream?.getTracks().forEach(t=>t.stop());
    micStream = null;
    context?.close().catch(()=>{});
    context = null;
    win.cancelAnimationFrame?.(monitor);
    if (discardRecorder && currentRec) {
      const rec = currentRec.rec;
      currentRec.dispatched = true;
      currentRec.stopped = true;
      currentRec = null;
      rec.onstop = null;
      rec.onerror = null;
      if (rec.state !== 'inactive') rec.stop();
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
      const rec = new win.MediaRecorder(micStream,{audioBitsPerSecond:64000});
      const session = {
        rec,
        chunks,
        clientCaptureId: newCaptureId(),
        start: take ? take.start : now(),
        mode: take ? take.mode : 'auto',
        dispatched: false,
        stopped: false,
        confirmedChunkCount: 0,
        confirmedByteCount: 0,
        confirmedFinal: false,
        beaconedChunkCount: 0,
        beaconedByteCount: 0,
        beaconedFinal: false,
        onFinish: null,
      };
      currentRec = session;
      rec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
      rec.onstop = () => {
        session.stopped = true;
        const type = rec.mimeType || chunks[0]?.type || 'audio/webm';
        session.onFinish?.(new win.Blob(chunks, { type }));
      };
      rec.onerror = () => {
        Promise.resolve().then(() => {
          if (!session.stopped && rec.state === 'inactive') {
            session.stopped = true;
            const type = rec.mimeType || chunks[0]?.type || 'audio/webm';
            session.onFinish?.(new win.Blob(chunks, { type }));
          }
        });
      };
      rec.start(1000);
      if (take) {
        take.start = now();
        session.start = take.start;
      } else {
        startAuto = session.start;
        win.clearTimeout(ceiling);
        // Never silently discard audio at 3 minutes. Checkpoint to disk only at the 15-minute ceiling.
        ceiling = win.setTimeout(()=>{
          if (currentRec !== session || !enabled || mode !== 'auto') return;
          if (chunks.length) submitAuto(true);
          else { startAuto = now(); session.start = startAuto; }
        }, maxWindowMs);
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
    if (!desktop && !destroyed) status({state:'off',level:0});
    win.clearInterval(ticker); win.clearTimeout(ceiling); win.clearTimeout(release);
    stopStream({ discardRecorder: true }); duck(1); paint();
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
    if (active || !enabled || (desktop && busy()) || destroyed) return;
    modeTo(kind);
    const take = active = {mode:kind,start:now(),pointer};
    duck(.15849);
    paint();
    ticker = win.setInterval(update,100);
    ceiling = win.setTimeout(()=>finish(), maxWindowMs);
    if (!desktop) browserStart(take);
  }
  async function encodeBlob(blob) {
    if (win.FileReader) {
      return await new Promise((resolve, reject) => {
        const reader = new win.FileReader();
        reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return win.btoa(bin);
  }
  async function dispatchBrowserBlob(blob, meta, { urgent = false, beforeSend = null } = {}) {
    if (!blob || !blob.size) return { ok: true, skipped: true };
    if (urgent && beacon) {
      let queued;
      try {
        queued = beacon(blob, meta);
      } catch {
        // Fall through to standard send path on synchronous throw
        queued = false;
      }
      if (queued === true) {
        beforeSend?.(true);
        return { ok: true, viaBeacon: true };
      }
      if (queued && typeof queued.then === 'function') {
        inflight++;
        if (!destroyed) { revision++; interim = message = ''; paint(); }
        try {
          const response = await queued;
          result(response);
          return { ok: true, response };
        } catch (e) {
          notice(e?.message || 'Couldn’t upload that recording. Your audio is still held here to retry.', 9000);
          return { ok: false, error: e };
        } finally {
          inflight = Math.max(0, inflight - 1);
          update();
        }
      }
    }
    if (!send) return { ok: true, skipped: true };
    inflight++;
    if (!destroyed) { revision++; interim = message = ''; paint(); }
    try {
      const encoded = await encodeBlob(blob);
      if (!encoded) return { ok: true, skipped: true };
      if (beforeSend && beforeSend(false) === false) return { ok: true, superseded: true };
      const response = await send('voice/upload', { ...meta, audio: encoded }, urgent ? { keepalive: true } : undefined);
      result(response);
      return { ok: true, response };
    } catch (e) {
      notice(e?.message || 'Couldn’t upload that recording. Your audio is still held here to retry.', 9000);
      return { ok: false, error: e };
    } finally {
      inflight = Math.max(0, inflight - 1);
      update();
    }
  }
  async function retryPendingFlushes({ keepalive = false } = {}) {
    if (desktop || !pendingRetries.size) return [];
    const entries = [...pendingRetries.values()];
    return Promise.all(entries.map((entry) => entry.retry({ keepalive })));
  }
  function flushSession(session, end, { keepGoing = false, urgent = false } = {}) {
    if (!session || session.dispatched) return Promise.resolve();
    session.dispatched = true;
    if (currentRec === session) currentRec = null;
    const rawStart = Number.isFinite(session.start) ? session.start : end - 1000;
    const start = session.mode === 'auto' ? rawStart : Math.max(rawStart, end - maxWindowMs);
    const endMs = end > start ? end : start + 1;
    const baseMeta = {
      projectId,
      sessionId,
      mode: session.mode,
      startWallMs: start,
      endWallMs: endMs,
      clientCaptureId: session.clientCaptureId,
    };
    let isUrgent = urgent;
    let urgentTriggered = false;
    let sendSeq = 0;
    let lastUpload = Promise.resolve();
    let inFlightRetry = null;
    let resolveDone;
    const done = new Promise((resolve) => { resolveDone = resolve; });
    const buildCurrentBlob = () => {
      const type = session.rec.mimeType || session.chunks[0]?.type || 'audio/webm';
      return new win.Blob(session.chunks, { type });
    };
    const recordPendingRetry = (blob, meta, count, totalBytes) => {
      if (session.confirmedFinal && session.confirmedByteCount >= totalBytes) return;
      const entry = {
        clientCaptureId: session.clientCaptureId,
        projectId,
        bytes: totalBytes,
        blob,
        meta,
        retry({ keepalive = false } = {}) {
          if (inFlightRetry) return inFlightRetry;
          const retryBlob = buildCurrentBlob();
          const retryCount = session.chunks.length;
          const retryBytes = blobSizeOf(session.chunks);
          const retryMeta = { ...baseMeta, partial: !session.stopped };
          if (!retryBytes || (session.confirmedFinal && session.confirmedByteCount >= retryBytes)) {
            pendingRetries.delete(session.clientCaptureId);
            return Promise.resolve({ ok: true, skipped: true });
          }
          const run = dispatchBrowserBlob(retryBlob, retryMeta, { urgent: keepalive })
            .then((outcome) => {
              if (outcome?.ok && !outcome.superseded) {
                if (outcome.viaBeacon) {
                  session.beaconedChunkCount = Math.max(session.beaconedChunkCount, retryCount);
                  session.beaconedByteCount = Math.max(session.beaconedByteCount, retryBytes);
                  if (!retryMeta.partial) session.beaconedFinal = true;
                } else {
                  session.confirmedChunkCount = Math.max(session.confirmedChunkCount, retryCount);
                  session.confirmedByteCount = Math.max(session.confirmedByteCount, retryBytes);
                  if (!retryMeta.partial) session.confirmedFinal = true;
                  if (session.confirmedByteCount >= blobSizeOf(session.chunks) && (!session.stopped || session.confirmedFinal)) {
                    pendingRetries.delete(session.clientCaptureId);
                  }
                }
              } else if (outcome && !outcome.ok) {
                recordPendingRetry(retryBlob, retryMeta, retryCount, retryBytes);
              }
              update();
              return outcome;
            })
            .finally(() => {
              if (inFlightRetry === run) inFlightRetry = null;
            });
          inFlightRetry = run;
          return run;
        },
      };
      pendingRetries.set(session.clientCaptureId, entry);
      update();
    };
    const emitCurrent = ({ partial = !session.stopped } = {}) => {
      const count = session.chunks.length;
      const totalBytes = blobSizeOf(session.chunks);
      if (!count || !totalBytes) return lastUpload;
      const alreadySentBytes = Math.max(session.confirmedByteCount, session.beaconedByteCount);
      const alreadySentChunks = Math.max(session.confirmedChunkCount, session.beaconedChunkCount);
      const alreadyFinalized = partial || session.confirmedFinal || session.beaconedFinal;
      if (count <= alreadySentChunks && totalBytes <= alreadySentBytes && alreadyFinalized && !pendingRetries.has(session.clientCaptureId)) {
        return lastUpload;
      }
      const seq = ++sendSeq;
      const blob = buildCurrentBlob();
      const meta = { ...baseMeta, partial };
      lastUpload = dispatchBrowserBlob(blob, meta, {
        urgent: isUrgent,
        beforeSend: (viaBeacon) => {
          if (viaBeacon) {
            session.beaconedChunkCount = Math.max(session.beaconedChunkCount, count);
            session.beaconedByteCount = Math.max(session.beaconedByteCount, totalBytes);
            if (!partial) session.beaconedFinal = true;
            return true;
          }
          return seq === sendSeq;
        },
      }).then((outcome) => {
        if (outcome?.ok && !outcome.viaBeacon && !outcome.superseded && !outcome.skipped) {
          session.confirmedChunkCount = Math.max(session.confirmedChunkCount, count);
          session.confirmedByteCount = Math.max(session.confirmedByteCount, totalBytes);
          if (!partial) session.confirmedFinal = true;
          if (session.confirmedByteCount >= blobSizeOf(session.chunks) && (!session.stopped || session.confirmedFinal)) {
            pendingRetries.delete(session.clientCaptureId);
          }
          update();
        } else if (outcome && !outcome.ok && seq === sendSeq) {
          recordPendingRetry(blob, meta, count, totalBytes);
        }
        return outcome;
      });
      return lastUpload;
    };
    const triggerUrgentFallback = () => {
      if (urgentTriggered || session.stopped || !session.chunks.length) return;
      urgentTriggered = true;
      emitCurrent({ partial: true });
    };
    const handle = {
      promoteUrgent() {
        isUrgent = true;
        triggerUrgentFallback();
        return done;
      },
    };
    session.onFinish = () => {
      pendingFlushes.delete(handle);
      Promise.resolve(emitCurrent({ partial: false })).then(resolveDone, resolveDone);
    };
    if (!session.stopped) {
      pendingFlushes.add(handle);
      if (session.rec.state !== 'inactive') {
        try { session.rec.requestData?.(); } catch {}
        try { session.rec.stop(); } catch {
          session.stopped = true;
          session.onFinish();
        }
      }
    } else {
      session.onFinish();
    }
    if (!session.stopped && isUrgent) {
      triggerUrgentFallback();
    }
    if (keepGoing && mode === 'auto' && enabled && !destroyed && !isUrgent) {
      browserStart();
    } else if (!keepGoing || mode !== 'auto' || isUrgent) {
      stopStream({ discardRecorder: false });
      if (!destroyed) {
        meter.receive({state:'off',level:0});
        status({state:'off',level:0});
      }
    }
    return done;
  }
  async function submit(take, end, { keepGoing = true } = {}) {
    if (!desktop) {
      const session = currentRec;
      if (!session) {
        generation++;
        notice('Allow microphone access first, then try again.');
        return;
      }
      if (end <= take.start && !session.chunks.length) {
        if (!keepGoing) stopStream({ discardRecorder: true });
        return;
      }
      session.start = take.start;
      session.mode = take.mode;
      return flushSession(session, end, { keepGoing, urgent: false });
    }
    if (busy() || end <= take.start) return;
    inflight++; revision++; interim = message = ''; paint();
    const body = { projectId,sessionId,mode:take.mode,startWallMs:take.mode==='auto'?take.start:Math.max(take.start,end-maxWindowMs),endWallMs:end };
    try {
      if (destroyed || mode === 'off') return;
      const response = await send('voice/slice',body);
      result(response);
    } catch(e) { notice(e.message || 'Couldn’t hear that. Try again.'); }
    finally { inflight = Math.max(0, inflight - 1); update(); }
  }
  function result(response) {
    if (!response || destroyed || mode === 'off') return;
    if (response.saved && response.captureId) {
      onSavedCapture?.(response);
      if (response.status === 'failed' || response.reason === 'transcribe_failed' || response.reason === 'session_expired' || response.reason === 'window_expired') {
        return notice(response.error || 'Audio saved on this computer. Retry or download it below.', 9000);
      }
    }
    if (!enabled) return;
    if (response.reason === 'playback') return notice('Sounds like the video. Check the recording.');
    if (response.reason === 'capture_unavailable') return notice('Mic unavailable. Type your note.');
    if (response.reason === 'empty' || response.reason === 'nothing_to_change') return notice(response.saved ? 'Audio saved. No clear words came through.' : 'No clear words came through.');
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
    if (!enabled || mode !== 'auto') return;
    if (desktop) {
      if (busy()) return;
      inflight++; revision++; interim = message = ''; paint();
      return Promise.resolve(apply()).then(result).finally(()=>{ inflight = Math.max(0, inflight - 1); update(); });
    }
    if (currentRec) return submit({start:currentRec.start ?? startAuto,mode:'auto'},now());
    if(automatic===true)return notice('No recording. Tap Auto to allow the mic.');
    return browserStart();
  }
  function flush({ keepalive = true } = {}) {
    if (desktop) return null;
    const waits = [];
    if (keepalive && pendingFlushes.size) {
      for (const h of pendingFlushes) waits.push(h.promoteUrgent());
    }
    if (pendingRetries.size) {
      waits.push(retryPendingFlushes({ keepalive }));
    }
    if (hasActiveRecorder(currentRec)) {
      const take = active ?? { start: currentRec.start ?? startAuto ?? now() - 1000, mode: currentRec.mode || 'auto' };
      active = null;
      soundUntil = 0;
      ducked = false;
      win.clearInterval(ticker); win.clearTimeout(ceiling); win.clearTimeout(release);
      duck(1);
      currentRec.start = take.start;
      currentRec.mode = take.mode;
      waits.push(flushSession(currentRec, now(), { keepGoing: false, urgent: keepalive }));
    }
    if (!waits.length) return null;
    return waits.length === 1 ? waits[0] : Promise.all(waits);
  }
  const onPageHide = () => { Promise.resolve(flush({ keepalive: true })).catch(() => {}); };
  const onOnline = () => { if (!destroyed && pendingRetries.size) retryPendingFlushes({ keepalive: false }).catch(() => {}); };
  win.addEventListener?.('pagehide', onPageHide);
  win.addEventListener?.('online', onOnline);
  hold.onpointerdown = e => {
    if (e.button > 0 || active) return;
    e.preventDefault(); hold.setPointerCapture?.(e.pointerId); begin('hold',e.pointerId);
  };
  for (const evt of ['pointerup','pointercancel','lostpointercapture']) hold.addEventListener(evt,finish);
  hold.oncontextmenu = e=>e.preventDefault();
  click.onclick = () => active?.mode === 'click' ? finish() : begin('click');
  find('[data-talk=auto]').onclick = () => {
    if (context?.state === 'suspended') return context.resume().catch(()=>update());
    if (mode !== 'auto' || (!desktop && !currentRec)) modeTo('auto');
  };
  find('[data-talk=off]').onclick = () => modeTo('off');
  find('[data-apply]').onclick = submitAuto;
  function show(value) {
    enabled = !!value;
    if (!enabled) {
      if (!desktop && hasActiveRecorder(currentRec)) {
        const take = active ?? { start: currentRec.start ?? startAuto ?? now() - 1000, mode: currentRec.mode || 'auto' };
        active = null;
        soundUntil = 0;
        ducked = false;
        win.clearInterval(ticker); win.clearTimeout(ceiling); win.clearTimeout(release);
        duck(1);
        currentRec.start = take.start;
        currentRec.mode = take.mode;
        return flushSession(currentRec, now(), { keepGoing: false, urgent: false });
      }
      return cancel();
    }
    if (mode === 'auto' && !desktop && !currentRec && win.navigator.permissions) {
      win.navigator.permissions.query({name:'microphone'}).then(p=>{
        if (p.state === 'denied' && enabled && mode === 'auto' && !currentRec) feed({state:'paused',level:0,reason:'denied'});
        if (p.state === 'granted' && enabled && !destroyed && mode === 'auto' && !currentRec) browserStart();
      }).catch(()=>{});
    }
    paint();
  }
  modeTo(mode,false);
  return { show, feed, modeTo, submitAuto, flush, retryPendingFlushes,
    pendingRetries: () => [...pendingRetries.values()].map(({ clientCaptureId, projectId: pid, bytes, blob, meta }) => ({ clientCaptureId, projectId: pid, bytes, blob, meta })),
    hasPendingAudio: () => !!active || pendingFlushes.size > 0 || pendingRetries.size > 0 || (!desktop && hasActiveRecorder(currentRec)),
    pastEnd(){win.clearTimeout(ceiling);},
    discard(){
      if(mode!=='auto')return;
      revision++;interim=message='';
      if(!desktop){stopStream({ discardRecorder: true });if(enabled)browserStart();}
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
    destroy() {
      win.removeEventListener?.('pagehide', onPageHide);
      win.removeEventListener?.('online', onOnline);
      Promise.resolve(flush({ keepalive: true })).catch(() => {});
      destroyed = true;
      enabled = false;
      cancel();
      meter.destroy();
    } };
}
