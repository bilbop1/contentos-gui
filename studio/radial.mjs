import { h, icon } from './ui.mjs';

// Tactile 4-way Radial Action Wheel — 100% Pointer, Trackpad & Touch-First.
// Trigger via right-click (mouse or trackpad two-finger click) OR press-and-hold
// (mouse left-hold or touch-hold, 260ms) on any card or inside Stage.
// Flick North = Approve, East = Fix, South = Hold, West = Compare / Stage.
// Zero visible keybind chrome; CSP-safe (no inline style attributes).

const RADIUS = 124;
const DEADZONE = 28;
const HOLD_MS = 260;

const ARCS = {
  n: 'M 120 120 L 42 42 A 110 110 0 0 1 198 42 Z',
  e: 'M 120 120 L 198 42 A 110 110 0 0 1 198 198 Z',
  s: 'M 120 120 L 198 198 A 110 110 0 0 1 42 198 Z',
  w: 'M 120 120 L 42 198 A 110 110 0 0 1 42 42 Z',
};

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function direction(dx, dy) {
  const dist = Math.hypot(dx, dy);
  if (dist < DEADZONE) return null;
  const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
  if (deg >= -135 && deg < -45) return 'n';
  if (deg >= -45 && deg < 45) return 'e';
  if (deg >= 45 && deg < 135) return 's';
  return 'w';
}

