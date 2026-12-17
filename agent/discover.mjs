import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readSync, closeSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { homedir, platform } from 'node:os';
import { fileURLToPath } from 'node:url';
import { readJSON } from '../server/config.mjs';
import { isMain, requireNode24 } from '../server/entrypoint.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const DEFAULT_MAX_DEPTH = 6;
const MAX_SESSION_CANDIDATES = 80;

const SKIP_DIRS = new Set(
  [
    'node_modules',
    'local',
    'private',
    'data',
    'cache',
    'appdata',
    'application data',
    'library',
    'windows',
    'program files',
    'program files (x86)',
    'programdata',
    '$recycle.bin',
    'system volume information',
    'dist',
    'build',
    '.next',
    'venv',
    '.venv',
    '__pycache__',
    'target',
    'adobe premiere pro auto-save',
    'adobe premiere pro video previews',
    'adobe premiere pro audio previews',
    'media cache',
    'media cache files',
    'peak files',
    'render files',
    'cacheclip',
    'proxymedia',
    'optimized media',
  ].map((s) => s.toLowerCase()),
);

const EDIT_EXTENSIONS = new Map([
  ['.prproj', 'premiere'],
  ['.drp', 'davinci-resolve'],
  ['.aep', 'after-effects'],
  ['.fcpxml', 'final-cut-pro'],
  ['.veg', 'vegas'],
  ['.kdenlive', 'kdenlive'],
  ['.aup3', 'audacity'],
  ['.flp', 'fl-studio'],
  ['.als', 'ableton'],
  ['.logicx', 'logic-pro'],
  ['.blend', 'blender'],
  ['.psd', 'photoshop'],
]);

const EXPORT_VIDEO_RE = /\.(mp4|mov|mkv|webm)$/i;
const MEDIA_FILE_RE = /\.(mov|mp4|mkv|webm|jpeg|jpg|png)$/i;
const EXPORT_SUBDIRS = new Set(['exports', 'renders', 'output']);

const EXCLUDED_SESSION_FILES = new Set(['oauth_creds.json', 'settings.json', 'chatpreferences.json']);

// Broad case-insensitive substring exclusion for credential, secret, auth, and DB files.
const SECRET_FILE_RE =
  /(?:cred|creds|credential|oauth|token|secret|auth|cookie|apikey|api_key|password|passwd|private|account|settings\.json|\.env)|\.(?:pem|key|p12|pfx|sqlite\w*|db|bin)$/i;

// Allowlist for --sessions: only known transcript files, never arbitrary JSON config/preferences.
const TRANSCRIPT_FILE_RE =
  /\.(?:jsonl|ndjson)$|^(?:transcript(?:_full)?|conversation|history)\.json$|^(?:session|conversation|transcript)[-_][0-9a-f][-_0-9a-f]*\.json$/i;

const TOKEN_PATTERN_SRC =
  '\\b(?:sk[-_][A-Za-z0-9_-]{8,}|AI[Z]a[A-Za-z0-9_-]{10,}|gh[pousr][_][A-Za-z0-9]{10,}|github[_]pat[_][A-Za-z0-9_]{10,}|xox[baprs]-[A-Za-z0-9_-]{8,}|ya29\\.[A-Za-z0-9._-]+|eyJ[A-Za-z0-9_-]{10,}(?:\\.[A-Za-z0-9_-]+)*)\\b|Bearer\\s+[A-Za-z0-9._~+/=-]{8,}';
const TOKEN_REDACT_RE = new RegExp(TOKEN_PATTERN_SRC, 'gi');
const TOKEN_DETECT_RE = new RegExp(TOKEN_PATTERN_SRC, 'i');

const SECRET_LINE_RE =
  /-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\b(?:api[ _-]?key|access[ _-]?token|password|passwd|client[ _-]?secret)\b\s*[:=]\s*\S{4,}/i;

