import { mkdirSync, existsSync, writeFileSync, cpSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { readJSON, loadConfig } from '../server/config.mjs';
import { store } from '../server/store.mjs';
import { requireNode24 } from '../server/entrypoint.mjs';

requireNode24();

const found = readJSON('local/discovery.json');
const {
  label,
  cards,
  sources = found.sources,
  mediaRoots = [],
  settings = {},
  blocked = [],
} = readJSON('local/answers.json');
if (existsSync('local/config.json') || existsSync('local/operator.json'))
  throw Error('Already initialized. Edit the ignored overlay only.');
if (!Array.isArray(cards) || !label) throw Error('Supply operator label and cards');
const backup = 'local/.backup/' + Date.now();
mkdirSync(backup, { recursive: true });
for (const path of ['brands', 'denylist.txt'])
  if (existsSync('local/' + path)) cpSync('local/' + path, backup + '/' + path, { recursive: true });
mkdirSync('local/brands', { recursive: true });
const write = (file, value) =>
  writeFileSync(file, JSON.stringify(value, null, 2), { flag: 'wx', mode: 0o600 });
const brands = cards.map((b) => {
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(b.id)) throw Error('Use a simple brand id');
  const file = 'local/brands/' + b.id + '.json';
  write(file, b);
  return file;
});
let author = '';
try {
  author = execFileSync('git', ['config', 'user.name'], {
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
} catch {
  author = '';
}
if (!author) author = label || process.env.USER || process.env.USERNAME || 'Owner';
writeFileSync(
  'local/denylist.txt',
  [
    ...new Set([
      ...blocked,
      ...cards.flatMap((b) => [b.name, ...Object.values(b.handles)]),
      ...sources.map((s) => s.label),
    ]),
  ].join('\n') + '\n',
  { flag: 'wx', mode: 0o600 },
);
const cfg = {
  configVersion: 1,
  operator: { label, author },
  sources,
  brands,
  mediaRoots,
  ...settings,
};
// Never inherit defaults.artifacts (sample channels) into a real initialized desk.
if (!cfg.artifacts && !cfg.watchFolders) cfg.watchFolders = [];
write('local/config.json', cfg);
const config = loadConfig();
store(config.dataDir, config.cards).close();
console.log('Configured', cards.length, 'brand cards and', sources.length, 'sources');
