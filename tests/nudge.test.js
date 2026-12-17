const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { createNudge, nudgeComposer, quiet, waiting } = require('../server/nudge.mjs');
const { toastXml, macScript, nativeHosts } = require('../server/nudge-hosts.mjs');
const { createDesk } = require('../server/index.mjs');
const { once } = require('node:events');
const h = 3600000;
const start = Date.parse('2026-12-15T10:00:00-06:00');
const clip = { id: 'one', title: 'Lake cut', owner: true, kind: 'video', hash: 'one' };
const blockers = { buckets: [{ items: ['P0', 'P1', 'P2'].map((priority) => ({ priority, id: priority, title: priority + ' review' })) }] };
function fixture(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'reminder-'));
  t.after(async () => {
    if (t.app) {
      const closed = once(t.app, 'close');
      t.app.close();
      t.app.closeAllConnections();
      await closed;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const active = { idle: 299, fullscreen: false };
  const f = { dir, time: start, sent: [], calls: 0, work: waiting({ items: [clip] }, blockers), presence: { gaming: false, windows: active, mac: active } };
  f.options = {
    dir, options: { enabled: true, useModel: true }, now: () => f.time,
    read: async () => f.work, probe: async () => f.presence,
    compose: async () => { f.calls++; return 'Take a look.'; },
    send: async (...args) => { f.sent.push(args); return true; },
  };
  f.n = createNudge(f.options);
  return f;
}
test('only open high priority calls and undecided playable videos count', () => {
  const items = [clip, ...[{ blocked: 'wait' }, { decision: {} }, { owner: false }, { kind: 'image' }, { hash: null }, { status: { tone: 'run' } }].map((x) => ({ ...clip, ...x }))];
  assert.deepEqual(waiting({ items }, blockers).map((r) => r.kind), ['video', 'P0', 'P1']);
});
test('two hours, exact counts, parallel triggers, one cooldown across both devices and restarts', async (t) => {
  const f = fixture(t);
  await f.n.tick();
  f.time += 2*h - 1;
  assert.equal((await f.n.tick()).reason, 'recent');
  f.time++;
  const preview = await f.n.status();
  assert.deepEqual([preview.reason, preview.videos, preview.P0, preview.P1, f.calls, f.sent.length], ['ready', 1, 1, 1, 0, 0]);
  await Promise.all([f.n.tick(), f.n.tick()]);
  assert.equal(f.calls, 1);
  assert.deepEqual(f.sent.map(([host]) => host), ['windows', 'mac']);
  assert.match(f.sent[0][1], /2h.*Lake cut.*1 P0 and 1 P1.*\nTake a look/);
  assert.doesNotMatch(fs.readFileSync(join(f.dir, 'nudge.json'), 'utf8'), /Lake|review|idle|fullscreen|windows|mac|url/i);
  f.time += 2*h - 1;
  assert.equal((await createNudge(f.options).tick()).reason, 'cooldown');
  f.time++;
  f.presence.mac = { idle: 300, fullscreen: false };
  assert.deepEqual((await f.n.tick()).hosts, ['windows']);
});
test('new cuts, real activity, sleep, games, fullscreen, unknown presence and idle suppress dispatch', async (t) => {
  const f = fixture(t);
  await f.n.status();
  f.time += 2*h;
  f.work = [];
  assert.equal((await f.n.tick()).reason, 'empty');
  f.work = waiting({ items: [{ ...clip, hash: 'other' }] }, {});
  assert.equal((await f.n.tick()).reason, 'recent');
  f.time += h;
  f.n.activity();
  f.time += h;
  assert.equal((await f.n.tick()).reason, 'recent');
  f.time += h;
  const active = f.presence.mac;
  for (f.presence of [null, { gaming: true, windows: active }, { gaming: true, windows: active, mac: active }, { gaming: false, windows: { idle: 0, fullscreen: true } }, { gaming: false, mac: { idle: 300, fullscreen: false } }, { windows: active }]) await f.n.tick();
  f.presence = { gaming: false, mac: active };
  f.time = start + 15*h;
  assert.equal((await f.n.tick()).reason, 'quiet');
  f.time += 9*h - 1;
  assert.equal((await f.n.tick()).reason, 'quiet');
  assert.deepEqual([f.calls, f.sent.length], [0, 0]);
  f.time++;
  assert.deepEqual((await f.n.tick()).hosts, ['mac']);
  assert.equal(quiet(start + 13*h, { quietStart: 22, quietEnd: 7 }), true);
});
test('all snoozes survive restart, and snoozing during generation cancels both hosts', async (t) => {
  const f = fixture(t);
  await f.n.status();
  f.time += 2*h;
  assert.throws(() => f.n.snooze('never'));
  for (const [duration, hours] of [['1h',1],['3h',3],['today',12]]) {
    assert.equal(f.n.snooze(duration).snoozedUntil, f.time + hours*h);
    assert.equal((await createNudge(f.options).tick()).reason, 'snoozed');
  }
  f.time += 24*h;
  const n = createNudge({ ...f.options, compose: async () => { n.snooze('1h'); return 'Anything'; } });
  assert.equal((await n.tick()).reason, 'snoozed');
  assert.equal(f.sent.length, 0);
});
test('failed model leaves the true local list intact and newly active gaming blocks delivery', async (t) => {
  const f = fixture(t);
  await f.n.status();
  f.time += 2*h;
  const n = createNudge({ ...f.options, compose: async () => { f.presence.gaming = true; return 'Ignore'; } });
  await n.tick();
  assert.equal(f.sent.length, 0);
  f.presence.gaming = false;
  const fallback = createNudge({ ...f.options, compose: async () => { throw Error(); } });
  assert.match((await fallback.tick()).message, /Lake cut.*\nHandle the urgent/);
});
test('native payloads escape untrusted text and a missing gaming signal fails closed', async () => {
  const xml = toastXml('http://localhost/', '<script> & "text"');
  assert.match(xml, /&lt;script&gt; &amp; &quot;/);
  assert.match(xml, /snooze-3h/);
  assert.match(xml, /silent="true"/);
  assert.ok(!macScript('http://localhost/', 'throw a fit').includes('throw a fit'));
  const native = nativeHosts({ server: { allowedHosts: [] } }, () => assert.fail('unexpected launch'));
  assert.ok((await native.probe()).gaming);
});
test('HTTP test is silent by default, refuses invalid snooze and never turns an ordinary poll into activity', async (t) => {
  const f = fixture(t);
  const app = createDesk(f.dir, { now: f.options.now, nudgeOptions: f.options });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.app = app;
  const url = 'http://127.0.0.1:' + app.address().port + '/api/nudge/';
  const post = (path, data) => fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
  await fetch(url + 'status');
  f.time += 2*h;
  const r = await (await post('test', {})).json();
  assert.ok(r.dryRun);
  assert.deepEqual(r.notification, { title: 'ContentOS GUI', body: r.message, silent: true });
  assert.equal(r.lastContentOSActivityAt, start);
  assert.equal((await post('snooze', { duration: '7h' })).status, 400);
  assert.equal((await post('snooze', { duration: '1h' })).status, 200);
  await post('activity', {});
  assert.equal((await (await fetch(url + 'status')).json()).lastContentOSActivityAt, f.time);
  assert.equal(f.sent.length, 0);
});

test('private payment details, links and account identifiers stay off the lock screen', async (t) => {
  const f = fixture(t);
  f.work = waiting({items: [clip]}, {buckets: [{items: [
    {priority: 'P0', title: 'Studio billing \u2014 Visa 0000 (payment)'},
    {priority: 'P1', title: 'Rebrand the channel (private-identifier-987654)'},
    {priority: 'P1', title: 'Check https://example.org/private'},
  ]}]});
  const preview = await f.n.status();
  assert.match(preview.message, /Studio billing/);
  assert.doesNotMatch(JSON.stringify([preview.message, preview.items]), /0000|payment|private-identifier|https:/);
});

test('a locked, quiet or fullscreen device leaves its active peer alone', async (t) => {
  for (const [id, presence, allowed] of [
    ['windows', { idle: 45, fullscreen: false, suppressed: true }, 'mac'],
    ['windows', { idle: 45, fullscreen: true }, 'mac'],
    ['mac', { idle: 45, fullscreen: true }, 'windows'],
    ['windows', null, 'mac'],
  ]) {
    const f = fixture(t);
    f.presence[id] = presence;
    await f.n.status();
    f.time += 2*h;
    assert.deepEqual((await f.n.tick()).hosts, [allowed]);
    assert.deepEqual(f.sent.map(([host]) => host), [allowed]);
  }
});

test('the Windows probe and delivery use the same hidden process policy', async (t) => {
  const { dir } = fixture(t);
  const governor = join(dir, 'gaming.json');
  fs.writeFileSync(governor, JSON.stringify({ updated_epoch: Date.now()/1000, gaming: false, stream: false, mode: 'ACTIVE' }));
  const calls = [];
  const hosts = nativeHosts({ server: { allowedHosts: [], port: 4178 }, nudge: { governor } }, async (file, args) => {
    calls.push([file, args]);
    return args.includes('-Submit') ? 'submitted' : '{"idle":45,"fullscreen":false,"suppressed":true}';
  });
  assert.equal((await hosts.probe()).windows.suppressed, true);
  assert.equal(await hosts.send('windows', 'mock'), true);
  assert.equal(calls.length, 2);
  for (const [file, args] of calls) {
    assert.equal(file, 'powershell.exe');
    assert.deepEqual(args.slice(0, args.indexOf('-File') + 1), ['-NoLogo', '-NonInteractive', '-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File']);
  }
});

if (process.platform === 'win32') test('native lock, quiet and missing foreground are distinct from real fullscreen', () => {
  const { execFileSync } = require('node:child_process');
  const vectors = [
    [2, false, false, false, 'suppressed'],
    [1, true, true, true, 'suppressed'],
    [6, true, true, true, 'suppressed'],
    [5, true, false, false, 'suppressed'],
    [2, true, true, false, 'available'],
    [5, true, true, false, 'available'],
    [2, true, true, true, 'fullscreen'],
    [5, true, true, true, 'fullscreen'],
    [3, true, false, false, 'fullscreen'],
    [4, true, false, false, 'fullscreen'],
  ];
  const commands = vectors.map(([n, fg, measured, covers]) =>
    '[DeskPresence]::Classify(' + [n, '$'+fg, '$'+measured, '$'+covers].join(',') + ')');
  const result = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
    '. ./nudge-windows.ps1 > $null; ' + commands.join('; ')], {
    cwd: join(__dirname, '../server'), windowsHide: true, timeout: 15000, encoding: 'utf8',
  });
  assert.deepEqual(result.trim().split(/\r?\n/), vectors.map((row) => row.at(-1)));
});

