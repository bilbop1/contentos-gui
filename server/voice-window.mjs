import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { requireValue as check } from './model.mjs';
import { which } from './harness.mjs';

export const MAX_UPLOAD_BYTES = 64 * 1024 * 1024;
export const MAX_BASE64_CHARS = Math.ceil(MAX_UPLOAD_BYTES / 3) * 4 + 4;
export const BROWSER_WINDOW_MS = 15 * 60 * 1000;
const SCRIPT_PATH = fileURLToPath(new URL('./voice_window.py', import.meta.url));
const PROBE_CODE =
  'import json, os, sys; os.environ["HF_HUB_OFFLINE"]="1"; ' +
  'out={"python":True,"fasterWhisper":False,"modelCached":False}; ' +
  'import importlib.util\n' +
  'if importlib.util.find_spec("faster_whisper"):\n' +
  '  out["fasterWhisper"]=True\n' +
  '  try:\n' +
  '    from faster_whisper.utils import download_model\n' +
  '    download_model("base.en", local_files_only=True)\n' +
  '    out["modelCached"]=True\n' +
  '  except Exception:\n' +
  '    pass\n' +
  'print(json.dumps(out))';

const probeCache = new Map();

export function detectAudioFormat(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12) return null;
  if (bytes.subarray(0, 4).toString('hex') === '1a45dfa3') return { ext: '.webm', mime: 'audio/webm' };
  if (bytes.subarray(4, 8).toString('ascii') === 'ftyp') return { ext: '.m4a', mime: 'audio/mp4' };
  if (bytes.subarray(0, 4).toString('ascii') === 'OggS') return { ext: '.ogg', mime: 'audio/ogg' };
  if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WAVE')
    return { ext: '.wav', mime: 'audio/wav' };
  return null;
}

const isStoreStub = (file) => typeof file === 'string' && /[\\/]windowsapps[\\/]python[\d.]*\.exe$/i.test(file);

function runProbe(cmd, args, { timeout = 5000, env = process.env } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout, maxBuffer: 1 << 18, env }, (err, stdout, stderr) => {
      resolve({ err, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
    });
  });
}

export async function resolvePython(configured = 'python', { env = process.env, platform = process.platform } = {}) {
  const custom = configured && configured !== 'python';
  const candidates = custom ? [configured] : ['python', 'python3'];
  for (const name of candidates) {
    const resolved = existsSync(name) ? name : which(name, env, platform);
    if (resolved && isStoreStub(resolved)) continue;
    const cmd = resolved || name;
    const r = await runProbe(cmd, ['-B', '-c', 'import sys; print(sys.version_info[0])'], { timeout: 4000, env });
    if (!r.err && r.stdout.trim() === '3') return cmd;
  }
  return null;
}

export async function probeTranscriber(config = {}, { fresh = false, env = process.env } = {}) {
  if (config.editCapture && existsSync(config.editCapture)) {
    return { ready: true, mode: 'desktop', reason: null, installHint: null };
  }
  const pyCfg = config.tools?.python || 'python';
  const cacheKey = pyCfg + '|' + (env.PATH ?? env.Path ?? '');
  const hit = probeCache.get(cacheKey);
  if (!fresh && hit && Date.now() - hit.at < 60000) return hit.value;

  const py = await resolvePython(pyCfg, { env });
  let value;
  if (!py) {
    value = {
      ready: false,
      mode: 'browser',
      reason: 'python_missing',
      installHint: 'Install Python 3.10+, then run: pip install -r requirements.txt',
    };
  } else {
    const r = await runProbe(py, ['-B', '-c', PROBE_CODE], {
      timeout: 8000,
      env: { ...env, HF_HUB_OFFLINE: '1' },
    });
    let info = null;
    try {
      info = !r.err ? JSON.parse(r.stdout.trim()) : null;
    } catch {}
    if (!info?.fasterWhisper) {
      value = {
        ready: false,
        mode: 'browser',
        reason: 'faster_whisper_missing',
        installHint: 'Run: pip install -r requirements.txt',
      };
    } else if (!info.modelCached) {
      value = {
        ready: false,
        mode: 'browser',
        reason: 'model_not_cached',
        installHint: 'Download the offline voice model once from setup, then click Retry to turn saved audio into notes.',
      };
    } else {
      value = { ready: true, mode: 'browser', reason: null, installHint: null };
    }
  }
  probeCache.set(cacheKey, { at: Date.now(), value });
  return value;
}

export function clearTranscriberCache() {
  probeCache.clear();
}

export const VOICE_ERRORS = Object.freeze({
  missing_python:
    'Python is not available on this computer. Your audio is saved — install Python and faster-whisper, then click Retry.',
  missing_faster_whisper:
    'Voice-to-text is not installed yet. Your audio is saved — install faster-whisper, then click Retry.',
  missing_model:
    'The offline voice model is not cached yet. Your audio is saved — download the model once, then click Retry.',
  decode_failed: 'Could not decode that audio format. Your audio is saved so you can download it.',
  timeout: 'Transcription timed out. Your audio is saved — click Retry to try again.',
  transcription_failed: 'Could not transcribe this recording. Your audio is saved — click Retry or download it.',
});

