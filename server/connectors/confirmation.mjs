import { randomBytes } from 'node:crypto';
import { requireValue as check } from '../model.mjs';

// Each click consumes its predecessor. The original deadline never slides.
export function confirmations(now) {
  const pending = new Map();
  function issue(signature, visibility, step, expires = now() + 120000) {
    for (const [id, entry] of pending) if (entry.expires <= now()) pending.delete(id);
    const id = randomBytes(24).toString('hex');
    pending.set(id, { signature, visibility, step, expires });
    return visibility === 'public' && step < 3 ? { challenge:id, step, expires } : { confirmToken:id, expires };
  }
  function consume(id, signature, visibility, step) {
    const entry = pending.get(id);
    pending.delete(id);
    check(entry && entry.expires > now() && entry.signature === signature &&
      entry.visibility === visibility && entry.step === step, 'Confirmation expired or changed. Start again.',409);
  }
  return {
    begin: (signature, visibility) => issue(signature, visibility, 0),
    advance({ challenge, step }, signature) {
      check([1,2,3].includes(step), 'Choose the next confirmation.',400);
      const expires = pending.get(challenge)?.expires;
      consume(challenge, signature, 'public', step - 1);
      return issue(signature, 'public', step, expires);
    },
    finish: (id, signature, visibility) => consume(id, signature, visibility, visibility === 'public' ? 3 : 0),
    clear: () => pending.clear(),
  };
}
