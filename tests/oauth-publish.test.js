const { fields:credentialFields }=require('../server/connectors/meta-graph.mjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { publisher } = require('../server/connectors/publish.mjs');
const { tokenVault } = require('../server/connectors/vault.mjs');
const { callback,official,nonce,hash } = require('../server/connectors/oauth.mjs');
const origin = 'http://127.0.0.1:4178';
const temp = t => {
  const dir=fs.mkdtempSync(join(tmpdir(),'studio-oauth-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
};

test('vault authenticates the binding and requires the local master key', t => {
  const dir=temp(t), vault=tokenVault(dir);
  const example=nonce(), a=vault.seal('a',example), b=vault.seal('a',example);
  assert.notEqual(a,b);
  assert.throws(()=>vault.open('b',a));
  const modified=Buffer.from(a,'base64');
  modified[31]^=1;
  assert.throws(()=>vault.open('a',modified.toString('base64')));
  const file=join(dir,'secrets','vault.key');
  const wrapped=fs.readFileSync(file,'utf8');
  if (process.platform==='win32') {
    assert.ok(Buffer.from(wrapped,'base64').length>32);
    const { dpapi }=require('../server/connectors/meta.mjs');
    assert.equal(Buffer.from(dpapi('Unprotect',wrapped),'base64').length,32);
  } else assert.equal(fs.statSync(file).mode & 0o777,0o600);
  assert.equal(tokenVault(dir).open('a',a),example);
});

test('OAuth only returns to the local address and uploads stay on provider hosts',()=>{
  for(const url of ['https://example.com','http://localhost:4178','http://127.0.0.1:4178/away','http://0.0.0.0:80'])
    assert.throws(()=>callback(url,'youtube'));
  assert.equal(callback(origin,'youtube'),origin + '/oauth/youtube/callback');
  for(const url of ['https://www.googleapis.com.example.org','https://me@www.googleapis.com','http://www.googleapis.com','https://graph.facebook.com'])
    assert.throws(()=>official('youtube',url));
});

function setup(t) {
  const dir=fs.mkdtempSync(join(tmpdir(),'desk-drafts-'));
  const file=join(dir,'sample.mp4');
  const bytes=Buffer.from('a local movie test');
  fs.writeFileSync(file,bytes);
  const item={id:'film',vertical:'a',kind:'video',title:'River',hash:hash(bytes),decision:{seq:2}};
  const thumb=Buffer.from([255,216,255,224,1]), thumbFile=join(dir,'cover.jpg');
  fs.writeFileSync(thumbFile,thumb);
  item.post={title:'River',copy:'A river at dusk',tags:['river'],categoryId:'22',madeForKids:false,thumbnail:{hash:hash(thumb)}};
  const {contract,packagingHash}=require('../server/video-proof.mjs');
  item.package={signature:hash(JSON.stringify(item.post)),ready:true,evidence:{
    contract,cut:hash('cut'),packaging:hash('packaging'),music:hash('music'),payload:packagingHash(item.post,item.hash)}};
  const event={seq:2,item:item.id,action:'approve',hash:item.hash,packageHash:item.package.signature};
  const auth=nonce(), sampleKey=nonce();
  const state={now:Date.now(),calls:[],account:'123',file,item,event,sampleKey,auth,dir};
  const transport=async(url,args)=>{
    state.calls.push({url,args});
    assert.equal(args.redirect,'error');
    const json=data=>Response.json(data);
    state.onCall?.(url,args);
    if(url.includes('/token') || url.includes('/access_token')) return json({[credentialFields.access]:auth,expires_in:3600});
    if(url.includes('/channels?'))return json({items:[{id:state.account,snippet:{title:'River TV'}}]});
    if(url.includes('/me/accounts'))return json({data:[{id:'123',[credentialFields.access]:auth}]});
    if(url.includes('/me?'))return json({id:'123',name:'River TV'});
    if(url.includes('/user/info/'))return json({data:{user:{open_id:'123',display_name:'River TV'}}});
    if(url.includes('/upload/youtube') && args.method==='POST')return new Response('',{headers:{location:'https://www.googleapis.com/upload/movie'}});
    if(url.includes('/videos')) {
      const phase=args.body.get('upload_phase');
      if(phase==='start')return json({upload_session_id:'session',video_id:'film',start_offset:0,end_offset:bytes.length});
      if(phase==='transfer')return json({start_offset:bytes.length,end_offset:bytes.length});
      return json({success:true});
    }
    if(url.includes('/inbox/video/init/'))return json({data:{publish_id:'film',upload_url:'https://open-upload.tiktokapis.com/video/' }});
    if(args.method==='PUT') {
      if(state.fail)throw Error(sampleKey);
      return json({id:'film'});
    }
    throw Error('Unexpected call');
  };
  const { sampleKey: clientSecret } = state;
  const app={clientId:'test',clientSecret,pages:{a:'123'}};
  const cuts={
    record:(item,state)=>{ if (state === 'posted') item.posted=true; },
    blocked:(id,digest)=>id===item.id && state.blocked===digest,
    superseded:({id,hash:digest})=>id===item.id && state.superseded===digest,
  };
  const options={dir,cuts,now:()=>state.now,decisions:async()=>({items:[item],verticals:[{id:'a',label:'River TV'},{id:'b',label:'Slate'}]}),
    events:()=>[event],media:async digest=>digest===hash(thumb)?{file:thumbFile,type:'image/jpeg'}:({file:digest === state.masterHash ? state.masterFile : file,type:'video/mp4'}),transport,apps:{youtube:app,facebook:app,tiktok:app}};
  state.app=app;
  let api=publisher(options);
  t.after(()=>{api.close();fs.rmSync(dir,{recursive:true,force:true});});
  const send=(path,input)=>api.handle(path.split('/'),'POST',input,origin);
  const begin=async(p,c='a')=>new URL((await send('oauth/'+p+'/start',{channel:c})).url).searchParams;
  const finish=(p,params)=>api.callback(p,origin,params.get('state'),'test-code');
  return Object.assign(state,{ send,begin,finish,
    safe:s=>api.safe(s),restart(){api.close();api=publisher(options);},
    status:async()=> (await api.handle(['oauth','status'],'GET')).channels[0],
    async connect(p) {
      const grant=await begin(p);
      assert.equal(grant.get('code_challenge_method'),'S256');
      await finish(p,grant);
      const body=state.calls.find(c=>c.args.body instanceof URLSearchParams && c.args.body.has('code_verifier')).args.body;
      const expected=hash(body.get('code_verifier'));
      assert.equal(grant.get('code_challenge'),p==='tiktok'?expected:Buffer.from(expected,'hex').toString('base64url'));
      state.calls.length=0;
      return {platform:p,channel:'a',account:'123',hash:item.hash,item:'film'};
    }});
}

test('atomic single-use state, TTL, identity collisions, response trap and token isolation',async t=>{
  const s=setup(t), p='youtube';
  const expired=await s.begin(p);
  s.now+=600001;
  await assert.rejects(s.finish(p,expired));
  const grant=await s.begin(p);
  const outcomes=await Promise.allSettled([s.finish(p,grant),s.finish(p,grant)]);
  assert.equal(outcomes.filter(o=>o.status==='fulfilled').length,1);
  await assert.rejects(s.finish(p,await s.begin(p,'b')));
  s.account='456';
  await assert.rejects(s.finish(p,await s.begin(p)));
  for(const marker of [s.auth,s.sampleKey]) {
    assert.throws(()=>s.safe({error:marker}),e=>e.status===500);
    assert.ok(!fs.readFileSync(join(s.dir,'connectors.sqlite')).includes(Buffer.from(marker)));
  }
});

async function publicGrant(s, input) {
  let grant = await s.send('publish/check',input);
  for (const step of [1,2,3]) {
    assert.equal(grant.confirmToken,undefined);
    grant = await s.send('publish/step',{...input,step,challenge:grant.challenge});
  }
  assert.ok(grant.confirmToken);
  return grant.confirmToken;
}

test('public steps cannot be skipped, replayed, expired, swapped or carried to another cut',async t=>{
  const s=setup(t), base=await s.connect('youtube');
  const live={...base,mode:'live',consent:true};
  const check=input=>s.send('publish/check',input), confirm=input=>s.send('publish/confirm',input);
  const step=(challenge,step,extra)=>s.send('publish/step',{...live,challenge,step,...extra});
  for(const bad of [{visibility:'public'},{draftPrivacy:'public'},{privacyStatus:'public'},{mode:'public'}])
    await assert.rejects(check({...base,...bad}));
  for(const platform of ['instagram','x','tiktok']) await assert.rejects(check({...live,platform}));
  await assert.rejects(s.send('publish/arm',base),{status:404});
  await assert.rejects(confirm(live),{status:409});
  await assert.rejects(step((await check(live)).challenge,3),{status:409});
  const first=(await check(live)).challenge;
  const second=(await step(first,1)).challenge;
  await assert.rejects(step(first,1),{status:409});
  await assert.rejects(confirm({...live,confirmToken:second}),{status:409});
  await assert.rejects(step((await check(live)).challenge,1,{hash:hash('replacement')}),{status:409});
  const changed=(await step((await check(live)).challenge,1)).challenge;
  fs.appendFileSync(s.file,'changed');
  await assert.rejects(step(changed,2),{status:412});
  fs.writeFileSync(s.file,'a local movie test');
  const draft=await check({...base,draftPrivacy:'unlisted'});
  await assert.rejects(confirm({...live,confirmToken:draft.confirmToken}),{status:409});
  await assert.rejects(confirm({...live,confirmToken:await publicGrant(s,live),title:'Other'}));
  const expired=await publicGrant(s,live);
  s.now+=120001;
  await assert.rejects(confirm({...live,confirmToken:expired}),{status:409});
  const revoked=await publicGrant(s,live);
  s.event.revoked=1;
  await assert.rejects(confirm({...live,confirmToken:revoked}),{status:409});
  assert.equal(s.calls.length,0);
});

test('private, draft and inbox destinations require a real confirmation and cannot repeat',async t=>{
  for(const platform of ['youtube','facebook','tiktok']) {
    const s=setup(t), base=await s.connect(platform);
    const grant=await s.send('publish/check',base);
    assert.equal(s.calls.length,0);
    const input={...base,consent:true,confirmToken:grant.confirmToken};
    assert.equal((await s.send('publish/confirm',input)).state,'accepted');
    await assert.rejects(s.send('publish/confirm',input));
    assert.ok((await s.send('publish/check',base)).reason);
    if(platform==='youtube')assert.equal(JSON.parse(s.calls[1].args.body).status.privacyStatus,'private');
    if(platform==='facebook') {
      const forms=s.calls.slice(-3).map(c=>c.args.body);
      assert.deepEqual(forms.map(f=>f.get('upload_phase')),['start','transfer','finish']);
      assert.equal(forms[2].get('published'),'false');
      assert.equal(forms[2].get('unpublished_content_type'),'DRAFT');
    }
    if(platform==='tiktok') {
      assert.ok(s.calls[1].url.endsWith('/post/publish/inbox/video/init/'));
      assert.equal(s.calls.at(-1).args.headers.Authorization,undefined);
    }
  }
});

test('an interrupted upload stays blocked across restart without exposing raw errors',async t=>{
  const s=setup(t), base=await s.connect('youtube');
  const {confirmToken}=await s.send('publish/check',base);
  s.fail=true;
  await assert.rejects(s.send('publish/confirm',{...base,confirmToken,consent:true}),e=>e.status===409 && !e.message.includes(s.sampleKey));
  s.restart();
  assert.equal((await s.status()).uploads[0].state,'outcome_unknown');
  const db=new DatabaseSync(join(s.dir,'connectors.sqlite'));
  db.exec("UPDATE publish_jobs SET state='publishing'");
  db.close();
  s.restart();
  assert.equal((await s.status()).uploads[0].state,'outcome_unknown');
  assert.equal((await s.send('publish/check',base)).confirmToken,null);
});


test('changing a pinned Page on restart blocks the old identity before network access',async t=>{
  const s=setup(t), base=await s.connect('facebook');
  s.app.pages.a='456';s.restart();
  assert.equal((await s.send('publish/check',base)).confirmToken,null);
  await assert.rejects(s.send('oauth/facebook/test',base));
  assert.equal(s.calls.length,0);
});
test('only three public confirmations reach the mock receiver once',async t=>{
  const s=setup(t), base=await s.connect('youtube');
  const live={...base,mode:'live',consent:true};
  const confirmToken=await publicGrant(s,live);
  const send=()=>s.send('publish/confirm',{...live,confirmToken});
  assert.equal((await send()).state,'accepted');
  await assert.rejects(send(),{status:409});
  assert.equal(s.calls.filter(c=>c.args.method==='PUT').length,1);
  assert.equal(s.item.posted,true);
  assert.equal(JSON.parse(s.calls[1].args.body).status.privacyStatus,'public');
});

test('a paired upload original requires both exact files and never silently uses the review copy', async t => {
  const s = setup(t), base = await s.connect('youtube');
  const bytes = Buffer.from('full resolution movie');
  s.masterFile = join(s.dir, 'original.mp4');
  fs.writeFileSync(s.masterFile, bytes);
  s.masterHash = hash(bytes);
  const request = { ...base, masterHash:s.masterHash };
  const check = input => s.send('publish/check',input);
  await assert.rejects(check(request), /original/);
  s.item.master = { hash:s.masterHash };
  s.blocked=s.masterHash;
  await assert.rejects(check(request),{status:409});
  s.blocked=null;
  await assert.rejects(check(base), /original/);
  await assert.rejects(check({ ...request, masterHash:s.item.hash }), /original/);
  await assert.rejects(check({ ...request, exportName:'other.mp4' }), /original/);
  const grant = await check(request);
  assert.equal(grant.digest, s.masterHash);
  assert.equal(grant.visibility, 'Private');
  fs.writeFileSync(s.masterFile, 'changed');
  await assert.rejects(s.send('publish/confirm',{ ...request, confirmToken:grant.confirmToken, consent:true }), /original changed/);
  fs.writeFileSync(s.masterFile, bytes);
  fs.writeFileSync(s.file, 'changed');
  await assert.rejects(check(request), /cut changed/);
  s.item.master = null;
  await assert.rejects(check(base), /unavailable/);
  assert.equal(s.calls.length,0);
});

test('a send-back cancels an already checked upload before any platform request',async t=>{
  const s=setup(t);
  const request=await s.connect('youtube');
  const {confirmToken}=await s.send('publish/check',request);
  assert.ok(confirmToken);
  const before=s.calls.length;
  s.blocked=s.item.hash;
  await assert.rejects(s.send('publish/confirm',{...request,confirmToken,consent:true}),{status:409});
  assert.equal(s.calls.length,before);
});

test('an absent, legacy or incomplete video package cannot mint or use a grant',async t=>{
  const s=setup(t), request=await s.connect('youtube');
  const pack=s.item.package;
  for (const evidence of [null,undefined,{...pack.evidence,cut:null},{...pack.evidence,packaging:null},
    {...pack.evidence,contract:'old'},{...pack.evidence,music:null},{...pack.evidence,payload:hash('stale')}]) {
    s.item.package=pack;
    const {confirmToken}=await s.send('publish/check',request);
    assert.ok(confirmToken);
    s.item.package=evidence===null ? undefined : {...pack,evidence};
    await assert.rejects(s.send('publish/check',request),{status:409});
    await assert.rejects(s.send('publish/confirm',{...request,consent:true,confirmToken}),{status:409});
  }
  s.item.package=pack;
  s.event.packageHash=hash('old signature');
  assert.equal((await s.send('publish/check',request)).confirmToken,null);
  await assert.rejects(s.send('publish/confirm',{...request,consent:true}),{status:403});
  assert.equal(s.calls.length,0);
});

test('a single unfinished voice check allows a confirmed draft only, and a send-back revokes it',async t=>{
  const s=setup(t), base=await s.connect('youtube');
  s.item.rev=s.event.seq;
  s.event.revoked=1;
  s.item.decision=null;
  s.item.needsVoice=true;
  s.item.cut={state:'cooking',blocked:true,seq:4};
  const missing=['Finish the voice track'];
  Object.assign(s.item.package,{ready:false,missing});
  const input={...base,overrideIncomplete:true,visibility:'unlisted',sha256:base.hash,cutSeq:4,
    packageSignature:s.item.package.signature,missing};
  const grant=async()=> (await s.send('publish/check',input)).confirmToken;
  const confirmToken=await grant();
  await assert.rejects(s.send('publish',{...input,consent:true}),{status:409});
  s.item.cut={state:'working',blocked:true,rejected:true,seq:5};
  await assert.rejects(s.send('publish',{...input,cutSeq:5,consent:true,confirmToken}),{status:409});
  s.item.cut={state:'cooking',blocked:true,seq:6};
  await assert.rejects(grant(),{status:409});
  assert.equal(s.calls.length,0);
  input.cutSeq=6;
  assert.equal((await s.send('publish',{...input,consent:true,confirmToken:await grant()})).state,'accepted');
  assert.equal(s.item.needsVoice,true);
  assert.equal(s.item.package.ready,false);
});

test('a missing package or voice take is not reported as a rejected cut',async t=>{
  const s=setup(t);
  const request=await s.connect('youtube');
  const before=s.calls.length;
  s.item.cut={state:'cooking',blocked:true};
  s.item.package.ready=false;
  await assert.rejects(s.send('publish/check',request),{status:409,message:'Finish the package before uploading.'});
  s.item.needsVoice=true;
  await assert.rejects(s.send('publish/check',request),{status:409,message:'Record the final voice track first.'});
  assert.equal(s.calls.length,before);
});

async function panel(t,s) {
  const { JSDOM } = require('jsdom');
  const { publishPanel } = require('../studio/publish.mjs');
  const win = new JSDOM('<main></main>',{url:origin+'/edit?tab=publish'}).window;
  win.HTMLDialogElement.prototype.showModal = function() { this.open=true; };
  const root=win.document.querySelector('main');
  const old={window:global.window,fetch:global.fetch};
  const steps=[];
  Object.assign(global,{window:win,fetch:async(path,opts)=>{
    if (path==='/api/oauth/status') return Response.json({channels:[await s.status()]});
    const input=JSON.parse(opts.body);
    if (path.endsWith('/step')) steps.push(input.step);
    return Response.json(await s.send(path.slice(5),input));
  }});
  t.after(()=>{Object.assign(global,old);win.close();});
  s.item.decision.action='approve';
  const open=()=>publishPanel(root,s.item,{});
  await open();
  const q=css=>root.querySelector(css);
  async function wait(fn) {
    for (let j=0;j<500;j++) {
      if (fn()) return;
      await new Promise(r=>setTimeout(r,10));
    }
    assert.fail(root.textContent);
  }
  return {root,q,open,wait,steps};
}

for (const privacy of ['Unlisted','Private']) test('one click saves the exact '+privacy+' YouTube draft',async t=>{
  const s=setup(t);
  await s.connect('youtube');
  const {root,q,open,wait}=await panel(t,s);
  assert.equal(q('[data-status]').textContent,'Not uploaded yet — 0 drafts or posts sent for this cut');
  assert.doesNotMatch(root.textContent,/\bARM\b|Type PUBLISH/);
  assert.equal(q('[name=privacy]').value,'unlisted');
  if (privacy==='Private') {
    q('[name=privacy]').value='private';
    q('[name=privacy]').onchange();
  }
  assert.equal(q('[data-check]').textContent,'Post draft ('+privacy+')');
  q('[data-check]').click();
  q('[data-check]').click();
  const saved=()=>q('[data-status]').textContent.includes('Draft saved ('+privacy+')');
  await wait(saved);
  assert.deepEqual(s.calls.filter(c=>c.url.includes('/videos?')).map(c=>JSON.parse(c.args.body).status.privacyStatus),[privacy.toLowerCase()]);
  assert.equal(s.calls.filter(c=>c.args.method==='PUT').length,1);
  await open();
  assert.ok(saved());
  assert.equal(q('[data-status] a').href,'https://studio.youtube.com/video/film/edit');
  assert.ok(q('[data-check]').disabled);
});

test('public dialog starts on Cancel, resets on dismissal and sends only after click three',async t=>{
  const s=setup(t);
  await s.connect('youtube');
  const {root,q,wait,steps,open}=await panel(t,s);
  const show=async()=>{
    q('[data-public]').open=true;
    q('[data-live]').click();
    await wait(()=>q('dialog'));
    assert.match(q('dialog').textContent,/PUBLIC — EVERYONE CAN SEE THIS[\s\S]*River[\s\S]*River TV/);
    assert.equal(root.ownerDocument.activeElement.textContent,'Cancel');
    assert.equal(q('[data-step]').textContent,'Confirm 1 of 3');
  };
  const click=async()=>{q('[data-step]').click();await wait(()=>q('[data-step]')?.disabled===false);};
  await show();
  await click();
  q('[autofocus]').click();
  assert.equal(q('dialog'),null);
  await show();
  await click();
  s.item.cut={state:'rejected',blocked:true,reason:'Fix the opening'};
  s.item.status={label:'Sent back'};
  await open();
  assert.equal(q('dialog'),null);
  assert.ok(q('[data-check]').disabled);
  assert.match(root.textContent,/Fix the opening/);
  delete s.item.cut;
  await open();
  await show();
  await click();
  await click();
  assert.equal(q('[data-step]').textContent,'Final confirm 3 of 3 · Publish Public');
  assert.equal(s.calls.length,0);
  q('[data-step]').click();
  await wait(()=>q('[data-status]').textContent.includes('Published (Public)'));
  assert.deepEqual(steps,[1,1,1,2,3]);
  assert.equal(JSON.parse(s.calls[1].args.body).status.privacyStatus,'public');
});

test('unconnected or unfinished cuts explain the disabled action without sending',async t=>{
  const s=setup(t);
  s.item.package.ready=false;
  s.item.package.missing=['Final voice','Full-video comparison'];
  const {root,q}=await panel(t,s);
  assert.ok(q('[data-check]').disabled);
  assert.match(root.textContent,/Final voice.*Full-video comparison/);
  assert.equal(q('[data-accounts]').getAttribute('href'),'/?channel=a#/channels');
  assert.equal(s.calls.length,0);
});

test('unconfirmed uploads never read as unsent or allow a second attempt',async t=>{
  const s=setup(t);
  await s.connect('youtube');
  s.fail=true;
  const {q,wait,open}=await panel(t,s);
  q('[data-check]').click();
  await wait(()=>q('[data-result]').textContent.includes('Check the platform'));
  await open();
  assert.match(q('[data-status]').textContent,/Upload unconfirmed/);
  assert.equal(q('[data-check]').disabled,true);
  assert.equal(q('[data-public]').hidden,true);
  assert.equal(s.calls.filter(c=>c.args.method==='PUT').length,1);
});

test('a schedule shows the Central date, time and cancellation action',async t=>{
  const s=setup(t);
  s.item.drafts=[{platform:'page',state:'scheduled',slot:Date.now()+900000}];
  const {q}=await panel(t,s);
  assert.match(q('[data-status]').textContent,/Scheduled.*\d+:\d\d [AP]M CT/);
  assert.equal(q('[data-cancel]').textContent,'Cancel schedule');
});

test('cancelling while the last public confirmation is pending prevents the send',async t=>{
  const { JSDOM }=require('jsdom');
  const { publicDialog }=require('../studio/publish.mjs');
  const win=new JSDOM('<main></main>').window;
  t.after(()=>win.close());
  win.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  const root=win.document.querySelector('main');
  const final=Promise.withResolvers();
  let sent=0;
  publicDialog(root,{title:'River',account:'River TV',challenge:nonce(),
    advance:async({step})=>step===3?final.promise:{challenge:nonce()},send:()=>sent++,fail:assert.fail});
  const click=()=>root.querySelector('[data-step]').onclick({detail:1});
  await click();
  await click();
  const pending=click();
  root.querySelector('[autofocus]').click();
  final.resolve({confirmToken:nonce()});
  await pending;
  assert.equal(sent,0);
});

test('a cut replaced while the platform opens the upload never sends a byte',async t=>{
  // The call that opens each upload, and the calls that would carry the video itself.
  const opens={youtube:u=>u.includes('uploadType=resumable'),facebook:(u,a)=>a.body?.get?.('upload_phase')==='start',tiktok:u=>u.includes('/inbox/video/init/')};
  const carries=c=>c.args.method==='PUT' || c.args.body?.get?.('upload_phase')==='transfer';
  for(const platform of ['youtube','facebook','tiktok']) for(const replaced of [true,false]) {
    const s=setup(t), base=await s.connect(platform);
    const {confirmToken}=await s.send('publish/check',base);
    let opened=0;
    s.onCall=(url,args)=>{ if(opens[platform](url,args)) { opened++; if(replaced) s.superseded=s.item.hash; } };
    const send=s.send('publish/confirm',{...base,confirmToken,consent:true});
    if(replaced) await assert.rejects(send,{status:409}); else assert.equal((await send).state,'accepted');
    assert.equal(opened,1,platform);
    assert.equal(s.calls.filter(carries).length,replaced ? 0 : 1,platform);
    // Nothing left this computer, so the attempt is a plain failure and not an unknown outcome.
    assert.equal((await s.status()).uploads[0].state,replaced ? 'failed' : 'accepted',platform);
  }
});

test('a replaced cut is refused before the unfinished-draft exception is considered',async t=>{
  const s=setup(t), base=await s.connect('youtube');
  s.item.package.ready=false;s.item.package.missing=['Voice'];
  s.item.cut={state:'working',seq:4};s.item.rev=2;
  const input={...base,overrideIncomplete:true,visibility:'private',sha256:s.item.hash,packageSignature:s.item.package.signature,missing:['Voice']};
  assert.ok((await s.send('publish/check',input)).confirmToken,'control: the current cut can still be saved as a private draft');
  s.superseded=s.item.hash;
  await assert.rejects(s.send('publish/check',input),{status:409,message:'Cut replaced.'});
  assert.equal(s.calls.length,0);
});

test('the ledger knows a replaced cut from the current one and from another item',()=>{
  const {cutLedger}=require('../server/cuts.mjs');
  const db=new DatabaseSync(':memory:');
  try {
    const cuts=cutLedger(db), one={id:'a.film',hash:'1'.repeat(64)}, two={id:'a.film',hash:'2'.repeat(64)};
    assert.equal(cuts.superseded(one),false,'an unregistered cut is not a replaced one');
    cuts.registerCut(one);
    assert.equal(cuts.superseded(one),false);
    cuts.registerCut(two);
    assert.equal(cuts.superseded(one),true);
    assert.equal(cuts.superseded(two),false);
    assert.equal(cuts.superseded({id:'b.film',hash:one.hash}),false);
  } finally {db.close();}
});
