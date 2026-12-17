import {createHash,randomUUID} from 'node:crypto';
import {mkdir,open,readFile,rm,stat} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {requireValue as check} from './model.mjs';
import {prepare} from './lead-delivery.mjs';
import {replaceState} from './replace-state.mjs';

const sha=data=>createHash('sha256').update(data).digest('hex');
const length=d=>d.takes.reduce((n,t)=>Math.max(n,t.start+t.frames),0);
const rate=48000;
const raw=(dir,t)=>join(dir,t.id+'.pcm');
const peaks=(d)=>{
  const bins=Array(Math.min(350,Math.ceil(length(d)/2400))).fill(0);
  for(const t of d.takes) for(let i=0;i<t.peaks.length;i++){
    const k=Math.floor((t.start+i*2400)*bins.length/length(d));
    bins[k]=Math.max(bins[k],t.peaks[i]);
  }
  return bins;
};
function header(frames){
  const h=Buffer.alloc(44);
  h.write('RIFF'); h.writeUInt32LE(36+frames*2,4); h.write('WAVEfmt ',8);
  h.writeUInt32LE(16,16); h.writeUInt16LE(1,20); h.writeUInt16LE(1,22);
  h.writeUInt32LE(rate,24); h.writeUInt32LE(rate*2,28); h.writeUInt16LE(2,32);
  h.writeUInt16LE(16,34); h.write('data',36); h.writeUInt32LE(frames*2,40);
  return h;
}
// Punches overlay the samples they cover. Every source stays intact for Undo.
async function combine(dir,d,name) {
  const dest=join(dir,name), tmp=dest+'.part', out=await open(tmp,'w');
  try {
    await out.writeFile(header(length(d)));
    for(const t of d.takes) {
      const source=await open(raw(dir,t),'r');
      try {
        let pos=0;
        for await(const block of source.createReadStream({start:0,end:t.frames*2-1,autoClose:false})){
          let offset=0;
          while(offset<block.length){
            const {bytesWritten}=await out.write(block,offset,block.length-offset,44+t.start*2+pos);
            check(bytesWritten>0,'Could not save the recording.',500);
            offset+=bytesWritten; pos+=bytesWritten;
          }
        }
        check(pos===t.frames*2,'Some audio is missing. Keep the original takes.',409);
      } finally {await source.close();}
    }
    await out.sync();
  } finally {await out.close();}
  await replaceState(tmp,dest);
  return dest;
}
async function script(path) {
  try {
    const s=await stat(path);
    if(s.isFile() && s.size<128000) return await readFile(path,'utf8');
  } catch {}
  return '';
}

