import Ajv from 'ajv';
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const readJSON = (path) => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
const load = (file) => readJSON(join(root, 'config', file + '.json'));
export const defaults = load('defaults');
const ajv = new Ajv({ strict: true, ownProperties: true });
const validate = ajv.compile(load('schema'));
const card = ajv.compile(load('brand.schema'));
export const exactHost = (host) => typeof host === 'string' && /^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(host);

export function loadConfig(base = root, override = process.env.CONTENTOS_LOCAL) {
  const path = override ? resolve(base, override) : join(base, 'local/config.json');
  const alt = join(base, 'local/operator.json');
  const file = override || existsSync(path) ? path : alt;
  const personal = join(base, 'contentos.config.json');
  const existing = override || existsSync(file);
  const activeFile = existing ? file : existsSync(personal) ? personal : null;
  const raw = existing ? readJSON(file) : existsSync(personal) ? readJSON(personal) : {};
  // An existing operator keeps all private adapters. Only reminders can be added separately.
  if (!override && existing && existsSync(personal) && !raw.nudge) raw.nudge = readJSON(personal).nudge;
  if (!raw || Array.isArray(raw) || typeof raw !== 'object') throw Error('Invalid overlay');
  const c = { ...structuredClone(defaults), ...raw };
  if (raw.artifacts === null) delete c.artifacts;
  for (const k of ['operator', 'server', 'tools'])
    if (raw[k] && typeof raw[k] === 'object' && !Array.isArray(raw[k])) c[k] = { ...defaults[k], ...raw[k] };
  new Intl.DateTimeFormat('en-US',{timeZone:c.operator.timeZone});
  if (!validate(c)) throw Error(ajv.errorsText(validate.errors));
  if (!c.server.allowedHosts.every(exactHost)) throw Error('Expected exact Serve hostname');
  const ids = new Set();
  for (const s of c.sources) {
    if (!s[s.kind === 'manifest' ? 'path' : s.kind === 'module' ? 'module' : 'repo'] || ids.has(s.id))
      throw Error('Missing source location or duplicate id');
    ids.add(s.id);
    for (const k of ['repo', 'path', 'module']) if (s[k]) s[k] = resolve(base, s[k]);
  }
  for (const k of ['path', 'module']) if (c.queue[k]) c.queue[k] = resolve(base, c.queue[k]);
  for (const k of ['dataDir', 'denylist', 'hookPlaybook', 'executive', 'artifacts', 'editProjects', 'editCapture', 'hyperframes', 'killedConcepts']) if (c[k]) c[k] = resolve(base, c[k]);
  const snapshot = join(base,'local','KILLED-CONCEPTS.json');
  if (!c.killedConcepts && existsSync(join(base,'KILLED-CONCEPTS.json')))
    c.killedConcepts = join(base,'KILLED-CONCEPTS.json');
  if (c.killedConceptsLocal) c.killedConceptsLocal = resolve(base,c.killedConceptsLocal);
  if (c.killedConceptsSnapshot) c.killedConceptsSnapshot = resolve(base,c.killedConceptsSnapshot);
  else if (c.killedConcepts || existsSync(snapshot)) c.killedConceptsSnapshot = snapshot;
  if (c.attentionLedger) c.attentionLedger = resolve(base,c.attentionLedger);
  if (c.yieldLedgers) c.yieldLedgers = c.yieldLedgers.map(p => ({
    ...p,path:resolve(base,p.path),...(p.snapshot && {snapshot:resolve(base,p.snapshot)})
  }));
  if (c.leadDelivery) for (const key of ['cli', 'database']) c.leadDelivery[key] = resolve(base, c.leadDelivery[key]);
  if (c.watchFolders) {
    c.watchFolders = c.watchFolders.map((p) => resolve(base, p));
    delete c.artifacts;
  }
  c.mediaRoots = c.mediaRoots.map((x) => resolve(base, x));
  if (c.rivalPools) c.rivalPools = c.rivalPools.map((p) => ({ ...p, path: resolve(base, p.path) }));
  if (c.blockers) {
    c.blockers.path = resolve(base, c.blockers.path);
    c.blockers.packets = (c.blockers.packets ?? []).map((p) => ({ ...p, path: resolve(base, p.path) }));
  }
  c.cards = c.brands.map((path) => {
    const b = readJSON(resolve(base, path));
    if (!card(b)) throw Error(ajv.errorsText(card.errors));
    for (const [x, y, w, h] of Object.values(b.focalRegions ?? {}))
      if (!w || !h || x + w > 1 || y + h > 1) throw Error('Invalid focal region');
    if (b.hookPlaybook && b.hookPlaybook !== 'default') b.hookPlaybook = resolve(base, b.hookPlaybook);
    return b;
  });
  if (new Set(c.cards.map((b) => b.id)).size !== c.cards.length) throw Error('Duplicate brand id');
  Object.defineProperties(c, {
    _configFile: { value: activeFile, enumerable: false, configurable: true },
    _configBase: { value: base, enumerable: false, configurable: true },
  });
  return c;
}
export function display(c) {
  return {
    label: c.operator.label,
    brands: c.cards.map(({ id, name }) => ({ id, name })),
    sources: c.sources.map(({ id, label }) => ({ id, label })),
    collisionMinutes: c.collisionMinutes,
  };
}
