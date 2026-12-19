import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clauses, saidTime, understand } from './edit-ops.mjs';
import { REACTION_MS } from '../studio/timeline.mjs';

// The part that listens. What was said during a watch is first cleaned up by plain arithmetic
// (drop what was said before the watch, stamp each line with the playhead, group lines that
// are one breath), then handed whole to a model that thinks about it and answers with a plan.
// Code only carries the plan out. The fixed rules further down are the offline backup.

// ---------- what counts as the watch ----------
// The stretch of wall-clock time in which this video was really being watched: from the first
// report where it was playing or had been moved, to the last report. Anything said before that
// was said to someone else.
export function watchSpan(samples, ids, since = 0) {
  const rows = samples.filter((x) => ids.has(x.projectId) && x.visible && x.wall > since);
  if (!rows.length) return null;
  const first = rows.find((r, i) => r.playing || (i > 0 ? r.t !== rows[i - 1].t : r.t > 0.05)) ?? rows[0];
  return { from: first.wall - 1500, to: rows.at(-1).wall + 2000 };
}

// Segments -> kept lines stamped with the playhead, plus the lines that were dropped and why.
export function hear({ segments, span, stamp, typedAt }) {
  const kept = [],
    ignored = [];
  for (const s of segments) {
    if (span && s.spoken && s.end < span.from) ignored.push({ text: s.text, reason: 'before_watching' });
    else if (span && s.spoken && s.start > span.to) ignored.push({ text: s.text, reason: 'after_watching' });
    else {
      // A spoken line is about what was on screen a beat before it started. A typed one is about now.
      const at = s.spoken ? stamp(s.start - REACTION_MS) : typedAt();
      kept.push({ n: kept.length + 1, text: s.text, start: s.start, end: s.end, t: at?.t ?? 0, shotId: at?.shotId ?? null, exact: !!at?.exact, spoken: s.spoken });
    }
  }
  return { kept, ignored };
}

// Lines said close together about the same spot are one thought: within 2.5 s of video of where
// the thought started, with no more than a 4 s pause.
export function cluster(lines, { videoSec = 2.5, pauseMs = 4000 } = {}) {
  const groups = [];
  for (const line of lines) {
    const g = groups.at(-1);
    if (g && Math.abs(line.t - g.lines[0].t) <= videoSec && line.start - g.lines.at(-1).end <= pauseMs) g.lines.push(line);
    else groups.push({ lines: [line] });
  }
  return groups.map((g, i) => ({ g: i + 1, lines: g.lines, t: spot(g.lines), text: g.lines.map((l) => l.text).join(' ') }));
}
// The one moment a thought is about: where most of its words were said.
export function spot(lines) {
  const weight = new Map();
  for (const l of lines) {
    const key = [...weight.keys()].find((k) => Math.abs(k - l.t) <= 0.05) ?? l.t;
    weight.set(key, (weight.get(key) ?? 0) + l.text.length);
  }
  return [...weight].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? 0;
}

// ---------- the offline backup: fixed rules ----------
// Crisp requests become edits. Everything else in a thought that reads like feedback is kept
// together, word for word, as one note for a person to act on.
export function planByRules(groups) {
  const notes = [];
  for (const g of groups) {
    let talk = null;
    for (const line of g.lines) {
      const parts = clauses(line.text);
      for (const part of parts) {
        const note = understand(part);
        if (!note) continue;
        if (note.op === 'talk') {
          talk ??= { lines: g.lines.map((l) => l.n), at: g.t, raw: g.text, title: null, ops: [], talk: [], lead: '' };
          talk.talk.push(part);
          if (!notes.includes(talk)) notes.push(talk);
        } else notes.push({ lines: [line.n], at: note.at ?? line.t, raw: parts.length === 1 ? line.text : part, title: null, ops: [{ ...note, atSec: note.at ?? line.t }], lead: '' });
      }
    }
  }
  return notes;
}

