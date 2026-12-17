import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';

// Imported copy is reference material only. Never hydrate a destination or decision from it.
export function imported(root) {
  let rows;
  try {rows=JSON.parse(readFileSync(join(root,'local','publisher-import.json'),'utf8'));}
  catch(e) {if(e.code==='ENOENT') return {verticals:[],items:[]};throw e;}
  const verticals=[],items=[];
  for(const {label,drafts} of rows) {
    const id='import-'+createHash('sha256').update(label).digest('hex').slice(0,16);
    verticals.push({id,label,priority:80,local:true});
    for(const [n,d] of drafts.entries()) {
      items.push({id:id+'.draft-'+(n+1),vertical:id,kind:'notice',title:d.title,subtitle:label,owner:false,
        status:{tone:'hold',label:'Still cooking'},modes:['post'],markers:[],post:{copy:d.caption,tags:d.tags,gate:[]},
        package:{ready:false,missing:['Attach the final media','Review the upload details']}});
    }
  }
  return {verticals,items};
}
