import { issueLine } from '../studio/ui.mjs';

// Plain-talk guard. Everything the desk says to its owner should read like a producer talking
// to a teammate, never like a status report from a pipeline. This module names the internal
// phrases that are not allowed to reach the owner and finds them in an inbox or in a raw
// adapter result. Tests fail on any hit, and adapters use it to keep relayed lines clean.

// Words may be joined by spaces, hyphens, underscores or a line break.
const gap = '[\\s\\u00a0_-]+';
const phrase = (...words) => new RegExp('\\b' + words.join(gap) + '\\b', 'i');

// `say` is the plain replacement, shown next to a hit so the fix is obvious.
export const BANNED = [
  ...['release gate', 'autopilot', 'fifo buffer', 'approved buffer', 'blind council', 'pipeline notes',
    'drop schedule', 'account vault', 'telemetry', 'keyboard shortcuts', 'fleet & render hub'].map(words => ({
    id: words.replaceAll(' ', '-'), phrase: true, pattern: phrase(...words.split(' ')), say: 'say what needs attention',
  })),
  { id: 'live-replay-rehearsal', phrase: true, pattern: phrase('live', '(?:replay' + gap + ')?rehearsals?'), say: 'say what you want watched and why' },
  { id: 'clear-the-rehearsal', phrase: true, pattern: phrase('clear(?:s|ed|ing)?', 'the', '(?:live' + gap + ')?(?:replay' + gap + ')?rehearsal'), say: 'ask the real question' },
  { id: 'labeled-test', phrase: true, pattern: phrase('labell?ed', '(?:as' + gap + ')?(?:an?' + gap + ')?tests?'), say: 'goes out as an experiment' },
  { id: 'gate-rule', phrase: true, pattern: phrase('gate', 'rules?'), say: 'name the check that failed' },
  { id: 'gate-state', phrase: true, pattern: phrase('gate', '(?:holds?|passed|passes|clear(?:ed|s)?|open)'), say: 'passed the checks / a check is failing' },
  { id: 'named-gate', phrase: true, pattern: phrase('(?:operator|copy)', 'gates?'), say: 'the pre-post checks / the caption check' },
  { id: 'flight-check', phrase: true, pattern: /\b(?:pre[\s _-]*)?flight[\s _-]*checks?\b/i, say: 'the review' },
  { id: 'native-recut', phrase: true, pattern: phrase('native', 're[\\s\\u00a0_-]*cuts?'), say: 'the re-render' },
  { id: 'review-draft', phrase: true, pattern: phrase('(?:private' + gap + 'review' + gap + 'drafts?|(?:an?|the|as)' + gap + 'review' + gap + 'drafts?|review' + gap + 'drafts)'), say: 'a work in progress' },
  { id: 'live-test-batch', phrase: true, pattern: phrase('live', 'tests?(?:' + gap + 'batch(?:es)?)?'), say: 'the first batch of posts' },
  { id: 'blind-win', phrase: true, pattern: phrase('blind', 'wins?'), say: "hasn't beaten the rival yet" },
  { id: 'keep-recutting', phrase: true, pattern: phrase('keeps?', 'recutting'), say: 'nothing changes' },
  { id: 'as-control', phrase: true, pattern: phrase('(?:as|stays|remains)', '(?:an?' + gap + '|the' + gap + ')?control'), say: 'the version to beat' },
  { id: 'both-order', phrase: true, pattern: phrase('both', 'orders?'), say: 'a blind test' },
  { id: 'restage', pattern: /\brestag(?:e|es|ed|ing)\b/i, say: 'reshoot' },
  // A note is never answered with a shrug. It is done, sent to the lead, or held with the real reason.
  { id: 'dead-end', phrase: true, pattern: new RegExp('\\bnot' + gap + 'sure' + gap + 'what' + gap + 'to' + gap + 'change\\b|\\bcouldn[\'’]?t' + gap + 'tell' + gap + 'what' + gap + 'to' + gap + 'change\\b|\\bheard' + gap + 'a' + gap + 'problem' + gap + 'here\\b', 'i'), say: 'say what was done, who it went to, or why it is waiting' },
  // The product has one name. Older labels never reach the screen.
  { id: 'old-name', phrase: true, pattern: new RegExp('\\bcontentos' + gap + 'ui\\b', 'i'), say: 'ContentOS GUI' },
  { id: 'provenance', pattern: /\bprovenance\b/i, say: "where it's from" },
  { id: 'manifest', pattern: /\bmanifests?\b/i, say: 'the episode file / the shared files' },
  { id: 'perimeter', pattern: /\bperimeter\b/i, say: 'needs your OK' },
  { id: 'preflight', pattern: /\bpre[\s _-]*flight\b/i, say: 'the check before posting' },
  { id: 'idempotency', pattern: /\bidempoten\w+\b/i, say: 'drop it' },
  // Machine leftovers: code names, file locations, thread links and markup.
  { id: 'code-name', pattern: /\b[a-z]{2,}_[a-z][a-z_]+\b/, say: 'use words' },
  { id: 'file-location', pattern: /(?:^|[\s("'])[A-Za-z]:[\\/]\S|\S[\\/](?:users|volumes)[\\/]/i, say: 'never show a location' },
  { id: 'thread-link', pattern: /\b[a-z0-9-]+-thread:\/\//i, say: 'name the person or the job' },
  { id: 'markup', pattern: /`|\*\*|\]\(/, say: 'plain text only' },
];

// The multi-word phrases alone. A sweep of source code uses these, because single words such
// as a field or route name are legitimate inside code.
export const PHRASES = BANNED.filter((rule) => rule.phrase);

// Every banned phrase found in one line of text.
export function jargon(text, rules = BANNED) {
  if (typeof text !== 'string' || !text) return [];
  const hits = [];
  for (const rule of rules) {
    const m = rule.pattern.exec(text);
    if (m) hits.push({ id: rule.id, match: m[0].trim(), say: rule.say });
  }
  return hits;
}
export const clean = (text) => jargon(text).length === 0;

// The fields the desk writes in its own voice. Titles, subtitles, captions, post titles and
// pinned comments are the content itself, and notes typed by a person are that person's words,
// so none of those are judged here.
export function ownerLines(inbox) {
  const out = [];
  const push = (path, text) => {
    if (typeof text === 'string' && text.trim()) out.push({ path, text });
  };
  (inbox?.verticals ?? []).forEach((v, n) => {
    const at = 'verticals[' + (v?.id ?? n) + ']';
    push(at + '.label', v?.label);
    push(at + '.tagline', v?.tagline);
  });
  (inbox?.items ?? []).forEach((i, n) => {
    if (!i) return;
    const at = 'items[' + (i.id ?? n) + ']';
    push(at + '.group', i.group);
    push(at + '.status.label', i.status?.label);
    push(at + '.cut.reason', i.cut?.reason);
    push(at + '.cut.activeWorker', i.cut?.activeWorker);
    (i.cut?.history ?? []).forEach((entry,k)=>{
      push(at + '.cut.history[' + k + '].reason',entry.reason);
      push(at + '.cut.history[' + k + '].activeWorker',entry.activeWorker);
    });
    push(at + '.blocked', i.blocked);
    (i.package?.missing ?? []).forEach((line,k)=>push(at+'.package.missing['+k+']',line));
    (i.package?.issues ?? []).forEach((line,k)=>push(at+'.package.issues['+k+']',issueLine(line)));
    (i.drafts ?? []).forEach((d,k)=>push(at+'.drafts['+k+'].label',d.label));
    push(at + '.receipt', i.receipt);
    push(at + '.verdict', i.verdict);
    push(at + '.ifSkipped', i.ifSkipped);
    push(at + '.recommendation.label', i.recommendation?.label);
    push(at + '.recommendation.why', i.recommendation?.why);
    push(at + '.recommendation.note', i.recommendation?.note);
    (i.receipts ?? []).forEach((r, k) => {
      push(at + '.receipts[' + k + '].label', r?.label);
      push(at + '.receipts[' + k + '].value', r?.value);
    });
    (i.takes ?? []).forEach((t, k) => {
      push(at + '.takes[' + k + '].label', t?.label);
      (t?.markers ?? []).forEach((m, j) => push(at + '.takes[' + k + '].markers[' + j + '].label', m?.label));
    });
    (i.markers ?? []).forEach((m, k) => push(at + '.markers[' + k + '].label', m?.label));
    push(at + '.post.copyStatus', i.post?.copyStatus);
    push(at + '.post.provenance', i.post?.provenance);
    push(at + '.post.rights.label', i.post?.rights?.label);
    push(at + '.post.rights.line', i.post?.rights?.line);
    (i.post?.gate ?? []).forEach((g, k) => {
      push(at + '.post.gate[' + k + '].rule', g?.rule);
      push(at + '.post.gate[' + k + '].note', g?.note);
    });
    push(at + '.compare.label', i.compare?.label);
    push(at + '.compare.reveal', i.compare?.reveal);
  });
  (inbox?.agents ?? []).forEach((a, n) => {
    push('agents[' + n + '].who', a?.who);
    push('agents[' + n + '].line', a?.line);
  });
  return out;
}

// Every hit in an inbox, with the field it was found in.
export function audit(inbox) {
  const hits = [];
  for (const { path, text } of ownerLines(inbox)) for (const hit of jargon(text)) hits.push({ path, text, ...hit });
  return hits;
}
// One readable line per hit, for a test failure.
export const report = (hits) => hits.map((x) => x.path + ' says "' + x.match + '" (' + x.id + '). Plain version: ' + x.say + '. Full line: ' + x.text).join('\n');
