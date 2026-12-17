/* One offline model for the UI and the Node tests. No platform clients. */
const Desk = (() => {
  'use strict';
  const destinations = ['YouTube Shorts', 'Instagram Reels'];
  const brands = [
    { name: 'Redline Field', handles: ['@redlinefield.demo', '@redline.pits.demo'],
      ids: ['lane-01', 'lane-02'], mark: '',
      former: { name: 'Redline Track', handles: ['@redlinefield.demo', '@redline.track.demo'] },
      art: ['Sunset circuit', 'Stopwatch', 'Tunnel', 'Hairpin', 'Finish line'] },
    { name: 'Sill Studies', handles: ['@sillstudies.demo', '@sill.notes.demo'],
      ids: ['leaf-01', 'leaf-02'], mark: 'plant',
      former: { name: 'Sill Study', handles: ['@sillstudies.demo', '@sill.study.demo'] },
      art: ['Window light', 'Citrus', 'Leaf detail', 'New shoots'] }
  ];
  const copy = value => JSON.parse(JSON.stringify(value));
  const fail = message => { throw new Error(message); };
  const requireThat = (ok, message = 'This backup is incomplete or incompatible.') => {
    if (!ok) fail(message);
  };
  const plain = (value, max) => typeof value === 'string' && value.length <= max;
  const filled = (value, max) => plain(value, max) && !!value.trim();
  const validIndex = (array, index) => Number.isInteger(index) && index >= 0 && index < array.length;
  const duration = cut => cut.beats.reduce((sum, beat) => sum + beat.seconds, 0);
  const clock = seconds => [Math.floor(seconds / 60), seconds % 60].map(v => String(v).padStart(2, '0')).join(':');
  const timeline = cut => {
    let start = 0;
    return cut.beats.map((beat, index) => {
      const end = start + beat.seconds;
      const entry = { ...beat, index, start, end };
      start = end;
      return entry;
    });
  };
  const cueText = cut => cut.beats.map(beat => beat.voice).join('\n');
  function checkCues(cut, input) {
    const expected = Array.from(cueText(cut));
    const actual = Array.from(input.replace(/\r\n?/g, '\n'));
    let n = 0;
    while (n < actual.length && n < expected.length && expected[n] === actual[n]) n++;
    if (n === expected.length && n === actual.length) return { match: true };
    const lines = expected.slice(0, n).join('').split('\n');
    return { match: false, line: lines.length, column: Array.from(lines.at(-1)).length + 1,
      expected: expected[n], actual: actual[n] };
  }

  function view(state) {
    const { book, version } = state;
    requireThat(validIndex(state.stories, book));
    const story = state.stories[book];
    requireThat(validIndex(story.cuts, version));
    return { story, brand: brands[story.brand], cut: story.cuts[version], book, version,
      archived: version < story.cuts.length - 1 };
  }
  function writable(state) {
    const ctx = view(state);
    requireThat(!ctx.archived, 'This version is locked. Start a new version to edit it.');
    return ctx;
  }
  // Full ordered values, never a word count, a timestamp or a truncated fingerprint.
  function boardKey(ctx) {
    const { story, cut, version, book } = ctx;
    return JSON.stringify([story.brand, book, version, cut.title, cut.beats.map(
      ({ name, seconds, art, shot, voice }) => [name, seconds, art, shot, voice])]);
  }
  function account(ctx, platform) {
    requireThat(validIndex(destinations, platform), 'Unknown destination.');
    return [ctx.brand.name, destinations[platform], ctx.brand.handles[platform]].join(' / ');
  }
  function address(ctx, p, brand = ctx.brand) {
    return ctx.cut.posts[p].unassigned ? [brand.name,destinations[p],'Missing account'].join(' / ') : account({brand},p);
  }
  function sourceKey(ctx, p) {
    return JSON.stringify([ctx.book, ctx.version, ctx.cut.posts[p].accountId, !!ctx.cut.posts[p].unassigned]);
  }
  function sourceIndex(ctx) {
    const task = ctx.cut.task;
    if (!task?.source) return -1;
    const origin = {...ctx,version:task.from,cut:ctx.story.cuts[task.from]};
    return destinations.findIndex((_,p)=>sourceKey(origin,p)===task.sourceKey && address(origin,p)===task.source);
  }
  function checkedPost(ctx, platform) {
    const to = account(ctx, platform);
    const post = ctx.cut.posts[platform];
    requireThat(post.to === to && post.accountId === ctx.brand.ids[platform], 'Destination does not match this channel.');
    return post;
  }
  function savedKey(ctx, post, legacy = false) {
    const fields = [boardKey(ctx), post.to, post.text];
    if (!legacy) fields.push(post.accountId, post.revision);
    return JSON.stringify(fields);
  }
  function postKey(ctx, platform) {
    return savedKey(ctx, checkedPost(ctx, platform));
  }
  // Independent saves can have identical revision numbers. Pair just this
  // edit with its past request, without storing another copy of the caption.
  function requestLink(ctx,post) {
    const {reviewer,round=0} = ctx.cut.plan;
    return JSON.stringify([ctx.story.brand,ctx.book,ctx.version,post.accountId,post.to,
      reviewer,round,post.client.from,post.revision,post.requestId,post.client.note]);
  }
  function clearClient(post) {
    delete post.client;
    delete post.requestId;
  }
  function reopen(ctx, p, reason) {
    const post = ctx.cut.posts[p];
    const {client} = post;
    post.revision++;
    if (post.reading) post.reading.key = null;
    if (client?.note && (reason === 'caption' || reason === 'board')) {
      if (client.key) client.from = post.revision - 1;
      client.key = null;
      if (client.from !== undefined) {
        post.requestId = crypto.getRandomValues(new Uint32Array(4)).join('-');
        client.link = requestLink(ctx,post);
      }
    } else clearClient(post);
    post.review = null;
    post.reason = reason;
  }
  // One local return point per video. Never infer edit order from review status.
  function lastDraft(ctx) {
    const saved = ctx.story.lastDraft;
    if (!saved || ctx.archived) return;
    const p = destinations.findIndex((_, i) => address(ctx, i) === saved.to);
    if (p >= 0 && saved.key === postKey(ctx, p)) return p;
  }
  function reviewed(ctx, platform) {
    const post = ctx.cut.posts[platform];
    return !!post?.review && !post.unassigned && post.review.key === postKey(ctx, platform);
  }
  const reasons = {
    caption: 'Caption changed. Review the saved text for this destination.',
    assignment: 'Account reassigned. Confirm the handle and review this draft again.',
    rename: 'Account renamed. Confirm the current handle before checking this draft.',
    restore: 'Restored from a backup. Check this copy again.'
  };
  function recovery(post) {
    if (post.unassigned) return 'No account assigned. Choose an account in Plan to review this draft.';
    const board = post.changedBoard ? 'Compare the saved text with this storyboard or rebuild it in Edit draft.' : '';
    return [reasons[post.reason], board].filter(Boolean).join(' ');
  }
  function derive(cut, platform) {
    const lines = cut.beats.map(beat => beat.voice.trim()).filter(Boolean);
    if (!platform) return [cut.title, lines.join(' ')].filter(Boolean).join('\n\n');
    return [lines.shift() || cut.title, lines.join(' ')].filter(Boolean).join('\n\n');
  }
  function postsFor(ctx, previous) {
    return destinations.map((_, i) => ({
      to: account(ctx, i), accountId: ctx.brand.ids[i], revision: 0,
      text: previous ? previous[i].text : derive(ctx.cut, i),
      review: null, changedBoard: !!previous
    }));
  }
  function select(state, book, version) {
    requireThat(validIndex(state.stories, book));
    const cuts = state.stories[book].cuts;
    version = version ?? cuts.length - 1;
    requireThat(validIndex(cuts, version));
    Object.assign(state, { book, version });
  }
  function working(state,book=state.book) {
    return view({...state,book,version:state.stories[book].cuts.length-1});
  }
  function addStory(state, brand, title, opening) {
    requireThat(validIndex(brands, brand) && filled(title, 96) && filled(opening, 500), 'Give the story a title and an opening line.');
    const cut = { title: title.trim(), beats: [
      { name: 'Opening', seconds: 4, art: -1, shot: '', voice: opening.trim() }
    ], task: null };
    state.stories.push({ brand, cuts: [cut] });
    select(state, state.stories.length - 1);
    cut.posts = postsFor(view(state));
  }
  function fork(state, note, role, carry = true, sourcePlatform) {
    const origin = view(state);
    const { cut, story, version } = origin;
    requireThat(filled(note, 600) && filled(role, 45), 'Specify the change and who should take it.');
    const next = { title: cut.title, beats: copy(cut.beats), task: { from: version, note: note.trim(), role: role.trim() } };
    // An archived creative source cannot reinstate retired assignments or drop a hold.
    const {reviewer,day,blocker,assigned} = plan(working(state));
    if (blocker || reviewer || day) next.plan = {owner:next.task.role,next:next.task.note,blocker,reviewer,day};
    if (sourcePlatform !== undefined) {
      next.task.source = address(origin, sourcePlatform);
      next.task.sourceKey = sourceKey(origin, sourcePlatform);
    }
    delete story.lastDraft;
    story.cuts.push(next);
    select(state, state.book);
    next.posts = postsFor(view(state), carry ? cut.posts : null);
    next.posts.forEach((post,i)=>{ if (!assigned[i]) post.unassigned = true; });
  }
  function plan(ctx) {
    const {story,cut} = ctx;
    return {
      project:story.project || 'Unfiled',
      owner:cut.plan?.owner ?? cut.task?.role ?? '',
      next:cut.plan?.next ?? cut.task?.note ?? '',
      blocker:cut.plan?.blocker || '',
      reviewer:cut.plan?.reviewer ?? '',
      day:cut.plan?.day ?? '',
      assigned:cut.posts.map(post=>!post.unassigned)
    };
  }
  const validPlan = item => item && plain(item.owner,45) && plain(item.next,600) && plain(item.blocker,240) &&
    (item.reviewer === undefined || item.reviewer === '' || filled(item.reviewer,45)) &&
    (item.day === undefined || item.day === '' || validDate(item.day)) &&
    (item.round === undefined || (Number.isSafeInteger(item.round) && item.round >= 0));
  function setPlan(state, {project,owner,next,blocker,assigned,reviewer,day}) {
    const ctx = writable(state);
    const {story,cut} = ctx;
    const before = plan(ctx);
    reviewer = reviewer === undefined ? before.reviewer : reviewer.trim();
    day = day === undefined ? before.day : day;
    requireThat(filled(project,64) && validPlan({owner,next,blocker,reviewer,day}) &&
      Array.isArray(assigned) && assigned.length===destinations.length &&
      destinations.every((_,i)=>typeof assigned[i]==='boolean'), 'Check the project, task, review date and destinations.');
    const rerouted = reviewer !== before.reviewer;
    story.project = project.trim();
    cut.plan = {owner:owner.trim(),next:next.trim(),blocker:blocker.trim(),reviewer,day,
      round:(cut.plan?.round ?? 0) + Number(rerouted)};
    cut.posts.forEach((post,i)=>{
      if (rerouted) clearClient(post);
      if (assigned[i] === !post.unassigned) return;
      reopen(ctx, i, 'assignment');
      if (assigned[i]) delete post.unassigned;
      else post.unassigned = true;
    });
    if (lastDraft(ctx) === undefined) delete story.lastDraft;
  }
  function validBeat(brand, b) {
    return filled(b.name, 56) && Number.isInteger(b.seconds) && b.seconds >= 1 && b.seconds <= 600 &&
      (b.art === -1 || validIndex(brand.art, b.art)) && plain(b.shot, 600) && plain(b.voice, 500);
  }
  function editBoard(state, title, beats) {
    const ctx = writable(state);
    requireThat(filled(title, 96) && Array.isArray(beats) && beats.length && beats.length <= 40 &&
      beats.every(beat => validBeat(ctx.brand, beat)), 'Use a title and 1 to 40 named beats, each 1 to 600 whole seconds.');
    const before = boardKey(ctx);
    ctx.cut.title = title.trim();
    ctx.cut.beats = copy(beats);
    if (before !== boardKey(ctx)) {
      delete ctx.story.lastDraft;
      ctx.cut.posts.forEach((post,i) => { reopen(ctx, i, 'board'); post.changedBoard = true; });
    }
  }
  function editPost(state, platform, text) {
    const ctx = writable(state);
    requireThat(filled(text, 25000), 'Write a draft before saving.');
    const post = checkedPost(ctx, platform);
    if (post.text === text) return;
    post.text = text;
    reopen(ctx, platform, 'caption');
    ctx.story.lastDraft = {to:address(ctx, platform), key:postKey(ctx, platform)};
  }
  function review(state, platform, accountId, expected, when = Date.now()) {
    const ctx = writable(state);
    const post = checkedPost(ctx, platform);
    requireThat(post.accountId === accountId,
      'Wrong account. Check the brand and handle. Choose ' + post.to + ' (' + post.accountId + ') or cancel to switch drafts.');
    requireThat(!post.unassigned, 'Assign a local example account before review.');
    requireThat(postKey(ctx, platform) === expected, 'This draft changed. Close this form and review the current draft again.');
    post.review = { key: expected, when };
    delete post.reason;
    post.changedBoard = false;
  }
  // One response per checked draft. Reassigning and then switching back
  // must not make an old reviewer form usable again.
  function responseKey(ctx,draftKey,note) {
    return draftKey+'\n'+JSON.stringify([ctx.cut.plan?.reviewer,ctx.cut.plan?.round ?? 0,note]);
  }
  function clientKey(ctx,p,note=null) {
    return responseKey(ctx,postKey(ctx,p),note);
  }
  function clientHold(ctx,p) {
    const work = plan(ctx);
    if (ctx.archived) return 'Archived';
    if (ctx.cut.posts[p].unassigned) return 'Assign an account';
    if (work.blocker) return 'Blocked';
    if (!work.owner) return 'Assign an owner';
    if (!work.reviewer) return 'Assign a reviewer';
    if (ctx.cut.beats.some(b=>b.art === -1)) return 'Add missing illustrations';
    if (!reviewed(ctx,p)) return 'Check destination first';
    return '';
  }
  function clientResponse(state,p,expected,choice,note) {
    const ctx = writable(state);
    const post = checkedPost(ctx,p);
    requireThat(!clientHold(ctx,p) && expected === clientKey(ctx,p) && !post.client?.key,
      'Reopen the current client preview and check the assignment.');
    requireThat(choice === 'seen' || choice === 'changes', 'Choose a response.');
    requireThat(choice === 'changes' ? filled(note,600) : note === '',
      'For changes, choose Request changes and describe the revision. Otherwise leave the note blank.');
    delete post.requestId;
    post.client = {key:clientKey(ctx,p,note.trim()),note:note.trim()};
  }
  function frameName(ctx, art) {
    return art === -1 ? 'No art selected' : ctx.brand.art[art];
  }
  // One digit per beat in the two local catalogs. Zero always means unassigned.
  const frames = ctx => ctx.cut.beats.map(b=>b.art+1).join('');
  const revision = ctx => 'Story '+(ctx.book+1)+' / v'+(ctx.version+1)+' / Frames '+frames(ctx);
  function noteName(ctx, text) {
    // Filing aid for other note changes. Never used to accept a review.
    let code = 2166136261;
    for (let i=0;i<text.length;i++) code = Math.imul(code ^ text.charCodeAt(i),16777619);
    return 'story-'+(ctx.book+1)+'-v'+(ctx.version+1)+'-frames-'+frames(ctx)+'-'+(code>>>0).toString(16)+'.txt';
  }
  function handoff(ctx,focus) {
    const { cut, version, brand } = ctx;
    const work = plan(ctx);
    return [
      'LOCAL WORKING NOTE / No publishing approval',
      brand.name + ' / ' + cut.title + ' / v' + (version + 1),
      revision(ctx),
      focus === undefined ? null : 'Selected destination / ' + address(ctx,focus),
      'Project / ' + work.project,
      'For ' + (work.owner || 'Unassigned') + ' / ' + (work.next || 'No task yet'),
      work.blocker ? 'Blocked / ' + work.blocker : null,
      cut.task?.source ? 'Source v' + (cut.task.from + 1) + ' / ' + cut.task.source : null,
      '', 'STORYBOARD',
      ...timeline(cut).map(b => [clock(b.start) + ' to ' + clock(b.end) + '  ' + b.name,
        'Frame ' + (b.art+1) + ' / ' + frameName(ctx,b.art),
        'Shot / ' + b.shot, 'Voice / ' + b.voice].join('\n')),
      '', 'CUES', cueText(cut),
      ...cut.posts.map((p, i) => ['', p.unassigned ? 'Unassigned' : 'Local account / ' + p.accountId,
        'Draft v' + (version+1) + ' / ' + address(ctx,i),
        reviewed(ctx, i) ? 'Locally checked' : ['Needs review',recovery(p)].filter(Boolean).join(' / '), p.text].join('\n'))
    ].filter(line => line !== null).join('\n');
  }

  const examples = [
    [
      ['Last light', 4, 0, 'Track the red coupe against the ridge. Keep the sinking sun just above the roof.', 'I have 24 seconds of daylight left.'],
      ['Start the clock', 3, 1, 'Cut to the timer on the first gear change.', 'One lap. The shadow is already halfway across the track.'],
      ['Into the tunnel', 6, 2, 'Hold the same angle through the dark. Drop the music on entry.', 'Through here, I lose sight of it.'],
      ['Final bend', 6, 3, 'Stay wide enough to see the shadow reach the curb.', 'Look at the edge of the light on the inside line.'],
      ['Photo finish', 5, 4, 'Freeze on the front wheel, then cut to the shadow crossing the line.', 'The tire made it. The rest of the car didn’t.']
    ],
    [
      ['Morning light', 4, 0, 'Frame the whole tree against the east window.', 'My lemon tree has been leaning toward this window.'],
      ['A heavy branch', 5, 1, 'Push in on the lowest fruit.', 'I thought the fruit was pulling it over.'],
      ['Turn the pot', 6, 2, 'Line up the leaf tip with the window frame.', 'Then I gave the pot a quarter turn.'],
      ['New growth', 5, 3, 'Match the shot one week later.', 'Look where the new leaves went.']
    ]
  ];
  function seed() {
    const state = { schema: 2, book: 0, version: 0, stories: [] };
    examples.forEach((rows, brand) => {
      const title = brand ? 'Which way will the lemon tree lean?' : 'One lap before sunset';
      const beats = rows.map(([name, seconds, art, shot, voice]) => ({ name, seconds, art, shot, voice }));
      beats[0].voice = brand ? 'I brought this tree home last spring.' : 'This is the last run of the day.';
      const cut = { title, beats, task: null };
      state.stories.push({ brand, cuts: [cut] });
      select(state, brand);
      cut.posts = postsFor(view(state));
      cut.posts[0].text = brand ? 'A week at the east window\n\nWatch the top leaves.' :
        'The last run of the day\n\nWatch the shadow cross the finish line.';
      cut.posts[1].text = brand ? 'A little experiment with my window lemon.' : 'A lap at golden hour. Watch the front wheel.';
      fork(state, brand ? 'Show the lean before explaining the experiment.' : 'Put the countdown in the first line. Show what the car has to beat.', 'Editor', false);
      const ctx = view(state);
      ctx.cut.beats[0].voice = rows[0][4];
      ctx.cut.posts = postsFor(ctx);
      ctx.cut.posts[0].text = brand ? 'I turned my lemon tree for a week\n\nWatch the new leaves at the top.' :
        'Can I beat the shadow to the line?\n\n24 seconds left. Watch the front wheel at the finish.';
      ctx.cut.posts[1].text = brand ? 'Fruit or light? The answer is in the top leaves.' :
        'One lap. 24 seconds of sunlight.\n\nWould you count that finish?';
    });
    state.stories[0].project = 'Dusk sessions';
    state.stories[1].project = 'Window trials';
    for (const book of [0,1]) {
      select(state,book);
      setPlan(state,{...plan(view(state)),day:'2026-12-14',reviewer:book?'Garden lead':'Track lead'});
    }
    addStory(state, 0, 'What the tunnel hides', 'For six seconds all I can see is the exit.');
    view(state).cut.beats[0].art = 2;
    setPlan(state, {project:'Dusk sessions',owner:'Producer',next:'Get the second camera angle.',
      blocker:'Waiting for the trackside shot.',assigned:[true,false]});
    addStory(state, 1, 'The first new leaf', 'That tiny green point was not there on Monday.');
    view(state).cut.beats[0].art = 3;
    setPlan(state, {project:'The potting bench',owner:'',next:'Match the close-up to Monday’s photo.',
      blocker:'',assigned:[true,true]});
    select(state, 0);
    return state;
  }

  // One local report per published item. A changed cut keeps its old record
  // detached until the editor explicitly removes it. Never merge with a demo.
  const scopes = {
    activity: 'Activity during the period',
    lifetime: 'Lifetime of posts published in the period'
  };
  const audiences = { all:'All starters', organic:'Organic starters' };
  let reportDates;
  // Full local snapshot for accidental changes, not authentication.
  const readingKey = (cutKey, {key,...report}) => cutKey + '\n' + JSON.stringify(report);
  function validDate(day) {
    return typeof day === 'string' && /^[1-9]\d{3}-\d\d-\d\d$/.test(day) &&
      Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0,10) === day;
  }
  function checkReading(row) {
    requireThat(Object.keys(row).every(k=>['key','source','item','scope','audience','published',
      'start','end','asOf','views','saves','starters','held'].includes(k)), 'Unexpected report fields.');
    requireThat(filled(row.source,64) && typeof row.item === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(row.item) &&
      !/^(all|totals?|aggregate)$/i.test(row.item),
      'Name the source report and use a fictional post ID with letters, digits, underscores or hyphens.');
    const {scope, audience, published, start, end, asOf, views, saves, starters, held} = row;
    requireThat(typeof scope === 'string' && Object.hasOwn(scopes,scope) &&
      typeof audience === 'string' && Object.hasOwn(audiences,audience), 'Choose the report type and audience.');
    requireThat([published,start,end,asOf].every(validDate) && start <= end && end <= asOf,
      'Check the four dates. The report must cover the entire period.');
    reportDates ??= new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Chicago'});
    requireThat(asOf <= reportDates.format(new Date()), 'The report date is in the future.');
    requireThat(published <= end && (scope === 'activity' || published >= start),
      'Activity can include older posts. Lifetime requires publication inside the selected period.');
    const values = [views,saves,starters,held];
    requireThat(values.every(n=>n === null || (Number.isSafeInteger(n) && n >= 0)) &&
      values.some(n=>n !== null), 'Enter at least one whole count. Leave unknown counts blank.');
    requireThat(held === null || (starters > 0 && held <= starters),
      'Retention needs a positive starter count and cannot exceed it.');
    requireThat(views === null || starters === null || starters <= views,
      'Distinct starters cannot exceed total plays. Check the audience and dates.');
  }
  function record(state, book, version, p, expected, fields) {
    const ctx = view({...state,book,version});
    const post = checkedPost(ctx,p);
    requireThat(fields.matched === 'on', 'Confirm the exact published item, cut and caption.');
    requireThat(!post.unassigned && fields.accountId === post.accountId && expected === postKey(ctx,p),
      'Check the account and the exact cut again. The destination or revision does not match.');
    requireThat(!post.reading, 'A report already exists for this cut and destination.');
    const count = value => value === '' ? null :
      typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
    const {source,item,scope,audience,published,start,end,asOf} = fields;
    const row = {source:source?.trim(), item:item?.trim(), scope, audience, published, start, end, asOf,
      views:count(fields.views), saves:count(fields.saves), starters:count(fields.starters), held:count(fields.held)};
    checkReading(row);
    requireThat(!state.stories.some(story=>story.cuts.some(cut=>cut.posts[p].reading?.item === row.item)),
      'That post ID is already recorded on this platform. Check the original cut.');
    post.reading = {...row, key:readingKey(expected,row)};
  }

  // Fixed, illustrative metrics only attach to the exact original fixture.
  const baseline = seed();
  const examplesByPost = [
    [
      { views: 18420, saves: null, retention: [100, 58, 52, 46, 41, 38],
        idea: 'Show the finish line first. Cut back to the timer before the front wheel crosses.' },
      { views: 8710, saves: 213, retention: null,
        idea: 'Ask whether the front tire counts before revealing the finish.' }
    ],
    [
      { views: 8320, saves: null, retention: [100, 72, 64, 60, 56],
        idea: 'Show the two leaf positions side by side before explaining the turn.' },
      { views: null, saves: null, retention: null,
        idea: 'Open on the new leaves. Keep the window frame in view.' }
    ]
  ];
  function results(ctx, platform) {
    const post = checkedPost(ctx, platform);
    if (post.unassigned) return null;
    if (post.reading) {
      const {key,...row} = post.reading;
      return key === readingKey(postKey(ctx,platform),row) ? row : null;
    }
    if (ctx.version !== 0 || ctx.book >= examplesByPost.length) return null;
    const original = view({ ...baseline, book: ctx.book, version: 0 });
    const sample = original.cut.posts[platform];
    if (post.revision !== sample.revision || post.accountId !== sample.accountId ||
        post.text !== sample.text || boardKey(ctx) !== boardKey(original)) return null;
    return copy(examplesByPost[ctx.book][platform]);
  }
  function peers(state, ctx, p) {
    const row = results(ctx,p);
    const matches = [];
    let excluded = 0;
    if (row?.held == null) return {matches,excluded};
    state.stories.forEach((story,book)=>story.cuts.forEach((cut,version)=>{
      if (story.brand !== ctx.story.brand || !cut.posts[p].reading || (book === ctx.book && version === ctx.version)) return;
      const other = view({...state,book,version});
      const candidate = results(other,p);
      if (candidate?.held == null || duration(cut) !== duration(ctx.cut) ||
          cut.beats[0].seconds !== ctx.cut.beats[0].seconds ||
          !['source','scope','audience','published','start','end','asOf'].every(k=>candidate[k] === row[k])) {
        excluded++;
        return;
      }
      matches.push({book,version,title:cut.title,row:candidate});
    }));
    return {matches,excluded};
  }
  const resultCut = (ctx,p) => ctx.cut.posts[p].reading ? ctx.version : ctx.cut.task?.from ?? ctx.version;
  function portfolio(state) {
    return state.stories.map((story,book)=>{
      const ctx = working(state,book);
      const source = view({...state,book,version:ctx.cut.task?.from ?? ctx.version});
      const reports = destinations.map((_,p)=>{
        const version = resultCut(ctx,p);
        const stats = results(version === ctx.version ? ctx : source,p);
        return {version,scope:stats?.scope,views:stats?.views ?? null};
      });
      return {ctx, ...plan(ctx), source, reports, views:reports.map(r=>r.views),
        unchecked:destinations.filter((_,i)=>!reviewed(ctx,i)).length};
    });
  }
  // Only v1's exact addresses may acquire an ID without supplying one.
  // An older display label in v2 must also match the catalog entry for that ID.
  function readPost(ctx, post, i, legacy) {
    const {brand, story} = ctx;
    const current = account(ctx, i);
    const renamed = post.to !== current;
    requireThat(post.unassigned === undefined || typeof post.unassigned === 'boolean');
    requireThat(filled(post.text, 25000) && typeof post.changedBoard === 'boolean');
    const matches = legacy
      ? !renamed && post.accountId === undefined && post.revision === undefined
      : post.accountId === brand.ids[i] && (!renamed || post.to === account({brand:brand.former},i));
    if (!matches) fail('Mismatched destination for story ' + (ctx.book+1) + ' v' + (ctx.version+1) +
      '. Expected ' + current + ' (' + brand.ids[i] + '). Use a backup for that account.');
    if (!legacy) requireThat(Number.isSafeInteger(post.revision) && post.revision >= 0);
    requireThat(post.reason === undefined || (typeof post.reason === 'string' &&
      (post.reason === 'board' || Object.hasOwn(reasons,post.reason))));
    const review = post.review;
    requireThat(review === null || (!post.changedBoard && !post.unassigned && !post.reason &&
      review.key === savedKey(ctx,post,legacy) && Number.isSafeInteger(review.when) &&
      review.when > 0 && review.when < 8640000000000000),
      'A review does not match the saved version. Choose an intact backup.');
    if (!legacy && !renamed) return;
    const saved = story.lastDraft;
    const resume = !ctx.archived && saved?.to === address(ctx,i,renamed ? brand.former : brand) &&
      saved.key === savedKey(ctx,post,legacy);
    if (legacy) {
      post.accountId = brand.ids[i];
      post.revision = 0;
      if (review) review.key = postKey(ctx,i);
    } else {
      post.to = current;
      reopen(ctx, i, 'rename');
    }
    if (resume) story.lastDraft = {to:address(ctx,i),key:postKey(ctx,i)};
  }
  function readClient(ctx,i) {
    const post = ctx.cut.posts[i];
    if (post.client?.key === null) {
      const {note,from,link} = post.client;
      requireThat(filled(note,600),'Invalid earlier request.');
      if (Number.isSafeInteger(from) && from >= 0 && from < post.revision &&
        !post.unassigned && ctx.cut.plan?.reviewer && filled(post.requestId,43) && link === requestLink(ctx,post)) return;
      // Leave unlinked text in the raw save without attributing it to this
      // client or rolling back an otherwise good workspace.
      post.client = {key:null,note};
    } else if (post.client !== undefined) {
      const {key,note} = post.client;
      // readPost has already checked this exact key against the board and draft.
      requireThat(plain(note,600) && ctx.cut.plan?.reviewer && post.review &&
        ctx.cut.beats.every(b=>b.art !== -1) && key === responseKey(ctx,post.review.key,note),
        'Client response does not match this draft and reviewer.');
    }
    if (post.requestId !== undefined) delete post.requestId;
  }
  function validate(state) {
    const legacy = state?.schema === 1;
    const items = destinations.map(()=>new Set());
    requireThat((legacy || state?.schema === 2) && Array.isArray(state.stories) && state.stories.length >= brands.length);
    view(state);
    state.stories.forEach((story, book) => {
      requireThat(validIndex(brands, story.brand) && (book >= brands.length || story.brand === book));
      requireThat(story.project === undefined || filled(story.project,64));
      requireThat(Array.isArray(story.cuts) && story.cuts.length > 0);
      story.cuts.forEach((cut, version) => {
        const ctx = view({ ...state, book, version });
        requireThat(cut.plan === undefined || validPlan(cut.plan));
        requireThat(filled(cut.title, 96) && Array.isArray(cut.beats) && cut.beats.length > 0 &&
          cut.beats.length <= 40 && cut.beats.every(b => validBeat(ctx.brand, b)));
        requireThat(version === 0 ? cut.task === null : validIndex(story.cuts, cut.task.from) &&
          cut.task.from < version && filled(cut.task.note, 600) && filled(cut.task.role, 45));
        const task = cut.task;
        if (task?.source !== undefined || task?.sourceKey !== undefined) {
          const origin = view({...state,book,version:task.from});
          const p = destinations.findIndex((_,i)=> legacy
            ? task.sourceKey === undefined && task.source === address(origin,i)
            : task.sourceKey === sourceKey(origin,i) &&
              (task.source === address(origin,i) || task.source === address(origin,i,ctx.brand.former)));
          requireThat(p !== -1, 'Invalid source destination. Choose a backup with the original cut and channel.');
          task.sourceKey = sourceKey(origin,p);
          task.source = address(origin,p);
        }
        requireThat(Array.isArray(cut.posts) && cut.posts.length === destinations.length);
        cut.posts.forEach((post,i)=>{
          readPost(ctx,post,i,legacy);
          readClient(ctx,i);
          if (post.reading === undefined) return;
          // Damage to a count must not roll the entire desk back to older numbers.
          requireThat(post.reading && typeof post.reading === 'object' && !Array.isArray(post.reading));
          if (results(ctx,i)) checkReading(post.reading);
          const id = post.reading.item;
          requireThat(!items[i].has(id), 'Duplicate post ID on this platform.');
          items[i].add(id);
        });
      });
    });
    state.schema = 2;
    return state;
  }
  function restored(json) {
    const state = validate(JSON.parse(json));
    // Imported and recovered copies cannot choose a draft or preserve checks.
    for (const [book,story] of state.stories.entries()) {
      delete story.lastDraft;
      for (const [version,cut] of story.cuts.entries()) for (const [p,post] of cut.posts.entries()) {
        clearClient(post);
        if (!post.review) continue;
        // Undo clears review without changing the content. Only carry a
        // report that already matched before advancing the review revision.
        const ctx = view({...state,book,version});
        const matched = post.reading && results(ctx,p);
        reopen(ctx, p, 'restore');
        if (matched) post.reading.key = readingKey(postKey(ctx,p),matched);
      }
    }
    return state;
  }

  return { brands, destinations, copy, duration, clock, timeline, cueText, checkCues, view, boardKey,
    account, postKey, lastDraft, reviewed, recovery, derive, select, addStory, fork, editBoard, editPost, review, handoff,
    seed, results, plan, setPlan, portfolio, address, sourceIndex, frameName, revision, noteName, validate, restored,
    scopes, audiences, record, peers, resultCut, working, clientKey, clientHold, clientResponse };
})();
if (typeof module !== 'undefined') module.exports = Desk;