const run = (cmd, ...args) => {
  try {
    return execFileSync(cmd, args, {
      windowsHide: true,
      timeout: 10000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
};

// Normalize Windows drive roots where shell quote-escaping leaves a trailing quote or bare drive letter.
export function normalizeRoot(raw) {
  let s = String(raw ?? '').trim().replace(/^"+|"+$/g, '');
  if (/^[A-Za-z]:$/.test(s)) s += '\\';
  return resolve(s);
}

function safeStat(path) {
  try {
    return statSync(path);
  } catch {
    return null;
  }
}

const stemTokens = (fileName) =>
  basename(fileName, extname(fileName))
    .trim()
    .toLowerCase()
    .replace(/[-_\s]+/g, '-');

// Exact stem or '-', '_', or whitespace boundary match only (never prefix-collide alpha with alphabet-final).
export function exportMatchesProject(exportName, projectName) {
  const p = stemTokens(projectName);
  const e = stemTokens(exportName);
  if (!p || !e) return false;
  return e === p || e.startsWith(p + '-');
}

function listFolderExports(dir, entries) {
  const found = [];
  const consider = (fullPath, name) => {
    const st = safeStat(fullPath);
    if (!st || !st.isFile()) return;
    found.push({
      file: fullPath,
      name,
      mtime: st.mtime.toISOString(),
      sizeBytes: st.size,
      mtimeMs: st.mtimeMs,
    });
  };
  for (const r of entries) {
    if (r.isFile() && EXPORT_VIDEO_RE.test(r.name)) consider(join(dir, r.name), r.name);
    if (r.isDirectory() && EXPORT_SUBDIRS.has(r.name.toLowerCase())) {
      let sub = [];
      try {
        sub = readdirSync(join(dir, r.name), { withFileTypes: true });
      } catch {
        continue;
      }
      for (const s of sub) {
        if (s.isFile() && EXPORT_VIDEO_RE.test(s.name)) consider(join(dir, r.name, s.name), s.name);
      }
    }
  }
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found;
}

export function pickExportForProject(projectName, projectKind, folderExports) {
  if (!Array.isArray(folderExports) || !folderExports.length) return null;
  if (projectKind === 'capcut') return null;
  const matched = folderExports.find((exp) => exportMatchesProject(exp.name ?? basename(exp.file), projectName));
  return matched ? { file: matched.file, mtime: matched.mtime, sizeBytes: matched.sizeBytes } : null;
}

function readTailChunk(filePath, maxBytes = 32768) {
  let fd;
  try {
    const st = statSync(filePath);
    if (!st.isFile() || st.size === 0) return '';
    const length = Math.min(st.size, maxBytes);
    const offset = Math.max(0, st.size - length);
    const buf = Buffer.alloc(length);
    fd = openSync(filePath, 'r');
    readSync(fd, buf, 0, length, offset);
    return buf.toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {}
    }
  }
}

function cleanSnippet(text) {
  if (typeof text !== 'string') return '';
  let compact = text.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!compact || SECRET_LINE_RE.test(compact)) return '';
  compact = compact.replace(TOKEN_REDACT_RE, '[redacted]');
  return compact.length > 200 ? compact.slice(0, 197).trimEnd() + '...' : compact;
}

function cleanProjectPath(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || SECRET_LINE_RE.test(trimmed) || TOKEN_DETECT_RE.test(trimmed)) return null;
  return trimmed;
}

