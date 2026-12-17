import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import { copyFile, readFile, rm, constants, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { checksum } from '../media.mjs';
import { requireValue as check } from '../model.mjs';
import { oauth, hash, nonce, supported } from './oauth.mjs';
import { tokenVault } from './vault.mjs';
import { packageReady } from '../video-proof.mjs';
import { imageType } from '../package.mjs';
import { uploadVideo } from './video-platforms.mjs';

const platforms = ['youtube','facebook','tiktok'];
const waiting = 'Check the platform before trying again.';
export function publisher({ dir, cuts, decisions, events, media, exported, poster, now = Date.now, transport, appsFile, apps }) {
  const db = new DatabaseSync(join(dir,'connectors.sqlite'));
  db.exec(`PRAGMA busy_timeout=2000;
    CREATE TABLE IF NOT EXISTS oauth_accounts(platform TEXT, channel TEXT, account TEXT, name TEXT, sealed TEXT, expires INTEGER,
      PRIMARY KEY(platform,channel), UNIQUE(platform,account));
    CREATE TABLE IF NOT EXISTS oauth_states(state TEXT PRIMARY KEY,platform TEXT,channel TEXT,sealed TEXT,expires INTEGER);
    CREATE TABLE IF NOT EXISTS publish_jobs(id TEXT PRIMARY KEY,channel TEXT,platform TEXT,media TEXT,mode TEXT,state TEXT,at INTEGER,receipt TEXT);
    CREATE TABLE IF NOT EXISTS upload_packages(id TEXT PRIMARY KEY,signature TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS publish_audit(channel TEXT,platform TEXT,action TEXT,at INTEGER);
    UPDATE publish_jobs SET state='outcome_unknown' WHERE state='publishing';
    UPDATE publish_jobs SET state='failed' WHERE state='starting';`);
  const settings = apps ?? (appsFile && existsSync(appsFile) ? JSON.parse(readFileSync(appsFile,'utf8')) : {});
  const client = oauth({ db, apps:settings, now, transport, vault:tokenVault(dir) });
  const arms = new Map(), confirmations = new Map();
  const key = (...args) => hash(JSON.stringify(args));
  const log = (c,p,a) => db.prepare('INSERT INTO publish_audit VALUES (?,?,?,?)').run(c,p,a,now());
  const job = id => db.prepare('SELECT * FROM publish_jobs WHERE id=?').get(id);
  const update = (id,state,receipt=null) => db.prepare('UPDATE publish_jobs SET state=?,receipt=?,at=? WHERE id=?').run(state,receipt,now(),id);

  async function status() {
    const { verticals } = await decisions();
    return client.safe({ channels:verticals.map(({id,label}) => ({
      id,label, platforms:platforms.map(platform => {
        const row = client.account(platform,id);
        return { platform,configured:client.available(platform,id), connected:!!row?.sealed && client.matches(platform,id,row.account), account:row?.account,
          name:row?.name,expires:row?.expires,armedUntil:arms.get(key(id,platform,row?.account)) || null };
      }),
      history:db.prepare('SELECT platform,action,at FROM publish_audit WHERE channel=? ORDER BY rowid DESC LIMIT 12').all(id),
      uploads:db.prepare('SELECT platform,media,state,mode,at,receipt FROM publish_jobs WHERE channel=? ORDER BY at DESC LIMIT 20').all(id),
    })) });
  }

  async function connect(platform,action,input,origin) {
    const channel = input.channel;
    check(supported(platform) && (await decisions()).verticals.some(v => v.id === channel),'Choose a channel.',403);
    if (action === 'start') return client.safe(client.start(platform,channel,origin));
    const row = client.account(platform,channel);
    check(row?.sealed && row.account === input.account,'Check the account.',409);
    if (action === 'disconnect') {
      db.prepare('UPDATE oauth_accounts SET sealed=NULL,expires=NULL WHERE platform=? AND channel=?').run(platform,channel);
      db.prepare('DELETE FROM oauth_states WHERE platform=? AND channel=?').run(platform,channel);
      arms.delete(key(channel,platform,row.account));
      confirmations.clear();
      log(channel,platform,'Disconnected');
    } else {
      check(action === 'test','No such action.',404);
      await client.verified(platform,channel,row.account);
      log(channel,platform,'Account checked');
    }
    return {ok:true};
  }
  function approval(item) {
    const decision = events().find(e => e.seq === item.decision?.seq && e.item === item.id);
    return !item.blocked && packageReady(item) && !!decision && decision.packageHash === item.package.signature && !decision.revoked && decision.action === 'approve' && decision.hash === item.hash;
  }
  async function publish(action,input) {
    const { platform,channel,account } = input;
    const data = await decisions(true);
    const lane = data.verticals.find(v => v.id === channel);
    check(lane && supported(platform),'Choose a supported destination.',403);
    const connection = client.account(platform,channel);
    const connected = !!connection?.sealed && account === connection.account && client.matches(platform,channel,account);
    const arm = key(channel,platform,account);
    if (action === 'arm') {
      check(connected && platform !== 'tiktok' && input.phrase === 'ARM ' + lane.label,'Confirm the channel name.',403);
      arms.set(arm,now()+1800000);
      log(channel,platform,'Live posting enabled for 30 minutes');
      return { armedUntil:arms.get(arm) };
    }
    check(['check','confirm'].includes(action),'Unknown upload action.',404);
    const item = data.items.find(i => i.id === input.item && i.vertical === channel && i.kind === 'video');
    check(item && item.hash === input.hash,'The video or channel changed.',409);
    if (item.cut?.state==='cooking') check(false,item.needsVoice?'Record the final voice track first.':'Finish the package before uploading.',409);
    const checkCut = digest => check(!item.cut?.blocked && ![item.hash,item.master?.hash,digest]
      .some(h=>h && cuts?.blocked(item.id,h)), 'This cut was sent back. Wait for a new file.',409);
    checkCut();
    check(packageReady(item) && !item.blocked && item.cut?.state !== 'posted','Finish the package before uploading.',409);
    const live = input.mode === 'live', mode = live ? 'live' : 'draft';
    check(!['visibility','privacyStatus','published','video_state','unpublished_content_type','publish_now'].some(k=>Object.hasOwn(input,k)) &&
      (!input.mode || input.mode === mode),'Use the posting controls to choose visibility.',403);
    const armed = () => platform !== 'tiktok' && (arms.get(arm) || 0) > now();
    check(!live || armed(),'Live posting is off.',403);
    const {title,copy:caption,tags,categoryId,madeForKids,thumbnail:art} = item.post;
    check((input.title == null || input.title === title) && (input.caption == null || input.caption === caption) &&
      (!input.thumbnail || input.thumbnail === art?.hash),'Review the changed title, description or thumbnail.',409);
    check(title && title.length <= 100 && caption.length <= 5000 && !/[<>]/.test(title + caption),'Check the title and description.');
    const approved = approval(item);
    const confirm = action === 'confirm';
    let grant;
    if (confirm) {
      grant = confirmations.get(input.confirmToken);
      confirmations.delete(input.confirmToken);
      check(connected && approved && input.consent === true && grant?.expires > now(),'Check this video and account again.',403);
      check(!live || input.phrase === 'PUBLISH ' + lane.label,'Type the exact confirmation.',403);
    }
    const source = await media(item.hash);
    check(source?.file && source.type === 'video/mp4','Choose an MP4.',409);
    // Only the original paired with this exact review copy can replace it.
    const master = !input.exportName && item.master;
    check(!master ? input.masterHash == null : input.masterHash === master.hash, 'Check the upload original again.',409);
    check(item.master !== null, 'The upload original is unavailable.',409);
    const original = master ? await media(master.hash) : source;
    check(original?.type === 'video/mp4' && original.file, 'Choose an MP4.',409);
    const file = input.exportName ? await exported(item, input.exportName) : original.file;
    check(file,'Export this edit again before uploading.',409);
    const digest = await checksum(file);
    check(!input.exportName || digest === (item.master?.hash ?? item.hash),'Review the exported file as a new cut first.',409);
    if (master) check(digest === master.hash, 'The upload original changed. Review it again.',412);
    check((input.exportName || master ? await checksum(source.file) : digest) === item.hash,'That cut changed. Review it again.',412);
    let thumbnail = null;
    if (platform === 'youtube') {
      check(art && tags?.length && categoryId && typeof madeForKids === 'boolean','Check the upload details.',409);
      const image = art.poster ? await poster(item.hash,art.at) : await media(art.hash);
      check(image?.file && (await stat(image.file)).size <= 2097152,'Check the thumbnail size.',412);
      const bytes = await readFile(image.file);
      check(imageType(bytes) && imageType(bytes) === image.type && (art.poster || hash(bytes) === art.hash),'Check the thumbnail.',412);
      if (item.post.platform !== 'shorts') thumbnail = {bytes,type:image.type};
    }
    const id = key(platform,account,digest);
    const signature = key(channel,platform,account,item.id,item.hash,item.decision?.seq,digest,input.exportName,
      mode,item.package.signature,title,caption,tags,categoryId,madeForKids,thumbnail && hash(thumbnail.bytes));
    checkCut(digest);
    const prior = job(id);
    const unavailable = prior && prior.state !== 'failed';
    if (!confirm) {
      const reason = item.blocked || (!approved ? 'Mark the source cut ready first.' : !connected ? 'Connect the account first.' :
        unavailable ? (prior.state === 'outcome_unknown' ? waiting : 'This file has already been sent or is uploading.') : null);
      for (const [k,v] of confirmations) if (v.expires <= now()) confirmations.delete(k);
      const confirmToken = reason ? null : nonce();
      if (confirmToken) confirmations.set(confirmToken,{ signature, expires:now()+120000 });
      return client.safe({ reason, digest, mode, confirmToken, account:connection?.name, channel:lane.label, platform,
        visibility:live ? 'Public' : ({youtube:'Private',facebook:'Page draft',tiktok:'Creator inbox'})[platform] });
    }
    check(!unavailable && grant.signature === signature,'The video, settings or previous upload changed.',409);
    check(db.prepare(`INSERT INTO publish_jobs VALUES (?,?,?,?,?,'starting',?,NULL)
      ON CONFLICT(id) DO UPDATE SET state='starting',mode=excluded.mode,at=excluded.at WHERE state='failed'`)
      .run(id,channel,platform,digest,mode,now()).changes === 1,'Already uploading.',409);
    db.prepare('INSERT OR REPLACE INTO upload_packages VALUES (?,?)').run(id,item.package.signature);
    const snapshot = join(dir,'upload-' + nonce() + '.part');
    let uncertain = false;
    try {
      await copyFile(file,snapshot,constants.COPYFILE_EXCL);
      check(await checksum(snapshot) === digest && approval(item),'Review the changed file.',412);
      checkCut(digest);
      const fresh = (await decisions(true)).items.find(i=>i.id === item.id);
      check(fresh?.package?.signature === item.package.signature && approval(fresh) && fresh.decision.seq === item.decision.seq,'Check the latest approval.',409);
      const access = await client.verified(platform,channel,account);
      const verify = () => {
        checkCut(digest);
        const current = client.account(platform,channel);
        const latest = events().filter(e => e.item === item.id && ['approve','fix','hold'].includes(e.action)).at(-1);
        check(current?.sealed && current.account === account && latest?.seq === item.decision.seq && approval(item) && (!live || armed()),'Review the destination again.',409);
      };
      verify();
      const result = await uploadVideo({platform,account,access,file:snapshot,title,caption,tags,categoryId,madeForKids,mode,thumbnail,request:client.request,
        sending() {
          verify();
          check(db.prepare("UPDATE publish_jobs SET state='publishing' WHERE id=? AND state='starting'").run(id).changes === 1,'Already sent.',409);
          uncertain = true;
        } });
      client.safe(result);
      const state = result.thumbnailPending ? 'thumbnail_pending' : 'accepted';
      update(id,state,result.id);
      if (live) cuts?.record(item,'posted','Posted publicly','owner',now());
      log(channel,platform,live ? 'Public upload accepted' : 'Draft accepted');
      return { ...result,state };
    } catch(e) {
      update(id,uncertain ? 'outcome_unknown' : 'failed');
      log(channel,platform,uncertain ? 'Check the platform' : 'Upload stopped');
      if (uncertain) throw Object.assign(Error(waiting),{status:409,uncertain:true});
      check(false,'Upload stopped. Check the file and account.',e.status || 502);
    } finally { await rm(snapshot,{force:true}).catch(()=>{}); }
  }

  function targets(item) {
    return platforms.flatMap(platform=>{
      const row=client.account(platform,item.vertical);
      return row?.sealed && client.matches(platform,item.vertical,row.account) ? [{platform,account:row.account}] : [];
    });
  }
  async function draft(item,target) {
    check(approval(item),'Review this version again.',409);
    const input={...target,channel:item.vertical,item:item.id,hash:item.hash,masterHash:item.master?.hash,mode:'draft'};
    const id=key(target.platform,target.account,item.master?.hash ?? item.hash);
    const prior=job(id);
    // A matching MP4 with different approved copy is not proof that the new draft exists.
    if (prior && prior.state !== 'failed') return prior.mode === 'draft' && prior.channel === item.vertical &&
      db.prepare('SELECT signature FROM upload_packages WHERE id=?').get(id)?.signature===item.package.signature
      ? {id:prior.receipt,state:prior.state} : {state:'outcome_unknown'};
    const {confirmToken}=await publish('check',input);
    check(confirmToken,'Check the approval and connected account.',409);
    return publish('confirm',{...input,confirmToken,consent:true});
  }
  async function handle(path,method,input,origin) {
    if (method === 'GET' && path.join('/') === 'oauth/status') return status();
    check(method === 'POST','Use the posting controls.',405);
    if (path[0] === 'oauth' && path.length === 3) return connect(path[1],path[2],input,origin);
    if (path[0] === 'publish' && path.length === 2) return publish(path[1],input);
    check(false,'No such action.',404);
  }
  return { handle, targets, draft, safe:client.safe, close:()=>db.close(), async callback(platform,origin,state,code) {
    const { channel } = await client.finish(platform,origin,state,code);
    log(channel,platform,'Connected');
    return channel;
  } };
}
