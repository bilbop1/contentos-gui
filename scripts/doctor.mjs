import { loadConfig } from '../server/config.mjs';
import { harness, which } from '../server/harness.mjs';
import { isMain, requireNode24 } from '../server/entrypoint.mjs';
import { probeTranscriber } from '../server/voice-window.mjs';
import { statSync } from 'node:fs';

const ffmpegHint = () =>
  process.platform === 'win32'
    ? 'Install FFmpeg (e.g. winget install Gyan.FFmpeg) and reopen your shell.'
    : process.platform === 'darwin'
      ? 'Install FFmpeg (e.g. brew install ffmpeg).'
      : 'Install FFmpeg with your package manager (e.g. sudo apt install ffmpeg).';

export function report(s, c) {
  const port = Number(process.env.PORT ?? c.server.port);
  console.log('Node.js ' + process.version + ' (OK)');
  console.log('ContentOS GUI at http://127.0.0.1:' + port + '/');
  console.log('T3 Code ' + (s.t3 ? 'found' : 'not detected'));
  for (const tool of s.clis) console.log(tool.label, !tool.installed ? 'not found' : tool.signedIn === 'ready' ? 'signed in' : tool.signedIn === 'signed_out' ? 'sign in first' : 'installed, sign-in unconfirmed');
  console.log(s.explain);
  for (const option of s.installChoices) console.log('Only with your OK:', option.command, 'then', option.then);
  for (const option of s.signInChoices) console.log('Sign in with', option.command);
  if (!c.artifacts && !c.watchFolders?.length) console.log('Add a video folder to watchFolders in contentos.config.json.');
  for (const f of c.watchFolders ?? []) if (!statSync(f, { throwIfNoEntry: false })?.isDirectory()) console.log('A video folder is missing. Check watchFolders.');
  let missingVideoTool = false;
  for (const tool of ['ffmpeg', 'ffprobe']) {
    if (!which(c.tools[tool]) && !statSync(c.tools[tool], { throwIfNoEntry: false })?.isFile()) {
      console.log('Video tools need ' + tool + ' on this computer.');
      missingVideoTool = true;
    }
  }
  if (missingVideoTool) console.log('Install hint: ' + ffmpegHint());
  if (s.transcriber) {
    if (s.transcriber.ready) {
      console.log('Voice-to-text: ready (' + s.transcriber.mode + ')');
    } else {
      console.log('Voice-to-text: not ready (' + s.transcriber.reason + ')');
      if (s.transcriber.installHint) console.log('Install hint: ' + s.transcriber.installHint);
    }
  }
}
if (isMain(import.meta.url)) {
  requireNode24();
  const c = loadConfig(process.cwd());
  const port = Number(process.env.PORT ?? c.server.port);
  let status;
  try {
    const r = await fetch('http://127.0.0.1:' + port + '/api/setup/status', { redirect: 'error', signal: AbortSignal.timeout(12000) });
    if (r.ok) status = await r.json();
  } catch {}
  if (!status) console.log('The server did not answer. Checking this folder directly.');
  if (!status) {
    const [h, transcriber] = await Promise.all([harness(c).status(), probeTranscriber(c)]);
    status = { ...h, transcriber };
  }
  report(status, c);
  try {
    const r = await fetch('http://127.0.0.1:' + port + '/api/inbox?refresh=1', {redirect:'error',signal:AbortSignal.timeout(30000)});
    const box = await r.json();
    if (!r.ok || !box.complete || !Array.isArray(box.freshness)) throw Error();
    for (const row of box.freshness) console.log('Withheld', row.id, row.reason);
    console.log('Cut freshness checks flagged', box.freshness.length);
    if (box.freshness.length) process.exitCode = 1;
    if (box.concepts) {
      console.log('Retired concepts list',box.concepts.source,'withheld',box.concepts.withheld.length);
      if (box.concepts.source === 'unavailable') process.exitCode = 1;
    }
    for (const gap of box.diagnostics?.missingProof ?? []) console.log('Missing comparison details',gap.id,gap.missing.join(', '));
    for (const c of box.verticals ?? []) if (c.yieldHealth) {
      const y = c.yieldHealth;
      console.log('First attempts',c.id,y.status,y.starts ? y.wins+'/'+y.starts : 'No usable results');
    }
  } catch { console.log('Cut freshness could not be checked.'); }
}
