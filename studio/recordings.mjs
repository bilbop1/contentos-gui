import {api} from './ui.mjs';
import {bars,micMeter,signalLevel} from './mic.mjs';
import {confirmDelete} from './end-recording.mjs';

const seconds=frames=>(frames/48000).toFixed(2)+'s';
const id=()=>globalThis.crypto.randomUUID();

export function resampleInt16(fromRate, toRate, onOut) {
  if (fromRate === toRate) return onOut;
  const ratio = fromRate / toRate;
  let pos = 0;
  let carry = null;
  return (block) => {
    if (!block?.length) return;
    const src = carry ? Int16Array.from([carry, ...block]) : block;
    const out = [];
    while (pos < src.length - 1) {
      const i = Math.floor(pos);
      const frac = pos - i;
      const sample = src[i] + (src[i + 1] - src[i]) * frac;
      out.push(Math.max(-32768, Math.min(32767, Math.round(sample))));
      pos += ratio;
    }
    carry = src[src.length - 1];
    pos -= src.length - 1;
    if (out.length) onOut(Int16Array.from(out));
  };
}

export async function microphone(win,onBlock,onIssue) {
  const stream=await win.navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,autoGainControl:false}});
  const track=stream.getAudioTracks()[0];
  let ctx, node, finish, done;
  function close(){
    track.onended=track.onmute=track.onunmute=null;
    stream.getTracks().forEach(t=>t.stop());
    if(ctx){ctx.onstatechange=null;ctx.close().catch(()=>{});}
  }
  try {
    try {
      ctx=new win.AudioContext({sampleRate:48000});
    } catch {
      ctx=new win.AudioContext();
    }
    const deliver=resampleInt16(ctx.sampleRate || 48000,48000,onBlock);
    await ctx.audioWorklet.addModule('/studio/pcm-worklet.mjs');
    node=new win.AudioWorkletNode(ctx,'voice-input');
    node.port.onmessage=e=>e.data===null ? finish?.() : deliver(e.data);
    ctx.createMediaStreamSource(stream).connect(node);
    node.connect(ctx.destination); // processor writes silence to the output
    await ctx.resume();
    if(ctx.state!=='running'||track.readyState==='ended') throw Error();
    track.onmute=()=>onIssue('Mic muted');
    track.onunmute=()=>onIssue('');
    track.onended=()=>onIssue('Mic disconnected',true);
    ctx.onstatechange=()=>{if(ctx.state!=='running' && !done)onIssue('Mic paused',true);};
    if(track.muted) track.onmute();
    return {stop(){
      return done??=new Promise(resolve=>{
        finish=resolve;
        node.port.postMessage('flush');
        win.setTimeout(resolve,300);
      }).finally(()=>{node.port.onmessage=null;close();});
    }};
  } catch(e){close();throw e;}
}

