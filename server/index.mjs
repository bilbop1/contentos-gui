import { canApprove, serveOwner } from './approval.mjs';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { imported } from './partner-import.mjs';
import { loadConfig, display, exactHost } from './config.mjs';
import { store } from './store.mjs';
import { calendar, pipeline, mutate, find, preview, reminders, requireValue } from './model.mjs';
import { sharedChannel } from './sources/shared-channel.mjs';
import { portfolio } from './portfolio.mjs';
import { join } from 'node:path';
import { existsSync, statSync } from 'node:fs';
import { ballot, room, blindMedia, summary } from './blind.mjs';
import { analyze, comment, generate, suggest, thumb, zones } from './video.mjs';
import { executive, hooks } from './executive.mjs';
import { receive, stream, checksum, probe } from './media.mjs';
import { artifacts } from './artifacts.mjs';
import { createHash } from 'node:crypto';
import { clean } from './voice.mjs';
import { packageReady } from './video-proof.mjs';
import { drafts } from './drafts.mjs';
import { conceptPolicy, draftConcept } from './concepts.mjs';
import { attentionHealth } from './attention.mjs';
import { channelHealth, proofDiagnostics } from './factory.mjs';
import { repurposer } from './repurpose.mjs';
import { outliers } from './outliers.mjs';
import { inbox, channelInbox } from './inbox.mjs';
import { SignInIssue } from './connectors/oauth.mjs';
import { publisher } from './connectors/publish.mjs';
import { metaConnector } from './connectors/meta.mjs';
import { blockers } from './blockers.mjs';
import { createNudge, nudgeComposer, waiting } from './nudge.mjs';
import { nativeHosts } from './nudge-hosts.mjs';
import { harness } from './harness.mjs';
import { editStudio } from './edit.mjs';
import { MAX_UPLOAD_BYTES, probeTranscriber } from './voice-window.mjs';
import { isMain, requireNode24 } from './entrypoint.mjs';
import { randomUUID } from 'node:crypto';

