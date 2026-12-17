const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { once } = require('node:events');
const { execFileSync } = require('node:child_process');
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
