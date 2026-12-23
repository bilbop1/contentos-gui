import { draftConcept } from './concepts.mjs';
import { applyPackage } from './package.mjs';
import { pipeline } from './model.mjs';
import { formats } from '../studio/rules.mjs';
import { scoped } from '../studio/channels.mjs';

// One decision surface. Real artifacts, workspace clashes and agent holds become cards; only
// items that genuinely need the owner count toward the queue.
function calendarFormat(timeZone) {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const label = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric' });
  const clock = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' });
  const ct = (ms) => clock.format(ms) + (timeZone === 'America/Chicago' ? ' CT' : '');
  return {day,label,ct};
}

function decisionsFor(events) {
  const by = new Map();
  for (const e of events) {
    const row = by.get(e.item) ?? { rev: 0, latest: null, notes: [], crops: {} };
    if (['approve', 'fix', 'hold'].includes(e.action)) {
      row.rev = e.seq;
      row.latest = e;
    }
    if (!e.revoked && e.note && Number.isFinite(e.seconds) && ['fix', 'note'].includes(e.action))
      row.notes.push(e);
    if (e.action === 'crop' && e.hash && Number.isFinite(e.x)) row.crops[e.hash] = { focal: e.x, at: e.at };
    by.set(e.item, row);
  }
  return by;
}

function poster(s, m) {
  if (!m || m.missing) return null;
  if (m.type?.startsWith('image/')) return '/api/media/' + m.id;
  return m.strip ? '/api/thumb/' + m.id + '/0' : null;
}

