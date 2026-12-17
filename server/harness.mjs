import { spawn } from 'node:child_process';
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { askCli } from './edit-brain.mjs';

// Which model reads the notes. ContentOS GUI has no model of its own: it asks a command-line
// model tool that is already installed and signed in on this computer when enabled. This module finds out which ones are here, says so in plain words, and never installs
// or signs in to anything by itself.
export const CLIS = [
  { id: 'codex-cli', command: 'codex', label: 'Codex CLI', by: 'OpenAI', package: '@openai/codex', install: 'npm i -g @openai/codex', signIn: 'codex login', needs: 'a ChatGPT plan' },
  { id: 'claude-cli', command: 'claude', label: 'Claude Code', by: 'Anthropic', package: '@anthropic-ai/claude-code', install: 'npm i -g @anthropic-ai/claude-code', signIn: 'claude auth login', needs: 'a Claude plan' },
  { id: 'gemini-cli', command: 'gemini', label: 'Gemini CLI', by: 'Google', package: '@google/gemini-cli', install: 'npm i -g @google/gemini-cli', signIn: 'gemini', needs: 'a Google account' },
];
export const PROVIDERS = ['off', 'auto', ...CLIS.map((c) => c.id)];
const cli = (id) => CLIS.find((c) => c.id === id);
const pathOf = (env) => env.PATH ?? env.Path ?? env.path ?? '';

