import { createHash, randomBytes } from 'node:crypto';
import { requireValue as check } from '../model.mjs';
import { scrub, fields as credentials } from './meta-graph.mjs';

export const hash = value => createHash('sha256').update(value).digest('hex');
export const nonce = () => randomBytes(32).toString('base64url');
export const graph = 'https://graph.facebook.com/v24.0';
const providers = {
  youtube: ['https://accounts.google.com/o/oauth2/v2/auth', 'https://oauth2.googleapis.com/token',
    'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly'],
  facebook: ['https://www.facebook.com/v24.0/dialog/oauth', graph + '/oauth/access_token',
    'pages_show_list,pages_read_engagement,pages_manage_posts'],
  tiktok: ['https://www.tiktok.com/v2/auth/authorize/', 'https://open.tiktokapis.com/v2/oauth/token/',
    'user.info.basic,video.upload'],
};
export const supported = platform => Object.hasOwn(providers, platform);
export const bearer = access => ({ Authorization:'Bearer ' + access });
export function official(platform, url) {
  const u = new URL(url);
  const hosts = {
    youtube:['oauth2.googleapis.com','www.googleapis.com','youtube.googleapis.com'],
    facebook:['graph.facebook.com','graph-video.facebook.com','rupload.facebook.com'],
    tiktok:['open.tiktokapis.com','open-upload.tiktokapis.com','upload.us.tiktokapis.com','upload-eu.tiktokapis.com'],
  };
  check(u.protocol === 'https:' && !u.port && !u.username && !u.password && hosts[platform]?.includes(u.hostname),
    'The upload address was unexpected.', 403);
  return u;
}
export function callback(origin, platform) {
  check(supported(platform) && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin) && new URL(origin).origin === origin,
    'Connect from this computer.', 403);
  return origin + '/oauth/' + platform + '/callback';
}

// The channel comes only from the consumed sign-in request. Never use a
// callback query parameter or provider response to choose the destination.
export class SignInIssue extends Error {
  constructor(channel, reason, message, status = 403) {
    super(message);
    this.status = status;
    this.channel = channel;
    this.reason = reason;
  }
}

