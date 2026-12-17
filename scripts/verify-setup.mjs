import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { once } from 'node:events';
import { loadConfig } from '../server/config.mjs';
import { createDesk } from '../server/index.mjs';
import { scan } from './privacy-check.mjs';

const run = (file, ...args) => execFileSync(file, args, { encoding: 'utf8', windowsHide: true });
if (+process.versions.node.split('.')[0] < 24) throw Error('Node 24 required');
const config = loadConfig();
if (run('git', 'status', '--porcelain', '--untracked-files=no').trim())
  throw Error('Tracked edits. Preserve them before updating.');
const report = scan(process.cwd(), config.denylist);
console.log('Privacy', report);
if (report.issues.length) throw Error('Privacy boundary failed');
for (const tool of [config.tools.ffmpeg, config.tools.ffprobe])
  console.log(run(tool, '-version').split('\n')[0]);
console.log(
  'NVENC advertised:',
  run(config.tools.ffmpeg, '-hide_banner', '-encoders').includes('h264_nvenc'),
);
for (const dir of config.mediaRoots) if (!existsSync(dir)) throw Error('Unavailable media root');
const tests = readdirSync('tests')
  .filter((f) => f.endsWith('.test.js'))
  .map((f) => 'tests/' + f);
const log = run(process.execPath, '--test', '--test-concurrency=1', ...tests);
console.log(log.trim().split('\n').slice(-8).join('\n'));
const server = createDesk(undefined, { config });
try {
  server.listen(config.server.port, config.server.host);
  await once(server, 'listening');
  for (const path of ['config', 'portfolio', 'shared', 'state']) {
    const res = await fetch('http://' + config.server.host + ':' + config.server.port + '/api/' + path);
    if (!res.ok) throw Error(path + ' failed');
    const data = await res.json();
    if (
      path === 'portfolio' &&
      (data.projects.some((p) => !p.available) || (config.queue.kind !== 'none' && !data.queue.available))
    )
      throw Error('Unavailable source or queue');
    if (path === 'shared')
      for (const row of data) {
        if (!row.episodes?.length) throw Error('No shared episodes');
        console.log(
          row.label,
          row.episodes.map((e) => e.episode),
        );
      }
    if (path === 'state') console.log(data.brands.length, 'workspace brands');
    console.log(path, res.status);
  }
} finally {
  server.close();
  server.closeAllConnections();
}
