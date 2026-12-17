/* Drive the actual controller in a Node VM. These are string and routing checks,
   not a DOM parser, screenshot, browser, storage provider or timing benchmark. */
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const file = name=>fs.readFileSync(path.join(__dirname,'..','app',name),'utf8');

// Share the synchronous adapter for immediate controller replays. Tests below
// also exercise the asynchronous path with Node's actual LockManager.
const immediate = vm.runInNewContext(file('storage.js')+'\nlocalWriter');
function harness(home=false,db=new Map(),configure,draw,locks=immediate){
  const handlers = {};
  const downloads = [];
  const node = () => ({
    addEventListener(){},
    querySelector(){ return node(); },
    dataset:{}, focus(){}, scrollIntoView(){}, textContent:'', innerHTML:'', value:''
  });
  const nodes = Object.fromEntries(['desk','sheet','toast','form-error','scrub','strip','chars','comparison','library'].map(key=>[key,node()]));
  // A field's character counter must not replace the desk's search handler.
  nodes.desk.addEventListener=(id,fn)=>{ handlers[id]=fn; };
  const sheet = nodes.sheet;
  const controls=new Map();
  const fileInput={files:[]};
  const form = {...node(),isConnected:true,elements:{namedItem:name=>name==='file'?fileInput:node()},querySelector(selector){
    if(!controls.has(selector)) controls.set(selector,node());
    return controls.get(selector);
  }};
  sheet.querySelector = ()=>form;
  sheet.showModal = ()=>{sheet.open=true;};
  sheet.close = ()=>{sheet.open=false;};
  let vals, confirmations=0;

  const sandbox = vm.createContext({
    crypto:require('node:crypto').webcrypto,
    window:{...node(),navigator:{locks},confirm:()=>{confirmations++;return true;},localStorage:{getItem:key=>db.get(key)??null,setItem:(key,value)=>db.set(key,value)}},
    Blob:require('node:buffer').Blob, URL:{createObjectURL:blob=>blob},
    document:{...node(),addEventListener(id,fn){handlers[id]=fn;},getElementById:id=>nodes[id],body:{appendChild(){}},
      createElement:()=>({click(){downloads.push({name:this.download,blob:this.href});},remove(){}})},
    clearTimeout(){},setTimeout(){},FormData:class { constructor(){return new Map(Object.entries(vals));} }
  });
  const html = file('index.html');
  const scripts = [...html.matchAll(/<script defer src="\.\/([^"]+)"/g)].map(m=>m[1]);
  assert.deepEqual(scripts,['desk.js','storage.js','art.js','home.js','ui.js']);
  assert.match(html,/connect-src 'none'/);
  for (const name of scripts) {
    if (name==='art.js' && draw) sandbox.plates=draw;
    else vm.runInContext(file(name),sandbox,{filename:name});
    if (name==='desk.js' && configure) configure(vm.runInContext('Desk',sandbox).brands);
  }
  const ui = {
    downloads,
    get open(){return !!sheet.open;},
    get busy(){return !!sheet.inert;},
    get toast(){return nodes.toast.textContent;},
    get confirmations(){return confirmations;},
    importFile(text){
      fileInput.files=[{text}];
      return controls.get('[data-do="read"]').onclick();
    },
    click(id,index,platform){
      if(sheet.open) controls.get('[data-do="'+id+'"]')?.onclick?.();
      handlers.click({target:{closest:()=>({dataset:{do:id,index,platform}})}});
    },
    search(value){ handlers.input({target:{id:'find',value}}); return nodes.library.innerHTML; },
    change(id,value){ handlers.change({target:{id,value}}); },
    submit(values){vals=values;form.onsubmit({preventDefault(){}});},
    confirmRestore(){
      assert.ok(sheet.open);
      assert.match(ui.sheet,/Compare before restoring/);
      ui.submit(ui.sheet.includes('name="replacePlan"')?{replacePlan:'on'}:{});
      assert.ok(!sheet.open,ui.error);
    },
    state:()=>JSON.parse(db.get('contentos-gui:v1')),
    get html(){return nodes.desk.innerHTML;},get sheet(){return sheet.innerHTML;},
    get error(){return nodes['form-error'].textContent;}
  };
  if(!home && ui.html.includes('data-do="resume"')) ui.click('resume');
  return ui;
}

test('an empty filter still routes same-title, same-day work without changing the other brand or the last open cut',async()=>{
  const db=new Map(),ui=harness(true,db);
  const roles=['Film editor','Photo editor'], reviewers=['Track lead','Garden lead'];
  const work=b=>({project:'Shared',owner:roles[b],reviewer:reviewers[b],day:'2028-02-29',
    next:'Private task '+b,blocker:'',route0:'on',route1:'on'});
  for(const b of [1,0]) {
    ui.click('video',b);ui.click('rename');ui.submit({title:'One more day'});
    ui.click('plan',b);ui.submit(work(b));ui.click('home');
  }
  ui.click('calendar');
  assert.match(ui.html,/Local review dates in CT. Nothing is scheduled to publish/);
  assert.equal(ui.html.match(/<h3>2028-02-29<\/h3>/g).length,1);
  assert.match(ui.html,/Film editor[\s\S]*Track lead[\s\S]*Photo editor[\s\S]*Garden lead/);
  assert.match(ui.search('Garden lead'),/1 of 4 videos/);
  const empty=ui.search('no pending work here');
  assert.match(empty,/No matching videos[\s\S]*outside these filters · All brands/);
  const target=(action,b,p)=>`data-do="${action}" data-index="${b}" data-platform="${p}"`;
  const before=ui.state();
  for (const b of [1,0]) for(const p of [1,0]) {
    const cut=before.stories[b].cuts[1],post=cut.posts[p];
    assert.ok(empty.includes(target('check-route',b,p)));
    assert.ok(!empty.includes(target('client',b,p)));
    ui.click('check-route',b,p);
    assert.ok(ui.sheet.includes(post.to));
    assert.ok(ui.sheet.includes('Story '+(b+1)+' / v2'));
    const saved=ui.state();
    ui.submit({destination:before.stories[1-b].cuts[1].posts[p].accountId});
    assert.match(ui.error,/Wrong account/);
    assert.deepEqual(ui.state(),saved);
    ui.submit({destination:post.accountId});
    assert.ok(ui.html.includes(target('client',b,p)));
    const checked=ui.state();
    assert.equal(checked.book,before.book);
    assert.ok(!checked.stories[b].cuts[1].posts[p].client);
    ui.click('client',b,p);
    assert.ok(ui.sheet.includes(post.to));
    assert.ok(ui.sheet.includes(reviewers[b]));
    assert.ok(!ui.sheet.includes(cut.posts[1-p].to));
    assert.doesNotMatch(ui.sheet,/Private task|Shot \/|Edit draft|name="destination"|Editor ·/);
    ui.click('close');
    assert.deepEqual(ui.state(),checked);
    ui.click('client',b,p);
    ui.submit({choice:'changes',note:'  '});
    assert.deepEqual(ui.state(),checked);
    ui.submit(b&&p?{choice:'changes',note:'Revise <7>'}:{choice:'seen',note:''});
    assert.ok(!ui.open);
    assert.ok(ui.state().stories[b].cuts[1].posts[p].client.key);
  }
  const reviewed=ui.state();
  assert.equal(ui.html.match(/2 of 2 current responses/g).length,2);
  ui.click('plan',1);ui.submit({...work(1),day:'2027-02-29'});
  assert.deepEqual(ui.state(),reviewed);
  const onlyShorts=work(1);delete onlyShorts.route1;
  ui.submit(onlyShorts);
  ui.click('plan',1);ui.submit(work(1));
  const cold=harness(true,db);
  cold.click('calendar');
  const actual=cold.state();
  assert.match(cold.html,/1 of 2 current responses/);
  assert.deepEqual(actual.stories[0],reviewed.stories[0]);
  const pair=actual.stories[1].cuts[1].posts;
  assert.deepEqual(pair[0],reviewed.stories[1].cuts[1].posts[0]);
  assert.equal(pair[1].text,reviewed.stories[1].cuts[1].posts[1].text);
  assert.equal(pair[1].review,null);
  assert.equal(pair[1].client,undefined);
  assert.ok(cold.html.includes(target('check-route',1,1)));
  assert.ok(!cold.html.includes(target('client',1,1)));
  cold.click('backups');cold.click('export');
  const file=await cold.downloads[0].blob.text();
  assert.doesNotMatch(file,/"client":/);
  await cold.importFile(async()=>file);
  cold.confirmRestore();
  assert.equal(cold.state().stories[1].cuts[1].plan.owner,roles[1]);
  assert.equal(cold.state().stories[0].cuts[1].plan.reviewer,reviewers[0]);
});

