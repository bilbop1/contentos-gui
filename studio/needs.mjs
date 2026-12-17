import { h, icon, api, ago } from './ui.mjs';

// "Needs you": one calm list of everything that waits on the owner outside this app. It only
// reads. Links open in a new tab, packs are shown as text and copied with one click. Nothing
// here can decide, post or change a file.
const size = (bytes) => (bytes < 1024 ? bytes + ' B' : Math.max(1, Math.round(bytes / 1024)) + ' KB');
const tone = { P0: 'fail', P1: 'hold', P2: 'info', P3: 'info' };

export function createNeeds({ panel, layer, toast, onChange }) {
  let data = null;
  const packs = new Map(); // pack id -> loaded pack or { error }
  const texts = new Map(); // copy key -> text, so no long text ever sits in an attribute
  const isOpen = () => !!layer.querySelector('.needs');

  async function load() {
    try {
      const next = await api('blockers');
      const changed = next.stamp !== data?.stamp || next.available !== data?.available;
      data = next;
      if (changed) {
        onChange?.();
        if (isOpen()) draw();
      }
    } catch {
      if (data) return;
      data = { available: false, open: 0, buckets: [], reminders: [], packets: [] };
    }
  }

  const pill = (p) => `<span class="nd-pri p-${tone[p] ?? 'info'}">${h(p)}</span>`;
  const counts = () =>
    Object.entries(data.counts ?? {})
      .map(([p, n]) => `<span class="nd-pri p-${tone[p] ?? 'info'}">${h(p)} <b class="num">${n}</b></span>`)
      .join('');

  // The strip on the Now view. One button, the whole width, wraps instead of cutting off.
  function bar() {
    if (!data?.available) return '';
    if (!data.open)
      return `<button type="button" class="needs-bar calm" data-act="needs">${icon('check')}<span class="nb-t">Needs you</span><span class="nb-top">${h(data.empty ?? "Nothing's waiting on you right now.")}</span><span class="nb-go">Open${icon('right')}</span></button>`;
    return `<button type="button" class="needs-bar${data.urgent ? ' hot' : ''}" data-act="needs">
      ${icon('spark')}<span class="nb-t">Needs you</span><b class="nb-n num">${data.open}</b>
      <span class="nb-pills">${counts()}</span>
      ${data.top ? `<span class="nb-top"><span class="nb-first">First up:</span> ${h(data.top.title)}</span>` : ''}
      <span class="nb-go">See all${icon('right')}</span>
    </button>`;
  }

  function copyButton(text, what, label = 'Copy') {
    const key = 'c' + texts.size;
    texts.set(key, { text, what });
    return `<button type="button" class="btn nd-copy" data-nd-copy="${key}">${icon('text')}${h(label)}</button>`;
  }
  function packBody(p) {
    const got = packs.get(p.id);
    if (!got) return `<p class="muted">Loading…</p>`;
    if (got.error) return `<p class="nd-err">${icon('warn')}${h(got.error)}</p>`;
    const rows = got.blocks
      .map(
        (b) => `<div class="nd-block">
          <div class="nd-bh"><p class="nd-bl">${h(b.label)}${b.section ? `<span class="nd-bs">${h(b.section)}</span>` : ''}</p>${copyButton(b.text, b.label)}</div>
          <pre class="nd-pre">${h(b.text)}</pre>
        </div>`,
      )
      .join('');
    return `${rows ? `<p class="nd-hint">Tap Copy on the piece you need.</p>${rows}` : ''}
      <details class="nd-all"><summary>${icon('right')}<span>The whole file</span></summary><pre class="nd-pre full">${h(got.text)}</pre></details>
      <div class="nd-row">${copyButton(got.text, got.name, 'Copy the whole file')}</div>`;
  }
  const pack = (p) =>
    `<details class="nd-pack" data-pack="${h(p.id)}"${packs.has(p.id) ? ' open' : ''}><summary>${icon('text')}<span class="nd-pn">${h(p.name)}</span><span class="nd-ps num">${size(p.bytes)}</span><span class="nd-open">Preview and copy${icon('down')}</span></summary><div class="nd-pb">${packBody(p)}</div></details>`;
  const link = (l) =>
    `<a class="btn nd-link" href="${h(l.url)}" target="_blank" rel="noopener noreferrer">${icon('external')}<span>Open in browser</span><span class="nd-host">${h(l.host)}</span></a>`;

  function item(i) {
    return `<article class="nd-item p-${tone[i.priority] ?? 'info'}" data-need="${h(i.id)}">
      <p class="nd-meta">${pill(i.priority)}${i.deadline ? `<span class="nd-due">${icon('calendar')}${h(i.deadline)}</span>` : ''}</p>
      <h4 class="nd-title">${h(i.title)}</h4>
      ${i.why ? `<p class="nd-why">${h(i.why)}</p>` : ''}
      ${i.details?.length ? `<ul class="nd-more">${i.details.map((d) => `<li>${h(d)}</li>`).join('')}</ul>` : ''}
      ${i.where ? `<p class="nd-where"><span class="nd-wl">Where:</span> ${h(i.where)}</p>` : ''}
      ${i.trimmed ? `<p class="nd-trim">Some of the note was left out because it was written in shorthand.</p>` : ''}
      ${i.links?.length ? `<div class="nd-row">${i.links.map(link).join('')}</div>` : ''}
      ${i.packets?.length ? i.packets.map(pack).join('') : ''}
    </article>`;
  }

  function body() {
    if (!data) return '<p class="muted">Loading…</p>';
    if (!data.available) return `<div class="needs"><p class="nd-empty">${icon('warn')}${h(data.note || "There's no list of things waiting on you on this PC.")}</p></div>`;
    const sections = data.buckets
      .map(
        (b) => `<section class="nd-bucket b-${h(b.id)}"><div class="nd-bhead"><h3>${h(b.label)}</h3><span class="nd-count num">${b.items.length}</span><span class="nd-note">${h(b.note)}</span></div>
        ${b.items.map(item).join('')}</section>`,
      )
      .join('');
    const loose = data.packets?.length
      ? `<section class="nd-bucket b-packs"><div class="nd-bhead"><h3>Copy-paste packs</h3><span class="nd-count num">${data.packets.length}</span><span class="nd-note">Ready to grab.</span></div>${data.packets.map(pack).join('')}</section>`
      : '';
    const small = data.reminders?.length
      ? `<section class="nd-bucket b-small"><div class="nd-bhead"><h3>Small stuff</h3><span class="nd-count num">${data.reminders.length}</span><span class="nd-note">No rush on these.</span></div>
        <ul class="nd-rem">${data.reminders.map((r) => `<li><span>${h(r.text)}</span>${(r.links ?? []).map(link).join('')}</li>`).join('')}</ul></section>`
      : '';
    return `<div class="needs">
      <button type="button" class="btn" data-reminder-preview>Preview reminder</button>
      <p class="nd-sum">${data.open ? `<b class="num">${data.open}</b> ${data.open === 1 ? 'thing is' : 'things are'} waiting on you<span class="nb-pills">${counts()}</span>` : h(data.empty ?? "Nothing's waiting on you right now.")}</p>
      <p class="nd-fresh">${icon('eye')}Look only. Nothing here posts, pays or changes a file.${data.asOf ? ' List updated ' + h(ago(data.asOf) || 'just now') + '.' : ''}${data.checked ? ' Last checked ' + h(data.checked) + '.' : ''}</p>
      ${sections}${loose}${small}
    </div>`;
  }

  function draw() {
    const keepOpen = [...layer.querySelectorAll('.nd-pack[open]')].map((d) => d.dataset.pack);
    const y = layer.querySelector('.panel-body')?.scrollTop ?? 0;
    texts.clear();
    panel('Needs you', body());
    for (const d of layer.querySelectorAll('.nd-pack')) if (keepOpen.includes(d.dataset.pack)) d.open = true;
    const scroller = layer.querySelector('.panel-body');
    if (scroller) scroller.scrollTop = y;
  }
  async function open() {
    draw();
    await load();
    if (isOpen()) draw();
  }

  async function copy(key) {
    const entry = texts.get(key);
    if (!entry) return;
    try {
      const board = window.navigator?.clipboard;
      if (board?.writeText) await board.writeText(entry.text);
      else {
        const area = document.createElement('textarea');
        area.value = entry.text;
        area.setAttribute('readonly', '');
        area.className = 'nd-clip';
        document.body.append(area);
        area.select();
        const ok = document.execCommand?.('copy');
        area.remove();
        if (!ok) throw Error('no copy');
      }
      toast('Copied · ' + entry.what, 'ok');
    } catch {
      toast("Couldn't copy that. Select the text and copy it by hand.", 'fail');
    }
  }
  async function showPack(id) {
    if (packs.has(id)) return;
    try {
      packs.set(id, await api('blockers/packets/' + encodeURIComponent(id)));
    } catch (e) {
      packs.set(id, { error: e.message });
    }
    if (isOpen()) draw();
  }

  layer.addEventListener('click', (e) => {
    const c = e.target.closest('[data-nd-copy]');
    if (c && layer.querySelector('.needs')?.contains(c)) copy(c.dataset.ndCopy);
  });
  // A pack loads the first time it is opened.
  layer.addEventListener(
    'toggle',
    (e) => {
      const d = e.target;
      if (d.classList?.contains('nd-pack') && d.open) showPack(d.dataset.pack);
    },
    true,
  );

  return { load, bar, open, isOpen, data: () => data };
}
