const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { desktopReceiver, leadOutbox, prepare, requestFor } = require('../server/lead-delivery.mjs');

const route = { targetThreadId: 'team-a' };
const note = { projectId: 'clip', itemId: 'edit-1', title: 'Retake', said: 'Keep the original voices.' };

test('the desktop bridge reads back the exact user message even when the CLI reply is lost', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'desk-receipt-'));
  const database = join(dir, 'receiver.db');
  const db = new DatabaseSync(database);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  db.exec("CREATE TABLE orchestration_v2_projection_threads(thread_id,deleted_at); INSERT INTO orchestration_v2_projection_threads VALUES('team-a',NULL)");
  db.exec("CREATE TABLE orchestration_v2_projection_runs(thread_id,run_id,status); INSERT INTO orchestration_v2_projection_runs VALUES('team-a','run','queued')");
  db.exec('CREATE TABLE orchestration_v2_projection_messages(thread_id,run_id,message_id,created_at,role,payload_json)');
  const req = requestFor(prepare(note, route));
  const add = db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES(?,'run',?,?,?,?)");
  const at = new Date().toISOString();
  const body = JSON.stringify({ text: req.message.replaceAll('\n', '\r\n') });
  add.run('team-b', 'wrong', at, 'user', body);
  add.run('team-a', 'quoted', at, 'assistant', body);
  let sends = 0;
  const receive = desktopReceiver({ database }, async () => {
    sends++;
    add.run('team-a', 'accepted', at, 'user', body);
    throw Error('reply lost');
  });
  const result = await receive(req);
  assert.equal(result.messageId, 'accepted');
  assert.equal(result.queued, true);
  assert.equal(result.deliveredAt, Date.parse(at));
  assert.deepEqual(await receive(requestFor(prepare(note, route))), result);
  await assert.rejects(receive({ ...req, message: 'Changed content' }), /already used/);
  await assert.rejects(receive({ ...req, threadId: 'missing' }), /unavailable/);
  assert.equal(sends, 1);
});

test('startup leaves manual receipts and unverifiable history alone, simultaneous retries share one send', async t => {
  const home = mkdtempSync(join(tmpdir(), 'desk-leads-'));
  const accepted = { ...prepare(note, route), messageId: 'prior', deliveredAt: 1, deliveryStatus: 'delivered' };
  const old = { ...note, itemId: 'old' };
  const fresh = prepare({ ...note, itemId: 'fresh' }, route);
  fresh.retryAt = Date.now() + 60000;
  writeFileSync(join(home, 'lead-notes.jsonl'), [accepted, old, fresh].map(r => JSON.stringify(r)).join('\n'));
  let sends = 0, ready;
  const started = new Promise(resolve => { ready = resolve; });
  let chain = Promise.resolve();
  const box = leadOutbox({ home, route, queue: fn => chain = chain.then(fn), now: Date.now,
    projectReceipt: async r => { if (r.itemId === 'fresh') ready(); },
    receive: async req => { sends++; return { ...req, deliveredAt: 2, messageId: 'new' }; } });
  t.after(() => { box.close(); rmSync(home, { recursive: true, force: true }); });
  box.start();
  await started;
  await chain;
  assert.equal((await box.deliver('clip', 'edit-1', true)).messageId, 'prior');
  assert.equal((await box.deliver('clip', 'old', true)).deliveryError, 'unverified_history');
  assert.equal(sends, 0);
  const results = await Promise.all([box.deliver('clip', 'fresh', true), box.deliver('clip', 'fresh', true)]);
  assert.deepEqual(results.map(r => r.messageId), ['new', 'new']);
  assert.equal(sends, 1);
});


test('sharing violations retry only the atomic write, including after a verified receipt',async t=>{
  const { syncBuiltinESMExports }=require('node:module');
  const fs=require('node:fs');
  const home=mkdtempSync(join(tmpdir(),'delivery-write-'));
  const original=fs.promises.rename;
  let sends=0,sharingViolations=0;
  fs.promises.rename=async(from,to)=>{
    if (to===join(home,'lead-notes.jsonl') && sends===1 && sharingViolations<2) {
      sharingViolations++;
      throw Object.assign(Error('Reader busy'),{code:'EPERM'});
    }
    return original(from,to);
  };
  syncBuiltinESMExports();
  t.after(()=>{fs.promises.rename=original;syncBuiltinESMExports();rmSync(home,{recursive:true,force:true})});
  const box=leadOutbox({home,route,queue:fn=>fn(),now:Date.now,projectReceipt:async()=>{},
    receive:async req=>{sends++;return {...req,deliveredAt:10,messageId:'confirmed'}}});
  await box.stage([prepare(note,route)]);
  for (let i=0;i<2;i++) assert.equal((await box.deliver('clip','edit-1',true)).messageId,'confirmed');
  assert.equal(sharingViolations,2);
  assert.equal(sends,1);
  const { replaceState }=require('../server/replace-state.mjs');
  let calls=0;
  await assert.rejects(replaceState('temp','out',async()=>{calls++;throw Object.assign(Error('Full'),{code:'ENOSPC'})}),{code:'ENOSPC'});
  assert.equal(calls,1);
});
