import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {providerModels} from '../dist/server/cli/model-catalog.js';
import {ConfigurationFile} from '../dist/server/storage/configuration.js';
import {Archive} from '../dist/server/storage/archive.js';
import {Workbench} from '../dist/server/workbench.js';

test('model directories share in-flight reads, expire and refresh without caching failures or crossing configuration boundaries',async t=>{
  const root=await mkdtemp(join(tmpdir(),'echidna-catalog-cache-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const config=join(root,'provider.toml'),cli=join(root,'catalog-cli'),mode=join(root,'mode'),calls=join(root,'calls');
  const initial='[providers.primary]\napi_key="fake-only"\nmodel="fixture"\n[providers.other]\napi_key="other-fake"\n';
  await writeFile(config,initial);await writeFile(mode,'first');await writeFile(calls,'');
  const script=`#!${process.execPath}
import {appendFileSync,readFileSync} from 'node:fs';
appendFileSync(${JSON.stringify(calls)},'call\\n');
const mode=readFileSync(${JSON.stringify(mode)},'utf8');
if(mode==='parallel'){
  for(let i=0;i<100&&(readFileSync(${JSON.stringify(calls)},'utf8').match(/call/g)??[]).length<15;i++)await new Promise(resolve=>setTimeout(resolve,10));
  if((readFileSync(${JSON.stringify(calls)},'utf8').match(/call/g)??[]).length<15)process.exit(9);
}
if(mode==='error'){console.error('private-token-sentinel');process.exit(1);}
console.log(JSON.stringify(mode==='malformed'?[{slug:12}]:[{slug:mode,display_name:mode}]));
`;
  await writeFile(cli,script,{mode:0o700});
  const runtime={binary:cli,project:root},file=new ConfigurationFile(config,cli,root);
  const read=(refresh=false)=>providerModels(runtime,file,'primary',{refresh});
  const count=async()=>((await readFile(calls,'utf8')).match(/call/g)??[]).length;
  const initialReads=await Promise.all([read(),read(),read(true)]);
  assert.ok(initialReads.every(models=>models[0].slug==='first'));assert.equal(await count(),1,'one native call owns concurrent reads, including an explicit refresh');
  await writeFile(mode,'second');
  assert.equal((await read())[0].slug,'first');assert.equal(await count(),1,'completed catalogs remain cached');
  assert.equal((await read(true))[0].slug,'second');assert.equal(await count(),2,'explicit refresh reads current provider data');
  await writeFile(mode,'error');
  await assert.rejects(read(true),error=>/could not load/.test(error.message)&&!error.message.includes('private-token-sentinel'));
  await assert.rejects(read(),/could not load/);assert.equal(await count(),4,'failed refresh evicts prior success and never returns stale data');
  await writeFile(mode,'malformed');await assert.rejects(read(),/invalid model catalog/);
  await writeFile(mode,'third');assert.equal((await read())[0].slug,'third');assert.equal(await count(),6,'invalid responses are not cached');
  t.mock.timers.enable({apis:['Date'],now:Date.now()+5*60*1000+1});
  await writeFile(mode,'expired');assert.equal((await read())[0].slug,'expired');assert.equal(await count(),7,'successful entries expire after five minutes');
  t.mock.timers.reset();
  await writeFile(config,initial+'\n# changed configuration revision\n');
  await read();assert.equal(await count(),8);
  await providerModels(runtime,file,'other');assert.equal(await count(),9,'providers have independent catalogs');
  const project=join(root,'other-project');await mkdir(project);
  await providerModels({...runtime,project},file,'primary');assert.equal(await count(),10);
  const otherBinary=join(root,'other-cli');await writeFile(otherBinary,script,{mode:0o700});
  await providerModels({...runtime,binary:otherBinary},file,'primary');assert.equal(await count(),11);
  await providerModels(runtime,new ConfigurationFile(config,cli,root,project),'primary');assert.equal(await count(),12,'relative source origins do not share entries');
  const otherConfig=join(root,'other.toml');await writeFile(otherConfig,await readFile(config));
  await providerModels(runtime,new ConfigurationFile(otherConfig,cli,root),'primary');assert.equal(await count(),13,'different configuration authorities remain isolated');
  await assert.rejects(providerModels(runtime,file,'missing'),/Choose a saved provider/);assert.equal(await count(),13);
  const archive=new Archive(join(root,'display','display.sqlite3')),bench=new Workbench(cli,root,config,archive);
  t.after(()=>{bench.events.close();archive.close();});
  bench.runtime.session='catalog-session';
  await writeFile(mode,'parallel');
  const first=bench.models('catalog-session','primary',true),second=bench.models('catalog-session','other',true);
  await first;assert.equal(await count(),15,'independent connections are not serialized by the Session mutation queue');
  await second;
  assert.throws(()=>bench.models('stale-session','primary'),/active session changed/);
});