test('an older result supplies the content, never an obsolete destination, reviewer or cleared hold',()=>{
  for(const b of [0,1]) for(const p of [0,1]) {
    const db=new Map(),ui=harness(true,db);
    ui.click('video-draft',b,p);ui.click('edit-post');ui.submit({text:'Keep this operator edit'});
    ui.click('home');ui.click('calendar');
    for(const i of [0,1]){
      ui.click('check-route',b,i);
      ui.submit({destination:ui.state().stories[b].cuts[1].posts[i].accountId});
      ui.click('client',b,i);ui.submit({choice:'seen',note:''});
    }
    ui.click('plan',b);
    ui.submit({project:'Archive',owner:'Cut lead',reviewer:'Client lead',day:'2028-01-03',
      next:'Keep this task',blocker:'Hold for new shot',['route'+(1-p)]:'on'});
    const saved=ui.state().stories[b].cuts;
    ui.click('calendar');ui.click('video-results',b,p);ui.click('try');
    assert.match(ui.sheet,/name="role" value="Cut lead"/);
    assert.match(ui.sheet,/Plan from v2[\s\S]*Missing account[\s\S]*Hold for new shot/);
    ui.submit({note:'Start again',role:'Cut lead',carry:'on'});
    const cold=harness(true,db),cuts=cold.state().stories[b].cuts;
    assert.deepEqual(cuts.slice(0,2),saved);
    assert.equal(cuts[2].task.source,saved[0].posts[p].to);
    assert.equal(cuts[2].posts[p].text,saved[0].posts[p].text);
    assert.ok(cuts[2].posts[p].unassigned && !cuts[2].posts[1-p].unassigned);
    assert.ok(cuts[2].posts.every(post=>!post.review && !post.client));
    assert.equal(cuts[2].plan.blocker,'Hold for new shot');
    assert.equal(cuts[2].plan.reviewer,'Client lead');
    assert.equal(cuts[2].plan.day,'2028-01-03');
    cold.click('resume');cold.click('prior');
    assert.ok(cold.html.includes('<p class="address">'+saved[0].posts[p].to+'</p>'));
  }
});

test('client feedback points back to the operator and never follows a revised digit as current',()=>{
  const db=new Map(),ui=harness(true,db);
  ui.click('calendar');ui.click('check-route',1,1);ui.submit({destination:'leaf-02'});
  ui.click('client',1,1);ui.submit({choice:'changes',note:'Fix <7>'});
  assert.match(ui.html,/Changes requested/);
  ui.click('video-draft',1,1);
  assert.match(ui.html,/Client requested changes · Fix &lt;7&gt;/);
  const original=ui.state().stories[1].cuts[1].posts[1].text;
  ui.click('edit-post');ui.submit({text:original+'7'});
  assert.match(ui.html,/Earlier client request · Fix &lt;7&gt;/);
  ui.click('home');
  assert.ok(!ui.html.includes('data-do="client" data-index="1" data-platform="1"'));
  ui.click('check-route',1,1);ui.submit({destination:'leaf-02'});
  ui.click('client',1,1);
  assert.doesNotMatch(ui.sheet,/Fix &lt;7&gt;/);
  assert.match(ui.sheet,/Record simulated response/);
  ui.submit({choice:'seen',note:''});
  assert.equal(harness(true,db).state().stories[1].cuts[1].posts[1].client.note,'');
});

test('a revised request stays on its own calendar row after switching studios and reopening',async()=>{
  const studios=brands=>brands.forEach((brand,b)=>Object.assign(brand,{
    name:'Kiln '+(10+b), handles:['@kiln'+b+'.clip.demo','@kiln'+b+'.clips.demo'],
    ids:['clay'+b+'-11','clay'+b+'-12']
  }));
  const db=new Map(),ui=harness(true,db,studios);
  for (const b of [0,1]) {
    ui.click('video',b);ui.click('rename');ui.submit({title:'Glaze 7'});
    ui.click('plan',b);ui.submit({project:'Studio',owner:'Editor '+b,reviewer:'Lead <2>',
      next:'Check glaze',blocker:'',route0:'on',route1:'on'});
    ui.click('open-post',1);ui.click('edit-post');ui.submit({text:'Take 7'});
    ui.click('home');
  }
  ui.click('calendar');ui.click('check-route',1,1);
  ui.submit({destination:'clay0-12'});assert.match(ui.error,/Wrong account/);
  ui.submit({destination:'clay1-12'});
  ui.click('client',1,1);ui.submit({choice:'changes',note:'Check <8>'});
  const source=ui.state().stories[1].cuts[1].posts[1].revision;
  ui.click('video-draft',1,1);ui.click('edit-post');ui.submit({text:'Take 8'});
  ui.click('home');ui.click('video-draft',0,1);
  const cold=harness(true,db,studios);
  cold.click('filter',6);
  const rows=cold.html.split('<div class="review-route">').filter(row=>row.includes('Check &lt;8&gt;'));
  assert.equal(rows.length,1);
  assert.ok(rows[0].includes('@kiln1.clips.demo') && rows[0].includes('Earlier client request'));
  assert.ok(rows[0].includes('Lead &lt;2&gt; · r'+source) && rows[0].includes('Check destination first'));
  assert.doesNotMatch(rows[0],/data-do="client"|<8>|<2>/);
  const empty=cold.search('another studio');
  assert.match(empty,/outside these filters/);
  assert.doesNotMatch(empty,/Check &lt;8&gt;/);
  cold.search('');
  cold.click('video-draft',1,1);
  assert.match(cold.html,/Earlier client request · Check &lt;8&gt;/);
  assert.match(cold.html,/Take 8/);
  cold.click('backups');cold.click('export');cold.click('close');
  assert.doesNotMatch(await cold.downloads[0].blob.text(),/requestId|Check <8>|"client":/);
  cold.click('home');cold.click('check-route',1,1);cold.submit({destination:'clay1-12'});
  cold.click('client',1,1);assert.doesNotMatch(cold.sheet,/Check &lt;8&gt;/);
  cold.submit({choice:'seen',note:''});
  assert.doesNotMatch(cold.html,/Earlier client request/);
  assert.equal(cold.state().stories[1].cuts[1].posts[1].requestId,undefined);
});

test('an unlinked earlier note cannot speak for another brand, reviewer or destination',()=>{
  const ui=harness(true);
  ui.click('calendar');ui.click('check-route',0,0);ui.submit({destination:'lane-01'});
  ui.click('client',0,0);ui.submit({choice:'changes',note:'Check speed 7'});
  ui.click('video-draft',0,0);ui.click('edit-post');ui.submit({text:'Take 8'});
  const donor=ui.state().stories[0].cuts[1].posts[0];
  for(const [b,p,damage] of [
    [1,0,()=>{}], [0,1,()=>{}], [0,0,cut=>cut.plan.reviewer='New reviewer'],
    [0,0,cut=>cut.plan.round++], [0,0,cut=>cut.posts[0].client.note='Check speed 8'],
    [0,0,cut=>cut.posts[0].client={key:null,note:donor.client.note}]
  ]) {
    const state=ui.state(),cut=state.stories[b].cuts[1],post=cut.posts[p];
    delete state.stories[0].cuts[1].posts[0].client;
    post.revision=donor.revision;
    post.client={...donor.client};
    damage(cut);
    const db=new Map([['contentos-gui:v1',JSON.stringify(state)]]);
    const cold=harness(true,db);
    cold.click('calendar');assert.doesNotMatch(cold.html,/Check speed/);
    cold.click('video-draft',b,p);
    assert.ok(cold.html.includes(post.text) && cold.html.includes(post.to));
    assert.doesNotMatch(cold.html,/Check speed|Earlier client request/);
    assert.match(cold.html,/Unlinked note/);
    cold.click('edit-post');cold.submit({text:'Take 9'});
    assert.doesNotMatch(cold.html,/Check speed/);
    cold.click('backups');assert.ok(cold.sheet.includes(post.client.note));
  }
});

test('withholding a later illustration blocks both review forms, then retry keeps the exact draft',()=>{
  const plates=require('../app/art.js');
  for (const replacement of ['','<svg></svg>']) for(const b of [0,1]) for(const p of [0,1]){
    const db=new Map();
    let missing=true;
    const ui=harness(true,db,null,(brand,art)=>missing && art===1?replacement:plates(brand,art));
    ui.click('video-draft',b,p);
    const before=ui.state();
    ui.click('review');
    assert.ok(!ui.open);
    assert.match(ui.toast,/Preview missing at beat 2/);
    assert.deepEqual(ui.state(),before);
    missing=false;
    ui.click('review');ui.submit({destination:before.stories[b].cuts[1].posts[p].accountId});
    ui.click('home');ui.click('calendar');
    missing=true;ui.click('client',b,p);
    assert.ok(!ui.open);
    assert.match(ui.toast,/Preview missing/);
    missing=false;ui.click('client',b,p);
    assert.ok(ui.open);
    assert.ok(ui.sheet.includes(before.stories[b].cuts[1].posts[p].to));
  }
});
function activeBeat(ui,index,name){
  const selected=[...ui.html.matchAll(/<button\b(?=[^>]*data-do="beat")[^>]*aria-current="step"[^>]*>/g)];
  assert.deepEqual(selected.map(([tag])=>Number(tag.match(/data-index="(\d+)"/)[1])),[index]);
  assert.equal(ui.html.match(/<article\b[^>]*class="notes"[^>]*>.*?<h2\b[^>]*>(.*?)<\/h2>/s)?.[1],name);
}
function unknownCounts(ui){
  const counts=[...ui.html.matchAll(/(Views|Saves)\s*<strong\b[^>]*>(.*?)<\/strong>/g)];
  assert.deepEqual(counts.map(([,label,value])=>[label,value]),[['Views','Unknown'],['Saves','Unknown']]);
}

