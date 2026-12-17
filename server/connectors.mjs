import { formats, checks } from '../studio/rules.mjs';

// Local previews only. These adapters hold no credentials and can never publish.
// The one official publishing path is the gated Meta connector in ./connectors/meta.mjs.
export function adapter(platform, prepare, credentialRef) {
  const { network } = formats[platform];
  return Object.freeze({
    network,
    credentialRef,
    connected: false,
    dryRun(variant, media) {
      if (variant.platform !== platform) throw Error('Mismatched adapter');
      return {
        network,
        platform,
        delivery: 'disabled',
        issues: checks(variant, media),
        payload: { account: variant.handle, mediaHash: media?.hash ?? null, ...prepare(variant) },
      };
    },
  });
}

const video = (v) => ({ title: v.title, description: v.caption });
export const connectors = Object.freeze({
  long: adapter('long', video, 'youtube.oauth'),
  shorts: adapter('shorts', video, 'youtube.oauth'),
  reels: adapter('reels', (v) => ({ caption: v.caption, firstComment: v.comment }), 'instagram.oauth'),
  page: adapter('page', (v) => ({ message: v.caption, firstComment: v.comment }), 'facebook.page'),
  tiktok: adapter('tiktok', (v) => ({ description: v.caption }), 'tiktok.oauth'),
  x: adapter('x', (v) => ({ text: v.caption }), 'x.oauth'),
});
