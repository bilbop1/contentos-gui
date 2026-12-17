import { randomUUID } from 'node:crypto';
import { centralInstant, formats, checks } from '../studio/rules.mjs';
import { connectors } from './connectors.mjs';

export function requireValue(ok, message, status = 422) {
  if (!ok) throw Object.assign(Error(message), { status });
}
export function field(value, label, max = 200, optional = false) {
  requireValue(
    typeof value === 'string' && value.length <= max && (optional || value.trim()),
    'Check ' + label + ' (maximum ' + max + ').',
  );
  return value;
}
export function find(rows, id) {
  const item = rows.find((row) => row.id === id);
  requireValue(item, 'Record no longer available.', 404);
  return item;
}
export const empty = () => ({ brands: [], media: [], drafts: [], results: [] });
const key = () => randomUUID();
const record = (value) => value && typeof value === 'object' && !Array.isArray(value);
const text = (value) => field(value, 'text', 20000, true);

function workspace(s, input, brand) {
  const name = field(input.name, 'brand', 80).trim();
  requireValue(
    !s.brands.some((b) => b !== brand && b.name.toLowerCase() === name.toLowerCase()),
    'Brand already exists.',
  );
  requireValue(record(input.accounts), 'Add destination handles.');
  const accounts = {};
  for (const { network } of Object.values(formats)) {
    if (input.accounts[network]) {
      const handle = field(input.accounts[network], 'handle', 120).trim();
      requireValue(/^@[^\s@]+$/.test(handle), 'Use the full @handle for ' + network + '.');
      accounts[network] = handle;
    }
  }
  requireValue(Object.keys(accounts).length, 'Add at least one @handle.');
  if (!brand) {
    const item = { id: key(), name, accounts };
    s.brands.push(item);
    return item;
  }
  for (const d of s.drafts.filter((d) => d.brand === brand.id)) {
    let changed = false;
    for (const v of d.variants) {
      const handle = accounts[formats[v.platform].network];
      requireValue(handle, 'Remove affected drafts or variants before removing an account.');
      if (handle !== v.handle || brand.name !== name) {
        Object.assign(v, { handle, checked: false, decision: null, reminderClosedAt: null });
        changed = true;
      }
    }
    if (changed) d.version++;
  }
  Object.assign(brand, { name, accounts });
  return brand;
}

function writeDraft(s, input, old) {
  const brand = find(s.brands, input.brand);
  requireValue(!old || old.brand === brand.id, 'A draft cannot move between brands.');
  const title = field(input.title, 'title', 300).trim();
  const caption = text(input.caption ?? '');
  const project = field(input.project ?? '', 'project', 120, true).trim();
  const reviewer = field(input.reviewer ?? '', 'reviewer', 100, true).trim();
  requireValue(
    Array.isArray(input.variants) && input.variants.length && input.variants.length <= 6,
    'Choose destinations.',
  );
  const seen = new Set();
  const variants = input.variants.map((row) => {
    const p = row?.platform;
    requireValue(
      typeof p === 'string' && Object.hasOwn(formats, p) && !seen.has(p),
      'Unknown or duplicate destination.',
    );
    seen.add(p);
    const handle = brand.accounts[formats[p].network];
    requireValue(handle, 'Add an account for ' + formats[p].label + '.');
    const media = row.media ?? '';
    if (media) requireValue(find(s.media, media).brand === brand.id, 'Media belongs to a different brand.');
    else requireValue(media === '', 'Invalid file reference.');
    const prev = old?.variants.find((v) => v.platform === p);
    const when = row.when ?? '';
    const fold = prev?.when === when ? prev.fold : undefined;
    requireValue(
      when === '' || (typeof when === 'string' && centralInstant(when, fold) !== null),
      'Use an unambiguous Central date and time.',
    );
    const content = {
      platform: p,
      handle,
      media,
      when,
      title: text(row.title ?? title),
      caption: text(row.caption ?? caption),
      comment: text(row.comment ?? ''),
    };
    content.captionCustom = row.captionCustom === true || content.caption !== caption;
    content.titleCustom = row.titleCustom === true || content.title !== title;
    if (fold != null) content.fold = fold;
    if (
      prev &&
      old.reviewer === reviewer &&
      old.title === title &&
      old.project === project &&
      Object.entries(content).every(([k, v]) => prev[k] === v)
    )
      return prev;
    if (prev?.generation && prev.media === media)
      content.generation = { ...prev.generation, copyReady: false, checks: [] };
    return { ...content, checked: false, decision: null };
  });
  const sourceResult = old ? old.sourceResult : (input.sourceResult ?? '');
  if (sourceResult !== '')
    requireValue(find(s.results, sourceResult).brand === brand.id, 'Result belongs to another brand.');
  const draft = {
    id: old?.id ?? key(),
    brand: brand.id,
    sourceResult,
    project,
    title,
    caption,
    reviewer,
    variants,
    version: (old?.version ?? 0) + 1,
    history: old?.history ?? [],
  };
  if (old) Object.assign(old, draft);
  else s.drafts.push(draft);
  return draft;
}