export function classifyError(err, stderr = '') {
  const raw = String(stderr || err?.message || '').replace(/\s+/g, ' ').trim();
  if (Object.hasOwn(VOICE_ERRORS, raw)) return raw;
  if (err?.code === 'ENOENT' || /\bmissing_python\b|not recognized|no such file/i.test(raw)) return 'missing_python';
  if (err?.killed || /\btimeout\b|timed out|ETIMEDOUT/i.test(raw)) return 'timeout';
  if (/\bmissing_faster_whisper\b|ModuleNotFoundError.*faster_whisper|No module named ['"]?faster_whisper/i.test(raw))
    return 'missing_faster_whisper';
  if (
    /\bmissing_model\b|LocalEntryNotFoundError|HF_HUB_OFFLINE|local_files_only|Cannot find the requested files/i.test(
      raw,
    )
  )
    return 'missing_model';
  if (/\bdecode_failed\b|av\.error|Invalid data found|decode/i.test(raw)) return 'decode_failed';
  return 'transcription_failed';
}

export function redactError(err, stderr = '') {
  return VOICE_ERRORS[classifyError(err, stderr)];
}

export async function transcribeAudio({ startWallMs, endWallMs, mode, projectId, bytes, browser, config, capture }) {
  if (capture) {
    try {
      const got = await capture({ startWallMs, endWallMs, mode, projectId, bytes });
      if (got && got.windowStartMs === startWallMs && got.windowEndMs === endWallMs) {
        const segments = (got.segments || []).filter(
          (s) => s.startWallMs >= startWallMs && s.startWallMs < endWallMs && s.endWallMs <= endWallMs &&
            s.endWallMs >= s.startWallMs && typeof s.text === 'string' && s.text.trim(),
        );
        return { ok: true, windowStartMs: startWallMs, windowEndMs: endWallMs, segments, text: segments.map((s) => s.text).join(' ') };
      }
      return { ok: false, error: 'Could not transcribe this recording. Your audio is saved — click Retry or download it.' };
    } catch (err) {
      const code = classifyError(err);
      return { ok: false, code, error: VOICE_ERRORS[code] };
    }
  }
  const pyCfg = config?.tools?.python || 'python';
  const py = await resolvePython(pyCfg);
  if (!py) {
    return { ok: false, code: 'missing_python', error: VOICE_ERRORS.missing_python };
  }
  const env = { ...process.env };
  if (Number.isInteger(config?.tools?.whisperThreads)) {
    env.CONTENTOS_WHISPER_THREADS = String(config.tools.whisperThreads);
  }
  return await new Promise((resolve) => {
    const child = execFile(
      py,
      ['-B', SCRIPT_PATH, browser ? 'browser' : config.editCapture, String(startWallMs), String(endWallMs)],
      { windowsHide: true, timeout: browser ? 180000 : 95000, maxBuffer: 1 << 20, env },
      (err, out, stderr) => {
        if (!err) {
          try {
            const got = JSON.parse(out);
            if (got && got.windowStartMs === startWallMs && got.windowEndMs === endWallMs) {
              const segments = (got.segments || []).filter(
                (s) => s.startWallMs >= startWallMs && s.startWallMs < endWallMs && s.endWallMs <= endWallMs &&
                  s.endWallMs >= s.startWallMs && typeof s.text === 'string' && s.text.trim(),
              );
              return resolve({ ok: true, windowStartMs: startWallMs, windowEndMs: endWallMs, segments, text: segments.map((s) => s.text).join(' ') });
            }
          } catch {}
        }
        const code = classifyError(err, stderr);
        resolve({ ok: false, code, error: VOICE_ERRORS[code] });
      },
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(bytes);
  });
}

export async function voiceWindow(input, browser, config, now, session, capture) {
  const { startWallMs: a, endWallMs: b, mode, projectId } = input;
  const maxMs = browser ? BROWSER_WINDOW_MS : 180000;
  check(
    ['hold', 'click', 'auto'].includes(mode) && Number.isSafeInteger(a) && Number.isSafeInteger(b) &&
      a > 0 && a < b && b - a <= maxMs && b <= now + 500 && b >= now - (browser ? 30000 : 2000),
    'That recording window expired.',
    409,
  );
  const last = session?.samples.at(-1);
  check(
    last?.visible && last.projectId === projectId && Math.abs(last.wall - b) < 5000 &&
      !session.samples.some((s) => s.wall >= a && s.wall <= b && s.projectId !== projectId),
    'Keep this episode open while you talk.',
    409,
  );
  let bytes;
  if (browser) {
    if (Buffer.isBuffer(input.bytes)) {
      check(input.bytes.length <= MAX_UPLOAD_BYTES, 'Recording too large.', 413);
      bytes = input.bytes;
    } else {
      check(typeof input.audio === 'string' && input.audio.length <= MAX_BASE64_CHARS, 'Recording too large.', 413);
      bytes = Buffer.from(input.audio, 'base64');
      check(bytes.length <= MAX_UPLOAD_BYTES, 'Recording too large.', 413);
    }
    check(bytes.length && detectAudioFormat(bytes), 'Choose a browser audio recording.', 415);
  } else check(capture || config.editCapture, 'Connect the desktop mic first.', 409);

  const got = await transcribeAudio({ startWallMs: a, endWallMs: b, mode, projectId, bytes, browser, config, capture });
  check(got.ok, got.error || 'Could not transcribe this recording. Try again or type the note.', 409);
  return { windowStartMs: a, windowEndMs: b, segments: got.segments, text: got.text };
}
