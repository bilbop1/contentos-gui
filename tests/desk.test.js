'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const D = require('../app/desk.js');
const openDesk = require('../app/storage.js');
const plates = require('../app/art.js');

function check(state, i) {
  const ctx = D.view(state);
  D.review(state, i, ctx.brand.ids[i], D.postKey(ctx, i));
}

test('client request is bound to the note, reviewer and exact checked revision through reload and recovery',()=>{
  const state=D.seed(),ctx=D.view(state),work=D.plan(ctx);
  const reply=(p,key)=>D.clientResponse(state,p,key,'changes','Fix 7');
  const first=D.clientKey(ctx,0);
  assert.throws(()=>reply(0,first),/Reopen/);
  check(state,0);check(state,1);
  for (const change of [{blocker:'On hold'},{owner:''},{reviewer:''}]) {
    D.setPlan(state,{...work,...change});
    assert.throws(()=>reply(0,D.clientKey(ctx,0)),/Reopen/);
    D.setPlan(state,work);
  }
  assert.throws(()=>reply(0,first),/Reopen/);
  const key=D.clientKey(ctx,0);
  assert.throws(()=>reply(1,key),/Reopen/);
  reply(0,key);
  assert.throws(()=>reply(0,key),/Reopen/);
  D.setPlan(state,{...work,day:'2028-02-29'});
  const saved=D.copy(state);
  assert.throws(()=>D.setPlan(state,{...work,day:'2028-02-30'}),/date/);
  assert.deepEqual(state,saved);
  assert.deepEqual(D.validate(D.copy(state)),saved);
  for(const damage of [
    c=>c.posts[0].client.note='', c=>c.posts[0].client.note='Fix 8',
    c=>c.posts[1].client=c.posts[0].client, c=>c.plan.reviewer='Substitute',
    c=>c.posts[0].review=null
  ]) {
    const broken=D.copy(state);
    damage(D.view(broken).cut);
    assert.throws(()=>D.validate(broken),/Client response/);
  }
  const copy=D.view(D.restored(JSON.stringify(saved)));
  assert.ok(copy.cut.posts.every(p=>!p.client && !p.review));
  D.setPlan(state,{...work,reviewer:'Substitute'});
  assert.ok(ctx.cut.posts.every(p=>p.review && !p.client));
  D.setPlan(state,work);
  assert.throws(()=>reply(0,key),/Reopen/);
  reply(0,D.clientKey(ctx,0));
  D.fork(state,'New opening','Lead');
  assert.ok(D.view(state).cut.posts.every(p=>!p.client && !p.review));
  assert.equal(D.plan(D.view(state)).reviewer,work.reviewer);
  assert.throws(()=>reply(0,key),/Reopen/);
  check(state,0);
  reply(0,D.clientKey(D.view(state),0));
  const current=D.plan(D.view(state));
  D.setPlan(state,{...current,day:'2029-01-08'});
  D.validate(state);
  D.setPlan(state,{...current,reviewer:'New lead'});
  D.select(state,0,1);
  D.fork(state,'Try the older opening','Editor');
  assert.equal(D.plan(D.view(state)).reviewer,'New lead');
  D.validate(state);
});

test('an earlier request keeps its source through reversals but cannot follow a fork or reassignment',()=>{
  const state=D.seed(),ctx=D.view(state),post=ctx.cut.posts[1],original=post.text;
  check(state,1);
  const key=D.clientKey(ctx,1);
  D.clientResponse(state,1,key,'changes','Check 24');
  D.editPost(state,1,original.replace('24','25'));
  D.editPost(state,1,original);
  D.editBoard(state,'Revised opening',ctx.cut.beats);
  check(state,1);
  const saved=D.validate(D.copy(state)),{client:history,revision}=D.view(saved).cut.posts[1];
  assert.equal(history.from,0);
  assert.equal(history.key,null);
  assert.equal(history.note,'Check 24');
  assert.throws(()=>D.clientResponse(saved,1,key,'seen',''),/Reopen/);
  assert.ok(!D.view(D.restored(JSON.stringify(saved))).cut.posts[1].client);
  const plan=D.plan(ctx);
  D.setPlan(state,{...plan,assigned:[true,false]});
  D.setPlan(state,plan);
  assert.ok(!post.client);
  D.fork(saved,'Keep this opening','Editor');
  const fork=D.view(saved).cut.posts[1];
  assert.ok(!fork.client);
  fork.revision=revision;
  fork.client=D.copy(history);
  assert.equal(D.view(D.validate(saved)).cut.posts[1].client.from,undefined);
});