// ---------- the model ----------
const NULLABLE = (type) => ({ type: [type, 'null'] });
export const OPS = ['trim_start', 'trim_end', 'cut', 'cut_black', 'cut_flash', 'hold_frame', 'punch_in', 'ease_zoom', 'remove_zoom', 'slide_cut', 'audio_gain', 'mute', 'fade_in', 'fade_out', 'end_card', 'caption_text', 'caption_shift', 'caption_remove'];
export const PLAN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['notes'],
  properties: {
    notes: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['lines', 'atSec', 'title', 'heard', 'ops', 'lead'],
        properties: {
          lines: { type: 'array', items: { type: 'integer' } },
          atSec: { type: 'number' },
          title: { type: 'string' },
          heard: { type: 'string' },
          ops: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['op', 'atSec', 'toSec', 'sec', 'frames', 'db', 'pct', 'text'],
              properties: { op: { type: 'string', enum: OPS }, atSec: NULLABLE('number'), toSec: NULLABLE('number'), sec: NULLABLE('number'), frames: NULLABLE('integer'), db: NULLABLE('number'), pct: NULLABLE('number'), text: NULLABLE('string') },
            },
          },
          lead: { type: 'string' },
        },
      },
    },
  },
};
export function brief({ video, lines }) {
  return [
    'You are the edit brain of a video review tool. A creator watched his video and said what is wrong, out loud, without stopping. Below is JSON with the video, its current edit, and every line he said. Each line has n, atSec (where the playhead was when he said it) and g (lines with the same g were said in one breath about one spot).',
    '',
    'Speech-to-text makes mistakes. Read for meaning and fix obvious slips from context (a nonsense word next to "cut" is probably "cut"; a mangled show name is the show name in "video").',
    '',
    'Answer with JSON only: { "notes": [ ... ] }.',
    '',
    'How to think:',
    '- One thought is ONE note, even when it runs across several lines. Never break a thought into fragments. Clearly different requests are separate notes.',
    '- Skip talk that asks for nothing.',
    '- title: one short, concrete, plain-words action (under 90 characters), written the way he would say it to an editor. Example: "Add a 0.2 s still beat before the zoom (never cut straight into motion; make it a rule)". No timestamps in the title.',
    '- heard: his words for this note with the speech-to-text slips fixed. Keep his meaning and his phrasing.',
    '- lines: the n of every line this note came from.',
    '- atSec: the moment the note is about. Use the atSec of its lines unless he names another time out loud.',
    '- ops: the post-production moves from the list below that do what he asked, with real numbers. Use [] when nothing on the list can do it.',
    '- lead: when the note needs new footage, a re-render or a re-capture, or it is a standing rule ("always", "never", "everywhere", "codify"), write one or two crisp sentences the channel lead can act on. Otherwise "".',
    '- A note can have both: fix this spot now with ops AND tell the lead to make it a rule.',
    '- Never invent an edit he did not ask for. Camera moves and captions that are part of the rendered picture cannot be changed here: those go to lead.',
    '',
    'Moves you can use in ops. Times are seconds on the video as he watched it. Fields you do not need are null.',
    '- trim_start: take sec off the start. sec null = remove the dead air at the start, measured for you.',
    '- trim_end: take sec off the end. sec null = remove the silent tail, measured for you.',
    '- cut: remove atSec to toSec, or sec seconds or frames frames starting at atSec.',
    '- cut_black: cut the black frames near atSec, found for you.',
    '- cut_flash: cut the bright flash or glitch frames near atSec, found for you.',
    '- hold_frame: freeze the picture at atSec for sec (0.1 to 1.0) while the sound keeps going. This is how to add "still time" or "a beat" before motion. It snaps to the nearest cut.',
    '- punch_in: zoom in pct percent at atSec and hold it sec seconds.',
    '- ease_zoom: ease a zoom the studio added near atSec (atSec null = all of them).',
    '- remove_zoom: remove a zoom the studio added near atSec.',
    '- slide_cut: make the cut near atSec land frames sooner (negative) or later (positive).',
    '- audio_gain: change the level by db. With atSec and sec, only that stretch. Without, the whole mix.',
    '- mute: silence sec seconds at atSec.',
    '- fade_in, fade_out: over sec seconds.',
    '- end_card: make the end card sec seconds long.',
    '- caption_text (atSec, text), caption_shift (atSec, sec: negative = sooner), caption_remove (atSec): only for captions the studio added.',
    '',
    JSON.stringify({ video, lines }, null, 1),
  ].join('\n');
}