export function oauth({ db, vault, apps, now, transport = fetch }) {
  const known = new Set();
  const remember = (...values) => values.forEach(v => { if (typeof v === 'string' && v.length >= 6) known.add(v); });
  for (const app of Object.values(apps)) remember(app.clientSecret);
  function safe(value) {
    const text = JSON.stringify(value);
    check(![...known].some(s => s.length >= 6 && (text.includes(s) || text.includes(encodeURIComponent(s)))),
      'Private account details were blocked.', 500);
    return value;
  }
  async function request(platform, url, init = {}) {
    const endpoint = official(platform,url);
    try {
      const response = await transport(endpoint.href, { ...init, redirect:'error', signal:AbortSignal.timeout(120000) });
      if (!response.ok) throw Error('Service refused the request');
      return response;
    } catch {
      check(false, 'Could not confirm the response. Check the account before trying again.', 502);
    }
  }
  function appFor(platform, channel) {
    const app = apps[platform];
    check(supported(platform) && app?.clientId && (platform === 'youtube' || app.clientSecret),
      'Set up the app on this computer first.', 409);
    if (platform === 'facebook') check(/^\d+$/.test(app.pages?.[channel] || ''), 'Choose the Page in local settings.', 409);
    return app;
  }
  function start(platform, channel, origin) {
    const redirect_uri = callback(origin, platform);
    const app = appFor(platform,channel);
    const [auth,,scope] = providers[platform];
    const state = nonce(), verifier = randomBytes(48).toString('base64url');
    const code_challenge = createHash('sha256').update(verifier).digest(platform === 'tiktok' ? 'hex' : 'base64url');
    db.prepare('DELETE FROM oauth_states WHERE expires<=?').run(now());
    db.prepare('INSERT INTO oauth_states VALUES (?,?,?,?,?)').run(hash(state),platform,channel,
      vault.seal(hash(state),{ verifier,redirect_uri }),now()+600000);
    const params = new URLSearchParams({ [platform === 'tiktok' ? 'client_key' : 'client_id']: app.clientId,
      redirect_uri, state, response_type:'code', scope, code_challenge, code_challenge_method:'S256' });
    if (platform === 'youtube') { params.set('prompt','consent select_account'); params.set('access_type','offline'); }
    return { url:auth + '?' + params };
  }
  async function exchange(platform, channel, fields) {
    const app = appFor(platform,channel);
    const body = new URLSearchParams({ [platform === 'tiktok' ? 'client_key' : 'client_id']:app.clientId,
      ...(app.clientSecret ? { [credentials.appKey]:app.clientSecret } : {}), ...fields });
    const grant = await (await request(platform,providers[platform][1],{ method:'POST', body })).json();
    check(typeof grant.access_token === 'string' && grant.access_token, 'Connection failed. Try connecting again.', 409);
    remember(grant.access_token,grant.refresh_token);
    return { access:grant.access_token, refresh:grant.refresh_token, expires:grant.expires_in ? now()+Number(grant.expires_in)*1000 : null };
  }
  async function identity(platform, grant) {
    const url = { youtube:'https://www.googleapis.com/youtube/v3/channels?mine=true&part=snippet',
      facebook:graph + '/me?fields=id,name', tiktok:'https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name' }[platform];
    const r = await (await request(platform,url,{ headers:bearer(grant.access) })).json();
    const user = platform === 'youtube' ? (r.items?.length === 1 && r.items[0]) : platform === 'tiktok' ? r.data?.user : r;
    const id = user?.id ?? user?.open_id;
    check(typeof id === 'string' && /^[\w.-]{1,180}$/.test(id),'Could not verify the account.',409);
    const name = scrub(user.snippet?.title || user.display_name || user.name || id,[...known]).slice(0,100);
    return safe({ id,name });
  }
  const account = (platform,channel) => db.prepare('SELECT * FROM oauth_accounts WHERE platform=? AND channel=?').get(platform,channel);
  function matches(platform,channel,id) {
    try {
      const app = appFor(platform,channel);
      const expected = platform === 'facebook' ? app.pages[channel] : app.accounts?.[channel];
      return !!id && (!expected || expected === id);
    } catch { return false; }
  }
  async function finish(platform, origin, state, code) {
    const redirect_uri = callback(origin,platform);
    const row = db.prepare('DELETE FROM oauth_states WHERE state=? AND platform=? RETURNING *').get(hash(state || ''),platform);
    if (!row || row.expires <= now())
      throw new SignInIssue(row?.channel,'expired','That connection request expired or was already used.');
    if (!code) throw new SignInIssue(row.channel,'cancelled','Sign-in did not finish.');
    try {
      return await complete(platform,redirect_uri,row,code);
    } catch (e) {
      if (e instanceof SignInIssue || !Number.isInteger(e?.status) || e.status < 400 || e.status >= 500) throw e;
      throw new SignInIssue(row.channel,'retry','Connection failed. Try connecting again.',e.status);
    }
  }
  async function complete(platform,redirect_uri,row,code) {
    const pending = vault.open(row.state,row.sealed);
    check(pending.redirect_uri === redirect_uri,'Connection address changed.',403);
    const channel = row.channel;
    remember(code,pending.verifier);
    let grant = await exchange(platform,channel,{ grant_type:'authorization_code', code, redirect_uri, code_verifier:pending.verifier });
    if (platform === 'facebook') {
      const pages = await (await request(platform,graph + '/me/accounts?fields=id,access_token&limit=100',{ headers:bearer(grant.access) })).json();
      const page = pages.data?.find(p => p.id === apps.facebook.pages[channel]);
      check(page?.access_token,'That Page was not available.',403);
      remember(page.access_token);
      grant = { access:page.access_token, expires:grant.expires };
    }
    const { id,name } = await identity(platform,grant);
    if (!matches(platform,channel,id))
      throw new SignInIssue(channel,'wrong_account','Wrong account for this channel.');
    const sealed = vault.seal(JSON.stringify([platform,channel,id]),grant);
    const result = db.prepare(`INSERT INTO oauth_accounts VALUES(?,?,?,?,?,?)
      ON CONFLICT(platform,channel) DO UPDATE SET name=excluded.name,sealed=excluded.sealed,expires=excluded.expires
      WHERE account=excluded.account ON CONFLICT(platform,account) DO NOTHING`).run(platform,channel,id,name,sealed,grant.expires);
    if (result.changes !== 1)
      throw new SignInIssue(channel,'account_conflict','That account belongs to another channel or differs from the saved one.',409);
    return { channel,platform };
  }
  async function verified(platform,channel,pin) {
    const row = account(platform,channel);
    check(row?.sealed && pin === row.account && matches(platform,channel,pin),'Reconnect the right account.',403);
    const context = JSON.stringify([platform,channel,pin]);
    let grant = vault.open(context,row.sealed);
    remember(grant.access,grant.refresh);
    if (grant.expires && grant.expires <= now()+300000) {
      check(grant.refresh,'Reconnect this account.',409);
      const fresh = await exchange(platform,channel,{grant_type:'refresh_token',refresh_token:grant.refresh});
      grant = { ...fresh,refresh:fresh.refresh || grant.refresh };
      const saved = db.prepare('UPDATE oauth_accounts SET sealed=?,expires=? WHERE platform=? AND channel=? AND sealed=?')
        .run(vault.seal(context,grant),grant.expires,platform,channel,row.sealed);
      check(saved.changes,'Connection changed. Check it again.',409);
    }
    const who = await identity(platform,grant);
    check(who.id === pin && account(platform,channel)?.sealed,'The selected account changed.',403);
    return grant.access;
  }
  return { account,matches,start,finish,verified,request,safe,available(p,c) { try { appFor(p,c); return true; } catch { return false; } } };
}
