const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { voiceMarkup, createDock } = require('../studio/voice-dock.mjs');
const { dialogueGuard } = require('../server/edit-brain.mjs');

function setup(t, saved) {
  const win = new JSDOM(voiceMarkup,{url:'http://localhost/edit'}).window;
  const prev = global.window;
  global.window = win;
  const root=win.document.body.firstChild;
  if (saved) win.localStorage.setItem('contentos_voice_mode',saved);
  const sent=[], clock={now:1000};
  const make=()=>createDock({root,projectId:'scene',sessionId:'watch-123',desktop:true,
    status:()=>{},onMode:()=>{},now:()=>clock.now,duck:x=>clock.gain=x,
    send:async(path,body)=>{sent.push({path,body});return {transcript:'Trim two seconds'};}});
  const dock=make();
  dock.show(true);
  t.after(()=>{dock.destroy();win.close();global.window=prev;});
  const button = mode => root.querySelector('[data-talk='+mode+']');
  const pointer = name => button('hold').dispatchEvent(Object.assign(new win.Event(name,{bubbles:true}),{pointerId:9,button:0}));
  return {win,root,dock,button,pointer,sent,clock};
}

test('press, cancel, lost capture and release choose exactly one audio window',async t=>{
  const {pointer,sent,clock,button}=setup(t);
  let id;
  button('hold').setPointerCapture=value=>id=value;
  pointer('pointerup');
  assert.equal(sent.length,0);
  pointer('pointerdown');
  assert.equal(id,9);
  assert.ok(clock.gain<=.2);
  clock.now=2173;
  pointer('pointercancel');
  pointer('lostpointercapture');
  pointer('pointerup');
  assert.equal(clock.gain,1);
  assert.deepEqual(sent,[{path:'voice/slice',body:{projectId:'scene',sessionId:'watch-123',mode:'hold',startWallMs:1000,endWallMs:2173}}]);
  await Promise.resolve();
  pointer('pointerdown');
  clock.now=5000;
  pointer('lostpointercapture');
  assert.equal(sent.length,2);
});
test('click starts, click finishes, off cancels and restores normal volume',async t=>{
  const {button,sent,clock,root}=setup(t);
  button('click').click();
  clock.now+=1000;
  assert.ok(clock.gain<=.2);
  button('click').click();
  assert.equal(sent.length,1);
  assert.equal(clock.gain,1);
  await Promise.resolve();
  assert.match(root.textContent,/Trim two seconds/);
  button('click').click();
  button('off').click();
  assert.equal(sent.length,1);
  assert.equal(clock.gain,1);
});
test('Auto survives pauses, switching away and a new document until explicitly off',t=>{
  const a=setup(t,'off');
  a.button('auto').click();
  a.dock.show(false); a.dock.show(true);
  const b=setup(t,a.win.localStorage.getItem('contentos_voice_mode'));
  assert.equal(b.dock.mode(),'auto');
  b.dock.feed({state:'live',level:9});
  assert.equal(b.clock.gain,.316);
  b.button('off').click();
  assert.equal(b.win.localStorage.getItem('contentos_voice_mode'),'off');
});
test('dialogue holds require matching words during playback with weak foreground',()=>{
  const sample='The tide comes back';
  for (const playing of [true,false]) for (const lowForeground of [true,false])
    assert.equal(dialogueGuard(sample,sample,{playing,lowForeground}),playing && lowForeground?'bleed_ignored':null);
  assert.equal(dialogueGuard('Make this cut faster',sample,{playing:true,lowForeground:true}),null);
});


test('portable Auto rolls its local buffer without submitting unattended speech',async t=>{
  const {win,root,clock}=setup(t,'off');
  const tasks=[],sent=[];
  win.setTimeout=(f,ms)=>{tasks.push({f,ms});return tasks.length};
  let opened=0,started=0,stopped=0;
  win.navigator.mediaDevices={getUserMedia:async()=>{opened++;return {getTracks:()=>[{stop(){stopped++;}}]}}};
  win.MediaRecorder=class {start(){started++;this.state='recording'} stop(){this.state='inactive';this.onstop?.()}};
  const dock=createDock({root,desktop:false,now:()=>clock.now,send:async()=>sent.push(1),onMode(){},duck(){},status(){}});
  dock.show(true);
  assert.equal(opened,0);
  dock.modeTo('auto');
  await Promise.resolve();
  assert.equal(opened,1);
  clock.now+=179000;
  tasks.find(x=>x.ms===179000).f();
  await Promise.resolve();
  assert.equal(sent.length,0);
  assert.equal(started,2);
  dock.destroy();
  assert.equal(stopped,1);
});

