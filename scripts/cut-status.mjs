import { loadConfig } from '../server/config.mjs';
import { fileURLToPath } from 'node:url';

const [clientRequestId,itemId,sha256,state,value,waitingOn]=process.argv.slice(2);
const config=loadConfig(fileURLToPath(new URL('../',import.meta.url)));
const origin='http://127.0.0.1:'+config.server.port;
const response=await fetch(origin+'/api/cut-status',{
  method:'POST',redirect:'error',headers:{origin,'Content-Type':'application/json'},
  body:JSON.stringify({clientRequestId,itemId,sha256,state,waitingOn,
    ...(state==='working'?{activeWorker:value}:{reason:value})})
});
if (!response.ok) {
  console.error((await response.json()).error || 'Could not record the status.');
  process.exitCode=1;
} else console.log('Status saved.');
