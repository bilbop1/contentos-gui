'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const D = require('../app/desk');
const sample = {source:'Track report 3',item:'lap-8',scope:'activity',audience:'organic',matched:'on',
  published:'2024-02-29',start:'2024-02-28',end:'2024-03-05',asOf:'2024-03-08',
  views:'175',saves:'',starters:'100',held:'97'};
const at = (state,version=1,book=0)=>D.view({...state,book,version});
function enter(state,ctx,fields={},p=0,key=D.postKey(ctx,p)){
  D.record(state,ctx.book,ctx.version,p,key,{...sample,accountId:ctx.brand.ids[p],...fields});
}

test('demo counts cannot return after restoring text, frame or account within a revision',()=>{
  for (const book of [0,1]) for (const p of [0,1]) for (const edit of ['text','frame','account']) {
    const state=D.seed();
    state.stories[book].cuts.length=1;
    D.select(state,book,0);
    const ctx=D.view(D.validate(state)), text=ctx.cut.posts[p].text, beats=ctx.cut.beats;
    const before=D.results(ctx,1-p);
    assert.ok(D.results(ctx,p));
    for (const changed of [true,false]) {
      if (edit==='text') D.editPost(state,p,text+(changed?'!':''));
      if (edit==='frame') {
        const copy=D.copy(beats);
        if (changed) copy[0].art=-1;
        D.editBoard(state,ctx.cut.title,copy);
      }
      if (edit==='account') {
        const plan=D.plan(ctx);
        plan.assigned[p]=!changed;
        D.setPlan(state,plan);
      }
      assert.equal(D.results(ctx,p),null);
      assert.deepEqual(D.results(ctx,1-p),edit==='frame'?null:before);
    }
  }
});

test('older posts can contribute activity only, dates are inclusive and unknown differs from zero',()=>{
  const s=D.seed(), c=at(s);
  for (const patch of [
    {published:'2024-02-27',scope:'lifetime'},{published:'2024-03-06'},{end:'2024-02-27'},
    {asOf:'2024-03-04'},{asOf:'9999-01-01'},{published:'2023-02-29'},{scope:'estimates'},
    {audience:'plays'},{source:' '},{item:'Total'},{item:''},{views:'1e3'},{views:'9007199254740992'},
    {saves:'-1'},{saves:'4.5'},{views:'0'},{starters:''},{held:'101'},{held:'0',starters:'0'},
    {views:'',starters:'',held:''},{accountId:'lane-02'}
  ]) {
    assert.throws(()=>enter(s,c,patch),undefined,JSON.stringify(patch));
    assert.equal(c.cut.posts[0].reading,undefined);
  }
  enter(s,c,{published:'2024-02-27',views:'0',starters:'0',held:''});
  const row=D.results(c,0);
  assert.deepEqual([row.views,row.saves,row.starters,row.held],[0,null,0,null]);
  enter(s,c,{scope:'lifetime',published:sample.end,views:'',held:'0'},1);
  assert.equal(D.results(c,1).held,0);
  assert.equal(D.results(c,1).views,null);
  assert.deepEqual(D.validate(D.copy(s)),s);
});

test('one report per item and exact draft, including on reload and wrong-account retries',()=>{
  const s=D.seed(), c=at(s), old=D.postKey(c,0);
  D.editPost(s,0,'New text');
  assert.throws(()=>enter(s,c,{},0,old),/revision/);
  assert.throws(()=>enter(s,at(s,0),{},0,D.postKey(c,0)),/revision/);
  assert.throws(()=>enter(s,at(s,0,2),{},1),/revision/);
  enter(s,c);
  assert.throws(()=>enter(s,c,{item:'other'}),/already/);
  assert.throws(()=>enter(s,at(s,0),{source:'Second export'}),/already/);
  const duplicate=D.copy(s);
  at(duplicate,0).cut.posts[0].reading=D.copy(c.cut.posts[0].reading);
  assert.throws(()=>D.validate(duplicate),/Duplicate/);
  D.fork(s,'Revisit','Editor',true,0);
  assert.equal(D.results(D.view(s),0),null);
  assert.equal(D.results(at(s),0).held,97);
  assert.equal(D.portfolio(s)[0].views[0],175);
});

test('only comparable openings appear, with distinct starter counts and an observed zero',()=>{
  for(const patch of [{},{held:''},{source:'Track report 4'},{scope:'lifetime'},{audience:'all'},
    {published:'2024-02-28'},{start:'2024-02-29'},{end:'2024-03-06'},{asOf:'2024-03-09'}]) {
    const s=D.seed(), a=at(s,0), b=at(s);
    enter(s,a,{item:'lap-7',starters:'40',held:'0'});
    enter(s,b,patch);
    const count=Object.keys(patch).length?0:1;
    for(const ctx of [a,b]) assert.equal(D.peers(s,ctx,0).matches.length,count);
  }
  for(const change of ['duration','moment','account','platform']) {
    const s=D.seed(), a=at(s,0);
    const b=at(s,1,change==='account'?1:0);
    b.cut.beats=D.copy(a.cut.beats);
    if(change==='account') b.cut.beats.at(-1).art=-1;
    if(change==='duration') b.cut.beats.at(-1).seconds++;
    if(change==='moment') { b.cut.beats[0].seconds++; b.cut.beats[1].seconds--; }
    enter(s,a,{item:'lap-7'});
    enter(s,b,{},change==='platform'?1:0);
    assert.deepEqual(D.peers(D.validate(s),a,0).matches,[]);
  }
});

test('the apparent 97% leader drops out on source, item or observation damage without rolling back edits',()=>{
  const s=D.seed();
  enter(s,at(s,0),{item:'lap-7',held:'20'});
  enter(s,at(s));
  D.editPost(s,1,'Unrelated work');
  assert.equal(D.peers(s,at(s,0),0).matches[0].row.held,97);
  for (const mutate of [
    (r,c)=>c.beats[0].voice+='!', (r,c)=>c.posts[0].text+='!', (r,c)=>c.posts[0].revision++,
    r=>r.item='other', r=>r.source+='b', r=>r.held=null, r=>delete r.held, r=>r.starters=null,
    r=>r.views=500, r=>r.scope='lifetime', r=>r.asOf='2024-03-09'
  ]) {
    const copy=D.copy(s), cut=at(copy).cut;
    mutate(cut.posts[0].reading,cut);
    const cold=D.validate(D.copy(copy));
    assert.equal(D.results(at(cold),0),null);
    assert.equal(D.peers(cold,at(cold,0),0).matches.length,0);
    assert.equal(at(cold).cut.posts[1].text,'Unrelated work');
    assert.equal(D.results(at(cold,0),0).held,20);
  }
});
