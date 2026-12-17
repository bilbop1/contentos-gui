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


test('3-min rollover preservation: Auto and Click retain 100% of chunks across 0..305,000 ms with 0 silent drops', async (t) => {
  for (const mode of ['auto', 'click']) {
    const { win, root, clock } = setup(t, 'off');
    const tasks = [];
    const sent = [];
    win.setTimeout = (f, ms) => { tasks.push({ f, ms, cleared: false }); return tasks.length; };
    win.clearTimeout = (id) => { if (tasks[id - 1]) tasks[id - 1].cleared = true; };
    let recInstance = null, started = 0, silentDrops = 0;
    win.navigator.mediaDevices = { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) };
    win.MediaRecorder = class {
      constructor() { recInstance = this; }
      start() { started++; this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        if (!this.onstop) silentDrops++;
        this.onstop?.();
      }
    };
    const dock = createDock({
      root, desktop: false, projectId: 'clip', sessionId: 'sess-5m',
      now: () => clock.now,
      send: async (path, body) => { sent.push({ path, body }); return { transcript: 'Keep it' }; },
      onMode() {}, duck() {}, status() {},
    });
    dock.show(true);
    if (mode === 'auto') {
      dock.modeTo('auto');
      await Promise.resolve();
    } else {
      root.querySelector('[data-talk=click]').click();
      await Promise.resolve();
    }
    assert.equal(started, 1);
    recInstance.ondataavailable({ data: new win.Blob(['chunk-0s-']) });
    clock.now += 179000;
    // No 179,000 ms silent wipe timer may exist
    assert.equal(tasks.some((x) => !x.cleared && x.ms === 179000), false);
    assert.equal(tasks.some((x) => !x.cleared && x.ms === 180000), false);
    recInstance.ondataavailable({ data: new win.Blob(['chunk-180s-']) });
    clock.now += 126000; // total 305,000 ms (> 5 minutes)
    recInstance.ondataavailable({ data: new win.Blob(['chunk-305s']) });
    assert.equal(started, 1);
    assert.equal(silentDrops, 0);
    assert.equal(dock.hasPendingAudio(), true);
    if (mode === 'auto') await dock.submitAuto();
    else {
      root.querySelector('[data-talk=click]').click();
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(sent.length, 1);
    assert.equal(Buffer.from(sent[0].body.audio, 'base64').toString(), 'chunk-0s-chunk-180s-chunk-305s');
    assert.equal(sent[0].body.endWallMs - sent[0].body.startWallMs, 305000);
    dock.destroy();
  }
});

