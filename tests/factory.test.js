const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {tmpdir} = require('node:os');
const {conceptPolicy} = require('../server/concepts.mjs');
const {creativeProof,rollingYield,channelHealth} = require('../server/factory.mjs');
const {loadConfig} = require('../server/config.mjs');

function fixture(t) {
  const home = fs.mkdtempSync(join(tmpdir(),'workshop-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  fs.mkdirSync(join(home,'local'));
  const primary = join(home,'rules.json'), snapshot = join(home,'local','KILLED-CONCEPTS.json');
  fs.writeFileSync(join(home,'local','config.json'),JSON.stringify({killedConcepts:'rules.json'}));
  const rules = JSON.stringify({schema_version:1,killed_concepts:[
    {id:'cold-map',scope:'harbor',banned_ids:['map-2'],banned_patterns:['frozen\\s+atlas']},
    {id:'blurry',scope:'global',banned_patterns:['foggy poster']},
  ]});
  fs.writeFileSync(primary,rules);
  return {home,primary,snapshot,rules,config:loadConfig(home,'')};
}
const item = {id:'harbor.sunrise',vertical:'harbor',title:'New route'};

test('scope, nested concept identifiers and global copy survive renaming',t=>{
  const policy=conceptPolicy(fixture(t).config);
  for(const row of [{id:'harbor.map-2'},{concept_id:'cold-map'},{metadata:{concept:{id:'MAP-2'}}},
    {post:{caption:'Frozen   atlas'}},{metadata:{format:'frozen\u200batlas',copy:'FOGGY POSTER'}}])
    assert.match(policy.reason({...item,...row}),/permanently retired/);
  assert.equal(policy.reason({...item,vertical:'garden',title:'Frozen atlas'}),null);
  assert.equal(policy.reason({...item,notes:['foggy poster'],receipt:'Frozen atlas'}),null);
  assert.ok(policy.reason({...item,vertical:'garden',title:'Foggy poster'}));
});

test('only a missing registry falls back to a validated portable snapshot',t=>{
  const {config,primary,snapshot,rules}=fixture(t);
  fs.renameSync(primary,snapshot);
  assert.equal(conceptPolicy(config).source,'snapshot');
  assert.ok(conceptPolicy(config).reason({...item,concept_id:'cold-map'}));
  for(const raw of ['bad','{}','{"schema_version":1,"killed_concepts":[]}',rules.replace('foggy poster','['),rules.replace('["map-2"]','42')]) {
    fs.writeFileSync(primary,raw);
    assert.equal(conceptPolicy(config).source,'unavailable');
    assert.ok(conceptPolicy(config).reason(item));
  }
  fs.unlinkSync(primary);fs.unlinkSync(snapshot);
  assert.ok(conceptPolicy(config).reason(item));
  assert.equal(conceptPolicy({}).source,'unconfigured');
});

test('portable installs discover local snapshots without an operator path',t=>{
  const {home,primary,snapshot}=fixture(t);
  fs.unlinkSync(join(home,'local','config.json'));
  fs.renameSync(primary,snapshot);
  assert.equal(conceptPolicy(loadConfig(home,'')).source,'snapshot');
});

const recipe={verified:true,source:'https://example.org/watch/rain?private=omit',
  result:'Three million views',checked_at:'2025-02-03',borrowed_mechanics:'Open on the boat',
  upgrades:'Show the entire crossing',internal:'do not echo'};
test('proof is allowlisted and placeholders, contradictions and unsupported claims stay out',()=>{
  const proof=r=>creativeProof({competitor_recipe:r,viral_edge_vs_rival:'One continuous crossing',anti_clone_genome_id:'river-3'},'h');
  const out=proof(recipe);
  assert.equal(out.competitor_recipe.source,'https://example.org/watch/rain');
  assert.ok(!JSON.stringify(out).includes('do not echo'));
  assert.equal(out.anti_clone_genome_id,'river-3');
  for(const change of [{verified:false},{upgrades:'TBD'},{result:''},{sha256:'changed'},{checked_at:'2999-01-01'},
    {source:'/home/example/results'},{borrowed_mechanics:'name@example.org'}])
    assert.equal(proof({...recipe,...change}),undefined);
});

test('rolling window counts crashes and missing evidence, never promotes retries',()=>{
  const win={outcome:'win'};
  const rows=[win,win,win,{status:'crashed'},{passed:true,retry:true},null,{result:'split'},
    {passed:true,attempt_number:2},{first_attempt_pass:true,evidence_missing:true},{}, {success:false}, {passed:false}];
  const y=rollingYield([win,win,...rows]);
  assert.deepEqual([y.starts,y.wins,y.rate,y.status],[12,3,.25,'FACTORY_OVERHAUL_REQUIRED']);
  assert.equal(rollingYield([...rows.slice(0,11),win]).status,'OK');
  assert.equal(rollingYield([]).status,'UNKNOWN');
});

test('missing channels stay unchanged while partial and invalid files are honest',async t=>{
  const {home}=fixture(t);
  const channels=[{id:'harbor'},{id:'garden'}];
  const config={sources:[{id:'harbor',repo:home}]};
  await channelHealth(config,channels);
  assert.deepEqual(channels,[{id:'harbor'},{id:'garden'}]);
  const file=join(home,'attempts.jsonl');
  fs.writeFileSync(file,'{"outcome":"win"}\n{"outcome":"crash"}\n');
  await channelHealth(config,channels);
  assert.equal(channels[0].yieldHealth.rate,.5);
  fs.appendFileSync(file,'{');
  await channelHealth(config,channels);
  assert.equal(channels[0].yieldHealth.status,'UNKNOWN');
  assert.equal(channels[1].yieldHealth,undefined);
});

test('dated run totals use first-pass counts, independent of eventual recovery',async t=>{
  const {home}=fixture(t);
  const file=join(home,'data','yield-ledger.json');
  fs.mkdirSync(join(home,'data'));
  const batch=(day,n,first,final)=>({batch_date:day,planned:n,first_attempt_ready:first,final_ready:final});
  const rows=[batch('2025-01-02',10,1,6),batch('2025-01-01',100,100,100),batch('2025-01-03',2,2,2)];
  const check=async runs=>{
    const channels=[];
    fs.writeFileSync(file,JSON.stringify({window_runs:2,runs}));
    await channelHealth({sources:[{repo:home,id:'bay',label:'Bay'}]},channels);
    return channels[0].yieldHealth;
  };
  const y=await check(rows);
  assert.deepEqual([y.wins,y.starts,y.finalWins,y.status],[3,12,8,'FACTORY_OVERHAUL_REQUIRED']);
  assert.equal((await check([batch('2025-01-01',10,undefined,10)])).status,'UNKNOWN');
  assert.equal((await check([batch('2025-01-01',10,11,11)])).status,'UNKNOWN');
});

test('explicit first attempt verdicts cannot be reversed by a later success',()=>{
  const y=rollingYield([{first_attempt_passed:true},{first_attempt_passed:false,status:'win'},
    {first_attempt_passed:'true',passed:true},{first_attempt_passed:false}]);
  assert.equal(y.wins,1);
  assert.equal(y.status,'FACTORY_OVERHAUL_REQUIRED');
});

test('structured rival claims require the verified producer check and concrete edge',()=>{
  const input={competitor_recipe:{source_url:'https://example.org/clips/cove',observed_date:'2025-01-02',
    views:24000,borrowed_mechanics:['Open on a cove','Show the route'],upgrades:['Film from the bridge']},
    checks:{competitor_recipe_and_gravity:{status:'PASS'}},genome_sha256:'d'.repeat(64),
    viral_edge_vs_rival:{rival_ref:'Across the cove',scroll_stop_hook:'A water level view',
      why_this_beats_rival:'Unbroken from the boat to the pier',raw:'exclude this'}};
  const out=creativeProof(input,'h');
  assert.equal(out.viral_edge_vs_rival.rival_ref,'Across the cove');
  assert.equal(out.competitor_recipe.result,'24000 views');
  assert.equal(out.anti_clone_genome_id,input.genome_sha256);
  assert.ok(!JSON.stringify(out).includes('exclude this'));
  input.checks.competitor_recipe_and_gravity.status='BLOCK';
  assert.equal(creativeProof(input,'h'),undefined);
});

test('exact source identifiers and prompts are covered, explicitly ruled out ideas are excluded',t=>{
  const policy=conceptPolicy(fixture(t).config);
  for(const value of [{source_id:'map-2'},{asset_ids:['map-2']},{tags:['map-2']},{image_prompt:'a foggy poster'}])
    assert.ok(policy.reason({...item,...value}));
  assert.equal(policy.reason({...item,viral_edge_vs_rival:{ruled_out_cliches:['foggy poster']}}),null);
});

test('renderer fields, active drawing flags and renamed local IDs are checked before display',t=>{
  const {config,primary}=fixture(t);
  fs.writeFileSync(primary,JSON.stringify({schema_version:1,killed_concepts:[
    {id:'drawing',scope:'global',banned_patterns:['ink_banner_card','ink overlay','pillow overlay']},
    {id:'old-issue',scope:'harbor',banned_ids:['harbor.old-1']},
  ]}));
  const policy=conceptPolicy(config);
  for (const patch of [{card:{kind:'ink_banner_card'}},{templateId:'ink-banner-card'},
    {renderer:'ink_overlay'},{pillow_overlay:true},{pillowOverlay:true},
    {legacyIds:['old-1']},{id:'old-1'}])
    assert.ok(policy.reason({...item,...patch}),JSON.stringify(patch));
  for (const patch of [{card:{kind:'original_photo'}},{pillow_overlay:false},
    {id:'old-1',vertical:'garden'},{notes:['ink_banner_card']}])
    assert.equal(policy.reason({...item,...patch}),null);
});

test('local retirements add to both shared and fallback policy and follow exact media bytes',t=>{
  const {config,home,primary,snapshot}=fixture(t);
  const file=join(home,'local','retired.json'), digest='a'.repeat(64);
  config.killedConceptsLocal=file;
  assert.equal(conceptPolicy(config).source,'unavailable');
  const save = hash => fs.writeFileSync(file,JSON.stringify({schema_version:1,killed_concepts:[
    {id:'old-media',scope:'harbor',banned_hashes:[hash]}]}));
  save(digest);
  const first=conceptPolicy(config);
  assert.equal(first.source,'registry');
  assert.ok(first.reason({...item,hash:digest}));
  assert.equal(first.reason({...item,vertical:'garden',hash:digest}),null);
  assert.equal(first.reason({...item,hash:'b'.repeat(64)}),null);
  fs.renameSync(primary,snapshot);
  const next=conceptPolicy(config);
  assert.equal(next.source,'snapshot');
  for(const patch of [{master:{hash:digest}},{takes:[{hash:digest}]},{title:'Foggy poster'}])
    assert.ok(next.reason({...item,...patch}));
  save('b'.repeat(64));
  assert.notEqual(conceptPolicy(config).revision,first.revision);
  save('bad');
  assert.equal(conceptPolicy(config).source,'unavailable');
});