test('script order, board, scrubber, example results and new revision flow',()=>{
  const ui = harness();
  assert.match(ui.html,/One lap before sunset/);
  assert.equal((ui.html.match(/data-do="beat"/g)||[]).length,5);
  ui.change('scrub',7);
  activeBeat(ui,2,'Into the tunnel');
  ui.click('next');
  activeBeat(ui,3,'Final bend');
  ui.click('results');
  assert.match(ui.html,/18,420/);
  ui.click('platform',1);
  assert.match(ui.html,/8,710/);
  assert.match(ui.html,/No retention curve/);
  ui.change('result-version',1);
  unknownCounts(ui);
  ui.click('try');
  assert.match(ui.sheet,/Start v3 from v2/);
  ui.submit({note:'Replace the cold open',role:'Editor',carry:'on'});
  assert.equal(ui.state().version,2);
  assert.match(ui.html,/Replace the cold open/);
  ui.change('versions',0);
  assert.match(ui.html,/Archived version/);
  assert.doesNotMatch(ui.html,/data-do="edit"/);
  ui.click('latest');
  assert.match(ui.html,/v3 · Working/);
  ui.click('handoff');
  assert.match(ui.sheet,/Compare cues/);
  assert.match(ui.sheet,/Replace the cold open/);
});
test('wrong brand stops the review and markup in titles or drafts is inert',()=>{
  const ui = harness();
  ui.click('drafts');
  ui.click('review');
  ui.submit({destination:'leaf-01'});
  assert.match(ui.error,/handle/);
  ui.submit({destination:'lane-01'});
  assert.match(ui.html,/Checked locally/);
  ui.click('edit-post');
  ui.submit({text:'<b>Take 2</b>'});
  assert.doesNotMatch(ui.html,/Checked locally|<b>Take 2/);
  assert.match(ui.html,/&lt;b&gt;Take 2/);
  ui.click('stories');
  ui.click('new-story',1);
  ui.submit({title:'<script>sample</script>',line:'new line'});
  assert.match(ui.html,/&lt;script&gt;sample/);
  assert.doesNotMatch(ui.html,/<script>|redlinefield/);
  assert.equal(ui.state().stories.at(-1).brand,1);
  ui.click('add');
  ui.submit({name:'Planting',position:'1',art:'2',seconds:'6',shot:'close',voice:'At the sill.'});
  activeBeat(ui,1,'Planting');
  assert.match(ui.html,/00:10/);
  ui.click('edit'); ui.click('remove');
  assert.doesNotMatch(ui.html,/Planting/);
  ui.click('backups');
  assert.match(ui.sheet,/Restore previous save/);
  ui.click('undo');
  ui.confirmRestore();
  assert.match(ui.html,/Planting/);
});

test('home filters keep stable targets, scope and the exact view across project changes',()=>{
  const ui=harness(true);
  assert.match(ui.html,/2 brands · 3 projects · 4 videos/);
  assert.equal((ui.html.match(/data-do="video-draft"/g)||[]).length,8);
  assert.match(ui.search('trackside'),/1 of 4 videos/);
  assert.match(ui.search('absent phrase'),/No matching videos/);
  ui.click('clear');
  ui.change('brand','1');
  ui.change('project',JSON.stringify([1,'Window trials']));
  assert.match(ui.html,/1 of 4 videos · 3 hidden/);
  assert.match(ui.html,/data-do="video-results" data-index="1" data-platform="1"/);
  ui.click('video-results',1,1);
  assert.match(ui.html,/Sill Studies \/ Instagram Reels/);
  assert.match(ui.html,/No data/);
  assert.doesNotMatch(ui.html,/8,320|18,420/);
  ui.click('source');
  assert.match(ui.html,/Archived version/);
  ui.click('latest');
  assert.match(ui.html,/Sill Studies \/ Instagram Reels/);
  ui.click('board');
  ui.change('scrub',12);
  ui.click('home');
  assert.match(ui.html,/00:12 \/ 00:20/);
  assert.match(ui.html,/1 of 4 videos/);
  ui.click('clear');
  ui.click('video',0);
  ui.click('home');
  ui.click('video',1);
  activeBeat(ui,2,'Turn the pot');
  assert.match(ui.html,/id="playhead"[^>]*>00:12/);
  ui.click('results');
  assert.match(ui.html,/Sill Studies \/ Instagram Reels/);
});

function draftLinks(list){
  return [...list.matchAll(/<button [^>]*data-do="video-draft"[^>]*>/g)].map(([tag])=>{
    const name=tag.match(/aria-label="([^"]+)"/)[1];
    return {name,open:ui=>ui.click('video-draft',Number(tag.match(/data-index="(\d+)"/)[1]),
      Number(tag.match(/data-platform="(\d+)"/)[1]))};
  });
}

test('a caption search identifies the exact draft before opening it in either view',()=>{
  const D=require('../app/desk.js');
  for(const calendar of [false,true]) for(const book of [0,1]) for(const p of [0,1]){
    const s=D.seed();
    D.select(s,book);
    const ctx=D.view(s), plan=D.plan(ctx);
    D.setPlan(s,{...plan,assigned:[true,!book]});
    for(const i of [0,1]) D.editPost(s,i,'.'.repeat(24990)+(i===p?'Take [42]':'Take [41]'));
    D.select(s,1-book);
    const db=new Map([['contentos-gui:v1',JSON.stringify(s)]]), ui=harness(true,db);
    if(calendar) ui.click('calendar');
    const list=ui.search('  take [42] ');
    const buttons=draftLinks(list);
    const hits=buttons.filter(link=>link.name.includes('Take [42]'));
    assert.equal(hits.length,1);
    const {name:label,open}=hits[0];
    assert.ok(label.includes('Story '+(book+1)) && label.includes('v2'));
    assert.ok(label.includes(D.destinations[p]));
    assert.ok(label.includes(book && p?'Missing account':ctx.brand.handles[p]));
    assert.equal(buttons.length,2);
    assert.equal(list.replace(/<[^>]+>/g,'').split('Take [42]').length,2);
    assert.deepEqual(ui.state(),s);
    // Follow the discovered button, without supplying the desired row or channel.
    open(ui);
    assert.ok(ui.html.includes('<p class="address">'+D.address(ctx,p)+'</p>'));
    assert.ok(ui.html.includes('<p class="draft-body">'+ctx.cut.posts[p].text+'</p>'));
    if(book && p) assert.doesNotMatch(ui.html,/data-do="review"/);
  }
});

test('handle lookup separates assignments from mentions and never joins two captions',()=>{
  const ui=harness(true);
  const handle='@redline.pits.demo';
  const variants=draftLinks(ui.search('top'));
  for(const account of ['@sillstudies.demo','@sill.notes.demo']){
    assert.ok(variants.some(({name})=>name.includes(account) && name.includes('Caption match')));
  }
  assert.match(ui.search(handle),/1 of 4 videos/);
  ui.click('clear');
  ui.click('video-draft',1,0);
  ui.click('edit-post');ui.submit({text:'Mention <b>'+handle+'</b> at dusk'});
  ui.click('platform',1);ui.click('edit-post');ui.submit({text:'tomorrow the light returns'});
  ui.click('home');
  for(const calendar of [false,true]){
    if(calendar) ui.click('calendar');
    const list=ui.search(handle);
    assert.match(list,/2 of 4 videos/);
    assert.doesNotMatch(list,/<b>@redline/);
    const names=draftLinks(list).map(link=>link.name);
    assert.equal(names.filter(name=>name.includes('Handle match')).length,1);
    assert.ok(names.some(name=>name.includes('Handle match') && name.includes(handle)));
    assert.ok(names.some(name=>name.includes('Caption match') && name.includes('@sillstudies.demo')));
    assert.match(ui.search('dusk tomorrow'),/No matching videos/);
    ui.click('clear');
  }
});

test('Stories identifies same-title targets through Plan and never marks the working cut open from an archive',()=>{
  const D=require('../app/desk.js'), s=D.seed();
  for(let i=0;i<2;i++) D.addStory(s,1,'Story 6 revisited','Same opening');
  D.select(s,0,0);
  const db=new Map([['contentos-gui:v1',JSON.stringify(s)]]), ui=harness(false,db);
  ui.click('stories');
  const choices=()=>[...ui.sheet.matchAll(/<button\b[^>]*data-do="choose"[^>]*>(.*?)<\/button>/gs)];
  assert.ok(!choices().some(([button])=>/aria-current="true"|· Open/.test(button)));
  const target=choices().filter(([,label])=>label.includes('Story 6 / v1'));
  assert.equal(target.length,1);
  ui.click('choose',Number(target[0][0].match(/data-index="(\d+)"/)[1]));
  assert.equal(ui.state().book,5);
  // Even the version picker's title contains "Story 6". Require the number before it.
  assert.match(ui.html.match(/class="crumb"[^>]*>(.*?)<select\b/s)?.[1],/\bStory 6\b/);
  ui.click('stories');
  const current=choices().filter(([button])=>button.includes('aria-current="true"'));
  assert.equal(current.length,1);
  assert.match(current[0][1],/Story 6 \/ v1 · Open/);
  ui.click('close');
  ui.click('home');
  for(const book of [5,4]){
    ui.click('plan',book);
    assert.ok(ui.sheet.includes('Story '+(book+1)+' / v1'));
    if(book===5) ui.click('close');
  }
  ui.submit({project:'Unfiled',blocker:'Wait for the second angle',owner:'Editor',next:'',route0:'on'});
  assert.deepEqual(ui.state().stories[5],s.stories[5]);
  const cold=harness(true,db);
  cold.click('plan',4);
  assert.match(cold.sheet,/Story 5 \/ v1[\s\S]*Wait for the second angle/);
  assert.ok(cold.state().stories[4].cuts[0].posts[1].unassigned);
});