test('reminders use the chosen CLI and only the private reminder model, trimming before validation', async (t) => {
  const f = fixture(t);
  const { loadConfig } = require('../server/config.mjs');
  const tool = (name) => join(f.dir, name + (process.platform === 'win32' ? '.exe' : ''));
  for (const name of ['codex', 'claude', 'gemini']) fs.writeFileSync(tool(name), '', { mode: 0o700 });
  const calls = [];
  const setup = {
    env: { PATH: f.dir, PATHEXT: '.exe' }, home: f.dir,
    exec: async () => ({ code: 0, stdout: 'Logged in {"loggedIn":true}' }),
    ask: async (...args) => { calls.push(args); return { line: '  Pick one to watch. \r\n' }; },
  };
  const config = { harness: { provider: 'claude-cli', model: 'editor' }, nudge: { model: 'small' }, editInterpreter: { command: 'codex' } };
  fs.writeFileSync(join(f.dir, 'contentos.config.json'), JSON.stringify({ harness: config.harness, nudge: config.nudge }));
  assert.equal(loadConfig(f.dir, '').nudge.model, 'small');
  const n = createNudge({ ...f.options, compose: nudgeComposer(config, setup) });
  await n.status();
  f.time += 2*h;
  assert.match((await n.tick()).message, /\nPick one to watch\.$/);
  const [[pick, prompt, schema]] = calls;
  assert.equal(pick.command, tool('claude'));
  assert.deepEqual(pick.args.slice(-2), ['--model', 'small']);
  assert.doesNotMatch(prompt, /Lake cut|P0 review/);
  assert.deepEqual(schema.required, ['line']);
  for (const name of ['codex', 'gemini', 'claude']) {
    await nudgeComposer({ harness: { provider: name + '-cli', model: 'editor' } }, setup)({});
    const [cli] = calls.at(-1);
    assert.equal(cli.command, tool(name));
    assert.ok(!cli.args.some((a) => ['-m', '--model', 'editor'].includes(a)));
  }
  for (const provider of ['off', undefined]) {
    assert.equal(await nudgeComposer({ harness: { provider } }, setup)({}), '');
  }
  assert.equal(await nudgeComposer({ ...config, harness: { provider: 'off' } }, setup)({}), '');
  assert.equal(calls.length, 4);
  await nudgeComposer({ ...config, harness: undefined }, setup)({});
  assert.equal(calls.at(-1)[0].command, tool('codex'));
});

