import { formats, checks, captionLength } from './rules.mjs';

const $ = (id) => document.getElementById(id);
const shell = $('shell');
const h = (s) =>
  String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const button = (action, label, id = '', style = '') =>
  `<button type="button" class="${style}" data-action="${action}" data-id="${h(id)}">${h(label)}</button>`;
const input = (id, label, value = '', type = 'text', extra = '') =>
  `<label>${h(label)}<input id="${id}" type="${type}" value="${h(value)}" ${extra}></label>`;
const area = (id, label, value = '') =>
  `<label>${h(label)}<textarea id="${id}">${h(value)}</textarea></label>`;
const option = (id, name, value) =>
  `<option value="${h(id)}" ${id === value ? 'selected' : ''}>${h(name)}</option>`;
const tag = (label, cls = '') => `<span class="tag ${cls}">${h(label)}</span>`;
const bar = (title, actions = '') =>
  `<div class="bar"><h1>${h(title)}</h1><div class="actions">${actions}</div></div>`;
const ct = (ms) =>
  new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'America/Chicago',
  }).format(ms) + ' CT';
const when = (s) =>
  s
    ? new Date(s + 'Z').toLocaleString('en-US', {
        timeZone: 'UTC',
        dateStyle: 'medium',
        timeStyle: 'short',
      }) + ' CT'
    : 'Unscheduled';
const short = (id) => id.slice(0, 8);
const val = (id) => $(id).value;
const networks = [...new Set(Object.values(formats).map((f) => f.network))];
const pages = ['Drafts', 'Media', 'Review', 'Calendar', 'Results', 'Recovery'];
let db,
  brand,
  page,
  edit,
  active,
  dirty = false,
  busy = false;
const own = (arr) => arr.filter((i) => i.brand === brand?.id);
const media = (id) => db.media.find((m) => m.id === id);
const draft = (id) => db.drafts.find((d) => d.id === id);
const label = (d) => d.title + ' · #' + short(d.id) + ' · v' + d.version;
const account = (v) => formats[v.platform].label + ' · ' + v.handle;
const warning = (v) => checks(v, media(v.media));
const badge = (v) =>
  tag(
    v.decision?.status || (v.checked ? 'Checked' : 'Unchecked'),
    v.decision?.status === 'approved' ? 'good' : 'hold',
  );
const item = (m) => m.name + ' · ' + m.width + ' × ' + m.height + ' · ' + short(m.hash);
const picture = (m) =>
  !m
    ? '<div class="slot">No media attached</div>'
    : m.type.startsWith('video/')
      ? `<video controls muted playsinline preload="metadata" src="/api/media/${m.id}"></video>`
      : `<img src="/api/media/${m.id}" alt="${h(m.name)}">`;
function say(message = '', error = false) {
  $('notice').textContent = message;
  $('notice').className = error ? 'error' : '';
}
async function request(path, method = 'GET', data) {
  const response = await fetch('/api/' + path, {
    method,
    headers:
      method === 'GET'
        ? path.endsWith('/dry-run')
          ? { 'If-Match': String(db.rev) }
          : {}
        : {
            'If-Match': String(db.rev),
            'Content-Type': data instanceof File ? 'application/octet-stream' : 'application/json',
          },
    body: data instanceof File ? data : JSON.stringify(data),
  });
  const out = await response.json();
  if (!response.ok) throw Error(out.error);
  return out;
}
async function load(id) {
  db = await request('state');
  brand = db.brands.find((b) => b.id === id) ?? db.brands[0];
  void refreshReminders();
}