test('browser dock shows honest offline message instead of fake Listening when transcriber is not installed', (t) => {
  const { root } = setup(t, 'off');
  const dock = createDock({
    root, desktop: false, projectId: 'clip', sessionId: 'sess-off',
    transcriber: { ready: false, mode: 'browser', reason: 'faster_whisper_missing' },
    status() {}, onMode() {}, duck() {}, send: async () => ({}),
  });
  t.after(() => dock.destroy());
  dock.show(true);
  dock.modeTo('auto');
  dock.feed({ state: 'ready', level: 0 });
  const text = root.querySelector('[data-transcript]').textContent;
  assert.match(text, /voice-to-text not installed/i);
  assert.doesNotMatch(text, /^Listening$/);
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

test('P0-3: pagehide flushes buffered chunk, hide+destroy uploads, and switching away during pending Auto upload preserves next recording', async (t) => {
  function browserFixture() {
    const { win, root, clock } = setup(t, 'off');
    const recorders = [];
    win.navigator.mediaDevices = { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) };
    win.MediaRecorder = class {
      constructor() {
        this.state = 'inactive';
        recorders.push(this);
      }
      start() { this.state = 'recording'; }
      requestData() {}
      stop() {
        this.state = 'inactive';
        this.onstop?.();
      }
    };
    return { win, root, clock, recorders };
  }
  const wait = async (ok, ms = 1500) => {
    for (let i = 0; i < ms / 10 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(ok());
  };

  // (a) pagehide with buffered chunk flushes/uploads instead of discarding
  {
    const { win, root, clock, recorders } = browserFixture();
    const sent = [];
    const dock = createDock({
      root, desktop: false, projectId: 'clip', sessionId: 'sess-ph',
      now: () => clock.now,
      send: async (path, body, opts) => { sent.push({ path, body, opts }); return { saved: true }; },
      onMode() {}, duck() {}, status() {},
    });
    t.after(() => dock.destroy());
    dock.show(true);
    dock.modeTo('auto');
    await Promise.resolve();
    recorders[0].ondataavailable({ data: new win.Blob(['pagehide-chunk']) });
    win.dispatchEvent(new win.Event('pagehide'));
    await wait(() => sent.length === 1);
    assert.equal(sent[0].path, 'voice/upload');
    assert.equal(sent[0].opts?.keepalive, true);
    assert.equal(Buffer.from(sent[0].body.audio, 'base64').toString(), 'pagehide-chunk');
  }

  // (b) show(false) immediately followed by destroy() still produces an upload
  {
    const { win, root, clock, recorders } = browserFixture();
    const sent = [];
    const dock = createDock({
      root, desktop: false, projectId: 'clip', sessionId: 'sess-hd',
      now: () => clock.now,
      send: async (path, body) => { sent.push({ path, body }); return { saved: true }; },
      onMode() {}, duck() {}, status() {},
    });
    dock.show(true);
    dock.modeTo('auto');
    await Promise.resolve();
    clock.now += 1500;
    recorders[0].ondataavailable({ data: new win.Blob(['hide-then-destroy']) });
    dock.show(false);
    dock.destroy();
    await wait(() => sent.length === 1);
    assert.equal(Buffer.from(sent[0].body.audio, 'base64').toString(), 'hide-then-destroy');
  }

  // (c) switching away while preceding Auto upload is still pending preserves and uploads next recording
  {
    const { win, root, clock, recorders } = browserFixture();
    const sent = [];
    let releaseFirst;
    const firstPending = new Promise((r) => { releaseFirst = r; });
    const dock = createDock({
      root, desktop: false, projectId: 'clip', sessionId: 'sess-switch',
      now: () => clock.now,
      send: async (path, body) => {
        const entry = { path, payload: Buffer.from(body.audio, 'base64').toString() };
        sent.push(entry);
        if (sent.length === 1) await firstPending;
        return { saved: true };
      },
      onMode() {}, duck() {}, status() {},
    });
    t.after(() => dock.destroy());
    dock.show(true);
    dock.modeTo('auto');
    await Promise.resolve();
    recorders[0].ondataavailable({ data: new win.Blob(['first-auto-take']) });
    clock.now += 2000;
    const firstCall = dock.submitAuto();
    await wait(() => recorders.length === 2);
    // Recording #1 upload is still pending; speak into Recording #2 and switch away
    recorders[1].ondataavailable({ data: new win.Blob(['second-after-switch']) });
    clock.now += 2000;
    dock.show(false);
    await wait(() => sent.length === 2);
    releaseFirst();
    await firstCall;
    assert.deepEqual(
      sent.map((x) => x.payload).sort(),
      ['first-auto-take', 'second-after-switch'],
    );
  }
});

test('P0-3 (async MediaRecorder): switching away 400ms into 2nd recording with 1st upload pending, pagehide with 804+200 bytes, and buffered hide+destroy preserve all 1,004 bytes', async (t) => {
  const chunk804 = Buffer.alloc(804, 0x41);
  const chunk200 = Buffer.alloc(200, 0x42);
  const full1004 = Buffer.concat([chunk804, chunk200]);

  function asyncBrowserFixture({ stopDelayMs = 0 } = {}) {
    const { win, root, clock } = setup(t, 'off');
    const recorders = [];
    win.navigator.mediaDevices = { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) };
    win.MediaRecorder = class {
      constructor() {
        this.state = 'inactive';
        this.mimeType = 'audio/webm';
        this.pendingTail = null;
        this._stopped = false;
        recorders.push(this);
      }
      start() { this.state = 'recording'; }
      requestData() {}
      stop() {
        if (this._stopped) return;
        this._stopped = true;
        this.state = 'inactive';
        const emit = () => {
          if (this.pendingTail) {
            const tail = this.pendingTail;
            this.pendingTail = null;
            this.ondataavailable?.({ data: new win.Blob([tail], { type: this.mimeType }) });
          }
          this.onstop?.();
        };
        if (stopDelayMs > 0) setTimeout(emit, stopDelayMs);
        else Promise.resolve().then(emit);
      }
    };
    return { win, root, clock, recorders };
  }
  const wait = async (ok, ms = 1500) => {
    for (let i = 0; i < ms / 10 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(ok());
  };

  // (a) First Auto upload is still pending; user switches away (show(false)) 400 ms into the 2nd recording
  // before the 1,000 ms timeslice fires -> all 1,004 bytes upload once async ondataavailable + onstop fire.
  {
    const { win, root, clock, recorders } = asyncBrowserFixture({ stopDelayMs: 5 });
    const sent = [];
    let releaseFirst;
    const firstPending = new Promise((r) => { releaseFirst = r; });
    const dock = createDock({
      root, desktop: false, projectId: 'clip', sessionId: 'sess-async-a',
      now: () => clock.now,
      send: async (path, body, opts) => {
        const bytes = Buffer.from(body.audio, 'base64');
        sent.push({ path, bytes, opts });
        if (sent.length === 1) await firstPending;
        return { saved: true };
      },
      onMode() {}, duck() {}, status() {},
    });
    t.after(() => dock.destroy());
    dock.show(true);
    dock.modeTo('auto');
    await Promise.resolve();
    recorders[0].ondataavailable({ data: new win.Blob([chunk804], { type: 'audio/webm' }) });
    recorders[0].pendingTail = chunk200;
    clock.now += 1400;
    const firstSubmit = dock.submitAuto();
    await wait(() => recorders.length === 2 && sent.length === 1);
    assert.equal(sent[0].bytes.length, 1004);
    assert.ok(sent[0].bytes.equals(full1004));

    // 400 ms into 2nd recording: chunks is still empty, MediaRecorder holds 1,004 bytes internally
    recorders[1].pendingTail = full1004;
    clock.now += 400;
    dock.show(false);
    await wait(() => sent.length === 2);
    releaseFirst();
    await firstSubmit;
    assert.equal(sent[1].path, 'voice/upload');
    assert.equal(sent[1].bytes.length, 1004);
    assert.ok(sent[1].bytes.equals(full1004));
  }

  // (b1) pagehide fires with 804 buffered bytes and 200 final bytes emitted asynchronously on microtask ->
  // unified 1,004-byte upload with keepalive:true (no drop, no duplicate).
  {
    const { win, root, clock, recorders } = asyncBrowserFixture({ stopDelayMs: 0 });
    const sent = [];
    const dock = createDock({
      root, desktop: false, projectId: 'clip', sessionId: 'sess-async-b1',
      now: () => clock.now,
      send: async (path, body, opts) => {
        sent.push({ path, bytes: Buffer.from(body.audio, 'base64'), opts });
        return { saved: true };
      },
      onMode() {}, duck() {}, status() {},
    });
    t.after(() => dock.destroy());
    dock.show(true);
    dock.modeTo('auto');
    await Promise.resolve();
    recorders[0].ondataavailable({ data: new win.Blob([chunk804], { type: 'audio/webm' }) });
    recorders[0].pendingTail = chunk200;
    win.dispatchEvent(new win.Event('pagehide'));
    await wait(() => sent.length >= 1 && sent.some((x) => x.bytes.equals(full1004)));
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].opts?.keepalive, true);
    assert.equal(sent[0].bytes.length, 1004);
    assert.ok(sent[0].bytes.equals(full1004));
  }

  // (b2) pagehide fires with 804 buffered bytes + beacon (sync immediate flush) and 200 final bytes
  // emitted asynchronously 15ms later -> 804 bytes sent synchronously immediately, AND full 1,004 bytes
  // flushed once async onstop completes (total preserved = all 1,004 bytes, no crash).
  {
    const { win, root, clock, recorders } = asyncBrowserFixture({ stopDelayMs: 15 });
    const beaconed = [];
    const dock = createDock({
      root, desktop: false, projectId: 'clip', sessionId: 'sess-async-b2',
      now: () => clock.now,
      beacon: (blob, meta) => { beaconed.push({ blob, meta }); return true; },
      send: async () => ({ saved: true }),
      onMode() {}, duck() {}, status() {},
    });
    t.after(() => dock.destroy());
    dock.show(true);
    dock.modeTo('auto');
    await Promise.resolve();
    recorders[0].ondataavailable({ data: new win.Blob([chunk804], { type: 'audio/webm' }) });
    recorders[0].pendingTail = chunk200;
    win.dispatchEvent(new win.Event('pagehide'));
    // Immediately on pagehide, 804 buffered bytes were already handed to beacon synchronously
    assert.equal(beaconed.length, 1);
    assert.equal(beaconed[0].blob.size, 804);
    // Once async ondataavailable(200) + onstop fires, complete 1,004 bytes are flushed
    await wait(() => beaconed.length === 2);
    assert.equal(beaconed[1].blob.size, 1004);
    const readBlob = (blob) => new Promise((resolve, reject) => {
      const fr = new win.FileReader();
      fr.onload = () => resolve(Buffer.from(String(fr.result || '').split(',')[1] || '', 'base64'));
      fr.onerror = reject;
      fr.readAsDataURL(blob);
    });
    assert.ok((await readBlob(beaconed[1].blob)).equals(full1004));
  }

  // (b3) pagehide with slow async onstop (25ms) and send fallback (no beacon) -> buffered 804 bytes flush
  // immediately for crash safety, and complete 1,004 bytes flush once async ondataavailable(200) + onstop fire.
  {
    const { win, root, clock, recorders } = asyncBrowserFixture({ stopDelayMs: 25 });
    const sent = [];
    const dock = createDock({
      root, desktop: false, projectId: 'clip', sessionId: 'sess-async-b3',
      now: () => clock.now,
      send: async (path, body, opts) => {
        sent.push({ path, bytes: Buffer.from(body.audio, 'base64'), opts });
        return { saved: true };
      },
      onMode() {}, duck() {}, status() {},
    });
    t.after(() => dock.destroy());
    dock.show(true);
    dock.modeTo('auto');
    await Promise.resolve();
    recorders[0].ondataavailable({ data: new win.Blob([chunk804], { type: 'audio/webm' }) });
    recorders[0].pendingTail = chunk200;
    win.dispatchEvent(new win.Event('pagehide'));
    await wait(() => sent.some((x) => x.bytes.equals(full1004)));
    assert.ok(sent.every((x) => x.opts?.keepalive === true));
    assert.equal(sent.at(-1).bytes.length, 1004);
    assert.ok(sent.at(-1).bytes.equals(full1004));
  }

  // (c) Buffered hide immediately followed by destroy() still preserves and uploads 100% of bytes (1,004)
  {
    const { win, root, clock, recorders } = asyncBrowserFixture({ stopDelayMs: 5 });
    const sent = [];
    const dock = createDock({
      root, desktop: false, projectId: 'clip', sessionId: 'sess-async-c',
      now: () => clock.now,
      send: async (path, body, opts) => {
        sent.push({ path, bytes: Buffer.from(body.audio, 'base64'), opts });
        return { saved: true };
      },
      onMode() {}, duck() {}, status() {},
    });
    dock.show(true);
    dock.modeTo('auto');
    await Promise.resolve();
    recorders[0].ondataavailable({ data: new win.Blob([chunk804], { type: 'audio/webm' }) });
    recorders[0].pendingTail = chunk200;
    clock.now += 1500;
    dock.show(false);
    dock.destroy();
    await wait(() => sent.some((x) => x.bytes.equals(full1004)));
    assert.equal(sent.at(-1).bytes.length, 1004);
    assert.ok(sent.at(-1).bytes.equals(full1004));
  }
});

