const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { once } = require('node:events');
const { execFile, execFileSync } = require('node:child_process');
const { promisify } = require('node:util');
const execAsync = promisify(execFile);
const { createDesk } = require('../server/index.mjs');
const { loadConfig } = require('../server/config.mjs');
const { harness, runningIn, recipe } = require('../server/harness.mjs');
const { watched } = require('../server/watch.mjs');
function scratch(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'portable-'));
  t.after(async () => {
    if (t.app) {
      const closed = once(t.app, 'close');
      t.app.close();
      t.app.closeAllConnections();
      await closed;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}
test('the installer starts in a genuinely empty workspace, keeps settings private and never overwrites them', async (t) => {
  const dir = scratch(t);
  const setup = () => execFileSync(process.execPath, [join(__dirname, '../scripts/setup.mjs'), '--dir', dir], {
    cwd: dir, env: { ...process.env, PATH: '', CONTENTOS_LOCAL: '' }, windowsHide: true, encoding: 'utf8', stdio: 'pipe',
  });
  assert.match(setup(), /approve its installation/);
  const c = loadConfig(dir, '');
  assert.deepEqual([c.watchFolders, c.artifacts, c.editProjects, c.editInterpreter, c.sources, c.cards], [[], undefined, undefined, undefined, [], []]);
  assert.throws(setup, /left them alone/);
  const app = createDesk(undefined, { config: c, setupOptions: { env: { PATH: '', T3CODE_WORKSPACE: 'private' }, home: dir } });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.app = app;
  const get = async (path) => {
    const r = await fetch('http://127.0.0.1:' + app.address().port + path);
    assert.equal(r.status, 200, path);
    return r.json();
  };
  const s = await get('/api/setup/status');
  assert.deepEqual([s.guiOnly, s.t3, s.portable, s.installChoices.length, s.state], [true, true, true, 3, 'needs_cli_authorization']);
  assert.ok(!JSON.stringify(s).includes(dir) && !JSON.stringify(s).includes('private'));
  assert.equal((await get('/api/portfolio')).queue.configured, false);
  assert.deepEqual((await get('/api/inbox')).items, []);
  assert.deepEqual((await get('/api/edit/projects')).projects, []);
  assert.equal((await get('/api/nudge/status')).enabled, false);
});
test('CLI detection distinguishes the host from note readers and honors the selected provider', async (t) => {
  const home = scratch(t);
  const env = { PATH: home, GEMINI_API_KEY: 'x' };
  const make = (name) => fs.writeFileSync(join(home, name + (process.platform === 'win32' ? '.exe' : '')), '', { mode: 0o700 });
  make('t3');
  const calls = [];
  const exec = async (file, args) => {
    calls.push(args.join(' '));
    return { code: 0, stdout: file.includes('codex') ? 'Logged in' : '{"loggedIn":false}' };
  };
  const check = (provider) => harness({ harness: { provider } }, { home, env, exec });
  const absent = await check('auto').status();
  assert.ok(absent.t3 && absent.guiOnly);
  assert.deepEqual(calls, []);
  for (const tool of ['codex', 'claude', 'gemini']) make(tool);
  assert.equal((await check('auto').status()).provider, 'codex-cli');
  assert.equal((await check('claude-cli').status()).state, 'needs_cli_sign_in');
  assert.equal((await check('gemini-cli').status()).provider, 'gemini-cli');
  assert.equal(await check('off').reader(), null);
  assert.ok(calls.every((x) => ['login status', 'auth status'].includes(x)));
  assert.equal(runningIn({ CLAUDECODE: '1', CODEX_THREAD_ID: 'x', GEMINI_CLI: '1', T3CODE_HOME: 'x' }).length, 4);
  assert.ok(recipe('codex-cli').args.includes('read-only'));
  assert.ok(recipe('claude-cli').args.includes('--tools'));
  assert.ok(recipe('gemini-cli').args.includes('-p'));
});
test('watched folders stay read-only and exclude studio exports, including duplicate file names', async (t) => {
  const dir = scratch(t);
  for (const sub of ['first', 'second', 'exports']) {
    fs.mkdirSync(join(dir, sub));
    fs.writeFileSync(join(dir, sub, 'one.mp4'), 'sample');
  }
  const before = fs.readdirSync(dir, { recursive: true });
  const r = await watched([dir], { skip: [join(dir, 'exports')] });
  assert.equal(new Set(r.items.map((i) => i.id)).size, 2);
  assert.deepEqual(fs.readdirSync(dir, { recursive: true }), before);
});

test('localhost GET redirects 307 to 127.0.0.1, setup --check reports tools, and doctor honors PORT', async (t) => {
  const dir = scratch(t);
  const c = loadConfig(dir, '');
  const app = createDesk(dir, { config: c });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.app = app;
  const port = app.address().port;
  const { request } = require('node:http');
  const req = request('http://127.0.0.1:' + port + '/edit?tab=watch', {
    method: 'GET',
    headers: { Host: 'localhost:' + port },
  });
  req.end();
  const [res] = await once(req, 'response');
  res.resume();
  assert.equal(res.statusCode, 307);
  assert.equal(res.headers.location, 'http://127.0.0.1:' + port + '/edit?tab=watch');

  // P1-12: Defensive localhost redirect rejects off-host //evil.com, backslash, and localhost.evil.com
  const sendRaw = async (path, hostHeader) => {
    const r = request('http://127.0.0.1:' + port + path, { method: 'GET', headers: { Host: hostHeader } });
    r.end();
    const [resp] = await once(r, 'response');
    resp.resume();
    return resp;
  };
  const evilPath = await sendRaw('//evil.com', 'localhost:' + port);
  assert.equal(evilPath.statusCode, 400);
  assert.equal(evilPath.headers.location, undefined);
  const slashPath = await sendRaw('/\\evil.com', 'localhost:' + port);
  assert.equal(slashPath.statusCode, 400);
  assert.equal(slashPath.headers.location, undefined);
  const evilHost = await sendRaw('/', 'localhost.evil.com:' + port);
  assert.equal(evilHost.statusCode, 403);
  assert.equal(evilHost.headers.location, undefined);

  // setup --check does not write contentos.config.json and reports Node + voice-to-text status
  const out = execFileSync(process.execPath, [join(__dirname, '../scripts/setup.mjs'), '--dir', dir, '--check'], {
    cwd: dir, env: { ...process.env, CONTENTOS_LOCAL: '' }, windowsHide: true, encoding: 'utf8', stdio: 'pipe',
  });
  assert.match(out, /Node\.js v\d+/);
  assert.match(out, /Voice-to-text:/);
  assert.equal(fs.existsSync(join(dir, 'contentos.config.json')), false);

  // doctor honors process.env.PORT and talks to the running server
  const { stdout: doc } = await execAsync(process.execPath, [join(__dirname, '../scripts/doctor.mjs')], {
    cwd: dir, env: { ...process.env, PORT: String(port), CONTENTOS_LOCAL: '' }, windowsHide: true, encoding: 'utf8',
  });
  assert.match(doc, new RegExp('127\\.0\\.0\\.1:' + port));
  assert.doesNotMatch(doc, /server did not answer/);
});

test('agent/init.mjs produces 0 sample brands and survives missing git user.name; discover normalizes drive roots and redacts sessions', (t) => {
  const dir = scratch(t);
  fs.mkdirSync(join(dir, 'local'), { recursive: true });
  fs.writeFileSync(join(dir, 'local', 'discovery.json'), JSON.stringify({ sources: [] }));
  fs.writeFileSync(
    join(dir, 'local', 'answers.json'),
    JSON.stringify({
      label: 'Test Studio',
      cards: [{ id: 'north', name: 'North', handles: { youtube: '@north' } }],
    }),
  );
  execFileSync(process.execPath, [join(__dirname, '../agent/init.mjs')], {
    cwd: dir,
    env: { ...process.env, GIT_CONFIG_GLOBAL: join(dir, 'empty.gitconfig'), GIT_CONFIG_NOSYSTEM: '1', CONTENTOS_LOCAL: '' },
    windowsHide: true,
    encoding: 'utf8',
    stdio: 'pipe',
  });
  const cfg = loadConfig(dir, '');
  assert.equal(cfg.artifacts, undefined);
  assert.deepEqual(cfg.watchFolders, []);
  assert.equal(cfg.cards.length, 1);

  // discover helpers: Windows drive root normalization & redacted scanSessions
  const { normalizeRoot, scanSessions } = require('../agent/discover.mjs');
  if (process.platform === 'win32') {
    const drive = ['D', ':'].join('');
    assert.equal(normalizeRoot(drive + '"'), drive + '\\');
    assert.equal(normalizeRoot(drive), drive + '\\');
  }
  const fakeHome = scratch(t);
  fs.mkdirSync(join(fakeHome, '.claude'), { recursive: true });
  const fakeSecret = ['sk', 'demo', 'redacted', 'value', '1234567890'].join('-');
  const myShowPath = join(fakeHome, 'MyShow');
  fs.writeFileSync(
    join(fakeHome, '.claude', 'history.jsonl'),
    JSON.stringify({ project: myShowPath, display: 'Polish the opening cut' }) + '\n' +
      JSON.stringify({ project: fakeSecret }) + '\n',
  );
  fs.writeFileSync(join(fakeHome, '.claude', 'oauth_creds.json'), '{"note":"OAUTH_SENTINEL"}');
  fs.writeFileSync(join(fakeHome, '.claude', 'settings.json'), '{"note":"SETTINGS_SENTINEL"}');
  const scanned = scanSessions(fakeHome);
  assert.equal(scanned.length, 1);
  assert.equal(scanned[0].source, 'claude-code');
  assert.equal(scanned[0].projectPath, myShowPath);
  assert.deepEqual(scanned[0].snippets, ['Polish the opening cut']);
  assert.ok(!JSON.stringify(scanned).includes(fakeSecret));
  assert.ok(!JSON.stringify(scanned).includes('OAUTH_SENTINEL'));
  assert.ok(!JSON.stringify(scanned).includes('SETTINGS_SENTINEL'));
});

test('P1-9 / P1-10: single-project export pairing rejects prefix collision (alpha vs alphabet-final) and isMain works through symlink/junction', (t) => {
  const { discover, exportMatchesProject } = require('../agent/discover.mjs');
  // P1-9: exact stem / '-' / '_' / space boundary match unconditionally
  assert.equal(exportMatchesProject('alphabet-final.mp4', 'alpha.prproj'), false);
  assert.equal(exportMatchesProject('alpha.mp4', 'alpha.prproj'), true);
  assert.equal(exportMatchesProject('alpha-final.mp4', 'alpha.prproj'), true);
  assert.equal(exportMatchesProject('alpha_v2.mp4', 'alpha.prproj'), true);
  assert.equal(exportMatchesProject('alpha final.mp4', 'alpha.prproj'), true);

  const projDir = scratch(t);
  fs.writeFileSync(join(projDir, 'alpha.prproj'), 'premiere');
  fs.writeFileSync(join(projDir, 'alphabet-final.mp4'), 'unrelated-video');
  const rep1 = discover({ roots: [projDir], checkTools: false, probe: false, write: false });
  assert.equal(rep1.editProjects.length, 1);
  assert.equal(rep1.editProjects[0].newestExport, null);

  fs.writeFileSync(join(projDir, 'alpha-final.mp4'), 'matched-video');
  const rep2 = discover({ roots: [projDir], checkTools: false, probe: false, write: false });
  assert.equal(rep2.editProjects.length, 1);
  assert.match(rep2.editProjects[0].newestExport?.file ?? '', /alpha-final\.mp4$/);

  // P1-10: isMain resolves symlinks / Windows directory junctions via realpathSync
  const linkBase = scratch(t);
  const realDir = join(linkBase, 'real');
  const linkDir = join(linkBase, 'linked');
  fs.mkdirSync(realDir, { recursive: true });
  const entryUrl = require('node:url').pathToFileURL(join(__dirname, '../server/entrypoint.mjs')).href;
  fs.writeFileSync(
    join(realDir, 'check.mjs'),
    `import { isMain } from ${JSON.stringify(entryUrl)};\nconsole.log(JSON.stringify({ main: isMain(import.meta.url) }));\n`,
  );
  fs.symlinkSync(realDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
  const out = execFileSync(process.execPath, [join(linkDir, 'check.mjs')], {
    windowsHide: true,
    encoding: 'utf8',
    stdio: 'pipe',
  }).trim();
  assert.deepEqual(JSON.parse(out), { main: true });
});
