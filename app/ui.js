/* Local-only controller. Native dialogs keep edits staged until explicitly saved. */
(() => {
  'use strict';
  const D = Desk;
  const store = openDesk(() => window.localStorage, D, () => window.navigator?.locks);
  const root = document.getElementById('desk');
  const sheet = document.getElementById('sheet');
  const toast = document.getElementById('toast');
  let tab = 'board', beat = 0, platform = 0, second = 0, resultVersion = 0, toastID;
  let inspectedPlatform, resultPlatform, atHome=true, homeTop=0;
  const positions = new Map();
  const context = () => D.view(store.state);
  const h = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;')
    .replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
  const pad = n => String(n).padStart(2,'0');
  const time = value => new Intl.DateTimeFormat('en-US', {timeZone:'America/Chicago',
    month:'short', day:'numeric', year:'numeric', hour:'numeric', minute:'2-digit'}).format(value) + ' CT';
  const option = (value, label, selected) => `<option value="${h(value)}"${selected?' selected':''}>${h(label)}</option>`;
  const iconPaths = {
    back:'M15 5L8 12L15 19', next:'M9 5L16 12L9 19', down:'M5 9L12 16L19 9',
    add:'M12 4V20M4 12H20',close:'M5 5L19 19M19 5L5 19',check:'M4 13L9 18L20 6',
    board:'M3 5H21V19H3ZM9 5V19M15 5V19',drafts:'M4 6H17V21H4ZM8 3H20V17M8 11H13M8 15H12',
    results:'M4 20V12M10 20V4M16 20V9M22 20H2',arrow:'M4 12H20M14 6L20 12L14 18',
    edit:'M4 16L16 4L20 8L8 20L3 21ZM13 7L17 11',backup:'M3 4V10H9M3 10A9 9 0 1 1 5 18M12 7V13L16 15',
    note:'M6 3H14L19 8V21H6ZM14 4V9H18M9 13H16M9 17H14',clock:'M12 3a9 9 0 1 1 0 18a9 9 0 1 1 0 -18M12 7V12L16 14',
    download:'M12 3V15M6 9L12 15L18 9M4 15V20H20V15',folder:'M3 6V20H21V6H11L9 4H3Z',
    camera:'M3 5H16V19H3ZM16 10L22 6V18L16 14', microphone:'M9 6a3 3 0 0 1 6 0v5a3 3 0 0 1 -6 0ZM5 11a7 7 0 0 0 14 0M12 18V21',
    branch:'M6 20V4M6 15Q18 15 18 5M14 9L18 5L22 9',focus:'M3 9V4H9M15 4H21V9M3 15V20H9M15 20H21V15'
  };
  const icon = name => `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${iconPaths[name]}"/></svg>`;
  const action = (id,label,glyph='',css='quiet',extra='') => `<button type="button" class="${css}" data-do="${id}" ${extra}>${glyph?icon(glyph):''}${label}</button>`;
  const iconButton = (id,label,glyph,disabled=false) => action(id,'',glyph,'round', `aria-label="${label}" title="${label}" ${disabled?'disabled':''}`);
  const tabs = { board:'Storyboard', drafts:'Drafts', results:'Results' };
  const status = (ctx, i) => ctx.cut.posts[i].unassigned ? 'Account missing' : D.reviewed(ctx,i) ? 'Checked locally' : ctx.cut.posts[i].changedBoard ? 'Check against board' : 'Needs review';
  const badge = (ctx,i) => `<span class="status ${D.reviewed(ctx,i)?'good':''}">${status(ctx,i)}</span>`;
  const brandLogo = brand => `<span aria-hidden="true" class="brand-mark ${D.brands[brand].mark}"></span>`;
  const platformLabel = (ctx,i) => `<span class="platform"><span class="destination ${i?'reel':''}" aria-hidden="true"></span><span><strong>${D.destinations[i]}</strong><small>${ctx.cut.posts[i].unassigned?'No local handle':ctx.brand.handles[i]}</small></span></span>`;
  function earlierRequest(ctx,client) {
    if (!client?.note || client.key) return '';
    if (client.from === undefined) return 'Unlinked note. Check the full local data in Backups before using it.';
    return `Earlier client request · ${h(client.note)}<br>${h(ctx.cut.plan.reviewer)} · r${client.from}`;
  }
  const home = createHome({D,action,icon,h,option,brandLogo,badge,platformLabel,earlierRequest});
  const mark = '<span class="mark" aria-hidden="true"><i></i><i></i><i></i></span>';
  function flash(message) {
    clearTimeout(toastID);
    toast.textContent = message;
    toastID = setTimeout(()=>{ toast.textContent = ''; },3800);
  }
  function saveMessage(){
    return store.warning ? `<aside class="warning" role="alert">${h(store.warning)} ${action('backups','Backups')}</aside>` : '';
  }
  function render(focus) {
    const ctx = context();
    const {story, cut, brand, version, archived} = ctx;
    const scope = `<button type="button" class="brand" data-do="stories">${brandLogo(story.brand)}${brand.name}${icon('down')}</button>`;
    const header = `<header><div class="wrap bar">
      <div class="wordmark">${mark}ContentOS GUI</div>${atHome?'':action('home','Home','folder','outline small')+scope}
      <span class="spacer"></span><span class="demo">Offline demo</span>
      <span class="local ${store.warning?'issue':''}">${store.warning?'Check storage':'Local workspace'}</span>
      ${action('backups','<span>Backups</span>','backup','quiet backup','aria-label="Backups"')}
    </div></header>
    <main class="wrap">${saveMessage()}`;
    if (atHome) {
      const where=tab==='board'?'Resume storyboard':tab==='drafts'?
        `<span>Resume ${D.destinations[platform]} · v${version+1}<small>${cut.posts[platform].unassigned?'Missing account':brand.handles[platform]}</small></span>`:
        D.destinations[resultPlatform]+' results · v'+(resultVersion+1);
      const shown=tab==='results'?D.view({...store.state,version:resultVersion}):ctx;
      root.innerHTML=header+home.render(store.state,shown,tab==='results'?0:beat,where,tab==='results'?0:second,tab==='results'?D.address(shown,resultPlatform):null)+'</main>';
      return;
    }
    root.innerHTML = header+`
      <div class="project">
        <div class="name">
          <div class="crumb">${action('stories','Stories','folder')}<span>/</span>${brand.name} / ${h(D.plan(ctx).project)} / Story ${ctx.book+1}
            <span>/</span><label class="picker">v${version+1} · ${archived?'Archived':'Working'}${icon('down')}
            <select id="versions" aria-label="Story version">${story.cuts.map((item,i)=>option(i,'v'+(i+1)+' / '+(i===story.cuts.length-1?'Working':'Archived')+' / '+item.title,i===version)).reverse().join('')}</select></label>
          </div>
          <div class="title"><h1>${h(cut.title)}</h1>${!archived?iconButton('rename','Rename story','edit'):''}</div>
        </div>
        <div class="actions">${archived?'':action('plan','Plan','edit','quiet',`data-index="${ctx.book}"`)}${action('handoff',(tab==='results'?'Board handoff v':'Handoff v')+(version+1),'note','outline')}${action('fork','New version from v'+(version+1),'add','primary')}</div>
      </div>
      <nav aria-label="Story views">${Object.entries(tabs).map(([id,label])=>action(id,label+(id==='drafts'?'<span class="count">2</span>':''),id,'tab',tab===id?'aria-current="page"':'')).join('')}
        <span class="spacer"></span><span class="meta">${icon('clock')}${D.clock(D.duration(cut))} &nbsp;·&nbsp; ${cut.beats.length} ${cut.beats.length===1?'beat':'beats'}</span>
      </nav>
      ${archived?`<aside class="archive">Archived version. Start a new version to work from this copy. ${action('latest','Return to working version','arrow')}</aside>`:''}
      ${tab==='board'?board(ctx):tab==='drafts'?drafts(ctx):results(ctx)}
    </main>`;
    if (focus) root.querySelector('[data-do="'+focus+'"]')?.focus({preventScroll:true});
    if (tab==='board') positionTimeline();
  }
  function positionTimeline() {
    const strip = document.getElementById('strip');
    const current = strip?.querySelector('[aria-current="step"]');
    if (current) strip.scrollLeft = current.offsetLeft - (strip.clientWidth - current.offsetWidth)/2;
  }
  function assignment(ctx) {
    const plan = D.plan(ctx);
    const {task} = ctx.cut;
    return `<div class="task"><div class="row"><strong>Owner · ${h(plan.owner||'Unassigned')}</strong>
      ${task?action('prior','From v'+(task.from+1)+' · '+(D.destinations[D.sourceIndex(ctx)]||'Choose channel'),'arrow'):
        tab==='board'?action('drafts','Open drafts','arrow'):''}</div>
      <p>Next · ${h(plan.next||'No task set')}</p>
      ${plan.blocker?`<p class="stop">Blocked · ${h(plan.blocker)}</p>`:''}</div>`;
  }
  function board(ctx) {
    const {cut,story,archived} = ctx;
    const all = D.timeline(cut), b = all[beat], length = D.duration(cut);
    return `<section class="work">
      <div class="viewer">
        <div class="plate" role="img" aria-label="${h(D.frameName(ctx,b.art))} illustration">
          ${plates(story.brand,b.art)}
          <span class="slate">${icon('focus')} ${pad(beat+1)} / ${pad(all.length)}</span>
        </div>
        <div class="transport">
          ${iconButton('prev','Previous beat','back',beat===0)}
          ${iconButton('next','Next beat','next',beat===all.length-1)}
          <output id="playhead" for="scrub">${D.clock(second)}</output>
          <input id="scrub" type="range" min="0" max="${length}" value="${second}" aria-label="Storyboard position in seconds">
          <span>${D.clock(length)}</span>
        </div>
      </div>
      <article class="notes">
        <div class="row"><span class="kicker">Beat ${pad(beat+1)} &nbsp; / &nbsp; ${b.seconds}s</span>
          ${archived?'':action('edit','Edit beat','edit')}</div>
        <h2>${h(b.name)}</h2>
        <div class="directions"><h3>${icon('camera')}Shot</h3><p>${h(b.shot||'No shot notes yet.')}</p>
        <h3>${icon('microphone')}Voiceover</h3><p class="line">${b.voice?'“'+h(b.voice)+'”':'No spoken line.'}</p></div>
        ${assignment(ctx)}
      </article>
    </section>
    <section class="timeline">
      <div class="row"><h2>Timeline</h2>${!archived&&all.length<40?action('add','Add beat','add','outline small'):''}</div>
      <div class="strip" id="strip" aria-label="Storyboard beats">${all.map((item,i)=>`
        <button type="button" class="frame" data-do="beat" data-index="${i}" ${beat===i?'aria-current="step"':''}>
          <span class="tick">${D.clock(item.start)}</span>
          <span class="still">${plates(story.brand,item.art)}<span>${item.seconds}s</span></span>
          <span class="frame-title"><b>${pad(i+1)}</b> ${h(item.name)}</span>
        </button>`).join('')}</div>
    </section>
    <section class="linked"><div class="row"><h2>Drafts for v${ctx.version+1}</h2>${action('drafts','Open drafts','arrow')}</div>
      ${cut.posts.map((post,i)=>`<button type="button" class="post-row" data-do="open-post" data-index="${i}">${platformLabel(ctx,i)}<span class="excerpt">${h(post.text)}</span>${badge(ctx,i)}${icon('next')}</button>`).join('')}
    </section>`;
  }
  function switcher(ctx,platform){
    return `<div class="switcher">${ctx.cut.posts.map((_,i)=>action('platform',platformLabel(ctx,i),'','choice',`data-index="${i}" aria-pressed="${platform===i}"`)).join('')}</div>`;
  }
  function cueList(cut){
    return `<ol class="cues">${D.timeline(cut).map(b=>`<li><span class="mono">${D.clock(b.start)}</span><div><strong>${h(b.name)}</strong><p>${h(b.voice||'No spoken line.')}</p></div></li>`).join('')}</ol>`;
  }
  function drafts(ctx) {
    const {cut,archived} = ctx;
    const post = cut.posts[platform];
    const recovery = D.recovery(post);
    return `${switcher(ctx,platform)}
      <div class="columns"><article class="paper">
        <div class="row"><h2>Story ${ctx.book+1} · Draft for v${ctx.version+1}</h2>${badge(ctx,platform)}</div>
        <p class="address">${h(D.address(ctx,platform))}</p>
        ${assignment(ctx)}
        ${post.client?.note?`<p class="caution">${post.client.key?'Client requested changes · '+h(post.client.note):earlierRequest(ctx,post.client)}</p>`:''}
        ${recovery&&!archived?`<p class="caution">${h(recovery)}</p>`:''}
        <p class="draft-body">${h(post.text)}</p>
        ${post.review?`<p class="dim">Checked here on ${time(post.review.when)}. No publishing approval.</p>`:''}
        ${archived?'':`<div class="actions">${action('edit-post','Edit draft','edit','outline')}${post.unassigned?action('plan','Assign account','edit','primary',`data-index="${ctx.book}"`):action('review',post.review?'Review again':'Review draft','check','primary')}</div>`}
        <p class="dim">Each destination keeps its own text. Reviews stay on this device. Nothing is sent.</p>
      </article><article class="paper"><div class="row"><h2>Story cues</h2>${action('board','Storyboard','board')}</div>${cueList(cut)}</article></div>`;
  }
  const metric = value => value==null?'Unknown':value.toLocaleString('en-US');
  function ideaFor(ctx, stats) {
    if (stats?.idea) return stats.idea;
    if (stats?.held == null) return 'Try a different first shot while keeping the rest of the sequence the same.';
    const [first,next] = ctx.cut.beats;
    if (stats.held === stats.starters) return next
      ? `Keep “${first.name}” intact. Try a closer shot for “${next.name}” and check retention at ${D.clock(first.seconds+next.seconds)}.`
      : 'Keep this opening as the one to beat. Test a different final frame and check completion.';
    return `Start “${first.name}” on the action. Keep the timing fixed and compare the share still watching at ${D.clock(first.seconds)}.`;
  }
  function readingDetails(ctx,p,row,counts) {
    const first = ctx.cut.beats[0];
    const rate = r => `<strong>${(100*r.held/r.starters).toFixed(1)}%</strong> · ${metric(r.held)} of ${metric(r.starters)}`;
    const {matches,excluded} = D.peers(store.state,ctx,p);
    return `<section class="report">
      <h3>${D.scopes[row.scope]}</h3>
      <p>${row.start} to ${row.end} CT · ${row.scope==='activity'?'Only events in these dates':'All events since publication through '+row.asOf}</p>
      <p class="dim">${h(row.source)} · Post ${h(row.item)} · Published ${row.published} · As of ${row.asOf} CT</p>
      ${counts}
      <h3>${h(first.name)} · Viewers remaining at ${D.clock(first.seconds)}</h3>
      <p>${row.held==null?'Unknown · Starters '+metric(row.starters):rate(row)} · ${D.audiences[row.audience]}</p>
      ${row.held==null?'':`<h3>Comparable openings · ${matches.length}</h3>
        ${matches.map(m=>`<p>${h(m.title)} · Story ${m.book+1} / v${m.version+1} · Post ${h(m.row.item)}<br>${rate(m.row)}</p>`).join('')}
        <p class="dim">Same account, format, length (${D.clock(D.duration(ctx.cut))}), opening time, audience, report and dates.
        ${excluded} other ${D.destinations[p]} entries excluded. One point cannot explain a change.</p>`}
    </section>`;
  }
  function results(ctx) {
    const platform = resultPlatform;
    const prior = D.view({...store.state,version:resultVersion});
    const stats = D.results(prior,platform);
    const post = prior.cut.posts[platform];
    const observed = stats && (stats.views!=null || stats.saves!=null || stats.retention!=null);
    const beats = D.timeline(prior.cut);
    const counts = `<div class="metrics"><div>Views<strong>${metric(stats?.views)}</strong></div><div>Saves<strong>${metric(stats?.saves)}</strong></div></div>`;
    const rows = stats?.retention?.map((value,i)=>`<div class="retention"><span>${D.clock(beats[i]?.start??D.duration(prior.cut))} &nbsp; ${h(beats[i]?.name||'End')}</span><progress max="100" value="${value}" aria-label="Remaining audience"></progress><strong>${value}%</strong></div>`).join('');
    return `<div class="result-head"><label>Results for <select id="result-version">${ctx.story.cuts.map((c,i)=>option(i,'v'+(i+1)+' / '+c.title,resultVersion===i)).join('')}</select></label>
      <span>${resultVersion===ctx.version?'Selected version':'Viewing a different version from the storyboard'}</span></div>
      ${switcher(prior,platform)}
      <div class="columns"><article class="paper">
        <div class="row"><h2>v${resultVersion+1} post</h2><span class="status">${stats?.scope?'Hand entry':observed?'Demo data':'No data'}</span></div>
        <p class="address">${h(D.address(prior,platform))}</p>
        <p class="posted">${h(prior.cut.posts[platform].text)}</p>
        ${stats?.scope?readingDetails(prior,platform,stats,counts):post.reading?
          '<p class="caution">Report detached. The cut, destination or report changed. Check the original before entering it again.</p>':
          `${counts}<h3>Viewers remaining</h3>${rows||'<p>Unknown. No retention curve for this post.</p>'}
          <p class="dim">${observed?'Source is a fictional example for the first 7 days. Unknown values have no observation.':'No observations are attached to this version and destination.'}</p>`}
        ${post.reading?action('forget','Remove local entry','','quiet danger'):post.unassigned?
          '<p class="dim">Choose a cut with an assigned account to enter results.</p>':action('record','Enter results','add','outline')}
      </article><article class="paper">
        <h2>What to try next</h2>
        ${stats?.held!=null?`<p>${metric(stats.held)} of ${metric(stats.starters)} starters were still watching at ${D.clock(beats[0].seconds)}. Test one edit. The cause is unknown.</p>`:
          stats?.retention?`<p>In the example, the audience falls from 100% to ${stats.retention[1]}% during the opening ${beats[0].seconds} seconds. The cause is unknown.</p>`:
          '<p>Retention is unknown. This test idea is an editorial choice.</p>'}
        <p class="proposal">${h(ideaFor(prior,stats))}</p>
        ${action('try','Start from v'+(resultVersion+1),'branch','primary')}
        <p class="dim">This makes a working copy of v${resultVersion+1}. Existing versions are kept.</p>
        ${action('source','Inspect v'+(resultVersion+1)+' storyboard','board')}
        ${action('result-note','Result handoff v'+(resultVersion+1),'note')}
      </article></div>`;
  }

  function localChange(mutation, message, options = {}, after = ()=>{}) {
    if (root.inert) return;
    const saved = store.apply(mutation,options);
    function finish() {
      sheet.close();
      after();
      render();
      if (message) flash(store.warning ? 'Check storage before closing this tab.' : message);
    }
    if (!saved) return finish();
    root.inert = sheet.inert = true;
    saved.finally(()=>{ root.inert = sheet.inert = false; })
      .then(finish, e=>error(e.message || 'Could not acquire exclusive access. Keep your edits and retry.'));
  }
  function setBeat(index) {
    beat = index;
    second = D.timeline(context().cut)[index].start;
  }
  function remember(){
    const {book,version}=context();
    positions.set(book+'/'+version,{tab,beat,second,platform,resultVersion,resultPlatform,inspectedPlatform});
  }
  function resetSelection(reload=false){
    const ctx=context();
    atHome=false;
    const edited=D.lastDraft(ctx);
    tab=reload && edited!==undefined?'drafts':'board';
    inspectedPlatform=undefined;
    const source=D.sourceIndex(ctx);
    resultPlatform=source<0?undefined:source;
    platform=edited ?? resultPlatform ?? 0;
    setBeat(0);
    resultVersion=D.resultCut(ctx,resultPlatform ?? platform);
    return edited;
  }
  function choose(book,version,mode='video',p){
    remember();
    localChange(state=>D.select(state,book,version),'',{navigation:true},()=>{
      const edited=resetSelection();
      const saved=positions.get(book+'/'+context().version);
      if (saved) ({beat,second,platform,resultVersion,resultPlatform,inspectedPlatform}=saved);
      if (mode==='latest' && saved) tab=saved.tab;
      if (mode==='video-draft') {
        platform=p;
        tab='drafts';
      }
      if (mode==='source' || mode==='video-results') {
        resultPlatform=p;
        if (edited===undefined) platform=p;
        if (mode==='source') {
          inspectedPlatform=p;
          resultVersion=context().version;
        } else {
          resultVersion=D.resultCut(context(),p);
          tab='results';
        }
      }
    });
    window.scrollTo?.(0,0);
  }
  function prior(ctx, p){
    const from = ctx.cut.task.from;
    if (p < 0) {
      const origin = D.view({...store.state,version:from});
      modal('Choose a source channel',`<p>No destination was recorded for this revision. Inspect v${from+1} on</p>
        ${D.destinations.map((_,i)=>action('prior-channel',platformLabel(origin,i),'','choice',`data-index="${i}"`)).join('')}`);
      return;
    }
    sheet.close();
    resultVersion=from;
    resultPlatform=p;
    tab='results';
    render('results');
  }
  function error(message) {
    if (sheet.open) {
      const box = document.getElementById('form-error');
      box.textContent = message;
      box.scrollIntoView({block:'nearest'});
    } else flash(message);
  }
  let dialogDirty = false;
  function modal(title, body, submitLabel, onSubmit, wide = false, ctx = context()) {
    dialogDirty = false;
    sheet.className = wide?'wide':'';
    sheet.innerHTML = `<form>
      <div class="row"><span class="kicker">${ctx?ctx.brand.name+' / Story '+(ctx.book+1)+' / v'+(ctx.version+1):'Local workspace'}</span>${iconButton('close','Close dialog','close')}</div>
      <h2 id="sheet-title">${h(title)}</h2>${body}<div id="form-error" role="alert"></div>
      ${submitLabel?`<div class="dialog-actions">${action('close','Cancel','','outline')}<button class="primary" type="submit">${h(submitLabel)}</button></div>`:''}
    </form>`;
    const form = sheet.querySelector('form');
    form.oninput = ()=>{dialogDirty = !!submitLabel;};
    form.onsubmit = event => {
      event.preventDefault();
      if (!sheet.open || !form.isConnected) return;
      try { onSubmit?.(new FormData(form)); }
      catch(e) { error(e.message); }
    };
    if (!sheet.open) sheet.showModal();
    return form;
  }
  function closeDialog() {
    if (sheet.inert) return;
    if (!dialogDirty || window.confirm('Discard unsaved changes?')) sheet.close();
  }
  sheet.addEventListener('cancel', event=>{ event.preventDefault(); closeDialog(); });
  const input = (label,key,value,limit,required=true) =>
    `<label>${label}<input type="text" name="${key}" value="${h(value)}" maxlength="${limit}" ${required?'required':''}></label>`;
  const area = (label,key,value,limit,rows=3,required=false) =>
    `<label>${label}<textarea name="${key}" maxlength="${limit}" rows="${rows}" ${required?'required':''}>${h(value)}</textarea></label>`;
  function enterResults(ctx,p) {
    const {book,version,cut} = ctx;
    const key = D.postKey(ctx,p);
    const date = (label,name)=>`<label>${label}<input name="${name}" type="date" required></label>`;
    const choice = (label,name,options)=>`<label>${label}<select name="${name}" required>${option('','Select',true)}
      ${Object.entries(options).map(([k,v])=>option(k,v)).join('')}</select></label>`;
    const count = (label,name)=>`<label>${label}<input name="${name}" inputmode="numeric" pattern="[0-9]*" maxlength="16"></label>`;
    modal('Enter results',`
      <div class="review-id"><strong>${D.revision(ctx)} · ${D.clock(D.duration(cut))}</strong>
        <p>${h(cut.title)} · ${h(D.address(ctx,p))} · ${cut.posts[p].accountId}</p></div>
      <details><summary>Check the caption, frames and cues</summary>
        <p class="posted">${h(cut.posts[p].text)}</p>${reviewFrames(ctx)}</details>
      <p class="dim">Use one fictional post. No estimates or account totals. This read-only report replaces any example on this cut and channel. Keep the source separately. Workspace downloads omit reports.</p>
      <div class="report-fields">
        ${input('Source report and edition','source','',64)}
        ${input('Post ID','item','',64)}
        ${date('Published · CT','published')}${date('Report as of · CT','asOf')}
      </div>
      ${choice('What do the dates select?','scope',D.scopes)}
      <div class="report-fields">${date('From · CT','start')}${date('Through · CT','end')}</div>
      <p class="dim">Activity can include older posts. Lifetime includes later activity through the report date. Use the same dates, audience and source for every count. Leave missing counts blank.</p>
      <div class="report-fields">${count('Views including replays','views')}${count('Saves','saves')}</div>
      ${choice('Audience','audience',D.audiences)}
      <h3>End of ${h(cut.beats[0].name)} · ${D.clock(cut.beats[0].seconds)}</h3>
      <p class="dim">Count distinct people once. If the report gives only a percentage or play count, leave both viewer counts blank.</p>
      <div class="report-fields">${count('People who started','starters')}${count('Of those, still watching','held')}</div>
      ${choice('Account on the source report','accountId',Object.fromEntries(D.brands.flatMap(brand=>
        brand.ids.map((id,i)=>[id,id+' · '+D.account({brand},i)]))))}
      <label class="confirm"><input type="checkbox" name="matched" required> I matched the published item to this exact cut and caption.</label>`,
      'Save local report',data=>localChange(state=>D.record(state,book,version,p,key,Object.fromEntries(data)),
        'Report saved locally'),true,ctx);
  }
  function library(ctx){
    modal('Choose a story',`<p class="dim">Two fictional brands. All accounts are examples.</p>
      ${D.brands.map((brand,index)=>`<section class="shelf">
        <div class="row"><h3>${brandLogo(index)}${brand.name}</h3>${action('new-story','New story','add','quiet',`data-index="${index}"`)}</div>
        ${store.state.stories.map((story,i)=>{
          if (story.brand!==index) return '';
          const current=ctx.book===i && !ctx.archived;
          return action('choose',`<span>${h(story.cuts.at(-1).title)}<br><small>${h(story.project||'Unfiled')}</small></span>
            <small>Story ${i+1} / v${story.cuts.length}${current?' · Open':''}</small>`,'','book',`data-index="${i}"${current?' aria-current="true"':''}`);
        }).join('')}
      </section>`).join('')}`);
  }
  const working = book=>D.working(store.state,book);
  function editPlan(book) {
    const ctx=working(book);
    const work=D.plan(ctx);
    modal('Edit plan',`<p>${h(ctx.cut.title)}</p>
      ${input('Project for this video','project',work.project,64)}
      ${input('Owner or role','owner',work.owner,45,false)}
      ${area('Next task','next',work.next,600,2)}
      ${area('Blocker · clear when resolved','blocker',work.blocker,240,2)}
      <fieldset><legend>Client review · Local simulation</legend>
        ${input('Client reviewer or role','reviewer',work.reviewer,45,false)}
        <label>Review date · CT<input type="date" name="day" value="${work.day}"></label>
        <p class="dim">Changing the reviewer clears client responses for both drafts. No invitations or scheduled posts.</p>
      </fieldset>
      <fieldset><legend>Local destinations · v${ctx.version+1}</legend>
        ${D.destinations.map((d,p)=>`<label class="confirm"><input type="checkbox" name="route${p}" ${work.assigned[p]?'checked':''}>${d} / ${h(ctx.brand.handles[p])} · ${ctx.brand.ids[p]}</label>`).join('')}
      </fieldset>
      <p class="dim">Unchecking an account removes its local check. No accounts are connected.</p>`,
      'Save plan',data=>localChange(s=>D.setPlan({...s,book,version:ctx.version},{
        project:data.get('project'),owner:data.get('owner'),next:data.get('next'),blocker:data.get('blocker'),
        reviewer:data.get('reviewer'),day:data.get('day'),
        assigned:D.destinations.map((_,p)=>data.has('route'+p))
      }),'Plan saved'),false,ctx);
  }
  function createVideo(){
    const active=D.portfolio(store.state).find(r=>JSON.stringify([r.ctx.story.brand,r.project])===home.query.project);
    const brand=home.query.brand || String(active?.ctx.story.brand ?? context().story.brand);
    modal('New video',`<label>Brand<select name="brand">${D.brands.map((b,i)=>option(i,b.name,String(i)===brand)).join('')}</select></label>
      ${input('Project','project',active?.project||'',64)}
      ${input('Video title','title','',96)}
      ${area('Opening line','line','',500,3,true)}
      ${input('Owner or role','owner','',45,false)}
      ${area('Next task','next','',600,2)}
      <p class="dim">Choose local draft accounts in Plan before review.</p>`,
      'Create video',data=>localChange(s=>{
        D.addStory(s,Number(data.get('brand')),data.get('title'),data.get('line'));
        D.setPlan(s,{project:data.get('project'),owner:data.get('owner'),next:data.get('next'),blocker:'',assigned:[false,false]});
      },'Video created',{},resetSelection),false,null);
  }
  function editBeat(ctx, adding){
    const {cut,brand} = ctx;
    const b = adding?{name:'',seconds:4,art:-1,shot:'',voice:''}:cut.beats[beat];
    const places = Array.from({length:cut.beats.length+(adding?1:0)},(_,i)=>option(i,'Beat '+(i+1),i===(adding?beat+1:beat))).join('');
    modal(adding?'Add a beat':'Edit beat '+pad(beat+1),`
      ${input('Beat name','name',b.name,56)}
      <div class="split"><label>Position<select name="position">${places}</select></label>
        <label>Duration in seconds<input type="number" name="seconds" min="1" max="600" step="1" value="${b.seconds}" required></label></div>
      <label>Frame illustration<select name="art">${option(-1,D.frameName(ctx,-1),b.art===-1)}${brand.art.map((art,i)=>option(i,art,b.art===i)).join('')}</select></label>
      ${area('Shot direction','shot',b.shot,600,2)}
      ${area('Voiceover','voice',b.voice,500,2)}
      <p class="dim">Changing a beat reopens both draft reviews. Saved captions stay in place.</p>
      ${!adding&&cut.beats.length>1?action('remove','Remove this beat','','quiet danger'):''}`,
      adding?'Add beat':'Save beat',data=>{
        const position = Number(data.get('position'));
        const beats = D.copy(cut.beats);
        if (!adding) beats.splice(beat,1);
        beats.splice(position,0,{...Object.fromEntries(['name','shot','voice'].map(k=>[k,data.get(k)])),
          art:Number(data.get('art')),seconds:Number(data.get('seconds'))});
        localChange(state=>D.editBoard(state,cut.title,beats),'Storyboard updated',{},()=>setBeat(position));
      });
  }
  function editPost(ctx) {
    const draft = ctx.cut.posts[platform];
    const form = modal('Edit draft',`
      <p>${h(ctx.cut.title)}</p>
      <p class="address">${h(D.address(ctx,platform))}</p>
      ${area('Draft text','text',draft.text,25000,8,true)}
      <div class="row">${action('derive','Rebuild from cues','branch')}<span class="dim" id="chars"></span></div>
      <p class="dim">Rebuild replaces only the text in this editor. Cancel keeps the saved copy. Saving a change reopens only the ${D.destinations[platform]} review.</p>`,
      'Save draft',data=>localChange(state=>D.editPost(state,platform,data.get('text')),'Draft saved locally'));
    const field = form.elements.namedItem('text');
    const count = ()=>{ document.getElementById('chars').textContent = Array.from(field.value).length+' characters'; };
    count();
    field.addEventListener('input',count);
    form.querySelector('[data-do="derive"]').onclick = ()=>{
      if (window.confirm('Replace this text with the current cues?')) {
        field.value = D.derive(ctx.cut,platform);
        dialogDirty = true;
        count();
        field.focus();
      }
    };
  }
  function reviewFrames(ctx,client=false) {
    return `<ol class="cues review-frames">${D.timeline(ctx.cut).map(b=>{
      const preview=plates(ctx.story.brand,b.art);
      if (!preview?.startsWith('<svg ') || !/<\/defs>\s*<[a-z]+\b[\s\S]*<\/svg>$/.test(preview))
        throw Error('Preview missing at beat '+(b.index+1)+'. Reopen the storyboard before review.');
      return `<li>
      <div><span class="still">${preview}</span>
        <span class="mono">${D.clock(b.start)} + ${b.seconds}s</span></div>
      <div><strong>${pad(b.index+1)} · ${client?'Beat':h(b.name)}</strong>
        <p class="frame-label">Frame ${b.art+1} / ${h(D.frameName(ctx,b.art))}</p>
        ${client?'':`<p>Shot / ${h(b.shot||'No direction yet')}</p>`}
        <p>Voice / ${h(b.voice||'No spoken line')}</p></div>
      </li>`}).join('')}</ol>`;
  }
  function preview(ctx,p,client=false) {
    const post=ctx.cut.posts[p];
    return `<h3>${h(ctx.cut.title)}</h3>${client?'':`<p>${h(D.plan(ctx).project)}</p>`}
      <div class="review-id"><strong>${D.revision(ctx)} · ${post.accountId} · r${post.revision}</strong><div>${h(post.to)}</div></div>
      <p class="posted">${h(post.text)}</p>
      <details open><summary>Check frames, timing and cues</summary>${reviewFrames(ctx,client)}</details>`;
  }
  function clientPreview(ctx,p) {
    const hold=D.clientHold(ctx,p);
    if (hold) throw Error(hold);
    const {book,version}=ctx;
    const key=D.clientKey(ctx,p), response=ctx.cut.posts[p].client;
    modal('Client preview · Simulation',`
      <p class="client-view">Reviewer · ${h(D.plan(ctx).reviewer)}</p>
      ${preview(ctx,p,true)}
      <p class="dim">Practice run only. Nothing is sent. This gives no approval to publish.</p>
      ${response?.key?`<p>${response.note?'Changes requested · '+h(response.note):'Reviewed locally · No changes requested'}</p>`:`
        <label>Simulated response<select name="choice" required>
          ${option('','Choose a response',true)}${option('changes','Request changes')}${option('seen','Reviewed without changes')}
        </select></label>${area('Revision request · required for changes','note','',600)}`}`,
      response?.key?null:'Record simulated response',data=>localChange(s=>
        D.clientResponse({...s,book,version},p,key,data.get('choice'),data.get('note')),
        'Simulated client response saved locally'),true,ctx);
  }
  function review(ctx,target=platform){
    const {book,version}=ctx;
    const key = D.postKey(ctx,target);
    const post = ctx.cut.posts[target];
    if (post.unassigned) throw Error(D.recovery(post));
    const destinations = D.brands.flatMap(brand=>brand.ids.map((id,i)=>
      option(id,id+' · '+D.account({brand},i),false)));
    modal('Review this draft',`
      ${preview(ctx,target)}
      <label>Confirm the intended destination<select name="destination" required>${option('','Choose the matching account',true)}
        ${destinations.join('')}</select></label>
      <label class="confirm"><input type="checkbox" required> I checked the frames, cues and draft for v${ctx.version+1} on ${h(post.to)}.</label>
      <p class="dim">This only records a local check. No one is notified. It gives no approval to publish.</p>`,
      'Record local check',data=>localChange(s=>D.review({...s,book,version},target,data.get('destination'),key),'Local review recorded'),true,ctx);
  }
  function boardSource(ctx) {
    if (tab === 'drafts') return platform;
    if (tab !== 'results') return inspectedPlatform;
    return resultVersion === ctx.version ? resultPlatform : undefined;
  }
  function revision(ctx,fromResult){
    const source = fromResult?resultVersion:ctx.version;
    const destination = fromResult?resultPlatform:boardSource(ctx);
    const origin = D.view({...store.state,version:source});
    const current=working(ctx.book),work=D.plan(current);
    const idea = fromResult ? ideaFor(origin,D.results(origin,resultPlatform)) : '';
    remember();
    modal('Start v'+(ctx.story.cuts.length+1)+' from v'+(source+1),`
      <p>${h(origin.cut.title)} · ${origin.brand.name}</p>
      ${destination!==undefined?`<p class="address">Source · ${h(D.address(origin,destination))}</p>`:''}
      ${area('What should change?','note',idea,600,3,true)}
      ${input('For which role?','role',work.owner||'Editor',45)}
      <label class="confirm"><input type="checkbox" name="carry" checked> Carry over v${source+1} draft text</label>
      <p>Plan from v${current.version+1} · ${D.destinations.map((_,p)=>h(D.address(current,p))).join('<br>')}
        ${work.blocker?`<br>Blocked · ${h(work.blocker)}`:''}</p>
      <p class="dim">The new version starts with unchecked drafts. Uncheck to rebuild both from the cues. Earlier versions become read-only and keep their results.</p>`,
      'Create version',data=>localChange(state=>{
        D.select(state,ctx.book,source);
        D.fork(state,data.get('note'),data.get('role'),data.has('carry'),destination);
      },'New working version created',{},resetSelection),false,origin);
  }
  function download(name, text, type='text/plain') {
    const link = document.createElement('a');
    const url = URL.createObjectURL(new Blob([text], {type:type+';charset=utf-8'}));
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  function handoff(ctx,focus) {
    const note = D.handoff(ctx,focus);
    const form = modal('Local handoff',`
      <h3>${h(ctx.cut.title)}</h3>
      <div class="review-id"><strong>${D.revision(ctx)}</strong>
        ${ctx.cut.posts.map((post,i)=>`<div>${focus===i?'<strong>Selected · </strong>':''}${h(D.address(ctx,i))}${post.unassigned?'':' · '+post.accountId} · ${status(ctx,i)}</div>`).join('')}</div>
      <p class="dim">The note includes every frame, shot time, cue and draft. Nothing is sent.</p>
      <label>Working note<textarea readonly rows="7">${h(note)}</textarea></label>
      ${action('download-note','Download note','download','outline')}
      <h3>Check cue text</h3>
      <p class="dim">Compare a pasted copy with the spoken lines. Use one line per beat. Only line endings are normalized. Pasted text is never saved.</p>
      <label>Expected cues<textarea readonly rows="3">${h(D.cueText(ctx.cut))}</textarea></label>
      ${area('Paste cues to compare','check','',25000,3)}
      ${action('compare','Compare cues','check','primary')}
      <p role="status" id="comparison"></p>` ,null,null,true,ctx);
    form.querySelector('[data-do="download-note"]').onclick = ()=>download(D.noteName(ctx,note),note);
    const field = form.elements.namedItem('check');
    const readout = document.getElementById('comparison');
    field.oninput = ()=>{readout.textContent='';};
    form.querySelector('[data-do="compare"]').onclick = ()=>{
      const result = D.checkCues(ctx.cut,field.value);
      const display = ch => ch===undefined?'end of text':JSON.stringify(ch);
      readout.textContent = result.match?'Exact text match for v'+(ctx.version+1)+'. Playback has not been checked.':
        'Mismatch on line '+result.line+', character '+result.column+'. Expected '+display(result.expected)+', got '+display(result.actual)+'.';
    };
  }
  function snapshot(label,raw) {
    if (!raw) return '<p>No verified save in this tab.</p>';
    const saved = D.validate(JSON.parse(raw)), ctx = D.view(saved);
    const p = D.lastDraft(ctx);
    return `<details><summary>${label} · ${saved.stories.length} stories</summary>
      <p>${h(D.revision(ctx))} · ${h(ctx.cut.title)}<br>${h(p===undefined?ctx.brand.name:D.address(ctx,p))}</p>
      ${p===undefined?'':`<p class="draft-body">${h(ctx.cut.posts[p].text)}</p>`}
      <label>Full local data including reports, if present<textarea readonly rows="8">${h(raw)}</textarea></label></details>`;
  }
  function restore(json) {
    store.checkRestore();
    let checked;
    try { checked = D.restored(json); }
    catch(e) {
      if (e instanceof SyntaxError) throw Error('Incomplete or invalid JSON. Choose an intact workspace file. Nothing was replaced.');
      if (e instanceof TypeError) throw Error('Missing workspace data. Choose an intact backup. Nothing was replaced.');
      throw e;
    }
    const before = store.lastGood && D.validate(JSON.parse(store.lastGood));
    const changes = [];
    function describe(label,state,i) {
      if (!state?.stories[i]) return `<p>${label} · No story</p>`;
      const ctx = D.working(state,i), plan = D.plan(ctx);
      return `<p><strong>${label} · ${h(ctx.cut.title)} · v${ctx.version+1}</strong><br>
        ${h(ctx.brand.name)} / ${h(plan.project)} · Owner · ${h(plan.owner||'Unassigned')}<br>
        Blocker · ${h(plan.blocker||'None')}<br>Review · ${h(plan.reviewer||'None')} ${h(plan.day)}<br>
        ${ctx.cut.posts.map((post,p)=>h(D.address(ctx,p))+(post.unassigned?'':' · '+h(post.accountId))).join('<br>')}</p>
        <details><summary>${label} · Working storyboard and drafts</summary><p class="draft-body">${h(D.handoff(ctx))}</p></details>`;
    }
    for (let i=0;i<Math.max(before?.stories.length||0,checked.stories.length);i++) {
      if (JSON.stringify(before?.stories[i])!==JSON.stringify(checked.stories[i])) {
        changes.push(`<h3>Story ${i+1}</h3>${describe('Saved',before,i)}${describe('After restore',checked,i)}`);
      }
    }
    const stay=atHome;
    modal('Compare before restoring',`
      <p class="caution">This copy may be older. Replacing all brands clears local checks, responses and Resume. Only reports in the replacement will remain.</p>
      ${snapshot('Last good save in this tab',store.lastGood)}
      ${snapshot('After restore',JSON.stringify(checked))}
      ${changes.length?changes.join('')+'<label class="confirm"><input name="replacePlan" type="checkbox" required> Replace the listed stories, plans and destinations, including any blockers.</label>':''}`,
      'Replace all local stories',data=>{
        if (changes.length && data.get('replacePlan')!=='on') throw Error('Check the listed stories and destinations first.');
        localChange(()=>checked,'Backup restored. Check drafts again.',{restore:true},()=>{
          positions.clear(); home.reset(); resetSelection(); atHome=stay; homeTop=0;
        });
      },true,null);
  }
  function inventory(){
    const form = modal('Inspect local inventory',`
      <p>Choose a sanitized snapshot from the offline reader. It stays separate from your videos and checks.</p>
      <label>Inventory snapshot<input type="file" accept=".json,application/json" name="file"></label>
      ${action('read','Inspect snapshot','','outline')}`,null,null,false,null);
    fileReader(form,raw=>{
      let snapshot;
      try { snapshot = inventoryView(JSON.parse(raw)); }
      catch { throw Error('Choose an intact ContentOS GUI inventory snapshot.'); }
      modal('Local inventory',snapshot,null,null,true,null);
    });
  }
  function inventoryView({format,date,cuts,unmatched}){
    const require = ok=>{ if (!ok) throw Error(); };
    require(format==='desk-inventory-1' && typeof date==='string' && /^\d{4}-\d\d-\d\d$/.test(date));
    require(Array.isArray(cuts) && Array.isArray(unmatched));
    const accounts=['disabled','unknown platform','ID in text only','missing ID','conflicting IDs',
      'unverified','historical ID','wrong account','local ID match'];
    const reasons=['invalid package','missing cut','no media reference','cut mismatch','missing draft title'];
    const gaps={'':'No listed gap',voice:'Voice stem pending transfer',receipt:'Silence check receipt pending',
      other:'Pipeline gap reported',multiple:'Multiple pipeline gaps'};
    const ids=new Set(), versions=new Set(), active=new Set();
    function claim(set,id){
      require(!set.has(id));
      set.add(id);
    }
    const positive=n=>Number.isSafeInteger(n) && n>0;
    for (const c of cuts) {
      require(positive(c.story) && positive(c.version) && ['current','earlier','other'].includes(c.state));
      require(typeof c.gap==='string' && Object.hasOwn(gaps,c.gap));
      require(typeof c.receipt==='boolean' && typeof c.media==='boolean');
      claim(versions,c.story+'/'+c.version);
      if (c.state==='current') claim(active,c.story);
      if (c.draft===0) require(c.account==='');
      else {
        require(positive(c.draft) && accounts.includes(c.account) && c.media);
        claim(ids,c.draft);
      }
    }
    for (const row of unmatched) {
      require(positive(row.draft) && reasons.includes(row.reason));
      claim(ids,row.draft);
    }
    const current=cuts.filter(c=>c.state==='current'), linked=cuts.filter(c=>c.draft);
    const rest=cuts.filter(c=>c.state!=='current');
    const held=accounts.filter(a=>a!=='local ID match')
      .map(a=>[a,linked.filter(c=>c.account===a).length]).filter(([,n])=>n)
      .map(([a,n])=>`${n} ${a}`).join(' · ');
    const detail=c=>`<p><strong>Story ${c.story} / v${c.version}</strong> · ${c.state} · ${c.draft?
      'Draft '+c.draft+' · '+c.account:'No linked draft'}<br>
      <small>${[gaps[c.gap],c.receipt?'Receipt listed':'No receipt listed',
      c.media?'Media listed':'No media reference'].join(' · ')}</small></p>`;
    return `<p class="caution">Snapshot dated ${date} CT. Current means selected in this file.
      No live account, media or approval verified.</p>
      <p><strong>${current.filter(c=>c.draft).length} of ${current.length} current cuts have drafts</strong><br>
      ${current.filter(c=>!c.draft).length} without drafts · ${current.filter(c=>c.gap).length} with reported gaps ·
      ${current.filter(c=>!c.receipt).length} without receipts listed</p>
      <p>${linked.length} of ${ids.size} drafts linked across ${cuts.length} registered cuts.<br>
      ${linked.filter(c=>c.account==='local ID match').length} local ID matches${held?' · '+held:''}</p>
      <p class="dim">Draft numbers follow folder names in sorted order. Story numbers apply only to this snapshot.</p>
      ${unmatched.length?'<h3>Unlinked drafts</h3>'+unmatched.map(r=>`<p>Draft ${r.draft} · ${r.reason}</p>`).join(''):''}
      <h3>Current cuts</h3>${current.map(detail).join('')}
      <details><summary>Earlier and other cuts (${rest.length}) · ${rest.filter(c=>c.draft).length} linked</summary>
      ${rest.map(detail).join('')}</details>`;
  }
  function backups(){
    const inSync = store.sync();
    const form = modal('Backups',`
      <p>Changes are stored in this browser when available. File storage can vary by device and location. Download a copy before moving or clearing this workspace.</p>
      ${store.warning?`<p class="caution">${h(store.warning)}</p>`:''}
      ${store.pending?action('retry','Retry save','backup','outline'):''}
      ${snapshot('Last good save in this tab',store.lastGood)}
      <p class="dim">Workspace downloads omit local reports and simulated client responses. Restoring a file replaces local reports along with the workspace.</p>
      ${action('export','Download workspace','download','primary')}
      ${store.damaged!==null?action('damaged','Keep damaged file','download','outline'):''}
      <h3>Restore all brands</h3>
      <p class="dim">Restores replace the entire workspace. Review checks are cleared. Files stay local.</p>
      ${!store.previous?'<p class="dim">No previous save available.</p>':inSync?
        action('undo','Restore previous save','backup','outline'):snapshot('Previous save in this tab',store.previous)}
      <label>Restore from a ContentOS GUI backup<input type="file" accept=".json,application/json" name="file"></label>
      ${action('read','Inspect and restore','','outline')}`,null,null,false,null);
    fileReader(form, restore);
  }
  function fileReader(form, inspect){
    const input = form.elements.namedItem('file');
    let request = 0;
    form.querySelector('[data-do="read"]').onclick = async ()=>{
      const id = ++request, file = input.files[0];
      const current = ()=>sheet.open && form.isConnected && id===request && input.files[0]===file;
      try {
        if (!file) throw new Error(inspect===restore?'Choose a workspace JSON file.':'Choose an inventory JSON file.');
        const raw = await file.text();
        if (current()) inspect(raw);
      } catch(e) { if (current()) error(e.message); }
    };
  }

  document.addEventListener('click',event=>{
    if (root.inert) return;
    const button = event.target.closest('button[data-do]');
    if (!button || button.disabled) return;
    const id = button.dataset.do;
    const index = Number(button.dataset.index);
    const ctx = context();
    try {
      if (Object.hasOwn(tabs,id)) {
        if (atHome) return;
        if (tab==='results' && resultVersion===ctx.version) inspectedPlatform=resultPlatform;
        if (id==='results' && resultPlatform===undefined) {
          resultPlatform=platform;
          resultVersion=D.resultCut(ctx,platform);
        }
        tab=id; render(id); return;
      }
      switch(id) {
        case 'close': closeDialog(); break;
        case 'home':
          atHome=true; render(); window.scrollTo?.(0,homeTop); break;
        case 'resume':
          homeTop=window.scrollY||0; atHome=false; render(tab); window.scrollTo?.(0,0); break;
        case 'filter':
          home.filter(index);
          render();
          root.querySelector(`[data-do="filter"][data-index="${index}"]`)?.focus({preventScroll:true});
          break;
        case 'clear': home.reset(); render(); break;
        case 'calendar':
          home.query.calendar=!home.query.calendar;
          render(); root.querySelector('[data-do="calendar"]')?.focus({preventScroll:true}); break;
        case 'check-route': review(working(index),Number(button.dataset.platform)); break;
        case 'client': clientPreview(working(index),Number(button.dataset.platform)); break;
        case 'video': case 'video-draft': case 'video-results':
          homeTop=window.scrollY||0;
          choose(index,undefined,id,Number(button.dataset.platform)); break;
        case 'plan': editPlan(index); break;
        case 'create': remember(); createVideo(); break;
        case 'stories': library(ctx); break;
        case 'choose': choose(index); break;
        case 'latest': choose(ctx.book,undefined,'latest'); break;
        case 'source': choose(ctx.book,resultVersion,'source',resultPlatform); break;
        case 'prior': prior(ctx,D.sourceIndex(ctx)); break;
        case 'prior-channel': prior(ctx,index); break;
        case 'new-story':
          remember();
          modal('New story for '+D.brands[index].name,`
            ${input('Story title','title','',96)}
            ${area('Opening line','line','',500,3,true)}
            <p class="dim">Two local drafts will use the fictional accounts for ${D.brands[index].name}.</p>`,
            'Create story',data=>localChange(state=>D.addStory(state,index,data.get('title'),data.get('line')),'Story created',{},resetSelection),false,null);
          break;
        case 'rename':
          modal('Rename this version',input('Story title','title',ctx.cut.title,96)+'<p class="dim">A title change reopens both reviews.</p>',
            'Save title',data=>localChange(state=>D.editBoard(state,data.get('title'),ctx.cut.beats),'Title saved'));
          break;
        case 'beat': case 'next': case 'prev':
          setBeat(id==='beat'?index:beat+(id==='next'?1:-1)); render();
          root.querySelector(id==='beat'?'[aria-current="step"]':'[data-do="'+id+'"]:enabled')?.focus({preventScroll:true});
          break;
        case 'edit': case 'add': editBeat(ctx,id==='add'); break;
        case 'remove':
          if (window.confirm('Remove this beat and reopen both reviews?')) {
            const beats = ctx.cut.beats.filter((_,i)=>i!==beat);
            localChange(state=>D.editBoard(state,ctx.cut.title,beats),'Beat removed',{},()=>setBeat(Math.min(beat,beats.length-1)));
          }
          break;
        case 'platform': case 'open-post':
          if (id==='open-post') tab='drafts';
          if (tab==='results') resultPlatform=index;
          else platform=index;
          render();
          root.querySelector('[aria-pressed="true"]')?.focus({preventScroll:id!=='open-post'});
          break;
        case 'edit-post': editPost(ctx); break;
        case 'review': review(ctx); break;
        case 'record': enterResults(D.view({...store.state,version:resultVersion}),resultPlatform); break;
        case 'forget':
          if (window.confirm('Remove this local report? Any original demo will be shown again.')) {
            localChange(state=>{ delete state.stories[ctx.book].cuts[resultVersion].posts[resultPlatform].reading; },
              'Local report removed');
          }
          break;
        case 'fork': case 'try': revision(ctx,id==='try'); break;
        case 'handoff': handoff(ctx,boardSource(ctx)); break;
        case 'result-note': handoff(D.view({...store.state,version:resultVersion}),resultPlatform); break;
        case 'inventory': inventory(); break;
        case 'backups': backups(); break;
        case 'retry': if (store.pending) localChange(()=>{},'Saved locally'); break;
        case 'export': download('contentos-gui.json',JSON.stringify(store.state,(k,v)=>k==='lastDraft'||k==='reading'||k==='client'||k==='requestId'?undefined:v,2),'application/json'); break;
        case 'damaged': download('contentos-gui-recovery.txt',store.damaged); break;
        case 'undo': if (sheet.open && store.previous) restore(store.previous); break;
      }
    } catch(e) { error(e.message); }
  });
  root.addEventListener('change',event=>{
    const node = event.target;
    const index = Number(node.value);
    if (node.id==='brand'||node.id==='project') {
      home.query[node.id]=node.value;
      if (node.id==='brand') home.query.project='';
      render(); root.querySelector('#'+node.id)?.focus({preventScroll:true});
    }
    if (node.id==='versions') choose(context().book,index);
    if (node.id==='result-version') { resultVersion=index; render(); }
    if (node.id==='scrub') {
      second = index;
      const all = D.timeline(context().cut);
      beat = all.findLastIndex(item=>item.start<=index);
      render();
      document.getElementById('scrub').focus({preventScroll:true});
    }
  });
  root.addEventListener('input',event=>{
    if (event.target.id==='find') {
      home.query.find=event.target.value;
      document.getElementById('library').innerHTML=home.list(D.portfolio(store.state));
    }
    if (event.target.id==='scrub') document.getElementById('playhead').textContent = D.clock(Number(event.target.value));
  });
  window.addEventListener('storage',()=>{ if (!store.sync()) render(); });
  resetSelection(true);
  atHome=true;
  render();
})();
