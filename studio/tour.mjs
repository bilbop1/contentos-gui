import { h, icon } from './ui.mjs';

// Guided walkthrough. It drives the real desk through quiet navigation and read-only requests.
// While it runs a full-screen layer takes every click and key, so nothing under it can be
// decided, voted, cropped or typed. It never calls a decision route.
const DONE = 'contentos_tour_done';
const seen = () => {
  try {
    return window.localStorage.getItem(DONE);
  } catch {
    return 'unavailable';
  }
};
const mark = (v) => {
  try {
    window.localStorage.setItem(DONE, v);
  } catch {
    // Private windows may refuse storage. The tour still runs.
  }
};
export const tourWanted = (loc = window.location) => /^\/tut\/?$/.test(loc.pathname) || new URLSearchParams(loc.search).get('tut') === '1';

const HOLES = 3;
const small = () => !!window.matchMedia?.('(max-width: 720px)').matches;
const names = (list) => (list.length > 1 ? list.slice(0, -1).join(', ') + ' and ' + list.at(-1) : (list[0] ?? ''));

// Each step names what to show (enter), what to light up (targets, first group leads) and two
// plain sentences. A group is one spotlight around every visible element it lists.
function script(c) {
  const video = () => {
    const list = c.items().filter((i) => i.kind === 'video');
    return [...list].sort((a, b) => (b.takes?.length ?? 0) - (a.takes?.length ?? 0))[0] ?? c.items()[0];
  };
  const post = () => {
    const list = c.items().filter((i) => i.modes?.includes('post'));
    const fb = list.filter((i) => i.post?.platform === 'facebook');
    return fb.find((i) => i.owner && i.post.gate?.length) ?? fb[0] ?? list[0] ?? c.items()[0];
  };
  const stage = (pick, mode) => () => {
    const i = pick();
    if (!i) return c.home();
    c.closeLayer();
    c.nav(c.stageHash(i.id, mode));
  };
  const lacks = (mode, text) => () => (document.querySelector('#stage .stage.m-' + mode) ? '' : text);
  const noVideo = 'No video cut is on this desk yet, so this view appears once one lands.';
  return [
    {
      title: 'Your review queue',
      body: 'Approve saves private video drafts and uses your chosen setting for an unlocked Facebook Page. You have five seconds to undo.',
      enter: c.home,
      top: true,
      targets: [['.now-head', '.nodes-m'], ['.z-needs .lane']],
      alt: [['.now-head']],
      cap: true,
      place: 'bottom',
    },
    {
      title: 'Flick to decide',
      body: () =>
        `${small() ? 'Tap the main button, or press and hold any card' : 'Click the main button, or right-click or hold any card'} to flick Approve, Fix, Hold, or Compare. Every call waits 5 seconds before saving, so one ${small() ? 'tap' : 'click'} on Undo cancels it cleanly.`,
      enter: () => {
        c.home();
        c.showRadialDemo?.();
      },
      leave: () => c.hideRadialDemo?.(),
      dock: 'top',
      targets: [['.card.call', '.radial.demo .rad-wheel']],
      alt: [['.card.call .foot'], ['.view .card']],
      place: 'right',
      demo: `<div class="tc-demo" aria-hidden="true"><svg class="ring" viewBox="0 0 20 20"><circle cx="10" cy="10" r="8"/><circle class="run" cx="10" cy="10" r="8"/></svg><span>Approved · saving in 5s</span><span class="tc-undo">${icon('undo')}Undo</span></div><p class="tc-fine">Preview only. Nothing was approved.</p>`,
    },
    {
      title: 'Full-screen Stage & takes',
      body: () => {
        const n = video()?.takes?.length ?? 0;
        return `${small() ? 'Tap' : 'Click'} any card to inspect full screen, scrub the timeline, or switch ${n > 1 ? 'all ' + n + ' takes' : 'takes'} below. Open Details ${small() ? 'below' : 'on the right'} whenever you want the checks behind a cut.`;
      },
      enter: () => {
        stage(video, 'cut')();
        document.querySelector('#stage .r-more')?.setAttribute('open', '');
      },
      leave: () => document.querySelector('#stage .r-more')?.removeAttribute('open'),
      targets: [['#stage .transport', '#stage .strip'], ['#stage .r-verdict']],
      alt: [['#stage .viewer']],
      place: 'top',
      miss: lacks('cut', noVideo),
    },
    {
      title: 'Blind A/B compare',
      body: () =>
        `Two takes play side by side in sync with their names hidden until you vote. ${small() ? 'Tap' : 'Click'} Pick A, Pick B, or Neither to judge purely on what looks best.`,
      enter: stage(video, 'compare'),
      targets: [['#stage .viewer.cmp']],
      alt: [['#stage .viewer']],
      place: 'right',
      miss: lacks('compare', 'Compare appears automatically whenever a cut has two active takes or a rival to test against.'),
    },
    {
      title: '9:16 vertical crop',
      body: () =>
        `Drag the frame on the source to punch in for Shorts, Reels, or TikTok with live safe-zone overlays. ${small() ? 'Tap' : 'Click'} Save to keep the framing preset on this desk.`,
      enter: stage(video, 'crop'),
      targets: [['#stage .crop-col.src'], ['#stage .crop-col.out']],
      alt: [['#stage .viewer']],
      place: 'right',
      miss: lacks('crop', noVideo),
    },
    {
      title: 'See it the way the feed will',
      body: () =>
        `Check the real feed card, full caption, and pinned comment ${small() ? 'stacked right here' : 'side by side'} before signing off. Rights and safety checks sit right above the approve button.`,
      enter: stage(post, 'post'),
      targets: [['#stage .post-grid'], ['#stage .gate-dock'], ['#stage .r-prov']],
      alt: [['#stage .viewer']],
      place: 'right',
      miss: lacks('post', 'No post is on this desk yet, so this view appears once one lands.'),
    },
    {
      title: 'Live machines & hands-off work',
      body: () => {
        const list = [...new Set([...document.querySelectorAll('.lease .node b, .nodes-m .node b')].map((b) => b.textContent))];
        return `See what ${list.length ? names(list) : 'your machines'} ${list.length === 1 ? 'is' : 'are'} rendering up top, while hands-off agent work stays down below. ${small() ? 'Tap the agents chip up top' : 'Click Show on the bottom bar'} any time to watch live progress.`;
      },
      enter: c.home,
      targets: [['.z-held .zone-h', '.z-held .lane', '.z-agents .zone-h', '.z-agents .lane'], ['#agents .agents-bar'], ['.pulse .lease']],
      alt: [['.pulse .lease', '.pulse .agents-chip'], ['#agents .agents-bar']],
      cap: true,
      place: 'top',
    },
    {
      title: 'Free Facebook publishing ($0/mo)',
      body: "This posts through Facebook's own API with no monthly fee. It stays off and sends nothing until you paste your keys and arm it yourself.",
      enter: () => {
        c.home();
        c.openMeta();
      },
      targets: [['#layer .mg-form'], ['#layer .mg-state', '#layer .mg-note']],
      alt: [['#layer .panel']],
      place: 'top',
    },
  ];
}