function extractSessionMeta(filePath) {
  const chunk = readTailChunk(filePath, 32768);
  if (!chunk) return { projectPath: null, snippets: [] };
  const snippets = [];
  let projectPath = null;
  const lines = /\.(?:jsonl|ndjson)$/i.test(filePath) ? chunk.split(/\r?\n/).filter(Boolean) : [chunk];
  for (const line of lines) {
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== 'object') continue;
    const candidatePath = cleanProjectPath(obj.cwd || obj.projectPath || obj.workspace || obj.payload?.cwd);
    if (candidatePath) projectPath = candidatePath;
    const role = obj.role || obj.type || obj.payload?.role || obj.message?.role;
    if (role === 'user' || role === 'human') {
      const content = obj.content ?? obj.text ?? obj.message?.content ?? obj.payload?.content ?? obj.payload?.text;
      let rawText = '';
      if (typeof content === 'string') rawText = content;
      else if (Array.isArray(content)) {
        rawText = content
          .map((part) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
          .filter(Boolean)
          .join(' ');
      }
      const snippet = cleanSnippet(rawText);
      if (snippet) snippets.push(snippet);
    }
  }
  return { projectPath, snippets: snippets.slice(-2) };
}

function extractHistoryEntries(filePath, sourceId) {
  const lower = basename(filePath).toLowerCase();
  if (EXCLUDED_SESSION_FILES.has(lower) || SECRET_FILE_RE.test(lower)) return [];
  const st = safeStat(filePath);
  if (!st || !st.isFile() || st.size === 0 || st.size > 20 * 1024 * 1024) return [];
  const chunk = readTailChunk(filePath, 65536);
  if (!chunk) return [];
  const byProject = new Map();
  for (const line of chunk.split(/\r?\n/).slice(-500)) {
    if (!line.trim() || SECRET_LINE_RE.test(line)) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== 'object') continue;
    const proj = cleanProjectPath(obj.project ?? obj.cwd ?? obj.projectPath ?? obj.workspace);
    const rawPrompt = obj.display ?? obj.prompt ?? obj.text ?? obj.content;
    const snippet = typeof rawPrompt === 'string' ? cleanSnippet(rawPrompt) : '';
    if (!proj && !snippet) continue;
    const key = proj || '__unscoped__';
    const ts = Number.isFinite(obj.timestamp) && obj.timestamp > 0 ? obj.timestamp : st.mtimeMs;
    const prev = byProject.get(key) ?? { projectPath: proj, mtimeMs: ts, snippets: [] };
    if (ts > prev.mtimeMs) prev.mtimeMs = ts;
    if (snippet) prev.snippets.push(snippet);
    byProject.set(key, prev);
  }
  return [...byProject.values()]
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, 4)
    .map((entry) => ({
      source: sourceId,
      updatedAt: new Date(entry.mtimeMs).toISOString(),
      projectPath: entry.projectPath,
      snippets: entry.snippets.slice(-2),
    }));
}

export function scanSessions(homeDir = homedir()) {
  const sources = [
    { id: 'claude-code', dir: join(homeDir, '.claude', 'projects') },
    { id: 'codex', dir: join(homeDir, '.codex', 'sessions') },
    { id: 'gemini', dir: join(homeDir, '.gemini') },
    { id: 't3', dir: join(homeDir, '.t3') },
  ];
  const historyFiles = [
    { id: 'claude-code', file: join(homeDir, '.claude', 'history.jsonl') },
    { id: 'codex', file: join(homeDir, '.codex', 'history.jsonl') },
  ];
  const results = [];
  for (const src of sources) {
    if (!existsSync(src.dir)) continue;
    const candidates = [];
    const walk = (dir, depth = 0) => {
      if (depth > 4 || candidates.length >= MAX_SESSION_CANDIDATES) return;
      let rows;
      try {
        rows = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const r of rows) {
        if (candidates.length >= MAX_SESSION_CANDIDATES) break;
        const lower = r.name.toLowerCase();
        if (EXCLUDED_SESSION_FILES.has(lower) || SECRET_FILE_RE.test(r.name)) continue;
        const full = join(dir, r.name);
        if (r.isDirectory()) {
          if (SKIP_DIRS.has(lower)) continue;
          walk(full, depth + 1);
        } else if (r.isFile() && TRANSCRIPT_FILE_RE.test(r.name)) {
          const st = safeStat(full);
          if (st && st.size > 0) candidates.push({ full, mtimeMs: st.mtimeMs, mtime: st.mtime.toISOString() });
        }
      }
    };
    walk(src.dir, 0);
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const item of candidates.slice(0, 4)) {
      const meta = extractSessionMeta(item.full);
      if (!meta.projectPath && !meta.snippets.length) continue;
      results.push({
        source: src.id,
        updatedAt: item.mtime,
        projectPath: meta.projectPath,
        snippets: meta.snippets,
      });
    }
  }
  for (const h of historyFiles) {
    for (const entry of extractHistoryEntries(h.file, h.id)) {
      const existing = entry.projectPath
        ? results.find((r) => r.source === entry.source && r.projectPath === entry.projectPath)
        : null;
      if (existing) {
        if (!existing.snippets.length && entry.snippets.length) existing.snippets = entry.snippets;
      } else {
        results.push(entry);
      }
    }
  }
  results.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return results.slice(0, 12);
}

