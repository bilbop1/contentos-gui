import { randomUUID, randomInt } from 'node:crypto';
import { find, field, requireValue } from './model.mjs';

const identity = (name) => field(name, 'name', 100).normalize('NFKC').trim().toLowerCase();
export const orderPair = (coin = () => randomInt(2)) => (coin() ? ['A', 'B'] : ['B', 'A']);
export function score(pairs) {
  const complete = pairs.filter((p) => p.votes.length === 2);
  const won = complete.filter((p) => p.votes.every((v, i) => v.pick === p.order[i]));
  const strongest = complete.filter((p) => p.opponent === 0).length;
  const wins = won.length,
    total = complete.length;
  const rate = total ? wins / total : 0;
  const pass =
    total === pairs.length && rate >= 0.6 && won.filter((p) => p.opponent === 0).length > strongest / 2;
  const losses = new Map();
  for (const p of complete)
    p.votes.forEach((v, i) => {
      if (v.pick !== p.order[i]) losses.set(v.reason, (losses.get(v.reason) ?? 0) + 1);
    });
  return { wins, total, rate, pass, reasons: [...losses].sort((a, b) => b[1] - a[1]) };
}
export function summary(room) {
  const result = score(room.pairs);
  return {
    id: room.id,
    element: room.element,
    brand: room.brand,
    opponents: room.opponents.map((v) => v.name),
    judges: room.sessions.map((x) => x.name),
    ...result,
    stalled: room.baseline != null && result.rate <= room.baseline ? room.streak + 1 : 0,
  };
}
export function room(s, input) {
  const rooms = (s.rooms ??= []);
  const old = input.previous && find(rooms, input.previous);
  const { brand, element, maker } = old || input;
  find(s.brands, brand);
  requireValue(['title', 'hook', 'thumbnail', 'cut'].includes(element), 'Choose an element.');
  const media = ['cut', 'thumbnail'].includes(element);
  function entry(value) {
    if (!media) return field(value, 'card', 3000).trim();
    const m = find(s.media, value);
    requireValue(
      m.brand === brand && m.type.startsWith(element === 'cut' ? 'video/' : 'image/'),
      'Check entry format and brand.',
    );
    return value;
  }
  const candidate = entry(input.candidate);
  const rivals = old?.opponents ?? input.opponents;
  requireValue(
    Array.isArray(rivals) && rivals.length && rivals.length <= 12,
    'List the strongest opponent first.',
  );
  const opponents = rivals.map((r) => ({ name: field(r?.name, 'opponent', 100), value: entry(r.value) }));
  const unique = [candidate, ...opponents.map((r) => r.value)].map((v) =>
    media ? find(s.media, v).hash : v,
  );
  requireValue(new Set(unique).size === unique.length, 'Compare distinct entries.');
  const prior = old && summary(old);
  if (old)
    requireValue(
      prior.total > 0 &&
        prior.stalled < 3 &&
        old.candidate !== candidate &&
        old.pairs.every((p) => p.votes.length === 2),
      'Run it with the sides swapped too, then change the candidate. After three stalls, change approach.',
    );
  const row = {
    id: randomUUID(),
    brand,
    element,
    maker: identity(maker),
    candidate,
    opponents,
    media,
    sessions: [],
    pairs: [],
    previous: old?.id,
    baseline: prior?.rate,
    streak: prior?.stalled ?? 0,
  };
  rooms.push(row);
  return summary(row);
}
export function ballot(s, id, input) {
  const r = find(s.rooms ?? [], id);
  let session;
  if (!input.session) {
    const name = identity(input.judge);
    requireValue(name !== r.maker, 'The maker cannot judge.');
    session = r.sessions.find((x) => x.name === name);
    if (!session) {
      session = { id: randomUUID(), name };
      r.sessions.push(session);
      r.opponents.forEach((_, opponent) =>
        r.pairs.push({ session: session.id, opponent, order: orderPair(), votes: [] }),
      );
    }
  } else session = find(r.sessions, input.session);
  const next = () =>
    r.pairs
      .filter((p) => p.session === session.id && p.votes.length < 2)
      .sort((a, b) => a.votes.length - b.votes.length)[0];
  if (input.session) {
    requireValue(
      session.ticket && session.ticket === input.ticket && next(),
      'Ballot changed. Reopen the room.',
      409,
    );
    requireValue(['A', 'B', 'neither'].includes(input.pick), 'Choose A, B or both lose.');
    next().votes.push({
      pick: input.pick,
      reason: field(input.reason, 'reason', 1000).trim(),
      at: Date.now(),
    });
  }
  const pair = next();
  if (!pair) {
    delete session.ticket;
    delete session.media;
    return { done: true };
  }
  const choices = [r.candidate, r.opponents[pair.opponent].value];
  if (pair.order[pair.votes.length] === 'B') choices.reverse();
  session.ticket = randomUUID();
  session.media = r.media ? choices : null;
  return {
    session: session.id,
    ticket: session.ticket,
    kind: r.media ? r.element : 'card',
    choices: choices.map((v, i) => (r.media ? '/api/blind/' + session.ticket + '/' + i : v)),
  };
}
export function blindMedia(s, ticket, side) {
  const current = (s.rooms ?? []).flatMap((r) => r.sessions).find((x) => x.ticket === ticket);
  requireValue(current?.media && ['0', '1'].includes(side), 'Expired ballot.', 404);
  return find(s.media, current.media[side]);
}