test('same-brand twins keep their own matching text through search, edit and Undo',()=>{
  const D=require('../app/desk.js'), s=D.seed();
  const target='@sill.notes.demo', start='İ'.repeat(50)+'🌙'.repeat(15);
  for(const ending of ['north','south']){
    D.addStory(s,1,'Restoration','After the rain');
    D.setPlan(s,{...D.plan(D.view(s)),project:'Field book',blocker:'Wait for review'});
    D.editPost(s,1,start+target+' '+ending);
  }
  const db=new Map([['contentos-gui:v1',JSON.stringify(s)]]), ui=harness(true,db);
  const result=ui.search(target);
  const matches=draftLinks(result).filter(link=>link.name.includes(target+' north'));
  assert.equal(matches.length,1);
  const {name,open}=matches[0];
  assert.ok(name.isWellFormed() && name.includes('Story 5') && name.includes('Handle and caption match'));
  open(ui);
  assert.ok(ui.html.includes('Story 5') && ui.html.includes(start+target+' north'));
  ui.click('edit-post');
  assert.ok(ui.sheet.includes('Story 5') && ui.sheet.includes(target));
  ui.submit({text:'New take'});
  ui.click('home');
  assert.match(ui.search('north'),/No matching videos/);
  assert.deepEqual(ui.state().stories[5],s.stories[5]);
  ui.click('backups');ui.click('undo');ui.confirmRestore();
  assert.match(ui.search('north'),/1 of 6 videos/);
  assert.deepEqual(ui.state().stories,D.restored(JSON.stringify(s)).stories);
});

test('return to result survives other draft edits, Home, reload and a non-first parent',()=>{
  for (const book of [0,1]) for (const p of [1,0]) {
    const db=new Map();
    let ui=harness(true,db);
    ui.click('video-results',book,p);
    ui.change('result-version','1');
    ui.click('try');
    ui.submit({note:'Identical note',role:'Producer',carry:'on'});
    const source=ui.state().stories[book].cuts[1].posts[p].to;
    assert.equal(ui.state().stories[book].cuts[2].task.source,source);
    ui.click('open-post',1-p);
    ui.click('edit-post');
    ui.submit({text:'Other platform edit'});
    ui.click('home');
    ui.click('resume');
    assert.match(ui.html,/Other platform edit/);
    ui.click('board');
    ui.click('prior');
    assert.ok(ui.html.includes('<p class="address">'+source+'</p>'));
    ui=harness(false,db);
    ui.click('prior');
    assert.match(ui.html,/v2 post/);
    assert.ok(ui.html.includes('<p class="address">'+source+'</p>'));
    assert.equal(ui.state().stories[book].cuts[2].posts[1-p].text,'Other platform edit');
  }
});

test('missing routes block checks, edits respect the filtered row and recovery clears filters',()=>{
  const ui=harness(true);
  ui.click('filter',2);
  assert.match(ui.html,/1 of 4 videos/);
  ui.click('video-draft',2,1);
  assert.doesNotMatch(ui.html,/data-do="review"/);
  assert.match(ui.html,/Assign account/);
  ui.click('home');
  ui.click('plan',2);
  const before=ui.state();
  ui.click('close');
  assert.deepEqual(ui.state(),before);
  ui.click('plan',2);
  ui.submit({project:'North',owner:'Editor',next:'Review',blocker:'',route0:'on',route1:'on'});
  assert.match(ui.html,/No matching videos/);
  assert.deepEqual(ui.state().stories[0],before.stories[0]);
  ui.click('clear');
  ui.click('video-draft',2,1);
  assert.match(ui.html,/data-do="review"/);
  ui.click('home');
  ui.click('backups');
  ui.click('undo');
  ui.confirmRestore();
  assert.deepEqual(ui.state(),before);
  assert.match(ui.html,/4 of 4 videos/);
});

test('duplicate video and project names on another brand remain distinct, inert and unchecked',()=>{
  const ui=harness(true);
  ui.click('create');
  ui.submit({brand:'1',project:'Dusk sessions',title:'One lap before sunset',line:'New angle',owner:'<svg onload=bad>',next:'<b>Review</b>'});
  const draft=ui.state().stories.at(-1);
  assert.equal(draft.brand,1);
  assert.ok(draft.cuts[0].posts.every(p=>p.unassigned));
  ui.click('home');
  ui.change('project',JSON.stringify([1,'Dusk sessions']));
  assert.match(ui.html,/1 of 5 videos/);
  assert.doesNotMatch(ui.html,/<svg onload|<b>Review<\/b>|18,420/);
  assert.match(ui.html,/&lt;b&gt;Review&lt;\/b&gt;/);
  ui.click('video-results',4,0);
  unknownCounts(ui);
});

test('every frame choice survives review, reopen and export, including blanks and later beats',async()=>{
  const D=require('../app/desk.js');
  for(const book of [0,1]){
    const seed=D.seed();
    D.select(seed,book);
    const {brand,cut}=D.view(seed);
    const db=new Map([['contentos-gui:v1',JSON.stringify(seed)]]);
    let ui=harness(false,db);
    const save=()=>ui.state().stories[book].cuts[1];
    const checkBoth=()=>{
      const dialogs=[];
      for(const p of [0,1]){
        ui.click('board');ui.click('open-post',p);ui.click('review');
        assert.ok(ui.sheet.includes(cut.posts[p].to+'</div>'));
        assert.ok(ui.sheet.includes('Story '+(book+1)+' / v2 / Frames '));
        dialogs.push(ui.sheet.replace(/plate\d+-/g,'plate-'));
        ui.submit({destination:cut.posts[p].accountId});
      }
      assert.ok(save().posts.every(p=>p.review));
      return dialogs;
    };
    checkBoth();
    for(const [index,beat] of cut.beats.entries()){
      const names=new Set(), notes=new Set(), dialogs=[new Set(),new Set()];
      const frames=['No art selected',...brand.art];
      for(const [n,label] of frames.entries()){
        const art=n-1;
        const edit=()=>{
          ui.click('board');ui.click('beat',index);ui.click('edit');
          ui.submit({...beat,position:index,art});
        };
        edit();
        assert.ok(save().posts.every(p=>!p.review && p.changedBoard));
        checkBoth().forEach((html,p)=>{
          assert.ok(html.includes('Frame '+n+' / '+label+'</p>'));
          assert.equal((html.match(/class="frame-label"/g)||[]).length,cut.beats.length);
          dialogs[p].add(html);
        });
        const checked=save();
        edit();
        assert.deepEqual(save(),checked);
        ui=harness(false,db);
        ui.click('handoff');ui.click('download-note');
        const {name,blob}=ui.downloads[0], text=await blob.text();
        const ctx=D.view(ui.state());
        assert.equal(text,D.handoff(ctx));
        assert.ok(text.includes(D.revision(ctx)));
        assert.ok(text.includes(beat.name+'\nFrame '+n+' / '+label+'\nShot / '+beat.shot));
        for(const p of cut.posts) assert.ok(text.includes('Draft v2 / '+p.to+'\nLocally checked\n'+p.text));
        assert.equal(name,D.noteName(ctx,text));
        names.add(name);notes.add(text);ui.click('close');
      }
      for(const values of [names,notes,...dialogs]) assert.equal(values.size,frames.length);
    }
  }
});

test('reload reopens the edited draft independently of the reviewed sibling and result source',()=>{
  for(const book of [0,1]) for(const source of [1,0]) for(const edit of [0,1]){
    const db=new Map(), ui=harness(true,db);
    ui.click('video-results',book,source);
    ui.click('try');
    ui.submit({note:'Check the opening',role:'Cut lead',carry:'on'});
    const posts=ui.state().stories[book].cuts[2].posts;
    for(const p of [0,1]){
      ui.click('open-post',p); ui.click('review');
      ui.submit({destination:posts[p].accountId}); ui.click('board');
    }
    ui.click('open-post',edit); ui.click('edit-post');
    ui.submit({text:posts[edit].text+'\nCheck 7'});
    const saved=ui.state(), reload=harness(true,db);
    const address=()=>reload.html.match(/<p class="address">([^<]+)<\/p>/)?.[1];
    reload.click('resume'); reload.click('drafts');
    assert.equal(address(),posts[edit].to);
    assert.match(reload.html,/Check 7/);
    assert.match(reload.html,/Cut lead/);
    assert.match(reload.html,/Check the opening/);
    assert.doesNotMatch(reload.html,/Checked locally/);
    reload.click('prior');
    assert.equal(address(),posts[source].to);
    assert.match(reload.html,/v1 post/);
    reload.click('drafts');
    assert.equal(address(),posts[edit].to);
    reload.click('platform',1-edit);
    assert.match(reload.html,/Checked locally/);
    assert.deepEqual(reload.state(),saved);
    const named=harness(true,db);
    named.click('video-draft',book,1-edit);
    assert.ok(named.html.includes('<p class="address">'+posts[1-edit].to+'</p>'));
  }
});

