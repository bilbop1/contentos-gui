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

test('no network without exact approval, arm, consent, unexpired matching check and typed phrase',async t=>{
  const s=setup(t), base=await s.connect('youtube');
  const live={...base,mode:'live',consent:true};
  const check=input=>s.send('publish/check',input), confirm=input=>s.send('publish/confirm',input);
  await assert.rejects(check({...base,visibility:'public'}));
  await assert.rejects(check(live));
  for(const platform of ['instagram','x']) await assert.rejects(check({...base,platform}));
  await assert.rejects(confirm(base));
  await s.send('publish/arm',{...base,phrase:'ARM River TV'});
  let grant=await check(live);
  await assert.rejects(confirm({...live,confirmToken:grant.confirmToken,phrase:'PUBLISH Other'}));
  const send=input=>confirm({...live,confirmToken:grant.confirmToken,phrase:'PUBLISH River TV',...input});
  await assert.rejects(send());
  grant=await check(live);
  await assert.rejects(send({title:'A different title'}));
  grant=await check(live);
  s.now+=120001;
  await assert.rejects(send());
  grant=await check(live);
  s.event.revoked=1;
  await assert.rejects(send());
  s.event.revoked=null;
  grant=await check(live);
  fs.appendFileSync(s.file,'changed');
  await assert.rejects(send(),e=>e.status===412);
  s.now+=1800000;
  await assert.rejects(check(live));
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
test('only the explicitly armed and signed public request reaches the mock receiver',async t=>{
  const s=setup(t), base=await s.connect('youtube');
  const live={...base,mode:'live',consent:true};
  await s.send('publish/arm',{...base,phrase:'ARM River TV'});
  const { confirmToken }=await s.send('publish/check',live);
  assert.equal((await s.send('publish/confirm',{...live,confirmToken,phrase:'PUBLISH River TV'})).state,'accepted');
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
