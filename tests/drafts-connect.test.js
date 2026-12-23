const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { drafts } = require('../server/drafts.mjs');
const { contract, packagingHash, packageReady } = require('../server/video-proof.mjs');

const sha = (text) => createHash('sha256').update(text).digest('hex');

// A finished, approved video for the fictional "harbor" channel.
function video(id, seq, change = {}) {
  const hash = sha('review ' + id), post = { platform: 'shorts', title: 'Harbor ' + id, copy: 'A quiet harbor morning.' };
  return {
    id, kind: 'video', vertical: 'harbor', hash, master: { hash: sha('master ' + id) }, post,
    decision: seq ? { seq, action: 'approve' } : null,
    package: { ready: true, signature: sha('package ' + id),
      evidence: { contract, cut: sha('cut ' + id), packaging: sha('packaging ' + id), music: sha('music ' + id), payload: packagingHash(post, hash) } },
    ...change,
  };
}

function setup(t, items) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'drafts-connect-'));
  // The upload store normally creates these two tables before the approval queue opens.
  const store = new DatabaseSync(join(dir, 'connectors.sqlite'));
  store.exec(`CREATE TABLE publish_jobs(id TEXT PRIMARY KEY,channel TEXT,platform TEXT,media TEXT,mode TEXT,state TEXT,at INTEGER,receipt TEXT);
    CREATE TABLE upload_packages(id TEXT PRIMARY KEY,signature TEXT NOT NULL);`);
  store.close();
  const sent = [], accounts = new Map();
  const videos = {
    targets: (item) => [...accounts].filter(([key]) => key.startsWith(item.vertical + '/')).map(([key, account]) => ({ platform: key.split('/')[1], account })),
    // The real connector only ever saves non-public drafts from here. This stand-in records each request.
    async draft(item, target) {
      sent.push({ item: item.id, ...target, mode: 'draft' });
      return { id: 'receipt-' + sent.length, state: 'accepted' };
    },
    revision: () => 0,
  };
  const meta = { targets: () => [], commentStatus: () => undefined, publishState: () => undefined };
  const open = () => drafts({ dir, decisions: async () => ({ items }), videos, meta });
  let outbox = open();
  t.after(async () => {
    await outbox.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const settle = async () => {
    for (let n = 0; n < 200; n++) {
      if (!items.some((i) => outbox.describe(i)?.some((d) => d.state === 'saving'))) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail('Drafts never settled');
  };
  const restart = async () => {
    await outbox.close();
    outbox = open();
  };
  return { get outbox() { return outbox; }, sent, accounts, settle, restart };
}

test('connecting an account saves one private draft for each video approved while it was missing', async (t) => {
  const items = [
    video('one', 7), video('two', 8),
    video('not-approved', 0),
    video('held', 9, { decision: { seq: 9, action: 'hold' } }),
    video('blocked', 10, { blocked: 'Waiting for a new cut.' }),
    video('hidden', 11, { archived: true }),
    video('unfinished', 12, { package: { ready: false, signature: sha('x') } }),
    video('elsewhere', 13, { vertical: 'kitchen' }),
    { id: 'post', kind: 'post', vertical: 'harbor', hash: sha('post'), decision: { seq: 14, action: 'approve' }, package: { ready: true, signature: sha('post package') } },
  ];
  for (const name of ['one', 'two', 'blocked', 'hidden', 'elsewhere']) assert.equal(packageReady(items.find((i) => i.id === name)), true, name);
  const s = setup(t, items);

  // Approved with nothing connected: the card waits and nothing is sent.
  s.outbox.start(items[0], 7);
  s.outbox.start(items[1], 8);
  // These were approved the same way, so only their own state keeps them out below.
  const [blocked, hidden, elsewhere] = ['blocked', 'hidden', 'elsewhere'].map((id) => items.find((i) => i.id === id));
  const reason = blocked.blocked;
  delete blocked.blocked;
  for (const item of [blocked, hidden, elsewhere]) s.outbox.start(item, item.decision.seq);
  blocked.blocked = reason;
  await s.settle();
  assert.equal(s.outbox.describe(items[0])[0].state, 'waiting');
  assert.deepEqual(await s.outbox.connected('harbor', 'youtube'), [], 'nothing to do before an account exists');
  assert.equal(s.sent.length, 0);

  // The account connects after the approvals.
  s.accounts.set('harbor/youtube', 'harbor-channel');
  s.accounts.set('kitchen/youtube', 'kitchen-channel');
  assert.deepEqual(await s.outbox.connected('harbor', 'youtube'), ['one', 'two']);
  await s.settle();
  assert.deepEqual(s.sent, [
    { item: 'one', platform: 'youtube', account: 'harbor-channel', mode: 'draft' },
    { item: 'two', platform: 'youtube', account: 'harbor-channel', mode: 'draft' },
  ]);
  for (const item of items.slice(0, 2)) {
    const [d] = s.outbox.describe(item);
    assert.deepEqual([d.state, d.label], ['saved', 'Draft saved (Private) on YouTube']);
    assert.match(d.link, /^https:\/\/studio\.youtube\.com\/video\/receipt-\d\/edit$/);
  }

  // Reconnecting, or connecting twice, never sends a second copy.
  assert.deepEqual(await s.outbox.connected('harbor', 'youtube'), []);
  assert.deepEqual(await s.outbox.connected('harbor', 'youtube'), []);
  await s.settle();
  assert.equal(s.sent.length, 2);

  // A second platform only fills in its own missing draft.
  s.accounts.set('harbor/tiktok', 'harbor-inbox');
  assert.deepEqual(await s.outbox.connected('harbor', 'tiktok'), ['one', 'two']);
  await s.settle();
  assert.deepEqual(s.sent.slice(2).map((x) => [x.item, x.platform]), [['one', 'tiktok'], ['two', 'tiktok']]);
  assert.equal(s.sent.filter((x) => x.platform === 'youtube').length, 2);
  assert.equal(s.sent.some((x) => !['one', 'two'].includes(x.item)), false, 'unapproved, held, blocked, hidden, unfinished and other-channel items are left alone');
});

test('a draft that failed is not retried by a reconnect', async (t) => {
  const items = [video('one', 7)];
  const s = setup(t, items);
  s.accounts.set('harbor/youtube', 'harbor-channel');
  s.outbox.start(items[0], 7);
  await s.settle();
  assert.equal(s.sent.length, 1);
  assert.deepEqual(await s.outbox.connected('harbor', 'youtube'), []);
  await s.settle();
  assert.equal(s.sent.length, 1, 'the owner retries a checked or failed draft by hand');
});

test('connecting an account never uploads a video that was approved without sending', async (t) => {
  const items = [video('sent', 7), video('approve-only', 8)];
  const s = setup(t, items);
  // Only the ordinary approval starts drafts. Approve-only saves the decision and nothing else.
  s.outbox.start(items[0], 7);
  await s.restart();
  s.accounts.set('harbor/youtube', 'harbor-channel');
  assert.deepEqual(await s.outbox.connected('harbor', 'youtube'), ['sent'], 'control: the ordinary approval still gets its draft, even after a restart');
  await s.settle();
  assert.deepEqual(s.sent.map((x) => x.item), ['sent']);

  // One draft chosen by hand is not permission for every account connected later.
  s.outbox.start(items[1], 8, true);
  await s.settle();
  assert.deepEqual(s.sent.map((x) => [x.item, x.platform]), [['sent', 'youtube'], ['approve-only', 'youtube']]);
  s.accounts.set('harbor/tiktok', 'harbor-inbox');
  assert.deepEqual(await s.outbox.connected('harbor', 'tiktok'), ['sent']);
  await s.settle();
  assert.equal(s.sent.some((x) => x.item === 'approve-only' && x.platform === 'tiktok'), false);
});

test('connecting an account never drafts a video that is already posted', async (t) => {
  const items = [video('posted', 7), video('waiting', 8, { cut: { state: 'approved' } })];
  const s = setup(t, items);
  for (const item of items) s.outbox.start(item, item.decision.seq);
  items[0].cut = { state: 'posted' };
  s.accounts.set('harbor/youtube', 'harbor-channel');
  assert.deepEqual(await s.outbox.connected('harbor', 'youtube'), ['waiting']);
  await s.settle();
  assert.deepEqual(s.sent.map((x) => x.item), ['waiting']);
});