test('independent saves can share every review coordinate but contain different work',()=>{
  function revision(title,text) {
    const s=D.seed(),ctx=D.view(s);
    D.editBoard(s,title,ctx.cut.beats);
    check(s,1);
    D.clientResponse(s,1,D.clientKey(ctx,1),'changes','Fix the angle');
    D.editPost(s,1,text);
    return s;
  }
  const source=D.view(revision('North','Take 7')).cut.posts[1];
  for (const other of [revision('South','Take 7'),revision('North','Take 8')]) {
    const target=D.view(other).cut.posts[1];
    assert.equal(target.revision,source.revision);
    target.client=D.copy(source.client);
    assert.equal(D.view(D.validate(other)).cut.posts[1].client.from,undefined);
  }
});

test('editing a grouped pair reopens just the changed draft, a missing frame holds both client previews',()=>{
  for(const b of [0,1]) for(const p of [0,1]) for(const change of ['caption','route','board']){
    const state=D.seed();
    D.select(state,b);
    const ctx=D.view(state),work=D.plan(ctx),posts=ctx.cut.posts;
    for (const i of [p,1-p]) {
      check(state,i);
      D.clientResponse(state,i,D.clientKey(ctx,i),'seen','');
    }
    const old=D.clientKey(ctx,p),sibling=D.copy(posts[1-p]);
    if(change==='board') {
      const beats=D.copy(ctx.cut.beats);
      beats.at(-1).art=-1;
      D.editBoard(state,ctx.cut.title,beats);
      assert.ok(posts.every(item=>!item.review && !item.client));
      for(const i of [0,1]){
        check(state,i);
        assert.match(D.clientHold(ctx,i),/illustrations/);
        assert.throws(()=>D.clientResponse(state,i,D.clientKey(ctx,i),'seen',''),/Reopen/);
      }
    } else {
      if(change==='route'){
        D.setPlan(state,{...work,assigned:[p===1,p===0]});
        D.setPlan(state,work);
      }else{
        const original=posts[p].text;
        D.editPost(state,p,original+'7');
        D.editPost(state,p,original);
      }
      assert.deepEqual(posts[1-p],sibling);
      assert.ok(!posts[p].client && !posts[p].review);
      check(state,p);
    }
    assert.throws(()=>D.clientResponse(state,p,old,'seen',''),/Reopen/);
    D.validate(D.copy(state));
  }
});
function mockStorage() {
  const files = new Map();
  return {
    files, getItem: key => files.get(key) ?? null,
    setItem(key, value) { files.set(key,value); }
  };
}
const load = db => openDesk(()=>db,D);

