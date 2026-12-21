import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeprecated } from '../passes.mjs';

const files = async (path) =>
  readdir(path, { withFileTypes: true })
    .then((rows) => rows.filter((r) => r.isFile()).map((r) => r.name))
    .catch((e) => {
      if (e.code === 'ENOENT') return [];
      throw e;
    });
const json = async (file) => JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
const digest = /^[0-9a-f]{64}$/;
const safe = /^[\w.-]+$/;

// Never resolve a path supplied by an episode or a review. Only hashes identify local media.
export async function episodeManifests({ repo }) {
  const dir = join(repo, 'contentos');
  const episodes = new Map();
  for (const path of [join(repo, 'episodes'), join(dir, 'episodes')]) {
    for (const file of await files(path)) {
      if (!file.endsWith('.json')) continue;
      const e = await json(join(path, file));
      const key = e.episode ?? e.episode_id;
      if (typeof key !== 'string' || !safe.test(key)) continue;
      episodes.set(key,e);
    }
  }
  return episodes;
}

export async function sharedChannel({ id, repo, label }, media = []) {
  const dir = join(repo, 'contentos');
  const episodes = new Map();
  for (const [key,e] of await episodeManifests({repo})) {
    const cuts = [];
    for (const ref of e.cuts ?? []) {
      const hash = ref?.hash ?? ref;
      if (!digest.test(hash)) throw Error('Invalid cut');
      const cut = await json(join(dir, 'cuts', hash + '.json'));
      if (cut.hash !== hash) throw Error('Cut mismatch');
      const reviews = [],
        path = join(dir, 'reviews', hash);
      for (const name of await files(path)) {
        if (!safe.test(name) || !name.endsWith('.jsonl')) continue;
        const lines = (await readFile(join(path, name), 'utf8')).split(/\r?\n/).filter(Boolean);
        for (const line of lines) {
          const { id, cutHash, text, frame, seconds, status, replyTo } = JSON.parse(line);
          if (cutHash !== hash || !Number.isSafeInteger(frame) || frame < 0) throw Error('Review mismatch');
          reviews.push({ id, author: name.slice(0, -6), frame, seconds, text, status, replyTo });
        }
      }
      cuts.push({
        hash,
        label: cut.label,
        bytes: cut.bytes,
        reviews,
        media: media.find((m) => m.hash === hash && !m.missing)?.id ?? null,
      });
    }
    const lifecycle = isDeprecated(e) ? (e.shelved || e.status==='shelved' || e.lifecycle==='shelved' ? 'shelved' : 'deprecated') : null;
    episodes.set(key, { episode: key, cuts, ...(lifecycle ? {lifecycle} : {}) });
  }
  return { id, label, episodes: [...episodes.values()] };
}