function variantFor(d, p) {
  const v = d.variants.find((v) => v.platform === p);
  requireValue(v, 'Destination not in this draft.', 404);
  return v;
}
function asset(s, v) {
  return v.media ? find(s.media, v.media) : null;
}
function review(s, d, p, input, action) {
  const v = variantFor(d, p);
  requireValue(
    input.handle === v.handle && input.brand === d.brand && input.version === d.version,
    'Check the brand, current version and full handle again.',
    409,
  );
  if (action === 'check') {
    delete v.lane;
    v.checked = true;
  } else {
    requireValue(
      v.checked && d.reviewer && input.reviewer === d.reviewer,
      'Verify the account and assigned reviewer first.',
    );
    requireValue(['changes', 'approved'].includes(input.status), 'Unknown review decision.');
    const note = field(input.note ?? '', 'review note', 3000, input.status === 'approved');
    if (input.status === 'approved')
      requireValue(!checks(v, asset(s, v)).length, 'Resolve the preview warnings before approval.');
    delete v.lane;
    v.decision = { reviewer: d.reviewer, status: input.status, note, version: d.version, at: Date.now() };
    d.history.push({
      ...v.decision,
      platform: p,
      handle: v.handle,
      media: v.media,
      title: v.title,
      caption: v.caption,
      comment: v.comment,
      when: v.when,
      brand: find(s.brands, d.brand).name,
    });
  }
  return v;
}

function ingest(s, d, input) {
  const v = variantFor(d, input.platform);
  requireValue(
    input.version === d.version && input.handle === v.handle && input.brand === d.brand,
    'Result source mismatch.',
    409,
  );
  const { start, end, views } = input;
  requireValue(
    [start, end].every(
      (x) => typeof x === 'string' && /^\d{4}-\d\d-\d\d$/.test(x) && centralInstant(x + 'T12:00') !== null,
    ) && start <= end,
    'Check measurement dates.',
  );
  requireValue(Number.isSafeInteger(views) && views >= 0, 'Views must be a nonnegative integer.');
  const source = field(input.source, 'source post ID', 300).trim();
  const row = {
    id: key(),
    draft: d.id,
    version: d.version,
    title: d.title,
    brand: d.brand,
    brandName: find(s.brands, d.brand).name,
    platform: v.platform,
    handle: v.handle,
    media: v.media,
    caption: v.caption,
    source,
    start,
    end,
    views,
    recorded: Date.now(),
  };
  requireValue(
    !s.results.some(
      (r) =>
        r.platform === row.platform &&
        r.handle === row.handle &&
        r.source === source &&
        r.start === start &&
        r.end === end,
    ),
    'This post and reporting period already exist.',
    409,
  );
  s.results.push(row);
  return row;
}

export function calendar(s) {
  return s.drafts
    .flatMap((d) =>
      d.variants
        .filter((v) => v.when)
        .map((v) => ({
          id: d.id,
          brand: d.brand,
          version: d.version,
          platform: v.platform,
          when: v.when,
          fold: v.fold,
          status:
            v.checked && v.decision?.status === 'approved' && !checks(v, asset(s, v)).length
              ? 'ready locally'
              : 'held',
        })),
    )
    .sort((a, b) => a.when.localeCompare(b.when));
}
export function pipeline(s, windowMinutes, filter) {
  const rows = s.drafts.flatMap((d) =>
    d.variants.map((v) => {
      const lane =
        v.decision?.status === 'approved'
          ? 'Approved'
          : v.decision?.status === 'changes'
            ? 'Changes'
            : (v.lane ?? (v.checked ? 'In review' : v.media ? 'Needs check' : 'Draft'));
      const target = v.when ? centralInstant(v.when, v.fold) : null;
      const master = d.variants.find((r) => r.platform === 'long');
      return {
        id: d.id,
        brand: d.brand,
        title: d.title,
        version: d.version,
        platform: v.platform,
        handle: v.handle,
        media: v.media,
        lane,
        when: v.when,
        fold: v.fold,
        target,
        beforeMaster:
          v.platform !== 'long' &&
          !!master?.when &&
          target !== null &&
          target < centralInstant(master.when, master.fold),
      };
    }),
  );
  const visible = rows.filter((r) => !filter || r.brand === filter);
  for (const row of visible) {
    const conflicts = rows.filter(
      (r) =>
        r !== row &&
        r.target !== null &&
        row.target !== null &&
        formats[r.platform].network === formats[row.platform].network &&
        r.handle.toLowerCase() === row.handle.toLowerCase() &&
        Math.abs(r.target - row.target) <= windowMinutes * 60000,
    );
    row.conflicts = conflicts.length;
    row.hiddenConflicts = conflicts.filter((r) => filter && r.brand !== filter).length;
  }
  return { items: visible, hidden: rows.length - visible.length };
}

export function preview(s, id) {
  return find(s.drafts, id).variants.map((v) => connectors[v.platform].dryRun(v, asset(s, v)));
}
const hour = 3600000;

