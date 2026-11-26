import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,realpath,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import test from 'node:test';
import {parse} from 'smol-toml';
import {Archive} from '../dist/server/storage/archive.js';
import {SessionConfigurations} from '../dist/server/storage/session-configurations.js';
import {Workbench} from '../dist/server/workbench.js';

async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'echidna-session-config-')),source=join(root,'profile.toml');
  t.after(()=>rm(root,{recursive:true,force:true}));
  return {root,source,configurations:new SessionConfigurations(root,source,process.execPath,root)};
}

test('running snapshots preserve providers, large integers, relative paths and bound model selections',async t=>{
  const {root,source,configurations}=await fixture(t);
  const bytes=Buffer.from([
    'active_agent_profile="operator"','agent_definition="../persona/agent.toml"','exact=9223372036854775807',
    '[prompts]','project_file="fixture/prompt.md"','personal_file="/absolute.md"',
    '[mcp_servers.local]','command="./relative/tool"','args=["./from-cwd"]',
    '[mcp_servers.search]','command="node"','cwd="relative"',
    '[agent_profiles.operator]','primary="p"','vision="v"','vision_mode="secondary_tool"',
    '[providers.p]','model="text-v1"','base_url="https://example.invalid"','api_key="FAKE-API-KEY"','capability_mapping="text"',
    '[providers.v]','model="vision-v1"','codex_subscription={account="fixture",auth_store="/unused"}',
    '[capability_mappings.text]','reasoning_effort="high"','image_input=false',
  ].join('\n'));
  await writeFile(source,bytes);
  const running=configurations.prepare(configurations.snapshot(null));t.after(running.close);
  assert.deepEqual([...running.selections],[['primary',{model:'text-v1',effort:'high'}],['vision',{model:'vision-v1',effort:null}]]);
  assert.deepEqual(running.vision,{mode:'secondary_tool',route:'secondary_tool',model:'vision-v1'});
  const original=parse(bytes.toString(),{integersAsBigInt:'asNeeded'}),cfg=parse(await readFile(running.config,'utf8'),{integersAsBigInt:'asNeeded'});
  assert.equal(cfg.exact,9223372036854775807n);assert.deepEqual(cfg.providers,original.providers);
  assert.equal(cfg.agent_definition,root+'/../persona/agent.toml');
  assert.deepEqual({...cfg.prompts},{project_file:root+'/fixture/prompt.md',personal_file:'/absolute.md'});
  assert.deepEqual({...cfg.mcp_servers.local},{command:root+'/relative/tool',cwd:root,args:['./from-cwd']});
  assert.deepEqual({...cfg.mcp_servers.search},{command:'node',cwd:root+'/relative'});
  assert.equal((await stat(running.config)).mode&0o777,0o600);assert.equal((await stat(dirname(running.config))).mode&0o777,0o700);
  const snapshot=configurations.snapshot(null);configurations.bind('session',snapshot);
  await writeFile(source,bytes.toString().replace('text-v1','text-v2'));
  assert.deepEqual(configurations.snapshot('session').bytes,bytes);
  const newer=configurations.prepare(configurations.snapshot(null));t.after(newer.close);
  assert.equal(newer.selections.get('primary').model,'text-v2');assert.equal(running.selections.get('primary').model,'text-v1');
  running.close();await assert.rejects(stat(dirname(running.config)),{code:'ENOENT'});
  assert.equal((await readFile(source,'utf8')).includes('text-v2'),true);
});

test('snapshot and startup parsing errors do not expose configuration source or credentials',async t=>{
  const {root,source,configurations}=await fixture(t),archive=new Archive(join(root,'display.sqlite3'));
  t.after(()=>archive.close());
  for(const [bytes,expected] of [[Buffer.from('api_key="FAKE-API-KEY" extra tokens here\n'),/at line \d+, column \d+\.$/],
    [Buffer.concat([Buffer.from('api_key="FAKE-API-KEY'),Buffer.from([0xff])]),/configuration\.$/]]){
    await writeFile(source,bytes);const safe=error=>{assert.match(error.message,expected);assert.doesNotMatch(error.stack,/FAKE-API-KEY|api_key|extra tokens/);return true;};
    assert.throws(()=>configurations.prepare(configurations.snapshot(null)),safe);
    assert.throws(()=>new Workbench(process.execPath,root,source,archive),safe);
  }
  await writeFile(source,'runtime="FAKE-API-KEY"');
  assert.throws(()=>new Workbench(process.execPath,root,source,archive),{message:'Expected a runtime configuration table.'});
});

