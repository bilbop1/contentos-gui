const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {tmpdir} = require('node:os');
const {attentionHealth} = require('../server/attention.mjs');
const {channelHealth} = require('../server/factory.mjs');
const {loadConfig} = require('../server/config.mjs');

function fixture(t) {
  const dir = fs.mkdtempSync(join(tmpdir(),'signals-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const put = (name,data) => fs.writeFileSync(join(dir,name),JSON.stringify(data));
  fs.mkdirSync(join(dir,'local'));
  put('local/config.json',{attentionLedger:'viewer.json',yieldLedgers:[
    {id:'bay',path:'production.json',snapshot:'last.json'}]});
  const config = loadConfig(dir,'');
  const channels = [{id:'bay',label:'Harbor'}];
  const read = async () => {
    await channelHealth(config,channels);
    return channels[0].yieldHealth;
  };
  const viewers = row => put('viewer.json',{schema_version:1,generated_at:'2026-01-03T13:00:00Z',
    channels:{Harbor:row,Other:{notes:['keep private']}}});
  return {put,config,channels,viewers,read};
}

test('optional viewer input disappears cleanly, corrupt files stay advisory',async t=>{
  const {config,channels,viewers,put}=fixture(t);
  for (const c of [{},config]) assert.equal((await attentionHealth(c,channels)).status,'unconfigured');
  viewers({status:'PRE_LAUNCH_NO_VIEWER_DATA',analysis:{flags:[]}});
  assert.equal((await attentionHealth(config,channels)).status,'available');
  assert.equal(channels[0].attention.views,undefined);
  put('viewer.json',{schema_version:2,channels:{}});
  assert.equal((await attentionHealth(config,channels)).status,'unavailable');
  assert.equal(channels[0].attention,undefined);
  fs.unlinkSync(config.attentionLedger);
  assert.equal((await attentionHealth(config,channels)).status,'unconfigured');
});

test('only measured results leave the ledger, including real zeroes and decided viewer comparisons',async t=>{
  const {config,channels,viewers}=fixture(t);
  viewers({status:'ANALYZED',notes:['keep private'],sources:[{path:'private'}],
    analysis:{flags:['FORMULA_FATIGUE','untrusted'],published_items:1,formula_fatigue:{long_runs:[{length:4}]}},
    facts:{views:105,shares:0,claim_checks:[{result:'PENDING'},...Array(9).fill({result:'REFUTED'})]},
    records:[{published_at:'2026-01-02',views:110,ret30_pct:33.3,ctr_pct:0},{views:2000,ctr_pct:91}]});
  const status = await attentionHealth(config,channels);
  assert.equal(status.generatedAt,'2026-01-03T13:00:00.000Z');
  const a = channels[0].attention;
  assert.deepEqual([a.views,a.shares,a.ctrPct,a.ret30Pct,a.repeatCount],[105,0,0,33.3,4]);
  assert.deepEqual(a.claims,{confirmed:0,refuted:9,checked:9});
  assert.deepEqual(a.flags,['FORMULA_FATIGUE','AI_BLIND_SPOT']);
  assert.deepEqual(a.derivedFlags,['AI_BLIND_SPOT']);
  assert.doesNotMatch(JSON.stringify(channels),/Other|private|untrusted|sources/);
});

test('no invented averages, mismatched channels, pending losses or ghost metrics',async t=>{
  const {config,channels,viewers}=fixture(t);
  viewers({status:'ANALYZED',analysis:{published_items:2},facts:{views:-1,claim_checks:[{result:'PENDING'}]},
    records:[{published:true,ctr_pct:60,views:32},{published:true,ctr_pct:1}]});
  await attentionHealth(config,channels);
  const a=channels[0].attention;
  assert.equal(a.views,undefined);
  assert.equal(a.ctrPct,undefined);
  assert.deepEqual(a.flags,[]);
  channels.push({id:'inland',label:'Harbor'});
  await attentionHealth(config,channels);
  assert.ok(channels.every(c=>!c.attention));
});

test('unpublished polish and formal score warnings survive without audience numbers',async t=>{
  const {config,channels,viewers}=fixture(t);
  viewers({status:'PUBLISHED_NO_TELEMETRY',facts:{views:700},analysis:{
    flags:['PRE_LAUNCH_PERFECTIONISM_ALERT','AI_BLIND_SPOT'],
    pre_launch:{over_polish_limit:[{item_id:'ep03',polish_cycles:7}]}}});
  await attentionHealth(config,channels);
  const a=channels[0].attention;
  assert.deepEqual(a.polish,{rounds:7,episode:3});
  assert.equal(a.views,undefined);
  assert.equal(a.derivedFlags,undefined);
  assert.ok(a.flags.includes('AI_BLIND_SPOT'));
});

function probation() {
  return {runs:[{batch_date:'2026-01-02',planned:8,first_attempt_ready:1,final_ready:2},
    {batch_date:'2026-01-01',planned:6,first_attempt_ready:6,final_ready:6}],
    health:{status:'POST_OVERHAUL_PROBATION',circuit_open:false,overhaul_certified:true,
      overhaul_after_date:'2026-01-01',recent_dates:['2026-01-02'],window_runs:3,runs_evaluated:1,
      total_planned:8,total_first_attempt_ready:1,total_final_ready:2}};
}

test('live probation resets the denominator, refreshes in place and beats a saved response',async t=>{
  const {put,read,config}=fixture(t);
  put('last.json',{channels:[{id:'bay',yieldHealth:{status:'FACTORY_OVERHAUL_REQUIRED',starts:50,wins:5,notes:'private'}}]});
  const saved=await read();
  assert.equal(saved.source,'snapshot');
  assert.equal(saved.notes,undefined);
  const log=probation();
  put('production.json',log);
  const y=await read();
  assert.deepEqual([y.source,y.status,y.circuitOpen,y.wins,y.starts,y.runs,y.rate],
    ['live','POST_OVERHAUL_PROBATION',false,1,8,1,.125]);
  assert.deepEqual(y.latestBatch,{date:'2026-01-02',wins:1,starts:8,finalWins:2});
  log.runs[0].final_ready=log.health.total_final_ready=5;
  put('production.json',log);
  assert.equal((await read()).finalWins,5);
  fs.writeFileSync(config.yieldLedgers[0].path,'{');
  assert.deepEqual(await read(),{status:'UNKNOWN'});
  fs.unlinkSync(config.yieldLedgers[0].path);
  assert.equal((await read()).source,'snapshot');
  put('last.json',{channels:[{id:'other',yieldHealth:saved}]});
  assert.equal((await read()).status,'UNKNOWN');
});

test('probation can start empty, contradictory or stale health never appears healthy',async t=>{
  const {put,read}=fixture(t);
  const log=probation();
  log.runs.shift();
  Object.assign(log.health,{recent_dates:[],runs_evaluated:0,total_planned:0,total_first_attempt_ready:0,total_final_ready:0});
  put('production.json',log);
  const y=await read();
  assert.deepEqual([y.starts,y.status,y.rate],[0,'POST_OVERHAUL_PROBATION',undefined]);
  for(const patch of [{circuit_open:true},{overhaul_certified:false},{total_planned:1},{status:'invalid'},{recent_dates:[]}]){
    const bad=probation();
    Object.assign(bad.health,patch);
    put('production.json',bad);
    assert.equal((await read()).status,'UNKNOWN');
  }
});
