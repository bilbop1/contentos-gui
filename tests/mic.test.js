const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { once } = require('node:events');
const { JSDOM } = require('jsdom');
const { loadConfig } = require('../server/config.mjs');
const { createDesk } = require('../server/index.mjs');
const { micStatus } = require('../server/mic.mjs');
const { micMeter } = require('../studio/mic.mjs');

const now = Date.now();
const base = { ring: 'ready', peak: 0, muted: false, parakeet: true, at: now / 1000 };
const sample = (data) => micStatus({ ...base, ...data }, now);

test('meter responds to input only, and distinguishes sound from transcription', () => {
  const win = new JSDOM('<header></header>').window;
  const header = win.document.querySelector('header');
  const meter = micMeter(win);
  header.innerHTML = meter.markup;
  meter.mount(header);
  const node = header.firstElementChild;
  const heights = () => [...node.children].map((bar) => bar.style.transform);
  assert.equal(node.title, 'Mic off');
  meter.receive(sample({ peak: .001 }));
  const resting = heights();
  assert.equal(node.title, 'Mic ready · listening');
  for (const peak of [.12, .53, .04, .25, .7]) meter.receive(sample({ peak }));
  assert.equal(node.dataset.state, 'live');
  assert.match(node.title, /sound/);
  assert.equal(new Set(heights()).size, 5);
  assert.ok(heights().every((h) => h.startsWith('scaleY(')));
  meter.receive(sample({ ring: 'transcribing' }));
  assert.equal(node.title, 'Transcribing now');
  meter.receive(sample({ ring: 'captured' }));
  assert.equal(node.title, 'Last edit transcribed');
  assert.deepEqual(heights(), resting);
  meter.disconnected();
  assert.equal(node.dataset.state, 'paused');
  for (const bad of [{ muted: true }, { parakeet: false }, { ring: 'failed' }, { ring: 'paused' },
    { ring: 'unknown' }, { at: (now - 1800)/1000 }, { at: (now + 1000)/1000 }, { peak: null }, { peak: Infinity }]) {
    meter.receive(sample({ peak: .95, ...bad }));
    assert.equal(node.dataset.state, 'paused');
    assert.equal(new Set(heights()).size, 1);
  }
  assert.equal(sample({ parakeet: false }).reason, 'offline');
  assert.equal(sample({ muted: true }).reason, 'muted');
  win.close();
});

