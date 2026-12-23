import { packageReady } from './video-proof.mjs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { requireValue as check } from './model.mjs';

const names = {youtube:'YouTube',facebook:'Facebook',tiktok:'TikTok',page:'Facebook'};
export function drafts({dir,decisions,videos,meta,now=Date.now}) {
  const db = new DatabaseSync(join(dir,'connectors.sqlite'));
  db.exec(`PRAGMA busy_timeout=2000;
    CREATE TABLE IF NOT EXISTS approval_drafts(seq INTEGER, platform TEXT, account TEXT, state TEXT, receipt TEXT, slot INTEGER,
      PRIMARY KEY(seq,platform));
    CREATE TABLE IF NOT EXISTS approval_consent(seq INTEGER PRIMARY KEY, at INTEGER NOT NULL);
    UPDATE approval_drafts SET state='check' WHERE state='saving';`);
  const rows = db.prepare('SELECT * FROM approval_drafts WHERE seq=?');
  const write = db.prepare('INSERT OR REPLACE INTO approval_drafts VALUES (?,?,?,?,?,?)');
  const consent = db.prepare('INSERT OR IGNORE INTO approval_consent VALUES (?,?)');
  const consented = db.prepare('SELECT 1 FROM approval_consent WHERE seq=?');
  const passed = db.prepare("SELECT count(*) AS n FROM approval_drafts WHERE state='scheduled' AND slot<=?");
  let version = 0;
  function save(seq,target,state,id=null,slot=null) {
    write.run(seq,target.platform,target.account,state,id,slot);
    version++;
  }
  function describe(item) {
    if (item.decision?.action !== 'approve' || !packageReady(item)) return;
    const results = rows.all(item.decision.seq);
    // A manual upload can finish outside the approval queue. Show its receipt
    // here too, so Undo and Retry cannot overrule an in-flight or completed send.
    if (item.kind==='video') {
      const jobs = db.prepare(`SELECT platform,state,mode,receipt FROM publish_jobs JOIN upload_packages USING(id)
        WHERE channel=? AND media=? AND signature=? AND state!='failed'`)
        .all(item.vertical,item.master?.hash ?? item.hash,item.package.signature);
      for (const job of jobs) {
        const state = ['starting','publishing'].includes(job.state) ? 'saving' : job.state==='outcome_unknown' ? 'check' :
          job.mode==='live' ? 'posted' : job.state==='thumbnail_pending' ? 'thumbnail' : 'saved';
        const entry = results.find(r=>r.platform===job.platform);
        if (entry) Object.assign(entry,job,{state});
        else results.push({...job,state});
      }
      if (!results.length && videos.targets(item).length) return [{state:'waiting',label:'Approved · choose a draft in Publish',retry:true}];
    } else if (item.post?.platform==='facebook' && !results.some(r=>r.state==='saving')) {
      const manual = db.prepare(`SELECT state FROM meta_publish WHERE item=? AND hash=? AND scheduled IS NULL AND state!='draft'`).get(item.id,item.hash);
      if (manual) return [manual.state==='published' ? {platform:'page',state:'posted',label:'Published (Public) on Facebook'} :
        {platform:'page',state:'check',label:'Check the post on Facebook'}];
    }
    if (!results.length) return [{state:'waiting',label:'Draft waiting · connect account',retry:true}];
    return results.map(({platform,state,receipt,slot,account,mode})=>{
      const comment=state==='scheduled' ? meta.commentStatus(account,receipt,slot) : undefined;
      // Once the reserved time has passed the post is no longer waiting. A first comment that is
      // still waiting means Facebook has not shown the post yet, so that one stays "scheduled".
      const out=state==='scheduled' && Number.isFinite(slot) && slot<=now() && comment!=='pending_due' &&
        meta.publishState?.(account,receipt,slot)==='published';
      if (out) state='posted';
      let label = ({saving:'Saving draft…',failed:'Draft failed',check:'Check '+names[platform]+' before retrying',
        saved:'Draft saved on '+names[platform],thumbnail:'Draft saved · add the thumbnail in Studio',
        locked:'Approved · choose drafts or scheduling in Accounts',scheduled:'Scheduled on Facebook',posted:out ? 'Published on Facebook' : 'Published (Public) on '+names[platform],
        credit:'Approved · add the photo credit before scheduling',cancelled:'Schedule cancelled'})[state];
      if (state==='saved' && platform==='youtube') label='Draft saved ('+(mode==='unlisted'?'Unlisted':'Private')+') on YouTube';
      if(comment==='failed' || comment==='uncertain') label='Check the first comment on Facebook';
      if(comment==='posted') label='Posted on Facebook with the first comment';
      const link = platform==='youtube' && ['saved','thumbnail'].includes(state) && /^[\w-]+$/.test(receipt || '')
        ? 'https://studio.youtube.com/video/'+receipt+'/edit' : undefined;
      return {platform,state,label,link,slot,comment,retry:['locked','failed'].includes(state)};
    });
  }
  async function run(item,target,seq) {
    try {
      const fresh = (await decisions(true)).items.find(x=>x.id===item.id);
      check(fresh?.decision?.seq===seq && fresh.decision.action==='approve' && packageReady(fresh) && fresh.package.signature===item.package.signature &&
        !fresh.blocked && fresh.hash===item.hash,'Review the changed post.',409);
      if (target.platform==='page') {
        check(fresh.plan===item.plan,'Review the Facebook setting again.',409);
        const out = await meta.afterApproval(fresh,target);
        save(seq,target,out.state,out.id,out.slot);
      } else {
        const out = await videos.draft(fresh,target);
        save(seq,target,out.state==='accepted'?'saved':out.state==='thumbnail_pending'?'thumbnail':'check',out.id);
      }
    } catch(e) { save(seq,target,e.uncertain?'check':'failed'); }
  }
  function start(item,seq,retry=false,only=null) {
    check(packageReady(item) && !item.blocked,'Review this version again.',409);
    const targets = (item.kind==='video' ? videos.targets(item) : meta.targets(item)).filter(t=>!only || t.platform===only);
    // An ordinary approval covers accounts connected later. Approve-only never gets here, and a
    // draft chosen by hand covers only the accounts connected at that moment.
    if (!retry && !only) consent.run(seq,now());
    version++;
    const old = rows.all(seq);
    const jobs = [];
    for (const target of targets) {
      const found = old.find(r=>r.platform===target.platform);
      if (found && (!retry || !['failed','locked'].includes(found.state) || found.account!==target.account)) continue;
      save(seq,target,'saving');
      jobs.push(target);
    }
    if (!jobs.length && retry) check(false,'Connect the matching account or check the previous upload.',409);
    // Only an explicit approval or retry starts work. Never replay decisions on a poll or restart.
    if (jobs.length) pending = pending.then(async()=>{
      for (const target of jobs) await run(item,target,seq);
    }).catch(()=>{ /* interrupted writes remain visibly unconfirmed */ });
  }
  let pending = Promise.resolve();
  // Connecting an account is the owner's own action. Videos approved for drafts while that account
  // was missing get their non-public draft now. Approve-only and posted videos are left alone.
  // Nothing here can post publicly, and a destination that already has a receipt for this approval
  // is never sent twice.
  async function connected(channel,platform) {
    const started = [];
    for (const item of (await decisions(true)).items) {
      if (item.kind!=='video' || item.vertical!==channel || item.archived || item.blocked ||
        item.cut?.state==='posted' || item.decision?.action!=='approve' || !packageReady(item)) continue;
      const seq = item.decision.seq;
      if (!consented.get(seq)) continue;
      if (rows.all(seq).some(r=>r.platform===platform)) continue;
      try { start(item,seq,false,platform); } catch { continue; }
      if (rows.all(seq).some(r=>r.platform===platform)) started.push(item.id);
    }
    return started;
  }
  async function action(input,action) {
    const item = (await decisions(true)).items.find(i=>i.id===input.item);
    check(item?.decision?.action==='approve' && item.decision.seq===input.seq,'Check this approval again.',409);
    if (action==='cancel') {
      const row=rows.get(input.seq);
      check(row?.platform==='page' && row.state==='scheduled','Check this scheduled post.',409);
      await meta.cancel(row);
      save(input.seq,row,'cancelled');
    } else {
      check(input.plan===item.plan && packageReady(item) && !item.blocked && item.package.signature===input.packageHash,'Review this version again.',409);
      start(item,input.seq,true);
    }
    return {ok:true};
  }
  return {describe,start,action,connected,version:()=>[version,videos.revision(),passed.get(now()).n],close:()=>pending.finally(()=>db.close())};
}
