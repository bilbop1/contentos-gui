// Sample artifact adapter for a fresh install. Fictional studios and offline artwork only.
// Copy this file into ignored local/adapters/, point it at approved folders and set
// "artifacts" in local/config.json. Return file locations only from read(); the desk keys
// every file by SHA-256 and never sends a location to the browser.
import { fileURLToPath } from 'node:url';

const sample = (name) => fileURLToPath(new URL('./samples/' + name, import.meta.url));

export async function read() {
  return {
    verticals: [
      { id: 'sample-motors', label: 'Northlight Motors', priority: 1, tagline: 'Sample · cinematic drive series', sample: true },
      { id: 'sample-kitchen', label: 'Harbor Kitchen', priority: 2, tagline: 'Sample · recipe cards', sample: true },
      { id: 'sample-fjord', label: 'Fjord Signal', priority: 3, tagline: 'Sample · vertical teasers', sample: true },
    ],
    items: [
      {
        id: 'night-run',
        vertical: 'sample-motors',
        title: 'Night run',
        subtitle: 'Coastal highway at last light',
        file: sample('night-run.svg'),
        owner: true,
        status: { tone: 'pass', label: 'Ready' },
        receipt: 'Beat the top rival 3 of 4, blind',
        verdict: "This one's ready. It beat the strongest sample rival 3 of 4 in a blind test. Approving doesn't post it, it just marks it good to go.",
        ifSkipped: 'The episode keeps its placeholder cover.',
        receipts: [
          { label: 'Blind test', value: 'Won 3 of 4', tone: 'pass' },
          { label: 'Rights', value: 'Our own artwork', tone: 'pass' },
        ],
        recommendation: { action: 'approve', label: 'Approve the cover', why: "It won with the sides swapped too, so the order wasn't doing the work." },
        post: {
          platform: 'youtube',
          account: 'Northlight Motors',
          title: 'Night Run: the coast road at last light',
          copyStatus: 'Sample copy',
          provenance: 'Our own artwork that ships with the sample',
          rights: { tone: 'pass', label: 'Original', line: 'No third-party image' },
          gate: [{ rule: 'Beats the rival', tone: 'pass', note: 'Won 3 of 4, blind' }],
        },
      },
      {
        id: 'stew-card',
        vertical: 'sample-kitchen',
        title: 'Harbor stew',
        subtitle: 'Recipe card for the feed',
        file: sample('kitchen-card.svg'),
        owner: true,
        status: { tone: 'hold', label: 'Needs recipe' },
        receipt: "The recipe isn't in the caption yet",
        verdict: "The card looks done, but the caption is only a hook. The recipe steps still need to go in before it's worth approving.",
        ifSkipped: 'The card waits here without a recipe.',
        recommendation: { action: 'fix', label: 'Add the recipe to the caption', note: 'Write the recipe steps into the caption.' },
        post: {
          platform: 'facebook',
          account: 'Harbor Kitchen',
          copy: 'One pot, one hour and whatever the harbor had that morning.',
          comment: 'Use the stock from the shells if you have it.',
          copyStatus: 'Sample hook',
          provenance: 'Our own artwork that ships with the sample',
          rights: { tone: 'pass', label: 'Original', line: 'No third-party image' },
          gate: [{ rule: 'Recipe in the caption', tone: 'hold', note: 'Only the hook so far' }],
        },
      },
      {
        id: 'aurora-teaser',
        vertical: 'sample-fjord',
        title: 'Aurora teaser',
        subtitle: 'Vertical cover for Shorts',
        file: sample('fjord-teaser.svg'),
        owner: false,
        status: { tone: 'run', label: 'In review' },
        receipt: 'Being reviewed with the sound on',
        verdict: 'An agent is watching this teaser with the sound on. Nothing for you to do yet.',
        recommendation: { action: 'hold', label: 'Wait for the review' },
        post: { platform: 'shorts', account: 'Fjord Signal', copyStatus: 'Sample', provenance: 'Our own artwork' },
      },
    ],
    agents: [{ vertical: 'sample-fjord', who: 'Sample agent', line: 'Watching the teaser with the sound on', at: Date.now() - 4 * 60000 }],
  };
}
