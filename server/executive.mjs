import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { cardFor } from './video.mjs';

export async function hooks(c, brand) {
  const card = cardFor(c, brand);
  const file = card?.hookPlaybook && card.hookPlaybook !== 'default' ? card.hookPlaybook : c.hookPlaybook;
  let lines;
  if (file)
    try {
      const text = await readFile(file, 'utf8');
      lines = text
        .split(/^## 4-Line Charter.*$/im)[1]
        ?.split(/^## /m)[0]
        .match(/^[1-4]\. .+$/gm)
        ?.map((s) => s.replaceAll('**', ''));
    } catch {}
  const loaded = lines?.length === 4;
  return {
    loaded,
    items: [
      ...(loaded
        ? lines
        : [
            'Show the promised result and start solving it in the first ten seconds.',
            'Reveal a useful surprise immediately after the first payoff.',
            'Show the result before explaining it. Give each beat a stronger payoff.',
            'Save jokes and introductions until after the viewer gets value.',
          ]),
      'On-screen text clears platform controls.',
      'The decisive payoff stays in frame.',
      'Loop point checked.',
      'Cover frame chosen.',
    ],
  };
}

export async function executive(c, s, p) {
  let extras = {};
  if (c.executive)
    try {
      extras = await (await import(pathToFileURL(c.executive))).read();
    } catch {
      extras = {};
    }
  const rows = new Map(p.projects.map((r) => [r.id, { id: r.id, name: r.name, available: r.available }]));
  for (const b of s.brands) if (!rows.has(b.id)) rows.set(b.id, { id: b.id, name: b.name, available: true });
  const verticals = [...rows.values()].map((row) => {
    const variants = s.drafts.filter((d) => d.brand === row.id).flatMap((d) => d.variants);
    const approved = variants.filter((v) => v.checked && v.decision?.status === 'approved').length;
    const results = s.results.filter((r) => r.brand === row.id);
    const extra = Object.hasOwn(extras, row.id) ? extras[row.id] : null;
    const upgrade =
      extra?.upgrade ||
      (variants.some((v) => v.decision?.status === 'changes')
        ? 'Address requested changes'
        : variants.length > approved
          ? 'Review the next destination'
          : approved
            ? 'Verify the release decision'
            : 'Attach a master to a draft');
    return {
      ...row,
      approved,
      measured: new Set(results.map((r) => JSON.stringify([r.platform, r.handle, r.source]))).size,
      output: extra?.output ?? null,
      unit: extra?.unit,
      upgrade,
      decision: extra?.decision ?? null,
    };
  });
  const nodes = (p.queue.nodes ?? []).map((n) => ({
    name: n.name,
    pulse: !n.reachable
      ? 'unreachable'
      : n.gpuUsed
        ? 'active'
        : n.hold
          ? 'held'
          : n.gpuSlots
            ? 'idle'
            : 'unknown',
  }));
  return { asOf: p.sampledAt, verticals, nodes, decisions: verticals.filter((r) => r.decision).length };
}