async function fixture(t, deck) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'studio-meter-'));
  const config = loadConfig(dir, '');
  const write = (name, data) => fs.writeFileSync(join(dir, name), data);
  let captures = 0;
  if (deck) {
    config.editCapture = join(dir, 'yap_edit_capture.py');
    write('cursor.json', '{"end":1234}');
    write('yap_edit_capture.py', 'open("cursor.json","w").write("consumed")');
    write('enabled','');
    write('actions.py', 'from pathlib import Path\n_DESK = Path(__file__).parent\ndef unlocked(): return True');
    write('health.py', 'def parakeet(): return True, "ready"');
    write('clips.py', [
      'from types import SimpleNamespace', 'def read():',
      '    return SimpleNamespace(state="Ready", timed=True, can_slice=True, seconds=90, result="")',
      'def submit(*args): raise AssertionError("cursor write")',
    ].join('\n'));
    fs.mkdirSync(join(dir, 'pycaw'));
    write('pycaw/__init__.py', '');
    write('pycaw/pycaw.py', [
      'class Device:', '    _iid_=None', '    def GetId(self): return 1',
      '    def Activate(self, *args): return self', '    def QueryInterface(self,*args): return self',
      '    def GetMute(self): return False', '    def GetPeakValue(self): return .25',
      '    def GetState(self): return 1', '    def GetMicrophone(): return Device()',
      'AudioUtilities=IAudioMeterInformation=IAudioEndpointVolume=Device',
    ].join('\n'));
  }
  const app = createDesk(dir, { config, editCapture: deck ? () => { captures++; } : undefined });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(async () => {
    const closed = once(app, 'close');
    app.close();
    app.closeAllConnections();
    await closed;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  return { dir, url: 'http://127.0.0.1:' + app.address().port + '/api/edit/', captures: () => captures };
}

test('a fresh workspace gets a quiet off state without a recording device', async (t) => {
  const { url } = await fixture(t, false);
  assert.deepEqual(await (await fetch(url + 'mic-status')).json(), { state: 'off', level: 0 });
});

test('polling and both live streams leave the NEW cursor and capture commands untouched', async (t) => {
  const { url, dir, captures } = await fixture(t, true);
  const cursor = join(dir, 'cursor.json');
  const before = fs.statSync(cursor).mtimeMs;
  for (const path of ['events?mic=1', 'mic-status?stream=1']) {
    const response = await fetch(url + path, { signal: AbortSignal.timeout(4500) });
    let frames = '';
    for await (const chunk of response.body) {
      frames += Buffer.from(chunk).toString();
      if (frames.split('"state":"live"').length >= 3) break;
    }
    assert.match(frames, /event: mic\ndata: {"state":"live","level":13\.75}/);
    assert.doesNotMatch(frames, /cursor|session|digest|transcript|peak/);
  }
  const replies = await Promise.all(Array.from({ length: 8 }, async () => (await fetch(url + 'mic-status')).json()));
  for (const state of replies) assert.deepEqual(state, { state: 'live', level: 13.75 });
  assert.equal(captures(), 0);
  assert.equal(fs.readFileSync(cursor, 'utf8'), '{"end":1234}');
  assert.equal(fs.statSync(cursor).mtimeMs, before);
  assert.equal(fs.existsSync(join(dir, 'slice.json')), false);
});

test('quiet input that was lost below the old threshold moves the five bars, silence does not', t => {
  const win = new JSDOM('<header></header>').window;
  t.after(()=>win.close());
  const meter = micMeter(win);
  const root = win.document.querySelector('header');
  root.innerHTML = meter.markup;
  meter.mount(root);
  const read = () => [...root.querySelectorAll('i')].map(i=>Number(i.style.transform.slice(7,-1)));
  for (let j=0;j<8;j++) meter.receive(sample({peak:0}));
  assert.deepEqual(read(),Array(5).fill(.125));
  const heights = [.0027,.0033,.004,.009,.0117].map(peak=>{
    const s = sample({peak});
    assert.equal(s.foreground,false,'display sensitivity must not trigger speaker ducking');
    meter.receive(s);
    return read().at(-1);
  });
  assert.ok(heights.every((h,i)=>h>(heights[i-1]??.125)));
  assert.deepEqual(read(),heights);
  meter.receive(sample({peak:0}));
  assert.deepEqual(read(),Array(5).fill(.125));
  meter.destroy();
});

test('live words expire and cannot cross a session, take, or an episode', () => {
  const {previewWords} = require('../server/preview-words.mjs');
  const {PassThrough} = require('node:stream');
  const {EventEmitter} = require('node:events');
  let t=1000;
  const children=[];
  const words=previewWords({now:()=>t,launch(exe,args,opts) {
    assert.equal(opts.windowsHide,true);
    const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),kill(){this.killed=true;}});
    children.push(child);
    return child;
  }});
  const ask=(s='first',project='one',take=1,active=true)=>words.touch(s,project,take,active);
  assert.equal(ask('first','one',1,false),undefined);
  assert.equal(children.length,0);
  assert.equal(ask(),'');
  children[0].stdout.write('cut three\n');
  assert.equal(ask(),'cut three');
  children[0].stdout.write('cut three seconds\n');
  assert.equal(ask(),'cut three seconds');
  t+=1200; ask(); t+=1200; ask(); t+=300;
  assert.equal(ask(),'');
  assert.equal(ask('first','two'),'');
  assert.equal(children[0].killed,true);
  children[0].stdout.write('late\n');
  assert.equal(ask('first','two',2),'');
  assert.equal(children[1].killed,true);
  assert.equal(ask('second'),'');
  assert.equal(children[2].killed,true);
  ask('second','one',1,false);
  assert.equal(children[3].killed,true);
  words.close();
});
