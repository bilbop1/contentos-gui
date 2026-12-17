const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { execFileSync } = require('node:child_process');
const { discover, exportMatchesProject, normalizeRoot, parseArgs, scanSessions } = require('../agent/discover.mjs');

function scratch(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'discover-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('discover finds edit projects, pairs newest exports, skips noisy caches, and leaves sources untouched', (t) => {
  const root = scratch(t);
  const projDir = join(root, 'Season-01');
  const exportDir = join(projDir, 'exports');
  const unexportedDir = join(root, 'Rough-Cut');
  const capcutDir = join(root, 'CapCut-Clip');
  const cacheDir = join(projDir, 'Media Cache Files');
  const autosaveDir = join(projDir, 'Adobe Premiere Pro Auto-Save');
  const modulesDir = join(root, 'node_modules', 'pkg');

  for (const d of [projDir, exportDir, unexportedDir, capcutDir, cacheDir, autosaveDir, modulesDir]) {
    fs.mkdirSync(d, { recursive: true });
  }

  const prproj = join(projDir, 'episode-1.prproj');
  const oldExport = join(exportDir, 'episode-1-v1.mp4');
  const newExport = join(exportDir, 'episode-1-final.mp4');
  const drp = join(unexportedDir, 'grade.drp');
  const capcut = join(capcutDir, 'draft_content.json');
  const capcutExport = join(capcutDir, 'clip.mov');
  const ignoredProj = join(cacheDir, 'cached.prproj');
  const ignoredAutosave = join(autosaveDir, 'episode-1-auto.prproj');
  const ignoredMedia = join(modulesDir, 'demo.mp4');

  fs.writeFileSync(prproj, '<PremiereData/>');
  fs.writeFileSync(oldExport, 'old-bytes');
  fs.writeFileSync(newExport, 'newer-export-bytes');
  fs.utimesSync(oldExport, new Date('2026-01-01T00:00:00Z'), new Date('2026-01-01T00:00:00Z'));
  fs.utimesSync(newExport, new Date('2026-02-01T00:00:00Z'), new Date('2026-02-01T00:00:00Z'));
  fs.writeFileSync(drp, 'resolve-project');
  fs.writeFileSync(capcut, '{"tracks":[]}');
  fs.writeFileSync(capcutExport, 'mov-bytes');
  fs.writeFileSync(ignoredProj, 'should-skip');
  fs.writeFileSync(ignoredAutosave, 'should-skip');
  fs.writeFileSync(ignoredMedia, 'should-skip');

  const snapshot = () =>
    fs
      .readdirSync(root, { recursive: true })
      .sort()
      .map((rel) => {
        const st = fs.statSync(join(root, rel));
        return [rel, st.isFile() ? st.size : 'dir'];
      });
  const before = snapshot();

  const report = discover({ roots: [root], checkTools: false });

  assert.deepEqual(snapshot(), before);
  assert.equal(report.host, undefined);
  assert.deepEqual(report.sessions, []);

  const byKind = Object.fromEntries(report.editProjects.map((p) => [p.kind, p]));
  assert.equal(report.editProjects.length, 3);
  assert.equal(byKind.premiere.file, prproj);
  assert.equal(byKind.premiere.newestExport.file, newExport);
  assert.equal(byKind['davinci-resolve'].file, drp);
  assert.equal(byKind['davinci-resolve'].newestExport, null);
  assert.equal(byKind.capcut.file, capcut);
  assert.equal(byKind.capcut.newestExport, null);

  assert.ok(report.media.length >= 2);
  for (const m of report.media) {
    assert.ok(m.newestMtime && !Number.isNaN(Date.parse(m.newestMtime)));
    assert.deepEqual(m.sampledAspects, {});
    assert.ok(!m.dir.includes('node_modules'));
  }
});

