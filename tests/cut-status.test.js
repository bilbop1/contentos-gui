const test=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {cutLedger}=require('../server/cuts.mjs');
const {leadOutbox}=require('../server/lead-delivery.mjs');
const {historyOf}=require('../studio/cuts.mjs');

function folder(t) {
  const home=fs.mkdtempSync(join(tmpdir(),'cut-status-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  return home;
}

test('only live workers appear active, including after a run stops',t=>{
  let db;
  t.after(()=>db?.close());
  const path=join(folder(t),'fixture.sqlite');
  db=new DatabaseSync(path);
  db.exec(`CREATE TABLE orchestration_v2_projection_threads(thread_id,deleted_at);
    CREATE TABLE orchestration_v2_projection_runs(thread_id,run_id,status,ordinal);
    INSERT INTO orchestration_v2_projection_threads VALUES('worker',NULL);
    INSERT INTO orchestration_v2_projection_runs VALUES('worker','run','running',1)`);
  const cuts=cutLedger(db);
  cuts.configure(path);
  const item={kind:'video',id:'movie',hash:'a'.repeat(64)};
  const read=()=>{cuts.refresh();cuts.decorate(item,1);return item.cut;};
  cuts.record(item,'working','Fix sound','lead',1);
  assert.equal(read().label,'Paused · no worker active');
  cuts.record(item,'working','Fix sound','lead',2,'worker');
  assert.equal(read().label,'Being fixed');
  for(const state of ['completed','failed','idle','cancelled','interrupted','rolled_back']) {
    db.prepare('UPDATE orchestration_v2_projection_runs SET status=?').run(state);
    assert.equal(read().label,'Paused · worker stopped');
    assert.doesNotMatch(historyOf(item),/Being fixed/);
  }
});

test('watchdog reserves one reminder across restarts and skips paused notes',async t=>{
  const home=folder(t), sent=[];
  let clock=100;
  const open=()=>leadOutbox({home,route:{targetThreadId:'team'},queue:fn=>fn(),now:()=>clock,
    projectReceipt:async()=>{},receive:async request=>{sent.push(request);return {...request,messageId:'ok'};}});
  const box=open();
  const note={cutId:'movie',hash:'b'.repeat(64),targetThreadId:'team',deliveryStatus:'delivered',deliveredAt:100,clientRequestId:'one'};
  await box.stage([note,{...note,clientRequestId:'two'}]);
  await box.acknowledge({itemId:'movie',sha256:note.hash,clientRequestId:'two',state:'paused',reason:'Waiting for a recording.'},()=>{});
  await box.sweep(true);
  assert.equal(sent.length,0);
  clock+=600001;
  await box.sweep(false);
  await box.sweep(false);
  await open().sweep(true);
  assert.deepEqual(sent.map(x=>x.clientRequestId),['reminder-one-1']);
  assert.equal((await box.rows())[1].status,'paused');
  const db=new DatabaseSync(':memory:');
  const cuts=cutLedger(db);
  const item={kind:'video',id:'movie',hash:note.hash};
  cuts.record(item,'queued','New sound','owner',100,null,'one');
  cuts.observe(await box.rows());
  cuts.decorate(item,clock);
  assert.match(historyOf(item),/no agent picked this up yet.*Ping again/s);
  db.close();
  const ping={itemId:'movie',sha256:note.hash,clientRequestId:'one'};
  await box.ping(ping);
  await assert.rejects(box.ping(ping));
  assert.equal(sent.length,2);
});
