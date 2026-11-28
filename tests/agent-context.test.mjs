import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {agentContext} from '../dist/server/settings/agent-context.js';

const binding={id:'research',session:'session-one',source:{kind:'builtin',template:'research'},research:true,memory:'project'};
const render=(value=binding,role='chat')=>agentContext(value,'/bin/echidna','/project','/configuration.toml',role);
const data=text=>JSON.parse(text.slice(text.lastIndexOf('\n')+1));

test('builtin operating guide explains export and same-Session reload without inventing source files',()=>{
  const text=render(),result=data(text);
  assert.equal(result.authoring,null);
  assert.equal(result.commands,null);
  assert.deepEqual(result.native_argv,['/bin/echidna','--config','/configuration.toml']);
  assert.match(text,/compiled into the executable and has no editable/);
  assert.equal(result.export_template,'builtin-research');
  assert.equal(data(render({...binding,source:{kind:'builtin',template:'technical_writing'}})).export_template,'technical-writing');
  assert.match(text,/Slash commands are input to the existing Session/);
  assert.match(text,/do not apply changes to this running Session/);
  assert.match(text,/pending_path/);
  assert.match(text,/Notes are not automatically all loaded/);
});

test('external guide uses declared absolute authoring paths and surfaces lost sources without stopping a durable Session',t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'echidna-agent-context-')));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const manifest=join(root,'author.toml');
  writeFileSync(manifest,`schema_version=1
id="specialist"
name="Specialist"
[instructions]
persona_file="identity/role.md"
work_file="contract.md"
method_files=["process/second.md","process/first.md"]
[research]
domain="web"
phase="verification"
[research.domain_prompt_files]
web="domains/web-review.md"
[research.phase_prompt_files]
verification="phases/check.md"
[rsi]
persona=true
methods=true
fixed_rules_file="fixed.md"
`);
  const source={...binding,id:'specialist',source:{kind:'local',manifest_path:manifest}},text=render(source),result=data(text);
  assert.deepEqual(result.authoring.documents.map(doc=>[doc.group,doc.path]),[
    ['persona',join(root,'identity/role.md')],['work',join(root,'contract.md')],
    ['methods',join(root,'process/second.md')],['methods',join(root,'process/first.md')],
    ['domains',join(root,'domains/web-review.md')],['phases',join(root,'phases/check.md')],['rules',join(root,'fixed.md')],
  ]);
  assert.deepEqual(result.commands.check,['/bin/echidna','--config','/configuration.toml','agent','check',manifest]);
  assert.equal(result.authoring.rsi.enabled,true);
  assert.match(text,/not proof of the currently loaded prompt/);
  assert.match(text,/accepted persona\/method revisions may live in evolution storage/);
  rmSync(manifest);
  assert.match(data(render(source)).authoring.unavailable,/ENOENT/);
  writeFileSync(manifest,'broken = [');
  assert.ok(data(render(source)).authoring.unavailable);
});

test('operating guide distinguishes Chat, commander and child instruction ownership',()=>{
  const chat=render(),commander=render(binding,'commander'),worker=render(binding,'worker');
  assert.match(chat,/The user manages this Chat identity/);
  assert.doesNotMatch(chat,/worker.guidance.read|You manage child identities/);
  assert.match(commander,/worker.guidance.read/);
  assert.match(commander,/worker.send with text "\/agent reload"/);
  assert.match(commander,/inspect its actual reply/);
  assert.match(commander,/The user manages your own source instructions/);
  assert.match(worker,/The commander manages your source instructions/);
  assert.doesNotMatch(worker,/worker.guidance.read|You manage child identities/);
  assert.equal(data(render({id:null,session:null,source:null,research:null,memory:null})).agent.source,null);
});