test('discover pairs exports by filename stem when multiple edit projects share a folder', (t) => {
  const root = scratch(t);
  const shared = join(root, 'Shared-Edits');
  fs.mkdirSync(shared, { recursive: true });
  const alpha = join(shared, 'alpha.prproj');
  const beta = join(shared, 'beta.prproj');
  const alphaExport = join(shared, 'alpha-final.mp4');
  fs.writeFileSync(alpha, '<PremiereData/>');
  fs.writeFileSync(beta, '<PremiereData/>');
  fs.writeFileSync(alphaExport, 'rendered-alpha');

  const report = discover({ roots: [root], checkTools: false });
  assert.equal(report.editProjects.length, 2);
  const byFile = Object.fromEntries(report.editProjects.map((p) => [p.file, p]));
  assert.equal(byFile[alpha].newestExport.file, alphaExport);
  assert.equal(byFile[beta].newestExport, null);
  assert.equal(byFile[beta].sharedExportsCount, 1);
});

test('discover --sessions excludes oauth_creds.json/settings.json, redacts tokens, and writes clean discovery.json', (t) => {
  const root = scratch(t);
  const work = scratch(t);
  const fakeHome = scratch(t);
  const claudeDir = join(fakeHome, '.claude', 'projects', 'demo-proj');
  const geminiDir = join(fakeHome, '.gemini');
  fs.mkdirSync(claudeDir, { recursive: true });
  fs.mkdirSync(geminiDir, { recursive: true });

  const syntheticMarker = 'OAUTH_CREDS_SENTINEL_998877';
  fs.writeFileSync(
    join(geminiDir, 'oauth_creds.json'),
    JSON.stringify({ cwd: root, role: 'user', content: syntheticMarker }),
  );
  fs.writeFileSync(
    join(geminiDir, 'settings.json'),
    JSON.stringify({ cwd: root, role: 'user', content: 'SETTINGS_SENTINEL_112233' }),
  );
  fs.writeFileSync(
    join(geminiDir, 'random-metadata.json'),
    JSON.stringify({ cwd: root, role: 'user', content: 'ARBITRARY_JSON_SENTINEL_445566' }),
  );
  fs.writeFileSync(join(claudeDir, '.env'), ['SEC', 'RET='].join('') + 'do-not-read\n');
  fs.writeFileSync(join(claudeDir, 'auth.json'), '{"role":"user","content":"private auth note"}');

  const fakeBearer = ['Bear', 'er '].join('') + 'syntheticTokenValue998877';
  const fakeGoogle = ['ya', '29.'].join('') + 'syntheticOauthAccess12345';
  const longPrompt = 'Tighten the intro pacing using ' + fakeBearer + ' and ' + fakeGoogle + ' ' + 'a'.repeat(240);
  fs.writeFileSync(
    join(claudeDir, 'session-1.jsonl'),
    [
      JSON.stringify({ cwd: root, role: 'user', content: ['api', '_key='].join('') + 'supersecretvalue1234' }),
      JSON.stringify({ cwd: root, role: 'user', content: 'First clean note' }),
      JSON.stringify({ cwd: root, role: 'user', content: longPrompt }),
    ].join('\n') + '\n',
  );

  const report = discover({ roots: [root], sessions: true, homeDir: fakeHome, checkTools: false });
  assert.equal(report.sessions.length, 1);
  assert.equal(report.sessions[0].source, 'claude-code');
  assert.equal(report.sessions[0].projectPath, root);
  assert.equal(report.sessions[0].snippets.length, 2);
  assert.ok(report.sessions[0].snippets.every((s) => s.length <= 200));
  const serialized = JSON.stringify(report);
  for (const forbidden of [
    syntheticMarker,
    'SETTINGS_SENTINEL_112233',
    'ARBITRARY_JSON_SENTINEL_445566',
    'supersecretvalue',
    'do-not-read',
    'syntheticTokenValue998877',
    'syntheticOauthAccess12345',
  ]) {
    assert.ok(!serialized.includes(forbidden), 'leaked ' + forbidden);
  }
  assert.ok(report.sessions[0].snippets[1].includes('[redacted]'));

  // Negative control: chatPreferences.json must never be read as a transcript.
  fs.writeFileSync(join(fakeHome, '.claude', 'projects', 'chatPreferences.json'), JSON.stringify({ note: 'CHAT_PREF_SENTINEL_778899' }));

  // Negative control through CLI writing local/discovery.json inside explicit --dir (not external cwd).
  const otherCwd = scratch(t);
  execFileSync(process.execPath, [join(__dirname, '../agent/discover.mjs'), '--roots', root, '--sessions', '--dir', work], {
    cwd: otherCwd,
    env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome },
    windowsHide: true,
    encoding: 'utf8',
  });
  assert.equal(fs.existsSync(join(otherCwd, 'local/discovery.json')), false);
  const onDisk = fs.readFileSync(join(work, 'local/discovery.json'), 'utf8');
  assert.ok(!onDisk.includes(syntheticMarker));
  assert.ok(!onDisk.includes('SETTINGS_SENTINEL_112233'));
  assert.ok(!onDisk.includes('ARBITRARY_JSON_SENTINEL_445566'));
  assert.ok(!onDisk.includes('CHAT_PREF_SENTINEL_778899'));
});