// This is a read model of local targets. Neither time nor a review decision publishes anything.
export function reminders(s, now) {
  const items = [];
  const brands = new Map(s.brands.map((b) => [b.id, b.name]));
  let upcoming = 0;
  for (const d of s.drafts) {
    for (const v of d.variants) {
      if (!v.when || v.reminderClosedAt) continue;
      const target = centralInstant(v.when, v.fold);
      if (target === null) continue;
      const left = target - now;
      if (left > hour) {
        upcoming++;
        continue;
      }
      const status = left > 0 ? 'Due Soon' : left > -hour ? 'Overdue' : 'Missed Window';
      items.push({
        id: d.id,
        version: d.version,
        title: d.title,
        brand: d.brand,
        brandName: brands.get(d.brand),
        platform: v.platform,
        handle: v.handle,
        when: v.when,
        target,
        status,
      });
    }
  }
  return {
    asOf: now,
    timeZone: 'America/Chicago',
    upcoming,
    items: items.sort((a, b) => a.target - b.target),
  };
}

export function mutate(s, method, path, input) {
  requireValue(record(input), 'Expected a JSON object.', 400);
  const [kind, id, p, action] = path;
  if (kind === 'brands') {
    if (path.length === 1 && method === 'POST') return workspace(s, input);
    if (path.length === 2 && method === 'PUT') return workspace(s, input, find(s.brands, id));
    if (path.length === 2 && method === 'DELETE') {
      find(s.brands, id);
      requireValue(
        ![...s.drafts, ...s.media, ...s.results].some((r) => r.brand === id),
        'Brand is still in use.',
      );
      s.brands = s.brands.filter((b) => b.id !== id);
      return { id };
    }
  }
  if (kind === 'drafts') {
    if (path.length === 1 && method === 'POST') return writeDraft(s, input);
    const d = find(s.drafts, id);
    if (path.length === 2 && method === 'PUT') return writeDraft(s, input, d);
    if (path.length === 2 && method === 'DELETE') {
      requireValue(
        !(s.notes ?? []).some((n) => n.draft === id && !n.resolvedAt),
        'Resolve open frame notes before removing this draft.',
      );
      s.drafts = s.drafts.filter((row) => row !== d);
      return { id };
    }
    if (method === 'POST' && path.length === 4 && ['move', 'hooks'].includes(action)) {
      const v = variantFor(d, p);
      requireValue(
        input.brand === d.brand && input.version === d.version && input.handle === v.handle,
        'Draft changed.',
        409,
      );
      if (action === 'move') {
        requireValue(input.confirm === true && input.before === v.when, 'Confirm the current slot.');
        requireValue(
          ['Draft', 'Needs check', 'In review', 'Changes', 'Scheduled-local'].includes(input.lane),
          'Approval requires a review.',
        );
        requireValue(
          typeof input.when === 'string' && (!input.when || centralInstant(input.when, input.fold) !== null),
          'Invalid or ambiguous Central time.',
        );
        requireValue(input.lane !== 'Scheduled-local' || input.when, 'Choose a local time.');
        requireValue(input.fold == null || [0, 1].includes(input.fold), 'Invalid repeated hour choice.');
        v.when = input.when;
        v.fold = input.fold ?? null;
        v.lane = input.lane;
        v.reminderClosedAt = null;
      } else {
        const list = input.checks;
        requireValue(
          v.generation &&
            Array.isArray(list) &&
            new Set(list).size === list.length &&
            list.every((i) => Number.isInteger(i) && i >= 0 && i < 8),
          'Invalid hook checklist.',
        );
        v.generation.checks = list;
        v.generation.copyReady = input.copyReady === true && !!v.caption.trim();
        delete v.lane;
      }
      v.checked = false;
      v.decision = null;
      d.version++;
      return v;
    }
    if (method === 'POST' && path.length === 4 && ['check', 'review'].includes(action))
      return review(s, d, p, input, action);
    if (method === 'POST' && path.length === 4 && action === 'reminder') {
      const v = variantFor(d, p);
      requireValue(
        v.when &&
          input.when === v.when &&
          input.version === d.version &&
          input.handle === v.handle &&
          input.brand === d.brand,
        'Check the current draft target again.',
        409,
      );
      requireValue(typeof input.closed === 'boolean', 'Choose close or reopen.');
      v.reminderClosedAt = input.closed ? Date.now() : null;
      return v;
    }
    if (method === 'POST' && path.length === 3 && p === 'results') return ingest(s, d, input);
  }
  if (kind === 'media' && path.length === 2 && method === 'DELETE') {
    find(s.media, id);
    requireValue(
      !(s.notes ?? []).some((n) => n.media === id) &&
        !(s.rooms ?? []).some(
          (r) => r.media && (r.candidate === id || r.opponents.some((o) => o.value === id)),
        ) &&
        !s.drafts.some(
          (d) => d.variants.some((v) => v.media === id) || d.history.some((h) => h.media === id),
        ) &&
        !s.results.some((r) => r.media === id),
      'File is in use.',
    );
    s.media = s.media.filter((m) => m.id !== id);
    return { id };
  }
  requireValue(false, 'Unsupported route.', 404);
}
