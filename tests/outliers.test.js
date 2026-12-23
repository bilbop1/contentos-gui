const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { once } = require('node:events');
const { outliers } = require('../server/outliers.mjs');
const { createDesk } = require('../server/index.mjs');
const { loadConfig } = require('../server/config.mjs');
const { clean } = require('../server/voice.mjs');
const { inspect } = require('../scripts/privacy-check.mjs');

const NOW = Date.parse('2027-03-20T17:00:00Z');
const rival = (logged_at, format, shares, extra) => ({ page: 'Dockside Meals', post: 'A post about ' + format, format, shares, logged_at, ...extra });

function world(t, pools, tidy = true) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'outliers-'));
  if (tidy) t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sources = Object.entries(pools).map(([id, pool]) => {
    const repo = join(dir, id);
    fs.mkdirSync(join(repo, 'data'), { recursive: true });
    if (pool !== undefined) fs.writeFileSync(join(repo, 'data', 'rival-pool.json'), typeof pool === 'string' ? pool : JSON.stringify(pool));
    return { id, label: 'Channel ' + id, kind: 'shared-channel', repo };
  });
  const config = { operator: { timeZone: 'America/Chicago' }, sources };
  const read = async (options) => {
    const out = await outliers(config, { now: () => NOW, ...options })();
    return Object.assign(out, { by: Object.fromEntries(out.channels.map((c) => [c.id, c])) });
  };
  return { dir, config, read };
}

test('pools older than seven days are flagged and fresh ones are not', async (t) => {
  const w = world(t, {
    fresh: { rivals: { a: rival('2027-03-01', 'soup', 10), b: rival('2027-03-13', 'soup', 20) } },
    stale: { rivals: { a: rival('2027-03-12', 'soup', 10) } },
    // Touching the file does not make old rivals new.
    touched: { updated_at: '2027-03-20', rivals: [rival('2027-03-01', 'soup', 10)] },
    exact: { updated_at: '2027-03-13T17:00:00Z', rivals: [rival(undefined, 'soup', 10)] },
    late: { updated_at: '2027-03-13T16:59:59Z', rivals: [rival(undefined, 'soup', 10)] },
    undated: { rivals: [rival('last week', 'soup', 10), rival('2027-02-30', 'soup', 1)] },
    future: { rivals: [rival('2027-06-01', 'soup', 10)] },
    empty: { updated_at: '2027-03-20', rivals: {} },
    missing: undefined, broken: '{ "rivals": ', shapeless: { hello: 1 },
  });
  const out = await w.read();
  assert.deepEqual(Object.fromEntries(out.channels.map((c) => [c.id, c.status])), {
    fresh: 'fresh', stale: 'stale', touched: 'stale', exact: 'fresh', late: 'stale', undated: 'undated', future: 'undated',
    empty: 'empty', missing: 'missing', broken: 'unreadable', shapeless: 'unreadable',
  });
  assert.ok(out.channels.every((c) => c.needsRefresh === (c.status !== 'fresh') && c.note && clean(c.note)));
  assert.deepEqual(out.summary, { channels: 11, fresh: 2, stale: 3, missing: 1, needsRefresh: 9 });
  assert.equal(out.maxAgeDays, 7);
  assert.deepEqual([out.by.fresh.ageDays, out.by.fresh.rivals, out.by.fresh.freshRivals], [7, 2, 1]);
  assert.equal(out.by.stale.ageDays, 8);
  assert.deepEqual([out.by.exact.freshRivals, out.by.late.freshRivals], [1, 0]);
  assert.equal((await w.read({ now: () => NOW + 86400000 })).by.fresh.status, 'stale');
});

test('the day is counted where the operator lives', async (t) => {
  const w = world(t, { one: { rivals: [rival('2027-03-13', 'soup', 10)] } });
  // Still March 20 in Chicago, already March 21 in UTC.
  assert.equal((await w.read({ now: () => Date.parse('2027-03-21T03:00:00Z') })).by.one.status, 'fresh');
});

test('winning formats rank by fresh proof first, then by the usual result', async (t) => {
  const w = world(t, { one: { rivals: [
    rival('2027-03-01', 'old_giant', 900), rival('2027-03-19', 'soup_closeup', 100), rival('2027-03-18', 'soup_closeup', 60),
    rival('2027-03-19', 'greeting', 300, { views: 9, post_url: 'https://example.com/post?id=4' }), rival('2027-03-19', 'quiet', 5), rival('2027-03-19', 'uncounted'),
  ] } });
  const { one } = (await w.read()).by;
  assert.equal(one.metric, 'shares');
  assert.deepEqual(one.archetypes.map((a) => a.format), ['greeting', 'soup closeup', 'quiet', 'uncounted', 'old giant']);
  assert.deepEqual(one.archetypes[1], { format: 'soup closeup', count: 2, fresh: 2, best: 100, median: 80 });
  assert.deepEqual(one.top[0], { title: 'A post about greeting', page: 'Dockside Meals', format: 'greeting', value: 300,
    link: 'https://example.com/post?id=4', timesMedian: 3, ageDays: 1, fresh: true });
  assert.deepEqual(one.top.map((r) => r.value), [300, 100, 60, 5, 900]);
});

