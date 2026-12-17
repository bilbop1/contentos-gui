import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { dpapi } from './meta.mjs';

export function tokenVault(dir) {
  const home = join(dir, 'secrets'), file = join(home, 'vault.key');
  const windows = process.platform === 'win32';
  let key;
  function master() {
    if (key) return key;
    mkdirSync(home, { recursive: true, mode: 0o700 });
    if (windows) {
      const who = (process.env.USERDOMAIN ? process.env.USERDOMAIN + '\\' : '') + userInfo().username;
      execFileSync('icacls.exe', [home, '/inheritance:r', '/grant:r', who + ':(OI)(CI)F'],
        { windowsHide:true, timeout:15000, stdio:'ignore' });
    } else chmodSync(home, 0o700);
    if (!existsSync(file)) {
      const bytes = randomBytes(32).toString('base64');
      writeFileSync(file, windows ? dpapi('Protect', bytes) : bytes, { flag:'wx', mode:0o600, flush:true });
    }
    if (!windows) chmodSync(file, 0o600);
    const data = readFileSync(file,'utf8');
    const raw = Buffer.from(windows ? dpapi('Unprotect', data) : data,'base64');
    if (raw.length !== 32) throw Error('Cannot open saved connections.');
    return key = raw;
  }
  return {
    seal(context, data) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', master(), iv);
      cipher.setAAD(Buffer.from(context));
      const ciphertext = Buffer.concat([cipher.update(JSON.stringify(data)), cipher.final()]);
      return Buffer.concat([iv,cipher.getAuthTag(),ciphertext]).toString('base64');
    },
    open(context, encrypted) {
      const raw = Buffer.from(encrypted,'base64');
      const dec = createDecipheriv('aes-256-gcm',master(),raw.subarray(0,12));
      dec.setAAD(Buffer.from(context));
      dec.setAuthTag(raw.subarray(12,28));
      return JSON.parse(Buffer.concat([dec.update(raw.subarray(28)),dec.final()]).toString());
    },
  };
}
