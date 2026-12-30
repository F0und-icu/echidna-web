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
    assert.match(text,/Cover six dimensions/);
    assert.match(text,/one request does not establish a permanent specialty, interest or user preference/);
    assert.match(text,/agent check validates the definition contract, not the usefulness of its prose/);
    assert.match(text,/not an instruction to rewrite every turn/);
    assert.match(text,/Workers include this proposal and evidence in their report for commander review/);
    assert.ok(!text.includes(source),'reference prose stays out of ordinary host prompts');
    assert.doesNotMatch(text,/You are (?:John Ousterhout|Richard Feynman|Richard Hamming|Dieter Rams|Don Norman|Paul Graham)/);
  }
});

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
  assert.match(text,/Do not enable RSI, stage proposals or reset a source lineage/);
  assert.match(text,/Notes are not automatically all loaded/);
  assert.match(text,/Preserve the bound Agent ID, Memory scope, Research enablement and initial domain\/phase selections/);
  assert.match(text,/keep RSI disabled for a compatible same-Session reload/);
  assert.match(text,/An export is not an active definition or enabled RSI/);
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
  const preview=render({...source,session:null,research:null,memory:null}),previewData=data(preview);
  assert.equal(previewData.agent.session,null);
  assert.equal(previewData.agent.research,null);
  assert.equal(previewData.agent.memory,null);
  assert.equal(previewData.authoring.rsi.enabled,true);
  assert.match(preview,/configured source preview; no active Session binding is confirmed/);
  assert.match(preview,/Source RSI settings do not establish enabled runtime capabilities/);
  assert.doesNotMatch(preview,/Agent navigation below reports the native Session binding/);
  rmSync(manifest);
  assert.match(data(render(source)).authoring.unavailable,/ENOENT/);
  writeFileSync(manifest,'broken = [');
  assert.ok(data(render(source)).authoring.unavailable);
});

