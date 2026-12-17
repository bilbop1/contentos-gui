// Send a real mono sample block about 39.4 times per second. No microphone monitoring.
class VoiceInput extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples=new Int16Array(Math.round(sampleRate/39.4));
    this.used=0;
    this.port.onmessage=()=>{
      this.flush();
      this.port.postMessage(null);
      this.done=true;
    };
  }
  flush(){
    if(this.used) {
      const block=this.samples.slice(0,this.used);
      this.port.postMessage(block,[block.buffer]);
      this.used=0;
    }
  }
  process(inputs){
    if(this.done)return false;
    const mono=inputs[0]?.[0];
    if(mono) for(const sample of mono){
      this.samples[this.used++]=Math.max(-32768,Math.min(32767,Math.round(sample*32768)));
      if(this.used===this.samples.length)this.flush();
    }
    return true;
  }
}
registerProcessor('voice-input',VoiceInput);