let reminderRequest = 0;
async function refreshReminders() {
  const seq = ++reminderRequest;
  const box = $('reminders');
  try {
    const { items, upcoming } = await request('reminders');
    if (seq !== reminderRequest) return;
    const rows = items.map((r) => `<div class="row">
      ${tag(r.status, r.status === 'Due Soon' ? 'hold' : 'late')}
      <div><b>${h(label(r))}</b><p>${h(r.brandName)} · ${h(account(r))}</p></div>
      <strong>${when(r.when)}</strong>
      ${button('target', 'Review draft', r.id + '/' + r.platform)}</div>`);
    const html = rows.join('') || `<p>No open alerts · ${upcoming} later target${upcoming === 1 ? '' : 's'}</p>`;
    // Leave focus and the scroll position alone while the operator is reading.
    if (box.lastView !== html) {
      box.innerHTML = html;
      box.lastView = html;
    }
  } catch {
    if (seq !== reminderRequest) return;
    box.lastView = null;
    box.textContent = 'Reminders unavailable. Check the calendar before leaving.';
  }
}

function queueView(queue) {
  if (!queue.available) return tag('GPU queue unavailable', 'hold');
  const nodes = queue.nodes.map((n) => {
    const slots = n.reachable ? `${n.gpuUsed} / ${n.gpuSlots ?? '?'} in use` : 'unreachable';
    return tag([n.name, slots, n.mode, n.hold && 'admission paused'].filter(Boolean).join(' · '),
      !n.reachable || n.hold ? 'hold' : 'good');
  });
  const jobs = queue.tickets.map((t) => `<div class="row">
    ${tag(t.state)}<div>${h(t.name)} <small>${h(t.lane)}</small></div>
    <b>${h(t.kind.toUpperCase())}</b> ${h(t.node || 'Unassigned')}</div>`);
  return `<div class="actions"><b>GPU slots</b>${nodes.join('')}<small>${jobs.length} job${jobs.length === 1 ? '' : 's'} in queue</small></div>
    <div id="jobs">${jobs.join('')}</div>`;
}

