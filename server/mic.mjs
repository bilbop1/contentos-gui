import { signalLevel } from '../studio/mic.mjs';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const off = { state: 'off', level: 0 };
const paused = { state: 'paused', level: 0 };

// Publish only a coarse input level and a small, closed set of states. A peak
// alone says nothing about whether a transcript has actually been delivered.
export function micStatus(sample, now = Date.now()) {
  const age = now - sample?.at * 1000;
  if (!Number.isFinite(sample?.at) || age < -500 || age >= 1800 ||
      !['ready', 'captured', 'transcribing', 'failed'].includes(sample.ring)) return paused;
  if (sample.muted === true) return { ...paused, reason: 'muted' };
  if (sample.parakeet !== true) return { ...paused, reason: 'offline' };
  if (sample.ring === 'failed') return { ...paused, reason: 'failed' };
  if (sample.muted !== false || !Number.isFinite(sample.peak) || sample.peak < 0 || sample.peak > 1) return paused;
  const level = signalLevel(sample.peak);
  const working = sample.ring === 'transcribing';
  return { state: level || working ? 'live' : 'ready', level,
    ...(level && sample.peak < .117 ? { foreground:false } : {}),
    ...(working || (!level && sample.ring === 'captured') ? { reason: sample.ring } : {}) };
}

// One short-lived helper for all open tabs. No invocation of the capture
// command, request file, transcript, cursor, or extra microphone stream.
export function micFeed(config, { launch = spawn, now = Date.now } = {}) {
  const file = config.editCapture;
  if (!file || basename(file) !== 'yap_edit_capture.py' || !existsSync(file))
    return { get: async () => off, subscribe(emit) { emit(off); return () => {}; }, close() {} };

  const listeners = new Set();
  let child, sample, timer, lastRead = 0, started, retryAt = 0, delay = 2000;
  let previous = '', emitted = 0, silentSince;
  function current() {
    const status = micStatus(sample, now());
    if (status.state === 'ready' && sample?.peak === 0) {
      silentSince ??= now();
      if (now() - silentSince > 2200) return { ...paused, reason:'silent' };
    } else silentSince = null;
    return status;
  }
  function update() {
    const status = current();

    const key = JSON.stringify(status);
    if (key === previous && now() - emitted < 500 && !status.level) return;
    previous = key;
    emitted = now();
    for (const receive of listeners) receive(status);
  }
  function stop() {
    const old = child;
    child = sample = null;
    old?.stdin.end();
    if (old) {
      const kill = setTimeout(() => old.kill(), 1500);
      kill.unref();
      old.once('close', () => clearTimeout(kill));
    }
  }
  function check() {
    if (!listeners.size && now() - lastRead >= 3000) {
      clearInterval(timer);
      timer = null;
      return stop();
    }
    if (child && now() - started > 6000) {
      stop();
      retryAt = now() + delay;
      delay = Math.min(delay * 2, 60000);
    }
    if (!child && now() >= retryAt) {
      started = now();
      const proc = child = launch(config.tools.python, ['-B', '-u', fileURLToPath(new URL('./mic_meter.py', import.meta.url)), dirname(file)],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      proc.stdin.on('error', () => {});
      proc.on('error', () => {}); // A failed spawn also closes below.
      proc.once('close', () => {
        if (proc !== child) return;
        child = sample = null;
        retryAt = now() + delay;
        delay = Math.min(delay * 2, 60000);
        update();
      });
      createInterface({ input: proc.stdout }).on('line', (line) => {
        if (proc !== child) return;
        try {
          sample = JSON.parse(line);
          started = now();
          delay = 2000;
        } catch { sample = null; }
        update();
      });
    }
    if (!sample || now() - started >= 1000) update();
  }
  function start() {
    if (timer) return;
    timer = setInterval(check, 400);
    timer.unref();
    check();
  }
  function subscribe(receive) {
    listeners.add(receive);
    receive(current());
    start();
    return () => listeners.delete(receive);
  }
  async function get() {
    lastRead = now();
    start();
    if (!sample && child) await new Promise((resolve) => {
      const done = () => { clearTimeout(timeout); listeners.delete(ready); resolve(); };
      const ready = () => { if (sample || !child) done(); };
      const timeout = setTimeout(done, 3200);
      listeners.add(ready);
    });
    return current();
  }
  function close() {
    clearInterval(timer);
    listeners.clear();
    stop();
  }
  return { get, subscribe, close, current };
}