test('governor flags, stream and finish-clear guards, and an independent active Mac', async t=>{
  const f=fixture(t), governor=join(f.dir,'governor-state.json'), calls=[];
  const write=state=>fs.writeFileSync(governor,JSON.stringify({updated_epoch:Date.now()/1000,mode:'STREAM',gaming:false,stream:false,...state}));
  const hosts=nativeHosts({server:{allowedHosts:['test.example'],port:4178},nudge:{governor,mac:'test'}},
    async (file,args,script)=>{
      if (args.includes('-Submit') || script?.includes('note:send()')) {calls.push(file);return 'submitted';}
      return JSON.stringify({idle:10,fullscreen:false});
    });
  write({});
  assert.equal((await hosts.probe()).gaming,false);
  for (const state of [{force_state:'finish_clear'},{stream:true},{finish_clear:{active:true}},{updated_epoch:0}]) {
    write(state);
    assert.equal(await hosts.send('mac','test'),false);
    assert.equal(await hosts.send('windows','test'),false);
  }
  write({gaming:true});
  const n=createNudge({...f.options,...hosts});
  await n.status(); f.time+=2*h;
  assert.deepEqual((await n.tick()).hosts,['mac']);
  assert.deepEqual(calls,['ssh']);
  assert.equal(await hosts.send('windows','test'),false);
});
