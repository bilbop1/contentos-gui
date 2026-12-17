import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,writeFileSync,linkSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {root} from '../server/config.mjs';
import {pathToFileURL} from 'node:url';

export function migrate(file,workspace,destination=root) {
  if(!file||!workspace) throw new Error('Choose a SQLite backup and workspace ID.');
  const db=new DatabaseSync(file,{readOnly:true});
  const groups=new Map();
  try {
    db.exec('PRAGMA query_only=ON; BEGIN');
    const byName=new Set();
    function group(id,name) {
      let label=name.trim()||'Untitled channel';
      for(let i=2;byName.has(label.toLowerCase());i++) label=name+' '+i;
      byName.add(label.toLowerCase());
      groups.set(id,{label,drafts:[]});
    }
    for(const row of db.prepare('SELECT id,name FROM profiles WHERE workspace_id=? ORDER BY id').all(workspace)) group(row.id,row.name);
    for(const row of db.prepare('SELECT profile_id,title,shared FROM drafts WHERE workspace_id=? ORDER BY id').all(workspace)) {
      const data=JSON.parse(row.shared);
      if(!groups.has(row.profile_id) && !groups.has(null)) group(null,'Unassigned drafts');
      (groups.get(row.profile_id)??groups.get(null)).drafts.push({title:row.title||'Untitled draft',
        caption:typeof data.caption==='string'?data.caption:'',tags:Array.isArray(data.hashtags)?data.hashtags.filter(s=>typeof s==='string'):[]});
    }
  } finally {db.close();}
  if(!groups.size) throw new Error('No channels or drafts in that workspace.');
  const dir=join(destination,'local'),target=join(dir,'publisher-import.json'),tmp=target+'.'+process.pid;
  mkdirSync(dir,{recursive:true});
  writeFileSync(tmp,JSON.stringify([...groups.values()]),{flag:'wx',mode:0o600});
  try {linkSync(tmp,target);} finally {unlinkSync(tmp);}
  return groups.size;
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {console.log('Channels imported:',migrate(process.argv[2],process.argv[3]));}
  catch(e) {console.error(e.code==='EEXIST'?'A previous import already exists.':'Check the SQLite backup and workspace ID.');process.exitCode=1;}
}
