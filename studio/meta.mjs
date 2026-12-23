import { publicDialog } from './publish.mjs';
import { h, icon, ct } from './ui.mjs';

// Connect Facebook Page drawer. It opens only from the command palette. Typed values stay in
// this closure, travel once in the connect request and are never read back from the server.
const GUIDE = 'https://developers.facebook.com/apps/';
const EXPLORER = 'https://developers.facebook.com/tools/explorer/';
async function call(action, body) {
  const res = await fetch(
    '/api/connectors/meta/' + action,
    body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
  );
  return { ok: res.ok, status: res.status, data: await res.json().catch(() => ({})) };
}
const link = (href, label) => `<a href="${href}" target="_blank" rel="noopener noreferrer">${h(label)}</a>`;

export function metaPanel({ panel, layer, items, toast }) {
  const typed = {};
  let st = null,
    pages = null,
    busy = null,
    runs = null,
    health = null;

  const row = (label, value) => `<div class="mg-row"><span class="mg-k">${h(label)}</span><span class="mg-v">${value}</span></div>`;
  const field = (name, label, type, hint) =>
    `<label class="mg-field"><span>${h(label)}</span><input class="mg-in" data-mg="${name}" type="${type}" autocomplete="off" spellcheck="false" placeholder="${h(hint)}"></label>`;

  function disconnected() {
    return `
      <ol class="mg-steps">
        <li>Open ${link(GUIDE, 'developers.facebook.com')} and create an app for your own Page. No public App Review is needed.</li>
        <li>In the ${link(EXPLORER, 'Graph API Explorer')} choose that app, tick the four Page permissions and generate a user access token.</li>
        <li>Paste the three values here. They get swapped once for a Page login that's locked to this PC and never shown again.</li>
        <li>Before the first real post, switch the app to Live in its dashboard. Posts from an app in Development mode are visible only to you.</li>
      </ol>
      <div class="mg-form">
        ${field('appId', 'App ID', 'text', 'Digits from the app dashboard')}
        ${field('appSecret', 'App Secret', 'password', 'App settings, then Basic')}
        ${field('userToken', 'User access token', 'password', 'From the Graph API Explorer')}
        ${
          pages
            ? `<div class="mg-pages"><p class="muted">Choose the Page to connect</p>${pages
                .map((p) => `<button type="button" class="btn" data-mg-act="connect" data-page="${h(p.id)}">${h(p.name)}</button>`)
                .join('')}</div>`
            : `<button type="button" class="btn primary" data-mg-act="connect" ${busy ? 'disabled' : ''}>${icon('share')}${busy === 'connect' ? 'Connecting…' : 'Connect Page'}</button>`
        }
      </div>`;
  }
  function connected() {
    const c = st.credential;
    const state = health ? (health.ok ? 'Healthy' : 'Failed its check') : c.valid === false ? 'Failed its last check' : 'Stored';
    return `
      <div class="mg-rows">
        ${row('Page', h(st.page.name) + ` <span class="mono muted">${h(st.page.id)}</span>`)}
        ${row('App', `<span class="mono">${h(st.app.id)}</span>`)}
        ${row('Page token', `<span class="mono">${h(c.masked)}</span> <span class="muted">${h(c.protection === 'dpapi' ? 'Locked to this Windows login' : 'Only you can read the file')} · expires ${h(c.expires)}</span>`)}
        ${row('Health', `<span class="flag ${c.valid === false || (health && !health.ok) ? 'fail' : 'ok'}">${h(state)}</span> <span class="muted">${c.checkedAt ? 'checked ' + h(ct(c.checkedAt)) : ''}${health?.error ? ' · ' + h(health.error) : ''}${health?.missing?.length ? ' · missing ' + h(health.missing.join(', ')) : ''}</span>`)}
      </div>
      <div class="mg-actions">
        <button type="button" class="btn" data-mg-act="verify" ${busy ? 'disabled' : ''}>${icon('shield')}${busy === 'verify' ? 'Checking…' : 'Test token'}</button>
        <button type="button" class="btn edge" data-mg-act="disconnect" ${busy ? 'disabled' : ''}>${icon('close')}Disconnect</button>
      </div>
      <details><summary>Public posting</summary>
        <p>Only approved posts for this Page can go public. Each post needs three confirmations.</p>
        ${items().filter(i=>i.kind!=='video' && i.post?.platform==='facebook' && i.decision?.action==='approve' &&
          i.package?.ready && !i.blocked && !i.drafts?.some(d=>['saved','scheduled','posted','saving','check'].includes(d.state)))
          .map(i=>`<p>${h(i.title)} <button type="button" class="btn" data-mg-act="public" data-page="${h(i.id)}">Make Public...</button></p>`).join('') ||
          '<p>No approved posts waiting.</p>'}
      </details>`;
  }
  function dry() {
    const posts = items().filter((i) => i.post?.platform === 'facebook');
    return `<section class="mg-dry">
      <h3>${icon('eye')}Dry run <span class="muted">builds the exact request and sends nothing</span></h3>
      ${
        runs
          ? runs.map((r) => `<p class="mg-run"><span class="flag ${r.ready ? 'ok' : r.gateBlocked ? 'fail' : 'hold'}">${r.ready ? 'Ready' : r.gateBlocked ? 'Blocked' : 'Not ready'}</span><b>${h(r.title)}</b><span class="muted">${h(r.ready ? 'Would post to ' + r.path : r.why)}</span></p>`).join('') ||
            '<p class="muted">No Facebook posts on the desk.</p>'
          : `<button type="button" class="btn" data-mg-act="dry" ${busy || !posts.length ? 'disabled' : ''}>${busy === 'dry' ? 'Checking…' : 'Dry-run ' + posts.length + ' Facebook post' + (posts.length === 1 ? '' : 's')}</button>`
      }
    </section>`;
  }
  function draw() {
    const on = st?.state === 'connected';
    panel(
      'Connect Facebook Page',
      !st
        ? '<p class="muted">Checking the Facebook connection…</p>'
        : `<div class="mg">
            <div class="mg-state"><i class="led ${on ? 'run' : 'wait'}"></i><b>${h(st.label)}</b><span class="muted mono">${h(st.api.host)} · ${h(st.api.version)}${st.api.mock ? ' · local mock' : ''}</span></div>
            <p class="mg-note">This is Facebook's own posting API. No browser tricks and no monthly fee. Scheduling and drafts stay enabled for this Page until you turn them off. Approve never posts immediately.</p>
            <label>After approval <select class="mg-in" data-mode>
              <option value="draft">Draft / Hold</option><option value="schedule">Auto-schedule</option>
            </select></label>
            <p>Auto-schedule sets a time at least 15 minutes ahead and 3 hours apart from your other scheduled posts. Cancel up to a minute before it goes live. Changing this setting turns off posting.</p>
            ${on ? st.unlocked ? '<button type="button" class="btn" data-mg-act="lock">Stop sending on approval</button>' :
              `<button type="button" class="btn" data-mg-act="unlock">Enable ${st.afterApproval==='schedule'?'auto-scheduling':'drafts'} for ${h(st.page.name)}</button>`:''}
            ${on ? connected() : disconnected()}
            ${dry()}
          </div>`,
    );
    const root = layer.querySelector('.mg');
    if (!root) return;
    const mode=root.querySelector('[data-mode]');
    mode.value=st.afterApproval;
    mode.onchange=()=>act('mode',mode.value);
    for (const input of root.querySelectorAll('[data-mg]')) {
      input.value = typed[input.dataset.mg] ?? '';
      input.addEventListener('input', () => (typed[input.dataset.mg] = input.value));
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') act('connect');
      });
    }
    root.addEventListener('click', (e) => {
      const b = e.target.closest('[data-mg-act]');
      if (b && !b.disabled) act(b.dataset.mgAct, b.dataset.page);
    });
  }
  const open = () => layer.querySelector('.mg') || layer.textContent.includes('Checking the Facebook connection');
  async function act(name, page) {
    if (busy) return;
    if (name==='public') {
      const root = layer.querySelector('.mg');
      const request = async (action,body) => {
        const r = await call(action,body);
        if (!r.ok) throw Error(r.data.error || 'Check the Page before trying again.');
        return r.data;
      };
      const fail = e=>toast(e.message,'fail');
      busy = name;
      try {
        const pre = await request('preflight',{item:page});
        if (!root.isConnected) return;
        if (!pre.confirm?.challenge) throw Error(pre.live.blockers[0] || pre.checks.find(c=>!c.ok)?.note || 'Check this post again.');
        const base = { item:page, idempotencyKey:pre.idempotencyKey };
        publicDialog(root,{title:pre.title,account:'Facebook · '+pre.page.name+' · '+pre.page.id,challenge:pre.confirm.challenge,
          advance:data=>request('step',{...base,...data}),fail,
          send:async confirmToken=>{
            try {
              const result=await request('publish',{...base,mode:'live',confirmToken});
              toast(result.delivered ? 'Published (Public)' : 'Check Facebook for this post.',result.delivered?'ok':'hold');
              if (root.isConnected) draw();
            } catch (e) {fail(e);}
          }});
      } catch (e) {fail(e);}
      finally {busy=null;}
      return;
    }
    busy = name;
    draw();
    try {
      if(name==='unlock' || name==='lock') {
        const r=await call('mode',{mode:st.afterApproval,page:st.page.id,enabled:name==='unlock'});
        if(r.ok){st=r.data;}else toast(r.data.error,'fail');
      } else if (name==='mode') {
        const r=await call('mode',{mode:page});
        if(r.ok) st=r.data; else toast(r.data.error,'fail');
      } else if (name === 'connect') {
        const r = await call('connect', { appId: typed.appId, appSecret: typed.appSecret, userToken: typed.userToken, pageId: page });
        if (r.ok) {
          for (const k of Object.keys(typed)) delete typed[k];
          pages = null;
          st = r.data;
          toast('Connected to ' + st.page.name + ' · review the approval settings', 'ok');
        } else {
          pages = r.data.pages ?? null;
          toast(r.data.error ?? 'Could not connect', pages ? 'hold' : 'fail');
        }
      } else if (name === 'verify') {
        const r = await call('verify', {});
        if (r.ok) {
          st = r.data;
          health = r.data.health;
          toast(health.ok ? 'Token is healthy' : 'Token failed its check', health.ok ? 'ok' : 'fail');
        } else toast(r.data.error ?? 'Check failed', 'fail');
      } else if (name === 'disconnect') {
        const r = await call('disconnect', {});
        if (r.ok) {
          st = r.data;
          health = null;
          toast('Disconnected · saved login erased', 'ok');
        }
      } else if (name === 'dry') {
        runs = [];
        for (const i of items().filter((x) => x.post?.platform === 'facebook').slice(0, 24)) {
          const r = await call('preflight', { item: i.id });
          const bad = r.data.checks?.find((c) => !c.ok);
          runs.push({ title: i.title, ready: !!r.data.ready, gateBlocked: !!r.data.gateBlocked, path: r.data.payload?.path, why: bad?.note ?? r.data.error ?? '' });
        }
      }
    } catch {
      toast("The desk isn't answering", 'fail');
    }
    busy = null;
    if (open()) draw();
  }
  (async () => {
    draw();
    const r = await call('status').catch(() => null);
    if (!r?.ok) return panel('Connect Facebook Page', "<p class=\"muted\">Can't check the Facebook connection right now.</p>");
    st = r.data;
    if (open()) draw();
  })();
}
