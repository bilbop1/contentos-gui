const test = require('node:test'),
  assert = require('node:assert/strict');
const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require('node:fs');
const { join } = require('node:path'),
  { tmpdir } = require('node:os');
const { execFileSync } = require('node:child_process');
const { inspect, scan } = require('../scripts/privacy-check.mjs');
const { loadConfig, display } = require('../server/config.mjs');
const { portfolio } = require('../server/portfolio.mjs');
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'local'));
  return dir;
}
test('privacy rejects private paths, networks, secrets and folded brand aliases', () => {
  for (const value of [
    'Q' + ':/studio',
    'C' + ':\\clips',
    '/Us' + 'ers/one',
    '/Vol' + 'umes/disk',
    'desk.demo.t' + 's.net',
    '100.' + '97.1.1',
    '172.' + '22.4.5',
    '10.' + '1.1.5',
    '192.' + '168.0.4',
    'api_' + 'key = "pretend-value"',
    ['gh', 'p_'].join('') + 'x'.repeat(32),
    'NORTH-field',
    'NorthField',
  ])
    assert.ok(inspect('guide.md', value, ['North Field']), value);
  assert.equal(inspect('guide.md', 'Polish the harmless wording.'), undefined);
  assert.equal(scan().issues.length, 0);
});
test('check index even when worktree has a clean replacement', (t) => {
  const cwd = scratch(t),
    git = (...args) =>
      execFileSync('git', args, {
        cwd,
        windowsHide: true,
        env: {
          ...process.env,
          GIT_INDEX_FILE: join(cwd, '.git/index'),
          GIT_DIR: join(cwd, '.git'),
          GIT_WORK_TREE: cwd,
        },
      });
  git('init', '-q');
  const file = join(cwd, 'sample');
  writeFileSync(file, 'Z' + ':/private');
  git('add', 'sample');
  writeFileSync(file, 'ok');
  assert.equal(scan(cwd).issues.length, 1);
  git('add', 'sample');
  assert.deepEqual(scan(cwd).issues, []);
  writeFileSync(file, 'Z' + ':/private');
  assert.equal(scan(cwd).issues.length, 1);
});
test('fresh default, strict keys, local module and display boundary', async (t) => {
  const dir = scratch(t),
    file = join(dir, 'local/config.json');
  assert.deepEqual((await portfolio(loadConfig(dir, ''))()).projects, []);
  for (const config of [{ server: { prt: 1 } }, { sources: [{ id: 'q', kind: 'other', label: 'x' }] }]) {
    writeFileSync(file, JSON.stringify(config));
    assert.throws(() => loadConfig(dir, ''));
  }
  writeFileSync(
    join(dir, 'local/example.mjs'),
    'export function read(){return {available:true,gate:"Local"}}',
  );
  writeFileSync(
    file,
    JSON.stringify({ sources: [{ id: 'q', kind: 'module', module: 'local/example.mjs', label: 'Example' }] }),
  );
  const c = loadConfig(dir, '');
  assert.equal((await portfolio(c)()).projects[0].gate, 'Local');
  assert.equal(JSON.stringify(display(c)).includes('example.mjs'), false);
});

test('private paths, keys and blocked terms are caught in both content and filenames', () => {
  assert.equal(inspect('docs/' + 'C' + ':\\private.md', ''), 'path');
  assert.equal(inspect('notes.md', '-----BEGIN ' + 'PRIVATE KEY-----'), 'credential');
  assert.equal(inspect('local/config.json', '{}'), 'private file');
  assert.equal(inspect('settings.json', '{"model":"small"}'), undefined);
});
