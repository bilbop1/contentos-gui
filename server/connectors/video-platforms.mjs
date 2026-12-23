import { openAsBlob } from 'node:fs';
import { bearer, graph, official } from './oauth.mjs';
import { requireValue as check } from '../model.mjs';

function result(id) {
  check(typeof id === 'string' && /^[\w:.-]{1,240}$/.test(id), 'No upload receipt came back.', 502);
  return { id };
}
const headers = { 'Content-Type':'application/json' };

// ready() rechecks the cut before each part of the video leaves. sending() also marks the point of no return.
export async function uploadVideo({ platform, access, file, title, caption, account, mode, draftPrivacy = 'private', request, ready, sending, thumbnail, tags, categoryId, madeForKids }) {
  const blob = await openAsBlob(file, { type:'video/mp4' }), size = blob.size;
  const auth = bearer(access);
  const call = (url,init) => request(platform,url,init);
  if (platform === 'youtube') {
    check(['private','unlisted'].includes(draftPrivacy),'Choose Unlisted or Private.',400);
    const upload = 'https://www.googleapis.com/upload/youtube/v3/';
    const init = await call(upload + 'videos?part=snippet,status&uploadType=resumable' + (mode === 'draft' ? '&notifySubscribers=false' : ''),{
      method:'POST', headers:{ ...auth,...headers,'X-Upload-Content-Type':'video/mp4','X-Upload-Content-Length':String(size) },
      body:JSON.stringify({ snippet:{ title,description:caption,tags,categoryId }, status:{ selfDeclaredMadeForKids:madeForKids, privacyStatus:mode === 'live' ? 'public' : draftPrivacy } }),
    });
    const location = official(platform,init.headers.get('location'));
    check(location.hostname !== 'oauth2.googleapis.com' && location.pathname.startsWith('/upload/'), 'Unexpected video address.',403);
    sending();
    const video = await (await call(location.href,{method:'PUT', headers:{...auth,'Content-Type':'video/mp4'},body:blob})).json();
    const receipt = result(video.id);
    if (thumbnail) {
      try {
        await call(upload + 'thumbnails/set?uploadType=media&videoId=' + encodeURIComponent(video.id),
          {method:'POST',headers:{...auth,'Content-Type':thumbnail.type},body:thumbnail.bytes});
      } catch { receipt.thumbnailPending = true; }
    }
    return receipt;
  }
  if (platform === 'facebook') {
    const url = graph.replace('graph.', 'graph-video.') + '/' + account + '/videos';
    const phase = async (name, fields) => {
      const form = new FormData();
      form.set('upload_phase',name);
      for (const [k,v] of Object.entries(fields)) form.set(k,v);
      return (await call(url,{method:'POST', headers:auth,body:form})).json();
    };
    let pos = await phase('start',{ file_size:size });
    const { upload_session_id, video_id } = pos;
    check(upload_session_id && video_id, 'No video session came back.',502);
    let offset = 0;
    while (offset < size) {
      const end = Number(pos.end_offset);
      check(Number(pos.start_offset) === offset && Number.isSafeInteger(end) && end > offset && end <= size,'The video upload stopped early.',502);
      ready();
      pos = await phase('transfer',{upload_session_id,start_offset:offset,video_file_chunk:blob.slice(offset,end)});
      offset = end;
    }
    check(Number(pos.start_offset) === size && Number(pos.end_offset) === size,'The last part was not accepted.',502);
    sending();
    const done = await phase('finish',{upload_session_id,title,description:caption,
      ...(mode === 'live' ? { published:'true' } : { published:'false',unpublished_content_type:'DRAFT' }) });
    check(done.success === true, 'Check the Page before trying again.',502);
    return result(video_id);
  }
  check(platform === 'tiktok' && mode === 'draft','Only inbox drafts are available.',403);
  const chunk = Math.min(size, 10*1024*1024), count = Math.floor(size/chunk);
  check(count > 0 && count <= 1000,'Choose a smaller video.',422);
  const { data } = await (await call('https://open.tiktokapis.com/v2/post/publish/inbox/video/init/',{
    method:'POST', headers:{...auth,...headers},body:JSON.stringify({source_info:{ source:'FILE_UPLOAD',
      video_size:size,chunk_size:chunk,total_chunk_count:count }}) })).json();
  const receipt = result(data?.publish_id);
  const url = official(platform,data.upload_url);
  check(url.hostname !== 'open.tiktokapis.com' && url.pathname.startsWith('/video/'),'Unexpected upload address.',403);
  for (let n=0;n<count;n++) {
    const start = n*chunk, end = n === count-1 ? size : start+chunk;
    if (end === size) sending();
    else ready();
    await call(url.href,{method:'PUT',body:blob.slice(start,end),headers:{'Content-Type':'video/mp4','Content-Range':`bytes ${start}-${end-1}/${size}`}});
  }
  return receipt;
}
