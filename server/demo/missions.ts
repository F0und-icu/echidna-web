import type {DemoEvent,DemoRequest} from './responses.js';
import {withoutModelContext} from '../settings/model-context.js';

// Deterministic offline provider responses. The resulting CLI tools and control
// commands really execute; these scripts do not represent autonomous model judgment.
export function missionEvents(wire:DemoRequest,number:number):DemoEvent[]|null {
  if(!wire.tools?.length)return null;
  const relevant=wire.input.findLast(item=>item.type==='function_call_output'||(item.role==='user'&&item.content?.some(part=>
    /Echidna (?:mission|work) assignment\n|\[Echidna host event/.test(part.text??''))));
  const source=relevant?.content?.map(p=>withoutModelContext(p.text??'')).join('\n')??'';
  const hasMission=wire.input.some(item=>item.content?.some(part=>/Echidna (?:mission|work) assignment\n/.test(part.text??'')));
  if(!hasMission)return null;
  const finish:DemoEvent={type:'response.completed',response:{id:'mission-demo-'+number,usage:{input_tokens:820,output_tokens:45,input_tokens_details:{cached_tokens:400}}}};
  if(relevant?.type==='function_call_output')return [{type:'response.output_text.delta',delta:'The offline command finished. The task map shows the recorded outcome.'},finish];
  const setup=`const fs=require('node:fs'),cp=require('node:child_process'),path=require('node:path');
const context=JSON.parse(fs.readFileSync('command-context.json','utf8'));
function control(action){fs.writeFileSync('demo-command.json',JSON.stringify({operation_id:require('node:crypto').randomUUID(),...action}));
return JSON.parse(cp.execFileSync(context.argv[0],[...context.argv.slice(1),'command','--file',path.resolve('demo-command.json')],{encoding:'utf8'}));}
function board(){return JSON.parse(cp.execFileSync(context.argv[0],[...context.argv.slice(1),'status'],{encoding:'utf8'}));}
`;
  let script:string;
  if(source.includes('Echidna mission assignment\n')) {
    const {mission}=JSON.parse(source.slice(source.indexOf('Echidna mission assignment\n')+'Echidna mission assignment\n'.length)) as {mission:{id:string}};
    script=setup+`const current=board();
for(const [id,name,purpose] of [['demo-researcher','Research specialist','Gather and write the offline sample evidence.'],['demo-reviewer','Verification specialist','Independently inspect the sample artifact.']]) {
if(!current.workers.some(w=>w.id===id))control({action:'worker.create',id,name,purpose,persona:'Be precise and distinguish offline examples from real model evidence.',methods:'Read assigned inputs, produce or independently inspect the labeled sample, verify it and submit the report.'});}
const first=control({action:'task.create',mission:${JSON.stringify(mission.id)},worker:'demo-researcher',title:'Prepare the evidence note',objective:'Write the clearly labeled offline sample artifact.',
inputs:[],acceptance:['The sample artifact exists'],dependencies:[],resources:[]});
const second=control({action:'task.create',mission:${JSON.stringify(mission.id)},worker:'demo-reviewer',title:'Verify the evidence note',objective:'Read the first accepted artifact and record the offline verification.',
inputs:[first.id],acceptance:['The prior artifact was read and matched'],dependencies:[first.id],resources:[]});
control({action:'task.dispatch',item:first.id});control({action:'task.dispatch',item:second.id});console.log('Two offline work items dispatched.');`;
  } else if(source.includes('Echidna work assignment\n')) {
    const {attempt,task}=JSON.parse(source.slice(source.indexOf('Echidna work assignment\n')+'Echidna work assignment\n'.length)) as
      {attempt:string;task:{acceptance:string[];dependencies:string[]}};
    script=setup+`const current=board();
for(const dependency of ${JSON.stringify(task.dependencies)}) {
const previous=current.attempts.findLast(a=>a.item===dependency&&a.state==='accepted');
const report=current.reports.find(r=>r.id===previous.report);
for(const artifact of report.artifacts)if(!fs.readFileSync(artifact.path,'utf8').includes('OFFLINE SAMPLE'))throw Error('Sample artifact mismatch');}
const artifact=path.resolve(${JSON.stringify('result-'+attempt+'.md')});fs.writeFileSync(artifact,'# OFFLINE SAMPLE\\n\\nThe local command and native Session path executed successfully.\\n');
console.log(control({action:'report.submit',attempt:${JSON.stringify(attempt)},summary:'Created and checked the offline sample artifact.',artifacts:[artifact],limitations:['Synthetic provider responses; not a live model evaluation.'],
checks:${JSON.stringify(task.acceptance)}.map(criterion=>({criterion,result:'passed',evidence:[artifact]}))}));`;
  } else if(source.includes('[Echidna host event')) {
    script=setup+`let current=board();const mission=current.missions.find(m=>m.state==='active');if(!mission)process.exit(0);
for(const report of current.reports.filter(r=>r.decision==='pending')){
const attempt=current.attempts.find(a=>a.id===report.attempt);if(!attempt.ended)continue;
for(const artifact of report.artifacts)if(!fs.readFileSync(artifact.path,'utf8').includes('OFFLINE SAMPLE'))throw Error('Artifact mismatch');
control({action:'report.review',report:report.id,decision:'accepted',review:'Read and matched the actual offline sample artifact. This demonstrates the control path only.'});}
current=board();const items=current.items.filter(i=>i.mission===mission.id);
if(items.length&&items.every(i=>i.state==='accepted')){
const reports=current.reports.filter(r=>r.decision==='accepted'&&items.some(i=>current.attempts.find(a=>a.id===r.attempt).item===i.id)).map(r=>r.id);
const source=current.reports.find(r=>r.id===reports[0]),owner=current.attempts.find(a=>a.id===source.attempt).worker;
if(!current.lessons.some(l=>l.report===source.id))control({action:'lesson.record',worker:owner,report:source.id,
lesson:'Verify the actual artifact before accepting the report.',applies_to:'Artifact-based offline checks.',counterexample:'A passing fixture does not establish live model judgment.'});
control({action:'mission.finish',mission:mission.id,report:'Offline demonstration complete: two native worker Sessions produced and verified sample artifacts. User-specific goal quality was not evaluated.',
verification:mission.acceptance.map(criterion=>({criterion,reports}))});}console.log('Reviewed available reports.');`;
  } else return [{type:'response.output_text.delta',delta:'Offline mission activity is available in the command map.'},finish];
  return [{type:'response.output_item.done',item:{type:'function_call',call_id:'mission-demo-command-'+number,name:'run_command',
    arguments:JSON.stringify({argv:[process.execPath,'-e',script]})}},finish];
}