test('opposite edit orders produce identical work but must resume opposite drafts',async()=>{
  for(const checked of [false,true]){
    const snapshots=[];
    for(const last of [0,1]){
      const db=new Map(),ui=harness(true,db);
      ui.click('video-results',1,0);
      ui.click('try');ui.submit({role:'Editor',note:'Check both'});
      const posts=ui.state().stories[1].cuts[2].posts;
      for(const p of [1-last,last]){
        ui.click('open-post',p);ui.click('edit-post');
        ui.submit({text:'Same caption'});ui.click('board');
      }
      if(checked) for(const p of [0,1]){
        ui.click('open-post',p);ui.click('review');ui.submit({destination:posts[p].accountId});ui.click('board');
      }
      ui.click('plan',1);
      ui.submit({project:'Window trials',owner:'<Lead>',next:'Check again',blocker:'Missing prop',route0:'on',route1:'on'});
      const before=ui.state();
      ui.click('open-post',1-last);ui.click('edit-post');ui.click('close');
      ui.click('edit-post'); ui.submit({text:'Same caption'});
      assert.deepEqual(ui.state(),before);
      ui.click('backups');ui.click('export');
      const exported=JSON.parse(await ui.downloads[0].blob.text());
      assert.ok(!Object.hasOwn(exported.stories[1],'lastDraft'));
      for(const post of exported.stories[1].cuts[2].posts) if(post.review) post.review.when=1;
      snapshots.push(exported);
      const cold=harness(true,db);
      const button=cold.html.match(/data-do="resume"[^>]*>(.*?)<\/button>/s)[1];
      for(const label of posts[last].to.split(' / ').slice(1)) assert.ok(button.includes(label));
      assert.match(button,/v3/);
      cold.click('resume');
      assert.ok(cold.html.includes('<p class="address">'+posts[last].to+'</p>'));
      assert.match(cold.html,/Owner · &lt;Lead&gt;/);
      assert.match(cold.html,/Next · Check again/);
      assert.match(cold.html,/Blocked · Missing prop/);
      assert.equal(cold.html.includes('Checked locally'),checked);
      cold.click('home');cold.click('video-results',1,1-last);cold.click('drafts');
      assert.ok(cold.html.includes('<p class="address">'+posts[last].to+'</p>'));
      cold.click('backups');cold.click('undo');
      cold.confirmRestore();
      const reopened=harness(true,db);
      assert.match(reopened.html,/Resume storyboard/);
      assert.ok(reopened.state().stories[1].cuts[2].posts.every(p=>p.review===null));
    }
    assert.deepEqual(snapshots[0],snapshots[1]);
  }
});

test('inspecting and reopening an inventory keeps anonymous cuts separate from a saved caption and Undo',async()=>{
  const db=new Map(), ui=harness(true,db);
  ui.click('video-draft',1,1);
  ui.click('edit-post');ui.submit({text:'Keep my late change'});
  ui.click('home');
  const saved=[...db], home=ui.html;
  assert.match(home,/data-do="inventory"/);
  const cut={story:1,version:2,state:'current',draft:0,account:'',media:true,receipt:false,gap:'voice'};
  const photo={format:'desk-inventory-1',date:'2024-02-29',cuts:[
    cut,{...cut,version:1,state:'earlier',draft:1,account:'historical ID'},
    {...cut,story:2,draft:2,account:'wrong account'}],unmatched:[{draft:3,reason:'missing cut'}]};
  const file=async()=>JSON.stringify(photo);
  for (let i=0;i<2;i++) {
    ui.click('inventory');
    await ui.importFile(file);
    assert.match(ui.sheet,/1 of 2 current cuts have drafts/);
    assert.match(ui.sheet,/2 of 3 drafts linked across 3 registered cuts/);
    assert.match(ui.sheet,/Draft 3 · missing cut/);
    assert.match(ui.sheet,/Draft 2 · wrong account/);
    assert.match(ui.sheet,/Voice stem pending transfer/);
    assert.match(ui.sheet,/earlier · Draft 1 · historical ID/);
    assert.doesNotMatch(ui.sheet,/Keep my late change|type="submit"|data-do="restore"/);
    ui.click('close');
    assert.deepEqual([...db],saved);
    assert.equal(ui.html,home);
  }
  ui.click('inventory');
  const late=ui.importFile(file);
  ui.click('close');
  await late;
  assert.equal(ui.open,false);
  ui.click('inventory');
  for (const bad of [ui.state(),{...photo,cuts:[cut,cut]},
    {...photo,cuts:[{...cut,draft:3,account:'disabled'}]},
    {...photo,cuts:[{...cut,draft:1,account:'<b>foreign</b>'}]}]) {
    await ui.importFile(async()=>JSON.stringify(bad));
    assert.match(ui.error,/intact ContentOS GUI inventory/);
    assert.doesNotMatch(ui.sheet,/foreign|Compare before restoring/);
  }
  ui.click('close');ui.click('backups');
  await ui.importFile(file);
  assert.doesNotMatch(ui.sheet,/Compare before restoring/);
  assert.deepEqual([...db],saved);
  assert.equal(ui.downloads.length,0);
});

test('closed or superseded backup reads cannot ask to restore, replace work or report stale errors',async()=>{
  const ui=harness(true);
  ui.click('video-draft',1,1);
  ui.click('edit-post');ui.submit({text:'Current caption'});
  const before=ui.state(), old=JSON.stringify(require('../app/desk.js').seed());
  ui.click('backups');
  const closed=ui.importFile(async()=>old);
  ui.click('close');
  await closed;
  assert.equal(ui.confirmations,0);
  assert.deepEqual(ui.state(),before);
  ui.click('backups');
  const superseded=ui.importFile(async()=>old);
  const failed=ui.importFile(async()=>{throw Error('First read failed');});
  const current=ui.importFile(async()=>'{broken');
  await Promise.all([superseded,failed,current]);
  assert.equal(ui.confirmations,0);
  assert.ok(ui.error && !ui.error.includes('First read failed'));
  assert.doesNotMatch(ui.sheet,/Compare before restoring/);
  assert.deepEqual(ui.state(),before);
  await ui.importFile(async()=>JSON.stringify(before));
  assert.deepEqual(ui.state(),before);
  ui.confirmRestore();
  assert.equal(ui.state().stories[1].lastDraft,undefined);
  assert.equal(ui.state().stories[1].cuts[1].posts[1].text,'Current caption');
});

test('a named result sets the initial draft, but inspecting a result cannot replace a saved edit',()=>{
  const ui=harness(true);
  ui.click('video-results',0,1);
  ui.click('drafts');
  assert.match(ui.html,/Redline Field \/ Instagram Reels \/ @redline.pits.demo/);
  ui.click('edit-post');ui.submit({text:'Keep Reels'});
  ui.click('home');ui.click('video-results',0,0);
  ui.change('result-version',1);ui.click('source');ui.click('drafts');
  assert.match(ui.html,/Keep Reels/);
  ui.click('results');
  assert.match(ui.html,/Redline Field \/ YouTube Shorts \/ @redlinefield.demo/);
});

// Independent scenario from notes/01: matching titles, one withheld route,
// a single digit change and a client switch. Expected addresses are literal.
test('same-title projects keep independent edits when a missing route cannot be reviewed',()=>{
  const db=new Map(),ui=harness(true,db);
  for(const book of [0,1]){
    ui.click('video-results',book,book);
    ui.click('try');ui.submit({role:'Editor',note:'Check timing',carry:'on'});
    ui.click('rename');ui.submit({title:'Same title'});
    ui.click('plan',book);
    ui.submit({project:'Same project',owner:'Lead',next:'Verify',blocker:'',route0:'on',...(book?{route1:'on'}:{})});
    ui.click('open-post',1-book);
    for(const text of ['Take 8','Take 9']){
      ui.click('edit-post');ui.submit({text});
    }
    ui.click('home');
  }
  const cold=harness(true,db);
  cold.click('resume');
  assert.match(cold.html,/Sill Studies \/ YouTube Shorts \/ @sillstudies.demo/);
  assert.match(cold.html,/Take 9/);
  cold.click('home');cold.click('video',0);cold.click('drafts');
  assert.match(cold.html,/Redline Field \/ Instagram Reels \/ Missing account/);
  assert.match(cold.html,/Take 9/);
  assert.doesNotMatch(cold.html,/data-do="review"/);
  cold.click('prior');
  assert.match(cold.html,/Redline Field \/ YouTube Shorts \/ @redlinefield.demo/);
});

test('old or manual revisions offer a channel choice and never invent the origin',()=>{
  const ui=harness();
  ui.click('prior');
  assert.match(ui.sheet,/Choose a source channel/);
  ui.click('prior-channel',1);
  assert.match(ui.html,/8,710/);
  ui.click('board');
  ui.click('prior');
  assert.match(ui.sheet,/No destination was recorded/);
});