const num = (v, lo, hi) => (Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : null);
// One of the model's moves -> the edit the timeline code knows how to carry out.
function carry(op, at) {
  const atSec = num(op.atSec, 0, 1e6) ?? at;
  const sec = num(op.sec, 0, 600),
    frames = Number.isInteger(op.frames) ? op.frames : null;
  const make = (name, args = {}, more = {}) => ({ op: name, kind: 'post', args, atSec, at: null, to: null, ...more });
  switch (op.op) {
    case 'trim_start':
      return make('trimStart', sec ? { sec } : { find: 'silence' });
    case 'trim_end':
      return make('trimEnd', sec ? { sec } : { find: 'silence' });
    case 'cut': {
      const to = num(op.toSec, 0, 1e6);
      if (to != null && to > atSec) return make('cut', {}, { at: atSec, to });
      return frames > 0 || sec ? make('cut', { frames: frames > 0 ? frames : undefined, sec: sec || undefined }) : null;
    }
    case 'cut_black':
      return make('cut', { find: 'black', frames: frames > 0 ? frames : undefined });
    case 'cut_flash':
      return make('cut', { find: 'flash', frames: frames > 0 ? frames : undefined });
    case 'hold_frame':
      return make('hold', { sec: num(op.sec, 0.03, 3) ?? 0.3 });
    case 'punch_in':
      return make('punch', { scale: 1 + (num(op.pct, 1, 200) ?? 15) / 100, holdSec: sec || 1.5 });
    case 'ease_zoom':
      return make('ease', { all: op.atSec == null, how: 'inout' });
    case 'remove_zoom':
      return make('unzoom', { all: op.atSec == null });
    case 'slide_cut':
      return frames ? make('slide', { frames }) : sec ? make('slide', { sec: op.sec }) : make('slide', { frames: -3 });
    case 'audio_gain': {
      const db = num(op.db, -30, 12);
      if (!db) return null;
      return op.atSec != null ? make('audio', { range: db, sec: sec || 2 }) : make('audio', { gain: db });
    }
    case 'mute':
      return make('audio', { range: -60, sec: sec || 1.5 });
    case 'fade_in':
      return make('audio', { fadeIn: sec || 0.5 });
    case 'fade_out':
      return make('audio', { fadeOut: sec || 1 });
    case 'end_card':
      return sec ? make('endcard', { set: sec }) : null;
    case 'caption_text':
      return typeof op.text === 'string' && op.text.trim() ? make('caption', { text: op.text.trim() }) : null;
    case 'caption_shift':
      return Number.isFinite(op.sec) && op.sec ? make('caption', { shift: op.sec }) : null;
    case 'caption_remove':
      return make('caption', { remove: true });
    default:
      return null;
  }
}
const tidy = (s, max) => String(s ?? '').replace(/[`*]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
// Checks the model's answer line by line. Anything malformed is dropped, never trusted.
export function accept(answer, lines) {
  if (!answer || !Array.isArray(answer.notes)) throw Error('The model answered in the wrong shape.');
  const known = new Map(lines.map((l) => [l.n, l]));
  const notes = [];
  for (const raw of answer.notes.slice(0, 40)) {
    if (!raw || typeof raw !== 'object') continue;
    const mine = [...new Set((Array.isArray(raw.lines) ? raw.lines : []).filter((n) => known.has(n)))].sort((a, b) => a - b).map((n) => known.get(n));
    const title = tidy(raw.title, 140);
    if (!mine.length || !title) continue;
    // The pin goes where he was looking when he said most of it, unless he named another time.
    const said = spot(mine);
    const named = Number.isFinite(raw.atSec) && mine.every((l) => Math.abs(l.t - raw.atSec) > 1) && saidTime(mine.map((l) => l.text).join(' ')).at != null;
    const at = named ? raw.atSec : said;
    const ops = (Array.isArray(raw.ops) ? raw.ops : []).slice(0, 8).map((op) => (op && typeof op === 'object' ? carry(op, at) : null)).filter(Boolean);
    const lead = tidy(raw.lead, 400);
    if (!ops.length && !lead) continue; // nothing to do and nothing to pass on
    notes.push({ lines: mine.map((l) => l.n), at, raw: mine.map((l) => l.text).join(' '), heard: tidy(raw.heard, 600), title, ops, lead });
  }
  return notes;
}

// Runs the configured model command once. The prompt goes in on standard input, the schema and
// the answer go through two scratch files, and the whole thing is killed at the time limit.
export async function askCli({ command, args = [], timeoutMs = 15000 }, prompt, outputSchema = PLAN_SCHEMA) {
  const dir = await mkdtemp(join(tmpdir(), 'edit-brain-'));
  const schema = join(dir, 'schema.json'),
    out = join(dir, 'answer.json');
  try {
    await writeFile(schema, JSON.stringify(outputSchema));
    const fill = (a) => String(a).replaceAll('{dir}', dir).replaceAll('{schema}', schema).replaceAll('{out}', out);
    const list = args.map(fill);
    // On Windows anything that is not a real program (a bare name, a .cmd shim) needs a shell to start.
    const shell = process.platform === 'win32' && !/\.(?:exe|com)$/i.test(command);
    const quote = (a) => (a === '' || /[\s"&|<>^]/.test(a) ? '"' + a.replaceAll('"', '\\"') + '"' : a);
    const child = shell ? spawn([command, ...list].map(quote).join(' '), { cwd: dir, shell: true, windowsHide: true }) : spawn(command, list, { cwd: dir, windowsHide: true });
    let stdout = '';
    child.stdout.on('data', (d) => (stdout.length < 2e6 ? (stdout += d) : null));
    child.stderr.resume();
    const done = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        // A shell wrapper needs its whole tree taken down, or the model keeps running behind it.
        if (shell && process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => {});
        else child.kill('SIGKILL');
        reject(Object.assign(Error('The model took longer than ' + Math.round(timeoutMs / 1000) + ' s.'), { busy: true }));
      }, timeoutMs);
      child.on('error', (e) => (clearTimeout(timer), reject(e)));
      child.on('close', (code) => (clearTimeout(timer), code === 0 ? resolve() : reject(Error('The model command stopped with code ' + code + '.'))));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
    await done;
    const text = await readFile(out, 'utf8').catch(() => stdout);
    const a = text.indexOf('{'),
      b = text.lastIndexOf('}');
    if (a < 0 || b <= a) throw Error('The model answered with no JSON.');
    return JSON.parse(text.slice(a, b + 1));
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}


// A short exact dialogue match needs both active playback and weak foreground
// speech. A longer script match is held for review by the editor independently.
export function dialogueGuard(text, script, { playing, lowForeground }) {
  const words = s => s.toLowerCase().replace(/['’]/g,'').match(/[\p{L}\p{N}]+/gu) ?? [];
  const line = words(text);
  return playing && lowForeground && line.length >= 4 &&
    (' ' + words(script).join(' ') + ' ').includes(' ' + line.join(' ') + ' ') ? 'bleed_ignored' : null;
}
