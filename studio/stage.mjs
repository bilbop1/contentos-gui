import { stamp, waiting } from './cuts.mjs';
import { h, icon, tc, dur, verbs, short, api, ct, plan, fresh, checklist, publishLink } from './ui.mjs';

const MODES = [
  ['cut', 'Cut'],
  ['compare', 'Compare'],
  ['crop', 'Crop'],
  ['post', 'Post'],
];
const PLATFORMS = [
  ['shorts', 'Shorts'],
  ['reels', 'Reels'],
  ['tiktok', 'TikTok'],
];
const sideOrder = new Map(); // item -> ['A','B'] order, fixed per session so a reload cannot hint
let zones = null;
const uuid = () => globalThis.crypto?.randomUUID?.() ?? String(Date.now()) + Math.random().toString(36).slice(2);
const lower = (s) => s.slice(0, 1).toLowerCase() + s.slice(1);

// Full-screen dark stage over the decision surface. The URL names the item, mode and take.
export function createStage(ctx) {
  const root = document.getElementById('stage');
  let cur = null;
  let raf = 0;

  const item = () => cur && ctx.items().find((i) => i.id === cur.id);
  const media = (i, take) => (i.takes?.length ? i.takes[take ?? i.hero ?? 0] ?? i.takes[0] : i);
  const isVideo = (m) => m?.kind === 'video';
  const narrow = () => !!window.matchMedia?.('(max-width: 720px)').matches;
  // A still has nothing to cut or reframe, so those tabs never appear for it.
  const avail = (i) => {
    const list = i.modes.filter((m) => i.kind !== 'image' || (m !== 'cut' && m !== 'crop'));
    return list.length ? list : ['cut'];
  };
  const home = (i) => (i.kind === 'image' ? (i.modes.includes('post') ? 'post' : avail(i)[0]) : 'cut');
  const role = (i) => i.blocked ? 'held' : ctx.status(i)?.saved ? 'done' : i.owner ? 'call' : 'agent';

  function open(id, mode = 'cut', take) {
    const i = ctx.items().find((x) => x.id === id);
    if (!i) return;
    if (!avail(i).includes(mode)) mode = home(i);
    const t = take ?? i.hero ?? 0;
    const selected = media(i,t)?.hash;
    const same = cur && cur.id === id && cur.mode === mode && cur.take === t && cur.hash === selected;
    if (same && !root.hidden) return;
    const prev = cur && cur.id === id && cur.hash === selected ? cur : null;
    teardown();
    cur = {
      id, hash:selected,
      mode,
      take: t,
      fixing: false,
      point: null,
      voted: null,
      focal: i.crops?.[media(i, t).hash]?.focal ?? 0.5,
      safe: mode === 'crop',
      zone: prev?.zone ?? 'shorts',
      start: prev?.start,
      expanded: false,
    };
    root.hidden = false;
    document.body.classList.add('staged');
    draw();
    if (!zones)
      api('safe-zones')
        .then((z) => {
          zones = z;
          placeZones();
        })
        .catch(() => (zones = {}));
  }
  function close() {
    teardown();
    cur = null;
    root.hidden = true;
    root.innerHTML = '';
    document.body.classList.remove('staged');
  }
  function teardown() {
    window.cancelAnimationFrame(raf);
    for (const v of root.querySelectorAll('video')) {
      v.pause();
      v.removeAttribute('src');
      v.load?.();
    }
  }

  // ---------- frame ----------
  function top(i) {
    const list = ctx.items();
    const n = list.findIndex((x) => x.id === i.id);
    const m = media(i, cur.take);
    const tabs = avail(i);
    return `<header class="stage-top">
      <div class="crumbs">
        <button type="button" class="ib" data-s="close" aria-label="Close stage" title="Close">${icon('close')}</button>
        <span class="crumb-v">${h(ctx.lane(i.vertical)?.label ?? '')}</span><span class="sep">/</span>
        <span class="crumb-t">${h(i.title)}</span>
        ${i.takes?.length > 1 && !(cur.mode === 'compare' && !cur.voted) ? `<span class="take-chip">${h(m.label)}</span>` : ''}
      </div>
      ${
        tabs.length > 1
          ? `<nav class="modes" aria-label="Stage mode">${MODES.filter(([k]) => tabs.includes(k))
              .map(([k, label]) => `<button type="button" data-mode="${k}" class="${k === cur.mode ? 'on' : ''}">${icon(k)}<span>${label}</span></button>`)
              .join('')}</nav>`
          : '<span></span>'
      }
      <div class="nav-r">
        <span class="pos num">${n + 1} / ${list.length}</span>
        <button type="button" class="ib" data-s="prev" aria-label="Previous item" title="Previous item">${icon('left')}</button>
        <button type="button" class="ib" data-s="next" aria-label="Next item" title="Next item">${icon('right')}</button>
      </div>
    </header>`;
  }

  function railHead(i, m) {
    const specs = [m.width && m.height ? m.width + ' × ' + m.height : null, m.fps ? Math.round(m.fps) + ' fps' : null, m.seconds ? dur(m.seconds, m.master) : m.kind === 'image' ? 'Still' : null].filter(Boolean);
    return `<div class="r-head">
      <p class="eyebrow">${h(ctx.lane(i.vertical)?.label ?? '')}${i.group ? ' · ' + h(i.group) : ''}</p>
      <h2>${h(i.title)}</h2>
      ${i.subtitle ? `<p class="sub">${h(i.subtitle)}</p>` : ''}
      <p class="specs num">${specs.map(h).join('<i>·</i>')}</p>
      ${i.kind === 'video' ? `<p class="r-edit"><a class="btn" href="/edit#${h(encodeURIComponent('item-' + i.id))}">${icon('fix')}Open in Edit Studio</a></p>` : ''}
    </div>`;
  }
  // One plain sentence first. The detailed receipts sit behind a disclosure.
  function verdict(i, m, open) {
    const r = role(i);
    const st = ctx.status(i);
    const tag = waiting(i) ? stamp(i) :
      r === 'done'
        ? `<span class="tag t-done">${icon('check')}${verbs[st.action]}</span>`
        : r === 'call'
          ? `<span class="tag t-call tn-${h(i.status.tone)}">${icon(i.perimeter || i.blocked ? 'lock' : i.status.tone === 'pass' ? 'check' : 'spark')}${h(i.status.label || 'Your call')}</span><span class="v-who">Needs you</span>`
          : r === 'held'
            ? `<span class="tag t-held">${icon('lock')}${h(i.status.label || 'Blocked')}</span><span class="v-who">A check is failing</span>`
            : `<span class="tag t-agent">${icon('bolt')}${h(i.status.label || 'Agents')}</span><span class="v-who">Being worked on</span>`;
    const rows = i.receipts ?? [];
    return `<section class="r-verdict v-${r}">
      <p class="v-tag">${tag}</p>
      <div class="v-line">${i.blocked ? checklist(i) : h(i.verdict ?? i.receipt ?? '')}</div>
      ${
        rows.length || m.hash
          ? `<details class="r-more"${open ? ' open' : ''}><summary>${icon('right')}<span>Details</span><span class="num">${rows.length}</span></summary>
        <dl class="kv">${rows.map((x) => `<div><dt>${h(x.label)}</dt><dd class="${x.tone ? 'tt-' + x.tone : ''}">${x.tone === 'pass' ? icon('check') : x.tone === 'fail' ? icon('close') : ''}${h(x.value)}</dd></div>`).join('')}${m.hash ? `<div><dt>File</dt><dd class="mono">${short(m.hash)}</dd></div>` : ''}</dl></details>`
          : ''
      }
    </section>`;
  }
  // `said` is the verdict line drawn right above. The reason never repeats it.
  function pick(i, said) {
    const r = i.recommendation;
    if (i.blocked || !r?.label) return '';
    const why = said ? fresh(r.why, said) : r.why;
    return `<section class="r-pick">
      <span class="spark">${icon(i.perimeter ? 'lock' : 'spark')}</span>
      <div><p class="cap">${i.perimeter ? 'Your call' : i.owner ? "What I'd do" : 'The plan'}</p><p class="val">${h(r.label)}</p>${why ? `<p class="why">${h(why)}</p>` : ''}</div>
    </section>`;
  }
  // Takes live under the player, a whole page at a time. No thumbnail is ever cut in half.
  function strip(i) {
    if (!(i.takes?.length > 1)) return '';
    const m = media(i, cur.take);
    return `<div class="strip" data-strip>
      <div class="strip-info">
        <p class="r-h">Takes <span class="num">${i.takes.length}</span></p>
        <p class="strip-cur">${h(m.label)}</p>
        <div class="pager"><button type="button" class="ib sm" data-page="-1" aria-label="Previous takes">${icon('left')}</button><span class="num" data-range></span><button type="button" class="ib sm" data-page="1" aria-label="More takes">${icon('right')}</button></div>
      </div>
      <div class="takes">${i.takes
        .map(
          (t, n) =>
            `<button type="button" class="take${n === cur.take ? ' on' : ''}${n === i.hero ? ' hero' : ''}" data-take="${n}" title="${h(t.label + (n === i.hero ? ' · main take' : ''))}"><img src="${h(t.poster)}" alt="" loading="lazy"><span>${h(t.label.split(' ·')[0])}</span></button>`,
        )
        .join('')}</div>
    </div>`;
  }
  function layoutTakes() {
    const el = root.querySelector('[data-strip]');
    const i = item();
    if (!el || !i?.takes) return;
    const grid = el.querySelector('.takes');
    const col = el.closest('.media-col');
    const n = i.takes.length;
    const gap = 6;
    grid.style.maxWidth = '';
    const W = grid.clientWidth || 1;
    const m = media(i, cur.take);
    const ratio = (m.width || 16) / (m.height || 9);
    const fitCols = (min) => Math.max(1, Math.floor((W + gap) / (min + gap)));
    const tall = (cols, rows) => rows * (((W - (cols - 1) * gap) / cols) * 9) / 16 + (rows - 1) * gap + 18;
    // A second row is free when the letterbox under a wide picture would otherwise sit empty.
    const spare = narrow() ? Infinity : col.clientHeight - (col.querySelector('.transport')?.offsetHeight ?? 0) - col.clientWidth / ratio;
    let rows = 1;
    let cols = Math.min(n, fitCols(104));
    const two = Math.min(Math.ceil(n / 2), fitCols(narrow() ? 76 : 96));
    if (n > cols && tall(two, 2) <= spare + 24) {
      rows = 2;
      cols = two;
    }
    const per = cols * rows;
    const pages = Math.ceil(n / per);
    cur.page = Math.max(0, Math.min(pages - 1, cur.page ?? Math.floor(cur.take / per)));
    grid.style.gridTemplateColumns = 'repeat(' + cols + ', minmax(0, 1fr))';
    grid.style.maxWidth = cols * 136 + (cols - 1) * gap + 'px';
    const first = cur.page * per;
    [...grid.children].forEach((b, k) => (b.hidden = k < first || k >= first + per));
    const name = (k) => i.takes[k].label.split(' ·')[0];
    el.querySelector('[data-range]').textContent = pages === 1 ? 'All ' + n + ' shown' : name(first) + '–' + name(Math.min(n, first + per) - 1) + ' of ' + n;
    el.querySelector('.pager').classList.toggle('all', pages === 1);
    el.querySelector('[data-page="-1"]').disabled = cur.page === 0;
    el.querySelector('[data-page="1"]').disabled = cur.page >= pages - 1;
  }
  function notesList(i, m) {
    const notes = allNotes(i, m);
    if (!notes.length && !isVideo(m)) return '';
    return `<section class="r-sec"><p class="r-h">Frame notes <span class="num">${notes.length}</span></p>
      ${
        notes.length
          ? `<div class="notes">${notes
              .map(
                (n) =>
                  `<button type="button" class="note k-${n.kind}" data-seek="${n.seconds}"><span class="tcc num">${tc(n.seconds, m.fps)}</span><span class="nt">${h(n.label)}</span><span class="na">${h(n.author ?? '')}</span></button>`,
              )
              .join('')}</div>`
          : `<p class="muted small">No notes yet. Click Fix below to pin a note to this frame.</p>`
      }
    </section>`;
  }
  function allNotes(i, m) {
    const take = m !== i ? (m.markers ?? []).filter((x) => x.kind !== 'beat') : [];
    const own = (i.notes ?? []).filter((n) => !n.hash || n.hash === m.hash);
    const seen = new Set();
    return [...take, ...own]
      .filter((n) => {
        const k = n.seconds + n.label;
        if (seen.has(k)) return false;
        seen.add(k);
        return !m.seconds || n.seconds <= m.seconds + 0.01;
      })
      .sort((a, b) => a.seconds - b.seconds);
  }
  // The same decision bar on every surface: the filled button is the recommendation and
  // Enter triggers it. What happens if nothing is pressed sits right under it.
  function foot(i) {
    const st = ctx.status(i);
    if (i.blocked && !cur.fixing) return `<div class="rail-foot">${stamp(i)}
      <div class="acts2">${publishLink(i)}
      ${st?.action === 'hold' ? '<button class="btn" data-s="undo">Clear hold</button>' :
        !st && !waiting(i) ? '<button class="btn" data-s="fix">Send fix</button>' : ''}</div></div>`;
    if (st)
      return `<div class="rail-foot"><div class="decided-row s-${st.action}">${icon(st.action === 'approve' ? 'check' : st.action === 'fix' ? 'fix' : 'hold')}<div><b>${verbs[st.action]}</b><span>${st.saved ? (st.at ? ct(st.at) : '') : 'Saving in a moment'}${st.note ? ' · ' + h(st.note) : ''}</span></div><button type="button" class="btn" data-s="undo">${icon('undo')}Undo</button></div></div>`;
    const p = plan(i);
    const t = cur.fixing
      ? `<div class="fixbox"><p class="cap">Fix note${isVideo(media(i, cur.take)) ? ' at <span class="num" data-fixtc></span>' : ''}${cur.point ? ' · pinned to a spot' : ''}</p><input class="fix-in" type="text" maxlength="500" placeholder="${h(i.recommendation?.note ?? 'What should change?')}" aria-label="Fix note"><p class="hint">Click the frame to pin a spot</p><div class="acts2"><button type="button" class="btn primary" data-s="sendfix">${icon('send')}Send fix</button><button type="button" class="btn" data-s="cancelfix">Cancel</button></div></div>`
      : '';
    if (i.blocked) return `<div class="rail-foot">${t}</div>`;
    return `<div class="rail-foot">${t}
      <button type="button" class="btn primary big${cur.confirm ? ' armed' : ''}" data-s="accept">${icon(cur.confirm ? 'lock' : p.icon)}<span class="lbl">${h(cur.confirm ? 'Click again to confirm' : p.label)}</span></button>
      <div class="acts2">${p.others.map((o) => `<button type="button" class="btn" data-s="${o.act}">${icon(o.icon)}${o.label}</button>`).join('')}</div>
      <p class="skip"><b>If you skip it:</b> ${h(lower(p.skipped))}</p>
    </div>`;
  }

  // ---------- transport ----------
  function transport(m, extra = '') {
    if (!isVideo(m)) return `<div class="transport still"><span class="muted">${icon('eye')}Still image · ${m.width ?? '?'} × ${m.height ?? '?'}</span>${extra}</div>`;
    return `<div class="transport">
      <div class="scrub" data-scrub aria-label="Timeline"><div class="track"><div class="buf"></div><div class="fill"></div></div><div class="marks"></div><div class="playhead"></div><div class="hover-tc num" hidden></div></div>
      <div class="controls">
        <button type="button" class="ib" data-t="play" aria-label="Play" title="Play">${icon('play')}</button>
        <button type="button" class="ib" data-t="back" aria-label="Previous frame" title="Previous frame">${icon('back')}</button>
        <button type="button" class="ib" data-t="fwd" aria-label="Next frame" title="Next frame">${icon('fwd')}</button>
        <span class="tc num"><b data-tc>00:00:00</b><i>/</i><span>${tc(m.seconds ?? 0, m.fps)}</span></span>
        <span class="grow"></span>
        ${extra}
        <button type="button" class="ib txt" data-t="rate" title="Playback speed">1×</button>
        <button type="button" class="ib" data-t="loop" aria-label="Loop" title="Loop">${icon('loop')}</button>
        <button type="button" class="ib${cur.safe ? ' on' : ''}" data-t="safe" aria-label="Safe zones" title="Safe zones">${icon('safe')}</button>
        <button type="button" class="ib" data-t="mute" aria-label="Mute" title="Mute">${icon('volume')}</button>
      </div>
    </div>`;
  }
  function wire(m, videos) {
    const main = videos[0];
    const bar = root.querySelector('[data-scrub]');
    const tcEl = root.querySelector('[data-tc]');
    const fixTc = () => root.querySelector('[data-fixtc]');
    const fps = m.fps || 30;
    const seconds = () => main?.duration || m.seconds || 0;
    if (!main) return;
    if (bar) {
      const marks = bar.querySelector('.marks');
      const list = [...(m.markers ?? []), ...allNotes(item(), m).filter((n) => !(m.markers ?? []).includes(n))];
      for (const mk of list) {
        const d = document.createElement('button');
        d.type = 'button';
        d.className = 'mk k-' + mk.kind;
        d.title = tc(mk.seconds, fps) + ' · ' + mk.label;
        d.dataset.seek = mk.seconds;
        d.style.left = (100 * mk.seconds) / (m.seconds || 1) + '%';
        marks.append(d);
      }
      let drag = false;
      const at = (e) => {
        const r = bar.getBoundingClientRect();
        return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * seconds();
      };
      bar.addEventListener('pointerdown', (e) => {
        if (e.target.closest('.mk')) return;
        drag = true;
        bar.setPointerCapture(e.pointerId);
        seek(at(e));
      });
      bar.addEventListener('pointermove', (e) => {
        const t = at(e);
        const tip = bar.querySelector('.hover-tc');
        tip.hidden = false;
        tip.textContent = tc(t, fps);
        tip.style.left = (100 * t) / (seconds() || 1) + '%';
        if (drag) seek(t);
      });
      bar.addEventListener('pointerleave', () => (bar.querySelector('.hover-tc').hidden = true));
      bar.addEventListener('pointerup', () => (drag = false));
    }
    const seek = (t) => {
      for (const v of videos) v.currentTime = Math.max(0, Math.min(seconds() - 0.001, t));
      paint();
    };
    cur.seek = seek;
    const paint = () => {
      const t = main.currentTime || 0;
      const p = seconds() ? (100 * t) / seconds() : 0;
      if (bar) {
        bar.querySelector('.fill').style.width = p + '%';
        bar.querySelector('.playhead').style.left = p + '%';
        if (main.buffered.length) bar.querySelector('.buf').style.width = (100 * main.buffered.end(main.buffered.length - 1)) / (seconds() || 1) + '%';
      }
      if (tcEl) tcEl.textContent = tc(t, fps);
      const f = fixTc();
      if (f) f.textContent = tc(t, fps);
      for (const v of videos.slice(1)) if (Math.abs(v.currentTime - t) > 2 / fps) v.currentTime = t;
      const play = root.querySelector('[data-t="play"]');
      if (play) {
        const want = main.paused ? 'play' : 'pause';
        if (play.dataset.icon !== want) {
          play.dataset.icon = want;
          play.innerHTML = icon(want);
          play.setAttribute('aria-label', main.paused ? 'Play' : 'Pause');
        }
      }
      pins();
    };
    const loop = () => {
      paint();
      if (!main.paused) raf = window.requestAnimationFrame(loop);
    };
    main.addEventListener('play', () => {
      for (const v of videos.slice(1)) v.play().catch(() => {});
      window.cancelAnimationFrame(raf);
      raf = window.requestAnimationFrame(loop);
    });
    main.addEventListener('pause', () => {
      for (const v of videos.slice(1)) v.pause();
      paint();
    });
    main.addEventListener('seeked', paint);
    main.addEventListener('progress', paint);
    main.addEventListener('loadedmetadata', () => {
      const start = cur.start ?? m.posterAt ?? (m === item() ? item().posterAt : undefined);
      if (Number.isFinite(start) && start > 0) seek(Math.min(start, seconds() - 0.05));
      paint();
      fit();
    });
    cur.toggle = () => (main.paused ? main.play().catch(() => {}) : main.pause());
    cur.frame = (d) => {
      main.pause();
      seek((main.currentTime || 0) + d / fps);
    };
    cur.paint = paint;
    cur.main = main;
  }

  // Overlay boxes follow the letterboxed picture, not the viewer.
  function fit() {
    if (!cur) return;
    layoutTakes();
    for (const g of root.querySelectorAll('.cmp-grid')) {
      const viewer = g.parentElement;
      const vote = viewer.querySelector('.vote');
      const avail = viewer.clientHeight - 44 - (vote?.offsetHeight ?? 0) - 22;
      const cw = g.firstElementChild?.clientWidth ?? 0;
      const need = Math.max(...[...g.querySelectorAll('[data-fit]')].map((f) => cw / (Number(f.dataset.fit) || 16 / 9) + 40));
      g.style.height = Math.max(160, Math.floor(Math.min(avail, need))) + 'px';
    }
    for (const b of root.querySelectorAll('[data-ar]')) b.style.aspectRatio = b.dataset.ar;
    for (const f of root.querySelectorAll('[data-fit]')) {
      const box = f.parentElement;
      const pad = Number(f.dataset.pad) || 0;
      const bw = box.clientWidth,
        bh = box.clientHeight - pad;
      const ratio = Number(f.dataset.fit) || 16 / 9;
      let w = bw,
        hgt = w / ratio;
      if (hgt > bh) {
        hgt = bh;
        w = hgt * ratio;
      }
      Object.assign(f.style, {
        width: Math.floor(w) + 'px',
        height: Math.floor(hgt) + 'px',
        left: Math.floor((bw - w) / 2) + 'px',
        top: f.dataset.top != null ? '0px' : Math.max(0, Math.floor((bh - hgt) / 2)) + 'px',
      });
    }
    const link = root.querySelector('.crop-link');
    const src = root.querySelector('.crop-col.src .crop-box');
    if (link && src) link.style.height = src.offsetHeight + 'px';
    crop();
    fades();
  }
  // Scroll areas fade at an edge only while more content waits past it.
  function fades() {
    for (const s of root.querySelectorAll('[data-fade]')) {
      s.classList.toggle('can-up', s.scrollTop > 2);
      s.classList.toggle('can-down', s.scrollHeight - s.clientHeight - s.scrollTop > 2);
    }
  }
  function pins() {
    const layer = root.querySelector('.pins');
    if (!layer || !cur) return;
    const t = cur.main?.currentTime ?? 0;
    const hash = media(item(), cur.take)?.hash;
    const list = (item()?.notes ?? []).filter((n) => n.x != null && n.y != null && (!n.hash || n.hash === hash) && Math.abs(n.seconds - t) < 0.75);
    const key = list.map((n) => n.seconds).join() + '|' + (cur.point ? cur.point.join() : '');
    if (layer.dataset.key === key) return;
    layer.dataset.key = key;
    layer.innerHTML = '';
    for (const [x, y, cls, title] of [...list.map((n) => [n.x, n.y, '', n.label]), ...(cur.point ? [[...cur.point, 'new', 'New note']] : [])]) {
      const p = document.createElement('span');
      p.className = 'pin ' + cls;
      p.title = title;
      p.style.left = x * 100 + '%';
      p.style.top = y * 100 + '%';
      layer.append(p);
    }
  }
  function safeLayer(m, platform) {
    const ratio = (m.width || 16) / (m.height || 9);
    if (!cur.safe) return '';
    if (ratio < 1 || platform) {
      const key = platform ?? 'shorts';
      const z = zones?.[key];
      const name = PLATFORMS.find(([k]) => k === key)?.[1] ?? 'Shorts';
      return `<div class="safe v" data-zones="${h(key)}">${(z?.regions ?? [0, 0, 0]).map(() => '<span class="zone"></span>').join('')}<span class="safe-cap">${name} controls · estimate</span></div>`;
    }
    return '<div class="safe h"><span class="title-safe"></span><span class="action-safe"></span><span class="cross"></span><span class="safe-cap">Title safe 90% · action safe 93%</span></div>';
  }
  function placeZones() {
    for (const layer of root.querySelectorAll('[data-zones]')) {
      const z = zones?.[layer.dataset.zones];
      [...layer.querySelectorAll('.zone')].forEach((s, n) => {
        const [x, y, w, hgt] = z?.regions?.[n] ?? [0, 0, 0, 0];
        Object.assign(s.style, { left: x * 100 + '%', top: y * 100 + '%', width: w * 100 + '%', height: hgt * 100 + '%' });
      });
    }
  }
  function mediaTag(m, cls = '', extra = '') {
    return isVideo(m)
      ? `<video class="${cls}" src="${h(m.stream)}" poster="${h(m.poster)}" preload="auto" playsinline ${extra}></video>`
      : `<img class="${cls}" src="${h(m.kind === 'image' && m.type !== 'image/svg+xml' ? m.stream : m.poster)}" alt="" decoding="async">`;
  }
  const said = (i) => i.verdict ?? i.receipt;
  // `dock` sits between the scrolling rail and the decision bar, so it is never clipped.
  const rail = (i, m, parts, dock = '') => `<aside class="rail"><div class="rail-scroll" data-fade>${railHead(i, m)}${parts.join('')}</div>${dock}${foot(i)}</aside>`;

  // ---------- modes ----------
  function cutMode(i) {
    const m = media(i, cur.take);
    const ratio = (m.width || 16) / (m.height || 9);
    return `<section class="media-col">
      <div class="viewer" data-viewer>
        <div class="frame" data-fit="${ratio}" data-frame>
          ${mediaTag(m, 'pic')}
          <div class="pins"></div>
          ${safeLayer(m)}
        </div>
      </div>
      ${transport(m)}
      ${strip(i)}
    </section>
    ${rail(i, m, [verdict(i, m), pick(i, said(i)), notesList(i, m)])}`;
  }

  function pair(i) {
    if (i.compare?.media) return { a: { m: media(i, cur.take), name: 'Ours' }, b: { m: i.compare.media, name: i.compare.reveal ?? 'Rival' } };
    if (i.takes?.length > 1) {
      const a = cur.take;
      const b = a === 0 ? 1 : (a + 1) % i.takes.length;
      return { a: { m: i.takes[a], name: i.takes[a].label }, b: { m: i.takes[b], name: i.takes[b].label } };
    }
    return null;
  }
  function compareMode(i) {
    const p = pair(i);
    if (!p) return cutMode(i);
    if (!sideOrder.has(i.id + cur.take)) sideOrder.set(i.id + cur.take, Math.random() < 0.5);
    const flip = sideOrder.get(i.id + cur.take);
    const [left, right] = flip ? [p.b, p.a] : [p.a, p.b];
    cur.sides = { A: left, B: right };
    const voted = cur.voted;
    const cell = (side, s) => {
      const ratio = (s.m.width || 16) / (s.m.height || 9);
      return `<figure class="cmp-cell${voted === side ? ' won' : ''}${voted && voted !== side && voted !== 'neither' ? ' lost' : ''}">
        <div class="cmp-box"><div class="frame" data-fit="${ratio}" data-pad="40">${mediaTag(s.m, 'pic', 'muted')}<span class="ab">${side}</span>
        <figcaption class="under">${voted ? `<b>${h(s.name)}</b>${voted === side ? ' · your pick' : ''}` : '<span class="muted">Name hidden until you vote</span>'}</figcaption></div></div>
      </figure>`;
    };
    const anyVideo = isVideo(left.m) || isVideo(right.m);
    const vote = `<div class="vote"><span class="vote-q">${i.compare ? 'Which post would you share?' : 'Which take looks better?'}</span>${['A', 'B', 'neither']
      .map((v) => `<button type="button" class="btn${voted === v ? ' on' : ''}" data-vote="${v}" ${voted ? 'disabled' : ''}>${v === 'neither' ? 'Neither' : 'Pick ' + v}</button>`)
      .join('')}</div>`;
    const m = media(i, cur.take);
    return `<section class="media-col">
      <div class="viewer cmp" data-viewer><div class="cmp-grid">${cell('A', left)}${cell('B', right)}</div>${vote}</div>
      ${anyVideo ? transport(isVideo(left.m) ? left.m : right.m) : `<div class="transport still"><span class="muted">${icon('eye')}Blind side by side · the sides get shuffled</span></div>`}
      ${voted ? strip(i) : ''}
    </section>
    ${rail(i, m, [
      `<section class="r-verdict v-agent"><p class="v-tag"><span class="tag t-agent">${icon('compare')}Blind</span><span class="v-who">Side by side</span></p>
      <p class="v-line">${i.compare ? 'Ours against the most-shared rival post. Sides are shuffled and names stay hidden until you vote.' : 'Two takes of this scene, in sync. Sides are shuffled and take names stay hidden until you vote.'}</p>
      ${voted ? `<dl class="kv"><div><dt>Your pick</dt><dd>${voted === 'neither' ? 'Neither' : voted + ' · ' + h(cur.sides[voted].name)}</dd></div></dl>` : ''}</section>`,
      pick(i),
    ])}`;
  }

  function cropMode(i) {
    const m = media(i, cur.take);
    const ratio = (m.width || 16) / (m.height || 9);
    const target = 9 / 16;
    const seg = `<div class="seg" role="group" aria-label="Safe zones for">${PLATFORMS.map(([k, label]) => `<button type="button" data-zone="${k}" class="${cur.zone === k ? 'on' : ''}" aria-pressed="${cur.zone === k}">${label}</button>`).join('')}</div>`;
    if (ratio <= target + 0.01) {
      cur.win = 0;
      return `<section class="media-col"><div class="viewer crop" data-viewer><div class="crop-row solo"><div class="crop-col out"><div class="crop-label"><b>Already 9:16</b><span class="num">${m.width} × ${m.height}</span>${seg}</div><div class="crop-box tall"><div class="frame vphone" data-fit="${ratio}" data-top>${mediaTag(m, 'pic')}${safeLayer(m, cur.zone)}</div></div></div></div></div>${transport(m)}</section>
      ${rail(i, m, [verdict(i, m), pick(i, said(i))])}`;
    }
    const win = target / ratio;
    cur.win = win;
    return `<section class="media-col">
      <div class="viewer crop" data-viewer>
        <div class="crop-row">
          <div class="crop-col src">
            <div class="crop-label"><b>Source ${ratio > 1.7 ? '16:9' : 'frame'}</b><span class="num">${m.width} × ${m.height}</span></div>
            <div class="crop-box" data-ar="${ratio}"><div class="frame" data-fit="${ratio}">${mediaTag(m, 'pic', 'muted')}<div class="crop-win" data-cropwin><span class="mask l"></span><span class="mask r"></span><span class="win"><i></i><i></i><i></i><i></i></span></div></div></div>
            <div class="crop-ctl">
              <dl class="crop-kv"><div><dt>Focal point</dt><dd class="num" data-focal></dd></div><div><dt>Crop width</dt><dd class="num">${Math.round(win * 100)}% of source</dd></div></dl>
              <div class="crop-btns">
                <button type="button" class="btn" data-crop="left" aria-label="Nudge left">${icon('left')}Left</button>
                <button type="button" class="btn" data-crop="center">${icon('target')}Center</button>
                <button type="button" class="btn" data-crop="right" aria-label="Nudge right">Right${icon('right')}</button>
              </div>
              <p class="crop-state" data-cropstate></p>
              <button type="button" class="btn tint" data-crop="save">${icon('save')}Save this 9:16 crop</button>
            </div>
          </div>
          <div class="crop-link" aria-hidden="true"><span class="cl-line"></span><span class="cl-tag">9:16</span>${icon('arrow')}</div>
          <div class="crop-col out">
            <div class="crop-label"><b>Vertical 9:16</b><span class="num">1080 × 1920</span>${seg}</div>
            <div class="crop-box tall"><div class="frame vphone" data-fit="${target}" data-top>${mediaTag(m, 'pic out', 'muted')}${safeLayer(m, cur.zone)}</div></div>
          </div>
        </div>
      </div>
      ${transport(m)}
    </section>
    ${rail(i, m, [verdict(i, m), pick(i, said(i))])}`;
  }
  const cropLeft = () => Math.max(0, Math.min(1 - cur.win, cur.focal - cur.win / 2));
  function crop() {
    const winEl = root.querySelector('[data-cropwin]');
    if (!winEl || !cur?.win) return;
    const left = cropLeft();
    const w = winEl.querySelector('.win');
    w.style.left = left * 100 + '%';
    w.style.width = cur.win * 100 + '%';
    winEl.querySelector('.mask.l').style.width = left * 100 + '%';
    winEl.querySelector('.mask.r').style.width = (1 - left - cur.win) * 100 + '%';
    const out = root.querySelector('.pic.out');
    if (out) out.style.objectPosition = (cur.win >= 1 ? 50 : (100 * left) / (1 - cur.win)) + '% 50%';
    const now = left + cur.win / 2;
    const f = root.querySelector('[data-focal]');
    if (f) f.textContent = Math.round(now * 100) + '% from left';
    const saved = item()?.crops?.[media(item(), cur.take).hash];
    const s = root.querySelector('[data-cropstate]');
    if (s) {
      const moved = saved && Math.abs(saved.focal - now) > 0.004;
      s.className = 'crop-state' + (saved && !moved ? ' saved' : '');
      s.innerHTML = saved
        ? moved
          ? `${icon('fix')}Moved since the ${ct(saved.at)} save. Save again to keep this framing.`
          : `${icon('check')}Saved ${ct(saved.at)} at ${Math.round(saved.focal * 100)}% from left. It stays on this desk.`
        : `${icon('target')}Not saved yet. Drag the frame, then save. It stays on this desk.`;
    }
  }
  async function saveCrop() {
    const i = item();
    if (!i || !cur.win) return;
    const m = media(i, cur.take);
    const focal = +(cropLeft() + cur.win / 2).toFixed(4);
    try {
      const r = await api('inbox/' + encodeURIComponent(i.id) + '/decide', {
        method: 'POST',
        headers: { 'If-Match': String(i.rev ?? 0), 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'crop', x: focal, hash: m.hash, note: '9:16 crop preset', key: uuid() }),
      });
      i.crops = { ...(i.crops ?? {}), [m.hash]: { focal, at: r.result.at } };
      cur.focal = focal;
      crop();
      ctx.toast('9:16 crop saved · stays on this desk', 'ok');
    } catch (e) {
      ctx.toast(e.message, 'fail');
    }
  }
  function nudge(to) {
    if (!cur?.win) return;
    cur.focal = to === 'center' ? 0.5 : Math.max(cur.win / 2, Math.min(1 - cur.win / 2, cropLeft() + cur.win / 2 + (to === 'left' ? -0.02 : 0.02)));
    crop();
  }

  function postMode(i) {
    const p = i.post ?? {};
    const m = media(i, cur.take);
    const av = p.avatar ? `<img class="av" src="${h(p.avatar.poster)}" alt="">` : `<span class="av letter">${h((p.account ?? '?').replace(/^The /, '').slice(0, 1))}</span>`;
    const cutAt = (t, n) => (t.length > n ? t.slice(0, t.lastIndexOf(' ', n)).replace(/[,.;:]$/, '') : t);
    const lead = p.copy ? cutAt(p.copy.split(/\n\s*\n/)[0], 150) : '';
    const more = p.copy && lead.length < p.copy.trim().length;
    const full = p.copy ? h(p.copy).replaceAll('\n', '<br>') : '';
    const copy = p.copy
      ? cur.expanded
        ? full + ' <button type="button" class="more" data-s="less">See less</button>'
        : h(more ? lead.replace(/[.,;:]$/, '') : lead) + (more ? '<button type="button" class="more" data-s="more">… See more</button>' : '')
      : `<span class="muted">${h(p.copyStatus ?? 'No copy yet')}</span>`;
    let phone;
    if (p.platform === 'facebook')
      phone = `<div class="phone fb${cur.expanded ? ' open' : ''}"><div class="fb-bar"><b>facebook</b><span>${icon('search')}${icon('comment')}</span></div>
        <article class="fb-post"><header>${av}<div><b>${h(p.account ?? '')}</b><span>Preview · ${icon('globe')}</span></div><span class="ib">${icon('dots')}</span></header>
        <div class="fb-text">${copy}</div>
        <div class="fb-img" data-ar="${Math.max(0.8, (m.width || 4) / (m.height || 5))}">${mediaTag(m, '')}</div>
        <div class="fb-meta"><span>Preview only · no live counts</span></div>
        <footer><span>${icon('like')}Like</span><span>${icon('comment')}Comment</span><span>${icon('share')}Share</span></footer></article></div>`;
    else if (p.platform === 'shorts')
      phone = `<div class="phone shorts"><div class="sh-media">${mediaTag(m, '', 'muted loop autoplay')}</div>
        <div class="sh-rail"><span>${icon('like')}<i>Like</i></span><span>${icon('dislike')}<i>Dislike</i></span><span>${icon('comment')}<i>Comment</i></span><span>${icon('share')}<i>Share</i></span><span>${icon('remix')}<i>Remix</i></span></div>
        <div class="sh-foot"><p class="sh-ch">${av}<b>@${h((p.account ?? '').replace(/\s+/g, ''))}</b><span class="sub-btn">Subscribe</span></p><p class="sh-cap">${p.copy ? h(lead) : copy}</p><p class="sh-music">${icon('music')}Original sound</p></div></div>`;
    else
      phone = `<div class="phone yt"><div class="yt-player"><img src="${h(m.poster)}" alt="">${m.seconds ? `<span class="chip br num">${dur(m.seconds, m.master)}</span>` : ''}</div>
        <div class="yt-body"><h3>${p.title ? h(p.title) : `<span class="muted">${h(p.copyStatus ?? 'Title not written yet')}</span>`}</h3>
        <p class="yt-meta">Preview · not published</p>
        <div class="yt-ch">${av}<b>${h(p.account ?? '')}</b><span class="sub-btn">Subscribe</span></div>
        <div class="yt-acts"><span>${icon('like')}Like</span><span>${icon('dislike')}</span><span>${icon('share')}Share</span><span>${icon('dots')}</span></div>
        <div class="yt-desc">${p.copy ? h(lead) : '<span class="muted">Description not written yet</span>'}</div></div></div>`;
    const gate = (p.gate ?? [])
      .map((g) => `<li class="g-${g.tone}"><span class="gi">${icon(g.tone === 'pass' ? 'check' : g.tone === 'fail' ? 'close' : 'warn')}</span><div><b>${h(g.rule)}</b>${g.note ? `<span>${h(g.note)}</span>` : ''}</div></li>`)
      .join('');
    const passed = (p.gate ?? []).filter((g) => g.tone === 'pass').length;
    // The gate sits right above the decision bar: one line when every rule passed, open when one did not.
    const clear = passed === (p.gate ?? []).length;
    const dock = gate
      ? `<details class="gate-dock ${clear ? 'g-clear' : 'g-open'}"${(cur.gate ?? !clear) ? ' open' : ''}><summary>${icon(clear ? 'shield' : 'warn')}<span class="gd-t">Pre-post checks</span><span class="gd-n num">${passed} of ${p.gate.length} good</span>${icon('up', 'gd-c')}</summary><ul class="gate">${gate}</ul></details>`
      : '';
    const name = { facebook: 'Facebook feed', shorts: 'YouTube Shorts', youtube: 'YouTube watch page' }[p.platform] ?? 'Preview';
    // The whole caption is readable beside the preview, so a sign-off never rests on "See more".
    const words = p.platform === 'youtube' ? 'Title and description' : p.platform === 'shorts' ? 'On-screen captions' : 'Full caption';
    const sheet = `<aside class="copy-sheet" aria-label="${words}">
        <header><span class="cs-h">${icon('text')}${words}</span>${p.copy ? `<span class="cs-n num">${p.copy.length.toLocaleString('en-US')} characters</span>` : ''}</header>
        ${p.copyStatus ? `<p class="cs-status${p.copy ? ' ok' : ''}">${icon(p.copy ? 'check' : 'warn')}${h(p.copyStatus)}</p>` : ''}
        <div class="copy-scroll" data-fade>
          ${p.title ? `<div class="cs-block"><p class="cap">Title</p><p class="cs-title">${h(p.title)}</p></div>` : ''}
          ${
            p.copy
              ? `<div class="copy-body">${p.copy
                  .split(/\n\s*\n/)
                  .map((b) => `<p>${h(b).replaceAll('\n', '<br>')}</p>`)
                  .join('')}</div>`
              : `<p class="cs-empty">${p.platform === 'youtube' ? 'The description is not written yet.' : 'No caption is written yet.'}</p>`
          }
          ${p.comment ? `<div class="cs-block pinned"><p class="cap">${icon('pin')}Pinned comment</p><p>${h(p.comment)}</p></div>` : ''}
        </div>
      </aside>`;
    return `<section class="media-col">
      <div class="viewer post" data-viewer><div class="post-grid">
        <div class="post-wrap"><p class="post-cap">${icon('post')}${name}<span class="muted">· post preview</span>${i.blocked ? `<span class="flag fail">${icon('lock')}Still cooking</span>` : ''}</p><div class="post-scale">${phone}</div></div>
        ${sheet}
      </div></div>
    </section>
    ${rail(
      i,
      m,
      [
        verdict(i, m),
        pick(i, said(i)),
        `<section class="r-sec r-prov"><p class="r-h">Where it's from<span class="tag t-${p.rights?.tone === 'fail' ? 'held' : 'ok'}">${icon(p.rights?.tone === 'fail' ? 'lock' : 'shield')}${h(p.rights?.label ?? 'On file')}</span></p>
        ${p.provenance ? `<p class="r-line">${h(p.provenance)}</p>` : ''}${p.rights?.line ? `<p class="r-line muted">${h(p.rights.line)}</p>` : ''}</section>`,
      ],
      dock,
    )}`;
  }

  function draw() {
    const i = item();
    if (!i) return close();
    teardown();
    const body = { cut: cutMode, compare: compareMode, crop: cropMode, post: postMode }[cur.mode](i);
    root.innerHTML = `<div class="stage m-${cur.mode}" role="dialog" aria-modal="true" aria-label="${h(i.title)}">${top(i)}<div class="stage-body">${body}</div></div>`;
    const videos = [...root.querySelectorAll('.media-col video')];
    const m = media(i, cur.take);
    if (cur.mode === 'compare' && cur.sides) {
      if (videos.length) wire(isVideo(cur.sides.A.m) ? cur.sides.A.m : cur.sides.B.m, videos);
    } else if (cur.mode !== 'post') wire(m, videos);
    for (const img of root.querySelectorAll('.frame img')) img.addEventListener('load', fit, { once: true });
    for (const s of root.querySelectorAll('[data-fade]')) s.addEventListener('scroll', fades, { passive: true });
    const viewer = root.querySelector('.m-cut .viewer');
    if (viewer && narrow()) {
      const ratio = (m.width || 16) / (m.height || 9);
      viewer.style.height = Math.round(Math.min(window.innerHeight * 0.62, viewer.clientWidth / ratio)) + 'px';
    }
    fit();
    placeZones();
    const fi = root.querySelector('.fix-in');
    if (fi) fi.focus();
  }
  function refresh() {
    if (!cur || root.hidden) return;
    const i = item();
    if (!i) return close();
    if (cur.hash !== media(i,cur.take)?.hash) return open(i.id,home(i));
    const railFoot = root.querySelector('.rail-foot');
    if (railFoot && !cur.fixing) railFoot.outerHTML = foot(i);
    const v = cur.mode === 'compare' ? null : root.querySelector('.r-verdict');
    if (v) v.outerHTML = verdict(i, media(i, cur.take), v.querySelector('details')?.open);
    fades();
  }

  // ---------- actions ----------
  function setMode(mode) {
    const i = item();
    if (!avail(i).includes(mode)) return;
    cur.start = cur.main?.currentTime;
    ctx.go(i.id, mode, i.takes ? cur.take : undefined);
  }
  function move(d) {
    const list = ctx.items();
    const n = list.findIndex((x) => x.id === cur.id);
    const next = list[(n + d + list.length) % list.length];
    if (next) ctx.go(next.id, avail(next).includes(cur.mode) ? cur.mode : home(next));
  }
  // No-default calls take the same key or click twice.
  function confirmed(label) {
    const i = item();
    if (!i.perimeter || cur.confirm) return true;
    const token = cur;
    cur.confirm = true;
    refresh();
    window.setTimeout(() => {
      if (cur === token && cur.confirm) {
        cur.confirm = false;
        refresh();
      }
    }, 4000);
    ctx.toast('Your call. Click once more to ' + lower(label) + '.', 'hold');
    return false;
  }
  function act(a) {
    const i = item();
    const st = ctx.status(i);
    if (a === 'undo') return ctx.undo(i);
    if (a === 'sendfix') return sendFix(root.querySelector('.fix-in')?.value ?? '');
    if (a === 'cancelfix') {
      cur.fixing = false;
      cur.point = null;
      refresh();
      return pins();
    }
    if (a === 'more' || a === 'less') {
      cur.expanded = a === 'more';
      return draw();
    }
    if (st) return;
    if (a === 'accept') {
      const p = plan(i);
      if (!p.act) return;
      if (p.act === 'fix' && !p.note) return act('fix');
      if (!confirmed(p.label)) return;
      return ctx.decide(i, p.act, p.note, extra());
    }
    if (a === 'approve') {
      if (i.blocked) return ctx.toast(i.blocked, 'fail');
      if (!confirmed('Approve')) return;
      return ctx.decide(i, 'approve', null, extra());
    }
    if (a === 'hold' && !i.blocked) return ctx.decide(i, 'hold', i.recommendation?.action === 'hold' ? i.recommendation.note : null, extra());
    if (a === 'fix') {
      cur.fixing = true;
      cur.main?.pause();
      const rf = root.querySelector('.rail-foot');
      if (rf) rf.outerHTML = foot(i);
      cur.paint?.();
      root.querySelector('.fix-in')?.focus();
    }
  }
  function extra() {
    const t = cur.main ? cur.main.currentTime : null;
    return {
      hash: media(item(), cur.take).hash,
      ...(t != null && Number.isFinite(t) ? { seconds: +t.toFixed(3) } : {}),
      ...(cur.point ? { x: cur.point[0], y: cur.point[1] } : {}),
    };
  }
  function sendFix(text) {
    const i = item();
    const note = text.trim() || i.recommendation?.note;
    if (!note) return;
    const e = extra();
    cur.fixing = false;
    cur.point = null;
    ctx.decide(i, 'fix', note, e);
  }
  function vote(v) {
    if (cur.voted || !cur.sides) return;
    cur.voted = v;
    const i = item();
    const s = cur.sides;
    const note =
      'Blind compare: ' +
      (v === 'neither' ? 'neither of ' + s.A.name + ' and ' + s.B.name : s[v].name + ' over ' + s[v === 'A' ? 'B' : 'A'].name);
    api('inbox/' + encodeURIComponent(i.id) + '/decide', {
      method: 'POST',
      headers: { 'If-Match': String(i.rev ?? 0), 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'note', note, key: uuid() }),
    }).catch(() => {});
    const t = cur.main?.currentTime;
    cur.start = t;
    draw();
  }
  function redraw() {
    cur.start = cur.main?.currentTime;
    draw();
  }

  root.addEventListener('click', (e) => {
    if (!cur) return;
    const t = e.target.closest('[data-s],[data-mode],[data-take],[data-seek],[data-t],[data-vote],[data-page],[data-crop],[data-zone],[data-frame]');
    if (!t) return;
    if (t.dataset.s === 'close') return ctx.close();
    if (t.dataset.s === 'prev') return move(-1);
    if (t.dataset.s === 'next') return move(1);
    if (t.dataset.s) return act(t.dataset.s);
    if (t.dataset.mode) return setMode(t.dataset.mode);
    if (t.dataset.page) {
      cur.page = (cur.page ?? 0) + Number(t.dataset.page);
      return fit();
    }
    if (t.dataset.crop) return t.dataset.crop === 'save' ? saveCrop() : nudge(t.dataset.crop);
    if (t.dataset.zone) {
      cur.zone = t.dataset.zone;
      cur.safe = true;
      return redraw();
    }
    if (t.dataset.take != null) {
      cur.start = undefined;
      return ctx.go(cur.id, cur.mode, Number(t.dataset.take));
    }
    if (t.dataset.seek != null) {
      cur.main?.pause();
      return cur.seek?.(Number(t.dataset.seek));
    }
    if (t.dataset.vote) return vote(t.dataset.vote);
    if (t.dataset.t) {
      const v = cur.main;
      const k = t.dataset.t;
      if (k === 'play') return cur.toggle?.();
      if (k === 'back') return cur.frame?.(-1);
      if (k === 'fwd') return cur.frame?.(1);
      if (k === 'safe') {
        cur.safe = !cur.safe;
        return redraw();
      }
      if (!v) return;
      if (k === 'mute') {
        v.muted = !v.muted;
        t.innerHTML = icon(v.muted ? 'mute' : 'volume');
      }
      if (k === 'loop') {
        v.loop = !v.loop;
        t.classList.toggle('on', v.loop);
      }
      if (k === 'rate') {
        const r = { 1: 0.5, 0.5: 0.25, 0.25: 2, 2: 1 }[v.playbackRate] ?? 1;
        for (const x of root.querySelectorAll('.media-col video')) x.playbackRate = r;
        t.textContent = r + '×';
      }
      return;
    }
    if (t.dataset.frame != null && cur.fixing) {
      const r = t.getBoundingClientRect();
      cur.point = [+((e.clientX - r.left) / r.width).toFixed(4), +((e.clientY - r.top) / r.height).toFixed(4)];
      pins();
      const cap = root.querySelector('.fixbox .cap');
      if (cap && !cap.textContent.includes('pinned')) cap.insertAdjacentText('beforeend', ' · pinned to a spot');
      root.querySelector('.fix-in')?.focus();
    } else if (t.dataset.frame != null) cur.toggle?.();
  });
  root.addEventListener('keydown', (e) => {
    if (!e.target.classList?.contains('fix-in')) return;
    e.stopPropagation();
    if (e.key === 'Escape') {
      cur.fixing = false;
      cur.point = null;
      refresh();
      pins();
    } else if (e.key === 'Enter') sendFix(e.target.value);
  });
  // The gate keeps the state it was left in while this item stays on stage.
  root.addEventListener(
    'toggle',
    (e) => {
      if (cur && e.target.classList?.contains('gate-dock')) {
        cur.gate = e.target.open;
        fades();
      }
    },
    true,
  );
  let dragging = false;
  root.addEventListener('pointerdown', (e) => {
    if (e.target.closest('[data-cropwin] .win')) {
      dragging = true;
      e.target.setPointerCapture?.(e.pointerId);
    }
  });
  root.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const box = root.querySelector('[data-cropwin]').getBoundingClientRect();
    cur.focal = Math.max(cur.win / 2, Math.min(1 - cur.win / 2, (e.clientX - box.left) / box.width));
    crop();
  });
  root.addEventListener('pointerup', () => (dragging = false));
  window.addEventListener('resize', () => cur && fit());

  function key(e) {
    const k = e.key;
    if (k === 'Escape') {
      if (cur.fixing) {
        cur.fixing = false;
        return refresh();
      }
      return ctx.close();
    }
    if (k === ' ') cur.toggle?.();
    else if (k === ',') cur.frame?.(-1);
    else if (k === '.') cur.frame?.(1);
    else if (k === 'ArrowLeft' && cur.mode === 'crop' && cur.win) nudge('left');
    else if (k === 'ArrowRight' && cur.mode === 'crop' && cur.win) nudge('right');
    else if (k === 's' && cur.mode === 'crop' && cur.win) saveCrop();
    else if (k === 'ArrowLeft') cur.seek?.((cur.main?.currentTime ?? 0) - (e.shiftKey ? 5 : 1));
    else if (k === 'ArrowRight') cur.seek?.((cur.main?.currentTime ?? 0) + (e.shiftKey ? 5 : 1));
    else if (k === 'j') move(1);
    else if (k === 'k') move(-1);
    else if (k === 'Enter') act('accept');
    else if (k === 'a') act('approve');
    else if (k === 'r') act('fix');
    else if (k === 'h') act('hold');
    else if (k === 'u') act('undo');
    else if (k === 'p') {
      cur.safe = !cur.safe;
      redraw();
    } else if (k === 'm' && cur.main) cur.main.muted = !cur.main.muted;
    else if (k === '1' && cur.mode === 'compare') vote('A');
    else if (k === '2' && cur.mode === 'compare') vote('B');
    else if (k === '0' && cur.mode === 'compare') vote('neither');
    else if (['c', 'v', 'x', 'b'].includes(k)) setMode({ c: 'cut', v: 'compare', x: 'crop', b: 'post' }[k]);
    else if (k === '[' && item().takes?.length > 1) ctx.go(cur.id, cur.mode, Math.max(0, cur.take - 1));
    else if (k === ']' && item().takes?.length > 1) ctx.go(cur.id, cur.mode, Math.min(item().takes.length - 1, cur.take + 1));
    else return;
    e.preventDefault();
  }

  return {
    open,
    close,
    refresh,
    key,
    home,
    current: item,
    setMode,
    act,
    isOpen: () => !!cur && !root.hidden,
  };
}
