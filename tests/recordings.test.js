const test=require('node:test');
const assert=require('node:assert/strict');
const {JSDOM}=require('jsdom');
const {recorder, resampleInt16}=require('../studio/recordings.mjs');
const {endRecording}=require('../studio/end-recording.mjs');
const {createDock,voiceMarkup}=require('../studio/voice-dock.mjs');

function page(t){
  const win=new JSDOM('<main></main>',{url:'http://127.0.0.1/'}).window;
  t.after(()=>win.close());
  const root=win.document.querySelector('main');
  return {win,root,q:s=>root.querySelector(s)};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('all 30 seconds stay live, send once at zero, keep talking and confirm trash',async t=>{
  const {win,root,q}=page(t);
  let now=0,send=0,discard=0,loop;
  win.setInterval=fn=>{loop=fn;return 1;};
  win.clearInterval=()=>{};
  const start=()=>endRecording(root,{now:()=>now,initial:{state:'ready',level:0},send:()=>send++,discard:()=>discard++});
  const a=start();
  assert.match(root.textContent,/Still recording your voice · sending in 30s/);
  now=29999;loop();
  assert.equal(send,0);
  a.feed({state:'live',level:15});
  assert.equal(q('.mic').dataset.state,'live');
  assert.match(root.textContent,/sending in 1s/);
  now++;loop();loop();
  assert.equal(send,1);
  assert.ok(root.hidden);
  const b=start();
  q('[data-ed=count-cancel]').click();
  now+=40000;loop();
  assert.equal(send,1);
  assert.match(root.textContent,/Recording · auto-send off/);
  b.feed({state:'paused',reason:'muted',level:0});
  assert.match(root.textContent,/Mic muted/);
  assert.ok(!root.classList.contains('is-recording'));
  b.feed({state:'live',level:9});
  q('[data-ed=count-now]').click();
  assert.equal(send,2);
  start();
  q('[data-ed=count-trash]').click();
  assert.equal(win.document.activeElement.textContent,'Keep recording');
  now+=31000;loop();
  assert.equal(send,2);
  win.document.activeElement.click();await tick();
  assert.equal(discard,0);
  assert.ok(!root.hidden);
  q('[data-ed=count-trash]').click();
  win.document.querySelector('[data-delete]').click();
  await tick();loop();
  assert.equal(discard,1);
  assert.equal(send,2);
});

test('browser auto keeps its recording past 3 minutes and stops only on send',async t=>{
  const {win,root}=page(t);
  const saved=global.window;
  global.window=win;t.after(()=>{global.window=saved;});
  root.innerHTML=voiceMarkup;
  let now=1000,instance,stop=0;
  const sent=[];
  Object.defineProperty(win.navigator,'mediaDevices',{value:{getUserMedia:async()=>({getTracks:()=>[{stop(){}}]})}});
  win.MediaRecorder=class{
    constructor(){instance=this;}
    start(){this.state='recording';}
    stop(){this.state='inactive';stop++;this.onstop?.();}
  };
  const dock=createDock({root,desktop:false,projectId:'clip',sessionId:'browser-session',status(){},duck(){},onMode(){},now:()=>now,send:async(path,body)=>{sent.push(body);return {};}});
  dock.show(true);dock.modeTo('auto');await tick();
  instance.ondataavailable({data:new win.Blob(['before'])});
  now+=170000;
  dock.pastEnd();
  now+=29999;
  assert.equal(stop,0);
  assert.equal(instance.state,'recording');
  instance.ondataavailable({data:new win.Blob(['last words'])});
  now++;
  await dock.submitAuto();
  assert.equal(sent.length,1);
  assert.equal(Buffer.from(sent[0].audio,'base64').toString(),'beforelast words');
  assert.equal(sent[0].endWallMs-sent[0].startWallMs,200000);
  dock.destroy();
});

test('recorder starts only on request, previews and punches, protects deletion, and sends saved audio',async t=>{
  const {root,win,q}=page(t);
  let push,issue,started=0,paused=true;
  const proto=win.HTMLMediaElement.prototype;
  proto.play=async()=>{paused=false;};
  proto.pause=()=>{paused=true;};
  Object.defineProperty(proto,'paused',{get(){return paused;}});
  const calls=[];
  const request=async(path,o)=>{
    const base={cursor:0,rate:48000,count:0,frames:0,peaks:[],revision:0,hash:'abc',script:'Read this line.',labels:'0 1 Cue'};
    if(!o)return base;
    const data=JSON.parse(o.body),op=path.split('/').pop();
    calls.push({op,...data});
    if(op==='send')return {deliveryStatus:'delivered',ticket:'sent'};
    const end=op==='delete'?0:48000;
    return {...base,revision:data.revision+1,frames:end,cursor:end,peaks:[3000]};
  };
  const r=recorder(root,{request,projectId:'clip',openMic:async(w,fn,feedback)=>{
    started++;push=fn;issue=feedback;return {stop:async()=>{}};
  }});
  await r.ready;
  assert.equal(started,0);
  assert.equal(q('pre').textContent,'Read this line.');
  await q('[data-record]').onclick();
  assert.ok(root.classList.contains('is-recording'));
  issue('Mic muted');assert.match(root.textContent,/Mic muted/);issue('');
  push(new Int16Array(1218).fill(1400));push(new Int16Array(1218).fill(1900));
  assert.ok(q('path').getAttribute('d').length);
  assert.equal(q('.mic').dataset.state,'live');
  await q('[data-record]').onclick();
  assert.deepEqual(calls.map(r=>r.op),['chunk','stop']);
  assert.equal(win.localStorage.length,0);
  const wave=q('.take-wave');
  wave.getBoundingClientRect=()=>({left:50,width:100});
  wave.onclick({clientX:75});
  assert.equal(q('audio').currentTime,.25);
  assert.equal(paused,false);
  q('[data-audition]').click();
  await q('[data-record]').onclick();push(new Int16Array(300).fill(20));
  await q('[data-record]').onclick();
  assert.equal(calls[2].start,12000);
  await q('[data-undo]').onclick();
  const cancel=q('[data-trash]').onclick();
  assert.equal(win.document.activeElement.textContent,'Keep recording');
  win.document.activeElement.click();await cancel;
  assert.equal(calls.at(-1).op,'undo');
  const trash=q('[data-trash]').onclick();
  win.document.querySelector('[data-delete]').click();await trash;
  assert.equal(calls.at(-1).confirm,true);
  assert.ok(q('[data-send]').disabled);
  await q('[data-record]').onclick();push(new Int16Array(2000).fill(1500));await r.stop();
  await q('[data-send]').onclick();
  assert.equal(q('[data-send]').textContent,'Sent to agent');
  assert.equal(q('[data-trash]').disabled,true);
  r.destroy();
});

test('blocked microphone stays visibly off and sends nothing',async t=>{
  const {root,q}=page(t);
  const r=recorder(root,{projectId:'clip',request:async()=>({hash:'test',frames:0,cursor:0,peaks:[]}),
    openMic:async()=>{throw Object.assign(Error(),{name:'NotAllowedError'});}});
  await r.ready;await q('[data-record]').onclick();
  assert.match(root.textContent,/Mic blocked/);assert.ok(q('[data-send]').disabled);
  assert.ok(!root.classList.contains('is-recording'));r.destroy();
});

test('the audio worklet sends actual mono PCM at meter cadence, including the partial last block',()=>{
  let Processor;
  const blocks=[];
  class Worklet {port={postMessage:v=>blocks.push(v)};}
  const js=require('node:fs').readFileSync(require.resolve('../studio/pcm-worklet.mjs'),'utf8');
  require('node:vm').runInNewContext(js,{sampleRate:48000,AudioWorkletProcessor:Worklet,registerProcessor:(name,p)=>{Processor=p;}});
  const w=new Processor();
  const pcm=new Float32Array(48000).fill(.25);pcm[0]=-1;pcm[1]=1;
  w.process([[pcm]]);
  assert.equal(blocks.length,39);
  assert.equal(blocks[0][0],-32768);
  assert.equal(blocks[0][1],32767);
  assert.equal(blocks[0][2],8192);
  w.port.onmessage();
  assert.equal(blocks.at(-1),null);
  assert.equal(blocks.slice(0,-1).reduce((n,b)=>n+b.length,0),48000);
});

test('refresh recovers unacknowledged audio for the matching cut only',async t=>{
  const {root,win,q}=page(t);
  const writes=[];
  const stale='voice-draft:clip:old:chunk';
  win.localStorage.setItem(stale,'{}');
  win.localStorage.setItem('voice-draft:clip:abc:chunk',JSON.stringify({revision:2,part:'chunk',audio:'AQI='}));
  const r=recorder(root,{projectId:'clip',request:async(path,o)=>{
    if(!o)return {hash:'abc',frames:0,cursor:0,revision:2,peaks:[],script:'Keep this script.'};
    writes.push(JSON.parse(o.body));
    return {hash:'abc',revision:3,frames:48000,cursor:48000,peaks:[500]};
  }});
  await r.ready;
  assert.equal(writes.length,1);
  assert.equal(writes[0].audio,'AQI=');
  assert.equal(q('time').textContent,'1.00s');
  assert.equal(q('pre').textContent,'Keep this script.');
  assert.equal(win.localStorage.key(0),stale);
  assert.equal(win.localStorage.length,1);r.destroy();
});

test('recorder exposes Export WAV link, resamples non-48kHz audio, and stays unlocked on local save', async (t) => {
  const { root, q } = page(t);
  const r = recorder(root, {
    projectId: 'clip',
    request: async (path, o) => {
      if (!o) return { hash: 'abc', frames: 48000, cursor: 48000, revision: 2, peaks: [4000], script: '' };
      if (path.endsWith('/send')) return { savedLocal: true, deliveryStatus: 'local', wavUrl: '/api/edit/voice-takes/clip/preview?hash=abc&rev=2&download=1' };
      return { hash: 'abc', frames: 48000, cursor: 48000, revision: 2, peaks: [4000] };
    },
  });
  await r.ready;
  const link = q('[data-export-wav]');
  assert.equal(link.hidden, false);
  assert.match(link.getAttribute('href'), /download=1/);
  await q('[data-send]').onclick();
  assert.equal(q('[data-record]').disabled, false);
  assert.equal(q('[data-undo]').disabled, false);
  assert.equal(q('[data-trash]').disabled, false);
  assert.match(q('[data-save]').textContent, /Export WAV/i);
  // Resampler converts 44.1 kHz to ~48 kHz cleanly
  const out = [];
  const feed = resampleInt16(44100, 48000, (b) => out.push(...b));
  feed(new Int16Array(4410).fill(1000));
  assert.ok(out.length >= 4790 && out.length <= 4810, String(out.length));
  assert.equal(out[100], 1000);
  r.destroy();
});