test('result note downloads the inspected cut and handle while the working note stays separate',async()=>{
  for(const book of [1,0]) for(const p of [1,0]){
    const ui=harness(true);
    ui.click('video-results',book,p);
    const prior=ui.state().stories[book].cuts[0];
    assert.match(ui.html,/Result handoff v1/);
    assert.match(ui.html,/Board handoff v2/);
    ui.click('result-note');
    assert.ok(ui.sheet.includes('Selected destination / '+prior.posts[p].to));
    ui.click('download-note');
    const readout=await ui.downloads[0].blob.text();
    assert.match(ui.downloads[0].name,/^story-\d-v1-frames-/);
    assert.ok(readout.includes('Selected destination / '+prior.posts[p].to));
    assert.ok(readout.includes(prior.beats[0].voice));
    ui.click('close');
    ui.click('handoff');ui.click('download-note');
    assert.match(ui.downloads[1].name,/^story-\d-v2-frames-/);
    assert.ok(!(await ui.downloads[1].blob.text()).includes(prior.beats[0].voice));
    assert.equal(ui.state().version,1);
  }
});

test('first results visit follows a missing Reels draft, subsequent explicit selections survive',()=>{
  const ui=harness(true);
  ui.click('video-draft',2,1);
  ui.click('board');
  ui.click('results');
  assert.match(ui.html,/Instagram Reels \/ Missing account/);
  ui.click('platform',0);
  ui.click('drafts');
  assert.match(ui.html,/Instagram Reels \/ Missing account/);
  ui.click('results');
  assert.match(ui.html,/YouTube Shorts \/ @redlinefield.demo/);
  ui.click('platform',1);
  ui.click('try');
  ui.submit({note:'Missing channel',role:'Editor'});
  ui.click('prior');
  assert.match(ui.html,/Instagram Reels \/ Missing account/);
  unknownCounts(ui);
});

test('switching channels after inspecting the same cut updates both handoffs and both fork paths',async()=>{
  for (const book of [0,1]) for (const p of [0,1]) for (const route of ['fork','try']) {
    const db=new Map(), ui=harness(true,db);
    ui.click('video-results',book,1-p);
    ui.click('source');
    ui.click('results');
    ui.click('platform',p);
    const expected=ui.state().stories[book].cuts[0].posts[p].to;
    for (const action of ['handoff','result-note']) {
      ui.click(action); ui.click('download-note'); ui.click('close');
      const note=await ui.downloads.at(-1).blob.text();
      assert.ok(note.includes('Story '+(book+1)+' / v1 / Frames'));
      assert.ok(note.includes('Selected destination / '+expected));
    }
    ui.click(route);
    assert.ok(ui.sheet.includes('Source · '+expected));
    ui.submit({role:'Editor',note:'Check timing'});
    const cold=harness(false,db);
    cold.click('prior');
    assert.ok(cold.html.includes('<p class="address">'+expected+'</p>'));
    assert.match(cold.html,/v1 post/);
  }
});

test('New version from Drafts keeps the visible source through reload and workspace transfer',async()=>{
  for (const [book,p,route] of [[2,1,'switch'],[1,0,'switch'],[0,1,'direct'],[2,1,'resume']]) {
    const db=new Map();
    let ui=harness(true,db);
    if (route==='switch') {
      ui.click('video-results',book,1-p);
      ui.click('source');
      ui.click('drafts');
      ui.click('platform',p);
    } else {
      ui.click('video-draft',book,p);
      if (route==='resume') {
        ui.click('edit-post');ui.submit({text:'Keep the turn'});
        ui=harness(false,db);
        assert.ok(ui.html.includes('Keep the turn'));
      }
    }
    const {version,stories}=ui.state(), parent=stories[book].cuts[version];
    const source=book===2?'Redline Field / Instagram Reels / Missing account':parent.posts[p].to;
    assert.ok(ui.html.includes(source));
    if (book===2) assert.doesNotMatch(ui.html,/data-do="review"/);
    ui.click('handoff');
    assert.ok(ui.sheet.includes('Selected destination / '+source));
    ui.click('close');
    ui.click('fork');
    assert.ok(ui.sheet.includes('Source · '+source));
    ui.submit({note:'Shorten the opening',role:'Editor',carry:'on'});
    const cut=ui.state().stories[book].cuts.at(-1);
    assert.equal(cut.task.source,source);
    assert.equal(cut.task.from,version);
    assert.ok(cut.posts.every(post=>!post.review));
    ui.click('backups');ui.click('export');
    const copy=new Map(), recipient=harness(true,copy);
    recipient.click('backups');
    await recipient.importFile(()=>ui.downloads[0].blob.text());
    recipient.confirmRestore();
    for (const storage of [db,copy]) {
      const cold=harness(false,storage);
      cold.click('prior');
      assert.equal(cold.open,false);
      assert.ok(cold.html.includes('v'+(version+1)+' post'));
      assert.ok(cold.html.includes('data-do="result-note"'));
      cold.click('result-note');cold.click('download-note');
      const note=await cold.downloads[0].blob.text();
      assert.ok(note.includes('Selected destination / '+source));
      assert.ok(note.includes('Story '+(book+1)+' / v'+(version+1)+' / Frames'));
    }
  }
});

test('New version from an untouched board still asks which channel to inspect',()=>{
  const db=new Map(),ui=harness(true,db);
  ui.click('video',1);ui.click('fork');
  ui.submit({note:'Review cues',role:'Editor'});
  const cold=harness(false,db);
  cold.click('prior');
  assert.match(cold.sheet,/data-do="prior-channel"/);
});

test('known aliases retain identity through reload, export, import and a new local return point',async()=>{
  for (const book of [0,1]) for (const edit of [0,1]) {
    const db=new Map(), old=harness(true,db,brands=>{
      for (const brand of brands) Object.assign(brand,brand.former);
    });
    old.click('video-results',book,1-edit);
    old.click('try'); old.submit({role:'Copy lead',note:'Check 7',carry:'on'});
    old.click('open-post',edit); old.click('edit-post'); old.submit({text:'Take 7'});
    const post=old.state().stories[book].cuts[2].posts[edit];
    old.click('review'); old.submit({destination:post.accountId});
    old.click('backups'); old.click('export');
    const raw=await old.downloads[0].blob.text();
    assert.ok(JSON.parse(raw).stories[book].cuts[2].posts[edit].review);
    const now=harness(false,db);
    assert.match(now.html,/Take 7/);
    assert.match(now.html,/Account renamed/);
    assert.ok(!now.html.includes(post.to));
    assert.doesNotMatch(now.html,/Checked locally/);
    now.click('review'); now.submit({destination:post.accountId});
    const cut=now.state().stories[book].cuts[2], target=cut.posts[edit];
    assert.ok(target.review);
    assert.equal(target.accountId,post.accountId);
    assert.notEqual(target.to,post.to);
    now.click('prior');
    assert.ok(now.html.includes('<p class="address">'+cut.posts[1-edit].to+'</p>'));
    now.click('backups');
    const before=now.state();
    for (const mutate of [
      p=>{p.accountId=before.stories[1-book].cuts[0].posts[edit].accountId;},
      p=>{p.to=p.to.replace('.demo','1.demo');}, p=>{delete p.accountId;}
    ]) {
      const bad=JSON.parse(raw);
      mutate(bad.stories[book].cuts[2].posts[edit]);
      await now.importFile(async()=>JSON.stringify(bad));
      assert.match(now.error,/Mismatched destination/);
      assert.equal(now.confirmations,0);
      assert.deepEqual(now.state(),before);
    }
    await now.importFile(async()=>raw);
    assert.deepEqual(now.state(),before);
    now.confirmRestore();
    const restored=now.state().stories[book];
    assert.equal(restored.lastDraft,undefined);
    assert.ok(restored.cuts[2].posts.every(p=>p.review===null));
    assert.equal(restored.cuts[2].task.source,cut.posts[1-edit].to);
    const cold=harness(true,db);
    assert.match(cold.html,/Resume storyboard/);
    cold.click('video-draft',book,edit);
    assert.match(cold.html,/Take 7/);
    cold.click('edit-post'); cold.submit({text:'Take 8'});
    const again=harness(false,db);
    assert.ok(again.html.includes('<p class="address">'+target.to+'</p>'));
    assert.match(again.html,/Take 8/);
    assert.match(again.html,/Copy lead/);
    again.click('handoff'); again.click('download-note');
    const note=await again.downloads[0].blob.text();
    assert.ok(note.includes('Source v1 / '+cut.posts[1-edit].to));
    assert.ok(note.includes('Selected destination / '+target.to));
    assert.ok(note.includes('Local account / '+post.accountId));
    assert.doesNotMatch(note,/Locally checked/);
  }
});