test('reopened configuration selection edits the archived Session and preserves its original path base',async t=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'echidna-selected-config-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const startupDirectory=join(root,'startup'),origin=join(root,'original-profile'),archiveDirectory=join(root,'display'),project=join(root,'project');
  await Promise.all([startupDirectory,origin,project].map(path=>mkdir(path)));
  const source=join(startupDirectory,'profile.toml'),binary=join(root,'doctor.cjs'),observed=join(root,'doctor-observation.json');
  await writeFile(binary,'#!'+process.execPath+'\n'+[
    "const fs=require('node:fs');",
    "if(process.argv[2]!=='--config'||process.argv[4]!=='doctor')process.exit(2);",
    'fs.writeFileSync('+JSON.stringify(observed)+',JSON.stringify({cwd:process.cwd(),text:fs.readFileSync(process.argv[3],"utf8")}));',
  ].join('\n'),{mode:0o700});
  const bytes=Buffer.from([
    'active_agent_profile="operator"','[prompts]','project_file="guidance/project.md"',
    '[agent_profiles.operator]','primary="primary"',
    '[providers.primary]','model="archived-current"','base_url="https://example.invalid"','api_key="FAKE-API-KEY"','capability_mapping="text"',
    '[capability_mappings.text]','reasoning_effort="high"',
  ].join('\n'));
  await writeFile(source,bytes);
  const first=new SessionConfigurations(archiveDirectory,source,binary,project);
  const currentFile=first.bind('current',{bytes,origin,archived:false});
  const historyBytes=Buffer.from(bytes.toString().replace('archived-current','archived-history'));
  const historyFile=first.bind('history',{bytes:historyBytes,origin,archived:false});
  const changedStartup=bytes.toString().replace('archived-current','startup-changed');
  await writeFile(source,changedStartup);

  const reopened=new SessionConfigurations(archiveDirectory,source,binary,project),selected=reopened.selected('current');
  assert.equal(selected.archived,true);
  assert.equal(selected.file.info().path,currentFile.info().path);
  assert.equal(selected.file.origin,origin);
  assert.notEqual(selected.file.origin,dirname(selected.file.info().path));
  const before=selected.file.read();
  assert.equal(before.text,bytes.toString());
  assert.equal(before.revision,currentFile.read().revision);
  const edited=before.text.replace('archived-current','operator-edited').replace('reasoning_effort="high"','reasoning_effort="xhigh"');
  const saved=await selected.file.save(edited,before.revision);
  assert.notEqual(saved.revision,before.revision);
  assert.equal(saved.path,currentFile.info().path);
  assert.equal(await readFile(saved.path,'utf8'),edited);
  await assert.rejects(selected.file.save(edited.replace('operator-edited','stale-edit'),before.revision),/Configuration changed on disk/);
  assert.equal(await readFile(saved.path,'utf8'),edited,'a stale edit cannot replace the selected Session configuration');

  const observation=JSON.parse(await readFile(observed,'utf8')),validated=parse(observation.text);
  assert.equal(observation.cwd,project);
  assert.equal(validated.providers.primary.model,'operator-edited');
  assert.equal(validated.prompts.project_file,join(origin,'guidance/project.md'),'doctor resolves against the saved origin');
  const snapshot=reopened.snapshot('current');
  assert.equal(snapshot.archived,true);assert.equal(snapshot.origin,origin);assert.equal(snapshot.bytes.toString(),edited);
  const running=reopened.prepare(snapshot);t.after(running.close);
  assert.deepEqual(running.selections.get('primary'),{model:'operator-edited',effort:'xhigh'});
  assert.equal(parse(await readFile(running.config,'utf8')).prompts.project_file,join(origin,'guidance/project.md'));
  assert.deepEqual(await readFile(historyFile.info().path),historyBytes,'editing the current Session preserves historical configuration bytes');
  assert.deepEqual(reopened.snapshot('history').bytes,historyBytes);
  const startup=reopened.selected(null);
  assert.equal(startup.archived,false);assert.equal(startup.file.info().path,source);assert.equal(startup.file.origin,startupDirectory);
  assert.equal(startup.file.read().text,changedStartup);assert.equal(await readFile(source,'utf8'),changedStartup);
});