const assets = [
  'studio/index.html',
  'studio/desk.css',
  'studio/main.mjs',
  'studio/publish.mjs',
  'studio/cuts.mjs',
  'studio/channels.mjs',
  'studio/workspace.mjs',
  'studio/workspace.css',
  'studio/stage.mjs',
  'studio/radial.mjs',
  'studio/ui.mjs',
  'studio/meta.mjs',
  'studio/tour.mjs',
  'studio/needs.mjs',
  'studio/reminders.mjs',
  'studio/edit.html',
  'studio/edit.mjs',
  'studio/mic.mjs',
  'studio/voice-dock.mjs',
  'studio/recordings.mjs',
  'studio/pcm-worklet.mjs',
  'studio/end-recording.mjs',
  'studio/timeline.mjs',
  'studio/rules.mjs',
  'studio/legacy.html',
  'studio/legacy.css',
  'studio/legacy.mjs',
  'app/index.html',
  'app/desk.css',
  'app/home.css',
  'app/desk.js',
  'app/home.js',
  'app/storage.js',
  'app/art.js',
  'app/ui.js',
];
const types = { html: 'text/html', css: 'text/css', mjs: 'text/javascript', js: 'text/javascript' };
async function rawBody(req, limit = MAX_UPLOAD_BYTES) {
  let n = 0;
  const parts = [];
  for await (const chunk of req) {
    n += chunk.length;
    requireValue(n <= limit, 'Request too large.', 413);
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}
async function body(req, limit = 2 ** 20) {
  const buf = await rawBody(req, limit);
  try {
    return buf.length ? JSON.parse(buf) : {};
  } catch {
    requireValue(false, 'Invalid JSON.', 400);
  }
}

export function createDesk(
  root,
  {
    config = root ? loadConfig(root, '') : loadConfig(),
    readPortfolio = portfolio(config),
    now = Date.now,
    serveHost,
    approvalOwner,
    editCapture,
    editInterpreter,
    editReceiver,
    editRespondMs,
    editPreview,
    setupOptions,
    nudgeOptions,
    meta: metaOptions,
    publishing,
    artifactTtl,
  } = {},
) {
  const hosts = serveHost === undefined ? config.server.allowedHosts : [serveHost];
  if (!hosts.every(exactHost)) {
    throw new Error('Expected an exact HTTPS Serve hostname.');
  }
  const partner = imported(root ?? process.cwd());
  const db = store(root ?? config.dataDir, config.cards);
  // Read-only list of what waits on the owner outside this app. Off unless the overlay names it.
  const needs = blockers(config);
  const shelf = artifacts(config, root ?? config.dataDir, { ttl: artifactTtl ?? undefined, cuts: db.cuts });
  async function shared(s) {
    return Promise.all(
      config.sources
        .filter((p) => p.kind === 'shared-channel')
        .map((p) => sharedChannel(p, s.media).catch(() => ({ id: p.id, label: p.label, unavailable: true }))),
    );
  }
  db.cuts.configure(config.leadDelivery?.database);
  const cutVersion = (index,policy = conceptPolicy(config)) => createHash('sha256').update(JSON.stringify([
    policy.revision,db.cuts.revision(),index.archived,index.freshness,[...db.archived().entries()].sort((a,b)=>a[0].localeCompare(b[0])),db.channels(),meta.session(),meta.revision(),outbox.version(), index.items.map(i=>[i.id,i.hash,i.master?.hash,i.blocked,i.package?.signature])
  ])).digest('hex');
  async function decisions(refresh = false, includeArchived = false) {
    const row = db.read(),
      s = JSON.parse(row.body);
    const index = await shelf.list(refresh);
    const others = await shared(s);
    db.cuts.refresh();
    const local = db.channels().filter(c=>!index.verticals.some(v=>v.id===c.id));
    const policy = conceptPolicy(config);
    const result = {
      rev: row.rev,
      ...inbox({
        policy,
        cuts: db.cuts,
        archived: db.archived(), includeArchived,
        index:{...index,verticals:[...index.verticals,...local,...partner.verticals],items:[...index.items,...partner.items]},
        timeZone:config.operator.timeZone,
        state: s,
        events: db.decisions(),
        now: now(),
        collisionMinutes: config.collisionMinutes,
        shared: others,
        operator: config.operator.label,
      }),
      cutVersion: cutVersion(index,policy),
    };
    for (const item of result.items) {
      if (item.archived) continue;
      meta.plan(item);
      item.drafts = outbox.describe(item);
    }
    return result;
  }
  const nudge = createNudge({
    dir: root ?? config.dataDir, options: config.nudge, now, compose: nudgeComposer(config, setupOptions), ...nativeHosts(config), ...nudgeOptions,
    read: async () => waiting(...await Promise.all([decisions(), needs.list()])),
  });
  // Official Meta connector. Disconnected and dry-run until the owner opts in for a specific Page.
  const meta = metaConnector({
    dir: root ?? config.dataDir,
    now,
    items: async () => (await decisions(true)).items,
    events: () => db.decisions(),
    media: (hash) => shelf.file(hash),
    ...metaOptions,
  });
  // Live edit studio. It reads the same videos the desk lists and writes only inside its own folder.
  const brain = harness(config, setupOptions);
  const edit = editStudio({
    brain,
    config,
    dir: root ?? config.dataDir,
    now,
    capture: editCapture,
    interpreter: editInterpreter,
    receiveLead: editReceiver,
    respondWithinMs: editRespondMs,
    preview: editPreview,
    observe: db.cuts.observe,
    onUpstream: (p, note) => {
      if (p.item && p.hash) db.cuts.record({id:p.item, hash:p.hash, master:p.master},'queued',note.said || note.ask,'owner',now(),null,note.clientRequestId);
    },
    shelf: {
      registered: db.cuts.registered,
      items: async (refresh=false) => {
        const index = await decisions(refresh);
        const lanes = new Map(index.verticals.map((v) => [v.id, v.label]));
        return index.items.map((i) => ({ id: i.id, projectId: i.projectId, kind: i.kind, hash: i.hash, master:i.master, title: i.title, lane: lanes.get(i.vertical) }));
      },
      file: (hash) => shelf.file(hash),
    },
  });
  async function verifyMedia(s, id, platform) {
    const seen = new Set();
    for (const v of find(s.drafts, id).variants) {
      if (!v.media || (platform && v.platform !== platform)) continue;
      const m = find(s.media, v.media);
      if (seen.has(m.hash)) continue;
      const file = join(db.files, m.hash);
      requireValue(
        existsSync(file) && (await checksum(file)) === m.hash,
        'File missing or changed. Restore a verified backup.',
        409,
      );
      seen.add(m.hash);
    }
  }
  const videos = publisher({ dir:root ?? config.dataDir, now, decisions, events:db.decisions, cuts:db.cuts,
    media:shelf.file, poster:shelf.poster, exported:edit.exported, appsFile:join(root ?? process.cwd(),'local','oauth-apps.json'), ...publishing });
  const outbox = drafts({dir:root ?? config.dataDir,decisions,videos,meta,now});
  // Local planning files only. Neither of these can reach a connector.
  const repurpose = repurposer({dir:root ?? config.dataDir,decisions,cuts:db.cuts,events:db.decisions,hyperframes:config.hyperframes,killedConcepts:config.killedConcepts,killedConceptsSnapshot:config.killedConceptsSnapshot,killedConceptsLocal:config.killedConceptsLocal,now});
  const rivals = outliers(config,{now,channels:async()=>[...(await shelf.list()).verticals,...db.channels()]});
  const server = createServer(async (req, res) => {
    const json = (data, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    };
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    );
    try {
      const port = server.address().port;
      const local = config.server.host + ':' + port;
      const { host, origin } = req.headers;
      const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
      const isLocalhost =
        typeof host === 'string' &&
        (host.toLowerCase() === 'localhost:' + port || (port === 80 && host.toLowerCase() === 'localhost'));
      if (loopback && (req.method === 'GET' || req.method === 'HEAD') && origin === undefined && isLocalhost) {
        const rawUrl = typeof req.url === 'string' ? req.url : '';
        const badUrl =
          !rawUrl.startsWith('/') ||
          rawUrl.includes('//') ||
          rawUrl.includes('\\') ||
          /[\x00-\x1f\x7f]/.test(rawUrl);
        requireValue(!badUrl, 'Invalid request path.', 400);
        const target = new URL(rawUrl, 'http://' + local);
        requireValue(target.origin === 'http://' + local, 'Invalid request path.', 400);
        res.writeHead(307, { Location: target.href });
        return res.end();
      }
      const viaServe = hosts.includes(host) && req.headers['x-forwarded-proto'] === 'https';
      const localDecision = isLocalhost && req.method === 'POST' &&
        /^\/api\/(inbox\/[^/]+\/(decide|approve-only)|cut-status|cut-ping)$/.test(req.url);
      const expected = viaServe ? 'https://' + host : 'http://' + (localDecision ? host : local);
      requireValue(
        req.socket.remoteAddress === config.server.host &&
          (host === local || localDecision || viaServe) &&
          (origin === undefined || origin === expected),
        'Unexpected host or origin.',
        403,
      );
      const url = new URL(req.url, expected),
        { method } = req;
      // /tut is the studio itself; the page sees the address and starts its walkthrough.
      // /edit is the live edit studio, one page beside the desk.
      const name = (/^\/tut\/?$/.test(url.pathname) ? '' : /^\/edit\/?$/.test(url.pathname) ? 'studio/edit.html' : url.pathname.slice(1)) || 'studio/index.html';
      if (assets.includes(name) && method === 'GET') {
        const content = await readFile(new URL('../' + name, import.meta.url));
        res.writeHead(200, { 'Content-Type': types[name.split('.').pop()] + '; charset=utf-8' });
        return res.end(content);
      }
      const callback = /^oauth\/(youtube|facebook|tiktok)\/callback$/.exec(name);
      if (callback) {
        res.setHeader('Referrer-Policy','no-referrer');
        requireValue(!viaServe && method === 'GET', 'Connect from this computer.',403);
        try {
          const code = url.searchParams.has('error') ? null : url.searchParams.get('code');
          const channel = await videos.callback(callback[1],expected,url.searchParams.get('state'),code);
          // Approved videos that were waiting on this account get their private draft now.
          outbox.connected(channel,callback[1]).catch(()=>{});
          res.writeHead(303,{ Location:'/?channel=' + encodeURIComponent(channel) + '#/channels' });
          return res.end();
        } catch(e) {
          if (!(e instanceof SignInIssue) || e.status >= 500)
            return json({error:'Connection failed. Start again from Accounts.'}, e.status || 500);
          const allowed = ['wrong_account','account_conflict','expired','cancelled'];
          const query = new URLSearchParams({channel:e.channel || 'all',
            oauth_error:allowed.includes(e.reason) ? e.reason : 'retry'});
          res.writeHead(303,{Location:videos.safe('/?' + query + '#/channels')});
          return res.end();
        }
      }
      requireValue(name.startsWith('api/'), 'No such page.', 404);
      const path = name.slice(4).split('/'),
        [kind, id, action] = path;
      if (name === 'api/cut-version' && method === 'GET')
        return json({ version:cutVersion(await shelf.list()) });
      if (name==='api/cut-status' || name==='api/cut-ping') {
        requireValue(method==='POST' && canApprove(req,port,hosts,approvalOwner),'Use your own signed-in device.',403);
        const input=await body(req);
        requireValue(input && typeof input.clientRequestId==='string' && input.clientRequestId &&
          typeof input.itemId==='string' && /^[a-f0-9]{64}$/.test(input.sha256),'Choose the exact note and cut.');
        const item=(await decisions(true)).items.find(i=>i.id===input.itemId && i.hash===input.sha256);
        requireValue(item?.cut && !item.archived && item.cut.history.some(r=>r.clientRequestId===input.clientRequestId &&
          r.sha256===item.hash),'This note does not match the current cut.',409);
        if (name==='api/cut-ping') await edit.outbox.ping(input);
        else await edit.outbox.acknowledge(input,row=>{
          const reason=[row.reason,row.waitingOn && 'Waiting on '+row.waitingOn].filter(Boolean).join(' · ');
          db.cuts.record(item,row.status,reason,'lead',row.acknowledgedAt,row.activeWorker,row.clientRequestId);
        });
        return json({ok:true});
      }
      if (name === 'api/item-states' || name === 'api/item-state') {
        requireValue(!viaServe && !req.headers['x-forwarded-proto'] && !req.headers['x-forwarded-for'] &&
          !req.headers.forwarded,'Check cut status on this computer.',403);
        if (name === 'api/item-states' && method === 'GET') {
          const data = await decisions(url.searchParams.get('refresh') === '1');
          return json({ version:data.cutVersion, items:data.items.filter(i=>i.cut).map(i=>({
            ...i.cut, projectId:i.projectId || 'item-' + i.id, title:i.title, channel:i.vertical,
          })) });
        }
        requireValue(name === 'api/item-state' && method === 'POST','Unknown action.',404);
        requireValue(req.headers['content-type']?.split(';')[0] === 'application/json','Use a JSON request.',415);
        const input = await body(req);
        requireValue(input && typeof input.itemId === 'string' && typeof input.sha256 === 'string' &&
          /^[0-9a-f]{64}$/i.test(input.sha256),'Choose a video and its exact file.');
        requireValue(typeof input.reason === 'string' && input.reason.trim() && input.reason.length <= 20000 &&
          clean(input.reason) && (input.activeWorker == null || (typeof input.activeWorker === 'string' &&
          input.activeWorker.length <= 1024 && clean(input.activeWorker))),'Give a short, plain reason.');
        const item = (await decisions(true,true)).items.find(i=>i.cut && (!i.archived || i.cut.inactiveWorker) &&
          (i.id === input.itemId || i.projectId === input.itemId));
        requireValue(item && item.hash === input.sha256.toLowerCase(),'That cut changed. Check the latest file.',409);
        requireValue(!item.archived || input.state==='working','Resume work on the current cut first.',409);
        requireValue(input.state!=='working' || input.activeWorker?.trim(),'Give the thread or task ID.');
        db.cuts.record(item,input.state,input.reason,input.updatedBy ?? 'lead',now(),input.activeWorker);
        return json((await decisions(false,true)).items.find(i=>i.id===item.id && i.hash===item.hash).cut);
      }
      if (name==='api/channels' || name==='api/drafts/retry' || name==='api/drafts/cancel') {
        requireValue(!viaServe && method==='POST' && req.headers['content-type']?.split(';')[0]==='application/json','Use this computer.',403);
        const input=await body(req);
        if (kind==='drafts') return json(await outbox.action(input,id));
        const label=typeof input.label==='string' ? input.label.trim() : '';
        const slug=label.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
        requireValue(label && label.length<=60 && clean(label) && slug && slug!=='all','Choose a short channel name.');
        const exists=(await decisions(true)).verticals.some(v=>v.id===slug || v.label.toLowerCase()===label.toLowerCase());
        requireValue(!exists && db.addChannel(slug,label),'That channel already exists.',409);
        return json({id:slug,label},201);
      }
      if (kind === 'oauth' || kind === 'publish') {
        requireValue(path.length > 1 || (kind === 'publish' && method === 'POST' &&
          req.headers['content-type']?.split(';')[0] === 'application/json'),'No such action.',404);
        if (method === 'POST') requireValue(!viaServe && req.headers['content-type']?.split(';')[0] === 'application/json','Use this computer to connect or upload.',403);
        try {
          const value = await videos.handle(path,method,method === 'POST' ? await body(req) : {},expected);
          return json(videos.safe(value));
        } catch(e) {
          try { return json(videos.safe({error:e.status && e.status < 500 ? e.message : 'No confirmation received. Check the platform.'}),e.status || 500); }
          catch { return json({error:'Private account details were blocked.'},500); }
        }
      }
      if (kind === 'repurpose') {
        const read = method === 'GET' || method === 'HEAD';
        requireValue(path.length === (read ? 2 : 3) && (read || (method === 'POST' && action === 'plan')),'Unknown route.',404);
        if (read) return json(await repurpose.read(id));
        requireValue(!viaServe && req.headers['content-type']?.split(';')[0] === 'application/json','Use this computer.',403);
        const out = await repurpose.plan(id,await body(req));
        return json(out,out.created ? 201 : 200);
      }
      if (kind === 'nudge' && path.length === 2) {
        if (method === 'GET' && id === 'status') return json(await nudge.status());
        requireValue(method === 'POST' && req.headers['content-type']?.split(';')[0] === 'application/json', 'Use a JSON request.', 400);
        const input = await body(req);
        if (id === 'activity') return json(nudge.activity());
        if (id === 'snooze') return json(nudge.snooze(input?.duration));
        if (id === 'test') {
          const preview = await (input?.dryRun === false ? nudge.tick() : nudge.status());
          return json({ ...preview, notification: preview.enabled ? { title: 'ContentOS GUI', body: preview.message, silent: true } : null });
        }
        requireValue(false, 'Unknown route.', 404);
      }
      if (kind === 'edit') return await edit.handle(req, res, { method, path: path.slice(1), url, json,
        localEditor: !viaServe && origin === expected && req.headers['content-type']?.split(';')[0] === 'application/json',
        body: async () => {
          const ct = req.headers['content-type']?.split(';')[0] ?? '';
          if (id === 'voice' && action === 'upload') {
            const qid = url.searchParams.get('clientCaptureId');
            const hid = typeof req.headers['x-client-capture-id'] === 'string' ? req.headers['x-client-capture-id'] : null;
            const qPartial = url.searchParams.has('partial')
              ? (url.searchParams.get('partial') === '1' || url.searchParams.get('partial') === 'true')
              : undefined;
            if (ct === 'application/json') {
              const parsed = await body(req, 90 * 1024 * 1024);
              if (parsed && typeof parsed === 'object') {
                if (parsed.clientCaptureId === undefined) {
                  if (qid !== null) parsed.clientCaptureId = qid;
                  else if (hid !== null) parsed.clientCaptureId = hid;
                }
                if (parsed.partial === undefined && qPartial !== undefined) parsed.partial = qPartial;
              }
              return parsed;
            }
            if (['audio/webm', 'audio/wav', 'audio/wave', 'audio/x-wav', 'audio/ogg', 'audio/mp4', 'application/octet-stream'].includes(ct)) {
              const bytes = await rawBody(req, MAX_UPLOAD_BYTES);
              return {
                bytes,
                projectId: url.searchParams.get('projectId'),
                sessionId: url.searchParams.get('sessionId'),
                mode: url.searchParams.get('mode') || 'auto',
                startWallMs: Number(url.searchParams.get('startWallMs')),
                endWallMs: Number(url.searchParams.get('endWallMs')),
                hash: url.searchParams.get('hash') || undefined,
                clientCaptureId: qid !== null ? qid : (hid !== null ? hid : undefined),
                partial: qPartial === true,
              };
            }
            requireValue(false, 'Use a JSON or audio request.', 415);
          }
          if (id === 'voice' && action === 'slice') {
            requireValue(ct === 'application/json', 'Use a JSON request.', 415);
            requireValue(!viaServe, 'Use this computer’s microphone.', 403);
          }
          return body(req);
        } });
      if (kind === 'connectors') {
        requireValue(id === 'meta' && path.length === 3, 'Unknown route.', 404);
        const read = method === 'GET' || method === 'HEAD';
        requireValue(read || (!viaServe && req.headers['content-type']?.split(';')[0]==='application/json'),'Use this computer.',403);
        const reply = await meta.handle(method, action, read ? null : await body(req));
        syncCommentsTimer();
        return json(...reply);
      }
      if (method === 'GET' || method === 'HEAD') {
        if (name === 'api/setup/status') return json({ ...await brain.status(), transcriber: await probeTranscriber(config), portable: !!config.watchFolders, folders: config.watchFolders?.length ?? 0 });
        if (name === 'api/config') return json(display(config));
        if (name === 'api/inbox' || name === 'api/channel-health') {
          let box = await decisions(true, url.searchParams.get('archived') === '1');
          await channelHealth(config,box.verticals);
          box.attention = await attentionHealth(config,box.verticals);
          const channel = url.searchParams.get('channel');
          if (channel && channel !== 'all') {
            box = channelInbox(box,channel);
            requireValue(box,'Choose one of the listed channels.',404);
          }
          const diagnostics = {missingProof:proofDiagnostics(box.items)};
          if (name === 'api/channel-health') return json({channels:box.verticals,attention:box.attention,concepts:box.concepts,diagnostics});
          return json({...box,diagnostics});
        }
        if (name === 'api/outliers') return json(await rivals());
        if (name === 'api/blockers') return json(await needs.list());
        if (kind === 'blockers' && id === 'packets' && path.length === 3) return json(await needs.packet(action));
        if (name === 'api/artifacts') {
          const index = await decisions(true);
          return json({
            available: index.complete,
            total: index.items.reduce((n,i)=>n+(i.hash ? 1 : 0)+(i.master ? 1 : 0)+(i.takes?.filter(t=>t.hash!==i.hash).length ?? 0),0),
            items: index.items.filter(i=>i.hash).flatMap((i) =>
              [i, ...(i.takes ?? []).filter((t) => t.hash !== i.hash)].map((m) => ({
                item: i.id,
                vertical: i.vertical,
                title: i.title,
                label: m === i ? null : m.label,
                hash: m.hash,
                kind: m.kind,
                width: m.width,
                height: m.height,
                seconds: m.seconds,
                poster: m.poster,
                stream: m.stream,
              })),
            ),
          });
        }
        if (kind === 'artifacts' && path.length === 3 && ['poster','poster-alt', 'stream'].includes(action)) {
          // A bookmarked stream or picture can be the first request after a replacement.
          const current = await decisions(true);
          requireValue(current.items.some(i => [i,i.master,i.compare?.media,i.post?.thumbnail,i.post?.avatar,...(i.takes ?? [])]
            .some(m => m?.hash === id)), 'No such artifact.', 404);
          return await shelf.send(req, res, id, action);
        }
        if (name === 'api/portfolio') return json(await readPortfolio());
        const row = db.read(),
          s = JSON.parse(row.body);
        // Historical approvals stay in storage. A later retirement also
        // invalidates the workspace's derived calendar and handoff state.
        const policy = conceptPolicy(config);
        for (const d of s.drafts) for (const v of d.variants) {
          if (v.decision?.status === 'approved' && policy.reason(draftConcept(d,v))) {
            delete v.decision;
            v.lane = 'Changes';
          }
        }
        if (name === 'api/notes') return json(s.notes ?? []);
        if (name === 'api/rooms') return json((s.rooms ?? []).map(summary));
        if (name === 'api/safe-zones') return json(zones);
        if (name === 'api/pipeline')
          return json({
            rev: row.rev,
            ...pipeline(s, config.collisionMinutes, url.searchParams.get('brand')),
          });
        if (kind === 'media' && action === 'metadata' && path.length === 3) return json(find(s.media, id));
        if (name === 'api/executive') return json(await executive(config, s, await readPortfolio()));
        if (kind === 'hooks') return json(await hooks(config, find(s.brands, id)));
        if (kind === 'blind') return await stream(req, res, db.files, blindMedia(s, id, action));
        if (kind === 'thumb') {
          const m = find(s.media, id),
            n = Number(action);
          requireValue(Number.isSafeInteger(n) && n >= 0 && n < m.strip, 'No thumbnail.', 404);
          const file = thumb(db.files, m, n);
          requireValue(existsSync(file), 'Rebuild the filmstrip.', 404);
          const bytes = await readFile(file);
          res.writeHead(200, { 'Content-Type': 'image/jpeg' });
          return res.end(bytes);
        }
        if (kind === 'suggest') {
          const note = find(s.notes ?? [], id);
          const target = find(s.media, action);
          const source = find(s.media, note.media);
          return json({ frame: await suggest(db.files, source, target, note.frame) });
        }
        if (name === 'api/reminders') return json({ rev: row.rev, ...reminders(s, now()) });
        if (['api/state', 'api/calendar', 'api/shared'].includes(name)) {
          for (const m of s.media) {
            const path = join(db.files, m.hash);
            m.missing = !existsSync(path) || statSync(path).size !== m.bytes;
          }
        }
        if (name === 'api/shared')
          return json(
            await Promise.all(
              config.sources
                .filter((p) => p.kind === 'shared-channel')
                .map((p) =>
                  sharedChannel(p, s.media).catch(() => ({ id: p.id, label: p.label, unavailable: true })),
                ),
            ),
          );
        if (name === 'api/state')
          return json({
            ...s,
            rooms: (s.rooms ?? []).map(summary),
            zones,
            collisionMinutes: config.collisionMinutes,
            calendar: calendar(s),
            rev: row.rev,
            undo: !!row.previous,
            backups: db.list(),
          });
        if (name === 'api/calendar') return json(calendar(s));
        if (path.length === 2 && kind === 'media') return await stream(req, res, db.files, find(s.media, id));
        if (path.length === 3 && kind === 'drafts' && action === 'dry-run') {
          if (req.headers['if-match']) db.guard(row, req.headers['if-match']);
          await verifyMedia(s, id);
          db.guard(db.read(), String(row.rev));
          return json(preview(s, id));
        }
        if (path.length <= 2 && ['drafts', 'brands', 'media', 'results'].includes(kind))
          return json(id ? find(s[kind], id) : s[kind]);
        requireValue(false, 'Unknown route.', 404);
      }
      if (kind === 'inbox' && path.length === 3) {
        if (method === 'POST' && action === 'archive') {
          requireValue(!viaServe && req.headers['content-type']?.split(';')[0] === 'application/json', 'Use this computer.', 403);
          const input = await body(req);
          const item = (await decisions(true,true)).items.find(i => i.id === id && (!i.archived || i.restorable));
          requireValue(!input?.hash || input.hash === item?.hash, 'This cut changed. Reload the desk.',409);
          requireValue(item, 'No such item.', 404);
          const video = item.cut ? item : undefined;
          const out = db.archive(id, input?.archived !== false, now(), video, item.hash ?? null);
          return json({ ok: true, ...out });
        }
        const expected = req.headers['if-match'];
        const input = await body(req);
        if (input?.action === 'approve')
          requireValue(canApprove(req, port, hosts, approvalOwner),
            'Open ContentOS GUI locally or through your own signed-in Tailscale device to approve.', 403);
        const item = (await decisions(true)).items.find((i) => i.id === id);
        requireValue(item, 'No such item.', 404);
        if (action==='approve') requireValue(!item.blocked && packageReady(item),'Finish the package before approval.',409);
        requireValue(expected !== undefined, 'Provide the last seen decision.', 428);
        const video = item.cut ? item : undefined;
        if (method === 'DELETE' && action === 'decision') {
          requireValue(!item.drafts?.some(d=>['saving','scheduled','posted','saved','check','thumbnail'].includes(d.state)),'Check the platform before undoing this approval.',409);
          const row = db.revert(id, expected, now(),video);
          return json({ rev: row.seq, result: row });
        }
        const manual = action === 'approve-only';
        if (manual) requireValue(video && !item.decision && item.package && input?.action === 'approve','Review the current cut first.',409);
        requireValue(method === 'POST' && (action === 'decide' || manual), 'Unknown route.', 404);
        requireValue(input && typeof input === 'object', 'Expected input.', 400);
        const act = input.action;
        if (act === 'reject') {
          requireValue(video && input.hash === item.hash && String(item.rev) === expected,'That cut changed. Check it again.',409);
          requireValue(typeof input.note === 'string' && input.note.trim(),'Say what needs fixing.');
          const result = db.cuts.record(item,'rejected',input.note,'owner',now());
          return json({rev:item.rev,result});
        }
        requireValue(['approve', 'fix', 'hold', 'note', 'crop'].includes(act), 'Choose approve, fix, hold or note.');
        requireValue(act !== 'approve' || !item.blocked, item.blocked ?? '', 409);
        const approval = act==='approve' && item.package;
        if (act==='approve' && (item.source==='artifact' || approval)) {
          requireValue(packageReady(item) && input.plan===item.plan && input.hash===item.hash && input.packageHash===approval.signature &&
            item.cut?.state!=='posted','Review the latest file and upload details.',409);
        }
        const note = input.note == null ? null : String(input.note).trim().slice(0, 500);
        requireValue(!['fix', 'note'].includes(act) || note, 'Add a one-line note.');
        const unit = (v) => v == null || (Number.isFinite(v) && v >= 0 && v <= 1);
        requireValue(input.seconds == null || (Number.isFinite(input.seconds) && input.seconds >= 0), 'Check time.');
        requireValue(unit(input.x) && unit(input.y), 'Check point.');
        // A crop preset is a local framing note for the vertical cut. It renders and sends nothing.
        requireValue(act !== 'crop' || Number.isFinite(input.x), 'Check the crop position.');
        const key = typeof input.key === 'string' && /^[\w-]{8,80}$/.test(input.key) ? input.key : randomUUID();
        const hashes = [item.hash, ...(item.takes ?? []).map((t) => t.hash)].filter(Boolean);
        requireValue(input.hash == null || hashes.includes(input.hash), 'That version changed. Review the new one.', 409);
        const row = db.decide(id, expected, {
          key,
          packageHash:approval?.signature,
          action: act,
          hash: hashes.includes(input.hash) ? input.hash : (item.hash ?? null),
          note,
          seconds: input.seconds ?? null,
          x: input.x ?? null,
          y: input.y ?? null,
          author: config.operator.label,
          at: now(),
        },video);
        if (!manual && approval && row.seq>Number(expected) && !row.revoked && !item.decision && row.packageHash===approval.signature)
          outbox.start(item,row.seq);
        return json({ rev: row.seq, result: row });
      }
      const rev = req.headers['if-match'];
      requireValue(rev !== undefined, 'Provide the last saved revision.', 428);
      const row = db.read();
      db.guard(row, rev);
      if (name === 'api/media' && method === 'POST') {
        const brand = url.searchParams.get('brand');
        const b = find(JSON.parse(row.body).brands, brand);
        const item = await receive(req, db.files, url.searchParams.get('name'), brand, config.tools.ffprobe);
        await analyze(config, db.files, item, b);
        return json(
          db.commit(rev, (s) => {
            s.media.push(item);
            return item;
          }),
          201,
        );
      }
      const input = await body(req);
      if (kind === 'drafts' && ((method === 'POST' && !id) || (method === 'PUT' && id && !action)) && input) {
        // The legacy workspace stores only its own draft schema. Inspect
        // incoming concept metadata before that projection can discard it.
        const policy = conceptPolicy(config);
        for (const variant of Array.isArray(input.variants) ? input.variants : []) {
          const reason = policy.reason({...input,id:id ?? input.id,vertical:input.brand,post:variant});
          requireValue(!reason,reason,409);
        }
      }
      if (method === 'POST') {
        requireValue(input && typeof input === 'object', 'Expected input.', 400);
        if (['rooms', 'media', 'drafts'].includes(kind) && ['generate', 'analyze', 'ballot'].includes(action))
          requireValue(path.length === 3, 'Unknown route.', 404);
        if (name === 'api/notes') {
          if (input.from) {
            const s = JSON.parse(row.body),
              note = find(s.notes ?? [], input.from),
              m = find(s.media, input.media);
            const proposed = await suggest(db.files, find(s.media, note.media), m, note.frame);
            requireValue(
              proposed !== null && proposed === input.frame,
              'No unique frame match. Keep the original unlinked.',
            );
          }
          return json(db.commit(rev, (s) => comment(s, input, config.operator.label)));
        }
        if (name === 'api/rooms') return json(db.commit(rev, (s) => room(s, input)));
        if (kind === 'rooms' && action === 'ballot') return json(db.commit(rev, (s) => ballot(s, id, input)));
        if (kind === 'media' && action === 'analyze') {
          const s = JSON.parse(row.body),
            m = find(s.media, id),
            file = join(db.files, m.hash);
          requireValue((await checksum(file)) === m.hash, 'Restore the original media.', 409);
          Object.assign(m, await probe(file, config.tools.ffprobe));
          await analyze(config, db.files, m, find(s.brands, m.brand));
          return json(db.commit(rev, (state) => Object.assign(find(state.media, id), m)));
        }
        if (kind === 'drafts' && action === 'generate') {
          const rows = await generate(config, db.files, JSON.parse(row.body), id, input);
          if (!rows.length) {
            db.guard(db.read(), rev);
            return json({ rev: row.rev, result: { id, count: 0 } });
          }
          return json(
            db.commit(rev, (s) => {
              const d = find(s.drafts, id);
              for (const { video, variant } of rows) {
                s.media.push(video);
                d.variants.push(variant);
              }
              d.version++;
              return { id, count: rows.length };
            }),
          );
        }
        if (kind === 'drafts' && path[3] === 'review' && input?.status === 'approved') {
          const state = JSON.parse(row.body);
          await verifyMedia(state, id, action);
          const d = find(state.drafts,id);
          const reason = conceptPolicy(config).reason(draftConcept(d,d.variants.find(v=>v.platform===action)));
          requireValue(!reason,reason,409);
        }
        if (name === 'api/backups') return json(await db.backup(rev), 201);
        if (name === 'api/undo') return json(await db.recover(rev));
        if (kind === 'backups' && id && action === 'restore' && path.length === 3)
          return json(await db.recover(rev, id));
      }
      json(db.commit(rev, (s) => mutate(s, method, path, input)));
    } catch (e) {
      if (res.headersSent || res.destroyed) return res.destroy();
      json(
        { error: e.status ? e.message : 'Storage operation failed. Check disk space and files.' },
        e.status ?? 500,
      );
    }
  });
  server.requestTimeout = 0; // long local master uploads
  server.on('close', outbox.close);
  server.on('close', db.close);
  server.on('close', meta.close);
  server.on('close', videos.close);
  server.once('listening', edit.startDelivery);
  server.once('listening', ()=>{
    const timer=setInterval(db.cuts.refresh,5000).unref();
    server.once('close',()=>clearInterval(timer));
  });
  server.on('close', edit.close);
  // Only the live entry point starts the timer. Tests and scratch servers never dispatch.
  server.checkComments=meta.dueComments;
  let liveTimers = false, commentsTimer = null, checkingComments = false;
  function syncCommentsTimer() {
    if (!liveTimers) return;
    const connected = meta.status().state === 'connected';
    if (connected && !commentsTimer) {
      commentsTimer = setInterval(async () => {
        if (checkingComments) return;
        checkingComments = true;
        try { await meta.dueComments(); } catch { console.warn('Check scheduled comments.'); }
        finally { checkingComments = false; }
      }, 60000);
      commentsTimer.unref();
    } else if (!connected && commentsTimer) {
      clearInterval(commentsTimer);
      commentsTimer = null;
    }
  }
  server.once('close', () => {
    liveTimers = false;
    if (commentsTimer) { clearInterval(commentsTimer); commentsTimer = null; }
  });
  server.startNudges = () => {
    liveTimers = true;
    syncCommentsTimer();
    if (!config.nudge?.enabled) return;
    const run = () => nudge.tick().catch(() => console.warn('Reminder check failed. Will try again later.'));
    run();
    const timer = setInterval(run, 60000);
    timer.unref();
    server.once('close', () => clearInterval(timer));
  };
  server.prewarm = shelf.prewarm;
  return server;
}
if (isMain(import.meta.url)) {
  requireNode24();
  const config = loadConfig(process.cwd());
  let cliPort;
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port' && argv[i + 1]) cliPort = Number(argv[++i]);
    else if (argv[i].startsWith('--port=')) cliPort = Number(argv[i].slice(7));
  }
  const port = cliPort ?? Number(process.env.PORT ?? config.server.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error('Choose a valid port between 1 and 65535.');
    process.exit(1);
  }
  const serveHost = process.env.CONTENTOS_SERVE_HOST;
  const approvalOwner = serveOwner(serveHost === undefined ? config.server.allowedHosts : [serveHost]);
  const desk = createDesk(undefined, { config, serveHost, approvalOwner });
  desk.on('error', (err) => {
    if (err?.code === 'EADDRINUSE') {
      console.error(
        'Port ' + port + ' is already in use on ' + config.server.host + '. Stop the other copy, or start on another port: node server/index.mjs --port ' + (port + 1),
      );
    } else {
      console.error('Could not start ContentOS GUI: ' + (err?.message || 'unknown error'));
    }
    process.exit(1);
  });
  desk.listen(
    port,
    config.server.host,
    function () {
      this.prewarm();
      this.startNudges();
      console.log(
        'ContentOS GUI • http://' + config.server.host + ':' + this.address().port + '/',
      );
    },
  );
}