export function recorder(root,{projectId,pause=()=>{},sync=()=>{},openMic=microphone,request=api,signal=()=>{}}){
  const win=root.ownerDocument.defaultView, q=s=>root.querySelector(s);
  const path='edit/voice-takes/'+encodeURIComponent(projectId);
  root.innerHTML=`<div class="take-desk"><h2>Voice-over</h2>
    <p>Stumble? Just pause and repeat the line. Leave bad takes in. The agent pulls the good ones automatically.</p>
    <div class="take-live"><i class="rec-dot"></i>${bars}<b data-status>Opening recording…</b><time>0.00s</time></div>
    <button type="button" class="take-wave" aria-label="Move the recording playhead"><svg viewBox="0 0 350 60" preserveAspectRatio="none"><path/></svg><i></i></button>
    <div class="take-buttons"><button class="btn primary" data-record>Record</button><button class="btn" data-audition>Preview</button>
      <a class="btn" data-export-wav download hidden>Export WAV</a>
      <button class="btn" data-append>Go to end</button><button class="btn" data-undo>Undo take</button></div>
    <audio preload="none"></audio>
    <small data-hint></small>
    <div class="take-buttons"><button class="btn primary" data-send>Send to agent</button><button class="btn" data-trash>Delete recording</button></div>
    <p data-save role="status"></p></div>
    <div class="take-script"><h3>Script</h3><pre></pre><details><summary>Recording times</summary><pre></pre></details></div>`;
  const record=q('[data-record]'), preview=q('[data-audition]'), exportLink=q('[data-export-wav]'), audio=q('audio'), save=q('[data-save]'), status=q('[data-status]');
  const wave=q('.take-wave'), needle=q('.take-wave i'), timer=q('time'), send=q('[data-send]');
  const meter=micMeter(win,()=>issue('No mic signal'));
  meter.mount(root);
  let d,head=0,live,opening=false,closing=false,dead=false,issueText='',samples=[],n=0,frames=0,start,take,quiet=0;
  let chain=Promise.resolve(),broken=false,rev,peaks=[],key;
  const post=(op,body={})=>request(path+'/'+op,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({hash:d.hash,revision:d.revision,...body})});
  function seek(frame,total=d.frames){
    head=Math.max(0,Math.min(frame,total));
    needle.style.left=(total?head/total*100:0)+'%';
    timer.textContent=seconds(head);
  }
  function waveform(values){
    const step=350/Math.max(1,values.length);
    q('path').setAttribute('d',values.map((p,k)=>{
      const amp=Math.min(29,Math.max(1,Math.sqrt(p/32768)*32));
      return 'M'+((k+.5)*step).toFixed(2)+' '+(30-amp).toFixed(1)+'v'+(2*amp).toFixed(1);
    }).join(''));
  }
  function paint(){
    const busy=opening||closing||broken, lock=!!d?.ticket, empty=!d?.frames;
    root.classList.toggle('is-recording',!!live && !issueText);
    for(const b of root.querySelectorAll('button')) b.disabled=!d||busy||!!live||empty;
    record.disabled=!d||busy||lock;
    record.textContent=live?'Stop':opening?'Starting…':closing?'Saving…':head<d?.frames?'Record from here':'Record';
    q('[data-undo]').disabled=q('[data-trash]').disabled=lock||busy||!!live||empty;
    send.disabled=busy||!!live||empty||d?.deliveryStatus==='delivered';
    send.textContent=d?.deliveryStatus==='delivered'?'Sent to agent':lock?'Retry sending':'Send to agent';
    if(exportLink){
      exportLink.hidden=empty||!!live||!d?.hash;
      if(!exportLink.hidden){
        exportLink.href='/api/'+path+'/preview?hash='+encodeURIComponent(d.hash)+'&rev='+d.revision+'&download=1';
        exportLink.download=projectId+'-voice.wav';
      }
    }
    q('[data-hint]').textContent=live?'Keep talking. Stop when you’re done.':!empty && head<d.frames?
      'Recording here replaces only the part you talk over. Undo brings it back.':'Click the waveform to listen or pick where to record.';
    if(!live && d){waveform(d.peaks);seek(head);}
  }
  function issue(text,end=false){
    if(dead||closing||(!live&&!opening))return;
    issueText=text;
    status.textContent=text||'Recording';
    root.classList.toggle('is-recording',!!live && !text);
    if(text) meter.receive({state:'paused',reason:'silent',level:0});
    if(end) stop(text);
  }
  function fail(e){save.textContent=e.message||'Could not save. Reopen the recording.';}
  function flush(){
    if(!n)return;
    const data=new Int16Array(n);
    let pos=0;
    for(const a of samples){data.set(a,pos);pos+=a.length;}
    samples=[];n=0;
    const part=id(),packet={take,part,start,offset:frames-data.length,revision:rev++,audio:win.btoa(String.fromCharCode(...new Uint8Array(data.buffer)))};
    const name=key+part;
    // Keep unacknowledged samples across reloads. The server accepts the same packet only once.
    try {win.localStorage.setItem(name,JSON.stringify(packet));} catch {save.textContent='Local backup full. Wait for the save before leaving.';}
    chain=chain.then(async()=>{
      if(broken)return;
      d=await post('chunk',packet);
      win.localStorage.removeItem(name);
      save.textContent='Saved through '+seconds(d.cursor);
    }).catch(e=>{broken=true;fail(e);stop('Save interrupted. Reopen the recording.');});
  }
  function block(a){
    if(!a.length || (dead && !closing))return;
    let peak=0;
    for(const sample of a)peak=Math.max(peak,Math.abs(sample));
    samples.push(a);n+=a.length;frames+=a.length;
    if(n>=12000)flush();
    quiet=peak>48?0:quiet+a.length;
    if(quiet>72000 && !issueText)issue('No mic signal');
    if(!quiet && issueText==='No mic signal')issue('');
    const level=signalLevel(peak/32768);
    const data={state:issueText?'paused':level?'live':'ready',level,reason:issueText?(issueText==='Mic muted'?'muted':'silent'):'recording'};
    if(dead)return;
    meter.receive(data);signal(data);
    seek(start+frames,Math.max(d.frames,start+frames));
    peaks.push(peak);if(peaks.length>160)peaks.shift();
    if(peaks.length%2===0) waveform(peaks);
  }
  function stopPreview(){if(!audio.paused) audio.pause();preview.textContent='Preview';}
  async function stop(reason){
    if(closing || !live)return chain;
    closing=true;paint();
    const source=live;
    await source.stop();
    live=null;flush();
    await chain;
    try {
      if(!broken && frames)d=await post('stop',{take});
      if(!broken)save.textContent=frames?'Saved on this computer.':'No audio came through.';
    }catch(e){fail(e);}
    closing=false;issueText='';
    if(dead)return;
    meter.receive({state:'off',level:0});signal({state:'off',level:0});
    status.textContent=reason||'Stopped';paint();
  }
  record.onclick=async()=>{
    if(live)return stop();
    pause();stopPreview();opening=true;paint();
    frames=quiet=0;start=head;take=id();peaks=[];rev=d.revision;issueText='';
    status.textContent='Waiting for the mic…';
    try{
      const source=await openMic(win,block,issue);
      if(dead){await source.stop();return;}
      live=source;status.textContent=issueText||'Recording';save.textContent='';
      if(!frames)meter.receive({state:'ready',level:0});
    }catch(e){status.textContent=e.name==='NotAllowedError'?'Mic blocked. Allow mic access.':'Mic disconnected or unavailable.';}
    finally{opening=false;paint();}
  };
  function listen(){
    pause();
    if(head>=d.frames)seek(0);
    const src='/api/'+path+'/preview?hash='+d.hash+'&rev='+d.revision;
    if(audio.getAttribute('src')!==src)audio.src=src;
    audio.currentTime=head/48000;
    preview.textContent='Pause';
    audio.play().catch(()=>{stopPreview();save.textContent='Couldn’t play that take. Try again.';});
  }
  audio.ontimeupdate=()=>{if(!audio.paused && !live)seek(Math.round(audio.currentTime*48000));};
  audio.onended=()=>{stopPreview();seek(d.frames);paint();};
  wave.onclick=e=>{
    const r=wave.getBoundingClientRect();
    seek(Math.round(d.frames*(e.clientX-r.left)/r.width));paint();listen();
  };
  preview.onclick=()=>{if(audio.paused)listen();else{seek(Math.round(audio.currentTime*48000));stopPreview();paint();}};
  q('[data-append]').onclick=()=>{stopPreview();seek(d.frames);paint();};
  async function change(op){
    stopPreview();opening=true;paint();
    try{
      const result=await post(op,op==='delete'?{confirm:true}:{});
      if(op==='send'){
        Object.assign(d,result);
        save.textContent=d.deliveryStatus==='delivered'?'Sent to your team.':
          d.deliveryStatus==='local'?'WAV saved on this computer. Use Export WAV to download it or keep recording.':
          'Saved here. Waiting for your team to receive it.';
        sync();
      } else {
        d=result;seek(d.cursor);save.textContent=op==='undo'?'Last take undone.':'Recording deleted.';
      }
    }catch(e){fail(e);}
    finally{opening=false;paint();}
  }
  q('[data-trash]').onclick=async()=>{stopPreview();if(await confirmDelete(root,true))await change('delete');};
  q('[data-undo]').onclick=()=>change('undo');
  send.onclick=()=>change('send');
  async function load(){
    paint();
    try{
      d=await request(path);
      key='voice-draft:'+projectId+':'+d.hash+':';
      const pending=Object.keys(win.localStorage).filter(k=>k.startsWith(key)).map(k=>[k,JSON.parse(win.localStorage.getItem(k))]);
      for(const [name,packet] of pending.sort((a,b)=>a[1].revision-b[1].revision)){
        if(packet.revision>=d.revision) d={...d,...await post('chunk',packet)};
        win.localStorage.removeItem(name);
      }
      if(dead)return;
      const [script,labels]=root.querySelectorAll('pre');
      script.textContent=d.script||'No script was supplied for this cut.';
      labels.textContent=d.labels||'';q('details').hidden=!d.labels;
      status.textContent=d.frames?'Recording saved':'Ready to record';
      if(d.ticket)save.textContent=d.deliveryStatus==='delivered'?'Sent to your team.':'Saved here. Check delivery.';
      head=d.cursor;paint();
    }catch(e){fail(e);}
  }
  const leave=()=>{if(live){flush();stop();}};
  win.addEventListener('pagehide',leave);
  const ready=load();
  return {ready,stop,isRecording:()=>!!live||opening||closing,destroy(){
    leave();dead=true;stopPreview();meter.destroy();win.removeEventListener('pagehide',leave);
  }};
}
