import { clock, cuts, duration, layout, snap, toSource, toTimeline } from '../studio/timeline.mjs';

// Turns what someone says while watching into edits on a timeline. Two halves:
//   understand(): one spoken note -> what to do, in a fixed set of real post-production moves.
//   apply():      do that move on the timeline and say exactly what changed.
// Nothing here guesses. A note it cannot place is reported as not understood, and a note that
// needs new footage is flagged for the people who make the footage.

// ---------- hearing numbers ----------
const WORDS = { zero: 0, a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, couple: 2, few: 3 };
const NUM = '(\\d+(?:\\.\\d+)?|' + Object.keys(WORDS).join('|') + ')';
const num = (s) => (s in WORDS ? WORDS[s] : Number(s));
const grab = (text, re) => {
  const m = re.exec(text);
  return m ? num(m[1].toLowerCase()) : null;
};
// How much: seconds, frames, decibels or percent. Null when nothing was said.
export function amount(text) {
  const t = text.toLowerCase();
  const out = {};
  const frames = grab(t, new RegExp('\\b' + NUM + '(?:\\s+(?:black|blank|bad|white|dead|more|extra))*[\\s-]*frames?\\b'));
  if (frames != null) out.frames = frames;
  const plus = grab(t, new RegExp('\\b' + NUM + '\\s+and a half[\\s-]*(?:seconds?|secs?)\\b'));
  if (plus != null) out.sec = plus + 0.5;
  else if (/\bhalf (?:a |of a )?sec/.test(t)) out.sec = 0.5;
  else if (/\b(?:a )?quarter (?:of a )?sec/.test(t)) out.sec = 0.25;
  else {
    const sec = grab(t, new RegExp('\\b' + NUM + '[\\s-]*(?:seconds?|secs?|s)\\b'));
    if (sec != null) out.sec = sec;
  }
  const db = grab(t, new RegExp('\\b' + NUM + '[\\s-]*(?:db|decibels?)\\b'));
  if (db != null) out.db = db;
  const pct = grab(t, new RegExp('\\b' + NUM + '[\\s-]*(?:percent|%)'));
  if (pct != null) out.pct = pct;
  return out;
}
const stamp = (m, s, f) => Number(m) * 60 + Number(s) + (f ? Number('0.' + f) : 0);
// A time said out loud ("at 0:12", "at 12 seconds") and the note with that part taken out.
export function saidTime(text) {
  let rest = text;
  let at = null,
    to = null;
  const range = /\bfrom\s+(\d+):(\d\d)(?:\.(\d+))?\s+(?:to|until|through)\s+(\d+):(\d\d)(?:\.(\d+))?/i.exec(rest);
  if (range) {
    at = stamp(range[1], range[2], range[3]);
    to = stamp(range[4], range[5], range[6]);
    rest = rest.replace(range[0], ' ');
  } else {
    const a = /\b(?:at|around|about|near)\s+(?:about\s+|around\s+)?(\d+):(\d\d)(?:\.(\d+))?/i.exec(rest);
    const b = a ? null : new RegExp('\\b(?:at|around)\\s+(?:about\\s+|around\\s+)?(?:the\\s+)?' + NUM + '[\\s-]*(?:seconds?|secs?)(?:\\s+(?:mark|in))?', 'i').exec(rest);
    if (a) {
      at = stamp(a[1], a[2], a[3]);
      rest = rest.replace(a[0], ' ');
    } else if (b) {
      at = num(b[1].toLowerCase());
      rest = rest.replace(b[0], ' ');
    }
  }
  return { at, to, rest: rest.replace(/\s+/g, ' ').trim() };
}

// ---------- hearing notes ----------
// One watch-through is one long run of speech. It is cut into separate notes at sentence ends
// and at the joining words people use between two thoughts.
export function clauses(text) {
  const out = [];
  for (const sentence of String(text ?? '').split(/(?<=[.!?;])\s+|\n+/)) {
    for (let piece of sentence.split(/,?\s+(?:and then|and also|then also|oh and|and another thing|also|plus)\s+/i)) {
      piece = piece.trim().replace(/^[\s,.;:-]+|[\s,;:-]+$/g, '');
      if (!piece) continue;
      // "X and Y" is two notes only when each half is a note by itself and at least one is an edit.
      const halves = piece.split(/,?\s+and\s+/i);
      const ops = halves.map((h) => understand(h)?.op);
      if (halves.length === 2 && ops.every(Boolean) && ops.some((op) => op !== 'talk')) out.push(...halves.map((h) => h.trim()));
      else out.push(piece);
    }
  }
  return out.map((c) => c.replace(/[.!?]+$/, '').trim()).filter(Boolean);
}