test('two brands, two drafts each, exact cut bounds and contiguous beats',()=>{
  const state = D.validate(D.seed());
  const {cut} = D.view(state);
  assert.equal(D.clock(D.duration(cut)), '00:24');
  assert.deepEqual(D.timeline(cut).map(b=>[b.start,b.end]), [[0,4],[4,7],[7,13],[13,19],[19,24]]);
  assert.equal(new Set(state.stories.flatMap(s=>s.cuts.at(-1).posts.map(p=>p.to))).size,4);
  assert.notEqual(cut.posts[0].text,cut.posts[1].text);
  for (const story of state.stories) {
    for (const c of story.cuts) for (const p of c.posts) assert.equal(p.review,null);
  }
});
test('same-length single digit in voiceover clears both reviews, catches stale dialog and cue copy',()=>{
  const state = D.seed();
  const ctx = D.view(state);
  check(state,0); check(state,1);
  const stale = D.postKey(ctx,0);
  const cues = D.cueText(ctx.cut);
  const beats = D.copy(ctx.cut.beats);
  beats[0].voice = beats[0].voice.replace('24','25');
  D.editBoard(state,ctx.cut.title,beats);
  assert.equal(cues.length,D.cueText(ctx.cut).length);
  assert.equal(cues.split(/\s+/).length,D.cueText(ctx.cut).split(/\s+/).length);
  assert.equal(D.reviewed(ctx,0),false);
  assert.equal(D.reviewed(ctx,1),false);
  assert.throws(()=>D.review(state,0,ctx.brand.ids[0],stale),/changed/);
  assert.deepEqual(D.checkCues(ctx.cut,cues),{ match:false,line:1,column:9,expected:'5',actual:'4' });
  assert.equal(D.checkCues(ctx.cut,D.cueText(ctx.cut).replaceAll('\n','\r\n')).match,true);
  assert.equal(D.checkCues(ctx.cut,D.cueText(ctx.cut)+' ').match,false);
});
test('same-length post edit changes one review only, no-op changes preserve it',()=>{
  const state = D.seed();
  const ctx = D.view(state);
  check(state,0); check(state,1);
  D.editBoard(state,ctx.cut.title,ctx.cut.beats);
  D.editPost(state,0,ctx.cut.posts[0].text);
  assert.equal(D.reviewed(ctx,0),true);
  D.editPost(state,0,ctx.cut.posts[0].text.replace('24','25'));
  assert.equal(D.reviewed(ctx,0),false);
  assert.equal(D.reviewed(ctx,1),true);
  assert.match(D.handoff(ctx),/25 seconds/);
  assert.match(D.handoff(ctx),/No publishing approval/i);
});
test('wrong platform, brand or version cannot inherit a review',()=>{
  const state = D.seed();
  const ctx = D.view(state);
  const old = D.postKey(ctx,0);
  assert.throws(()=>D.review(state,0,ctx.brand.ids[1],old),/handle/);
  const other = D.view({...state,book:1});
  assert.throws(()=>D.review(state,0,other.brand.ids[0],old),/handle/);
  check(state,0);
  D.fork(state,'Shorten the tunnel','Editor');
  assert.equal(D.reviewed(D.view(state),0),false);
  assert.throws(()=>D.review(state,0,ctx.brand.ids[0],old),/changed/);
  D.select(state,0,1);
  assert.equal(D.reviewed(D.view(state),0),true);
  assert.throws(()=>D.editPost(state,0,'different'),/locked/);
  assert.throws(()=>D.review(state,0,ctx.brand.ids[0],old),/locked/);
  D.fork(state,'Use the earlier opening','Editor',false);
  assert.equal(D.view(state).cut.task.from,1);
  assert.equal(D.view(state).cut.posts[0].text,D.derive(ctx.cut,0));
  assert.equal(D.results(D.view(state),0),null);
});
test('timing, shot direction, art, order, title and additions invalidate checks',()=>{
  for (const change of [
    beats=>{beats[0].seconds++;}, beats=>{beats[0].shot+='!';},
    beats=>{beats[1].art=2;}, beats=>beats.reverse(), beats=>beats.pop(),
    beats=>beats.push(D.copy(beats[1])), null
  ]) {
    const state = D.seed();
    const ctx = D.view(state);
    check(state,0);
    const beats = D.copy(ctx.cut.beats);
    change?.(beats);
    D.editBoard(state,ctx.cut.title+(change?'':'!'),beats);
    assert.equal(D.reviewed(ctx,0),false);
    assert.equal(ctx.cut.posts[0].changedBoard,true);
    D.validate(state);
  }
});
test('result ownership is version, exact cut, account and exact text specific',()=>{
  const state = D.seed();
  assert.equal(D.results(D.view(state),0),null);
  D.select(state,0,0);
  const ctx = D.view(state);
  assert.equal(D.results(ctx,0).views,18420);
  assert.equal(D.results(ctx,0).saves,null);
  assert.equal(D.results(ctx,1).retention,null);
  ctx.cut.posts[0].text += '!';
  assert.equal(D.results(ctx,0),null);
  assert.equal(D.results(ctx,1).saves,213);
  ctx.cut.beats.reverse();
  assert.equal(D.results(ctx,1),null);
  D.select(state,1,0);
  assert.equal(D.results(D.view(state),0).views,8320);
  D.addStory(state,1,'Seedlings','Start here.');
  assert.equal(D.view(state).story.brand,1);
  assert.equal(D.results(D.view(state),0),null);
  assert.equal(D.duration(D.view(state).cut),4);
});
test('backup validation rejects cross-brand routing, stale checks, invalid frames and ranges',()=>{
  for (const breakIt of [
    (c,s)=>{c.posts[0].to=s.stories[1].cuts[1].posts[0].to;},
    c=>{c.posts[0].text+='!';}, c=>{c.beats[0].art=5;}, c=>{c.beats[0].seconds=0;},
    c=>{c.beats[0].seconds=4.2;}, c=>{c.task.from=1;}, c=>{c.posts.reverse();},
    (c,s)=>{s.version=7;}
  ]) {
    const s = D.seed(); check(s,0); breakIt(D.view(s).cut,s);
    assert.throws(()=>D.restored(JSON.stringify(s)));
  }
  const s = D.seed(); check(s,0);
  assert.equal(D.reviewed(D.view(D.restored(JSON.stringify(s))),0),false);
});
test('browser-like storage survives reopening, previous content survives navigation, corruption recovers',()=>{
  const db = mockStorage();
  const store = load(db);
  store.apply(state=>D.editPost(state,0,'First'));
  assert.deepEqual(JSON.parse(store.previous),D.seed());
  store.apply(state=>D.editPost(state,0,'Second'));
  store.apply(state=>D.select(state,1),{navigation:true});
  assert.equal(D.view(JSON.parse(store.previous)).cut.posts[0].text,'First');
  assert.equal(load(db).state.book,1);
  db.setItem('contentos-gui:v1','{broken');
  const recovered = load(db);
  assert.match(recovered.warning,/Recovered/);
  assert.equal(D.view(recovered.state).cut.posts[0].text,'First');
  assert.equal(recovered.damaged,'{broken');
  recovered.apply(state=>D.select(state,1),{navigation:true});
  assert.equal(db.getItem('contentos-gui:v1'),'{broken');
});
test('corrupt data without backup blocks edits until explicit restore',()=>{
  const db = mockStorage();
  db.setItem('contentos-gui:v1','{broken');
  const store = load(db);
  assert.throws(()=>store.apply(state=>D.editPost(state,0,'Overwrite')),/could not be read/);
  assert.equal(db.getItem('contentos-gui:v1'),'{broken');
  store.apply(()=>D.seed(),{restore:true});
  assert.equal(load(db).warning,'');
});
test('another tab changing the save blocks stale writes, even on restore',()=>{
  const db = mockStorage();
  const a = load(db), b = load(db);
  a.apply(state=>D.editPost(state,0,'Winner'));
  assert.equal(b.sync(),false);
  assert.throws(()=>b.apply(state=>D.editPost(state,0,'Other')),/outside/);
  assert.throws(()=>b.apply(()=>D.seed(),{restore:true}),/outside/);
  assert.equal(D.view(load(db).state).cut.posts[0].text,'Winner');
});
test('unavailable storage and quota failures keep work exportable in memory',()=>{
  for (const get of [
    ()=>{throw new Error('disabled');},
    ()=>({...mockStorage(),setItem(){throw new Error('quota');}})
  ]) {
    const store = openDesk(get,D);
    store.apply(state=>D.editPost(state,1,'Still here'));
    assert.match(store.warning,/backup/i);
    assert.equal(D.view(D.restored(JSON.stringify(store.state))).cut.posts[1].text,'Still here');
  }
});
test('unique local paint references for every scene and the blank board',()=>{
  const ids = new Set();
  D.brands.forEach((brand,i)=>{
    for(let n=-1;n<brand.art.length;n++) {
      const svg = plates(i,n);
      assert.doesNotMatch(svg,/undefined|NaN|<script|\bhref=|onload=/);
      const local = [...svg.matchAll(/id="([^"]+)"/g)].map(m=>m[1]);
      for (const id of local) { assert(!ids.has(id)); ids.add(id); }
      for (const m of svg.matchAll(/url\(#([^)]+)\)/g)) assert(local.includes(m[1]));
    }
  });
});

// A frame number is only stable while the shipped illustration stays the same.
// Changing these assets requires migrating old checks before updating this fixture.
test('the reviewed frame slots still contain the original illustrations and labels',()=>{
  const {createHash}=require('node:crypto');
  const expected=[
    '8533573159aa96f1069489b41918c4e5a3af79b94a28655867d1b1f7fd242e7e',
    'cec002acce6e6ca11cc9be7916da80cfc8da434dd49d6c274b17d1ef89c13044'
  ];
  D.brands.forEach(({art},b)=>{
    const frames=[-1,...art.keys()].map(i=>[art[i],plates(b,i).replaceAll(/plate\d+-/g,'plate-')]);
    assert.equal(createHash('sha256').update(JSON.stringify(frames)).digest('hex'),expected[b]);
  });
});

test('plans, missing assignments and source references round-trip without cross-account checks',()=>{
  const state=D.seed();
  D.select(state,2);
  const ctx=D.view(state);
  const work=D.plan(ctx);
  assert.match(work.blocker,/trackside/);
  assert.deepEqual(work.assigned,[true,false]);
  const rejected=()=>check(state,1);
  assert.throws(rejected,/Assign/);
  D.setPlan(state,{...work,assigned:[true,true]});
  check(state,0); check(state,1);
  D.setPlan(state,work);
  assert.ok(D.reviewed(ctx,0));
  assert.ok(!D.reviewed(ctx,1));
  assert.throws(rejected,/Assign/);
  assert.doesNotMatch(D.handoff(ctx),/@redline.pits.demo/);
  D.fork(state,'Retest','Editor',false,1);
  const reopened=D.restored(JSON.stringify(state));
  assert.equal(D.sourceIndex(D.view(reopened)),1);
  assert.deepEqual(D.plan(D.view(reopened)).assigned,[true,false]);
  assert.equal(D.plan(D.view(reopened)).blocker,work.blocker);
  for (const mutate of [
    c=>{c.task.source=D.account(ctx,1);}, c=>{c.task.source='another account';},
    c=>{c.posts[1].unassigned='false';}, c=>{c.plan.owner=4;}, c=>{c.plan.next='x'.repeat(601);}
  ]) {
    const bad=D.copy(reopened);
    mutate(D.view(bad).cut);
    assert.throws(()=>D.restored(JSON.stringify(bad)));
  }
});

test('resume is local to the exact working draft and never follows a replaced account or cut',()=>{
  const state=D.seed(), ctx=D.view(state);
  D.editPost(state,1,'Take 7');
  const saved=D.copy(ctx.story.lastDraft);
  const raw=JSON.stringify(state);
  assert.equal(D.lastDraft(D.view(D.validate(JSON.parse(raw)))),1);
  for(const mutate of [
    (s,c)=>{c.story.lastDraft.to=D.account(c,0);},
    (s,c)=>{c.story.lastDraft.to=D.account(D.view({...s,book:1}),1);},
    (s,c)=>{c.cut.posts[1].text='Take 8';},
    (s,c)=>{c.cut.beats[0].seconds++;},
    (s,c)=>{c.cut.beats[0].art=-1;},
    (s,c)=>{c.cut.posts[1].unassigned=true;},
    (s,c)=>{c.story.lastDraft={to:['Reels'],key:42};},
    (s,c)=>{s.stories.push(D.copy(c.story));D.select(s,4);},
    (s,c)=>{D.fork(s,'Same board','Editor');c.story.lastDraft=saved;},
    (s,c)=>{D.select(s,0,0);}
  ]){
    const copy=JSON.parse(raw);
    mutate(copy,D.view(copy));
    assert.equal(D.lastDraft(D.view(copy)),undefined);
  }
  for(const change of [c=>c.cut.posts.reverse(),c=>{c.cut.posts[0].to=D.account(D.view({...state,book:1}),0);}]){
    const bad=JSON.parse(raw);
    change(D.view(bad));
    const before=D.copy(bad);
    assert.throws(()=>D.editPost(bad,0,'Incorrect write'),/Destination/);
    assert.deepEqual(bad,before);
    assert.throws(()=>D.restored(JSON.stringify(bad)),/destination/);
  }
  const plan=D.plan(ctx);
  D.setPlan(state,{...plan,assigned:[true,false]});
  D.setPlan(state,plan);
  assert.equal(D.lastDraft(ctx),undefined);
  D.editPost(state,1,'Take 9');
  D.editBoard(state,ctx.cut.title,ctx.cut.beats);
  assert.equal(D.lastDraft(ctx),1);
  D.editBoard(state,'Changed title',ctx.cut.beats);
  D.editBoard(state,'One lap before sunset',ctx.cut.beats);
  assert.equal(D.lastDraft(ctx),undefined);
});

test('restore, recovery and a failed write cannot advance or import the local return point',()=>{
  const db=mockStorage(), active=load(db), stale=load(db);
  active.apply(s=>D.editPost(s,1,'Saved here'));
  const raw=db.getItem('contentos-gui:v1');
  const imported=D.restored(raw);
  assert.equal(D.lastDraft(D.view(imported)),undefined);
  assert.throws(()=>stale.apply(()=>imported,{restore:true}),/outside/);
  assert.equal(db.getItem('contentos-gui:v1'),raw);
  const failing=openDesk(()=>({...db,setItem(k,v){
    if(k==='contentos-gui:v1') throw Error('quota');
    db.setItem(k,v);
  }}),D);
  failing.apply(s=>D.editPost(s,0,'Memory only'));
  assert.match(failing.warning,/backup/i);
  assert.equal(D.lastDraft(D.view(failing.state)),0);
  assert.equal(D.lastDraft(D.view(load(db).state)),1);
  db.setItem('contentos-gui:v1','{broken');
  const recovered=load(db);
  assert.match(recovered.warning,/Recovered/);
  assert.equal(D.view(recovered.state).cut.posts[1].text,'Saved here');
  assert.equal(D.lastDraft(D.view(recovered.state)),undefined);
});

test('legacy backups, exact post results and one-character edits stay distinct on the desk',()=>{
  const legacy=D.seed();
  legacy.stories.length=2;
  legacy.stories.forEach(story=>delete story.project);
  const state=D.restored(JSON.stringify(legacy));
  const before=D.portfolio(state);
  assert.equal(before[0].project,'Unfiled');
  assert.deepEqual(before.map(row=>row.views),[[18420,8710],[8320,null]]);
  const changed=state.stories[0].cuts[0].posts[1];
  changed.text=changed.text.slice(0,-1)+'!';
  assert.deepEqual(D.portfolio(state).map(row=>row.views),[[18420,null],[8320,null]]);
  assert.equal(D.sourceIndex(D.view(state)),-1);
  D.select(state,1,0);
  assert.throws(()=>D.setPlan(state,D.plan(D.view(state))),/locked/);
});

test('returning to the same text, frame or assignment cannot reuse a stale review request',()=>{
  for (const book of [0,1]) for (const p of [0,1]) for (const change of ['caption','frame','assignment']) {
    const state=D.seed();
    D.select(state,book);
    const ctx=D.view(state), {cut,brand}=ctx;
    D.editPost(state,p,'Check 7');
    check(state,0); check(state,1);
    const keys=cut.posts.map((_,i)=>D.postKey(ctx,i));
    if (change==='caption') {
      D.editPost(state,p,'Check 8');
      D.editPost(state,p,'Check 7');
    } else if (change==='frame') {
      const beats=cut.beats, changed=D.copy(beats);
      changed.at(-1).art=-1;
      D.editBoard(state,cut.title,changed);
      D.editBoard(state,cut.title,beats);
    } else {
      const plan=D.plan(ctx);
      D.setPlan(state,{...plan,assigned:plan.assigned.map((_,i)=>i!==p)});
      D.setPlan(state,plan);
    }
    const cold=D.validate(D.copy(state));
    for (const i of [0,1]) {
      if (i===p || change==='frame') {
        assert.equal(D.reviewed(D.view(cold),i),false);
        assert.throws(()=>D.review(cold,i,brand.ids[i],keys[i]),/changed/);
        assert.deepEqual(cold,state);
      } else {
        assert.equal(D.postKey(D.view(cold),i),keys[i]);
        assert.ok(D.reviewed(D.view(cold),i));
      }
    }
    check(cold,p);
    assert.ok(D.reviewed(D.view(cold),p));
  }
});

test('source cut, destination ID and displayed channel must agree before a backup can replace work',()=>{
  const state=D.seed();
  D.fork(state,'Recheck','Producer',true,1);
  const {cut}=D.view(state);
  for (const mutate of [
    c=>{c.task.from=0;}, c=>{c.task.source=c.posts[0].to;}, c=>{delete c.task.sourceKey;},
    c=>{c.posts[0].accountId=c.posts[1].accountId;}, c=>{delete c.posts[1].accountId;}
  ]) {
    const bad=D.copy(state);
    mutate(D.view(bad).cut);
    assert.throws(()=>D.restored(JSON.stringify(bad)),/destination/);
  }
  const wrong=D.copy(state);
  D.view(wrong).cut.posts[1].accountId=cut.posts[0].accountId;
  const before=D.copy(wrong);
  assert.throws(()=>D.editPost(wrong,1,'Wrong ID'),/Destination/);
  assert.deepEqual(wrong,before);
});

test('v1 checks migrate only with exact original labels, content and valid local return points',()=>{
  const state=D.seed();
  D.fork(state,'Earlier result','Editor',true,1);
  D.editPost(state,0,'Saved text');
  check(state,0);
  const {story,cut}=D.view(state);
  const oldKey=JSON.stringify([D.boardKey(D.view(state)),cut.posts[0].to,'Saved text']);
  state.schema=1;
  delete cut.task.sourceKey;
  cut.posts[0].review.key=story.lastDraft.key=oldKey;
  for (const s of state.stories) for (const c of s.cuts) for (const post of c.posts) {
    delete post.accountId; delete post.revision; delete post.reason;
  }
  const db=mockStorage(), raw=JSON.stringify(state);
  db.setItem('contentos-gui:v1',raw);
  const active=load(db), ctx=D.view(active.state);
  assert.equal(active.state.schema,2);
  assert.equal(db.getItem('contentos-gui:v1'),raw);
  assert.ok(D.reviewed(ctx,0));
  assert.equal(D.sourceIndex(ctx),1);
  assert.equal(D.lastDraft(ctx),0);
  active.apply(s=>D.editPost(s,0,'New text'));
  assert.equal(D.view(load(db).state).cut.posts[0].review,null);
  const imported=D.view(D.restored(raw));
  assert.equal(D.lastDraft(imported),undefined);
  assert.equal(D.reviewed(imported,0),false);
  assert.equal(D.sourceIndex(imported),1);
  for (const mutate of [p=>p.text+='!',p=>p.to+='1',p=>p.accountId='leaf-01']) {
    const bad=JSON.parse(raw);
    mutate(D.view(bad).cut.posts[0]);
    assert.throws(()=>D.validate(bad));
  }
});

test('a failed recovery write preserves the damaged file and previous copy across navigation',()=>{
  const db=mockStorage(), backup=JSON.stringify(D.seed());
  db.setItem('contentos-gui:v1:previous',backup);
  db.setItem('contentos-gui:v1','{invalid');
  let fail=true;
  const active=openDesk(()=>({...db,setItem(k,v){
    if (fail && k==='contentos-gui:v1') throw Error('quota');
    db.setItem(k,v);
  }}),D);
  active.apply(s=>D.editPost(s,0,'In memory'));
  active.apply(s=>D.select(s,1),{navigation:true});
  assert.equal(active.damaged,'{invalid');
  assert.equal(active.previous,backup);
  fail=false;
  active.apply(s=>D.editPost(s,1,'New save'));
  assert.equal(active.damaged,null);
  assert.equal(active.previous,backup);
  assert.equal(load(db).state.stories[0].cuts[1].posts[0].text,'In memory');
});

test('browsing is local during an interrupted save, a first failed edit, a conflict or blocked recovery',()=>{
  const key='contentos-gui:v1',undo=key+':previous',current=JSON.stringify(D.seed()),other=D.seed();
  D.editPost(other,0,'Different version');
  const older=JSON.stringify(other);
  for (const mode of ['interrupted','pending','conflict','blocked']) {
    const db=mockStorage();
    if (mode==='blocked') db.setItem(undo,'{');
    else db.setItem(key,current);
    if (mode==='interrupted') db.setItem(undo,JSON.stringify([current,older]));
    const tab=load(db);
    if (mode==='conflict') db.setItem(key,older);
    if (mode==='pending') {
      const save=db.setItem;
      db.setItem=(k,v)=>{ if (k===key) throw Error('quota'); save(k,v); };
      tab.apply(s=>D.editPost(s,0,'Pending edit'));
      db.setItem=save;
      assert.ok(tab.pending);
    }
    const before=[...db.files];
    tab.apply(s=>D.select(s,1),{navigation:true});
    assert.equal(tab.state.book,1);
    assert.deepEqual([...db.files],before,mode);
    assert.ok(tab.warning);
    if (mode==='interrupted') assert.equal(load(db).previous,older);
    if (mode==='pending') assert.ok(tab.pending);
  }
});

test('a silently dropped staging write cannot displace the last good workspace',()=>{
  const db=mockStorage(), active=load(db);
  active.apply(s=>D.editPost(s,1,'Keep this version'));
  const before=[...db.files], save=db.setItem;
  db.setItem=(k,v)=>{ if (k==='contentos-gui:v1') save(k,v); };
  assert.throws(()=>active.apply(s=>D.editPost(s,1,'Unsafe')),/backup/);
  assert.deepEqual([...db.files],before);
});

test('a silently dropped cleanup leaves the return local even after reopening',()=>{
  const db=mockStorage(),key='contentos-gui:v1',undo=key+':previous';
  const good=JSON.stringify(D.seed()),other=D.seed(),older=D.seed();
  D.select(other,1);
  D.editPost(older,0,'Earlier caption');
  db.setItem(key,JSON.stringify(other));
  db.setItem(undo,JSON.stringify([good,JSON.stringify(older)]));
  const save=db.setItem;
  db.setItem=(k,v)=>{ if (k!==undo) save(k,v); };
  const tab=load(db);
  tab.apply(s=>D.select(s,0),{navigation:true});
  assert.equal(tab.state.book,0);
  assert.ok(tab.warning);
  const cold=load(db);
  assert.equal(cold.state.book,1);
  assert.equal(cold.previous,good);
});

test('restoring the only good copy commits it before attempting cleanup',()=>{
  const key='contentos-gui:v1',undo=key+':previous';
  const good=D.seed(),older=JSON.stringify(good);
  D.setPlan(good,{...D.plan(D.view(good)),blocker:'Keep the new hold'});
  const current=JSON.stringify(good);
  for (const fault of ['stop','truncate','none']) {
    const db=mockStorage(),save=db.setItem;
    db.setItem(key,'{');
    db.setItem(undo,JSON.stringify([current,older]));
    db.setItem=(k,v)=>{
      if (k===undo && fault==='stop') throw Error('quota');
      save(k,k===undo && fault==='truncate'?'{':v);
    };
    const tab=load(db);
    tab.apply(()=>D.restored(current),{restore:true});
    const cold=load(db);
    assert.deepEqual(JSON.parse(cold.lastGood),good);
    assert.equal(cold.lastGood,db.getItem(key));
    if (fault==='truncate') assert.match(tab.warning,/Undo/);
    else {
      assert.ok(cold.previous===current,'Reopening must keep the hold on Undo');
      assert.equal(cold.warning,'');
    }
    const before=[...db.files];
    cold.apply(()=>{});
    assert.deepEqual([...db.files],before);
  }
});

test('stopping after each write leaves the committed edit and its distinct Undo together',()=>{
  const key='contentos-gui:v1', old=key+':previous';
  const db=mockStorage(), active=load(db);
  active.apply(s=>D.editPost(s,1,'Original'));
  active.apply(s=>D.setPlan(s,{...D.plan(D.view(s)),owner:'Film editor',blocker:'Wait',assigned:[true,false]}));
  const before=db.getItem(key), earlier=db.getItem(old), stops=[];
  const tab=openDesk(()=>({...db,setItem(k,v){
    db.setItem(k,v);
    const copy=new Map(db.files);
    stops.push(openDesk(()=>({getItem:k=>copy.get(k)??null}),D));
  }}),D);
  tab.apply(s=>D.editPost(s,0,'New'));
  const after=db.getItem(key);
  assert.notEqual(before,earlier);
  assert.notEqual(after,before);
  assert.match(stops[0].warning,/interrupted/);
  assert.equal(stops[0].previous,earlier);
  assert.deepEqual(stops[0].state,JSON.parse(before));
  assert.ok(stops.length>=2);
  for(const saved of stops.slice(1)){
    assert.equal(saved.lastGood,after);
    assert.equal(saved.previous,before);
    assert.deepEqual(saved.state,JSON.parse(after));
  }
  assert.equal(db.getItem(old),before);
});

test('a stale fallback cannot replace newer decisions even with the same missing or broken primary',()=>{
  const key='contentos-gui:v1', old=key+':previous';
  for (const raw of [null,'','{']) {
    const db=mockStorage(), s=D.seed();
    if (raw!==null) db.setItem(key,raw);
    db.setItem(old,JSON.stringify(s));
    const stale=load(db);
    stale.apply(s=>D.select(s,1),{navigation:true});
    assert.equal(db.getItem(key),raw);
    D.setPlan(s,{...D.plan(D.view(s)),blocker:'Keep hold',assigned:[false,true]});
    db.setItem(old,JSON.stringify(s));
    assert.throws(()=>stale.apply(()=>D.seed(),{restore:true}),/outside this tab/);
    assert.throws(()=>stale.apply(s=>D.editPost(s,0,'Late')),/outside this tab/);
    assert.equal(db.getItem(key),raw);
    assert.equal(db.getItem(old),JSON.stringify(s));
    assert.equal(D.plan(D.view(load(db).state)).blocker,'Keep hold');
  }
});

test('a truncated replacement cannot claim success, and reopening recovers the held cut without checks',()=>{
  const db=mockStorage(), key='contentos-gui:v1', active=load(db);
  active.apply(s=>D.setPlan(s,{...D.plan(D.view(s)),blocker:'Hold until Friday',assigned:[false,true]}));
  active.apply(s=>check(s,1));
  const good=db.getItem(key);
  const tab=openDesk(()=>({...db,setItem(k,v){db.setItem(k,k===key?v.slice(0,17):v);}}),D);
  assert.throws(()=>tab.apply(()=>D.seed(),{restore:true}),/incomplete/);
  assert.equal(tab.lastGood,good);
  assert.deepEqual(tab.state,JSON.parse(good));
  const cold=load(db);
  assert.equal(cold.damaged,db.getItem(key));
  assert.deepEqual(cold.state,D.restored(good));
  assert.equal(D.reviewed(D.view(cold.state),1),false);
});

test('an overlapping tab cannot enter a save, even during compaction or when compaction fails',()=>{
  const key='contentos-gui:v1', previous=key+':previous';
  for (const b of [0,1]) for (const p of [0,1]) for (const quota of [false,true]) {
    const db=mockStorage(), seed=load(db);
    seed.apply(s=>{D.select(s,b);D.editPost(s,p,'Earlier');});
    seed.apply(s=>D.editPost(s,p,'Current'));
    const before=db.getItem(key);
    const hold=s=>D.setPlan(s,{...D.plan(D.view(s)),blocker:'Keep hold',assigned:[p===0,p===1]});
    const caption=s=>D.editPost(s,p,'Overlapping caption');
    let attempts=0, innerWrites=0, compact=0;
    function interrupt(change){
      const other=openDesk(()=>({...db,setItem(k,v){innerWrites++;db.setItem(k,v);}}),D);
      assert.throws(()=>other.apply(change),/Another tab is saving/);
      assert.match(other.warning,/Nothing changed/);
      attempts++;
    }
    const a=openDesk(()=>({...db,setItem(k,v){
      if(k===key) interrupt(hold);
      db.setItem(k,v);
    }}),D);
    a.apply(caption);
    assert.equal(attempts,1);
    assert.equal(D.view(load(db).state).cut.posts[p].text,'Overlapping caption');
    assert.equal(load(db).previous,before);
    const after=db.getItem(key);

    // Reverse the winner. B actually commits its hold and reaches cleanup.
    const bTab=openDesk(()=>({...db,setItem(k,v){
      if(k===key || (k===previous && ++compact===2)) interrupt(caption);
      if(compact===2 && quota) throw Error('quota');
      db.setItem(k,v);
    }}),D);
    bTab.apply(hold);
    assert.equal(attempts,3);
    assert.equal(innerWrites,0);
    assert.equal(compact,2);
    assert.equal(bTab.warning.includes('compact'),quota);
    assert.throws(()=>a.apply(caption),/outside this tab/);
    const cold=load(db);
    assert.equal(cold.previous,after);
    assert.equal(D.plan(D.view(cold.state)).blocker,'Keep hold');
    assert.deepEqual(D.plan(D.view(cold.state)).assigned,[p===0,p===1]);
  }
});
