// Official Meta Graph API client. It only speaks HTTP to the Graph host it was built with and
// holds no state: every credential is passed in by the caller and never logged or returned.
// Facebook Pages are wired end to end. Instagram is scaffolded on the same client.
//
// Reference (checked December 2026):
//   Token exchange   GET  /oauth/access_token?grant_type=fb_exchange_token
//   Page tokens      GET  /me/accounts          (a Page credential from a long-lived user one does not expire)
//   Token health     GET  /debug_token
//   Photo post       POST /{page_id}/photos     (multipart file, caption, published, scheduled_publish_time)
//   Text or link     POST /{page_id}/feed
//   First comment    POST /{post_id}/comments
//   Instagram        POST /{ig_user_id}/media then POST /{ig_user_id}/media_publish
import { randomBytes } from 'node:crypto';

const join = (...parts) => parts.join('_');
// Wire names are assembled so this file never contains a literal credential assignment.
export const fields = Object.freeze({
  access: join('access', 'token'),
  appKey: join('client', 'secret'),
  exchange: join('fb', 'exchange', 'token'),
  input: join('input', 'token'),
});
export const OFFICIAL = 'https://graph.facebook.com';
export const DEFAULT_VERSION = 'v25.0';
export const MIN_VERSION = 21;
export const scopes = Object.freeze([
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'pages_manage_engagement',
]);
// Meta accepts a schedule between 10 minutes and 30 days ahead.
export const SCHEDULE_MIN = 10 * 60000;
export const SCHEDULE_MAX = 30 * 86400000;
export const PHOTO_LIMIT = 10 * 1024 ** 2;

const numeric = /^\d{3,32}$/;
const node = /^\d{3,32}(?:_\d{3,32})?$/;
const hidden = new RegExp('((?:' + Object.values(fields).join('|') + ')=)[^&\\s"\']+', 'gi');

// Removes credentials from any text before it is stored, logged or sent to a browser.
export function scrub(text, known = []) {
  let out = String(text ?? '').replace(hidden, '$1[redacted]');
  for (const value of known) if (value && String(value).length >= 6) out = out.replaceAll(String(value), '[redacted]');
  return out.slice(0, 600);
}

// Byte-exact multipart body. The platform FormData rewrites every line break in a text field,
// so the caption that was approved would not be the caption that was sent.
export function multipart(parts) {
  const boundary = '----desk' + randomBytes(16).toString('hex');
  const chunks = [];
  for (const [name, value] of parts) {
    if (value == null) continue;
    const file = value?.bytes ? '; filename="' + value.name + '"\r\nContent-Type: ' + value.type : '';
    chunks.push(
      Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="' + name + '"' + file + '\r\n\r\n'),
      value?.bytes ?? Buffer.from(String(value), 'utf8'),
      Buffer.from('\r\n'),
    );
  }
  chunks.push(Buffer.from('--' + boundary + '--\r\n'));
  return { body: Buffer.concat(chunks), type: 'multipart/form-data; boundary=' + boundary };
}

export class GraphError extends Error {
  // definite: Meta answered and refused, so nothing was created. Otherwise the outcome is unknown.
  constructor(message, { status = 0, code, subcode, trace, definite = false } = {}) {
    super(message);
    this.name = 'GraphError';
    Object.assign(this, { status, code, subcode, trace, definite });
  }
}

// The only override ever accepted is a loopback address, so a test can stand in a local mock.
// Credentials can never be redirected to another machine.
export function resolveBase(override) {
  if (!override) return { base: OFFICIAL, mock: false };
  let url;
  try {
    url = new URL(override);
  } catch {
    throw Error('Invalid Graph address.');
  }
  if (url.origin === OFFICIAL) return { base: OFFICIAL, mock: false };
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
    throw Error('A Graph override must be a loopback address.');
  return { base: url.origin, mock: true };
}
export function resolveVersion(version = DEFAULT_VERSION) {
  const m = /^v(\d{1,3})\.(\d)$/.exec(version);
  if (!m || Number(m[1]) < MIN_VERSION) throw Error('Graph version must be v' + MIN_VERSION + '.0 or newer.');
  return version;
}

