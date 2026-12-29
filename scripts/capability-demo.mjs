// Disposable synthetic office. The only Provider here is the existing loopback demo.
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {startDemo,demoEvents} from '../dist/server/demo/project.js';
import {application} from '../dist/server/http/routes.js';
import {Archive} from '../dist/server/storage/archive.js';
import {Workbench} from '../dist/server/workbench.js';

export async function office(binary,port=0){
  let requests=0,archive,workbench,app;
  const demo=await startDemo(binary,{models:[
    {id:'paper',context_window:272000,input_modalities:['text','image']},
    {id:'paper-light'}
  ],events(...args){requests++;return demoEvents(...args);}});
  const close=async()=>{
    try{await app?.close();await workbench?.runtime.close();}
    finally{archive?.close();await demo.close();}
  };
  try{
    const command=(...args)=>promisify(execFile)(binary,['--config',demo.config,...args],{cwd:demo.project,maxBuffer:8*1024*1024});
    const read=async(...args)=>JSON.parse((await command('capabilities',...args)).stdout);
    const original=(await readFile(demo.config,'utf8')).replace('fixture-text','paper');
    const second=original.slice(original.indexOf('[providers.primary]'),original.indexOf('[capability_mappings.fixture]'))
      .replace('[providers.primary]','[providers.archive]').replace('local-offline-demo','second-offline-demo');
    await writeFile(demo.config,original+'\n'+second);
    await command('auth','models','--provider','primary');
    const chat=command('chat','--output-format','jsonl');
    chat.child.stdin.end('Summarize the field notes.\n/exit\n');
    await chat;
    const first=await read();
    const primary=first.subjects.find(s=>s.data.provider==='primary'&&s.data.config_id);
    const archiveModel=first.subjects.find(s=>s.data.provider==='archive');
    const start=Date.now(),at=seconds=>new Date(start+seconds*1000).toISOString();
    const receipt=(event_id,seconds,claim)=>({event_id,source_ref:'office-checks/'+event_id,observed_at:at(seconds),claim});
    const source=join(demo.project,'.echidna','capabilities','sources.json');
    const documents=[],evidence=[];
    const identity={vendor:'fixture',canonical_id:'paper',version:'r1'};
    evidence.push(receipt('binding',-8000,{kind:'binding',model:primary.subject_id,identity}),
      {...receipt('permission',-300,{kind:'permission',model:primary.subject_id,allowed:true}),valid_until:at(3600)},
      receipt('earlier',-3600,{kind:'service',model:archiveModel.subject_id,outcome:'success',latency_ms:665}),
      receipt('reference',-4800,{kind:'public',identity,metric:'Table reading',condition:'Synthetic English tables',result:'38/50'}));
    for(const [id,total] of [['A-017','108.00'],['A-018','268.00'],['A-019','48.00']]){
      const path=id+'.txt',text='SYNTHETIC DOCUMENT / '+id+'\nTotal CNY '+total+'\n';
      await writeFile(join(demo.project,path),text);
      documents.push({id,name:'Invoice '+id,path});
      const revision=createHash('sha256').update(text).digest('hex');
      const claim={kind:'field',document:id,revision,location:'page-1/total',field:'total_cny',
        value:id==='A-017'?'180.00':total,basis:id==='A-019'?'model_output':'independent_check'};
      evidence.push(receipt('total-'+id,-4000,claim));
      if(id==='A-018')evidence.push(receipt('second-'+id,-3950,{...claim,value:'286.00'}));
      if(id!=='A-017')continue;
      for(let i=0;i<100;i++){
        evidence.push(receipt('delivery-'+i,-3800+20*i,{kind:'sample',sample_id:'sample-'+i,activity:'amount',document:id,revision,
          attribution:{model:primary.subject_id,revision:'fixture/paper@r1',config_id:primary.data.config_id},
          condition:'Electronic original',rule_version:'total-v1',basis:i<20?'independent_check':'model_output',
          schema_valid:i<98,correct:i<20?i<15:null}));
      }
    }
    const feed={schema_version:1,scope_id:first.scope,documents,evidence,activities:[{
      id:'amount',name:'Invoice total',document:'A-017',field:'total_cny',modality:'image',condition:'Electronic original',
      output:'Total amount and currency',acceptance:'Match the total on page 1, digit for digit.',rule_version:'total-v1'
    }]};
    const save=()=>writeFile(source,JSON.stringify(feed),{mode:0o600});
    await save();
    const initial=await read();
    const correct=async()=>{
      const wrong=evidence.find(e=>e.event_id==='delivery-16');
      evidence.push({...receipt('corrected-16',-100,{...wrong.claim,correct:true}),supersedes:wrong.event_id});
      await save();
    };
    // A corrected field gives the Changes view a concrete before and after.
    const originalClaim=evidence.find(e=>e.event_id==='total-A-017');
    evidence.push({...receipt('verified-A-017',-80,{...originalClaim.claim,value:'108.00',basis:'user_confirmation'}),supersedes:originalClaim.event_id});
    await save();
    archive=new Archive(join(demo.root,'display','display.sqlite3'));
    workbench=new Workbench(binary,demo.project,demo.config,archive,true);
    await workbench.runtime.discover();
    await workbench.switch(null);
    app=application(workbench);
    const address=await app.listen({host:'127.0.0.1',port});
    return {address,close,command,read,requests:()=>requests,initial,correct,source,project:demo.project,config:demo.config};
  }catch(error){await close();throw error;}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const server=await office(process.env.ECHIDNA_BIN||'echidna',Number(process.argv[2]||0));
  console.log('Echidna Web: '+server.address+'/capabilities');
  console.log('Synthetic local checks. No cloud traffic.');
  console.log('Press Ctrl+C to close and remove the temporary project.');
  const stop=()=>void server.close();
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
}