let checking = false;
async function refreshPortfolio() {
  if (checking) return;
  checking = true;
  const sample = $('sample'), box = $('sources');
  try {
    const { sampledAt, projects, queue } = await request('portfolio');
    const cards = projects.map((p) => {
      const detail = !p.available ? tag('Source unavailable', 'hold')
        : p.head ? `<p>Git HEAD · <code title="${h(p.head)}">${h(p.head.slice(0, 10))}</code></p>`
        : `<p>${h(p.repo)} · ${h(p.gate)}</p><small>${h(p.limits)}</small>`;
      return `<div><h3>${h(p.name)}</h3>${detail}</div>`;
    });
    box.innerHTML = `<div class="grid">${cards.join('')}</div>${queueView(queue)}`;
    sample.textContent = 'Checked ' + ct(sampledAt);
  } catch {
    sample.textContent = '';
    box.textContent = 'Portfolio unavailable. Retrying on the next refresh.';
  } finally {
    checking = false;
  }
}
async function change(path, method, data, next, focus) {
  const { result } = await request(path, method, data);
  await load(path.startsWith('brands') ? result.id : brand?.id);
  dirty = false;
  if (next === 'Detail') active = focus ?? result.id;
  show(next);
  say('Saved locally · revision ' + db.rev);
}
function canLeave() {
  return !dirty || confirm('Discard unsaved changes?');
}
function show(view) {
  page = brand ? view : 'Add brand';
  say();
  dirty = false;
  const links = brand
    ? `<nav><select aria-label="Current brand" id="brand">${db.brands.map((b) => option(b.id, b.name, brand.id)).join('')}</select>
    ${pages.map((t) => button('go', t, t, page === t ? 'on' : '')).join('')}
    ${button('go', 'Accounts', 'Accounts', 'end')}${button('go', '+ Brand', 'Add brand')}</nav>`
    : '';
  shell.innerHTML =
    links +
    {
      'Add brand': () => accounts(),
      Accounts: () => accounts(brand),
      Drafts: library,
      Compose: compose,
      Detail: detail,
      Media: assets,
      Calendar: calendar,
      Review: reviews,
      Results: results,
      Recovery: recovery,
    }[page]();
  if (page === 'Compose') {
    for (const v of edit.variants) {
      for (const key of ['title', 'caption']) {
        const field = $(v.platform + '-' + key);
        if (field && (v[key + 'Custom'] || v[key] !== edit[key])) field.dataset.custom = '1';
      }
    }
    updatePreviews();
  }
  window.history.replaceState(null, '', page === 'Detail' ? '#draft/' + active : window.location.pathname);
}
function accounts(b) {
  return (
    bar(b ? 'Destination directory' : 'Create a brand') +
    `<div class="cols">
    <section class="panel stack">${input('name', 'Brand name', b?.name)}
    ${networks.map((n) => input(n, n === 'facebook' ? 'Facebook Page' : n[0].toUpperCase() + n.slice(1), b?.accounts[n], 'text', 'placeholder="@handle"')).join('')}
    <div class="actions">${button('brand', b ? 'Save accounts' : 'Create workspace', '', 'primary')}
    ${b ? button('remove', 'Delete empty brand', 'brands/' + b.id, 'danger') : ''}</div></section>
    <aside class="stack panel"><h2>Local drafts only</h2><p>Enter at least one public handle. Long videos and Shorts use the same YouTube account. Leave other platforms empty until you need them.</p>
    <p>These labels help check your destination. No login or credentials are needed. Changing a destination clears its review.</p>
    <p>Upload the master and vertical cuts in Media, then create a draft. Use a project name to keep different series apart.</p></aside></div>`
  );
}
function library() {
  const rows = own(db.drafts).reverse();
  return (
    bar(brand.name, button('new', '+ New draft', '', 'primary')) +
    `<section class="stack">
    <div class="row"><div>${rows.length} drafts · ${own(db.media).length} media files · ${own(db.calendar).filter((c) => c.status === 'held').length} held slots</div>
    ${button('go', 'Upload media', 'Media')}</div>
    ${
      rows
        .map(
          (
            d,
          ) => `<article class="stack"><div class="actions">${tag(d.project || 'Unfiled')}<small>#${short(d.id)} · v${d.version}</small>
    ${button('open', 'Open draft', d.id, 'end')}</div><h2>${h(d.title)}</h2>
    <p>${h(d.caption.slice(0, 200))}</p>${d.variants.map((v) => `<div class="row"><div>${h(account(v))}</div>${badge(v)}<small>${when(v.when)}</small></div>`).join('')}</article>`,
        )
        .join('') ||
      '<div class="empty stack"><h2>Start with one story</h2><p>Add a file in Media or start with text. You can save unfinished variants and resolve warnings later.</p></div>'
    }</section>`
  );
}
function assets() {
  return (
    bar('Media library') +
    `<div class="stack"><section class="panel stack">
    ${input('file', 'MP4, PNG or JPEG · up to 8 GiB', '', 'file', 'accept="video/mp4,image/png,image/jpeg"')}
    <div>${button('upload', 'Import file', '', 'primary')}</div></section>
    <div class="grid">${own(db.media)
      .map(
        (m) => `<article class="stack">${picture(m)}<h3>${h(item(m))}</h3>
     <small>${(m.bytes / 1048576).toFixed(2)} MB ${m.seconds ? ' · ' + m.seconds.toFixed(1) + 's' : ''}</small>
     <div class="actions">${button('from', 'New draft', m.id)}${button('remove', 'Remove', 'media/' + m.id, 'danger')}</div></article>`,
      )
      .join('')}</div></div>`
  );
}
function lineage(id) {
  const row = db.results.find((r) => r.id === id);
  if (!row) return '';
  return `<div class="panel stack"><h3>Based on ${h(row.title)} · #${short(row.draft)} v${row.version}</h3>
    <p>${h(account(row))} · ${h(row.source)} · ${row.start} to ${row.end} · ${row.views.toLocaleString('en-US')} views</p>
    <details><summary>Original caption</summary><div class="copy">${h(row.caption)}</div></details></div>`;
}
function compose() {
  return (
    bar(
      edit.id ? 'Edit #' + short(edit.id) + ' · v' + edit.version : 'New cross-post',
      button('save', 'Save draft', '', 'primary'),
    ) +
    `<section class="stack">${lineage(edit.sourceResult)}<div class="panel stack">${input('title', 'Working title', edit.title)}
   <div class="pair">${input('project', 'Project or series', edit.project)}${input('reviewer', 'Review partner', edit.reviewer)}</div>
   ${area('base', 'Shared caption', edit.caption)}
   <p>Variants start with the shared caption and title. Custom edits stay independent. Turn a destination off to exclude it when saving.</p>
   <div class="actions">${Object.entries(formats)
     .filter(([, f]) => brand.accounts[f.network])
     .map(
       ([p, f]) =>
         `<label class="choice"><input type="checkbox" data-platform="${p}" id="use-${p}" ${edit.variants.some((v) => v.platform === p) ? 'checked' : ''}>${h(f.label)}</label>`,
     )
     .join('')}</div>
   <details><summary>Bring in a storyboard caption</summary><p>Choose a workroom JSON download. Only the selected title and caption are copied. Check the destination again.</p>
   <input type="file" id="legacy" accept=".json"><div id="choices"></div></details></div>
   <div class="stack" id="cards">${Object.entries(formats)
     .filter(([, f]) => brand.accounts[f.network])
     .map(([p, f]) => {
       const v = edit.variants.find((v) => v.platform === p);
       return `<section id="card-${p}"><div class="cols panel">
     <div class="stack"><h2>${h(f.label)} · ${h(brand.accounts[f.network])}</h2>
      ${f.network === 'youtube' ? input(p + '-title', 'Video title', v?.title ?? edit.title) : ''}
      ${area(p + '-caption', 'Caption · ' + f.limit + ' characters', v?.caption ?? edit.caption)}
      <div class="actions"><small id="${p}-link"></small>${button('reset', 'Use shared copy', p)}</div>
      ${f.comment ? input(p + '-comment', 'First comment', v?.comment) : ''}
      <label>${f.shape} · ${f.video ? 'Video required' : 'Optional media'}<select id="${p}-file">
      <option value="">No file</option>${own(db.media)
        .map((m) => option(m.id, item(m), v?.media ?? edit.file))
        .join('')}</select></label>
      ${input(p + '-time', 'Target publish time · CT', v?.when, 'datetime-local')}
      <small>Reminder only. Due Soon starts one hour before the target. Overdue starts at the target and Missed Window one hour later. Nothing posts automatically.</small>
      <div class="issues" id="${p}-issues"></div>
     </div><aside id="${p}-preview" class="preview stack"></aside></div></section>`;
     })
     .join(
       '',
     )}</div><div class="actions">${button('save', 'Save draft', '', 'primary')}${button('go', 'Cancel', 'Drafts')}</div></section>`
  );
}
function variant(p) {
  return {
    platform: p,
    handle: brand.accounts[formats[p].network],
    captionCustom: !!$(p + '-caption').dataset.custom,
    titleCustom: !!$(p + '-title')?.dataset.custom,
    caption: val(p + '-caption'),
    title: $(p + '-title')?.value ?? val('title'),
    media: val(p + '-file'),
    when: val(p + '-time'),
    comment: $(p + '-comment')?.value ?? '',
  };
}
function preview(v) {
  const m = media(v.media);
  return `<small>${h(brand.name)} · ${h(account(v))}</small>${picture(m)}
    ${formats[v.platform].network === 'youtube' ? '<b>' + h(v.title) + '</b>' : ''}
    <div class="copy">${h(v.caption)}</div>${v.comment ? '<p>First comment · ' + h(v.comment) + '</p>' : ''}
    <small>${h(m ? item(m) : 'Text only')} · ${when(v.when)}</small>`;
}
function updatePreviews() {
  for (const p of Object.keys(formats))
    if ($('use-' + p)) {
      const panel = $('card-' + p);
      panel.hidden = !$('use-' + p).checked;
      if (panel.hidden) continue;
      const v = variant(p);
      $(p + '-link').textContent =
        (v.captionCustom ? 'Custom caption' : 'Linked caption') +
        ($(p + '-title') ? (v.titleCustom ? ' · Custom title' : ' · Linked title') : '');
      $(p + '-issues').textContent =
        (p === 'x' ? 'Approx. ' : '') +
        captionLength(v) +
        ' / ' +
        formats[p].limit +
        ' · ' +
        (warning(v).join(' ') || 'Local checks clear');
      const box = $(p + '-preview');
      const temp = document.createElement('template');
      temp.innerHTML = preview(v);
      const current = box.querySelector('video,img');
      const next = temp.content.querySelector('video,img');
      if (current && current.getAttribute('src') === next?.getAttribute('src')) {
        for (const child of [...box.children]) if (child !== current) child.remove();
        current.before(temp.content.firstElementChild);
        next.remove();
        box.append(temp.content);
      } else box.replaceChildren(temp.content);
    }
}
function detail() {
  const d = draft(active);
  if (!d) return library();
  return (
    bar(
      label(d),
      button('edit', 'Edit variants', d.id, 'primary') +
        button('dry', 'Dry run', d.id) +
        button('remove', 'Delete draft', 'drafts/' + d.id, 'danger'),
    ) +
    `<section class="stack"><p>${h(brand.name)} · ${h(d.project || 'Unfiled')} · Reviewer ${h(d.reviewer || 'unassigned')}. Local decisions only. Approval never sends a post.</p>
   ${lineage(d.sourceResult)}<div id="payload"></div>${d.variants
     .map((v) => {
       const p = v.platform,
         issues = warning(v);
       return `<article class="cols" id="destination-${p}" tabindex="-1"><section class="stack"><h2>${h(account(v))}</h2>
     <div class="actions">${badge(v)} ${tag(when(v.when))}</div>
     ${v.when ? `<div class="actions">${button('reminder', v.reminderClosedAt ? 'Reopen reminder' : 'Close reminder', p)}
       <small>${v.reminderClosedAt ? 'Closed ' + ct(v.reminderClosedAt) : 'Local alert only'} · No change to approval or publishing</small></div>` : ''}
     <p class="issues">${h(issues.join(' '))}</p>
     ${v.decision ? '<p>' + h(v.decision.reviewer) + ' · v' + v.decision.version + ' · ' + h(v.decision.note) + '</p>' : ''}
     ${v.checked ? '<b>Destination checked locally</b>' : button('check', 'Confirm ' + brand.name + ' / ' + account(v), p)}
     ${
       v.checked && d.reviewer
         ? area('note-' + p, 'Partner feedback') +
           '<div class="actions">' +
           button('changes', 'Request changes', p) +
           (issues.length ? '' : button('approved', 'Record approval', p, 'primary')) +
           '</div>'
         : ''
     }
     <details><summary>Log measured views</summary><div class="stack"><p>Only enter verified figures for this exact version. This does not mark it published.</p>
     ${input(p + '-source', 'External post ID or public URL')}
     <div class="pair">${input(p + '-start', 'Period start', '', 'date')}${input(p + '-end', 'Period end', '', 'date')}</div>
     ${input(p + '-views', 'Views', '', 'number', 'min="0"')}${button('log', 'Save measurement', p)}</div></details>
     </section><aside class="preview stack">${preview(v)}</aside></article>`;
     })
     .join('')}
   <details class="panel"><summary>Review history · ${d.history.length}</summary>${d.history
     .slice()
     .reverse()
     .map(
       (r) =>
         `<p class="row">${h(r.brand)} · ${h(account(r))} · v${r.version} · ${ct(r.at)} · ${h(r.reviewer)} · ${h(r.status)} · ${h(r.note)}</p><details><summary>Reviewed copy · ${when(r.when)}</summary>
      <p class="copy">${h(r.title)}<br>${h(r.caption)}<br>${h(r.comment)}</p>
      <small>${h(media(r.media) ? item(media(r.media)) : 'No media')}</small></details>`,
     )
     .join('')}</details></section>`
  );
}
function reviews() {
  const all = db.drafts.flatMap((d) =>
    d.variants.filter((v) => v.decision?.status !== 'approved').map((v) => ({ d, v })),
  );
  const visible = all.filter((r) => r.d.brand === brand.id);
  return (
    bar('Waiting for review') +
    `<div class="panel stack"><p>${visible.length} here · ${all.length - visible.length} on other brands</p>
   ${visible
     .map(
       ({
         d,
         v,
       }) => `<div class="row"><div><b>${h(label(d))}</b><p>${h(account(v))} · ${h(d.reviewer || 'Assign a reviewer')}</p>
   <p>${h(v.decision?.note)}</p></div>${badge(v)}${button('open', 'Review', d.id)}</div>`,
     )
     .join('')}</div>`
  );
}
function calendar() {
  const rows = own(db.calendar);
  return (
    bar('Calendar') +
    `<section class="panel stack"><p>Central Time · Local queue only. ${db.calendar.length - rows.length} slots on other brands. Nothing publishes automatically.</p>
    ${
      rows
        .map((r) => {
          const d = draft(r.id),
            v = d.variants.find((i) => i.platform === r.platform);
          const clash = db.calendar.some(
            (c) =>
              c !== r &&
              c.when === r.when &&
              formats[c.platform].network === formats[r.platform].network &&
              draft(c.id)
                .variants.find((i) => i.platform === c.platform)
                .handle.toLowerCase() === v.handle.toLowerCase(),
          );
          return `<div class="row"><div><b>${when(r.when)}</b><p>${h(label(d))} · ${h(account(v))}</p></div>
      ${clash ? tag('Same account & time', 'hold') : ''}${tag(r.status, r.status === 'held' ? 'hold' : 'good')}${button('open', 'Open', r.id)}</div>`;
        })
        .join('') || '<p>Add a time to a draft variant to place it here.</p>'
    }</section>`
  );
}
function results() {
  return (
    bar('Measured results') +
    `<section class="panel stack"><p>Manually entered per post and period. Open a saved draft to log a measurement.</p>
   ${own(db.results)
     .reverse()
     .map(
       (
         r,
       ) => `<div class="row"><div><h3>${r.views.toLocaleString('en-US')} views · ${h(r.title)} #${short(r.draft)} v${r.version}</h3>
    <p>${h(r.brandName)} · ${h(account(r))} · ${r.start} to ${r.end}</p><p>${h(r.source)} · entered ${ct(r.recorded)}</p>
    <details><summary>Stored caption</summary><p class="copy">${h(r.caption)}</p></details></div>
    ${button('remake', 'Start revision', r.id)}</div>`,
     )
     .join('')}</section>`
  );
}
function recovery() {
  return (
    bar('Recovery', button('backup', 'Back up all brands', '', 'primary')) +
    `<section class="panel stack">
   <p>Revision ${db.rev} · Includes all workspaces and media. Restore and Undo reopen destination checks and approvals. History stays with the restored drafts.</p>
   ${db.undo ? button('undo', 'Undo last workspace change') : ''}
   ${db.backups.map((b) => `<div class="row"><div>${ct(b.created)} · #${short(b.id)}</div>${button('restore', 'Restore all brands', b.id)}</div>`).join('')}</section>`
  );
}

