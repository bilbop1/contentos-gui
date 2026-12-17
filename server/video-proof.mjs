import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';

export const contract = 'video-v2';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const identity = s => typeof s === 'string' && /^[a-z0-9][a-z0-9._-]{0,95}$/.test(s);

// Only the independent verifier deposits records here. Packages select an immutable
// record by digest, never by a path or by embedding their own result.
async function verifiedBytes(root, sha, suffix, limit) {
  if (!digest(sha)) return;
  try {
    const file = join(await realpath(root), sha + suffix);
    if (await realpath(file) !== file) return;
    const info = await stat(file);
    if (!info.isFile() || !info.size || info.size > limit) return;
    const bytes = await readFile(file);
    if (hash(bytes) === sha) return bytes;
  } catch { /* Missing or unreadable evidence keeps the hold. */ }
}

async function receipt(root, ref, kind, item) {
  if (!ref || Object.keys(ref).length !== 1) return;
  const bytes = await verifiedBytes(root,ref.receiptSha256,'.json',256 * 1024);
  if (!bytes) return;
  try {
    const r = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    if (r?.contract === contract && r.kind === kind && r.item === item.id &&
        !Object.keys(r).some(key => /verdict|^(?:result|pass|status)$/i.test(key)) &&
        identity(r.writer) && identity(r.verifier) && r.writer !== r.verifier) return r;
  } catch { /* Malformed receipt. */ }
}

// Stable field order, independent of JSON input order, receipt names and gate state.
export function packagingHash(post, reviewHash) {
  const art = post.thumbnail;
  const cover = art?.poster ? [reviewHash, art.at] : art?.hash;
  return hash(JSON.stringify([post.platform, post.account, post.title, post.copy, post.tags,
    post.categoryId, post.madeForKids, cover, post.comment ?? '', post.relatedVideoId ?? '']));
}

function playback(p, frames, encode) {
  const control = p.calibration;
  return p.framesReceived === frames && p.continuous === true && p.audioOn === true &&
    p.omissions === 0 && control?.samePicture === true && digest(control.mutedSha256) &&
    control.mutedSha256 !== encode && control.ab === 'A' && control.ba === 'B';
}

function comparison(r, source, frames) {
  if (!r || r.blind !== true || r.criticalVeto !== false || r.unresolvedSplit !== false ||
      !digest(r.strongestSha256) || !Array.isArray(r.pairs) || !r.pairs.length) return false;
  const judges = new Set(), seen = new Set(), rivals = new Map();
  let wins = 0, bestWins = 0, bestPairs = 0;
  for (const p of r.pairs) {
    if (!identity(p?.reviewer) || p.reviewer === r.writer || !identity(p.opponent) ||
        !digest(p.opponentSha256) || [source,r.masterSha256].includes(p.opponentSha256) ||
        p.criticalVeto !== false || p.subjectSha256 !== source ||
        (r.kind === 'cut' && !playback(p, frames, source))) return false;
    const key = p.reviewer + '/' + p.opponentSha256;
    if (seen.has(key) || (rivals.has(p.opponent) && rivals.get(p.opponent) !== p.opponentSha256)) return false;
    seen.add(key);
    judges.add(p.reviewer);
    rivals.set(p.opponent,p.opponentSha256);
    // A is ours in AB, B is ours in BA. Reject missing orders and position splits.
    const won = p.ab === 'A' && p.ba === 'B';
    if (!won && !(p.ab === 'B' && p.ba === 'A') && !(p.ab === 'neither' && p.ba === 'neither')) return false;
    if (won) wins++;
    if (p.opponentSha256 === r.strongestSha256) {
      bestPairs++;
      if (won) bestWins++;
    }
  }
  return judges.size >= 2 && wins * 5 >= r.pairs.length * 3 && bestWins * 2 > bestPairs;
}

export async function videoEvidence(root, item, p, post, rightsRef) {
  const master = item.master || item;
  const payload = packagingHash(post,item.hash);
  const [cut, packaging, rights] = await Promise.all([
    receipt(root,p.cutVerdict,'cut',item),
    receipt(root,p.packagingVerdict,'packaging',item),
    receipt(root,rightsRef,'music',item),
  ]);
  const clean = !Object.keys(p).some(k => !['cutVerdict','packagingVerdict'].includes(k) &&
    /verdict|^(?:cut|packaging|blindCouncil|comparison|proof)$/i.test(k));
  const cutOK = clean && cut?.scope === 'master' && cut.masterSha256 === master.hash &&
    cut.encodeSha256 === item.hash && cut.derivation === (item.hash === master.hash ? 'original' : 'paired-review') &&
    Number.isSafeInteger(master.frames) && master.frames > 0 && item.frames === master.frames &&
    cut.frames === master.frames && comparison(cut,item.hash,master.frames);
  const packagingOK = clean && packaging?.payloadSha256 === payload && comparison(packaging,payload);
  const licensed = rights?.masterSha256 === master.hash && rights.platform === post.platform &&
    rights.cleared === true && identity(rights.licenseId) &&
    await verifiedBytes(root,rights.evidenceSha256,'.license',4 * 1024 * 1024);
  return {contract,payload,cut:cutOK ? p.cutVerdict.receiptSha256 : null,
    packaging:packagingOK ? p.packagingVerdict.receiptSha256 : null,
    music:licensed ? rightsRef.receiptSha256 : null};
}

export function packageReady(item) {
  const pack = item?.package;
  if (pack?.ready !== true || !digest(pack.signature)) return false;
  if (item.kind !== 'video') return true;
  const proof = pack.evidence;
  return !!item.post && proof?.contract === contract && digest(proof.cut) && digest(proof.packaging) &&
    proof.cut !== proof.packaging && digest(proof.music) && proof.payload === packagingHash(item.post,item.hash);
}