test('named lists win, benchmark files count, and every connected channel is shown', async (t) => {
  const w = world(t, { one: { rivals: [rival('2027-03-01', 'soup', 10)] }, two: undefined });
  fs.mkdirSync(join(w.dir, 'two', 'benchmarks'));
  fs.writeFileSync(join(w.dir, 'two', 'benchmarks', 'benchmark.json'),
    '\uFEFF' + JSON.stringify({ captured_at: '2027-03-19T10:00:00Z', videos: [{ title: 'Fog horn', channel: 'Coast Films', pattern: 'mystery', views: 50000 }] }));
  const picked = join(w.dir, 'picked.json');
  fs.writeFileSync(picked, JSON.stringify({ rivals: [rival('2027-03-19', 'pie', 4)] }));
  w.config.rivalPools = [{ id: 'one', path: picked }, { id: 'extra', path: join(w.dir, 'absent.json') }];
  const out = await w.read({ channels: async () => [{ id: 'one', label: 'Harbor Kitchen' }, { id: 'motors', label: 'Northlight Motors' }] });
  assert.deepEqual(out.channels.map((c) => [c.id, c.label, c.status]), [
    ['one', 'Harbor Kitchen', 'fresh'], ['motors', 'Northlight Motors', 'missing'], ['two', 'Channel two', 'fresh'], ['extra', 'extra', 'missing']]);
  assert.equal(out.by.one.archetypes[0].format, 'pie');
  assert.deepEqual([out.by.two.metric, out.by.two.top[0].title], ['views', 'Fog horn']);
});

test('locations, unsafe links and secrets in a list never come back', async (t) => {
  const place = ['D', ':'].join('') + '\\' + ['studio', 'private', 'soup.jpg'].join('\\');
  const row = (extra) => rival('2027-03-19', 'soup', 9, { image: place, owner: 'Sam Rivers', ...extra });
  const w = world(t, {
    one: { note: 'Kept by Sam Rivers', rivals: [row({ post: 'Soup saved at ' + place }), row({ post_url: 'http://example.com/a' }),
      row({ post_url: ['https:', '//sam:pw@', 'example.com/'].join('') }), row({ post_url: ['java', 'script:alert(1)'].join('') })] },
    leaky: { rivals: [row({ post: ['access', 'token'].join('_') + '=abcdef123456' })] },
  });
  const out = await w.read(), text = JSON.stringify(out);
  assert.doesNotMatch(text, /sam|studio|private|abcdef|outliers-|"link"/i);
  assert.equal(inspect('outliers.json', text), undefined);
  assert.equal(out.by.leaky.status, 'unreadable');
  assert.equal(out.by.one.top[0].title, 'Soup saved at soup.jpg');
});

test('the local address answers without any network and takes no writes', async (t) => {
  const w = world(t, { harbor: { rivals: [rival('2027-03-19', 'soup', 10)] } }, false);
  fs.mkdirSync(join(w.dir, 'local'));
  fs.writeFileSync(join(w.dir, 'local', 'config.json'), JSON.stringify({ artifacts: null, hyperframes: 'frames', rivalPools: [{ id: 'cove', path: 'cove.json' }],
    sources: [{ id: 'harbor', label: 'Harbor Kitchen', kind: 'manifest', path: 'harbor/MANIFEST.json' }] }));
  const config = loadConfig(w.dir, '');
  assert.deepEqual([config.hyperframes, config.rivalPools[0].path], [join(w.dir, 'frames'), join(w.dir, 'cove.json')]);
  const real = globalThis.fetch;
  globalThis.fetch = () => assert.fail('Nothing here may use the network.');
  t.after(() => { globalThis.fetch = real; });
  const server = createDesk(w.dir, { config, now: () => NOW });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
    fs.rmSync(w.dir, { recursive: true, force: true });
  });
  const call = (method) => new Promise((done, fail) => {
    require('node:http').request({ host: '127.0.0.1', port: server.address().port, path: '/api/outliers', method }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; }).on('end', () => done([res.statusCode, text]));
    }).on('error', fail).end();
  });
  const [status, text] = await call('GET');
  assert.equal(status, 200);
  assert.deepEqual(JSON.parse(text).channels.map((c) => [c.id, c.status]), [['harbor', 'fresh'], ['cove', 'missing']]);
  assert.ok(!text.includes('outliers-'));
  assert.ok((await call('POST'))[0] >= 400);
});