test('desktop feedback separates monitoring, recording, live words, receipt and silence', t=>{
  const {root,dock,pointer,button,sent}=setup(t,'auto');
  const ribbon=()=>root.querySelector('[data-transcript]').textContent;
  const meter=root.querySelector('.mic');
  assert.match(ribbon(),/Checking mic/);
  dock.feed({state:'ready',level:0});
  assert.equal(ribbon(),'Listening');
  const rev=dock.preview();
  dock.feed({state:'live',level:12});
  assert.equal(ribbon(),'Hearing sound');
  dock.interim('make it',rev);
  dock.interim('make it shorter',rev);
  assert.equal(ribbon(),'Hearing · make it shorter');
  assert.equal(sent.length,0);
  dock.transcript('Make it shorter.');
  assert.match(ribbon(),/^Heard/);
  dock.result({recorded:true,pending:true});
  assert.doesNotMatch(ribbon(),/saved/);
  dock.result({recorded:true,itemCount:1});
  assert.match(ribbon(),/^Note saved/);
  for (const [reason,msg] of [['silent','No mic signal'],['offline','Transcriber offline'],['muted','Mic muted']]) {
    dock.feed({state:'paused',level:0,reason});
    assert.ok(ribbon().startsWith(msg));
    assert.equal(dock.preview(),null);
    assert.ok([...meter.children].every(i=>i.style.transform==='scaleY(0.125)'));
  }
  pointer('pointerdown');
  dock.feed({state:'live',level:9});
  assert.equal(meter.dataset.label,'Recording');
  dock.interim('old recording',rev);
  assert.doesNotMatch(ribbon(),/old recording/);
  button('off').click();
  button('click').click();
  dock.feed({state:'live',level:11});
  assert.equal(meter.dataset.label,'Recording');
  button('off').click();
  assert.equal(ribbon(),'Voice off');
  assert.equal(dock.preview(),null);
  assert.equal(sent.length,0);
});

test('browser audio frames move with injected PCM, recover from suspension and report muted, missing or denied input',async t=>{
  const {win,root}=setup(t,'off');
  let frame,pcm=0,ctx,denied=false;
  const track={stop(){},enabled:true};
  win.navigator.mediaDevices={getUserMedia:async()=>{
    if (denied) throw Object.assign(Error(),{name:'NotAllowedError'});
    return {getTracks:()=>[track]};
  }};
  win.MediaRecorder=class {start(){this.state='recording'}stop(){this.state='inactive'}};
  win.requestAnimationFrame=cb=>{frame=cb;return 1;};
  win.cancelAnimationFrame=()=>{};
  win.AudioContext=class {
    constructor(){ctx=this;this.state='suspended';}
    async resume(){this.state='running'}
    async close(){}
    createAnalyser(){return {getFloatTimeDomainData(a){for(let i=0;i<a.length;i++)a[i]=pcm*Math.sin(i/8);}}}
    createMediaStreamSource(){return {connect(){}}}
  };
  const seen=[];
  const dock=createDock({root,desktop:false,onMode(){},duck(){},status:x=>seen.push(x)});
  t.after(()=>dock.destroy());
  dock.show(true);
  assert.equal(ctx,undefined);
  dock.modeTo('auto');
  await Promise.resolve();
  assert.equal(ctx.state,'running');
  const heights=()=>[...root.querySelectorAll('.mic i')].map(i=>i.style.transform);
  frame(0);const silent=heights();
  assert.equal(new Set(silent).size,1);
  frame(2400);assert.equal(seen.at(-1).reason,'silent');
  const history=[];
  for(const [i,value] of [.01,.03,.08,.13,.4].entries()){
    pcm=value; frame(2450+i*20); history.push(seen.at(-1).level);
  }
  assert.equal(new Set(heights()).size,5);
  assert.ok(history.every((v,i)=>v>(history[i-1]??0)));
  track.muted=true;frame(2700);
  assert.equal(seen.at(-1).reason,'muted');
  assert.deepEqual(heights(),silent);
  track.muted=false;ctx.state='suspended';frame(2800);
  assert.equal(seen.at(-1).reason,'suspended');
  dock.modeTo('off');denied=true;dock.modeTo('auto');
  await Promise.resolve();
  assert.equal(seen.at(-1).reason,'denied');
  assert.match(root.textContent,/Mic blocked/);
});
