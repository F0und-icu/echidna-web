import {readFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {parseArgs} from 'node:util';

async function main() {
  const {values,positionals}=parseArgs({allowPositionals:true,options:{context:{type:'string'},file:{type:'string'},summary:{type:'boolean'},full:{type:'boolean'},
    after:{type:'string'},mission:{type:'string'},timeout:{type:'string'},worker:{type:'string'},session:{type:'string'},id:{type:'string'}}});
  if(!values.context) throw new Error('Supply --context /absolute/command-context.json.');
  const context=JSON.parse(await readFile(values.context,'utf8')) as {origin:string;worker:string};
  const action=positionals[0]??'help';
  let path='/api/missions',body:unknown;
  if(action==='command') {
    if(!values.file) throw new Error('Supply --file /absolute/command.json.');
    body={...JSON.parse(await readFile(values.file,'utf8')),actor:context.worker};
    path+='/command';
  } else if(action==='handoff') {
    if(!values.id)throw new Error('Supply --id with the reviewed report ID.');
    path+='/handoff?'+new URLSearchParams({report:values.id});
  } else if(action==='model-operation') {
    if(!values.id)throw new Error('Supply --id with the original model_apply operation ID.');
    path+='/model-operation?'+new URLSearchParams({id:values.id});
  } else if(action==='wait') {
    const query=new URLSearchParams({after:values.after??'0',timeout:values.timeout??'30'});
    if(values.mission) query.set('mission',values.mission);
    path+='/wait?'+query;
  } else if(action==='inspect') {
    const query=new URLSearchParams({worker:values.worker??context.worker});
    if(values.session)query.set('session',values.session);
    if(values.summary)query.set('summary','1');
    path+='/inspect?'+query;
  } else if(action==='help') path+='/help';
  else if(action==='graph') {
    if(values.after!==undefined&&(!values.mission||values.full))throw new Error('Use --after with a mission and the incremental view.');
    if(values.mission&&!values.full&&(context.worker==='commander'||values.after!==undefined)) {
      const saved=values.after===undefined?new (await import('node:sqlite')).DatabaseSync(join(dirname(values.context),'graph-cursors.sqlite3')):undefined;
      try {
        saved?.exec('CREATE TABLE IF NOT EXISTS cursors (mission TEXT PRIMARY KEY, sequence INTEGER NOT NULL)');
        const row=saved?.prepare('SELECT sequence FROM cursors WHERE mission=?').get(values.mission);
        const query=new URLSearchParams({mission:values.mission,after:values.after??String(row?.sequence??0)});
        const response=await fetch(context.origin+path+'/graph-changes?'+query);
        const result=await response.json() as {cursor:number;error?:string};
        if(!response.ok)throw new Error(result.error);
        await new Promise<void>((resolve,reject)=>process.stdout.write(JSON.stringify(result,null,2)+'\n',error=>error?reject(error):resolve()));
        saved?.prepare('INSERT INTO cursors VALUES (?,?) ON CONFLICT(mission) DO UPDATE SET sequence=max(sequence,excluded.sequence)')
          .run(values.mission,result.cursor);
        return;
      } finally {saved?.close();}
    }
    path+='/graph'+(values.mission?'?'+new URLSearchParams({mission:values.mission}):'');
  }
  else if(action!=='status') throw new Error('Use status, graph, handoff, command, model-operation, wait, inspect or help.');
  const response=await fetch(context.origin+path,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:undefined);
  const result=await response.json();
  if(!response.ok) throw new Error((result as {error:string}).error);
  console.log(JSON.stringify(result,null,2));
}
main().catch(error=>{console.error(error instanceof Error?error.message:String(error));process.exitCode=1;});
