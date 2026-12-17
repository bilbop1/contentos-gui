import {bars,micMeter} from './mic.mjs';

export function confirmDelete(root,voice=false){
  const doc=root.ownerDocument;
  const modal=doc.createElement('dialog');
  modal.className='take-confirm';
  modal.setAttribute('aria-label','Delete this recording?');
  modal.innerHTML=`<h2>Delete this recording?</h2>
    <p>You probably don't want to throw it away. The agent can ${voice?'skip bad takes and pull the clean lines for you.':'ignore stray takes and pauses.'}</p>
    <div><button class="btn primary" autofocus>Keep recording</button><button class="btn" data-delete>Delete recording</button></div>`;
  doc.body.append(modal);
  return new Promise(resolve=>{
    const finish=answer=>{modal.remove();resolve(answer);};
    modal.oncancel=e=>{e.preventDefault();finish(false);};
    modal.querySelector('button').onclick=()=>finish(false);
    modal.querySelector('[data-delete]').onclick=()=>finish(true);
    modal.showModal?.();
    if (!modal.open) modal.setAttribute('open','');
    modal.querySelector('button').focus();
  });
}

export function endRecording(root,{send,discard,now=Date.now,initial}) {
  const win=root.ownerDocument.defaultView;
  let until=now()+30000, paused=false, closed=false, signal=initial;
  root.hidden=false;
  root.innerHTML=`<strong><i class="rec-dot"></i>${bars}<span aria-live="polite"></span></strong>
    <button type="button" class="btn" data-ed="count-cancel">Keep recording (don't auto-send)</button>
    <button type="button" class="btn primary" data-ed="count-now">Send now</button>
    <button type="button" class="btn" data-ed="count-trash">Delete recording</button>`;
  const label=root.querySelector('strong > span:last-child'), keep=root.querySelector('[data-ed=count-cancel]');
  const meter=micMeter(win,()=>feed({state:'paused',level:0}));
  meter.mount(root);
  function draw(){
    if(closed || paused)return;
    const left=Math.ceil((until-now())/1000);
    if(until && left<=0) return finish();
    const live=['ready','live'].includes(signal?.state);
    root.classList.toggle('is-recording',live);
    const msg=live ? (until?'Still recording your voice':'Recording') :
      signal?.reason==='muted'?'Mic muted':signal?.reason==='denied'?'Mic blocked':signal?.reason==='silent'?'No mic signal':signal?'Mic paused':'Checking mic';
    const text=msg+(until?' · sending in '+left+'s':' · auto-send off');
    if(label.textContent!==text) label.textContent=text;
  }
  function feed(data){
    if(closed)return;
    const changed=signal?.state!==data.state || signal?.reason!==data.reason;
    signal=data;meter.receive(data);
    if(changed) draw();
  }
  const tick=win.setInterval(draw,200);
  function close(){
    closed=true;win.clearInterval(tick);meter.destroy();root.hidden=true;
  }
  function finish(){if(!closed && !paused){close();send();}}
  keep.onclick=()=>{until=0;keep.hidden=true;draw();};
  root.querySelector('[data-ed=count-now]').onclick=finish;
  root.querySelector('[data-ed=count-trash]').onclick=async()=>{
    const remaining=until-now();
    paused=true;
    const yes=await confirmDelete(root);
    if(closed)return;
    if(yes){close();discard();return;}
    if(until) until=now()+Math.max(1000,remaining);
    paused=false;draw();
  };
  if(initial) feed(initial);
  draw();
  return {close,feed};
}
