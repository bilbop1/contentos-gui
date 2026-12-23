import { open, readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { clean } from './voice.mjs';
import { videoEvidence, packageReady } from './video-proof.mjs';
import { rememberConcept } from './concepts.mjs';
import { creativeProof } from './factory.mjs';
import { isDeprecated } from './passes.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const text = v => typeof v === 'string' ? v.trim() : '';
const passed = v => ['pass','win'].includes(text(v).toLowerCase());
const cleared = v => ['pass','clear','cleared','licensed','original'].includes(text(v).toLowerCase());
const object = v => v && typeof v === 'object' && !Array.isArray(v);
const safeName = name => name && !isAbsolute(name) && !name.startsWith('..') && !name.includes(':');

async function child(dir,name,max) {
  if (!safeName(name)) throw Error();
  const path = await realpath(join(dir,name));
  if (!safeName(relative(await realpath(dir),path))) throw Error();
  const st = await stat(path);
  if (!st.isFile() || !st.size || st.size > max) throw Error();
  return {path,st};
}

async function sidecar(dir,stem,name) {
  for (const file of [stem+'.'+name,name]) {
    try {
      const {path} = await child(dir,file,256*1024);
      const value = JSON.parse((await readFile(path,'utf8')).replace(/^\uFEFF/,''));
      if (object(value)) return value;
      return {invalid:true};
    } catch(e) { if (e.code !== 'ENOENT') return {invalid:true}; }
  }
}

export function imageType(bytes) {
  if (bytes.length > 2097152) return;
  if (bytes.subarray(0,3).equals(Buffer.from([255,216,255]))) return 'image/jpeg';
  if (bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
}

async function headerMatches(media,files) {
  const entry=files.get(media.hash);
  if (!entry) return false;
  let file;
  try {
    file=await open(entry.file,'r');
    const head=Buffer.alloc(12);
    await file.read(head,0,head.length,0);
    return media.type==='video/mp4' ? head.toString('ascii',4,8)==='ftyp' : imageType(head)===media.type;
  } catch {return false;}
  finally {await file?.close();}
}

async function thumbnail(dir, value, files) {
  try {
    const name = text(value?.file ?? value);
    if (!/\.(?:png|jpe?g)$/i.test(name)) return;
    const {path,st} = await child(dir,name,2097152);
    const bytes = await readFile(path), type = imageType(bytes), hash = digest(bytes);
    if (!type || (value?.sha256 && value.sha256 !== hash)) return;
    files.set(hash,{file:path,bytes:st.size,mtimeMs:st.mtimeMs,type});
    return {type,hash,url:'/api/artifacts/'+hash+'/stream'};
  } catch { return; }
}

// Adapter paths stay private. Only the fields below can cross into the desk.
export async function packageFor(it,item,files,receiptRoot) {
  const video = item.kind === 'video';
  const dir = dirname(it.file), stem = basename(it.file,extname(it.file));
  const file = await sidecar(dir,stem,'package.json');
  const proof = await sidecar(dir,stem,['BLIND','COUNCIL','VERDICT.json'].join('-'));
  const p = file ?? it.package ?? {};
  // A trusted adapter can supply an independently stored cover for an inline
  // package. Disk sidecars can only ever name children of the media folder.
  const coverDir = !file && it.thumbnailDir && /^[a-f0-9]{64}$/.test(p.thumbnail?.sha256)
    ? it.thumbnailDir : dir;
  if (video && text(it.reviewSummary) && clean(it.reviewSummary))
    item.reviewSummary = text(it.reviewSummary).slice(0,240);
  if (isDeprecated(file) || isDeprecated(it.package)) {
    item._deprecated = true;
    return;
  }
  const post = item.post ?? {platform:video?'youtube':'facebook',gate:[]};
  const missing = [];
  const need = (ok,label) => {if (!ok) missing.push(label);};
  const media = item.master || item;
  const issues = video && proof?.sha256 === media.hash && Array.isArray(proof.blockingIssues)
    ? proof.blockingIssues.map(text).filter(Boolean) : [];
  const fingerprint = p.sha256 ?? p.mediaSha256;
  const matches = fingerprint === media.hash && (p.mediaSha256 == null || p.mediaSha256 === media.hash);
  rememberConcept(item,it,it.package,p,{slug:stem});
  if (matches) {
    const record = creativeProof(p,media.hash) ?? creativeProof(p.metadata,media.hash) ??
      (it.expectedHash === item.hash && (!item.master || it.master?.expectedHash === media.hash)
        ? creativeProof(it,media.hash) ?? creativeProof(it.metadata,media.hash) : null);
    if (record) item.creativeProof = record;
  }
  if (video && fingerprint && !matches)
    Object.defineProperty(item,'_mismatchedPackage',{value:true});
  need(!p.invalid && matches,'Match the package to this file');
  const pendingVoice=video && /^(?:guide(?:[_ -]voice)?(?:[_ -]pending[_ -]swap)?|pending[_ -]voice|needs[_ -]voice)$/i.test(text(p.voiceStatus));
  need(p.readyForOwner === true || (pendingVoice && p.pictureLocked===true),'Confirm the final version');
  const comment = text(p.pinnedComment ?? p.firstComment ?? post.comment);
  if (comment) post.comment = comment;
  let fields, evidence, won;
  if (video) {
    need(media.type === 'video/mp4' && media.seconds > 0 && media.width && media.height && item.master !== null && await headerMatches(media,files),'Verify the final MP4');
    const title = text(p.title), description = text(p.description);
    const tags = Array.isArray(p.tags) ? p.tags.map(text) : [];
    const categoryId = String(p.categoryId ?? '');
    need(title && title.length<=100 && !/[<>]/.test(title),'Add a valid title');
    need(description && Buffer.byteLength(description)<=5000 && !/[<>]/.test(description),'Add a valid description');
    need(tags.length && tags.every(t=>t && !/[<>]/.test(t)) && tags.map(t=>t.includes(' ')?'"'+t+'"':t).join(',').length<=500,'Check the tags');
    need(/^[1-9]\d{0,4}$/.test(categoryId),'Choose a category');
    need(typeof p.madeForKids === 'boolean','Set the audience for kids');
    need(p.voiceStatus === 'final' && !it.guideVoice,'Finish the voice track');
    const thumb = p.thumbnail === 'poster' && p.posterApproved === true && item.poster &&
      Number.isFinite(item.posterAt) && item.posterAt >= 0 && item.posterAt <= Math.max(0,item.seconds - 0.1)
      ? {poster:true,at:item.posterAt} : await thumbnail(coverDir,p.thumbnail,files);
    need(thumb,'Add a JPEG or PNG thumbnail up to 2 MB, or approve a frame');
    // Keep unfinished adapter copy available to the editor. Only package fields can clear the checks above.
    if (title) post.title = title;
    if (description) post.copy = description;
    Object.assign(post,{tags,categoryId,madeForKids:p.madeForKids,thumbnail:thumb,
      relatedVideoId:text(p.relatedVideoId)});
    if (p.voiceStatus === 'final' && matches) post.provenance = 'Final voice track';
    const rightsRef = p.musicLicense ?? (proof?.sha256 === media.hash ? proof.musicLicense : undefined);
    evidence = await videoEvidence(receiptRoot,item,p,post,rightsRef);
    need(evidence.cut,'Win a comparison of the full video with sound');
    need(evidence.packaging,'Win a comparison of the title, cover and upload details');
    need(evidence.music && (!post.rights || post.rights.tone === 'pass') &&
      (p.rights == null || cleared(p.rights)),'Clear music and footage rights');
    won = evidence.cut && evidence.packaging;
    if (pendingVoice && matches && (p.pictureLocked === true || p.readyForOwner === true) && !item.blocked &&
        item.master !== null && media.seconds > 0 && media.type === 'video/mp4') {
      item.needsVoice=true;
      for(const [key,name] of [['script','script.txt'],['labels','Audacity-labels.txt']]) {
        try {item[key]=await readFile((await child(dir,name,64000)).path,'utf8');} catch { /* optional */ }
      }
    }
    fields = evidence;
  } else {
    const verdict = p.blindCouncilVerdict ?? proof?.verdict;
    won = passed(verdict) && (!proof || (passed(proof.verdict ?? proof.blindCouncilVerdict) &&
      (!proof.sha256 || proof.sha256 === media.hash)));
    need(won,'Win a blind comparison');
    const caption = text(p.caption ?? post.copy);
    const attr = p.attributionRequired === true || it.attributionRequired || it.post?.rights?.attributionRequired ||
      /\bCC[ -]BY\b|(?:credit|attribution) required/i.test([post.rights?.label,post.rights?.line].join(' '));
    need(post.platform === 'facebook' && text(post.account),'Choose the Facebook Page');
    need(post.format === 'text' || (['image/jpeg','image/png'].includes(item.type) && item.width && item.height && await headerMatches(item,files)),'Verify the final photo');
    need(caption && caption.length<=5000 && comment.length<=2000,'Finish the caption');
    need(!attr || comment,'Add the photo credit in the first comment');
    need((p.rights != null ? cleared(p.rights) : post.rights?.tone === 'pass') &&
      (!post.rights || post.rights.tone === 'pass'),'Clear the rights');
    post.copy = caption;
    fields = {caption,format:post.format,link:post.link,attributionRequired:!!attr,pageId:post.pageId};
  }
  if (won && matches && it.pendingComparison) {
    post.gate = post.gate.map(g=>g.rule === it.pendingComparison && g.tone === 'hold'
      ? {...g,tone:'pass',note:'Won the blind comparison.'} : g);
    item.receipts = item.receipts.filter(r=>!['Blind test','Head-to-head'].includes(r.label));
  }
  for (const g of [...post.gate,...(Array.isArray(p.gate)?p.gate:[])]) {
    if (['hold','fail'].includes(String(g?.tone ?? g?.status ?? g).toLowerCase())) {
      if (it.pendingComparison && g.rule===it.pendingComparison && !won) continue;
      const rule = text(g?.rule);
      need(false,rule && clean(rule) ? 'Resolve '+rule.slice(0,80) : 'Resolve the open review');
    }
  }
  if (item.blocked) missing.push(item.blocked);
  if (file || it.package) {
    item.post = post;
    if (!item.modes.includes('post')) item.modes.push('post');
    post.copyStatus = missing.length || issues.length ? 'Still cooking' : 'Ready for approval';
  }
  const binding = [item.id,item.hash,media.hash,post.platform,post.account,fields,comment,missing];
  if (issues.length) binding.push(issues);
  const signature = digest(JSON.stringify(binding));
  item.package = {signature,evidence,attributionRequired:fields.attributionRequired,missing:[...new Set(missing)],issues,
    ready:!missing.length && !issues.length};
}

export function applyPackage(item,decision) {
  const pack = item.package;
  if (!pack && item.source !== 'artifact') return;
  const ready = packageReady(item);
  if (item.decision?.action === 'approve' && (!ready || decision?.packageHash !== pack.signature)) item.decision = null;
  if (!pack || (pack.ready && !ready)) {
    item.owner=false;
    item.status={tone:'hold',label:'Still cooking'};
    item.blocked='Finish the upload details';
    return;
  }
  const cut = item.cut;
  const held = cut?.blocked || cut?.state === 'posted';
  if (held) { item.owner=false;return; }
  if (item.decision?.action === 'approve' && ready) {item.owner=false;return;}
  if (item.decision && item.decision.action !== 'approve') item.owner=false;
  if (!ready) {
    item.owner = false;
    item.blocked ||= pack.issues?.[0] || pack.missing[0];
    item.status = {tone:'hold',label:item.post?.rights?.tone==='hold' ? 'Rights hold' :
      item.needsVoice?'Needs your voice':'Still cooking'};
    item.perimeter = false;
    item.receipt = item.reviewSummary || item.blocked;
    item.verdict = pack.issues?.[0] || pack.missing.join(' · ').slice(0,240);
    if (cut) Object.assign(cut,{label:item.status.label,state:'cooking',blocked:true,reason:item.blocked});
    if (item.recommendation?.action !== 'fix') delete item.recommendation;
  } else if (!item.decision) {
    item.owner = true;
    item.status = {tone:'pass',label:'Ready to review'};
    if (cut) Object.assign(cut,{state:'ready',label:item.status.label,reason:item.status.label});
    item.receipt = item.reviewSummary || (cut ? 'Watch this cut. Ready to save a private draft?' : 'Ready for the Page?');
    item.verdict = cut ? 'Approve to save a draft on connected accounts. It stays private.' : 'Check the caption and photo before you approve.';
    item.recommendation = {action:'approve',label:'Approve',why:item.verdict};
    item.ifSkipped = 'It stays here until you decide.';
  }
}
