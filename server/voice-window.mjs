import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requireValue as check } from './model.mjs';

export async function voiceWindow(input, browser, config, now, session, capture) {
  const { startWallMs:a, endWallMs:b, mode, projectId } = input;
  check(['hold','click','auto'].includes(mode) && Number.isSafeInteger(a) && Number.isSafeInteger(b) &&
    a > 0 && a < b && b-a <= (browser && mode==='auto'?600000:180000) && b <= now+500 && b >= now-(browser ? 15000 : 2000),'That recording window expired.',409);
  const last = session?.samples.at(-1);
  check(last?.visible && last.projectId === projectId && Math.abs(last.wall-b) < 5000 &&
    !session.samples.some(s=>s.wall>=a && s.wall<=b && s.projectId!==projectId),'Keep this episode open while you talk.',409);
  let bytes;
  if (browser) {
    check(typeof input.audio === 'string' && input.audio.length <= 7400000,'Recording too large.',413);
    bytes = Buffer.from(input.audio,'base64');
    check(bytes.length && (bytes.subarray(0,4).toString('hex') === '1a45dfa3' || bytes.subarray(4,8).toString() === 'ftyp' ||
      bytes.subarray(0,4).toString() === 'OggS'),'Choose a browser audio recording.',415);
  } else check(capture || config.editCapture,'Connect the desktop mic first.',409);
  const got = capture ? await capture({startWallMs:a,endWallMs:b,mode,projectId,bytes}) : await new Promise(resolve=>{
    const child = execFile(config.tools.python,['-B',fileURLToPath(new URL('./voice_window.py',import.meta.url)),
      browser ? 'browser' : config.editCapture,String(a),String(b)],{windowsHide:true,timeout:95000,maxBuffer:1<<20},
    (err,out) => {
      if (!err) try { return resolve(JSON.parse(out)); } catch {}
      resolve(null);
    });
    child.stdin?.on('error',()=>{});
    child.stdin?.end(bytes);
  });
  check(got && got.windowStartMs === a && got.windowEndMs === b,'Couldn’t transcribe this recording. Try again or type the note.',409);
  const segments = (got.segments || []).filter(s=>s.startWallMs>=a && s.startWallMs<b && s.endWallMs<=b &&
    s.endWallMs>=s.startWallMs && typeof s.text === 'string' && s.text.trim());
  return {windowStartMs:a,windowEndMs:b,segments,text:segments.map(s=>s.text).join(' ')};
}
