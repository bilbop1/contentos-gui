/* Only local, validated data. Every action carries the story index, independent of filtering. */
function createHome({D, action, icon, h, option, brandLogo, badge, platformLabel, earlierRequest}) {
  const filters = [
    ['All videos', ()=>true],
    ['Blocked', row=>!!row.blocker],
    ['Account missing', row=>row.assigned.includes(false)],
    ['No owner', row=>!row.owner],
    ['Needs check', row=>row.unchecked>0],
    ['No view data', row=>row.views.every(n=>n===null)],
    ['Client pending', row=>row.reviewer && row.ctx.cut.posts.some(p=>!p.client?.key || p.client.note), 'calendar']
  ];
  const query = {brand:'',project:'',find:'',filter:0,calendar:false};
  function filter(i) {
    query.filter=i;
    if (filters[i][2]==='calendar') query.calendar=true;
  }
  const reset = ()=>Object.assign(query,{brand:'',project:'',find:'',filter:0});
  const projectKey = row => JSON.stringify([row.ctx.story.brand,row.project]);
  function draftHit(ctx,p,term) {
    const post=ctx.cut.posts[p];
    const handle=!post.unassigned && ctx.brand.handles[p].toLowerCase().includes(term);
    const text=post.text, folded=text.toLowerCase(), at=folded.indexOf(term);
    if (at<0 && !handle) return;
    const label=at<0?'Handle match':handle?'Handle and caption match':'Caption match';
    // Lowercasing can expand a letter. Count the original characters in that rare case.
    let offset=Math.max(0,at);
    if (folded.length!==text.length) {
      offset=0;
      for (let i=0;i<at;) i+=text[offset++].toLowerCase().length;
    }
    const start=Math.max(0,offset-16), end=offset+56;
    const excerpt=text.slice(start,end).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g,'');
    return {label, text:(start?'…':'')+excerpt+(end<text.length?'…':'')};
  }
  function search(rows) {
    const term=query.find.trim().toLowerCase();
    return rows.flatMap(row=>{
      const {ctx,project,owner,next,blocker,reviewer,day}=row;
      if (query.brand && String(ctx.story.brand)!==query.brand) return [];
      if (query.project && projectKey(row)!==query.project) return [];
      if (!term) return [row];
      const hits=ctx.cut.posts.map((_,p)=>draftHit(ctx,p,term));
      const fields=[ctx.cut.title,ctx.brand.name,project,owner,next,blocker,reviewer,day];
      return hits.some(Boolean) || fields.some(field=>field.toLowerCase().includes(term)) ? [{...row,hits}] : [];
    });
  }
  const matchLabel = hit=>hit?`<span class="draft-hit"><strong>${hit.label}</strong> · <bdi>${h(hit.text)}</bdi></span>`:'';
  const hint = hit=>hit?' · '+hit.label+' · '+hit.text:'';
  const index = n=>`data-index="${n}"`;
  function video(row) {
    const {ctx,project,owner,next,blocker,reports}=row;
    const {story,brand,cut,book,version}=ctx;
    const name = `${brand.name} / ${project} / ${cut.title} · Story ${book+1}`;
    const open = (id,p,label,css,verb,hit)=>action(id,label,'',css,
      `${index(book)} data-platform="${p}" aria-label="${h(verb+' · '+name+' · '+D.destinations[p]+hint(hit))}"`);
    return `<article class="video" aria-label="${h(name)}">
      <button class="cover" data-do="video" data-index="${book}">
        <span class="still">${plates(story.brand,cut.beats[0].art)}<span>${D.clock(D.duration(cut))}</span></span>
        <span class="video-name"><span class="byline">${brandLogo(story.brand)}${brand.name}</span>
        <strong>${h(cut.title)}</strong><small>${h(project)} · Story ${book+1} · v${version+1} · ${cut.beats.length} ${cut.beats.length===1?'beat':'beats'}</small>
        <span class="open-board">Storyboard ${icon('arrow')}</span></span>
      </button>
      <button class="assignment" data-do="plan" data-index="${book}" aria-label="Edit plan for ${h(name)}">
        <span class="byline">${icon('edit')}${h(owner||'Assign owner')}</span>
        <span>${h(next||'Set next task')}</span>
        ${blocker?`<span class="stop">Blocked · ${h(blocker)}</span>`:''}
      </button>
      <div class="channels">${cut.posts.map((post,p)=>{
        const hit=row.hits?.[p];
        const report=reports[p], v=report.version+1;
        const label=report.scope==='activity'?'Period':report.scope==='lifetime'?'Lifetime':report.views===null?'Views':'Demo 7d';
        const count=report.views?.toLocaleString('en-US') ?? (report.scope?'Unknown':'No data');
        return `<div class="outlet">
        ${open('video-draft',p,`<span class="draft-top">${platformLabel(ctx,p)}${badge(ctx,p)}</span>
          ${matchLabel(hit) || `<span class="preview-text">${h(post.text)}</span>`}`,'draft-link',
          `Draft v${version+1} · ${post.unassigned?'Missing account':brand.handles[p]}`,hit)}
        ${open('video-results',p,`<strong>${count}</strong>
          <small>v${v} · ${label} ${icon('arrow')}</small>`,'views-link',`${label} views v${v} · ${count}`)}
      </div>`;}).join('')}</div>
    </article>`;
  }
  function calendar(rows,showNotes=true) {
    const days = new Map();
    for (const row of rows) {
      const day = row.day || 'Undated';
      if (!days.has(day)) days.set(day,[]);
      days.get(day).push(row);
    }
    return `<section class="agenda" aria-label="Review calendar">
      <p>Operator view · Simulated client responses · Local review dates in CT. Nothing is scheduled to publish.</p>
      ${[...days.keys()].sort().map(day=>`<h3>${day}</h3>${days.get(day).map(row=>appointment(row,showNotes)).join('')}`).join('')}
    </section>`;
  }
  function appointment({ctx,project,owner,reviewer,blocker,hits},showNotes) {
    const {cut,book,brand,story,version}=ctx;
    const name=`${brand.name} / ${project} / ${cut.title} · Story ${book+1} · v${version+1}`;
    return `<article class="appointment">
      <div class="meeting">
        <span class="byline">${brandLogo(story.brand)}${brand.name}</span>
        <strong>${h(cut.title)}</strong>
        <small>${h(project)} · Story ${book+1} · v${version+1}</small>
        <span>Owner · ${h(owner||'Unassigned')}<br>Client reviewer · ${h(reviewer||'Unassigned')}</span>
        ${reviewer?`<small>${cut.posts.filter(p=>p.client?.key).length} of ${cut.posts.length} current responses</small>`:''}
        ${blocker?`<span class="stop">Blocked · ${h(blocker)}</span>`:''}
        ${action('plan','Edit plan','edit','quiet',`${index(book)} aria-label="Edit plan for ${h(name)}"`)}
      </div>
      <div>${cut.posts.map((post,p)=>{
        const hold=D.clientHold(ctx,p);
        const response=post.client?.key && (post.client.note?'Changes requested':'Reviewed locally');
        const earlier=showNotes && earlierRequest(ctx,post.client);
        const open=(id,label)=>action(id,label,'','outline small',
          `${index(book)} data-platform="${p}" aria-label="${h(label+' · '+name+' · '+D.address(ctx,p)+' · r'+post.revision+hint(hits?.[p]))}"`);
        return `<div class="review-route">
          <div>${platformLabel(ctx,p)}<small>${post.unassigned?'No account':post.accountId} · r${post.revision}</small>${matchLabel(hits?.[p])}</div>
          <div><span>${post.unassigned?'Account missing':D.reviewed(ctx,p)?'Destination checked':'Needs check'}</span>
            <div class="actions">${open('video-draft','Open draft')}${post.unassigned||D.reviewed(ctx,p)?'':open('check-route','Check destination')}</div></div>
          <div><span class="${post.client?.note && response?'stop':''}">Client · ${response || hold || 'Awaiting review'}</span>
            ${earlier?`<small>${earlier}</small>`:''}
            ${hold?'':open('client',response?'View response':'Client preview')}</div>
        </div>`;
      }).join('')}</div>
    </article>`;
  }
  function list(rows) {
    const subset=search(rows);
    const shown=subset.filter(filters[query.filter][1]);
    const n=rows.length-shown.length;
    return `<div class="queues">
      ${action('calendar',query.calendar?'Video library':'Review calendar',query.calendar?'folder':'clock','outline')}
      ${action('inventory','Inventory','folder','outline')}
      ${filters.map(([label,match],i)=>action('filter',
      `${label} <b>${subset.filter(match).length}</b>`,'','queue',`${index(i)} aria-pressed="${query.filter===i}"`)).join('')}</div>
      <div class="list-meta"><span role="status">${shown.length} of ${rows.length} videos${!shown.length?' match':n?' · '+n+' hidden':''}</span>
      ${n||query.find||query.project||query.brand||query.filter?action('clear','Clear filters'):''}
      <span class="spacer"></span>${query.calendar?'':'<span>Views · Open a count for dates and source · No live data</span>'}</div>
      ${shown.length?query.calendar?calendar(shown):`<div class="inventory">
        <div class="headings" aria-hidden="true"><span>Video & project</span><span>Owner & next task</span><span>Working drafts <span>Views by cut</span></span></div>
        ${shown.map(video).join('')}</div>`:
      `<div class="row"><h2>No matching videos</h2>${action('clear','Show all videos','folder','outline')}</div>
        <h2 class="outside">Review calendar outside these filters · All brands</h2>${calendar(rows,false)}`}`;
  }
  function render(state,ctx,beat,where,second,resultAddress) {
    const rows=D.portfolio(state);
    const projects=new Map(rows.map(r=>[projectKey(r),r]));
    if (!projects.has(query.project)) query.project='';
    const {cut,story,brand,version}=ctx;
    const plan=D.plan(ctx);
    const count=(n,name)=>`${n} ${name}${n===1?'':'s'}`;
    return `<section class="home">
      <div class="home-heading"><div><h1>Production desk</h1>
        <p>${count(D.brands.length,'brand')} · ${count(projects.size,'project')} · ${count(rows.length,'video')}</p></div>
        ${action('create','New video','add','primary')}</div>
      <section class="continue">
        <div class="scene">${plates(story.brand,cut.beats[beat].art).replace('<svg ','<svg preserveAspectRatio="xMidYMid slice" ')}
          <span class="stamp">${icon('focus')} ${D.clock(second)} / ${D.clock(D.duration(cut))}</span></div>
        <div class="continue-copy">
          <div class="byline">${brandLogo(story.brand)}Last open · ${brand.name} / ${h(plan.project)} / Story ${ctx.book+1} / v${version+1}${ctx.archived?' · Archived':''}</div>
          <h2>${h(cut.title)}</h2>
          <p>${h(resultAddress || (plan.blocker?'Blocked · '+plan.blocker:plan.next||(ctx.archived?'Read-only storyboard':'Set the next task for this video.')))}</p>
          <div class="actions">${action('resume',where,'arrow','primary')}${action('stories','Stories','folder')}</div>
        </div>
      </section>
      <div class="finder">
        <h2>${query.calendar?'Review calendar':'Video library'}</h2>
        <input type="search" aria-label="Search videos, captions, handles, people or dates" id="find" placeholder="Search captions, handles, videos" value="${h(query.find)}">
        <select id="brand" aria-label="Filter by brand">${option('','All brands',!query.brand)}
          ${D.brands.map((b,i)=>option(i,b.name,query.brand===String(i))).join('')}</select>
        <select id="project" aria-label="Filter by project">${option('','All projects',!query.project)}
          ${[...projects].filter(([,r])=>!query.brand||String(r.ctx.story.brand)===query.brand)
            .map(([key,r])=>option(key,r.project+' · '+r.ctx.brand.name,query.project===key)).join('')}</select>
      </div>
      <div id="library">${list(rows)}</div>
    </section>`;
  }
  return {render,list,query,reset,filter};
}