export function createTour(ctx) {
  let root = null,
    card = null,
    list = [],
    n = 0,
    turn = 0,
    raf = 0,
    last = 0,
    still = 0,
    sig = '',
    ready = false,
    restore = null,
    shown = null; // the lead element last scrolled into view
  const heights = new Map(); // card height per width for the step on screen
  const skipped = new Set();
  const cur = Array.from({ length: HOLES }, () => ({ x: 0, y: 0, w: 0, h: 0, o: 0 }));
  const calm = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const vw = () => document.documentElement.clientWidth || window.innerWidth;
  const vh = () => window.innerHeight;
  const layout = () => document.documentElement.clientWidth > 0;
  const narrow = () => vw() <= 720;
  const active = () => !!root;

  // ---------- geometry ----------
  // The part of an element a person can actually see: clipped by every scrolling ancestor.
  function visible(el) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    let [x1, y1, x2, y2] = [r.left, r.top, r.right, r.bottom];
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const s = window.getComputedStyle(p);
      if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
      const q = p.getBoundingClientRect();
      x1 = Math.max(x1, q.left);
      y1 = Math.max(y1, q.top);
      x2 = Math.min(x2, q.right);
      y2 = Math.min(y2, q.bottom);
    }
    return x2 - x1 > 1 && y2 - y1 > 1 ? { x: x1, y: y1, w: x2 - x1, h: y2 - y1 } : null;
  }
  function first(sel) {
    for (const el of document.querySelectorAll(sel)) {
      if (root?.contains(el)) continue;
      if (!layout() || el.getBoundingClientRect().width) return el;
    }
    return null;
  }
  function group(sels) {
    let box = null;
    for (const sel of sels) {
      const el = first(sel);
      const r = el && visible(el);
      if (!r) continue;
      box = box
        ? { x: Math.min(box.x, r.x), y: Math.min(box.y, r.y), w: Math.max(box.x + box.w, r.x + r.w) - Math.min(box.x, r.x), h: Math.max(box.y + box.h, r.y + r.h) - Math.min(box.y, r.y) }
        : r;
    }
    return box;
  }
  const groups = (step) => {
    const lead = step.targets?.[0];
    return lead && lead.some(first) ? step.targets : (step.alt ?? []);
  };
  // Spotlights for this frame, padded and kept on screen.
  function measure(step) {
    const W = vw(),
      H = vh();
    const out = [];
    for (const g of groups(step).slice(0, HOLES)) {
      const r = group(g);
      if (!r) continue;
      const pad = 6;
      const x = Math.max(4, r.x - pad),
        y = Math.max(4, r.y - pad);
      const w = Math.min(W - 4, r.x + r.w + pad) - x,
        hgt = Math.min(H - 4, r.y + r.h + pad) - y;
      if (w > 8 && hgt > 8) out.push({ x, y, w, h: hgt });
    }
    return out;
  }
  const overlap = (a, b, grow = 0) =>
    Math.max(0, Math.min(a.x + a.w, b.x + b.w + grow) - Math.max(a.x, b.x - grow)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h + grow) - Math.max(a.y, b.y - grow));

  // The card goes beside the lead spotlight, on the first side where it covers no spotlight.
  // It always stays fully inside the viewport.
  function seat(holes, step) {
    const W = vw(),
      H = vh();
    const m = narrow() ? 10 : 14,
      gap = 14;
    const size = (w) => {
      w = Math.round(w);
      if (!heights.has(w)) {
        card.style.width = w + 'px';
        heights.set(w, card.offsetHeight);
      }
      return { w, h: heights.get(w) };
    };
    const fit = (x, y, s) => ({ x: Math.max(m, Math.min(W - s.w - m, x)), y: Math.max(m, Math.min(H - s.h - m, y)), ...s });
    const cost = (r) => holes.reduce((sum, q) => sum + overlap(r, q, 6), 0);
    if (narrow()) {
      const s = size(W - 2 * m);
      const bottom = fit(m, H, s),
        top = fit(m, 0, s);
      if (step.dock === 'top') return { ...top, dock: 'top' };
      // Content scrolls up into the free band above a bottom card. Only chrome pinned to the
      // bottom edge sends the card to the top.
      return !holes.length || !pinned(step) || cost(bottom) <= cost(top) ? { ...bottom, dock: 'bottom' } : { ...top, dock: 'top' };
    }
    const full = step.wide ? 440 : 360;
    if (!holes.length) {
      const s = size(full);
      return fit((W - s.w) / 2, (H - s.h) / 2 - 12, s);
    }
    // Try the sides of the lead spotlight first, then the sides of all spotlights together.
    const all = holes.reduce((u, q) => ({ x: Math.min(u.x, q.x), y: Math.min(u.y, q.y), w: Math.max(u.x + u.w, q.x + q.w) - Math.min(u.x, q.x), h: Math.max(u.y + u.h, q.y + q.h) - Math.min(u.y, q.y) }));
    const tries = [];
    for (const p of holes.length > 1 ? [holes[0], all] : [holes[0]]) {
      const room = { right: W - (p.x + p.w) - gap - m, left: p.x - gap - m, top: Infinity, bottom: Infinity };
      for (const side of [...new Set([step.place ?? 'right', 'right', 'bottom', 'left', 'top'])]) {
        const s = size(Math.max(288, Math.min(full, room[side])));
        const midX = p.x + p.w / 2 - s.w / 2,
          midY = p.y + p.h / 2 - s.h / 2;
        const spots = {
          right: [[p.x + p.w + gap, p.y], [p.x + p.w + gap, midY], [p.x + p.w + gap, p.y + p.h - s.h]],
          left: [[p.x - gap - s.w, p.y], [p.x - gap - s.w, midY], [p.x - gap - s.w, p.y + p.h - s.h]],
          bottom: [[p.x, p.y + p.h + gap], [midX, p.y + p.h + gap], [p.x + p.w - s.w, p.y + p.h + gap]],
          top: [[p.x, p.y - gap - s.h], [midX, p.y - gap - s.h], [p.x + p.w - s.w, p.y - gap - s.h]],
        }[side];
        for (const [x, y] of spots) tries.push(fit(x, y, s));
      }
    }
    for (const w of [full, 288]) for (const [x, y] of [[W, H], [0, H], [W, 0], [0, 0]]) tries.push(fit(x, y, size(w)));
    let best = tries[0];
    for (const t of tries) {
      if (cost(t) < cost(best)) best = t;
      if (!cost(best)) break;
    }
    return best;
  }

  // Where the lead target lives: inside a scrolling box, in the page, or pinned to the screen.
  function home(step) {
    const el = groups(step)[0]?.map(first).find(Boolean);
    if (!el) return {};
    for (let p = el; p && p !== document.documentElement; p = p.parentElement) {
      const s = window.getComputedStyle(p);
      if (p !== el && p !== document.body && /(auto|scroll)/.test(s.overflowY) && p.scrollHeight > p.clientHeight + 1) return { el, scroller: p };
      if (s.position === 'fixed') return { el, pinned: true };
    }
    return { el };
  }
  const pinned = (step) => !!home(step).pinned;
  // Bring the lead target into the band the card leaves free. Pinned chrome never scrolls.
  function reveal(step) {
    if (!layout()) return;
    if (step.top) window.scrollTo?.({ top: 0, behavior: calm() ? 'auto' : 'smooth' });
    const { el, scroller, pinned: fixed } = home(step);
    shown = el ?? null;
    if (!el || step.top || fixed) return;
    const r = el.getBoundingClientRect();
    const H = vh();
    const head = document.querySelector('.pulse')?.offsetHeight ?? 0;
    // On a phone the Stage's mode tabs float over the top of its scrolling body.
    const tabs = narrow() && scroller ? (first('#stage .modes')?.getBoundingClientRect().bottom ?? 0) : 0;
    const lo = Math.max(scroller ? scroller.getBoundingClientRect().top : head, tabs) + 14;
    const hi = narrow() ? H - card.offsetHeight - 28 : H - 24;
    const want = r.height < hi - lo ? lo + (hi - lo - r.height) / 2 : lo;
    const by = r.top - want;
    if (Math.abs(by) < 6) return;
    (scroller ?? window).scrollBy?.({ top: by, behavior: calm() ? 'auto' : 'smooth' });
  }

  // ---------- frame loop ----------
  // One loop follows the live target through scrolls, resizes and re-renders, so the cutout
  // and the card are always where the real element is.
  function frame(ts) {
    raf = window.requestAnimationFrame(frame);
    if (!root || !ready) return;
    const step = list[n];
    const dt = Math.min(64, ts - (last || ts));
    last = ts;
    let holes = measure(step);
    const W = vw(),
      H = vh();
    const key =
      holes.map((q) => [q.x, q.y, q.w, q.h].map(Math.round).join()).join('|') +
      '/' +
      W +
      'x' +
      H +
      '/' +
      Math.round(card.offsetHeight);
    if (key !== sig) {
      sig = key;
      still = 0;
      heights.clear();
      // A panel that finished loading late swaps in the real target: bring that one into view too.
      const now = groups(step)[0]?.map(first).find(Boolean) ?? null;
      if (now !== shown) reveal(step);
      const lead = holes[0];
      // A tall scrolling zone keeps only as much light as leaves the card its own room.
      if (step.cap && lead && !narrow()) lead.h = Math.min(lead.h, Math.max(120, H - lead.y - card.offsetHeight - 44));
      if (root._w !== W) heights.clear();
      root._w = W;
      const pos = seat(holes, step);
      card.style.width = pos.w + 'px';
      card.style.transform = `translate3d(${Math.round(pos.x)}px, ${Math.round(pos.y)}px, 0)`;
      card.dataset.dock = pos.dock ?? '';
      root._pos = pos;
      root._cap = lead?.h;
      // The first seat of a step lands without a slide. Later moves glide.
      if (!card.classList.contains('in')) {
        void card.offsetWidth;
        card.classList.add('in');
      }
    } else still++;
    const pos = root._pos;
    if (step.cap && holes[0] && root._cap) holes[0].h = Math.min(holes[0].h, root._cap);
    // A docked card never sits on the light: the cutout stops where the card begins.
    if (pos?.dock)
      holes = holes
        .map((q) => {
          const top = pos.dock === 'top' ? Math.max(q.y, pos.y + pos.h + 8) : q.y;
          const end = pos.dock === 'bottom' ? Math.min(q.y + q.h, pos.y - 8) : q.y + q.h;
          return { ...q, y: top, h: end - top };
        })
        .filter((q) => q.h > 8);
    const k = calm() || !layout() ? 1 : 1 - Math.exp(-dt / 85);
    let moving = false;
    for (let i = 0; i < HOLES; i++) {
      const t = holes[i];
      const c = cur[i];
      if (t && c.o < 0.02) Object.assign(c, { x: t.x - 14, y: t.y - 14, w: t.w + 28, h: t.h + 28 });
      const to = t ?? { x: c.x + c.w / 2, y: c.y + c.h / 2, w: 0, h: 0 };
      for (const f of ['x', 'y', 'w', 'h']) {
        const d = to[f] - c[f];
        c[f] = Math.abs(d) < 0.4 ? to[f] : c[f] + d * k;
        if (Math.abs(d) >= 0.4) moving = true;
      }
      const od = (t ? 1 : 0) - c.o;
      c.o = Math.abs(od) < 0.02 ? (t ? 1 : 0) : c.o + od * k;
      const cut = root._cuts[i],
        ring = root._rings[i];
      cut.setAttribute('x', c.x.toFixed(1));
      cut.setAttribute('y', c.y.toFixed(1));
      cut.setAttribute('width', Math.max(0, c.w).toFixed(1));
      cut.setAttribute('height', Math.max(0, c.h).toFixed(1));
      cut.setAttribute('fill-opacity', c.o.toFixed(3));
      ring.style.transform = `translate3d(${c.x.toFixed(1)}px, ${c.y.toFixed(1)}px, 0)`;
      ring.style.width = Math.max(0, c.w).toFixed(1) + 'px';
      ring.style.height = Math.max(0, c.h).toFixed(1) + 'px';
      ring.style.opacity = c.o.toFixed(3);
    }
    root.dataset.holes = String(holes.length);
    root.dataset.settled = !moving && still > 10 ? '1' : '0';
  }

  // ---------- card ----------
  function draw() {
    const step = list[n];
    const end = n === list.length - 1;
    const text = typeof step.body === 'function' ? step.body() : step.body;
    const miss = step.miss?.() ?? '';
    const gone = [...skipped].filter((k) => k !== n).sort((a, b) => a - b);
    card.innerHTML = `<div class="tc-in">
      <header class="tc-top"><span class="tc-pill num">Step ${n + 1} of ${list.length}</span><button type="button" class="tc-exit" data-tour="exit" aria-label="Exit the walkthrough">Exit</button></header>
      <h2 id="tour-title">${h(step.title)}</h2>
      <p class="tc-body">${h(text)}</p>
      ${miss ? `<p class="tc-fine">${h(miss)}</p>` : ''}
      ${step.demo ?? ''}
      ${end && gone.length ? `<p class="tc-gone"><span>You skipped</span>${gone.map((k) => `<button type="button" class="tc-jump" data-tour="jump" data-step="${k}">${k + 1} · ${h(list[k].title)}</button>`).join('')}</p>` : ''}
      <div class="tc-bar" aria-hidden="true">${list.map((_, k) => `<i class="${k < n ? 'past' : k === n ? 'on' : ''}"></i>`).join('')}</div>
      <footer class="tc-foot">
        <button type="button" class="tc-btn" data-tour="back" ${n ? '' : 'disabled'}>${icon('left')}Back</button>
        ${end ? `<button type="button" class="tc-btn quiet" data-tour="replay">${icon('loop')}Replay</button>` : `<button type="button" class="tc-btn quiet" data-tour="skip">Skip step</button>`}
        <span class="grow"></span>
        <button type="button" class="tc-btn go" data-tour="${end ? 'done' : 'next'}">${end ? icon('check') + 'Done' : 'Next' + icon('right')}</button>
      </footer>
    </div>`;
    root.dataset.step = String(n + 1);
    heights.clear();
  }
  async function show(to) {
    const my = ++turn;
    ready = false;
    root.dataset.ready = '0';
    root.dataset.settled = '0';
    try {
      list[n]?.leave?.();
    } catch {
      // A view that already changed has nothing to tidy.
    }
    n = Math.max(0, Math.min(list.length - 1, to));
    const step = list[n];
    try {
      step.enter?.();
    } catch {
      // The card still appears, centered, so the tour can never strand anyone.
    }
    draw();
    // Give a late panel a moment to paint so the card does not jump from center to target.
    if (layout() && step.targets?.length)
      for (let i = 0; i < 40 && my === turn && !step.targets[0].some((s) => first(s) && visible(first(s))); i++) await new Promise((r) => window.setTimeout(r, 30));
    if (my !== turn || !root) return;
    reveal(step);
    sig = '';
    still = 0;
    ready = true;
    root.dataset.ready = '1';
    card.querySelector('[data-tour="next"],[data-tour="done"]')?.focus({ preventScroll: true });
  }

  // ---------- control ----------
  const act = {
    next: () => (n < list.length - 1 ? show(n + 1) : stop(true)),
    back: () => n > 0 && show(n - 1),
    skip: () => {
      skipped.add(n);
      show(n + 1);
    },
    jump: (el) => {
      const to = Number(el.dataset.step);
      skipped.delete(to);
      show(to);
    },
    replay: () => {
      skipped.clear();
      show(0);
    },
    done: () => stop(true),
    exit: () => stop(false),
  };
  function onKey(e) {
    if (!root) return;
    const key = e.key ?? '';
    const own = card.contains(document.activeElement) && document.activeElement.matches('button') ? document.activeElement : null;
    if (key === 'Tab') {
      const stops = [...card.querySelectorAll('button:not(:disabled)')];
      const at = stops.indexOf(document.activeElement);
      stops[(at + (e.shiftKey ? -1 : 1) + stops.length) % stops.length]?.focus();
    } else if (!e.metaKey && !e.ctrlKey && !e.altKey) {
      if (key === 'Escape') act.exit();
      else if ((key === 'Enter' || key === ' ') && own) act[own.dataset.tour]?.(own);
      else if (key === 'ArrowRight' || key === 'Enter' || key === ' ') act.next();
      else if (key === 'ArrowLeft' || key === 'Backspace') act.back();
      else if (key.toLowerCase() === 's' && n < list.length - 1) act.skip();
    }
    // Nothing reaches the desk underneath: no approve, fix, hold, vote, crop or typing.
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  const swallow = (e) => {
    if (!root) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  function start() {
    dismiss();
    if (root) return show(0);
    restore = { sel: ctx.sel?.(), y: window.scrollY };
    list = script(ctx);
    skipped.clear();
    root = document.createElement('div');
    root.id = 'tour';
    root.className = 'tour';
    root.innerHTML = `<svg class="tour-dim" aria-hidden="true" width="100%" height="100%"><defs><mask id="tour-cut" maskUnits="userSpaceOnUse" x="0" y="0" width="100%" height="100%"><rect width="100%" height="100%" fill="#fff"/>${'<rect class="cut" rx="12" ry="12" fill="#000" fill-opacity="0"/>'.repeat(HOLES)}</mask></defs><rect class="shade" width="100%" height="100%" mask="url(#tour-cut)"/></svg>${'<span class="tour-ring" aria-hidden="true"></span>'.repeat(HOLES)}<section class="tour-card" role="dialog" aria-modal="true" aria-labelledby="tour-title"></section>`;
    document.body.append(root);
    document.body.classList.add('touring');
    card = root.querySelector('.tour-card');
    root._cuts = [...root.querySelectorAll('.cut')];
    root._rings = [...root.querySelectorAll('.tour-ring')];
    for (const c of cur) c.o = 0;
    root.addEventListener('click', (e) => {
      e.stopPropagation();
      const b = e.target.closest('[data-tour]');
      if (b && !b.disabled) act[b.dataset.tour]?.(b);
    });
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', swallow, true);
    window.addEventListener('keypress', swallow, true);
    last = 0;
    raf = window.requestAnimationFrame(frame);
    return show(0);
  }
  function stop(finished) {
    if (!root) return;
    turn++;
    try {
      list[n]?.leave?.();
    } catch {
      // Nothing to tidy.
    }
    window.cancelAnimationFrame(raf);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('keyup', swallow, true);
    window.removeEventListener('keypress', swallow, true);
    root.remove();
    root = card = null;
    ready = false;
    document.body.classList.remove('touring');
    mark(finished ? 'done' : 'exit');
    ctx.home();
    // /tut and ?tut=1 are launchers. Leaving them in the bar would restart the tour on refresh.
    if (tourWanted()) window.history.replaceState(window.history.state, '', '/#/now');
    ctx.restore?.(restore?.sel);
    window.scrollTo?.(0, restore?.y ?? 0);
    ctx.toast?.(finished ? 'Walkthrough done · open Search to replay' : 'Walkthrough closed · open Search to replay', 'info');
  }

  // ---------- first visit ----------
  let invite = null;
  function dismiss() {
    invite?.remove();
    invite = null;
  }
  function offer() {
    if (invite || root || seen() != null) return;
    invite = document.createElement('aside');
    invite.className = 'tour-invite';
    invite.setAttribute('aria-label', 'Walkthrough');
    invite.innerHTML = `<span class="ti-ic">${icon('spark')}</span><p><b>New here?</b>Take the 8-step walkthrough.<span class="ti-more"> Look-only tour, nothing gets saved.</span></p><button type="button" class="tc-btn go" data-tour="start">Start tour</button><button type="button" class="tc-btn quiet" data-tour="later" aria-label="Not now"><span class="lbl">Not now</span>${icon('close')}</button>`;
    invite.addEventListener('click', (e) => {
      const b = e.target.closest('[data-tour]');
      if (!b) return;
      e.stopPropagation();
      if (b.dataset.tour === 'start') return start();
      mark('later');
      dismiss();
    });
    document.body.append(invite);
  }
  // /tut and ?tut=1 always replay from step 1. A first visit only gets a quiet offer.
  const boot = () => (tourWanted() ? start() : offer());

  return { start, stop, boot, active };
}