test('discover CLI parses flags, anchors output to repo/--dir, and avoids prefix-collision export pairing', (t) => {
  const work = scratch(t);
  const otherCwd = scratch(t);
  const mediaRoot = scratch(t);
  fs.writeFileSync(join(mediaRoot, 'alpha.prproj'), 'x');
  fs.writeFileSync(join(mediaRoot, 'alphabet.prproj'), 'x');
  fs.writeFileSync(join(mediaRoot, 'alphabet-final.mp4'), 'video');
  const parsed = parseArgs(['--roots', mediaRoot, '--depth', '2', '--sessions', '--dir', work]);
  assert.deepEqual(parsed, { roots: [mediaRoot], maxDepth: 2, probe: false, sessions: true, outDir: work });

  const out = execFileSync(process.execPath, [join(__dirname, '../agent/discover.mjs'), '--roots', mediaRoot, '--depth', '2', '--dir', work], {
    cwd: otherCwd,
    windowsHide: true,
    encoding: 'utf8',
  });
  assert.match(out, /2 edit projects/);
  assert.equal(fs.existsSync(join(otherCwd, 'local/discovery.json')), false);
  const saved = JSON.parse(fs.readFileSync(join(work, 'local/discovery.json'), 'utf8'));
  const byName = Object.fromEntries(saved.editProjects.map((p) => [String(p.file).split(/[\\/]/).pop(), p]));
  assert.equal(byName['alpha.prproj'].newestExport, null);
  assert.ok(byName['alphabet.prproj'].newestExport?.file.endsWith('alphabet-final.mp4'));

  // Single-project directory must also reject prefix collision (alpha.prproj vs alphabet-final.mp4).
  const soloRoot = scratch(t);
  fs.writeFileSync(join(soloRoot, 'alpha.prproj'), 'x');
  fs.writeFileSync(join(soloRoot, 'alphabet-final.mp4'), 'video');
  assert.equal(exportMatchesProject('alphabet-final.mp4', 'alpha.prproj'), false);
  const soloReport = discover({ roots: [soloRoot], checkTools: false });
  assert.equal(soloReport.editProjects.length, 1);
  assert.equal(soloReport.editProjects[0].newestExport, null);

  if (process.platform === 'win32') {
    const drive = ['E', ':'].join('');
    assert.equal(normalizeRoot(drive + '"'), drive + '\\');
    assert.equal(normalizeRoot(drive), drive + '\\');
  }
  const fakeHome = scratch(t);
  fs.mkdirSync(join(fakeHome, '.claude'), { recursive: true });
  const fakeBearer = ['Bear', 'er '].join('') + 'historyToken99887766';
  const showDir = join(fakeHome, 'SeasonTwo');
  fs.writeFileSync(
    join(fakeHome, '.claude', 'history.jsonl'),
    JSON.stringify({ project: showDir, display: 'Export v2 using ' + fakeBearer }) + '\n',
  );
  const histSessions = scanSessions(fakeHome);
  assert.equal(histSessions.length, 1);
  assert.equal(histSessions[0].projectPath, showDir);
  assert.ok(histSessions[0].snippets[0].includes('[redacted]'));
  assert.ok(!JSON.stringify(histSessions).includes('historyToken99887766'));
});