test('operating guide distinguishes Chat, commander and child instruction ownership',()=>{
  const chat=render(),commander=render(binding,'commander'),worker=render(binding,'worker');
  assert.match(chat,/The user owns this Chat identity/);
  assert.doesNotMatch(chat,/worker.guidance.read|You manage child identities/);
  assert.match(commander,/worker.guidance.read/);
  assert.match(commander,/worker.send with text "\/agent reload"/);
  assert.match(commander,/inspect its actual reply/);
  assert.match(commander,/The user owns your mission identity/);
  for(const text of [chat,commander]) {
    assert.match(text,/Within the user's permissions, act on supported improvements/);
    assert.doesNotMatch(text,/has authorized proactive improvement/);
    assert.match(text,/without waiting for a separate request each time/);
    assert.doesNotMatch(text,/edit them only when explicitly asked|When asked to revise instructions/);
  }
  assert.match(worker,/The commander manages your source instructions/);
  assert.match(worker,/let the commander edit and reload source files/);
  assert.match(worker,/Do not stage RSI proposals for this workflow/);
  assert.match(worker,/Do not enable RSI or change its policy yourself/);
  assert.doesNotMatch(worker,/worker.guidance.read|You manage child identities/);
  assert.equal(data(render({id:null,session:null,source:null,research:null,memory:null})).agent.source,null);
});

test('self reload guide uses the live Chat endpoint or commander queue without waiting on its own turn',()=>{
  const reload={url:'http://127.0.0.1:8765/api/agent/reload',session:binding.session};
  const chat=agentContext(binding,'/bin/echidna','/project','/configuration.toml','chat',reload);
  assert.deepEqual(data(chat).reload,reload);
  assert.match(chat,/endpoint returns immediately/);
  assert.match(chat,/queued or applying is not applied/);
  assert.match(chat,/never poll or wait for your own turn to finish/);
  assert.match(chat,/forbids network requests.*including localhost/);
  assert.match(chat,/supplied reload.status and reload.message.*without a status request/);
  assert.doesNotMatch(chat,/GET the same URL/);
  assert.match(chat,/absolute agent\.toml path/);
  assert.match(chat,/Keep native RSI disabled/);
  assert.match(render(),/No active workbench reload endpoint/);
  const commander=agentContext(binding,'/bin/echidna','/project','/configuration.toml','commander',reload);
  assert.equal(data(commander).reload,null);
  assert.match(commander,/worker="commander" and the exact text "\/agent reload"/);
  assert.match(commander,/inbox sent state only means input was written/);
  const worker=agentContext(binding,'/bin/echidna','/project','/configuration.toml','worker',reload);
  assert.equal(data(worker).reload,null);
  assert.match(worker,/Do not use another Session reload endpoint/);
});

test('current commander guide grants scoped child reclamation without granting it to Chat or workers',()=>{
  const commander=render(binding,'commander');
  assert.match(commander,/when your plan no longer needs them, without a separate request for each operation/);
  assert.match(commander,/Read current control help via command-context\.json/);
  assert.match(commander,/worker\.close with worker and reason/);
  assert.match(commander,/preserving its identity, Session, memory, configuration and history/);
  assert.match(commander,/session\.delete also requires confirm equal to the exact Session ID/);
  assert.match(commander,/cannot target your own main Session/);
  assert.match(commander,/User\/operator messages and sent or unknown delivery cannot be cancelled/);
  assert.match(commander,/including stale automated notifications addressed to yourself/);
  assert.match(commander,/do not cancel unsatisfied work merely to unlock cleanup/);
  assert.match(commander,/Messages do not expire automatically/);
  assert.match(commander,/native controls .*run first, then user\/operator messages, continuations, missing-report notices and other host\/agent messages/);
  assert.match(commander,/Each class keeps FIFO order/);
  assert.match(commander,/never interrupts an input already sent or a running turn, reorders durable history, or replays delivered input/);
  assert.match(commander,/Native validates typed Research\/evolution references/);
  assert.match(commander,/unrelated history remains and does not block deletion/);
  assert.match(commander,/explicitly retry session.delete to finish cleanup/);
  assert.match(commander,/worker\.send \/exit is not closure/);
  assert.match(commander,/background Job\/PTY work/);
  assert.match(commander,/Never use reclamation to clear a failed update/);
  assert.match(commander,/Archiving historical Sessions leaves the current process running/);
  for(const role of ['chat','worker']) {
    assert.doesNotMatch(render(binding,role),/## Reclaim child Sessions|worker\.close|session\.delete|message\.cancel/);
  }
  assert.deepEqual(data(commander).agent,binding,'current bindings need no persona or Session replacement');
});

test('current graph guidance reaches retained mission identities without changing Chat ownership',()=>{
  const commander=render(binding,'commander'),worker=render(binding,'worker');
  assert.match(commander,/task.create with workers.*task.publish with items/);
  assert.match(commander,/Acceptance unlocks published dependents automatically/);
  assert.match(commander,/inspect the cited evidence and call report_review immediately/);
  assert.match(commander,/inspect --summary --worker ID --session ID.*Never poll or send input to a child handle/);
  assert.match(commander,/inspect --worker ID --session ID.*context_read cannot open another Session/);
  assert.match(commander,/Your own model and effort remain user-owned/);
  assert.match(commander,/direct question dependencies.*decision .*accepted direct question report IDs/);
  assert.match(commander,/testable questions.*task_advance.*reports, reason and either tasks or stop.*reframe=true.*until verified/);
  for(const role of ['chat','commander','worker'])
    assert.match(render(binding,role),/explicit user goals, permissions and formal acceptance criteria.*different explanation/);
  assert.match(worker,/distinguish it.*summary.*commander/);
  for(const role of ['chat','worker'])assert.doesNotMatch(render(binding,role),/task[._]advance/);
  assert.match(commander,/awaiting_report via worker.send with worker, attempt and text/);
  assert.match(worker,/\[excluded\].*task.block.*end in plain text without report_submit/);
  assert.match(worker,/Only claimed:true grants the returned task and attempt/);
  assert.match(worker,/first tool call is task_claim with no arguments/);
  assert.match(worker,/write_file and apply_patch take paths relative to your worker Project/);
  assert.match(worker,/run_command with the exact assigned absolute path under sourceProject/);
  assert.match(worker,/report_submit with the exact attempt as a standalone call\. Success closes the turn/);
  assert.doesNotMatch(worker,/then graph --mission|Call task\.claim/);
  assert.match(worker,/Claim at most one node in this wake turn/);
  assert.match(worker,/claimed:false briefly state the reason and stop without executing or polling/);
  assert.match(worker,/Saved methods may predate this interface/);
  assert.doesNotMatch(render(binding,'chat'),/task.claim|task.publish|report_submit|report_review|## Coordinate through/);
  assert.deepEqual(data(worker).agent,binding,'graph guidance retains the bound identity and memory');
});

test('mission handoffs preserve user constraints and choose one notification path',()=>{
  const commander=render(binding,'commander'),worker=render(binding,'worker');
  assert.match(commander,/Carry applicable user constraints into each task.*read-only inputs, writable outputs and scratch paths/);
  for(const guide of [commander,worker]) {
    assert.match(guide,/control JSON beside command-context\.json.*JSON encoder for multiline values/);
    assert.match(guide,/inspect_project covers only your execution Project.*absolute path.*run_command for SHA-256/);
    assert.match(guide,/extract the relevant fields locally/);
  }
  assert.match(worker,/task\.block.*without a separate worker\.send/);
  assert.match(worker,/worker\.send promptly.*active or queued work.*routine findings once via report_submit/);
  assert.doesNotMatch(render(),/control JSON beside|worker\.send promptly|Carry applicable user constraints/);
});

test('proactive improvement retains evidence, task and model boundaries without mandatory reflection',()=>{
  for(const role of ['chat','commander','worker']) {
    const text=render(binding,role);
    assert.match(text,/User restrictions take precedence over initialization, self-improvement and memory writes/);
    assert.match(text,/linked terminal shares launch resources.*existing interpreter/);
    assert.match(text,/input_pty.*wait_ms.*next_offset.*Never resend/);
    assert.match(text,/language of the user’s request/);
    assert.match(text,/Diagnose actual failed approaches, operator corrections and demonstrated reusable methods/);
    assert.match(text,/With no supported durable improvement, choose no_change/);
    assert.match(text,/Do not force a reflection, rewrite or memory entry every turn/);
    assert.match(text,/Store durable facts, preferences and sourced lessons in scoped memory/);
    assert.match(text,/Work remains the assigned task contract/);
    assert.match(text,/Preserve your stable identity, assigned goals, work and acceptance criteria, model\/provider choices, reasoning effort and fixed rules/);
    assert.match(text,/A proposed improvement is not proof of greater ability/);
  }
});

test('source updates keep RSI disabled and do not pretend older durable bindings were migrated',()=>{
  for(const role of ['chat','commander','worker']) {
    const text=render(binding,role);
    assert.match(text,/Do not enable RSI, stage proposals or reset a source lineage/);
    assert.match(text,/changing source configuration or this guide does not disable that binding/);
    assert.match(text,/switching RSI off requires a new Session/);
    assert.doesNotMatch(text,/you may stage proposals|follow the native runtime-provided pending_path/);
    assert.match(text,/For an RSI-disabled external definition, Chat and commander may proactively save/);
    assert.match(text,/Source edits are not active until a successful compatible reload; they do not enable RSI/);
    assert.match(text,/RSI enablement\/improvement.*new Session/);
    assert.match(text,/Do not switch the current task to a new Session merely to enable improvement/);
  }
});

test('mission templates use source updates without retaining instructions to stage RSI proposals',()=>{
  for(const name of ['commander','worker','capability']) {
    const text=readFileSync(new URL('../assets/mission/'+name+'.md',import.meta.url),'utf8');
    assert.doesNotMatch(text,/native file or RSI proposal path|use its proposal protocol|Follow its actual pending_path|you may stage proposals/);
    assert.match(text,/requires a new Session/);
  }
});
