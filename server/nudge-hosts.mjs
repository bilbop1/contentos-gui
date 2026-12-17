import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

function hidden(command, args, input = '') {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, timeout: 9000, stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (d) => { if (out.length < 2048) out += d; });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    child.once('error', reject);
    child.once('close', (code) => code === 0 ? resolve(out.trim()) : reject(Error('Host unavailable')));
  });
}

export function toastXml(url, text) {
  const escape = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
  return '<toast activationType="protocol" launch="' + escape(url) + '"><visual><binding template="ToastGeneric"><text>ContentOS GUI</text><text>' +
    escape(text) + '</text></binding></visual><actions><action activationType="protocol" content="Snooze 3h" arguments="' +
    escape(url) + '#snooze-3h"/></actions><audio silent="true"/></toast>';
}

// Only idle seconds and a fullscreen bit cross the connection. No window identifiers.
const guard = `local w=hs.window.focusedWindow()
local busy=not w or w:isFullScreen()
if w and not busy then
  local a,b=w:frame(),w:screen():fullFrame()
  busy=a.x<=b.x and a.y<=b.y and a.x+a.w>=b.x+b.w and a.y+a.h>=b.y+b.h
end
local idle=tonumber((hs.execute([[ioreg -c IOHIDSystem | awk '/"HIDIdleTime" =/ { print int($NF / 1000000000); exit }']])))
if not idle then return "unknown" end
`;
export function macScript(url, text) {
  // The payload is base64 data, never interpreted as Lua or a shell command.
  const data = Buffer.from(JSON.stringify({ url, text })).toString('base64');
  return guard + `if busy or idle>=300 then return "away" end
local data=hs.json.decode(hs.base64.decode("${data}"))
local note=hs.notify.new(function(n) hs.urlevent.openURL(data.url); n:withdraw() end,
  {title="ContentOS GUI", informativeText=data.text, withdrawAfter=120})
note:send()
return "submitted"`;
}

export function nativeHosts(config, run = hidden) {
  const opts = config.nudge ?? {};
  const win = (xml) => run('powershell.exe', ['-NoLogo', '-NonInteractive', '-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File',
    fileURLToPath(new URL('./nudge-windows.ps1', import.meta.url)), ...(xml ? ['-Submit'] : [])], xml ? JSON.stringify({ xml }) : '');
  const mac = (script) => run('ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=4', opts.mac,
    'pgrep -x Hammerspoon >/dev/null && /opt/homebrew/bin/hs -q -s'], script);
  async function gaming() {
    if (!opts.governor) return 'all';
    try {
      const state = JSON.parse(await readFile(opts.governor, 'utf8'));
      const age = Date.now() - state.updated_epoch * 1000;
      if (!(age >= 0 && age < 90000) || typeof state.gaming!=='boolean' || state.stream!==false ||
          state.force_state==='finish_clear' || state.force_reason==='finish_clear' || state.finish_clear===true ||
          state.finish_clear?.active===true) return 'all';
      return state.gaming ? 'windows' : null;
    } catch { return 'all'; }
  }
  const url = config.server.allowedHosts[0] && 'https://' + config.server.allowedHosts[0] + '/';
  async function probe() {
    const busy=await gaming();
    if (busy==='all') return { gaming:true };
    const [windows, remote] = await Promise.all([
      busy ? null : win().then(JSON.parse).catch(() => null),
      opts.mac && url ? mac(guard + 'return hs.json.encode({idle=idle,fullscreen=busy})').then(JSON.parse).catch(() => null) : null,
    ]);
    const current=await gaming();
    return {windows:current?null:windows,mac:current==='all'?null:remote,gaming:!!current,macIndependent:current!=='all'};
  }
  async function send(id, text) {
    const busy=await gaming();
    if (busy==='all' || busy===id) return false;
    if (id === 'windows') return (await win(toastXml('http://127.0.0.1:' + config.server.port + '/', text))) === 'submitted';
    return !!(url && opts.mac) && (await mac(macScript(url, text))) === 'submitted';
  }
  return { probe, send };
}
