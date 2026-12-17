import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
function field(value, max = 160) {
  if (typeof value !== 'string' || !value.trim()) throw Error('Invalid source');
  return value.trim().slice(0, max);
}
function count(n) {
  if (!Number.isInteger(n) || n < 0) throw Error('Invalid capacity');
  return n;
}

async function manifest({ id, label: name, path }) {
  try {
    const data = JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
    if (data.project_id !== id) throw Error('Project mismatch');
    return {
      id,
      name: field(data.display_name),
      repo: field(data.repo),
      gate: field(data.operator_gate).split(/[\\/]/).pop(),
      limits: field(data.external_perimeter, 300),
      available: true,
    };
  } catch {
    return { id, name, available: false };
  }
}

async function gitHead({ id, label: name, repo: path }, execute) {
  const project = { id, name };
  try {
    const { stdout } = await execute(
      'git',
      ['--no-optional-locks', '-C', path, 'rev-parse', '--verify', 'HEAD'],
      { timeout: 5000, windowsHide: true },
    );
    const head = stdout.trim();
    if (!/^[a-f0-9]{40}$/.test(head)) throw Error('Invalid revision');
    return { ...project, head, available: true };
  } catch {
    return { ...project, available: false };
  }
}

// status reaps stale tickets and writes metrics. Isolate those writes from the real queue.
async function status({ path, labels }, execute, python) {
  const queue = await readFile(join(path, 'state', 'queue.json'), 'utf8');
  if (!Array.isArray(JSON.parse(queue).tickets)) throw Error('Queue unavailable');
  const dir = await mkdtemp(join(tmpdir(), 'contentos-status-'));
  try {
    await writeFile(join(dir, 'queue.json'), queue, { flag: 'wx', mode: 0o600 });
    const { stdout } = await execute(python, ['-B', join(path, 'sched.py'), 'status', '--json'], {
      timeout: 35000,
      windowsHide: true,
      env: { ...process.env, SCHED_STATE_DIR: dir },
    });
    const { tickets, ...data } = JSON.parse(stdout);
    const nodes = Object.entries(data)
      .filter(([, v]) => v && Object.hasOwn(v, 'gpu_used'))
      .map(([key, v]) => ({
        name: labels?.[key] ?? key,
        reachable: v.reachable !== false,
        gpuUsed: count(v.gpu_used),
        gpuSlots: v.gpu_slots != null ? count(v.gpu_slots) : v.caps ? count(v.caps.gpu) : null,
        ...(v.mode && { mode: field(v.mode), hold: !!v.gpu_hold }),
      }));
    if (!nodes.length) throw Error('No nodes');
    return {
      available: true,
      nodes,
      tickets: tickets.map((t) => ({
        name: field(t.name),
        lane: field(t.lane),
        kind: field(t.kind),
        state: field(t.state),
        node: t.node ? field(t.node) : null,
      })),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

import { pathToFileURL } from 'node:url';
async function adapter(s) {
  const m = await import(pathToFileURL(s.module));
  return m.read(s);
}
export async function project(s, execute = run) {
  try {
    if (s.kind === 'manifest') return manifest(s);
    if (s.kind === 'module') return { ...(await adapter(s)), id: s.id, name: s.label };
    return gitHead(s, execute);
  } catch {
    return { id: s.id, name: s.label, available: false };
  }
}
export async function queueStatus({ queue, tools }, execute = run) {
  if (queue.kind === 'none') return { available: false, configured: false };
  if (queue.kind === 'module') return adapter(queue);
  if (queue.kind === 'contentos-sched') return status(queue, execute, tools?.python ?? 'python');
  return { available: false };
}