export function voiceTakes({folder,writeJson,queue,project,outbox,onUpstream,now,route,serve,current}) {
  return async function handle(req,res,{method,path,url,json,body,localEditor}) {
    const [,id,op]=path;
    const read=method==='GET'||method==='HEAD';
    check(path.length<=3 && (read ? !op || op==='preview' : method==='POST' && localEditor && ['chunk','undo','delete','send','stop'].includes(op)),'Use the local desk to record.',403);
    const b=read ? {} : await body();
    const result=await queue(async()=>{
      const p=await project(id), hash=p.hash || sha(p.media.sourceKey);
      const dir=join(folder(p.id),'voice-takes',hash);
      const state=join(dir,'draft.json');
      let d;
      try {d=JSON.parse(await readFile(state,'utf8'));}
      catch(e) {
        if(e.code!=='ENOENT') throw e;
        d={projectId:p.id,item:p.item,hash,revision:0,rate,takes:[],cursor:0};
      }
      const transfer=async()=>d.ticket && (await outbox.rows()).find(x=>x.itemId===d.ticket && x.projectId===p.id);
      const view=async()=>{
        const note=await transfer();
        return {hash,revision:d.revision,rate,frames:length(d),cursor:d.cursor,count:d.takes.length,peaks:peaks(d),
          deliveryStatus:note?.deliveryStatus, ticket:d.ticket, active:d.takes.at(-1)?.open ? d.takes.at(-1).id : null};
      };
      if(op==='preview'){
        check(url.searchParams.get('hash')===hash && Number(url.searchParams.get('rev'))===d.revision && length(d),'Reopen this recording.',409);
        const name='preview-'+d.revision+'.wav';
        const dest=join(dir,name);
        if(!await stat(dest).catch(()=>null)) await combine(dir,d,name);
        return {dest, download: url.searchParams.get('download') === '1' ? p.id + '-voice.wav' : null};
      }
      const text=async()=>({script:(p.scriptFile && await script(p.scriptFile)) || await script(join(dirname(p.file),'script.txt')),
        labels:await script(join(dirname(p.file),'Audacity-labels.txt'))});
      if(read) return {...await view(),...(d.words || await text())};
      check(b.hash===hash,'This cut changed. Reopen the recording.',409);
      const last=d.takes.at(-1);
      if(op==='send' && d.ticket && await transfer()) return {handoff:d.ticket,project:p.id};
      check(!d.ticket || op==='send','This recording is already with your team.',409);
      if(op==='chunk' && b.part && last?.part===b.part && last.id===b.take && typeof b.audio==='string' && last.digest===sha(b.audio)) return await view();
      check(b.revision===d.revision,'Recording changed. Reopen it before editing.',409);
      await mkdir(dir,{recursive:true});
      if(op==='chunk'){
        check(typeof b.take==='string' && typeof b.part==='string' && /^[a-f0-9-]{36}$/.test(b.take) && /^[a-f0-9-]{36}$/.test(b.part) &&
          typeof b.audio==='string' && b.audio.length<=128000,'Check this recording.',400);
        const bytes=Buffer.from(b.audio,'base64');
        check(bytes.length && bytes.length%2===0 && bytes.toString('base64')===b.audio,'Check the audio samples.',400);
        let t=last;
        if(last?.id!==b.take){
          check(!d.takes.some(x=>x.id===b.take) && Number.isSafeInteger(b.start) && b.start>=0 && b.start<=length(d),'Choose a point in the recording.',409);
          if(last) last.open=false;
          d.words??=await text();
          t={id:b.take,start:b.start,frames:0,peaks:[],started:now(),open:true};
          d.takes.push(t);
        }
        check(t.open && b.offset===t.frames && b.start===t.start,'Reopen the last saved recording.',409);
        check(d.takes.reduce((n,t)=>n+t.frames,0)+bytes.length/2<=rate*7200,'This recording is full. Send it before continuing.',413);
        const f=await open(raw(dir,t),t.frames?'r+':'w');
        try {
          check((await f.stat()).size>=t.frames*2,'The earlier audio is missing.',409);
          const {bytesWritten}=await f.write(bytes,0,bytes.length,t.frames*2);
          check(bytesWritten===bytes.length,'Could not save all the audio.',500);
          await f.sync();
        } finally {await f.close();}
        for(let i=0;i<bytes.length;i+=2){
          const k=Math.floor((t.frames+i/2)/2400);
          t.peaks[k]=Math.max(t.peaks[k]||0,Math.abs(bytes.readInt16LE(i)));
        }
        t.frames+=bytes.length/2; t.part=b.part; t.digest=sha(b.audio); t.updated=now();
        d.cursor=t.start+t.frames;
      } else if(op==='stop'){
        check(last?.id===b.take,'This take changed.',409);
        last.open=false;
      } else if(op==='undo'||op==='delete'){
        check(last && (op!=='delete'||b.confirm===true),'Confirm the recording to delete.',409);
        const removed=d.takes.splice(op==='undo'?-1:0);
        d.cursor=length(d);
        if(!d.takes.length) delete d.words;
        d.revision++;
        await writeJson(state,d);
        for(const take of removed) await rm(raw(dir,take),{force:true});
        await rm(join(dir,'preview-'+(d.revision-1)+'.wav'),{force:true});
        return await view();
      } else if(op==='send'){
        check(last && length(d)>0 && d.takes.some(t=>t.peaks.some(v=>v>50)),'Check the mic and record your voice first.',409);
        check(await current(p),'This cut changed. Reopen the recording.',409);
        last.open=false;
        if(!route){
          const wavName='voice-local-'+d.revision+'.wav';
          const wav=await combine(dir,d,wavName), manifest=join(dir,'voice-local-'+d.revision+'.json');
          const detail={...d,kind:'voice-take',channels:1,format:'s16le',frames:length(d),wav,at:now(),localOnly:true};
          await writeJson(manifest,detail);
          await writeJson(state,d);
          return {
            savedLocal:true,
            deliveryStatus:'local',
            revision:d.revision,
            frames:length(d),
            wavUrl:'/api/edit/voice-takes/'+encodeURIComponent(p.id)+'/preview?hash='+encodeURIComponent(hash)+'&rev='+d.revision+'&download=1',
          };
        }
        d.ticket??='voice-'+randomUUID();
        const wav=await combine(dir,d,d.ticket+'.wav'), manifest=join(dir,d.ticket+'.json');
        const detail={...d,kind:'voice-take',channels:1,format:'s16le',frames:length(d),wav,at:now()};
        await writeJson(manifest,detail);
        await writeJson(state,d);
        const note=prepare({projectId:p.id,title:p.title,hash,kind:'voice-take',itemId:d.ticket,jobId:d.ticket,
          videoTime:'Full recording',at:detail.at,ask:'Swap in my voice',said:'Use the clean takes from this recording.',
          brief:'Route to the owning channel lead. Run voice_swap.py with the combined WAV and script, choose the clean lines, verify the new cut and return it for review. Do not publish.',
          voiceTake:{wav,manifest,hash,item:p.item}},route);
        onUpstream?.(p,'Fixing now · Swapping your voice in');
        await outbox.stage([note]);
        return {handoff:d.ticket,project:p.id};
      } else check(false,'Unknown recording action.',404);
      d.revision++;
      await writeJson(state,d);
      await rm(join(dir,'preview-'+(d.revision-1)+'.wav'),{force:true}).catch(()=>{});
      return await view();
    });
    if(result.dest) return serve(req,res,result.dest,'audio/wav',result.download);
    if(result.handoff){
      if(route) await outbox.deliver(result.project,result.handoff,true);
      const row=(await outbox.rows()).find(x=>x.itemId===result.handoff);
      return json({ticket:result.handoff,deliveryStatus:row?.deliveryStatus || 'pending'});
    }
    return json(result);
  };
}
