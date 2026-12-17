import { existsSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJSON, root, loadConfig } from '../server/config.mjs';
import { PROVIDERS, harness } from '../server/harness.mjs';
import { report } from './doctor.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export async function setup(defaultDir, rawArgs) {
  const args = [...rawArgs];
  let dir = defaultDir;
  const remaining = [];
  while (args.length) {
    const flag = args.shift();
    if (flag === '--dir') {
      const value = args.shift();
      if (!value || value.startsWith('--')) throw Error('Choose a value for --dir');
      dir = resolve(value);
    } else {
      remaining.push(flag);
    }
  }
  if (
    ['local/config.json', 'local/operator.json', 'contentos.config.json'].some((f) => existsSync(resolve(dir, f))) ||
    process.env.CONTENTOS_LOCAL
  )
    throw Error('This studio already has settings. I left them alone. Run the doctor to check them.');
  const config = readJSON(resolve(root, 'config.example.json'));
  while (remaining.length) {
    const flag = remaining.shift(),
      value = remaining.shift();
    if (!value || value.startsWith('--')) throw Error('Choose a value for ' + flag);
    if (flag === '--folder') config.watchFolders.push(resolve(dir, value));
    else if (flag === '--provider' && PROVIDERS.includes(value)) config.harness.provider = value;
    else if (flag === '--port' && Number.isInteger(+value) && +value > 0 && +value <= 65535) config.server.port = +value;
    else throw Error('Choose --dir, --folder, --port or --provider (' + PROVIDERS.join(', ') + ').');
  }
  config.watchFolders = [...new Set(config.watchFolders)];
  writeFileSync(resolve(dir, 'contentos.config.json'), JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return loadConfig(dir, '');
}
if (import.meta.main) {
  try {
    const c = await setup(REPO_ROOT, process.argv.slice(2));
    report(await harness(c).status(), c);
  } catch (e) {
    console.error(e.code ? 'Could not write settings here.' : e.message);
    process.exitCode = 1;
  }
}
