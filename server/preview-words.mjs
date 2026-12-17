import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

// Draft words belong only to the focused, listening editor that requested them.
// They expire in RAM. No broadcast, disk, capture command or timeline change.
export function previewWords({ launch = spawn, now = Date.now } = {}) {
  let child, owner, until, timer, phrase, expires, retryAt = 0, delay = 3000;
  function stop() {
    clearTimeout(timer);
    const old = child;
    child = owner = phrase = null;
    old?.kill();
  }
  function expire() {
    if (now() >= until) stop();
    else timer = setTimeout(expire, until - now()).unref();
  }
  function touch(session, project, revision, listening) {
    if (!listening) {
      if (owner?.session === session) stop();
      return;
    }
    if (owner && (owner.session !== session || owner.project !== project || owner.revision !== revision)) stop();
    if (!child) {
      if (now() < retryAt) return;
      owner = { session, project, revision };
      const proc = child = launch('powershell.exe', [
        '-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',
        fileURLToPath(new URL('./preview-words.ps1',import.meta.url)), '-OwnerPid',String(process.pid),
      ], { windowsHide:true, stdio:['ignore','pipe','ignore'] });
      const failed = () => {
        if (child !== proc) return;
        retryAt = now() + delay;
        delay = Math.min(60000,delay*2);
        stop();
      };
      proc.on('error',failed);
      proc.once('close',failed);
      createInterface({input:proc.stdout}).on('line',text=>{
        if (proc !== child || now() >= until) return;
        phrase = text.trim().slice(-250);
        expires = now() + 2500;
        delay = 3000;
      });
      timer = setTimeout(expire,1600).unref();
    }
    until = now() + 1600;
    return phrase && now() < expires ? phrase : '';
  }
  return { touch, close:stop };
}