export function discover({
  roots = [],
  maxDepth = DEFAULT_MAX_DEPTH,
  probe = false,
  sessions = false,
  homeDir = homedir(),
  checkTools = true,
} = {}) {
  const report = {
    platform: platform(),
    node: process.version,
    git: checkTools ? run('git', '--version') : '',
    ffmpeg: checkTools ? run('ffmpeg', '-version').split('\n')[0] : '',
    ffprobe: checkTools ? run('ffprobe', '-version').split('\n')[0] : '',
    nvenc: checkTools ? run('ffmpeg', '-hide_banner', '-encoders').includes('h264_nvenc') : false,
    repos: [],
    sources: [],
    editProjects: [],
    media: [],
    queues: [],
    sessions: sessions ? scanSessions(homeDir) : [],
    unreadable: [],
  };

  const seen = new Set();

  function visit(dir, depth = 0) {
    if (seen.has(dir)) return;
    seen.add(dir);
    let rows;
    try {
      rows = readdirSync(dir, { withFileTypes: true });
    } catch {
      report.unreadable.push(dir);
      return;
    }

    if (existsSync(join(dir, '.git'))) {
      const remote = run('git', '-C', dir, 'remote', 'get-url', 'origin')
        .replace(/\/\/[^/]*@/, '//')
        .split(/[?#]/)[0];
      report.repos.push({ dir, remote });
      if (existsSync(join(dir, 'contentos/channel.json'))) {
        report.sources.push({
          kind: 'shared-channel',
          id: 'shared-' + report.sources.length,
          label: dir.split(/[\\/]/).pop(),
          repo: dir,
        });
      }
    }

    const manifestPath = join(dir, 'MANIFEST.json');
    if (rows.some((r) => r.isFile() && r.name === 'MANIFEST.json')) {
      try {
        const m = readJSON(manifestPath);
        if (m.project_id && m.display_name)
          report.sources.push({ kind: 'manifest', id: m.project_id, label: m.display_name, path: manifestPath });
      } catch {
        report.unreadable.push(manifestPath);
      }
    }

    if (rows.some((r) => r.isFile() && r.name === 'sched.py')) report.queues.push(dir);

    const dirEditCandidates = [];
    for (const r of rows) {
      const lower = r.name.toLowerCase();
      const ext = extname(lower);
      let kind = null;
      if (r.isFile() && EDIT_EXTENSIONS.has(ext)) kind = EDIT_EXTENSIONS.get(ext);
      else if (r.isDirectory() && ext === '.logicx') kind = 'logic-pro';
      else if (r.isFile() && lower === 'draft_content.json') kind = 'capcut';

      if (kind) {
        const full = join(dir, r.name);
        const st = safeStat(full);
        if (st) dirEditCandidates.push({ name: r.name, full, kind, st });
      }
    }

    if (dirEditCandidates.length) {
      const folderExports = listFolderExports(dir, rows);
      for (const item of dirEditCandidates) {
        const matched = pickExportForProject(item.name, item.kind, folderExports);
        report.editProjects.push({
          dir,
          file: item.full,
          kind: item.kind,
          mtime: item.st.mtime.toISOString(),
          sizeBytes: item.st.size,
          newestExport: matched,
          ...(dirEditCandidates.length > 1 && !matched && folderExports.length
            ? { sharedExportsCount: folderExports.length }
            : {}),
        });
      }
    }

    const media = rows.filter((r) => r.isFile() && MEDIA_FILE_RE.test(r.name));
    if (media.length) {
      const aspects = {};
      let newestMs = 0;
      for (const f of media) {
        const st = safeStat(join(dir, f.name));
        if (st && st.mtimeMs > newestMs) newestMs = st.mtimeMs;
      }
      if (probe) {
        for (const f of media.slice(0, 5)) {
          const [w, h] = run(
            'ffprobe',
            '-v',
            'error',
            '-protocol_whitelist',
            'file',
            '-select_streams',
            'V:0',
            '-show_entries',
            'stream=width,height',
            '-of',
            'csv=p=0',
            join(dir, f.name),
          )
            .split(',')
            .map(Number);
          if (w && h) {
            const a = w > h ? 'wide' : w === h ? 'square' : 'vertical';
            aspects[a] = (aspects[a] ?? 0) + 1;
          }
        }
      }
      report.media.push({
        dir,
        count: media.length,
        newestMtime: newestMs ? new Date(newestMs).toISOString() : null,
        sampledAspects: aspects,
      });
    }

    if (depth >= maxDepth) return;
    for (const r of rows) {
      if (!r.isDirectory()) continue;
      if (r.name.startsWith('.')) continue;
      if (r.name.toLowerCase().endsWith('.logicx')) continue;
      if (SKIP_DIRS.has(r.name.toLowerCase())) continue;
      visit(join(dir, r.name), depth + 1);
    }
  }

  for (const dir of roots) visit(normalizeRoot(dir), 0);
  report.editProjects.sort((a, b) => Date.parse(b.mtime) - Date.parse(a.mtime));
  return report;
}

export function parseArgs(argv) {
  const roots = [];
  let maxDepth =
    process.env.CONTENTOS_DISCOVERY_DEPTH !== undefined
      ? Number(process.env.CONTENTOS_DISCOVERY_DEPTH)
      : DEFAULT_MAX_DEPTH;
  let probe = false;
  let sessions = false;
  let outDir = REPO_ROOT;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--roots') {
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) roots.push(normalizeRoot(argv[++i]));
    } else if (arg === '--depth') {
      const next = Number(argv[++i]);
      if (!Number.isInteger(next) || next < 0) throw Error('Provide a non-negative integer for --depth');
      maxDepth = next;
    } else if (arg === '--probe') {
      probe = true;
    } else if (arg === '--sessions') {
      sessions = true;
    } else if (arg === '--dir') {
      const next = argv[++i];
      if (!next) throw Error('Provide a directory path for --dir');
      outDir = normalizeRoot(next);
    } else {
      throw Error('Unknown option: ' + arg);
    }
  }

  if (!roots.length) throw Error('Provide --roots followed by approved directories');
  if (!Number.isFinite(maxDepth) || maxDepth < 0) maxDepth = DEFAULT_MAX_DEPTH;
  return { roots, maxDepth, probe, sessions, outDir };
}

if (isMain(import.meta.url)) {
  requireNode24();
  const opts = parseArgs(process.argv.slice(2));
  const report = discover(opts);
  const localDir = join(opts.outDir, 'local');
  mkdirSync(localDir, { recursive: true });
  writeFileSync(join(localDir, 'discovery.json'), JSON.stringify(report, null, 2), { mode: 0o600 });
  console.log(
    report.sources.length,
    'sources,',
    report.editProjects.length,
    'edit projects,',
    report.media.length,
    'media folders,',
    report.sessions.length,
    'recent sessions,',
    report.unreadable.length,
    'unreadable',
  );
}