test('P0-3a & P0-3b: inactive MediaRecorder with queued async events uploads 1,004 B on hide, and rejected final send retains 1,004 B in pending retry with same clientCaptureId', async (t) => {
  const chunk804 = Buffer.alloc(804, 0x51);
  const chunk200 = Buffer.alloc(200, 0x52);
  const full1004 = Buffer.concat([chunk804, chunk200]);
  const wait = async (ok, ms = 1500) => {
    for (let i = 0; i < ms / 10 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(ok());
  };

  // (i) P0-3a: rec.state === 'inactive' with 0 buffered chunks while final ondataavailable(1,004) + onstop
  // are still queued asynchronously -> show(false) keeps listener wired without calling stop() twice and uploads 1,004 B.
  {
    const { win, root, clock } = setup(t, 'off');
    const recorders = [];
    let stopCalls = 0;
    win.navigator.mediaDevices = { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) };
    win.MediaRecorder = class {
      constructor() {
        this.state = 'inactive';
        this.mimeType = 'audio/webm';
        recorders.push(this);
      }
      start() { this.state = 'recording'; }
      requestData() {}
      stop() {
        stopCalls++;
        this.state = 'inactive';
      }
    };
    const sent = [];
    const dock = createDock({
      root, desktop: false, projectId: 'clip', sessionId: 'sess-inactive-queued',
      now: () => clock.now,
      send: async (path, body, opts) => {
        sent.push({ path, body, bytes: Buffer.from(body.audio, 'base64'), opts });
        return { saved: true };
      },
      onMode() {}, duck() {}, status() {},
    });
    t.after(() => dock.destroy());
    dock.show(true);
    dock.modeTo('auto');
    await Promise.resolve();
    const rec = recorders[0];
    // Simulate W3C MediaRecorder transitioning state='inactive' synchronously while async events remain queued
    rec.state = 'inactive';
    assert.equal(dock.hasPendingAudio(), true);
    dock.show(false);
    // Must NOT call stop() on an already-inactive recorder
    assert.equal(stopCalls, 0);
    // Queued final data + stop arrive asynchronously 10ms later
    setTimeout(() => {
      rec.ondataavailable?.({ data: new win.Blob([full1004], { type: 'audio/webm' }) });
      rec.onstop?.();
    }, 10);
    await wait(() => sent.length === 1);
    assert.equal(sent[0].bytes.length, 1004);
    assert.ok(sent[0].bytes.equals(full1004));
    assert.equal(sent[0].body.partial, false);
    assert.match(sent[0].body.clientCaptureId, /^[A-Za-z0-9_-]{8,64}$/);
  }

  // (ii) P0-3b: 804 B partial succeeds, final 1,004 B send rejects -> pending retry holds all 1,004 B
  // with the exact same clientCaptureId (no unhandled rejection), and online/retryPendingFlushes succeeds cleanly.
  {
    const { win, root, clock } = setup(t, 'off');
    const recorders = [];
    win.navigator.mediaDevices = { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) };
    win.MediaRecorder = class {
      constructor() {
        this.state = 'inactive';
        this.mimeType = 'audio/webm';
        this.pendingTail = null;
        this._stopped = false;
        recorders.push(this);
      }
      start() { this.state = 'recording'; }
      requestData() {}
      stop() {
        if (this._stopped) return;
        this._stopped = true;
        this.state = 'inactive';
        setTimeout(() => {
          if (this.pendingTail) {
            const tail = this.pendingTail;
            this.pendingTail = null;
            this.ondataavailable?.({ data: new win.Blob([tail], { type: this.mimeType }) });
          }
          this.onstop?.();
        }, 25);
      }
    };
    const attempts = [];
    let failNextFinal = true;
    const dock = createDock({
      root, desktop: false, projectId: 'clip', sessionId: 'sess-reject-retry',
      now: () => clock.now,
      send: async (path, body, opts) => {
        const bytes = Buffer.from(body.audio, 'base64');
        attempts.push({ path, body, bytes, opts });
        if (!body.partial && failNextFinal) {
          failNextFinal = false;
          throw new Error('Network offline');
        }
        return { saved: true };
      },
      onMode() {}, duck() {}, status() {},
    });
    t.after(() => dock.destroy());
    dock.show(true);
    dock.modeTo('auto');
    await Promise.resolve();
    recorders[0].ondataavailable({ data: new win.Blob([chunk804], { type: 'audio/webm' }) });
    recorders[0].pendingTail = chunk200;
    win.dispatchEvent(new win.Event('pagehide'));
    // Wait until both the 804 B partial succeeded AND the first 1,004 B final attempt rejected
    await wait(() => attempts.length === 2);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(attempts[0].bytes.length, 804);
    assert.equal(attempts[0].body.partial, true);
    assert.equal(attempts[1].bytes.length, 1004);
    assert.equal(attempts[1].body.partial, false);
    assert.equal(attempts[1].body.clientCaptureId, attempts[0].body.clientCaptureId);
    // Pending retry MUST retain all 1,004 bytes + downloadable Blob + same clientCaptureId
    assert.equal(dock.hasPendingAudio(), true);
    const pending = dock.pendingRetries();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].bytes, 1004);
    assert.equal(pending[0].blob.size, 1004);
    assert.equal(pending[0].clientCaptureId, attempts[0].body.clientCaptureId);

    // Reconnect (online event) automatically retries with the same clientCaptureId and clears pending state
    win.dispatchEvent(new win.Event('online'));
    await wait(() => attempts.length === 3 && dock.pendingRetries().length === 0);
    assert.equal(attempts[2].bytes.length, 1004);
    assert.ok(attempts[2].bytes.equals(full1004));
    assert.equal(attempts[2].body.partial, false);
    assert.equal(attempts[2].body.clientCaptureId, attempts[0].body.clientCaptureId);
    assert.equal(dock.hasPendingAudio(), false);
  }
});