export function inbox({ index, policy, state, events, cuts, archived = null, includeArchived = false, now = Date.now(), collisionMinutes = 30, shared = [], operator, timeZone = 'America/Chicago' }) {
  const {day,label,ct} = calendarFormat(timeZone);
  const decided = decisionsFor(events);
  const verticals = new Map(index.verticals.map((v) => [v.id, { ...v, owner: 0, total: 0 }]));
  const brands = new Map(state.brands.map((b) => [b.id, b]));
  const lane = (id) => {
    if (!verticals.has(id))
      verticals.set(id, {
        id,
        label: brands.get(id)?.name ?? id,
        priority: 50 + verticals.size,
        owner: 0,
        total: 0,
      });
    return verticals.get(id);
  };
  const items = [];
  const hidden = [...(index.archived ?? [])];
  function isArchivedEntry(item, archived) {
    if (item.cut?.state === 'archived') return true;
    if (!archived) return false;
    const ids = [item.id, ...(item._legacyIds ?? [])];
    if (archived instanceof Map) {
      for (const cid of ids) {
        if (!archived.has(cid)) continue;
        const pinned = archived.get(cid);
        if (pinned != null) {
          if (item.hash && pinned === item.hash) return true;
          continue;
        }
        if (!item.hash) return true;
        const changed = item.cut?.history?.some((r) => r.sha256 && r.sha256 !== item.hash);
        if (!changed) return true;
      }
      return false;
    }
    return ids.some((cid) => archived.has(cid));
  }
  const withheld = [];
  function add(item, original = item) {
    // Check before decorate() can append even a single ready event.
    const reason = policy?.reason(original);
    if (reason) {
      const code = policy.source === 'unavailable' ? 'REGISTRY_UNAVAILABLE' : 'KILLED_CONCEPT_RESURFACED';
      withheld.push({id:item.id,code});
      hidden.push({id:item.id,vertical:item.vertical,hash:item.hash,title:item.title,kind:'notice',
        archived:true,owner:false,readyForOwner:false,blocked:reason,receipt:reason,conceptBlock:code,
        lifecycle:code === 'REGISTRY_UNAVAILABLE' ? 'unverified' : 'retired'});
      return;
    }
    const d =
      decided.get(item.id) ??
      (item._legacyIds ?? [])
        .map((cid) => decided.get(cid))
        .find((row) => row?.latest && (!item.hash || !row.latest.hash || row.latest.hash === item.hash));
    const latest = d?.latest;
    const hashes = new Set([item.hash, ...(item.takes ?? []).map((t) => t.hash)].filter(Boolean));
    const live = latest && !latest.revoked && (!hashes.size || !latest.hash || hashes.has(latest.hash)) ? latest : null;
    item.rev = d?.rev ?? 0;
    item.decision = live && { seq: live.seq, action: live.action, note: live.note, at: live.at, by: live.author };
    item.crops = Object.fromEntries(Object.entries(d?.crops ?? {}).filter(([hash]) => hashes.has(hash)));
    item.notes = [
      ...(item.markers ?? []).filter((m) => m.kind !== 'beat').map((m) => ({ ...m, hash: item.hash })),
      ...(d?.notes ?? [])
        .filter((n) => !hashes.size || !n.hash || hashes.has(n.hash))
        .map((n) => ({ seconds: n.seconds, label: n.note, kind: 'note', author: n.author ?? operator, x: n.x, y: n.y, at: n.at, hash: n.hash })),
    ].sort((a, b) => a.seconds - b.seconds);
    cuts?.decorate(item, now, live?.hash);
    applyPackage(item,live);
    if (item.cut) item.readyForOwner = !!item.owner && !item.blocked && item.package?.ready === true;
    if (item.cut?.inactiveWorker || isArchivedEntry(item, archived)) {
      hidden.push({ ...item, archived:true, owner:false, readyForOwner:false, restorable:!item.cut?.inactiveWorker,
        lifecycle:item.cut?.inactiveWorker ? 'worker stopped' : 'archived' });
      return;
    }
    const v = lane(item.vertical);
    v.total++;
    if (item.owner && !item.decision && !item.archived) v.owner++;
    items.push(item);
  }
  for (const it of index.items) {
    const copy = { ...it, source: 'artifact' };
    if (it._watched || it._legacyIds?.length) {
      Object.defineProperties(copy, {
        _watched: { value: !!it._watched },
        _legacyIds: { value: it._legacyIds ?? [] },
      });
    }
    add(copy,it);
  }

  // Same-handle clashes across brands and teasers before their master are owner calls.
  const plan = pipeline(state, collisionMinutes);
  const rows = plan.items;
  const media = new Map(state.media.map((m) => [m.id, m]));
  for (const r of rows) {
    if (!r.conflicts) continue;
    const others = rows.filter(
      (o) =>
        o !== r &&
        o.target !== null &&
        formats[o.platform].network === formats[r.platform].network &&
        o.handle.toLowerCase() === r.handle.toLowerCase() &&
        Math.abs(o.target - r.target) <= collisionMinutes * 60000,
    );
    const crossBrand = others.some((o) => o.brand !== r.brand);
    const m = media.get(r.media);
    const draft = state.drafts.find(d=>d.id===r.id);
    add({
      id: 'clash.' + r.id + '.' + r.platform,
      vertical: r.brand,
      source: 'workspace',
      title: r.title,
      subtitle: formats[r.platform].label + ' · ' + r.handle + ' · ' + ct(r.target),
      kind: m?.type?.startsWith('video/') ? 'video' : m ? 'image' : 'notice',
      poster: poster(state, m),
      width: m?.width,
      height: m?.height,
      owner: true,
      status: { tone: 'fail', label: 'Clash' },
      receipt:
        (crossBrand ? 'Another brand is posting to ' : 'Something else is posting to ') +
        r.handle +
        ' at ' +
        others.map((o) => ct(o.target)).join(', '),
      verdict:
        'Two posts are set to hit ' +
        r.handle +
        ' within ' +
        collisionMinutes +
        " minutes of each other. Move one so they aren't stepping on each other.",
      receipts: [
        { label: 'Account', value: r.handle, tone: 'fail' },
        { label: 'Too close means', value: 'Within ' + collisionMinutes + ' min', tone: 'info' },
        ...others.map((o) => ({ label: brands.get(o.brand)?.name ?? 'Brand', value: o.title + ' · ' + ct(o.target), tone: 'fail' })),
      ],
      recommendation: {
        action: 'fix',
        label: 'Move one ' + collisionMinutes + '+ min away',
        note: 'Two posts hit ' + r.handle + ' too close together. Move them at least ' + collisionMinutes + ' minutes apart.',
        why: crossBrand
          ? "Two brands post to this account. With a filter on, you wouldn't even see the other one."
          : 'Both posts go to the same account.',
      },
      ifSkipped: 'Both stay where they are and land on top of each other.',
      modes: ['cut'],
      markers: [],
    }, draftConcept(draft,draft.variants.find(v=>v.platform===r.platform)));
  }

  // Week only exists once something is dated.
  const dated = rows.filter((r) => r.target !== null);
  const today = day.format(now);
  const days = [];
  for (let i = 0; i < 7; i++) {
    const t = now + i * 86400000;
    days.push({ key: day.format(t), label: i ? label.format(t) : 'Today', items: [] });
  }
  let later = 0,
    earlier = 0;
  for (const r of dated.sort((a, b) => a.target - b.target)) {
    const key = day.format(r.target);
    const slot = days.find((d) => d.key === key);
    if (!slot) {
      if (key < today) earlier++;
      else later++;
      continue;
    }
    const m = media.get(r.media);
    slot.items.push({
      id: r.id,
      brand: brands.get(r.brand)?.name ?? r.brand,
      vertical: r.brand,
      title: r.title,
      platform: formats[r.platform].label,
      handle: r.handle,
      time: ct(r.target),
      lane: r.lane,
      poster: poster(state, m),
      portrait: m ? m.height > m.width : false,
      conflicts: r.conflicts,
      hiddenConflicts: rows.filter(
        (o) =>
          o !== r &&
          o.brand !== r.brand &&
          o.target !== null &&
          formats[o.platform].network === formats[r.platform].network &&
          o.handle.toLowerCase() === r.handle.toLowerCase() &&
          Math.abs(o.target - r.target) <= collisionMinutes * 60000,
      ).length,
      beforeMaster: r.beforeMaster,
    });
  }

  const agents = [...index.agents];
  for (const sh of shared) {
    const cuts = sh.episodes?.reduce((n, e) => n + e.cuts.length, 0) ?? 0;
    // Local review files can exist before the shared folder has a copy.
    if (!cuts && !sh.unavailable && items.some(i => i.vertical === sh.id && i.kind === 'video')) continue;
    agents.push({
      vertical: verticals.has(sh.id) ? sh.id : index.verticals[0]?.id ?? sh.id,
      who: 'Shared channel',
      line: sh.unavailable
        ? "Couldn't read the shared files on this PC"
        : cuts
          ? cuts + ' shared cut' + (cuts === 1 ? '' : 's') + ' across ' + sh.episodes.length + ' episode' + (sh.episodes.length === 1 ? '' : 's')
          : 'No shared cuts on this PC yet',
    });
  }
  for (const r of state.rooms ?? []) {
    if (r.done) continue;
    agents.push({ vertical: r.brand, who: 'Blind test', line: 'A blind ' + r.element + ' test is still open' });
  }

  for (const row of hidden) {
    const v = lane(row.vertical);
    v.archivedCount = (v.archivedCount ?? 0) + 1;
    if (includeArchived) items.push(row);
  }
  const order = [...verticals.values()].sort((a, b) => a.priority - b.priority);
  const rank = new Map(order.map((v, i) => [v.id, i]));
  items.sort((a, b) => rank.get(a.vertical) - rank.get(b.vertical));
  return {
    asOf: now, timeZone,
    verticals: order.filter((v) => v.total || v.local || v.archivedCount),
    items,
    agents,
    owner: items.filter((i) => i.owner && !i.decision && !i.archived).length,
    archivedCount:hidden.length,
    concepts:{source:policy?.source ?? 'unconfigured',withheld},
    freshness:index.freshness ?? [],
    complete: index.available,
    week: {
      dated: dated.length,
      days,
      earlier,
      later,
      conflicts: dated.filter((r) => r.conflicts).length,
      beforeMaster: dated.filter((r) => r.beforeMaster).length,
    },
  };
}

// Exact IDs win. Only a unique display-name slug can stand in for an ID.
// Resolve after policy checks so a filter can never bring back a retired item.
export function channelInbox(box, channel) {
  const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
  const matches = box.verticals.filter(v=>slug(v.label) === channel);
  const lane = box.verticals.find(v=>v.id===channel) ?? (matches.length === 1 && matches[0]);
  if (!lane) return null;
  const result = scoped(box,lane.id);
  const belongs = r => r.id === lane.id || r.id.startsWith(lane.id+'.');
  result.owner = lane.owner;
  result.archivedCount = lane.archivedCount ?? 0;
  result.concepts = {...box.concepts,withheld:box.concepts.withheld.filter(belongs)};
  result.freshness = box.freshness.filter(belongs);
  return result;
}
