import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync, lstatSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isMain } from '../server/entrypoint.mjs';

const rules = {
  path: /(?:^|[^a-z0-9_\\])[a-z]:[\\/]|[\\/](?:users|volumes)[\\/]/im,
  host: /(?:[\w*-]+\.)+ts\.net\b/i,
  network:
    /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.(?:\d{1,3}\.){1}\d{1,3}\b/,
  credential:
    /(?:-----BEGIN (?:[\w ]+ )?PRIVATE KEY-----|(?:AKIA|ASIA)[A-Z0-9]{16}|\b(?:gh[pousr][_]|github[_]pat[_]|sk[-_]|xox[baprs]-|AI[Z]a|eyJ[\w-]+\.)[\w.-]{12,}|(?:bearer|basic)\s+[a-z0-9+/_.=-]{12,}|[\w+.-]+:\/\/[^/\s]+:[^/\s]+@|["']?\b(?:api[_-]?key|access[_-]?token|token|password|secret|private[_-]?key|client[_-]?secret)["']?\s*[:=]\s*["']?[^\s"'},;]{4,})/i,
};
const normalize = (s) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
export function inspect(name, content, deny = []) {
  if (
    /^(?:local|private|data|evidence|backups|blobs)\//i.test(name) ||
    /(?:^|\/)(?:\.env(?:\.|$)|.*\.(?:pem|key|sqlite\w*|mp4|mov|webm|pfx)$)/i.test(name)
  )
    return 'private file';
  if (content.includes('\0') || content.includes('\ufffd')) return 'non-text';
  const source = name + '\n' + content;
  for (const [rule, pattern] of Object.entries(rules)) if (pattern.test(source)) return rule;
  const joined = normalize(source);
  if (
    deny
      .map(normalize)
      .filter(Boolean)
      .some((term) => joined.includes(term))
  )
    return 'blocked term';
}
export function scan(cwd = process.cwd(), denyFile = join(cwd, 'local/denylist.txt')) {
  const git = (...args) =>
    execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8', maxBuffer: 52 * 1024 ** 2 });
  if (denyFile === join(cwd, 'local/denylist.txt')) {
    const file =
      process.env.CONTENTOS_LOCAL ||
      ['local/config.json', 'local/operator.json'].find((f) => existsSync(join(cwd, f)));
    if (file) {
      const raw = JSON.parse(readFileSync(resolve(cwd, file), 'utf8').replace(/^\uFEFF/, ''));
      if (raw.denylist) denyFile = resolve(cwd, raw.denylist);
      if (!existsSync(denyFile)) throw Error('Missing operator denylist');
    }
  }
  const deny = existsSync(denyFile)
    ? readFileSync(denyFile, 'utf8')
        .split(/\r?\n/)
        .filter((x) => x.trim())
    : [];
  if (existsSync(denyFile) && !deny.length) throw Error('Missing or empty operator denylist');
  const files = git('ls-files', '-z', '--stage').split('\0').filter(Boolean);
  if (!files.length) throw Error('Empty index');
  const issues = [];
  const blobs = execFileSync('git', ['cat-file', '--batch'], {
    cwd,
    windowsHide: true,
    maxBuffer: 128 * 1024 ** 2,
    input: files.map((line) => line.split(' ')[1]).join('\n') + '\n',
  });
  let offset = 0;
  for (const line of files) {
    const [meta, ...rest] = line.split('\t'),
      name = rest.join('\t');
    const [mode, oid, stage] = meta.split(' ');
    if (!mode.startsWith('100') || stage !== '0') throw Error('Unsupported Git entry');
    const file = join(cwd, name);
    const end = blobs.indexOf(10, offset);
    const [id, type, length] = blobs.toString('ascii', offset, end).split(' ');
    if (id !== oid || type !== 'blob' || !Number.isInteger(+length)) throw Error('Invalid Git object');
    const staged = blobs.toString('utf8', end + 1, end + 1 + Number(length));
    offset = end + 2 + Number(length);
    const reason =
      inspect(name, staged, deny) ||
      (existsSync(file) &&
        (!lstatSync(file).isFile() ? 'non-file' : inspect(name, readFileSync(file, 'utf8'), deny)));
    if (reason) issues.push([name, reason]);
  }
  return { files: files.length, blockedTerms: deny.length, issues };
}
if (isMain(import.meta.url)) {
  const report = scan();
  console.log(JSON.stringify(report));
  if (report.issues.length) process.exitCode = 1;
}
