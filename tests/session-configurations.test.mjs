import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,stat,writeFile} from 'node:fs/promises';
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
