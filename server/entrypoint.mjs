import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function canonicalPath(p) {
  const abs = resolve(p);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

export function isMain(metaUrl) {
  if (!process.argv[1]) return false;
  const entry = canonicalPath(process.argv[1]);
  const self = canonicalPath(fileURLToPath(metaUrl));
  return process.platform === 'win32' ? entry.toLowerCase() === self.toLowerCase() : entry === self;
}

export function requireNode24() {
  const major = Number(String(process.versions.node || '0').split('.')[0]);
  if (!Number.isFinite(major) || major < 24) {
    console.error(
      'ContentOS GUI needs Node.js 24 or newer (this computer is running Node ' +
        process.version +
        '). Update Node.js from https://nodejs.org and try again.',
    );
    process.exit(1);
  }
}
