import { rename } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

// Windows can refuse an atomic replacement while a concurrent reader has the
// destination open. Retry only that rename, never the edit or message send.
export async function replaceState(temp, file, move = rename) {
  for (let delay = 8; ; delay *= 2) {
    try { return await move(temp, file); }
    catch (e) {
      if (delay > 128 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      await sleep(delay);
    }
  }
}
