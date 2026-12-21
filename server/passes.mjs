import { statSync } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

// Self-healing pass discovery and deprecation filtering.
// Automatically promotes the highest verified, clean, non-deprecated Pass-N on disk
// (supporting both standard Pass-N/<subdir> and sibling variant subfolders such as
// Pass-N/<subdir>-A-Clean, Pass-N/<subdir>-B-Alt) and excludes rejected, deprecated,
// unverified, and superseded passes so stale cuts never pollute takes, artifacts, or Compare.

const DEPRECATED_STATUS = /^(deprecated|rejected|superseded|archived|shelved)$/i;
export const MARKER_FILES = ['.deprecated', 'DEPRECATED', '.rejected', 'REJECTED', '.shelved', '.superseded', '.archived'];
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function isDeprecated(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.shelved === true || entry.archived === true || DEPRECATED_STATUS.test(entry.lifecycle ?? entry.state ?? '')) return true;
  if (entry.deprecated === true || entry.rejected === true || entry.superseded === true) return true;
  if (typeof entry.status === 'string' && DEPRECATED_STATUS.test(entry.status.trim())) return true;
  if (
    entry.status &&
    typeof entry.status === 'object' &&
    typeof entry.status.label === 'string' &&
    DEPRECATED_STATUS.test(entry.status.label.trim())
  )
    return true;
  return false;
}

export function screenVerificationAudio(check) {
  if (!check || typeof check !== 'object') return null;
  const xcorrEntry = Object.entries(check).find(([k]) => /rejected_song.*xcorr$/i.test(k))?.[1];
  const xcorr = Number.isFinite(xcorrEntry)
    ? xcorrEntry
    : Number.isFinite(xcorrEntry?.value)
      ? xcorrEntry.value
      : undefined;
  if (Number.isFinite(xcorr)) {
    return { clean: xcorr < 0.1, value: xcorr, method: 'xcorr' };
  }
  const refsEntry = Object.entries(check).find(([k]) => /^archive_audio_references_in_pass\d+_scripts$/i.test(k))?.[1];
  if (refsEntry && typeof refsEntry === 'object') {
    const refs = Array.isArray(refsEntry) ? refsEntry.length : Object.keys(refsEntry).length;
    if (refs > 0) return { clean: false, refs, method: 'scripts' };
    const exactStems = check.effects_minus_music_minus_game_sfx_max_abs === 0;
    const sfxVoice = check.game_sfx_screen_no_music_no_voice?.voice_activity;
    const cleanSfx = Array.isArray(sfxVoice) && sfxVoice.length === 0;
    return { clean: true, refs: 0, method: exactStems || cleanSfx ? 'scripts-and-stems' : 'scripts' };
  }
  return null;
}

export function formatPassLabel(subdir, folderName, n) {
  if (folderName === subdir) return 'v' + n + ' · Pass ' + n;
  const suffix = folderName.startsWith(subdir + '-') ? folderName.slice(subdir.length + 1) : folderName;
  const parts = /^([A-Za-z0-9]+)-(.+)$/.exec(suffix);
  return parts ? 'v' + n + '-' + parts[1] + ' · ' + parts[2] : 'v' + n + ' · ' + suffix;
}

const isFile = (p) => !!statSync(p, { throwIfNoEntry: false })?.isFile();

export function hasMarkerFile(dir) {
  return MARKER_FILES.some((name) => isFile(join(dir, name)));
}

export function hasStemMarker(dir, stem) {
  return MARKER_FILES.filter(name => name.startsWith('.')).flatMap(name => [name, name.toUpperCase()]).some((ext) => isFile(join(dir, stem + ext)));
}

async function readJson(file) {
  try {
    return JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

async function safeStat(file) {
  try {
    return await stat(file);
  } catch {
    return null;
  }
}

export async function scanVerifiedPasses(
  root,
  subdir,
  { minCleanPass = 1, deprecatedPasses = [], requireCleanAudio = false, fileName } = {},
) {
  const deprecatedSet = new Set(deprecatedPasses);
  const nameOf = fileName ?? ((dir, n) => dir + '-v' + n + '.mp4');
  const candidates = [];
  const excluded = [];
  let building = 0;

  for (const row of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    const n = Number(/^Pass-(\d+)$/.exec(row.name)?.[1]);
    if (!n || !row.isDirectory()) continue;
    const passRoot = join(root, row.name);
    const subEntries = (await readdir(passRoot, { withFileTypes: true }).catch(() => [])).filter(
      (d) => d.isDirectory() && (d.name === subdir || d.name.startsWith(subdir + '-')),
    );
    if (!subEntries.length) continue;

    const validNameRe = new RegExp('^' + escapeRe(subdir) + '-v' + n + '(?:-[A-Za-z0-9._-]+)?\\.mp4$');

    for (const sub of subEntries) {
      const base = join(passRoot, sub.name);
      const checkPath = join(base, 'Verification.json');
      const [checkStat, check] = await Promise.all([safeStat(checkPath), readJson(checkPath)]);

      const verifiedName =
        typeof check?.name === 'string' && !/[\\/]/.test(check.name) && validNameRe.test(check.name)
          ? check.name
          : nameOf(subdir, n);
      const file = join(base, verifiedName);
      const fileStat = await safeStat(file);

      const markerDeprecated =
        deprecatedSet.has(n) || n < minCleanPass || hasMarkerFile(passRoot) || hasMarkerFile(base);
      const checkDeprecated = isDeprecated(check);
      const audio = screenVerificationAudio(check);
      const audioDirty = (audio && !audio.clean) || (requireCleanAudio && !audio?.clean);

      const validMedia = !!(fileStat?.isFile() && fileStat.size > 0);
      const validDecode =
        check?.full_decode === undefined || (Number.isFinite(check.full_decode) && check.full_decode > 0);
      const noBlackFrames = !Array.isArray(check?.black_frames) || check.black_frames.length === 0;
      const verified = !!(
        validMedia &&
        check &&
        typeof check === 'object' &&
        check.name === verifiedName &&
        checkStat &&
        checkStat.mtimeMs >= fileStat.mtimeMs &&
        validDecode &&
        noBlackFrames
      );

      if (markerDeprecated || checkDeprecated || (verified && audioDirty)) {
        excluded.push({ n, dir: base, folder: sub.name, file, reason: audioDirty ? 'audio' : 'deprecated' });
        continue;
      }

      if (verified) {
        const music =
          typeof check.music_track === 'string'
            ? {
                track: check.music_track.replace(/\.\w+$/, '').replace(/^ES_/, ''),
                license: /licen[sc]e/i.test(check.music_note ?? ''),
              }
            : null;
        candidates.push({
          n,
          dir: base,
          folder: sub.name,
          variant: sub.name === subdir ? null : sub.name.slice(subdir.length + 1),
          label: formatPassLabel(subdir, sub.name, n),
          file,
          check,
          song: audio,
          music,
        });
      } else {
        building = Math.max(building, n);
      }
    }
  }

  candidates.sort((a, b) => {
    if (b.n !== a.n) return b.n - a.n;
    if (!a.variant && b.variant) return -1;
    if (a.variant && !b.variant) return 1;
    return a.folder.localeCompare(b.folder);
  });

  const active = candidates[0] ?? null;
  const list = active ? candidates.filter((c) => c.n === active.n) : [];
  const superseded = active ? candidates.filter((c) => c.n < active.n) : [];

  return {
    active,
    list,
    superseded,
    excluded: excluded.sort((a, b) => b.n - a.n || a.folder.localeCompare(b.folder)),
    building: building > (active?.n ?? 0) ? building : 0,
  };
}
