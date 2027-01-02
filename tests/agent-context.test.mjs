import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {agentContext} from '../dist/server/settings/agent-context.js';

const binding={id:'research',session:'session-one',source:{kind:'builtin',template:'research'},research:true,memory:'project'};
const render=(value=binding,role='chat')=>agentContext(value,'/bin/echidna','/project','/configuration.toml',role);
const data=text=>JSON.parse(text.slice(text.lastIndexOf('\n')+1));

test('persona authoring guidance exposes a packaged on-demand reference without injecting expert identities',()=>{
  const reference=fileURLToPath(new URL('../assets/guidance/expert-methods.md',import.meta.url));
  const source=readFileSync(reference,'utf8');
  assert.equal((source.match(/^## /gm)??[]).length,7,'six sourced domains plus combination guidance');
  assert.equal((source.match(/^Source: \[/gm)??[]).length,6);
  for(const role of ['chat','commander','worker']) {
    const text=render(binding,role);
    assert.equal(data(text).persona_reference,reference,'the compiled server resolves the packaged asset, not the execution project');
    if(role==='worker')assert.doesNotMatch(text,/When authoring a persona/);
    else assert.match(text,/When authoring a persona, cover six dimensions/);
    assert.ok(!text.includes(source),'reference prose stays out of ordinary host prompts');
    assert.doesNotMatch(text,/You are (?:John Ousterhout|Richard Feynman|Richard Hamming|Dieter Rams|Don Norman|Paul Graham)/);
  }
});

test('builtin operating guide explains export and same-Session reload without inventing source files',()=>{
  const text=render(),result=data(text);
  assert.equal(result.authoring,null);
  assert.equal(result.commands,null);
  assert.deepEqual(result.native_argv,['/bin/echidna','--config','/configuration.toml']);
  assert.match(text,/builtin definition is compiled into the executable/);
  assert.equal(result.export_template,'builtin-research');
  assert.equal(data(render({...binding,source:{kind:'builtin',template:'technical_writing'}})).export_template,'technical-writing');
  assert.match(text,/Slash commands are input to the existing Session/);
  assert.match(text,/do not apply changes to this running Session/);
  assert.match(text,/agent init .*--from <export_template>/);
  assert.match(text,/Validate the exported definition/);
  assert.match(text,/Select a research domain with \/domain/);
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
  assert.match(text,/Source edits and validation do not apply changes/);
  assert.doesNotMatch(text,/agent init|<export_template>/);
  const preview=render({...source,session:null,research:null,memory:null}),previewData=data(preview);
  assert.equal(previewData.agent.session,null);
  assert.equal(previewData.agent.research,null);
  assert.equal(previewData.agent.memory,null);
  assert.equal(previewData.authoring.rsi.enabled,true);
  assert.match(preview,/configured source preview; no active Session binding is confirmed/);
  assert.doesNotMatch(preview,/Select a research domain/);
  assert.doesNotMatch(preview,/Agent navigation below reports the native Session binding/);
  rmSync(manifest);
  assert.match(data(render(source)).authoring.unavailable,/ENOENT/);
  writeFileSync(manifest,'broken = [');
  assert.ok(data(render(source)).authoring.unavailable);
});

test('current role and binding determine the operating instructions',()=>{
  const chat=render(),commander=render(binding,'commander'),worker=render(binding,'worker');
  assert.match(chat,/The user owns this Chat identity/);
  assert.match(commander,/The user owns your mission identity.*You manage child identities/);
  assert.match(worker,/The commander manages your source instructions/);
  for(const text of [chat,worker])assert.doesNotMatch(text,/worker\.guidance source|worker\.close releases/);
  assert.match(commander,/owner settles its background jobs, worker\.close/);
  assert.match(commander,/Review the cited evidence against the criterion/);
  assert.match(commander,/independent checks/);
  assert.match(worker,/graph wake, call task_claim first.*Only claimed:true/);
  assert.match(worker,/explicit assignment or continuation already has an attempt/);
  assert.match(worker,/When blocked, use task_block once/);
  assert.match(worker,/ptyEvidenceArgv.*final status.*closed log/);
  assert.match(worker,/relative to your worker Project/);
  assert.doesNotMatch(chat,/task_claim|report_submit|report_review/);
  assert.doesNotMatch(worker,/agent init|exported definition/);
  assert.equal(data(render({id:null,session:null,source:null,research:null,memory:null})).agent.source,null);
});

test('reload instructions use the current role and observed endpoint',()=>{
  const reload={url:'http://127.0.0.1:8765/api/agent/reload',session:binding.session};
  const guide=role=>agentContext(binding,'/bin/echidna','/project','/configuration.toml',role,reload);
  const chat=guide('chat');
  assert.deepEqual(data(chat).reload,reload);
  assert.match(chat,/forbids network requests.*including localhost/);
  assert.match(chat,/queued or applying is not applied/);
  assert.match(chat,/reload.status and reload.message at the next input/);
  assert.match(chat,/manifest path/);
  assert.match(render(),/No active workbench reload endpoint/);
  assert.equal(data(guide('commander')).reload,null);
  assert.match(guide('commander'),/worker.send with the exact text "\/agent reload"/);
  assert.equal(data(guide('worker')).reload,null);
  assert.match(guide('worker'),/commander queues reloads/);
});

test('generated personas leave tool contracts and conditional workflows to their owners',()=>{
  for(const role of ['commander','worker']) {
    const assets=['work',role,'operations'].map(name=>readFileSync(new URL('../assets/mission/'+name+'.md',import.meta.url),'utf8'));
    const guide=render({...binding,research:false,source:null},role);
    const prompt=[...assets,guide].join('\n');
    assert.doesNotMatch(prompt,/\/phase|\/domain|agent init|<export_template>|reopen_condition|tasks=null|stop=null|session:<|Do not force reflection|Do not manufacture/);
    assert.equal((prompt.match(/RSI binding/g)??[]).length,1);
    assert.match(prompt,/User restrictions take precedence/);
    assert.match(prompt,/language of the user’s request/);
    const headings=prompt.match(/^#{1,3} .+$/gm);
    assert.equal(new Set(headings).size,headings.length);
    assert.ok(Buffer.byteLength(prompt)<9000,'the role instructions and guide fit in the compact envelope');
  }
});