test('same avatar and near-identical handles still require the intended ID after a one-digit edit',async()=>{
  const twins=brands=>{
    brands[1].mark=brands[0].mark;
    brands[1].name=brands[0].name+'s';
    brands[1].handles=brands[0].handles.map(h=>h.replace('.demo','1.demo'));
  };
  for (const book of [1,0]) for (const edit of [1,0]) {
    const db=new Map(), ui=harness(true,db,twins);
    assert.equal(new Set(ui.html.match(/class="brand-mark [^"]*"/g)).size,1);
    ui.click('video-draft',book,edit);
    const posts=ui.state().stories[book].cuts[1].posts;
    const wrong=ui.state().stories[1-book].cuts[1].posts[edit];
    for (const p of [1-edit,edit]) {
      ui.click('platform',p); ui.click('edit-post'); ui.submit({text:'Take 7'});
      ui.click('review');
      const before=ui.state();
      if (p===edit) {
        assert.ok(ui.sheet.includes('value="'+wrong.accountId+'"'));
        ui.submit({destination:wrong.accountId});
        assert.ok(ui.error.includes(posts[p].to));
        assert.deepEqual(ui.state(),before);
      }
      ui.submit({destination:posts[p].accountId});
    }
    assert.ok(ui.state().stories[book].cuts[1].posts.every(p=>p.review));
    ui.click('edit-post'); ui.submit({text:'Take 8'});
    const cold=harness(false,db,twins);
    assert.match(cold.html,/Caption changed/);
    assert.match(cold.html,/Take 8/);
    const saved=cold.state().stories[book].cuts[1].posts;
    assert.equal(saved[edit].review,null);
    assert.ok(saved[1-edit].review);
    cold.click('backups'); cold.click('export');
    const raw=await cold.downloads[0].blob.text();
    const bad=JSON.parse(raw);
    bad.stories[book].cuts[1].posts[edit].accountId=wrong.accountId;
    await cold.importFile(async()=>JSON.stringify(bad));
    assert.equal(cold.confirmations,0);
    assert.deepEqual(cold.state().stories[book].cuts[1].posts,saved);
    await cold.importFile(async()=>raw);
    assert.deepEqual(cold.state().stories[book].cuts[1].posts,saved);
    cold.confirmRestore();
    const next=harness(true,db,twins);
    next.click('video-draft',book,edit);
    assert.ok(next.html.includes('<p class="address">'+posts[edit].to+'</p>'));
    assert.match(next.html,/Take 8/);
    assert.ok(next.state().stories[book].cuts[1].posts.every(p=>!p.review));
  }
});

const report = {item:'demo-6',source:'<Field report> 2',accountId:'lane-02',scope:'activity',matched:'on',
  published:'2025-12-31',start:'2026-01-01',end:'2026-01-07',asOf:'2026-01-10',
  views:'1212',saves:'',starters:'120',held:'60',audience:'organic'};

test('a report belongs to the visible result, survives reload and leads to the exact source draft',async()=>{
  const db=new Map(), ui=harness(true,db);
  ui.click('video-draft',0,0);
  ui.click('edit-post');ui.submit({text:'Keep this work'});
  ui.click('review');ui.submit({destination:'lane-01'});
  ui.click('home');ui.click('video-results',0,1);
  const before=ui.state();
  ui.click('record');
  assert.match(ui.sheet,/Story 1 \/ v1 \/ Frames 12345/);
  assert.match(ui.sheet,/A lap at golden hour/);
  assert.match(ui.sheet,/End of Last light · 00:04/);
  ui.click('close');
  assert.deepEqual(ui.state(),before);
  ui.click('record');
  ui.submit({...report,matched:undefined});
  assert.match(ui.error,/Confirm the exact/);
  ui.submit({...report,accountId:'lane-01'});
  assert.match(ui.error,/account/);
  ui.submit({...report,scope:'lifetime'});
  assert.match(ui.error,/publication/);
  assert.deepEqual(ui.state(),before);
  ui.submit(report);
  assert.match(ui.html,/1,212/);
  assert.match(ui.html,/Saves<strong>Unknown/);
  assert.match(ui.html,/50.0%.*60 of 120/);
  assert.match(ui.html,/&lt;Field report&gt; 2/);
  assert.doesNotMatch(ui.html,/8,710|213|<Field report>/);
  const after=ui.state();
  delete after.stories[0].cuts[0].posts[1].reading;
  assert.deepEqual(after,before);
  const cold=harness(true,db);
  assert.match(cold.html,/Resume YouTube Shorts · v2/);
  assert.match(cold.html,/v1 · Period/);
  cold.click('video-results',0,1);
  assert.match(cold.html,/Activity during the period/);
  assert.match(cold.html,/2026-01-01 to 2026-01-07 CT/);
  cold.click('try');
  const idea=cold.sheet.match(/name="note"[^>]*>([^<]+)<\/textarea>/)[1];
  assert.match(idea,/Last light.*00:04/);
  cold.submit({note:idea,role:'Editor',carry:'on'});
  assert.equal(cold.state().stories[0].cuts[2].posts[1].reading,undefined);
  assert.deepEqual(cold.state().stories[0].cuts[1],before.stories[0].cuts[1]);
  cold.click('prior');
  assert.match(cold.html,/v1 post[\s\S]*Instagram Reels[\s\S]*1,212/);
  cold.click('backups');cold.click('export');
  assert.doesNotMatch(await cold.downloads[0].blob.text(),/demo-6|Field report|"reading"/);
});

test('a hand-entered comparison loses its stronger peer after a single source edit or missing point',()=>{
  const db=new Map(), ui=harness(true,db);
  ui.click('video-results',0,1);
  const fields={...report,published:report.start,scope:'lifetime'};
  ui.click('record');ui.submit(fields);
  ui.change('result-version','1');
  ui.click('record');ui.submit(fields);
  assert.match(ui.error,/already/);
  ui.submit({...fields,item:'demo-7',held:'114',views:''});
  assert.match(ui.html,/Comparable openings · 1/);
  assert.match(ui.html,/Lifetime of posts published/);
  assert.match(ui.html,/95.0%/);
  assert.match(ui.html,/Views<strong>Unknown/);
  ui.click('home');
  assert.match(ui.html,/v2 · Lifetime/);
  ui.click('video-results',0,1);
  assert.match(ui.html,/v2 post[\s\S]*95.0%/);
  ui.change('result-version','0');
  assert.match(ui.html,/demo-7[\s\S]*95.0%/);
  const missing=harness(true,new Map(db));
  missing.click('video-results',0,1);
  missing.click('forget');
  missing.click('record');missing.submit({...fields,item:'demo-7',held:''});
  assert.match(missing.html,/Retention is unknown/);
  assert.doesNotMatch(missing.html,/95.0%|Comparable openings/);
  missing.change('result-version','0');
  assert.match(missing.html,/Comparable openings · 0/);
  ui.click('board');ui.click('open-post',1);
  ui.click('edit-post');ui.submit({text:'Changed one take'});
  const cold=harness(true,db);
  cold.click('video-results',0,1);
  assert.match(cold.html,/Report detached/);
  cold.change('result-version','0');
  assert.match(cold.html,/Comparable openings · 0/);
  assert.doesNotMatch(cold.html,/demo-7|95.0%/);
  assert.match(cold.html,/50.0%/);
});

test('restoring a previous report reopens local checks without losing or reviving a result',()=>{
  for(const changed of [true,false]) {
    const db=new Map(), ui=harness(true,db);
    ui.click('video-draft',1,0);
    ui.click('review');ui.submit({destination:'leaf-01'});
    ui.click('results');ui.change('result-version','1');
    ui.click('record');ui.submit({...report,accountId:'leaf-01',held:'0',saves:'0'});
    assert.match(ui.html,/0.0%.*0 of 120/);
    if(changed) {
      ui.click('drafts');ui.click('edit-post');ui.submit({text:'Another take'});
      ui.click('review');ui.submit({destination:'leaf-01'});
      ui.click('results');
      assert.match(ui.html,/Report detached/);
    }
    ui.click('forget');ui.click('backups');ui.click('undo');
    ui.confirmRestore();
    const cold=harness(true,db);
    cold.click('video-results',1,0);
    assert.equal(cold.state().stories[1].cuts[1].posts[0].review,null);
    if(changed) assert.match(cold.html,/Report detached/);
    else assert.match(cold.html,/0.0%.*0 of 120/);
  }
});

test('an entry pending in a stale tab cannot overwrite newer work',()=>{
  const db=new Map(), ui=harness(true,db);
  ui.click('video-results',0,1);ui.click('record');
  const other=harness(true,db);
  other.click('video-draft',0,1);other.click('edit-post');other.submit({text:'Keep new text'});
  const current=other.state();
  ui.submit(report);
  assert.match(ui.error,/outside this tab/);
  assert.deepEqual(ui.state(),current);
});

test('returning to the original story cannot turn a committed restore into an interrupted save',async()=>{
  const D=require('../app/desk.js'), open=require('../app/storage.js');
  const key='contentos-gui:v1',undo=key+':previous',original=JSON.stringify(D.seed()),older=D.seed();
  D.editPost(older,0,'Superseded caption');
  for (const failures of [0,1,2]) {
    const db=new Map([[key,original],[undo,JSON.stringify(older)]]);
    const save=db.set.bind(db), target=D.seed();
    D.select(target,3);
    let attempts=0;
    db.set=(k,v)=>{
      if (k===undo && v===original && ++attempts<=failures) throw Error('quota');
      save(k,v);
    };
    const ui=harness(true,db);
    ui.click('backups');
    await ui.importFile(async()=>JSON.stringify(target));
    ui.confirmRestore();
    assert.equal(ui.state().book,3);
    ui.click('video',0);
    const cold=open(()=>({getItem:k=>db.get(k)}),D);
    assert.ok(cold.previous===original,'Undo must offer the immediately preceding workspace');
    assert.equal(cold.warning,'');
    assert.equal(cold.state.book,failures===2?3:0);
    assert.equal(ui.html.includes('Could not save your place'),failures===2);
  }
});

test('silent backup damage warns immediately and keeps the previous caption accessible in this tab',async()=>{
  const D=require('../app/desk.js'),key='contentos-gui:v1',undo=key+':previous';
  const original=D.seed();
  D.editPost(original,0,'Before cleanup');
  const before=JSON.stringify(original);
  for (const fault of ['drop','truncate']) {
    const db=new Map([[key,before],[undo,JSON.stringify(D.seed())]]), save=db.set.bind(db);
    db.set=(k,v)=>{
      if (k===undo && v===before) return fault==='truncate'?save(k,'{'):undefined;
      save(k,v);
    };
    const ui=harness(false,db);
    ui.click('edit-post');ui.submit({text:'After cleanup'});
    assert.match(ui.html,/role="alert"/);
    assert.match(ui.html,/Undo/);
    assert.doesNotMatch(ui.toast,/Draft saved/);
    const saved=[...db];
    ui.click('backups');
    const copy=[...ui.sheet.matchAll(/<textarea[^>]*readonly[^>]*>(.*?)<\/textarea>/gs)]
      .map(m=>m[1]).find(raw=>raw.includes('Before cleanup'));
    assert.ok(copy);
    const recipient=harness(true);
    recipient.click('backups');
    await recipient.importFile(async()=>copy.replaceAll('&lt;','<').replaceAll('&gt;','>')
      .replaceAll('&quot;','"').replaceAll('&amp;','&'));
    recipient.confirmRestore();
    assert.deepEqual(recipient.state(),D.restored(before));
    assert.doesNotMatch(ui.sheet,/data-do="undo"/);
    ui.click('close');ui.click('edit-post');ui.submit({text:'Unsafe overwrite'});
    assert.deepEqual([...db],saved);
    const cold=harness(false,db);
    assert.match(cold.html,/After cleanup/);
    cold.click('backups');
    assert.equal(cold.sheet.includes('data-do="undo"'),fault==='drop');
  }
});

test('a failed save stays in the tab until retry and Undo returns to the last successful edit',async()=>{
  const key='contentos-gui:v1', db=new Map(), ui=harness(true,db);
  ui.click('video-draft',1,1);
  const edit=text=>{ui.click('edit-post');ui.submit({text});};
  edit('First');edit('Last good <9>');
  const good=db.get(key), undo=db.get(key+':previous');
  const set=db.set.bind(db);
  db.set=(k,v)=>{if(k===key) throw Error('quota');set(k,v);};
  edit('Unsaved 10');
  assert.match(ui.html,/Could not save/);
  db.set=set;
  ui.click('home');ui.click('video',0);
  assert.equal(db.get(key),good);
  const cold=harness(true,db);
  assert.match(cold.html,/Save interrupted/);
  cold.click('backups');cold.click('undo');
  assert.match(cold.sheet,/First/);
  cold.click('close');
  ui.click('backups');
  assert.match(ui.sheet,/Last good save in this tab/);
  assert.match(ui.sheet,/Last good &lt;9&gt;/);
  assert.doesNotMatch(ui.sheet,/Unsaved 10/);
  ui.click('export');
  assert.match(await ui.downloads[0].blob.text(),/Unsaved 10/);
  await ui.importFile(async()=>undo);
  assert.match(ui.error,/unsaved work/);
  ui.click('retry');
  assert.equal(ui.state().stories[1].cuts[1].posts[1].text,'Unsaved 10');
  assert.equal(db.get(key+':previous'),good);
  ui.click('backups');ui.click('undo');ui.confirmRestore();
  assert.equal(ui.state().stories[1].cuts[1].posts[1].text,'Last good <9>');
});

test('stale file review shows holds and destinations, rejects replay and fails closed on a later change',async()=>{
  const db=new Map(), ui=harness(true,db);
  ui.click('video-draft',1,1);
  const old=JSON.stringify(ui.state());
  ui.click('plan',1);ui.submit({project:'Shared',owner:'Leaf editor',blocker:'Hold <7>',next:'Check',route0:'on'});
  const saved=ui.state();
  ui.click('backups');
  for (const raw of ['{','null',old.replace('leaf-01','lane-01')]) {
    await ui.importFile(async()=>raw);
    assert.match(ui.error,/invalid JSON|incompatible|Mismatched destination/);
    assert.doesNotMatch(ui.sheet,/Compare before restoring/);
    assert.deepEqual(ui.state(),saved);
  }
  await ui.importFile(async()=>old);
  assert.match(ui.sheet,/Blocker · Hold &lt;7&gt;/);
  assert.match(ui.sheet,/Owner · Leaf editor/);
  assert.match(ui.sheet,/Instagram Reels \/ Missing account/);
  assert.match(ui.sheet,/Instagram Reels \/ @sill.notes.demo · leaf-02/);
  ui.submit({});
  assert.match(ui.error,/listed stories/);
  assert.deepEqual(ui.state(),saved);
  ui.click('close');
  assert.deepEqual(ui.state(),saved);
  ui.click('backups');await ui.importFile(async()=>old);
  const other=harness(true,db);
  other.click('video',1);other.click('fork');
  const data={role:'Another editor',note:'One new cut',carry:'on'};
  other.submit(data);other.submit(data);
  const winner=other.state();
  assert.equal(winner.stories[1].cuts.length,3);
  ui.submit({replacePlan:'on'});
  assert.match(ui.error,/outside this tab/);
  assert.deepEqual(ui.state(),winner);
});

test('a failed replacement keeps the open work and a second submit cannot redo a successful restore',async()=>{
  const key='contentos-gui:v1', db=new Map(), ui=harness(true,db);
  ui.click('video-draft',0,1);
  const raw=db.get(key);
  ui.click('edit-post');ui.submit({text:'Kept until success'});
  const before=db.get(key);
  ui.click('backups');await ui.importFile(async()=>raw);
  const set=db.set.bind(db);
  db.set=(k,v)=>{if(k===key) throw Error('quota');set(k,v);};
  ui.submit({replacePlan:'on'});
  assert.match(ui.error,/Restore failed/);
  assert.equal(db.get(key),before);
  db.set=set;
  ui.confirmRestore();ui.submit({replacePlan:'on'});
  assert.equal(db.get(key),raw);
  assert.equal(db.get(key+':previous'),before);
});

test('exclusive access covers asynchronous submit, denial, duplicate press, retry and stale restore',async()=>{
  const key='contentos-gui:v1', db=new Map(), initial=harness(true,db);
  initial.click('video-draft',1,1);
  const original=db.get(key);
  initial.click('edit-post');initial.submit({text:'Saved here'});
  const before=db.get(key), requests=[];
  const locks={request(name,options,run){
    assert.equal(name,key);
    assert.equal(options.mode,'exclusive');
    assert.equal(options.ifAvailable,true);
    const result=navigator.locks.request(name,options,run);
    requests.push(result);
    return result;
  }};
  const settle=async()=>{
    await Promise.allSettled(requests);
    await new Promise(resolve=>setImmediate(resolve));
  };
  const a=harness(true,db,null,null,locks), b=harness(true,db,null,null,locks);
  a.click('backups');await a.importFile(async()=>original);
  b.click('plan',1);
  const fields={project:'Bench',owner:'Leaf editor',next:'Check',blocker:'Keep the hold',route1:'on'};
  await navigator.locks.request(key,async()=>{
    b.submit(fields);
    assert.equal(b.busy,true);
    await settle();
    assert.ok(b.open && !b.busy);
    assert.match(b.error,/Another tab is saving/);
    assert.equal(db.get(key),before);
  });
  b.submit(fields);b.submit(fields);
  await settle();
  assert.equal(requests.length,2);
  assert.ok(!b.open && !b.busy);
  assert.equal(b.state().stories[1].cuts[1].plan.blocker,fields.blocker);
  const winner=db.get(key);
  a.submit({replacePlan:'on'});
  await settle();
  assert.ok(a.open && !a.busy);
  assert.match(a.error,/outside this tab/);
  assert.equal(db.get(key),winner);
  assert.equal(db.get(key+':previous'),before);
  // A rejected mutation must release the writer for the next valid edit.
  b.click('plan',1);b.submit({...fields,next:'Review the new cut'});
  await settle();
  assert.equal(b.state().stories[1].cuts[1].plan.next,'Review the new cut');
  assert.equal(db.get(key+':previous'),winner);
});

test('without a shared writer the browser keeps edits exportable and never overwrites storage',async()=>{
  const db=new Map(), first=harness(true,db);
  first.click('video-draft',0,1);first.click('edit-post');first.submit({text:'Prior work'});
  const before=new Map(db), ui=harness(true,db,null,null,null);
  assert.match(ui.html,/Exclusive saving unavailable/);
  ui.click('video-draft',0,1);
  assert.match(ui.html,/Prior work/);
  ui.click('edit-post');ui.submit({text:'In this tab'});
  ui.click('backups');ui.click('export');
  assert.match(await ui.downloads[0].blob.text(),/In this tab/);
  ui.click('undo');
  assert.match(ui.error,/Exclusive saving unavailable/);
  assert.deepEqual(db,before);
});
