import { project, queueStatus } from './sources/index.mjs';

// Share a probe across tabs, including when a node is offline.
export function portfolio(config, execute) {
  let pending, cached;
  return async function readPortfolio() {
    if (pending) return pending;
    if (cached && Date.now() - cached.checkedAt < 10000) return cached;
    const sampledAt = Date.now();
    pending = Promise.all([
      Promise.all(config.sources.map(s => project(s,execute))),
      queueStatus(config,execute).catch(() => ({ available: false })),
    ]).then(([projects, queue]) => {
      cached = { sampledAt, checkedAt: Date.now(), projects, queue };
      return cached;
    }).finally(() => { pending = null; });
    return pending;
  };
}