export function createRadial(ctx) {
  let root = null;
  let cur = null; // { item, x, y, dir, slots, demo, pointerId, fromHold }
  let holdTimer = 0;
  let holdStart = null;
  let suppressClickUntil = 0;

  const isOpen = () => !!root;

  function slotsFor(item, inStage) {
    const canCompare = !!item.modes?.includes('compare');
    const decided = !!ctx.status?.(item);
    return {
      n: {
        dir: 'n',
        act: decided ? 'undo' : 'approve',
        label: decided ? 'Undo' : 'Approve',
        icon: decided ? 'undo' : 'check',
        tone: decided ? 'neutral' : 'ok',
        disabled: !decided && !!item.blocked,
      },
      e: {
        dir: 'e',
        act: 'fix',
        label: 'Fix',
        icon: 'fix',
        tone: 'ac',
        disabled: decided,
      },
      s: {
        dir: 's',
        act: 'hold',
        label: 'Hold',
        icon: 'hold',
        tone: 'warn',
        disabled: decided || !!item.blocked,
      },
      w: {
        dir: 'w',
        act: canCompare ? 'compare' : inStage ? 'close' : 'open',
        label: canCompare ? 'Compare' : inStage ? 'Back' : 'Stage',
        icon: canCompare ? 'compare' : inStage ? 'left' : 'cut',
        tone: 'info',
        disabled: false,
      },
    };
  }

  function render() {
    if (!root || !cur) return;
    const active = cur.dir ? cur.slots[cur.dir] : null;
    for (const dir of ['n', 'e', 's', 'w']) {
      const slot = cur.slots[dir];
      const on = cur.dir === dir && !slot.disabled;
      root.querySelector(`.rad-arc[data-dir="${dir}"]`)?.classList.toggle('on', on);
      root.querySelector(`.rad-slot[data-dir="${dir}"]`)?.classList.toggle('on', on);
    }
    const hub = root.querySelector('.rad-hub');
    if (hub) {
      hub.className = 'rad-hub' + (active && !active.disabled ? ' t-' + active.tone : '');
      hub.querySelector('.rad-hub-ic').innerHTML = active
        ? icon(active.disabled ? 'lock' : active.icon)
        : icon('spark');
      hub.querySelector('.rad-hub-act').textContent = active
        ? active.disabled
          ? 'Locked'
          : active.label
        : 'Flick';
      hub.querySelector('.rad-hub-sub').textContent = active
        ? active.disabled
          ? 'Blocked'
          : 'Release'
        : 'to pick';
    }
  }

  function close() {
    clearHold();
    if (!root) return;
    window.removeEventListener('pointermove', onMove, true);
    window.removeEventListener('pointerup', onUp, true);
    window.removeEventListener('keydown', onKey, true);
    root.remove();
    root = null;
    cur = null;
  }

  function commit(dir) {
    if (!cur || cur.demo) return close();
    const slot = dir ? cur.slots[dir] : null;
    const item = cur.item;
    close();
    if (!slot || slot.disabled) return;
    ctx.run(item, slot.act);
  }

  function open(item, x, y, { inStage = false, demo = false, pointerId = null, fromHold = false } = {}) {
    if (!item) return;
    close();
    const W = document.documentElement.clientWidth || window.innerWidth || 1280;
    const H = window.innerHeight || 800;
    const cx = clamp(x ?? W / 2, RADIUS + 16, Math.max(RADIUS + 16, W - RADIUS - 16));
    const cy = clamp(y ?? H / 2, RADIUS + 16, Math.max(RADIUS + 16, H - RADIUS - 16));
    const slots = slotsFor(item, inStage);
    cur = { item, x: cx, y: cy, dir: demo ? 'n' : null, slots, demo, pointerId, fromHold };

    root = document.createElement('div');
    root.className = 'radial' + (demo ? ' demo' : '');
    root.setAttribute('role', demo ? 'presentation' : 'menu');
    root.setAttribute('aria-label', 'Quick actions for ' + item.title);
    root.innerHTML = `${demo ? '' : '<div class="rad-scrim" data-rad="cancel"></div>'}
      <div class="rad-wheel">
        <svg class="rad-svg" viewBox="0 0 240 240" aria-hidden="true">
          ${['n', 'e', 's', 'w']
            .map(
              (d) =>
                `<path class="rad-arc t-${slots[d].tone}${slots[d].disabled ? ' off' : ''}" data-dir="${d}" d="${ARCS[d]}"/>`,
            )
            .join('')}
          <circle class="rad-ring" cx="120" cy="120" r="110"/>
          <line class="rad-sep" x1="42" y1="42" x2="198" y2="198"/>
          <line class="rad-sep" x1="198" y1="42" x2="42" y2="198"/>
        </svg>
        ${['n', 'e', 's', 'w']
          .map((d) => {
            const s = slots[d];
            return `<button type="button" class="rad-slot d-${d} t-${s.tone}${s.disabled ? ' off' : ''}" data-dir="${d}" ${s.disabled || demo ? 'tabindex="-1"' : ''} ${s.disabled ? 'disabled' : ''}>${icon(s.icon)}<span>${h(s.label)}</span></button>`;
          })
          .join('')}
        <div class="rad-hub"><span class="rad-hub-ic"></span><b class="rad-hub-act"></b><span class="rad-hub-sub"></span></div>
      </div>`;

    const wheel = root.querySelector('.rad-wheel');
    wheel.style.left = Math.round(cx) + 'px';
    wheel.style.top = Math.round(cy) + 'px';
    document.body.append(root);
    render();

    if (!demo) {
      root.addEventListener('click', (e) => {
        e.stopPropagation();
        const slotEl = e.target.closest('.rad-slot[data-dir]');
        if (slotEl) return commit(slotEl.dataset.dir);
        close();
      });
      root.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        close();
      });
      window.addEventListener('pointermove', onMove, true);
      window.addEventListener('pointerup', onUp, true);
      window.addEventListener('keydown', onKey, true);
    }
  }

  function onMove(e) {
    if (!cur || cur.demo) return;
    const d = direction(e.clientX - cur.x, e.clientY - cur.y);
    if (d !== cur.dir) {
      cur.dir = d;
      render();
    }
  }

  function onUp(e) {
    if (!cur || cur.demo) return;
    if (cur.pointerId != null && e.pointerId !== cur.pointerId) return;
    // Right-click release, touch flick release, or left press-and-hold flick release.
    if (e.pointerType === 'touch' || e.button === 2 || cur.fromHold) {
      const d = direction(e.clientX - cur.x, e.clientY - cur.y);
      if (cur.fromHold) suppressClickUntil = Date.now() + 350;
      if (d) {
        e.preventDefault();
        e.stopPropagation();
        commit(d);
      } else {
        // Released in the center deadzone: keep wheel open so the user can click/tap a wedge cleanly.
        cur.pointerId = null;
        cur.fromHold = false;
      }
    }
  }

  function onKey(e) {
    if (!cur || cur.demo) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      close();
    }
  }

  function clearHold() {
    if (holdTimer) {
      window.clearTimeout(holdTimer);
      holdTimer = 0;
    }
    holdStart = null;
  }

  function targetFrom(el) {
    if (!el || ctx.blocked?.()) return null;
    const stageViewer = el.closest?.('#stage .viewer');
    if (stageViewer && ctx.stageItem?.()) return { item: ctx.stageItem(), inStage: true };
    const card = el.closest?.('.card[data-id]');
    if (card) {
      const item = ctx.byId?.(card.dataset.id);
      if (item) return { item, inStage: false };
    }
    return null;
  }

  // Right-click (mouse or trackpad two-finger click) opens instantly.
  document.addEventListener('contextmenu', (e) => {
    const hit = targetFrom(e.target);
    if (!hit) return;
    e.preventDefault();
    open(hit.item, e.clientX, e.clientY, { inStage: hit.inStage });
  });

  // Press-and-hold (both mouse left-press and mobile touch-hold) opens cleanly after 260ms without interfering with clicks or drags.
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (e.isPrimary === false) return;
      const isMouseLeft = e.pointerType === 'mouse' && e.button === 0;
      const isTouch = e.pointerType === 'touch';
      if (!isMouseLeft && !isTouch) return;
      if (e.target.closest?.('button, input, a, summary, [data-cropwin], [data-scrub], .transport, .strip, .vote')) return;
      const hit = targetFrom(e.target);
      if (!hit) return;
      clearHold();
      holdStart = { x: e.clientX, y: e.clientY, id: e.pointerId };
      holdTimer = window.setTimeout(() => {
        holdTimer = 0;
        if (!holdStart) return;
        suppressClickUntil = Date.now() + 600;
        open(hit.item, holdStart.x, holdStart.y, { inStage: hit.inStage, pointerId: holdStart.id, fromHold: true });
      }, HOLD_MS);
    },
    { passive: true },
  );

  document.addEventListener(
    'pointermove',
    (e) => {
      if (!holdStart || e.pointerId !== holdStart.id) return;
      if (Math.hypot(e.clientX - holdStart.x, e.clientY - holdStart.y) > 8) clearHold();
    },
    { passive: true },
  );
  document.addEventListener('pointerup', clearHold, { passive: true });
  document.addEventListener('pointercancel', clearHold, { passive: true });

  // Prevent a press-and-hold release from firing a stray click on the card or video beneath.
  document.addEventListener(
    'click',
    (e) => {
      if (Date.now() < suppressClickUntil && !root?.contains(e.target)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },
    true,
  );

  return { open, close, isOpen };
}
