import { loadConfig } from '../server/config.mjs';
import { harness, which } from '../server/harness.mjs';
import { statSync } from 'node:fs';

export function report(s, c) {
  console.log('ContentOS GUI at http://127.0.0.1:' + c.server.port + '/');
  console.log('T3 Code ' + (s.t3 ? 'found' : 'not detected'));
  for (const tool of s.clis) console.log(tool.label, !tool.installed ? 'not found' : tool.signedIn === 'ready' ? 'signed in' : tool.signedIn === 'signed_out' ? 'sign in first' : 'installed, sign-in unconfirmed');
  console.log(s.explain);
  for (const option of s.installChoices) console.log('Only with your OK:', option.command, 'then', option.then);
  for (const option of s.signInChoices) console.log('Sign in with', option.command);
  if (!c.artifacts && !c.watchFolders?.length) console.log('Add a video folder to watchFolders in contentos.config.json, then restart.');
  for (const f of c.watchFolders ?? []) if (!statSync(f, { throwIfNoEntry: false })?.isDirectory()) console.log('A video folder is missing. Check watchFolders.');
  for (const tool of ['ffmpeg', 'ffprobe']) if (!which(c.tools[tool]) && !statSync(c.tools[tool], { throwIfNoEntry: false })?.isFile()) console.log('Video tools need ' + tool + ' on this computer.');
}
if (import.meta.main) {
  const c = loadConfig(process.cwd());
  let status;
  try {
    const r = await fetch('http://127.0.0.1:' + c.server.port + '/api/setup/status', { redirect: 'error', signal: AbortSignal.timeout(12000) });
    if (r.ok) status = await r.json();
  } catch {}
  if (!status) console.log('The server did not answer. Checking this folder directly.');
  report(status ?? await harness(c).status(), c);
}
