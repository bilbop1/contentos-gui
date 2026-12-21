import { stamp, historyOf } from './cuts.mjs';
import { h, api, icon, ct, checklist } from './ui.mjs';
import { scopeUrl } from './channels.mjs';

const names = { youtube:'YouTube', facebook:'Facebook Page', tiktok:'TikTok' };
const modes = { youtube:'Unlisted or Private', facebook:'Unpublished draft', tiktok:'Creator inbox' };
const post = (path,data) => api(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
const local = () => window.location.hostname === '127.0.0.1';
const locked = '<p class="muted">Instagram and X uploads are off.</p>';
const label = p => !p.connected ? 'Not connected' : p.expires && p.expires < Date.now() ? 'Check connection' : p.name;
function signInNotice(root, channel) {
  const url = new URL(window.location.href);
  const reason = url.searchParams.get('oauth_error');
  if (!reason) return;
  const messages = {
    wrong_account: channel
      ? `That sign-in picked a different channel. Click Connect and choose the ${channel.label} channel.`
      : 'That sign-in picked a different channel. Click Connect and choose the right one.',
    account_conflict: 'That account doesn’t match the one saved here. Click Connect and choose another account.',
    expired: 'That sign-in link expired or was already used. Click Connect to start again.',
    cancelled: 'Sign-in stopped before the account connected. Click Connect to try again.',
    retry: 'We couldn’t verify that account. Click Connect to try again.',
  };
  const clear = () => {
    const current = new URL(window.location.href);
    current.searchParams.delete('oauth_error');
    window.history.replaceState(window.history.state,'',current);
    root.querySelector('.sign-in-notice')?.remove();
  };
  if (!Object.hasOwn(messages,reason)) return clear();
  root.insertAdjacentHTML('beforeend',`<div class="sign-in-notice" role="alert">
    <span>${h(messages[reason])}</span><button type="button" class="btn">Dismiss</button></div>`);
  root.querySelector('.sign-in-notice button').onclick = clear;
  return clear;
}

export async function accounts(root, scope) {
  root.className = 'account-view';
  root.innerHTML = '<h1>Accounts</h1>';
  try {
    const { channels } = await api('oauth/status');
    const list = channels.filter(c => !scope || c.id === scope);
    const dismiss = signInNotice(root,channels.find(c=>c.id === scope));
    root.insertAdjacentHTML('beforeend', `<p>${local() ? 'Connecting an account won’t post anything.' : 'Open the desk on the host computer to connect an account.'}</p>
      ${list.map(c => `<section><h2>${h(c.label)}</h2>${c.platforms.map(p => `<div class="account" data-provider="${p.platform}">
        <div><strong>${names[p.platform]}</strong><small>${modes[p.platform]}</small></div>
        <div>${h(label(p))}${p.connected ? `<small>${h(p.account)}${p.expires ? ' · Expires ' + h(ct(p.expires)) : ''}</small>` : ''}</div>
        <div class="account-actions">${p.connected ? '<button class="btn" data-auth="test">Check</button><button class="btn" data-auth="disconnect">Disconnect</button>' : ''}
          <button class="btn" data-auth="start" ${!p.configured || !local() ? 'disabled' : ''}>${!p.configured ? 'Setup needed' : p.connected ? 'Reconnect' : 'Connect'}</button>
        </div></div>`).join('')}
        <details><summary>Recent activity</summary>${c.history.map(r => `<p>${h(ct(r.at))} · ${names[r.platform]} · ${h(r.action)}</p>`).join('') || '<p>No changes yet.</p>'}</details>
      </section>`).join('') || '<p>No channels yet.</p>'}${locked}<p role="status"></p>`);
    for (const [n,section] of [...root.querySelectorAll('section')].entries()) {
      section.onclick = async e => {
        const button = e.target.closest('[data-auth]');
        if (!button || !local()) return;
        const action = button.dataset.auth, c = list[n];
        const p = c.platforms.find(a => a.platform === button.closest('[data-provider]').dataset.provider);
        if (action === 'disconnect' && !window.confirm('Disconnect ' + p.name + ' from ' + c.label + ' on this desk?')) return;
        dismiss?.();
        button.disabled = true;
        try {
          const out = await post('oauth/' + p.platform + '/' + action,{channel:c.id,account:p.account});
          if (action === 'start') window.location.assign(out.url);
          else await accounts(root,scope);
        } catch(err) { root.querySelector('[role=status]').textContent = err.message; }
        finally { button.disabled = false; }
      };
    }
  } catch { root.insertAdjacentHTML('beforeend','<p>Couldn’t read the connected accounts.</p>'); }
}

// The dialog belongs to the current cut. Removing the panel or dismissing the
// dialog discards the chain, even if a step response is still in flight.
export function publicDialog(root, {title, account, challenge, advance, send, fail}) {
  const dialog = root.ownerDocument.createElement('dialog');
  dialog.className = 'public-confirm';
  dialog.setAttribute('aria-label','Publish Public');
  dialog.innerHTML = `<strong>PUBLIC — EVERYONE CAN SEE THIS</strong>
    <h2>${h(title)}</h2><p>${h(account)}</p>
    <button type="button" class="btn" autofocus>Cancel</button>
    <button type="button" class="btn" data-step>Confirm 1 of 3</button>`;
  root.append(dialog);
  const cancel = dialog.querySelector('[autofocus]'), next = dialog.querySelector('[data-step]');
  const dismiss = () => {
    if (dialog.open) dialog.close?.();
    dialog.remove();
  };
  cancel.onclick = dismiss;
  dialog.oncancel = dialog.onclose = dismiss;
  dialog.onclick = e => { if (e.target === dialog) dismiss(); };
  let step = 0;
  next.onclick = async e => {
    if (!dialog.isConnected || next.disabled || e.detail > 1) return;
    next.disabled = true;
    cancel.focus();
    try {
      const grant = await advance({step:++step,challenge});
      if (!dialog.isConnected || !dialog.open) return;
      if (step === 3) {
        if (!grant.confirmToken) throw Error('Start the confirmation again.');
        dismiss();
        return await send(grant.confirmToken);
      }
      challenge = grant.challenge;
      next.textContent = step === 1 ? 'Confirm 2 of 3' : 'Final confirm 3 of 3 · Publish Public';
      next.disabled = false;
    } catch (err) {
      if (dialog.isConnected) { dismiss(); fail(err); }
    }
  };
  dialog.showModal();
  cancel.focus();
}

const day = new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',month:'short',day:'numeric',year:'numeric'});
const when = at => day.format(at) + ' · ' + ct(at);
const pill = (message,tone='quiet',detail='') =>
  `<div class="upload-state" data-tone="${tone}"><strong>${h(message)}</strong>${detail}</div>`;
const draftName = (platform, privacy) => platform === 'youtube' ?
  (privacy === 'unlisted' ? 'Unlisted' : 'Private') : platform === 'facebook' ? 'Unpublished' : 'Creator inbox';

function receipt(row) {
  const live = row.mode === 'live', name = draftName(row.platform,row.mode);
  const details = `<small>${h(names[row.platform])} · ${h(when(row.at))}</small>`;
  if (row.state === 'failed') return pill('Upload stopped','warn',details);
  if (['starting','publishing'].includes(row.state))
    return pill(live ? 'Publishing (Public)…' : 'Uploading draft ('+name+')…',live?'warn':'active',details);
  if (!['accepted','thumbnail_pending'].includes(row.state)) return pill('Upload unconfirmed. Check the platform before retrying.','warn',details);
  const link = row.platform === 'youtube' && /^[\w-]+$/.test(row.receipt || '') ?
    `<a href="https://studio.youtube.com/video/${row.receipt}/edit" target="_blank" rel="noopener">Open in YouTube Studio</a>` : '';
  return pill(live ? 'Published (Public)' : 'Draft saved ('+name+')',live?'warn':'ok',details+link+
    (row.state === 'thumbnail_pending' ? '<small>Add the thumbnail in Studio.</small>' : ''));
}

function statusFor(item, rows) {
  const scheduled = item.drafts?.find(d=>d.state==='scheduled');
  const schedule = scheduled ? pill('Scheduled','active','<small>'+when(scheduled.slot)+'</small>'+
    (scheduled.slot>Date.now()+60000 ? '<button class="btn" data-cancel>Cancel schedule</button>' : '<small>Check Facebook for the current status.</small>')) : '';
  const pending = (item.drafts || []).filter(d=>!rows.some(r=>r.platform===d.platform) &&
    ['saving','saved','thumbnail','check','posted','failed'].includes(d.state)).map(d=>pill(d.label)).join('');
  return schedule + rows.map(receipt).join('') + pending ||
    (item.cut?.state==='posted' ? pill('Marked as posted. Check the platform for visibility.','warn') :
      pill('Not uploaded yet — 0 drafts or posts sent for this cut'));
}

function draftDialog(root, item, checked, send, cancel) {
  const dialog = root.ownerDocument.createElement('dialog');
  dialog.className = 'public-confirm';
  dialog.setAttribute('aria-label','Confirm draft');
  dialog.innerHTML = `<h2>${h(checked.title)}</h2><p>YouTube · ${h(checked.account || checked.channel)}</p>
    <p>This video still has unfinished checks:</p>${checklist(item)}
    <p>It will upload as <b>${h(checked.visibility)}</b> (not public, no subscriber notifications).</p>
    <button class="btn" autofocus>Cancel</button>
    <button class="btn" data-confirm-draft>Post ${h(checked.visibility)} draft</button>`;
  root.append(dialog);
  const back = dialog.querySelector('[autofocus]');
  back.onclick = dialog.oncancel = dialog.onclose = () => {
    if (!dialog.isConnected) return;
    dialog.remove();
    cancel();
  };
  dialog.querySelector('[data-confirm-draft]').onclick = e => {
    if (!dialog.isConnected || !dialog.open || e.detail > 1) return;
    dialog.remove();
    send(checked.confirmToken);
  };
  dialog.showModal();
  back.focus();
}

export async function publishPanel(root, item, s) {
  const request = root.currentRequest = Symbol();
  root.oninput = null;
  if (!item) {root.textContent = 'Add this clip to a channel before uploading.';return;}
  const q = css => root.querySelector(css);
  const accountUrl = scopeUrl(item.vertical)+'#/channels';
  const missing = checklist(item);
  const blocked = item.cut?.blocked || missing || !item.package?.ready || item.cut?.state==='posted';
  const reason = missing ? '<strong>Unfinished checks</strong>'+missing :
    blocked && item.cut?.state!=='posted' ? '<p>Finish the upload details first.</p>' : '';
  root.innerHTML = `<div data-status role="status">Checking upload history…</div>
    <div data-info>${stamp(item)}${reason}${historyOf(item)}</div>
    ${item.cut?.blocked && item.cut.state!=='cooking' ? '<button class="btn" data-check disabled>Post draft (Unlisted)</button>':''}`;
  const current = () => root.currentRequest === request && root.isConnected;
  try {
    const c = (await api('oauth/status')).channels.find(x=>x.id === item.vertical);
    if (!current()) return;
    if (!c) throw Error();
    const rows = c.uploads.filter(r=>r.media === (item.master?.hash ?? item.hash));
    const banner = q('[data-status]');
    const render = () => { banner.innerHTML = statusFor(item,rows); };
    render();
    banner.onclick = async e => {
      if (!e.target.matches('[data-cancel]')) return;
      e.target.disabled = true;
      try {
        await post('drafts/cancel',{item:item.id,seq:item.decision.seq});
        banner.textContent = 'Schedule cancelled';
        await s.syncCuts?.();
      } catch(err) { banner.textContent = err.message; }
    };
    const packet = item.post || {};
    const saved = root.draft?.signature === item.package?.signature && root.draft?.hash === item.hash &&
      root.draft?.id === item.id ? root.draft : (root.draft={signature:item.package?.signature,hash:item.hash,id:item.id});
    const approved = item.decision?.action === 'approve';
    const canApprove = local() && !blocked && !item.decision && !!item.cut;
    q('[data-check]')?.remove();
    q('[data-info]').insertAdjacentHTML('beforebegin',`<h2>${h(c.label)}</h2>
      <label>Destination<select name="platform">${c.platforms.map(p=>`<option value="${h(p.platform)}">${names[p.platform]}</option>`).join('')}</select></label>
      <div data-target></div><a class="btn" data-accounts href="${h(accountUrl)}">Connect in Accounts ${icon('right')}</a>
      <div data-privacy><label>Draft visibility<select name="privacy"><option value="unlisted">Unlisted</option><option value="private">Private</option></select></label>
      <small>Unlisted: only people with the link can see it. Private: only you can see it. Neither goes public.</small></div>`);
    root.insertAdjacentHTML('beforeend',`
      <div data-readiness></div>
      ${canApprove ? '<button class="btn" data-approve>Approve this cut without sending</button>' : ''}
      <button class="btn primary" data-check disabled>Post draft (Unlisted)</button>
      <button class="btn" data-override hidden disabled></button>
      <div data-result role="status"></div>
      <details data-public hidden><summary>Public posting</summary>
        <p>Everyone will be able to see this upload. Requires three confirmations.</p>
        <button class="btn" data-live>Make Public...</button>
      </details>
      <a data-preview href="${h(item.master?.stream || item.stream)}" target="_blank" rel="noopener">Review this file ${icon('right')}</a>
      <div data-fields><label>Title<input ${item.package ? 'readonly' : ''} maxlength="100" name="title" value="${h(saved.title ?? (packet.title || item.title))}"></label>
      <label>Description<textarea ${item.package ? 'readonly' : ''} maxlength="5000" name="caption" rows="2">${h(saved.caption ?? packet.copy)}</textarea></label>
      ${packet.comment ? `<details><summary>Pinned comment</summary><p>${h(packet.comment)}</p></details>` : ''}</div>
      ${packet.thumbnail?.url ? `<img class="pack-thumb" alt="Upload thumbnail" src="${h(packet.thumbnail.url)}">` : ''}
      ${packet.tags?.length ? `<p>${h(packet.tags.join(', '))}</p>` : ''}${locked}`);
    root.oninput = e => {
      if (['title','caption'].includes(e.target.name)) saved[e.target.name] = e.target.value;
    };
    const platform = q('[name=platform]'), privacy = q('[name=privacy]');
    if (saved.platform) platform.value = saved.platform;
    privacy.value = saved.privacy || 'unlisted';
    const target = () => c.platforms.find(p=>p.platform===platform.value);
    const draft = q('[data-check]'), danger = q('[data-live]'), result = q('[data-result]');
    const anyway = q('[data-override]');
    const incomplete = item.kind === 'video' && !['hold','fail'].includes(item.post?.rights?.tone) && item.package?.signature && item.master !== null &&
      !item.cut?.rejected && !['posted','rejected'].includes(item.cut?.state) &&
      (item.package.ready === false || ['working','fixing','queued','awaiting_pickup','paused','done'].includes(item.cut?.state));
    let busy = false;
    function reset() {
      const p = target();
      const prior = item.drafts?.some(d=>d.platform===p.platform && ['saving','saved','thumbnail','check','posted'].includes(d.state)) ||
        rows.some(r=>r.platform===p.platform && r.state!=='failed');
      const unavailable = blocked || !approved || !p.connected || !local() || prior || busy;
      platform.disabled = privacy.disabled = busy;
      draft.disabled = danger.disabled = !!unavailable;
      draft.textContent = 'Post draft ('+draftName(p.platform,privacy.value)+')';
      anyway.hidden = !incomplete || p.platform !== 'youtube' || prior;
      anyway.disabled = anyway.hidden || !p.connected || !local() || busy || !(item.master || item).stream;
      anyway.textContent = 'Post '+draftName(p.platform,privacy.value)+' draft anyway';
      q('[data-privacy]').hidden = p.platform !== 'youtube';
      q('[data-fields]').hidden = p.platform === 'tiktok';
      q('[data-public]').hidden = !!unavailable || p.platform === 'tiktok';
      q('[data-public]').open = false;
      q('[data-accounts]').hidden = p.connected;
      if (canApprove) q('[data-approve]').hidden = !p.connected || prior;
      q('[data-target]').textContent = label(p) + (p.connected ? ' · '+p.account : '');
      q('[data-readiness]').textContent = !local() ? 'Upload from the host computer.' :
        !p.connected ? 'Connect the account to upload here.' :
        prior ? 'This file already has an upload record for this destination.' :
        blocked ? '' : !approved ? (canApprove ? 'Review the file and approve it here before choosing how to send it.' : 'Check the decision in Watch & decide first.') : '';
      saved.platform = platform.value;
      saved.privacy = privacy.value;
    }
    platform.onchange = privacy.onchange = () => {
      q('dialog')?.remove();
      result.textContent='';
      reset();
    };
    reset();
    if (canApprove) q('[data-approve]').onclick = async e => {
      e.target.disabled = true;
      try {
        await api('inbox/'+encodeURIComponent(item.id)+'/approve-only',{method:'POST',
          headers:{'Content-Type':'application/json','If-Match':String(item.rev ?? 0)},
          body:JSON.stringify({action:'approve',hash:item.hash,packageHash:item.package.signature})});
        await s.syncCuts();
      } catch(err) {result.textContent=err.message; e.target.disabled=false;}
    };
    async function upload(live, override=false) {
      if (busy || !current() || (override ? anyway : live ? danger : draft).disabled) return;
      const p = target();
      const payload = {channel:c.id,platform:p.platform,account:p.account,item:item.id,hash:item.hash,masterHash:item.master?.hash,
        title:q('[name=title]').value,caption:q('[name=caption]').value,mode:live?'live':'draft',
        ...(override ? {overrideIncomplete:true,visibility:privacy.value,sha256:item.hash,
          packageSignature:item.package.signature,missing:item.package.missing,cutSeq:item.cut?.seq} :
          {draftPrivacy:!live && p.platform==='youtube' ? privacy.value : undefined})};
      const progress = live ? 'Publishing (Public)…' : 'Uploading draft ('+draftName(p.platform,privacy.value)+')…';
      busy = true;
      reset();
      result.textContent='Checking this file…';
      const fail = err => { if (current()) {busy=false;reset();result.textContent=err.message;} };
      async function send(confirmToken) {
        if (!current()) return;
        if (!confirmToken) return fail(Error('Check this upload again.'));
        busy=true;
        reset();
        result.textContent='';
        banner.innerHTML=pill(progress,live?'warn':'active');
        try {
          const out = await post(override?'publish':'publish/confirm',{...payload,consent:true,confirmToken});
          if (!current()) return;
          rows.unshift({platform:p.platform,state:out.state,at:out.at,receipt:out.id,mode:live?'live':payload.visibility || payload.draftPrivacy || 'draft'});
          render();
          busy=false;
          reset();
        } catch(err) {
          if (!current()) return;
          try {
            const updated=(await api('oauth/status')).channels.find(x=>x.id===c.id);
            if (!current()) return;
            rows.splice(0,rows.length,...updated.uploads.filter(r=>r.media===(item.master?.hash ?? item.hash)));
            if (rows.some(r=>r.platform===p.platform) || err.status<500) render();
            else banner.innerHTML=pill('Upload unconfirmed. Check the platform before retrying.','warn');
          } catch { banner.innerHTML=pill('Upload unconfirmed. Check the platform before retrying.','warn'); }
          fail(err);
        }
      }
      try {
        const checked = await post('publish/check',payload);
        if (!current()) return;
        if (checked.reason) throw Error(checked.reason);
        if (override) {
          result.textContent='';
          return draftDialog(root,item,checked,send,()=>{busy=false;reset();});
        }
        if (!live) return await send(checked.confirmToken);
        result.textContent='';
        busy=false;
        reset();
        publicDialog(root,{title:checked.title,account:[checked.channel,names[p.platform],checked.account,p.account].join(' · '),
          challenge:checked.challenge,advance:data=>post('publish/step',{...payload,...data}),send,fail});
      } catch(err) { fail(err); }
    }
    draft.onclick=()=>upload(false);
    anyway.onclick=()=>upload(false,true);
    danger.onclick=()=>upload(true);
  } catch {
    if (current()) root.innerHTML = `<p>Couldn’t check uploads. Nothing sent from this screen.</p><a class="btn" href="${h(accountUrl)}">Open Accounts</a>`;
  }
}
