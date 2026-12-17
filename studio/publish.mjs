import { stamp, historyOf } from './cuts.mjs';
import { h, api, icon, ct } from './ui.mjs';
import { scopeUrl } from './channels.mjs';

const names = { youtube:'YouTube', facebook:'Facebook Page', tiktok:'TikTok' };
const modes = { youtube:'Private video', facebook:'Unpublished draft', tiktok:'Creator inbox' };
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

export async function publishPanel(root, item, s, thumb) {
  if (!item) {root.textContent = 'Add this clip to a channel before uploading.';return;}
  const request = root.currentRequest = Symbol();
  if (item.cut?.blocked && item.cut.state !== 'cooking') {
    root.oninput = null;
    root.innerHTML = `<div class="cut-alert" data-cut="${item.cut.state}">${stamp(item)}
      <h2>Waiting for a fix</h2><p>${h(item.cut.reason)}</p>
      <p>${h(item.blocked)}</p>
      <button class="btn" data-check disabled>Upload blocked</button></div>${historyOf(item)}`;
    return;
  }
  if (!root.draft || root.draft.hash !== item.hash || root.draft.id !== item.id || root.draft.signature !== item.package?.signature) root.draft = { hash:item.hash, id:item.id, signature:item.package?.signature };
  const saved = root.draft;
  const packet = item.post?.title && ['youtube','shorts'].includes(item.post.platform) ? item.post : null;
  const original = item.master ? (item.master.width === 3840 ? '4K original' : 'Upload original') : 'Original cut';
  const clip = s.exportChoice;
  root.oninput = null;
  root.innerHTML = '<p>Checking accounts…</p>';
  const q = css => root.querySelector(css);
  try {
    const c = (await api('oauth/status')).channels.find(x=>x.id === item.vertical);
    if (root.currentRequest !== request) return;
    if (!c) throw Error();
    root.innerHTML = `<small>Upload to</small><h2>${h(c.label)}</h2>
      ${item.package?.missing?.length ? '<strong>'+h(item.status.label)+'</strong><ul>'+item.package.missing.map(t=>'<li>'+h(t)+'</li>').join('')+'</ul>' : ''}
      ${(item.drafts||[]).map(d=>'<p>'+h(d.label)+'</p>').join('')}
      <label>Destination<select name="platform">${c.platforms.map(p=> `<option value="${p.platform}">${names[p.platform]} · ${modes[p.platform]}</option>`).join('')}</select></label>
      <div data-target></div><a href="${scopeUrl(item.vertical)}#/channels">Manage accounts ${icon('right')}</a>
      <label>File<select name="video"><option value="">${original}</option>${s.view.exports.map(x=>`<option ${s.exportChoice === x.name ? 'selected' : ''}>${h(x.name)}</option>`).join('')}</select></label>
      <a data-preview target="_blank" rel="noopener">Review this file ${icon('right')}</a>
      <div data-fields><label>Title<input maxlength="100" name="title" value="${h(packet?.title || item.title)}"></label>
      <label>Description<textarea name="caption" rows="2" maxlength="5000">${h(packet?.copy || '')}</textarea></label>
      ${packet?.comment ? `<details><summary>Pinned comment</summary><p>${h(packet.comment)}</p></details>` : ''}</div>
      <label data-thumb><input type="checkbox"> Use the selected thumbnail</label>
      ${packet?.thumbnail?.url ? `<img class="pack-thumb" alt="Upload thumbnail" src="${h(packet.thumbnail.url)}">` : ''}
      ${packet?.tags?.length ? `<p>${h(packet.tags.join(', '))}</p>` : ''}
      <small>Finish end screens and cards in Studio. For Shorts, choose the cover in the YouTube app.</small>
      <p data-readiness></p>
      <details data-live><summary>Public posting</summary><label>Type ARM ${h(c.label)}<input name="arm" autocomplete="off"></label>
        <button class="btn" data-arm>Enable for 30 minutes</button><label><input type="checkbox" name="live"> Make this upload public</label></details>
      <button class="btn primary" data-check>Check before uploading</button>
      <div data-result role="status"></div>${locked}`;
    const field = n => q('[name=' + n + ']');
    for (const key of ['title','caption','platform','video']) {
      if (saved[key] == null || (key === 'video' && clip !== saved.choice)) continue;
      const el = field(key);
      if (el.tagName === 'SELECT' && !Array.from(el.options).some(o=>o.value===saved[key])) continue;
      el.value = saved[key];
    }
    if (item.package) {
      field('title').readOnly=field('caption').readOnly=true;
      field('video').value='';
      field('video').disabled=true;
    }
    saved.choice = clip;
    saved.video = field('video').value;
    const current = () => c.platforms.find(p=>p.platform === field('platform').value);
    const target = () => ({ channel:c.id,platform:current().platform,account:current().account });
    const result = q('[data-result]');
    let serial = 0;
    function reset() {
      serial++;
      const p = current(), clip = s.view.exports.find(x=>x.name === field('video').value);
      q('[data-preview]').href = clip?.url || item.master?.stream || item.stream;
      q('[data-target]').textContent = label(p) + (p.connected ? ' · ' + p.account : '');
      q('[data-thumb]').hidden = !!item.package || !thumb || p.platform !== 'youtube';
      q('[data-fields]').hidden = p.platform === 'tiktok';
      q('[data-live]').hidden = p.platform === 'tiktok' || !local();
      q('[data-arm]').disabled = !p.connected;
      field('live').disabled = !p.connected || !(p.armedUntil > Date.now()) || p.platform === 'tiktok';
      if (field('live').disabled) field('live').checked = false;
      q('[data-readiness]').textContent = !local() ? 'Upload from the host computer.' : item.blocked ||
        (item.decision?.action !== 'approve' ? 'Mark the cut ready in Watch & decide first.' : 'The source cut is marked ready.');
      q('[data-check]').disabled = !local() || !!item.blocked;
      result.replaceChildren();
    }
    root.oninput = e => {
      if (['title','caption','platform','video'].includes(e.target.name)) saved[e.target.name] = e.target.value;
      if (!result.contains(e.target)) reset();
    };
    field('platform').onchange = () => {field('live').checked = false; reset();};
    reset();
    q('[data-arm]').onclick = async () => {
      const p = current();
      try { const r = await post('publish/arm',{...target(),phrase:field('arm').value}); p.armedUntil = r.armedUntil; reset(); result.textContent = 'Public upload is available. Choose it explicitly.'; }
      catch(e) {result.textContent = e.message;}
    };
    q('[data-check]').onclick = async () => {
      const version = ++serial;
      const payload = { ...target(),hash:item.hash,item:item.id,title:field('title').value,caption:field('caption').value,
        masterHash:field('video').value ? undefined : item.master?.hash,
        exportName:field('video').value, mode:field('live').checked ? 'live' : 'draft',
        thumbnail:!q('[data-thumb]').hidden && q('[data-thumb] input').checked ? thumb.hash : null };
      result.textContent = 'Checking the file…';
      try {
        const r = await post('publish/check',payload);
        if (version !== serial || root.currentRequest !== request) return;
        result.innerHTML = `<strong>${h(r.visibility)} · ${h(r.account || r.channel)}</strong><small>File ${h(r.digest.slice(0,12))}</small>
          ${r.reason ? `<p>${h(r.reason)}</p>` : `<label><input type="checkbox" name="consent"> I reviewed this file and approve sending it to ${h(r.account)}.</label>
          ${r.mode === 'live' ? `<label>Type PUBLISH ${h(c.label)}<input name="phrase" autocomplete="off"></label>` : ''}
          <button class="btn primary" data-confirm>${r.mode === 'live' ? 'Post publicly' : 'Send ' + modes[r.platform].toLowerCase()}</button>`}`;
        result.scrollIntoView?.({block:'nearest'});
        if (r.reason) return;
        q('[data-confirm]').onclick = async () => {
          if (!field('consent').checked) return field('consent').focus();
          const phrase = field('phrase')?.value;
          result.textContent = 'Uploading…';
          try {
            const saved = await post('publish/confirm',{...payload,consent:true,confirmToken:r.confirmToken,phrase});
            if (version === serial) result.textContent = saved.thumbnailPending ? 'Video accepted. Add the thumbnail on YouTube.' : 'Accepted by ' + names[r.platform] + ' · ' + saved.id;
          } catch(e) { if (version === serial) result.textContent = e.message; }
        };
      } catch(e) { if (version === serial) result.textContent = e.message; }
    };
  } catch { if (root.currentRequest === request) root.textContent = 'Couldn’t check the account. Nothing sent.'; }
}