// Looks along PATH the way the shell would. Nothing is started.
export function which(command, env = process.env, platform = process.platform) {
  const win = platform === 'win32';
  const dirs = String(pathOf(env)).split(win ? ';' : ':').filter(Boolean);
  // On Windows only a file with a runnable extension counts; the extension-less twin is a shell script.
  const exts = win ? String(env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  for (const dir of dirs)
    for (const ext of exts) {
      const file = join(dir, command + ext);
      try {
        if (statSync(file).isFile()) {
          if (!win) accessSync(file, constants.X_OK);
          return file;
        }
      } catch {
        // not here
      }
    }
  return null;
}

// Runs one short status command and gives back its exit code and output. Never throws.
export function run(file, args = [], { timeoutMs = 8000, env = process.env } = {}) {
  return new Promise((resolve) => {
    const shell = process.platform === 'win32' && !/\.(?:exe|com)$/i.test(file);
    const quote = (a) => (a === '' || /[\s"&|<>^]/.test(a) ? '"' + a.replaceAll('"', '\\"') + '"' : a);
    let child;
    try {
      child = shell ? spawn([file, ...args].map(quote).join(' '), { shell: true, windowsHide: true, env }) : spawn(file, args, { windowsHide: true, env });
    } catch {
      return resolve({ code: null, stdout: '' });
    }
    let stdout = '';
    const add = (d) => (stdout.length < 2e5 ? (stdout += d) : null);
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    child.stdin.on('error', () => {});
    child.stdin.end();
    const timer = setTimeout(() => {
      if (shell) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => {});
      else child.kill('SIGKILL');
      resolve({ code: null, stdout });
    }, timeoutMs);
    child.on('error', () => (clearTimeout(timer), resolve({ code: null, stdout })));
    child.on('close', (code) => (clearTimeout(timer), resolve({ code, stdout })));
  });
}

// Is this tool signed in? "ready", "signed_out", or "unknown" when it can't be told from outside.
const SIGNED = {
  'codex-cli': async ({ file, exec, env, home }) => {
    const r = await exec(file, ['login', 'status']);
    if (r.code === 0 && /logged in/i.test(r.stdout) && !/not logged in/i.test(r.stdout)) return 'ready';
    if (r.code != null && /not logged in/i.test(r.stdout)) return 'signed_out';
    if (env.CODEX_API_KEY || existsSync(join(env.CODEX_HOME ?? join(home, '.codex'), 'auth.json'))) return 'ready';
    return r.code == null ? 'unknown' : 'signed_out';
  },
  'claude-cli': async ({ file, exec, env, home }) => {
    const r = await exec(file, ['auth', 'status']);
    const said = /"loggedIn"\s*:\s*(true|false)/.exec(r.stdout)?.[1];
    if (said) return said === 'true' ? 'ready' : 'signed_out';
    if (env.ANTHROPIC_API_KEY || env.CLAUDE_CODE_OAUTH_TOKEN || existsSync(join(home, '.claude', '.credentials.json'))) return 'ready';
    return 'unknown';
  },
  'gemini-cli': async ({ env, home }) => {
    if (env.GEMINI_API_KEY || env.GOOGLE_API_KEY || env.GOOGLE_APPLICATION_CREDENTIALS || existsSync(join(home, '.gemini', 'oauth_creds.json'))) return 'ready';
    return 'unknown';
  },
};

// How each tool is asked: the prompt goes in on standard input, JSON comes back.
export function recipe(provider, { file, model, timeoutMs } = {}) {
  if (provider === 'codex-cli')
    return { command: file, args: ['exec', '--ephemeral', '--skip-git-repo-check', '-s', 'read-only', '--color', 'never', ...(model ? ['-m', model] : []), '-c', 'model_reasoning_effort=low', '-C', '{dir}', '--output-schema', '{schema}', '-o', '{out}', '-'], timeoutMs: timeoutMs ?? 25000 };
  if (provider === 'claude-cli')
    return { command: file, args: ['-p', '--output-format', 'text', '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence', ...(model ? ['--model', model] : [])], timeoutMs: timeoutMs ?? 40000 };
  if (provider === 'gemini-cli') return { command: file, args: ['-p', 'Read the request on stdin. Return JSON only.', ...(model ? ['-m', model] : [])], timeoutMs: timeoutMs ?? 40000 };
  return null;
}

// Which agent app started this process, read from the marks each one leaves in the environment.
export function runningIn(env = process.env) {
  const keys = Object.keys(env);
  const has = (test) => keys.some(test);
  const hit = [];
  if (has((k) => k.startsWith('T3CODE_'))) hit.push({ id: 't3-code', label: 'T3 Code' });
  if (env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT) hit.push({ id: 'claude-code', label: 'Claude Code' });
  if (has((k) => k.startsWith('CODEX_') && !['CODEX_HOME', 'CODEX_API_KEY'].includes(k))) hit.push({ id: 'codex', label: 'Codex' });
  if (env.GEMINI_CLI) hit.push({ id: 'gemini-cli', label: 'Gemini CLI' });
  if (env.CURSOR_AGENT || env.CURSOR_TRACE_ID) hit.push({ id: 'cursor', label: 'Cursor' });
  return hit;
}

const choice = (c) => ({ provider: c.id, label: c.label, by: c.by, command: c.install, then: c.signIn, needs: c.needs });
const NONE = 'You can watch and edit here without a model. For help with spoken notes, choose one of the tools below and approve its installation first. A desktop app alone won\'t read these notes.';

export function harness(config, { env = process.env, home = homedir(), exec, ask = askCli, ttl = 60000, now = Date.now } = {}) {
  const execute = exec ?? ((file, args) => run(file, args, { env }));
  const want = config.harness ?? null;
  let cached = null,
    cachedAt = 0,
    pending = null;

  async function look() {
    const clis = await Promise.all(
      CLIS.map(async (c) => {
        const file = which(c.command, env);
        return { id: c.id, label: c.label, by: c.by, installed: !!file, signedIn: file ? await SIGNED[c.id]({ file, exec: execute, env, home }).catch(() => 'unknown') : null, file };
      }),
    );
    const inside = runningIn(env);
    const t3 = !!(which('t3', env) || which('t3code', env) || inside.some((app) => app.id === 't3-code'));
    const base = { provider: null, label: null, model: want?.model ?? null, source: null, runningIn: inside, t3, guiOnly: !clis.some((c) => c.installed), installChoices: [], signInChoices: [], pick: null };
    const done = (more) => ({ ...base, ...more, clis: clis.map(({ file, ...rest }) => rest) });
    const ready = (c, source) => done({ state: 'ready', provider: c.id, label: c.label, source, explain: 'Your notes are read by ' + c.label + ' on this computer.' + (c.signedIn === 'unknown' ? " (Couldn't confirm it is signed in.)" : ''), pick: { kind: 'cli', ...recipe(c.id, { file: c.file, model: want?.model, timeoutMs: want?.timeoutMs }) } });
    const signIn = (list) => done({ state: 'needs_cli_sign_in', explain: list.map((c) => c.label).join(' and ') + (list.length > 1 ? ' are' : ' is') + ' installed but not signed in. Sign in once and your notes will be read by it.', signInChoices: list.map((c) => ({ provider: c.id, label: c.label, command: cli(c.id).signIn, needs: cli(c.id).needs })) });
    const install = (first) => done({ state: 'needs_cli_authorization', explain: NONE, installChoices: [...CLIS].sort((a, b) => (b.id === first) - (a.id === first)).filter((c) => !clis.find((x) => x.id === c.id).installed).map(choice) });

    // An interpreter written into the private settings always wins. That is the owner's own choice.
    if (config.editInterpreter?.command) {
      const name = 'your chosen tool';
      return done({ state: 'ready', provider: 'custom', label: name, source: 'private-settings', explain: 'Your notes go to the tool you chose in your settings.' });
    }
    if (!clis.some((c) => c.installed)) return install();
    if (!want?.provider || want.provider === 'off') return done({ state: 'off', explain: 'Your notes stay here. Choose a model tool in setup if you want help interpreting them.' });
    const named = cli(want?.provider);
    if (named) {
      const c = clis.find((x) => x.id === named.id);
      if (!c.installed) return install(named.id);
      return c.signedIn === 'signed_out' ? signIn([c]) : ready(c, 'settings');
    }
    // Automatic selection requires a sign-in signal.
    const best = clis.find((c) => c.installed && c.signedIn === 'ready');
    if (best) return ready(best, 'automatic');
    const out = clis.filter((c) => c.installed);
    return out.length ? signIn(out) : install();
  }

  // What is here right now. Cached for a minute so a page load never waits on a status command.
  async function inspect(fresh) {
    if (!fresh && cached && now() - cachedAt < ttl) return cached;
    if (!pending)
      pending = look()
        .then((s) => {
          cached = s;
          cachedAt = now();
          return s;
        })
        .finally(() => (pending = null));
    return pending;
  }
  const status = async (fresh) => {
    const { pick, ...rest } = await inspect(fresh);
    return rest;
  };
  // The reader the edit studio calls, or null when nothing here can read a note. Only looks when
  // the settings ask for it: with no "harness" entry the studio behaves exactly as it did before.
  async function reader(schema) {
    if (!want?.provider || want.provider === 'off') return null;
    const { pick } = await inspect();
    if (!pick) return null;
    return (prompt) => ask(pick, prompt, schema);
  }
  return { status, reader, forget: () => (cached = null) };
}
