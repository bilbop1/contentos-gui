import { readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { plain } from './blockers.mjs';

const normalize = s => String(s).normalize('NFKC').replace(/[\u200b-\u200d\ufeff]/g,'').trim().toLowerCase();
const word = s => typeof s === 'string' && s.trim();
const rawFields = new WeakMap();
const rendering = /^(?:artwork|design|layout|template|renderer|render|draw|drawing|overlay|pillow|image|text_overlay|graphic|typography|card|canvas|format|generator|watermark|has_overlay|uses_pillow|visual)(?:_.*|Id|Kind|Type|Class|Engine|Style|Overlay)?$/i;

// Match the original creative fields, before shortening them for the desk.
// Keep the adapter, sidecar, paths and supporting records out of API responses.
export function rememberConcept(item, ...sources) {
  rawFields.set(item, sources);
}

function fields(item) {
  const ids = new Set(), lines = [];
  const collect = (value, key) => {
    if (value == null) return;
    if (Array.isArray(value)) return value.forEach(v => collect(v,key));
    if (typeof value === 'object') {
      for (const [k,v] of Object.entries(value)) if (k !== 'ruled_out_cliches') collect(v,k);
      return;
    }
    if (typeof value === 'boolean' && rendering.test(key)) {
      const name = normalize(key.replace(/([a-z])([A-Z])/g,'$1_$2'));
      if (value) lines.push(name,name.replace(/[_-]+/g,' '));
      return;
    }
    const text = normalize(value);
    if (/(?:id|slug|concept|ids|project|tags)$/i.test(key)) {
      ids.add(text);
      ids.add(text.split('.').at(-1));
    }
    lines.push(text);
    if (rendering.test(key) || /^(?:kind|type|style|engine)$/i.test(key)) {
      // File producers use both slugs and human-readable renderer names.
      lines.push(text.replace(/[_-]+/g,' '), text.replace(/[ -]+/g,'_'));
    }
  };
  // Reviewer feedback and comparison targets describe other work too.
  for (const source of [item,...(rawFields.get(item) ?? [])]) {
    for (const [key,value] of Object.entries(source ?? {})) {
      if (rendering.test(key) || /^(?:id|slug|project|projectId|rendered_by|generated_by|legacyIds|(?:item|post|source|asset)_ids?|source|content|prompt|title|subtitle|copy|text|caption|description|comment|pinnedComment|tags|keywords|archetype|aesthetic|style|hook|provenance|metadata|meta|brief|creative|viral_edge_vs_rival|.*concept.*|.*genome.*)$/i.test(key))
        collect(value,key);
      if (key === 'post') {
        const { gate, receipts, evidence, ...creative } = value ?? {};
        collect(creative,key);
      }
    }
  }
  return {ids, text:lines.join('\n')};
}

function compile(raw, source) {
  const data = JSON.parse(raw.replace(/^\uFEFF/,''));
  if (data?.schema_version !== 1 || !Array.isArray(data.killed_concepts) || !data.killed_concepts.length) throw Error();
  const rules = data.killed_concepts.map(row => {
    const {id, scope = 'global', banned_ids:ids = [], banned_patterns:patterns = [], banned_hashes:hashes = []} = row;
    if (!word(id) || !word(scope) || !Array.isArray(ids) || !Array.isArray(patterns) ||
        !Array.isArray(hashes) || !hashes.every(h=>typeof h === 'string' && /^[0-9a-f]{64}$/i.test(h)) ||
        !ids.every(word) || !patterns.every(word) || !(ids.length + patterns.length + hashes.length)) throw Error();
    return {scope:normalize(scope), hashes:new Set(hashes.map(normalize)), ids:[normalize(id), ...ids.map(normalize)],
      patterns:patterns.map(p => new RegExp(p,'i')),
      reason:'This concept is permanently retired (' + plain(id,80) + '). ' +
        plain(row.replacement_mandate || 'Choose a different concept.',160)};
  });
  return {
    source, revision:createHash('sha256').update(raw).digest('hex'),
    reason(item) {
      const {ids,text} = fields(item);
      const channel = normalize(item.vertical ?? item.brand ?? '').replace(/^folder-/,'');
      if (channel) for (const id of [...ids]) ids.add(channel+'.'+id);
      const media = [item,item.master,...(Array.isArray(item.takes) ? item.takes : [])]
        .flatMap(m=>[m?.hash,m?.sha256,m?.expectedHash]).filter(word).map(normalize);
      return rules.find(r => (r.scope === 'global' || !channel || r.scope === channel) &&
        (media.some(hash=>r.hashes.has(hash)) || r.ids.some(id=>ids.has(id)) || r.patterns.some(pattern => pattern.test(text))))?.reason ?? null;
    },
  };
}

// Only an absent file may fall back. Corruption or a permissions error must
// never silently activate an older set of rules.
function readPolicy({killedConcepts, killedConceptsSnapshot} = {}) {
  if (!killedConcepts && !killedConceptsSnapshot)
    return {source:'unconfigured', revision:null, reason:()=>null};
  for (const [file,source] of [[killedConcepts,'registry'],[killedConceptsSnapshot,'snapshot']]) {
    if (!file) continue;
    try {
      const st = statSync(file);
      if (!st.isFile() || st.size > 1024*1024) throw Error();
      return compile(readFileSync(file,'utf8'),source);
    } catch (e) {
      if (e.code !== 'ENOENT') break;
    }
  }
  return {source:'unavailable',revision:'unavailable',
    reason:()=> 'The retired concepts list could not be checked. Repair it before review.'};
}

// Local retirements can only add restrictions. A configured overlay must
// remain readable even when the shared registry falls back to its snapshot.
export function conceptPolicy(config = {}) {
  const main = readPolicy(config);
  if (!config.killedConceptsLocal || main.source === 'unavailable') return main;
  const local = readPolicy({killedConcepts:config.killedConceptsLocal});
  if (local.source === 'unavailable') return local;
  return {
    source:main.source === 'unconfigured' ? 'local' : main.source,
    revision:createHash('sha256').update([main.revision,local.revision].join(':')).digest('hex'),
    reason:item=>main.reason(item) || local.reason(item),
  };
}

export function draftConcept(draft, variant) {
  return {id:draft.id, vertical:draft.brand, title:draft.title, project:draft.project, caption:draft.caption, metadata:draft.metadata,
    concept:draft.concept, post:variant};
}