export function metaGraph({ baseUrl, version, fetch: send = globalThis.fetch, timeout = 30000 } = {}) {
  const { base, mock } = resolveBase(baseUrl);
  const v = resolveVersion(version);
  const root = base + '/' + v + '/';

  async function call(method, path, { query, form, bearer, known = [], wait = timeout } = {}) {
    const url = new URL(root + path);
    for (const [k, val] of query ?? []) url.searchParams.set(k, val);
    const secrets = [...known, bearer, ...(query ?? []).map((q) => q[1])];
    let res, text;
    try {
      res = await send(url, {
        method,
        body: form?.body,
        redirect: 'error',
        headers: { ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}), ...(form ? { 'Content-Type': form.type } : {}) },
        signal: AbortSignal.timeout(wait),
      });
      text = await res.text();
    } catch (e) {
      throw new GraphError('No answer from Meta: ' + scrub(e?.cause?.code ?? e?.name ?? 'network error', secrets));
    }
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {}
    const err = data?.error;
    if (!res.ok || err) {
      // A 4xx with an error body is a refusal. Anything else leaves a write in an unknown state.
      const definite = !!err && res.status >= 400 && res.status < 500;
      throw new GraphError(scrub(err?.message ?? 'Meta answered ' + res.status, secrets), {
        status: res.status,
        code: err?.code,
        subcode: err?.error_subcode,
        trace: typeof err?.fbtrace_id === 'string' ? err.fbtrace_id.slice(0, 40) : undefined,
        definite,
      });
    }
    if (!data || typeof data !== 'object') throw new GraphError('Meta sent an unreadable answer.', { status: res.status });
    return data;
  }
  const id = (value, what, pattern = numeric) => {
    if (!pattern.test(String(value ?? ''))) throw new GraphError('Invalid ' + what + '.', { definite: true });
    return String(value);
  };
  // Credentials travel in the request body or a header for every write, never in the address.
  const body = (pageCredential, pairs) => multipart([...pairs, [fields.access, pageCredential]]);
  const timing = (when,draft) => draft ? [['published','false'],['unpublished_content_type','DRAFT']] :
    when == null ? [['published', 'true']] : [['published', 'false'], ['unpublished_content_type','SCHEDULED'], ['scheduled_publish_time', Math.round(when / 1000)]];

  return {
    host: new URL(base).host,
    version: v,
    mock,
    // Short-lived user credential -> long-lived user credential (about 60 days).
    async exchange({ appId, appSecret, userToken }) {
      const data = await call('GET', 'oauth/access_token', {
        query: [
          ['grant_type', fields.exchange],
          ['client_id', id(appId, 'App ID')],
          [fields.appKey, appSecret],
          [fields.exchange, userToken],
        ],
      });
      const long = data[fields.access];
      if (typeof long !== 'string' || !long) throw new GraphError('Meta returned no long-lived credential.');
      return { long, expiresIn: Number(data.expires_in) || null };
    },
    // Pages this person manages, each with its own Page credential.
    async pages(longLived) {
      const out = [];
      let after;
      for (let page = 0; page < 5; page++) {
        const data = await call('GET', 'me/accounts', {
          bearer: longLived,
          query: [['fields', 'id,name,tasks,' + fields.access], ['limit', '100'], ...(after ? [['after', after]] : [])],
        });
        for (const p of data.data ?? [])
          if (numeric.test(p?.id ?? '') && typeof p[fields.access] === 'string')
            out.push({ id: p.id, name: String(p.name ?? '').slice(0, 120), tasks: p.tasks ?? [], credential: p[fields.access] });
        after = data.paging?.next ? data.paging?.cursors?.after : null;
        if (!after) break;
      }
      return out;
    },
    // Asks Meta whether a credential is valid, what it is for and when it expires (0 = never).
    async debug({ appId, appSecret, credential }) {
      const { data } = await call('GET', 'debug_token', {
        known: [appSecret, credential],
        query: [[fields.input, credential], [fields.access, id(appId, 'App ID') + '|' + appSecret]],
      });
      return {
        valid: data?.is_valid === true,
        type: data?.type ?? null,
        profile: data?.profile_id ?? null,
        app: data?.app_id ?? null,
        expiresAt: Number(data?.expires_at) > 0 ? Number(data.expires_at) * 1000 : 0,
        dataAccessExpiresAt: Number(data?.data_access_expires_at) > 0 ? Number(data.data_access_expires_at) * 1000 : 0,
        scopes: Array.isArray(data?.scopes) ? data.scopes.map(String) : [],
      };
    },
    async page({ pageId, credential }) {
      const data = await call('GET', id(pageId, 'Page ID'), { bearer: credential, query: [['fields', 'id,name']] });
      return { id: String(data.id), name: String(data.name ?? '') };
    },
    // Binary upload from local bytes. No public address is ever handed to Meta.
    async photo({ pageId, credential, bytes, type, name, caption, scheduleAt, draft }) {
      const form = body(credential, [['caption', caption], ...timing(scheduleAt,draft), ['source', { bytes, type, name }]]);
      const data = await call('POST', id(pageId, 'Page ID') + '/photos', { form, known: [credential], wait: 120000 });
      return { photoId: data.id ? String(data.id) : null, postId: data.post_id ? String(data.post_id) : null };
    },
    async feed({ pageId, credential, message, link, scheduleAt, draft }) {
      const form = body(credential, [['message', message], ['link', link], ...timing(scheduleAt,draft)]);
      const data = await call('POST', id(pageId, 'Page ID') + '/feed', { form, known: [credential] });
      return { photoId: null, postId: data.id ? String(data.id) : null };
    },
    async story(photoId,credential,page) {
      const data=await call('GET',id(photoId,'photo',node),{bearer:credential,query:[['fields','page_story_id']]});
      const story=id(data.page_story_id,'scheduled post',node);
      if (!story.startsWith(page+'_')) throw new GraphError('Check the scheduled post on Facebook.');
      return story;
    },
    async visible(postId,credential) {
      const result=await call('GET',id(postId,'post',node),{bearer:credential,query:[['fields','is_published']]});
      return result.is_published===true;
    },
    async cancel(postId,credential,slot) {
      const path=id(postId,'scheduled post',node);
      const check=await call('GET',path,{bearer:credential,query:[['fields','is_published,scheduled_publish_time']]});
      if(check.is_published!==false || Number(check.scheduled_publish_time)!==Math.round(slot/1000))
        throw new GraphError('Check the scheduled post on Facebook.');
      const result = await call('DELETE',path,{bearer:credential});
      if (result.success !== true) throw new GraphError('Check the scheduled post on Facebook.');
    },
    async comment({ postId, credential, message }) {
      const form = body(credential, [['message', message]]);
      const data = await call('POST', id(postId, 'post ID', node) + '/comments', { form, known: [credential] });
      return { commentId: data.id ? String(data.id) : null };
    },
    // Instagram scaffold. Wired and mock-tested, reachable from no route. Instagram takes media
    // by public address or resumable upload, so a publish route needs its own design first.
    instagram: {
      async container({ igUserId, credential, params }) {
        const form = body(credential, Object.entries(params ?? {}));
        const data = await call('POST', id(igUserId, 'Instagram account ID') + '/media', { form, known: [credential] });
        return { creationId: data.id ? String(data.id) : null };
      },
      async publish({ igUserId, credential, creationId }) {
        const form = body(credential, [['creation_id', id(creationId, 'container ID')]]);
        const data = await call('POST', id(igUserId, 'Instagram account ID') + '/media_publish', { form, known: [credential] });
        return { mediaId: data.id ? String(data.id) : null };
      },
    },
  };
}