function start(id, file = '', result) {
  edit = id
    ? structuredClone(draft(id))
    : {
        title: result?.title ?? '',
        caption: result?.caption ?? '',
        variants: [],
        file,
        sourceResult: result?.id,
      };
  show('Compose');
}
function save() {
  const variants = Object.keys(formats)
    .filter((p) => $('use-' + p)?.checked)
    .map(variant);
  const data = {
    brand: brand.id,
    sourceResult: edit.sourceResult,
    project: val('project'),
    reviewer: val('reviewer'),
    title: val('title'),
    caption: val('base'),
    variants,
  };
  return change(edit.id ? 'drafts/' + edit.id : 'drafts', edit.id ? 'PUT' : 'POST', data, 'Detail');
}
function reset(p) {
  for (const [suffix, base] of [
    ['caption', 'base'],
    ['title', 'title'],
  ]) {
    const el = $(p + '-' + suffix);
    if (el) {
      el.value = val(base);
      delete el.dataset.custom;
    }
  }
  dirty = true;
  updatePreviews();
}
function imported(file) {
  if (!file || file.size > 5 * 1024 * 1024) throw Error('Choose a workroom backup up to 5 MB.');
  return file.text().then((text) => {
    const data = JSON.parse(text);
    if (data.schema !== 2 || !Array.isArray(data.stories))
      throw Error('Expected a ContentOS GUI workroom backup.');
    const choices = [];
    data.stories.forEach((story, i) =>
      story.cuts.forEach((cut, j) =>
        cut.posts.forEach((post) => {
          if (typeof post.text === 'string' && typeof cut.title === 'string')
            choices.push({
              title: cut.title,
              text: post.text,
              label: '#' + (i + 1) + ' v' + (j + 1) + ' · ' + cut.title + ' · ' + post.to,
            });
        }),
      ),
    );
    $('choices').innerHTML = choices.map((c, i) => button('import', c.label, String(i))).join('');
    $('choices').records = choices;
  });
}
async function handle(a, id) {
  const d = draft(active);
  const v = d?.variants.find((r) => r.platform === id);
  if (page === 'Detail' && ['check', 'changes', 'approved', 'log', 'remove', 'reminder'].includes(a)) {
    const pending = [...shell.querySelectorAll('input,textarea')].filter(
      (el) =>
        el.value &&
        !(a === 'log' && el.id.startsWith(id + '-')) &&
        !(['approved', 'changes'].includes(a) && el.id === 'note-' + id),
    );
    if (pending.length && !confirm('Discard unsaved notes or measurements from other fields?')) return;
  }
  const proof = v ? { brand: brand.id, version: d.version, handle: v.handle } : null;
  if (['open', 'new', 'edit', 'from', 'go', 'remake'].includes(a) && !canLeave()) return;
  switch (a) {
    case 'go':
      return show(id);
    case 'open':
      active = id;
      return show('Detail');
    case 'new':
      return start();
    case 'edit':
      return start(id);
    case 'from':
      return start(null, id);
    case 'remake':
      return start(
        null,
        '',
        db.results.find((r) => r.id === id),
      );
    case 'reset':
      return reset(id);
    case 'import': {
      const record = $('choices').records[Number(id)];
      if (!confirm('Replace shared copy with this storyboard text?')) return;
      for (const [k, s] of [
        ['title', record.title],
        ['base', record.text],
      ]) {
        $(k).value = s;
        $(k).dispatchEvent(new Event('input', { bubbles: true }));
      }
      return;
    }
    case 'brand': {
      const data = { name: val('name'), accounts: Object.fromEntries(networks.map((n) => [n, val(n)])) };
      return change(
        page === 'Accounts' ? 'brands/' + brand.id : 'brands',
        page === 'Accounts' ? 'PUT' : 'POST',
        data,
        'Drafts',
      );
    }
    case 'upload': {
      const f = $('file').files[0];
      if (!f) throw Error('Choose a file first.');
      say('Importing ' + f.name + '…');
      return change('media?brand=' + brand.id + '&name=' + encodeURIComponent(f.name), 'POST', f, 'Media');
    }
    case 'save':
      return save();
    case 'remove':
      if (confirm('Remove this local record?'))
        return change(id, 'DELETE', {}, page === 'Media' ? 'Media' : 'Drafts');
      break;
    case 'dry': {
      const data = await request('drafts/' + id + '/dry-run');
      $('payload').innerHTML = '<pre class="panel">' + h(JSON.stringify(data, null, 2)) + '</pre>';
      break;
    }
    case 'check':
      return change('drafts/' + d.id + '/' + id + '/check', 'POST', proof, 'Detail', d.id);
    case 'reminder':
      return change('drafts/' + d.id + '/' + id + '/reminder', 'POST',
        { ...proof, when: v.when, closed: !v.reminderClosedAt }, 'Detail', d.id);
    case 'changes':
    case 'approved':
      if (
        confirm(
          'Record ' +
            d.reviewer +
            ' / ' +
            a +
            ' for ' +
            brand.name +
            ' · ' +
            account(v) +
            ' · ' +
            label(d) +
            '?',
        )
      )
        return change(
          'drafts/' + d.id + '/' + id + '/review',
          'POST',
          { ...proof, reviewer: d.reviewer, status: a, note: val('note-' + id) },
          'Detail',
          d.id,
        );
      break;
    case 'log':
      return change(
        'drafts/' + d.id + '/results',
        'POST',
        {
          ...proof,
          platform: id,
          source: val(id + '-source'),
          start: val(id + '-start'),
          end: val(id + '-end'),
          views: $(id + '-views').valueAsNumber,
        },
        'Results',
      );
    case 'backup':
      return change('backups', 'POST', {}, 'Recovery');
    case 'restore':
    case 'undo':
      if (confirm('Replace all brands and reopen all checks and approvals?'))
        return change(a === 'undo' ? 'undo' : 'backups/' + id + '/restore', 'POST', {}, 'Recovery');
  }
}
async function run(fn) {
  if (busy) return;
  busy = true;
  shell.inert = true;
  try {
    await fn();
  } catch (e) {
    say(e.message, true);
  } finally {
    shell.inert = false;
    busy = false;
  }
}
shell.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-action]');
  if (b) run(() => handle(b.dataset.action, b.dataset.id));
});
$('reminders').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-action="target"]');
  if (!b) return;
  run(async () => {
    if (!canLeave()) return;
    const [id, platform] = b.dataset.id.split('/');
    const latest = await request('state');
    const target = latest.drafts.find((d) => d.id === id);
    const variant = target?.variants.find((v) => v.platform === platform);
    void refreshReminders();
    if (!variant?.when || variant.reminderClosedAt) throw Error('This reminder changed. Check current targets.');
    db = latest;
    brand = db.brands.find((b) => b.id === target.brand);
    active = id;
    show('Detail');
    $('destination-' + platform).focus();
  });
});
shell.addEventListener('change', (e) => {
  if (e.target.id === 'brand') {
    if (!canLeave()) {
      e.target.value = brand.id;
      return;
    }
    brand = db.brands.find((b) => b.id === e.target.value);
    show('Drafts');
  } else if (e.target.id === 'legacy') run(() => imported(e.target.files[0]));
});
shell.addEventListener('input', (e) => {
  const el = e.target;
  if (el.id === 'brand') return;
  dirty = true;
  if (page !== 'Compose') return;
  if (el.id === 'title' || el.id === 'base') {
    for (const p of Object.keys(formats)) {
      const target = $(p + (el.id === 'title' ? '-title' : '-caption'));
      if (target && !target.dataset.custom) target.value = el.value;
    }
  } else if (el.id.endsWith('-caption') || el.id.endsWith('-title')) el.dataset.custom = '1';
  updatePreviews();
});
window.addEventListener('beforeunload', (e) => {
  if (dirty) {
    e.preventDefault();
    e.returnValue = true;
  }
});
await run(async () => {
  await load();
  const target = draft(window.location.hash.split('#draft/')[1]);
  if (target) {
    brand = db.brands.find((b) => b.id === target.brand);
    active = target.id;
  }
  show(target ? 'Detail' : 'Drafts');
});
function refreshVisible() {
  if (document.hidden) return;
  void refreshReminders();
  if ($('portfolio').open) void refreshPortfolio();
}
if (!document.hidden) void refreshPortfolio();
$('portfolio').addEventListener('toggle', () => {
  if ($('portfolio').open && !document.hidden) void refreshPortfolio();
});
document.addEventListener('visibilitychange', refreshVisible);
window.setInterval(refreshVisible, 30000);