const NEEDS_FOOTAGE =
  /\b(re-?captur\w*|re-?record\w*|re-?shoot\w*|re-?shot|re-?render\w*|re-?cook\w*|re-?animat\w*|redo the (?:voice|voiceover|capture|shot|render|animation|take)|new (?:capture|shot|footage|take|angle|render|voice ?over|recording)|capture (?:a |the )?(?:real|new|actual)|different (?:angle|camera|shot|take)|another (?:angle|take|shot)|add (?:a|an|another|a second|more|some) (?:\w+ )?(?:car|cars|crash|crashes|truck|shot|scene|explosion|angle|vehicle)|3d|vfx|cgi|in[- ]game)\b/i;
const VERB = /\b(trim|cut|chop|lose|remove|skip|drop|shave|kill|delete|get rid of|take|tighten|shorten|clip|lop)\b/i;
const HERE = /\b(here|this point|right there|right here|this spot|that spot|this frame|now)\b/i;
const PROBLEM = /\b(bad|wrong|weird|off|ugly|fix|broken|hate|don'?t like|needs?|should|too|awkward|janky|rough|messy|sloppy|sucks|boring)\b/i;

// What one note asks for, by fixed rules. This is the offline backup; the model reads first.
// Null means it asked for nothing. 'talk' means it reads like feedback but names no edit these
// rules know, so it is kept word for word for a person or the model to act on.
export function understand(raw) {
  const said = saidTime(String(raw ?? ''));
  const t = said.rest.toLowerCase();
  if (!t) return null;
  const amt = amount(t);
  const note = (op, args = {}, kind = op === 'talk' ? 'talk' : 'post') => ({ op, kind, args: { ...args }, at: said.at, to: said.to });
  if (NEEDS_FOOTAGE.test(t)) return note('footage', { ask: said.rest }, 'upstream');

  if (/\bend[\s-]?card\b|\bend screen\b|\boutro card\b|\bend slate\b/.test(t)) {
    const set = /\b(make|set|should be|needs to be|to|only|just)\b/.test(t) && amt.sec != null && !/\b(longer|shorter|more|less|off)\b/.test(t);
    if (set) return note('endcard', { set: amt.sec });
    if (/\b(longer|hold|linger|more time|too short|too quick|too fast|extend|stays?)\b/.test(t)) return note('endcard', { delta: amt.sec ?? 1 });
    if (/\b(shorter|too long|trim|cut|tighten|less|drags?|too slow|quicker|faster)\b/.test(t)) return note('endcard', { delta: -(amt.sec ?? 0.6) });
    return note('talk');
  }
  if (/\b(caption|captions|subtitle|subtitles|subs|text on screen|on-screen text|lower third)\b/.test(t)) {
    const says = /\b(?:should (?:say|read)|change (?:it |that |this )?to|says?|make it say|to say)\s+["'“]?(.+?)["'”]?$/i.exec(said.rest);
    if (/\b(remove|delete|kill|lose|drop|get rid of)\b/.test(t)) return note('caption', { remove: true });
    if (says && !/\b(late|early)\b/.test(t)) return note('caption', { text: says[1].trim() });
    if (/\b(late|behind|lags?|too slow|after)\b/.test(t)) return note('caption', { shift: -(amt.sec ?? (amt.frames ? null : 0.2)), frames: amt.frames ? -amt.frames : undefined });
    if (/\b(early|ahead|too soon|before)\b/.test(t)) return note('caption', { shift: amt.sec ?? (amt.frames ? null : 0.2), frames: amt.frames });
    if (/\b(longer|stay|linger|hold)\b/.test(t)) return note('caption', { longer: amt.sec ?? 0.5 });
    if (/\b(shorter|too long)\b/.test(t)) return note('caption', { longer: -(amt.sec ?? 0.5) });
    return note('talk');
  }
  if (/\bhumani[sz]e\b/.test(t)) return note('ease', { all: true, humanize: true });
  const move = /\b(pan|zoom|push[\s-]?in|push|camera move|camera|keyframes?|move)\b/;
  const soften = /\b(ease|easing|smooth|smoother|soften|softer|stiff|robotic|linear|jerky|snappy|abrupt|mechanical|harsh)\b/;
  if (move.test(t) && soften.test(t)) return note('ease', { all: /\b(all|every|whole)\b/.test(t), how: /\bease[\s-]?in\b/.test(t) && !/\bout\b/.test(t) ? 'in' : /\bease[\s-]?out\b/.test(t) && !/\bin\b/.test(t) ? 'out' : 'inout' });
  if (/\b(remove|kill|lose|drop|undo|no) (?:the |that |this )?(zoom|push[\s-]?in|punch[\s-]?in|pan)\b|\bzoom (?:back )?out\b/.test(t)) return note('unzoom', { all: /\b(all|every)\b/.test(t) });
  if (/\b(punch|zoom|push)(?:es|ed|ing)?[\s-]?in\b|\bzoom on\b|\bget closer\b|\bcloser on\b/.test(t))
    return note('punch', { scale: amt.pct ? 1 + amt.pct / 100 : /\b(little|slight|subtle|tiny|touch|bit)\b/.test(t) ? 1.08 : /\b(big|hard|lot|way|heavy)\b/.test(t) ? 1.3 : 1.15, holdSec: amt.sec ?? 1.5 });

  if (/\b(audio|sound|music|song|track|volume|voice|vocals?|sfx|mix|loud|louder|quiet|quieter|duck|mute|muted|fade|fades|db|decibels?)\b|\bturn (?:\w+ ){0,3}(?:down|up)\b/.test(t)) {
    if (/\bfade[sd]?(?: it| the \w+| that)?[\s-]?out\b|\bfade (?:at|on) the end\b/.test(t)) return note('audio', { fadeOut: amt.sec ?? 1 });
    if (/\bfade[sd]?(?: it| the \w+| that)?[\s-]?in\b/.test(t)) return note('audio', { fadeIn: amt.sec ?? 0.5 });
    const local = HERE.test(t) || said.at != null || /\b(this part|that part|this bit|this section|for a (?:sec|second|moment)|under (?:the|my) voice)\b/.test(t);
    if (/\bmute\b/.test(t)) return note('audio', { range: -60, sec: amt.sec ?? 1.5 });
    if (/\bduck\b/.test(t)) return note('audio', { range: -(amt.db ?? 8), sec: amt.sec ?? 2 });
    if (/\b(too loud|loud|turn (?:\w+ ){0,3}down|lower|quieter|bring (?:\w+ ){0,3}down|softer|blaring|drowning)\b/.test(t))
      return local ? note('audio', { range: -(amt.db ?? 4), sec: amt.sec ?? 2 }) : note('audio', { gain: -(amt.db ?? 3) });
    if (/\b(too quiet|quiet|turn (?:\w+ ){0,3}up|louder|boost|bring (?:\w+ ){0,3}up|can'?t hear|hard to hear)\b/.test(t))
      return local ? note('audio', { range: amt.db ?? 4, sec: amt.sec ?? 2 }) : note('audio', { gain: amt.db ?? 3 });
    if (!VERB.test(t)) return note('talk');
  }

  if (/\bfreeze[\s-]?frame\b|\b(hold|freeze|pause)\b.{0,24}\b(frame|here|there|this|that|shot|picture|beat)\b|\badd (?:a |some |a little )?(?:beat|still|pause|breath|hold)\b/.test(t) && !/\b(cut|trim|remove)\b/.test(t))
    return note('hold', { sec: amt.sec ?? (amt.frames != null ? amt.frames / 60 : 0.3) });
  if (/\bblack (?:frames?|flash|screen|flicker)|\bblank frames?\b|\bblack\b.*\bframes?\b/.test(t)) return note('cut', { find: 'black', frames: amt.frames });
  if (/\b(white )?flash(?:es|ing)?\b|\bflicker\b|\bglitch(?:es|y)?\b|\bbad frames?\b|\bdropped frames?\b/.test(t)) return note('cut', { find: 'flash', frames: amt.frames });

  if (/\bcut\b/.test(t) && /\b(late|early|earlier|later|sooner|too soon|too long|hangs?|lingers?)\b/.test(t) && !/\b(start|beginning|intro|end|ending|tail|outro)\b/.test(t)) {
    const earlier = /\b(late|earlier|sooner|hangs?|lingers?|too long)\b/.test(t) && !/\b(early|later|too soon)\b/.test(t);
    return note('slide', { frames: (amt.frames ?? (amt.sec != null ? null : 3)) * (earlier ? -1 : 1), sec: amt.sec != null ? amt.sec * (earlier ? -1 : 1) : undefined });
  }
  if (/\b(slide|nudge|move|shift|pull|push) (?:that|the|this) cut\b/.test(t)) {
    const earlier = /\b(earlier|sooner|back|left|up)\b/.test(t);
    return note('slide', { frames: (amt.frames ?? (amt.sec != null ? null : 3)) * (earlier ? -1 : 1), sec: amt.sec != null ? amt.sec * (earlier ? -1 : 1) : undefined });
  }

  const head = /\b(start|starts|beginning|intro|front|opening|top|first)\b/.test(t);
  const tail = /\b(end|ends|ending|tail|outro|back end|last (?:bit|part|second|seconds|few))\b/.test(t);
  const drags = /\b(dead air|dead|silent|silence|too long|too slow|slow|drags?|takes too long|nothing happens|empty)\b/.test(t);
  if (head && !tail && (VERB.test(t) || drags)) return note('trimStart', amt.sec != null ? { sec: amt.sec } : amt.frames != null ? { frames: amt.frames } : /\b(before|up to|until)\b/.test(t) || HERE.test(t) ? { toMark: true } : { find: 'silence' });
  if (tail && !head && (VERB.test(t) || drags)) return note('trimEnd', amt.sec != null ? { sec: amt.sec } : amt.frames != null ? { frames: amt.frames } : /\b(after|from here|past)\b/.test(t) || HERE.test(t) ? { toMark: true } : { find: 'silence' });
  if (/\beverything before\b/.test(t) && VERB.test(t)) return note('trimStart', { toMark: true });
  if (/\beverything after\b/.test(t) && VERB.test(t)) return note('trimEnd', { toMark: true });

  if (VERB.test(t) && (amt.frames != null || amt.sec != null || said.to != null)) return note('cut', { frames: amt.frames, sec: amt.sec });
  return PROBLEM.test(t) || VERB.test(t) ? note('talk') : null;
}

// What has to be measured on the real file before a note can be applied.
export function probeFor(note) {
  if (note.op === 'cut' && note.args.find) return note.args.find; // 'black' | 'flash'
  if (note.op === 'trimStart' && note.args.find) return 'silenceHead';
  if (note.op === 'trimEnd' && note.args.find) return 'silenceTail';
  if (note.op === 'slide' || note.op === 'hold') return 'scene';
  return null;
}

// ---------- changing the timeline ----------
export class Flag extends Error {
  constructor(status, message) {
    super(message);
    this.status = status; // 'upstream_flagged' | 'error'
  }
}
const upstream = (message) => new Flag('upstream_flagged', message);
const unable = (message) => new Flag('error', message);
const nextId = (tl, prefix, list) => {
  let n = list.length + 1;
  while (list.some((x) => x.id === prefix + n)) n++;
  return prefix + n;
};
const secs = (n) => n.toFixed(2) + ' s';
const framesWord = (n) => n + (n === 1 ? ' frame' : ' frames');

// Removes an edited-time range. Returns how many seconds really came out.
export function removeTimeline(tl, t0, t1) {
  const a = snap(tl, Math.max(0, t0)),
    b = snap(tl, Math.min(duration(tl), t1));
  if (b - a < 0.5 / tl.fps) return 0;
  const next = [];
  for (const r of layout(tl)) {
    const c = tl.clips[r.index];
    const from = Math.max(a, r.start),
      to = Math.min(b, r.end);
    if (to <= from) {
      next.push(c);
      continue;
    }
    const playFrom = Math.min(from, r.playEnd),
      playTo = Math.min(to, r.playEnd);
    const holdCut = to - from - (playTo - playFrom);
    const left = { ...c, out: snap(tl, c.in + (playFrom - r.start)), hold: 0 };
    const right = { ...c, in: snap(tl, c.in + (playTo - r.start)), hold: Math.max(0, snap(tl, (c.hold ?? 0) - holdCut)) };
    const keepLeft = left.out - left.in > 0.5 / tl.fps;
    const keepRight = right.out - right.in > 0.5 / tl.fps || right.hold > 0;
    if (keepLeft && keepRight) {
      next.push(left, { ...right, id: nextId(tl, 'c', [...tl.clips, ...next]) });
    } else if (keepLeft) next.push({ ...left, hold: right.hold });
    else if (keepRight) next.push(right);
  }
  tl.clips = next;
  return b - a;
}
// Removes a source range wherever it is still on the timeline.
export function removeSource(tl, s0, s1) {
  let gone = 0;
  for (const r of layout(tl).reverse()) {
    const from = Math.max(s0, r.in),
      to = Math.min(s1, r.out);
    if (to - from > 0.5 / tl.fps) gone += removeTimeline(tl, r.start + (from - r.in), r.start + (to - r.in));
  }
  return gone;
}

// Does one note. `mark` is where the person was looking, in source time. `found` is whatever
// was measured on the file for this note. Returns the plain intent and what changed.
export function apply(tl, note, mark, found = {}, say = (src) => clock(toTimeline(tl, src))) {
  const { op, args } = note;
  const total = duration(tl);
  const at = toTimeline(tl, mark);
  const where = say(mark);
  if (op === 'footage') throw upstream('Needs a new capture or VFX: ' + args.ask.replace(/\s+/g, ' ').trim());

  if (op === 'hold') {
    // Still time before motion: the picture waits on one frame while the sound carries on.
    const sec = snap(tl, Math.max(1 / tl.fps, Math.min(3, args.sec ?? 0.3)));
    const onCut = found.cutAt != null && Math.abs(found.cutAt - mark) <= 0.5;
    const t = snap(tl, onCut ? found.cutAt : mark);
    tl.freezes ??= [];
    if (tl.freezes.some((f) => t < f.t + f.sec && f.t < t + sec)) throw unable('The picture already holds still there.');
    tl.freezes.push({ id: nextId(tl, 'f', tl.freezes), t, sec });
    tl.freezes.sort((a, b) => a.t - b.t);
    return { at: t, intent: 'Hold the picture still for ' + secs(sec) + ' at ' + say(t), diffSummary: 'The picture now holds still for ' + secs(sec) + ' at ' + say(t) + (onCut ? ', right on the cut,' : '') + ' before it moves. The sound keeps going and the length is the same.' };
  }

  if (op === 'trimStart' || op === 'trimEnd') {
    const head = op === 'trimStart';
    let cut = args.sec ?? (args.frames != null ? args.frames / tl.fps : null);
    let how = '';
    if (cut == null && args.toMark) {
      cut = head ? at : total - at;
      how = head ? ' (everything before your mark)' : ' (everything after your mark)';
    }
    if (cut == null) {
      cut = found.sec ?? null;
      how = ' of silence';
      if (!cut) throw unable(head ? "Couldn't find dead air at the start. Say how much to take off." : "Couldn't find a silent tail. Say how much to take off.");
    }
    cut = snap(tl, cut);
    if (cut <= 0) throw unable('Nothing to take off there.');
    if (cut > total - 0.5) throw unable("That would leave less than half a second of video, so I didn't do it.");
    removeTimeline(tl, head ? 0 : total - cut, head ? cut : total);
    return { at: toSource(tl, head ? 0 : Math.max(0, duration(tl) - 1 / tl.fps)).src, intent: (head ? 'Trim ' : 'Trim ') + secs(cut) + (head ? ' off the start' : ' off the end'), diffSummary: 'Took ' + secs(cut) + how + (head ? ' off the start. ' : ' off the end. ') + 'Now ' + secs(duration(tl)) + ' long.' };
  }

  if (op === 'cut') {
    if (note.to != null && note.at != null) {
      const gone = removeTimeline(tl, note.at, note.to);
      if (!gone) throw unable('That range is not in the video.');
      return { intent: 'Cut ' + clock(note.at) + ' to ' + clock(note.to), diffSummary: 'Cut ' + secs(gone) + ' from ' + clock(note.at) + ' to ' + clock(note.to) + '.' };
    }
    const kind = args.find === 'black' ? 'black ' : args.find === 'flash' ? 'flash ' : '';
    if (found.runs?.length) {
      let frames = 0;
      for (const [f0, f1] of found.runs) frames += Math.round(removeSource(tl, f0 / tl.fps, (f1 + 1) / tl.fps) * tl.fps);
      if (!frames) throw unable('Those frames are already gone.');
      return { at: found.runs[0][0] / tl.fps, intent: 'Cut ' + framesWord(frames).replace(' frame', ' ' + kind + 'frame') + ' at ' + where, diffSummary: 'Cut ' + framesWord(frames).replace(' frame', ' ' + kind + 'frame') + ' at ' + say(found.runs[0][0] / tl.fps) + '.' };
    }
    const length = args.frames != null ? args.frames / tl.fps : args.sec;
    if (length == null) throw unable(args.find === 'black' ? "Couldn't find black frames near " + where + '. Nothing cut.' : "Couldn't find a flash near " + where + '. Nothing cut.');
    const gone = removeTimeline(tl, at, at + length);
    if (!gone) throw unable('Nothing to cut there.');
    const size = args.frames != null ? framesWord(args.frames) : secs(gone);
    return { intent: 'Cut ' + size + ' at ' + where, diffSummary: 'Cut ' + size + ' at ' + where + (args.find ? ' (found no ' + kind.trim() + ' frames, so I cut at your mark).' : '.') };
  }

  if (op === 'slide') {
    const delta = args.sec ?? (args.frames ?? -3) / tl.fps; // negative = the cut should come sooner
    const size = framesWord(Math.abs(Math.round(delta * tl.fps)));
    const near = cuts(tl)
      .map((c) => ({ ...c, far: Math.abs(c.at - at) }))
      .sort((x, y) => x.far - y.far)[0];
    if (near && near.far <= 1) {
      const before = tl.clips[near.after];
      const cutAt = say(tl.clips[near.before].in);
      if (delta < 0) {
        if (before.out - before.in + delta < 1 / tl.fps) throw unable('There is not that much left before that cut.');
        before.out = snap(tl, before.out + delta);
        return { intent: 'Slide the cut at ' + cutAt + ' ' + size + ' earlier', diffSummary: 'The cut at ' + cutAt + ' now lands ' + size + ' sooner.' };
      }
      const room = tl.clips[near.before].in - before.out;
      if (room < 0.5 / tl.fps) throw upstream('The cut at ' + cutAt + ' needs frames after it that were never rendered.');
      before.out = snap(tl, before.out + Math.min(delta, room));
      return { intent: 'Slide the cut at ' + cutAt + ' ' + size + ' later', diffSummary: 'The cut at ' + cutAt + ' now lands ' + framesWord(Math.round(Math.min(delta, room) * tl.fps)) + ' later.' };
    }
    // A cut that is part of the rendered picture can only come sooner: by dropping the frames
    // just before it. Coming later would need frames that do not exist.
    if (delta > 0) throw upstream('Making that cut come later needs frames that were never rendered.');
    const edge = found.cutAt ?? mark;
    const edgeAt = say(edge);
    const gone = removeSource(tl, edge + delta, edge);
    if (!gone) throw unable('Nothing to take out before that cut.');
    return { intent: 'Bring the cut at ' + edgeAt + ' in ' + size + ' sooner', diffSummary: 'Dropped ' + size + ' right before the cut at ' + edgeAt + (found.cutAt == null ? ' (used your mark as the cut point).' : '.') };
  }

  if (op === 'ease') {
    const k = tl.keyframes;
    if (k.length < 2) throw upstream('That camera move is part of the rendered picture, so easing it needs a re-render.');
    const how = args.how ?? 'inout';
    if (args.all) {
      let n = 0;
      for (let i = 1; i < k.length; i++) if ((k[i].ease ?? 'linear') !== 'inout' && (k[i].scale !== k[i - 1].scale || k[i].x !== k[i - 1].x || k[i].y !== k[i - 1].y)) (k[i].ease = 'inout'), n++;
      if (!n) throw unable('Every move is already eased.');
      return { intent: 'Ease every camera move', diffSummary: 'Eased ' + n + (n === 1 ? ' camera move' : ' camera moves') + ' in and out.' };
    }
    let i = k.findIndex((b, n) => n > 0 && mark >= k[n - 1].t && mark <= b.t && (b.scale !== k[n - 1].scale || b.x !== k[n - 1].x || b.y !== k[n - 1].y));
    if (i < 1) {
      const moves = k.map((b, n) => (n > 0 && (b.scale !== k[n - 1].scale || b.x !== k[n - 1].x || b.y !== k[n - 1].y) ? { n, far: Math.min(Math.abs(mark - b.t), Math.abs(mark - k[n - 1].t)) } : null)).filter(Boolean);
      const best = moves.sort((a, b) => a.far - b.far)[0];
      if (!best || best.far > 2) throw unable('There is no camera move near ' + where + ' to ease.');
      i = best.n;
    }
    const was = k[i].ease ?? 'linear';
    if (was === how) throw unable('That move is already eased that way.');
    k[i].ease = how;
    const label = { in: 'in', out: 'out', inout: 'in and out' }[how];
    return { intent: 'Ease the camera move at ' + say(k[i - 1].t), diffSummary: 'The move from ' + say(k[i - 1].t) + ' to ' + say(k[i].t) + ' now eases ' + label + ' (was ' + (was === 'linear' ? 'a straight line' : was) + ').' };
  }
  if (op === 'punch') {
    const t0 = snap(tl, mark),
      rise = 0.5,
      hold = args.holdSec ?? 1.5;
    const end = t0 + rise + hold + rise;
    tl.keyframes = tl.keyframes.filter((x) => x.t < t0 - 1e-6 || x.t > end + 1e-6);
    const id = () => nextId(tl, 'k', tl.keyframes);
    for (const [t, scale, e] of [[t0, 1, 'linear'], [t0 + rise, args.scale, 'inout'], [t0 + rise + hold, args.scale, 'linear'], [end, 1, 'inout']]) tl.keyframes.push({ id: id(), t: snap(tl, t), scale, x: 0, y: 0, ease: e });
    tl.keyframes.sort((a, b) => a.t - b.t);
    const pct = Math.round((args.scale - 1) * 100);
    return { intent: 'Punch in ' + pct + '% at ' + where, diffSummary: 'Added a ' + pct + '% punch-in at ' + where + ' that holds ' + secs(hold) + ' and eases back out.' };
  }
  if (op === 'unzoom') {
    const before = tl.keyframes.length;
    tl.keyframes = args.all ? [] : tl.keyframes.filter((x) => Math.abs(x.t - mark) > 3);
    const gone = before - tl.keyframes.length;
    if (!before) throw upstream('That zoom is part of the rendered picture, so removing it needs a re-render.');
    if (!gone) throw unable('There is no zoom near ' + where + ' to remove.');
    return { intent: 'Remove the zoom at ' + where, diffSummary: 'Took out the zoom near ' + where + '.' };
  }

  if (op === 'caption') {
    const list = tl.captions;
    const c = [...list].map((x) => ({ x, far: mark >= x.t && mark <= x.t + x.dur ? 0 : Math.min(Math.abs(mark - x.t), Math.abs(mark - x.t - x.dur)) })).sort((a, b) => a.far - b.far)[0];
    if (!list.length) throw upstream('The captions are burned into this render, so changing them needs a re-render.');
    if (!c || c.far > 2) throw unable('There is no caption near ' + where + ' to change.');
    const cap = c.x;
    const name = '"' + cap.text + '"';
    if (args.remove) {
      tl.captions = list.filter((x) => x !== cap);
      return { intent: 'Remove the caption at ' + where, diffSummary: 'Removed the caption ' + name + '.' };
    }
    if (args.text) {
      const old = cap.text;
      cap.text = args.text.slice(0, 200);
      return { intent: 'Change the caption at ' + where, diffSummary: 'The caption now says "' + cap.text + '" (was "' + old + '").' };
    }
    if (args.longer != null) {
      cap.dur = Math.max(0.2, snap(tl, cap.dur + args.longer));
      return { intent: (args.longer > 0 ? 'Hold' : 'Shorten') + ' the caption at ' + where, diffSummary: 'The caption ' + name + ' now stays up ' + secs(cap.dur) + '.' };
    }
    const shift = args.shift ?? args.frames / tl.fps;
    cap.t = Math.max(0, snap(tl, cap.t + shift));
    return { intent: 'Move the caption at ' + where + (shift < 0 ? ' earlier' : ' later'), diffSummary: 'The caption ' + name + ' now comes in ' + secs(Math.abs(shift)) + (shift < 0 ? ' sooner.' : ' later.') };
  }

  if (op === 'audio') {
    const a = tl.audio;
    if (args.fadeOut != null) {
      a.fadeOut = Math.min(snap(tl, args.fadeOut), total);
      return { at: toSource(tl, Math.max(0, total - a.fadeOut)).src, intent: 'Fade the audio out at the end', diffSummary: 'The audio now fades out over the last ' + secs(a.fadeOut) + '.' };
    }
    if (args.fadeIn != null) {
      a.fadeIn = Math.min(snap(tl, args.fadeIn), total);
      return { at: toSource(tl, 0).src, intent: 'Fade the audio in at the start', diffSummary: 'The audio now fades in over the first ' + secs(a.fadeIn) + '.' };
    }
    if (args.gain != null) {
      a.gainDb = Math.max(-30, Math.min(12, a.gainDb + args.gain));
      return { intent: (args.gain < 0 ? 'Turn the whole mix down ' : 'Turn the whole mix up ') + Math.abs(args.gain) + ' dB', diffSummary: 'The whole mix is now ' + (a.gainDb > 0 ? '+' : '') + a.gainDb + ' dB. Music and voice are one track here, so both moved.' };
    }
    const from = snap(tl, Math.max(0, mark - 0.25)),
      to = snap(tl, from + args.sec);
    a.ranges.push({ id: nextId(tl, 'a', a.ranges), from, to, gainDb: args.range });
    const what = args.range <= -60 ? 'Mute the audio' : args.range < 0 ? 'Turn the audio down ' + Math.abs(args.range) + ' dB' : 'Turn the audio up ' + args.range + ' dB';
    return { intent: what + ' at ' + where, diffSummary: (args.range <= -60 ? 'Muted' : (args.range < 0 ? 'Lowered' : 'Raised') + ' the mix ' + Math.abs(args.range) + ' dB for') + ' ' + secs(to - from) + ' starting at ' + say(from) + '.' };
  }

  if (op === 'endcard') {
    const i = tl.clips.findIndex((c) => c.role === 'endcard');
    if (i < 0) throw unable("I don't know where the end card starts on this one, so I left it alone.");
    const c = tl.clips[i];
    const raw = c.out - c.in;
    const was = raw + (c.hold ?? 0);
    const want = snap(tl, Math.max(0.2, args.set ?? was + args.delta));
    if (Math.abs(want - was) < 0.5 / tl.fps) throw unable('The end card is already ' + secs(was) + '.');
    const most = tl.sourceFrames / tl.fps - c.in; // what the source really has after the card starts
    c.out = snap(tl, c.in + Math.min(want, most));
    c.hold = snap(tl, Math.max(0, want - most));
    return { at: c.in, intent: (want > was ? 'Hold the end card longer' : 'Shorten the end card') + ' (' + secs(want) + ')', diffSummary: 'The end card is now ' + secs(want) + ' (was ' + secs(was) + ')' + (c.hold ? ', holding its last frame for the extra ' + secs(c.hold) + '.' : '.') };
  }
  throw Error('Unknown edit: ' + op);
}
export { toSource };
