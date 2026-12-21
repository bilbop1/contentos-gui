const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {tmpdir} = require('node:os');
const {once} = require('node:events');
const {createHash} = require('node:crypto');
const {DatabaseSync} = require('node:sqlite');
const {createDesk} = require('../server/index.mjs');
const {loadConfig} = require('../server/config.mjs');
const hash = s=>createHash('sha256').update(s).digest('hex');

async function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(),'cut-life-'));
  const config = loadConfig(root,'');
  const file = n=>join(root,'river-v'+n+'.mp4');
  const item = n=>({vertical:'harbor',id:'river',title:'River',file:file(n),expectedHash:hash('cut'+n)});
  const save = (...items)=>fs.writeFileSync(join(root,'list.json'),JSON.stringify(items));
  const drop = n=>fs.writeFileSync(file(n),'cut'+n);
  config.artifacts = join(root,'adapter.mjs');
  config.sources=[{kind:'shared-channel',repo:root,id:'harbor',label:'Harbor'}];
  config.editProjects = join(root,'projects.mjs');
  fs.writeFileSync(config.artifacts,`import fs from 'node:fs';
    export async function read(){return {verticals:[{id:'harbor',label:'Harbor'}],
      items:JSON.parse(fs.readFileSync(new URL('./list.json',import.meta.url)))}}`);
  fs.writeFileSync(config.editProjects,`export async function read(){return [{id:'linked',item:'harbor.river',file:${JSON.stringify(file(1))}}]}`);
  const db = new DatabaseSync(join(root,'workers.sqlite'));
  config.leadDelivery = {database:join(root,'workers.sqlite')};
  db.exec(`CREATE TABLE orchestration_v2_projection_threads(thread_id,deleted_at);
    CREATE TABLE orchestration_v2_projection_runs(thread_id,run_id,status,ordinal);
    INSERT INTO orchestration_v2_projection_threads VALUES('editor',NULL);
    INSERT INTO orchestration_v2_projection_runs VALUES('editor','run','completed',1)`);
  db.close();
  const server=createDesk(root,{config});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{
    const closed=once(server,'close');
    server.close();server.closeAllConnections();await closed;
    fs.rmSync(root,{recursive:true,force:true});
  });
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  const get=async path=>(await fetch(base+path)).json();
  const status=async path=>(await fetch(base+path)).status;
  const post=async (path,data)=>(await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(data)})).status;
  drop(1);save(item(1));
  return {item,save,drop,get,post,status,file,root};
}

test('only current bytes reach the desk, linked editor and file routes, even on rollback',async t=>{
  const {item,save,drop,get,post,status,file}=await fixture(t);
  const first=(await get('inbox')).items[0];
  assert.equal((await get('edit/projects')).projects[0].hash,first.hash);
  for (const n of [2,3]) {
    drop(n);
    assert.equal(await status('artifacts/'+item(n-1).expectedHash+'/stream'),404);
    const stale=await get('inbox');
    assert.equal(stale.items.length,0);
    assert.match(stale.freshness[0].reason,/newer render/);
    assert.equal((await get('edit/projects')).projects.length,0);
    save(item(n),item(n-1));
    const box=await get('inbox');
    assert.deepEqual(box.items.map(i=>i.hash),[item(n).expectedHash]);
    assert.equal(box.items[0].owner,false);
    const projects=(await get('edit/projects')).projects;
    assert.deepEqual(projects.map(p=>[p.id,p.hash]),[['linked',item(n).expectedHash]]);
    assert.equal(await status('artifacts/'+first.hash+'/stream'),404);
  }
  const archive=(await get('inbox?archived=1')).items.filter(i=>i.archived);
  assert.ok(archive.some(i=>i.lifecycle==='superseded' && i.hash===first.hash && !i.stream));
  assert.equal(await post('item-state',{itemId:first.id,sha256:first.hash,state:'ready',reason:'Try earlier'}),409);
  fs.unlinkSync(file(3));save(item(2));
  assert.deepEqual((await get('inbox')).items,[]);
  assert.deepEqual((await get('edit/projects')).projects,[]);
});

test('shelves, deprecations and stopped workers require opt-in and cannot be restored as manual hides',async t=>{
  const {item,save,get,post,status}=await fixture(t);
  for (const lifecycle of ['deprecated','shelved','superseded']) {
    save({...item(1),lifecycle});
    assert.deepEqual((await get('inbox')).items,[]);
    assert.equal((await get('inbox?archived=1')).items[0].archived,true);
    assert.equal(await post('inbox/harbor.river/archive',{archived:false}),404);
  }
  save(item(1));
  const i=(await get('inbox')).items[0];
  assert.equal(await post('item-state',{itemId:i.id,sha256:i.hash,state:'working',activeWorker:'editor',reason:'Fix sound'}),200);
  const box=await get('inbox');
  assert.equal(box.owner,0);
  assert.deepEqual(box.items,[]);
  assert.equal((await get('inbox?archived=1')).items[0].lifecycle,'worker stopped');
  assert.equal(await status('edit/projects/linked'),404);
  assert.equal(await status(i.stream.slice('/api/'.length)),404);
});

test('the shared episode manifest retires a still-indexed file without editing its adapter',async t=>{
  const {root,get,status}=await fixture(t);
  const current=(await get('inbox')).items[0];
  const dir=join(root,'contentos','episodes');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(join(dir,'river.json'),JSON.stringify({episode:'river',status:'shelved',cuts:[current.hash]}));
  assert.deepEqual((await get('edit/projects')).projects,[]);
  assert.deepEqual((await get('inbox')).items,[]);
  assert.equal((await get('inbox?archived=1')).items[0].lifecycle,'shelved');
  assert.equal(await status('artifacts/'+current.hash+'/stream'),404);
});
