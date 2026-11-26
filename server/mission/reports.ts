import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,realpath,stat,writeFile,rm} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import type {Attempt,Evidence,MissionData,Report} from '../../shared/mission.js';
import {BadRequest,Conflict} from '../errors.js';
import {member,object,strings,text} from './input.js';

export async function evidence(path:string) {
  if(!isAbsolute(path))throw new BadRequest('Report artifacts require absolute paths.');
  const canonical=await realpath(path);
  if(!(await stat(canonical)).isFile())throw new BadRequest('A report artifact must be a regular file.');
  const bytes=await readFile(canonical);
  return {path:canonical,hash:createHash('sha256').update(bytes).digest('hex'),bytes};
}
export async function submittedReport(data:MissionData,input:Record<string,unknown>,directory:string):Promise<Report> {
  const attempt=member(data.attempts,input.attempt,'attempt'),item=member(data.items,attempt.item,'task');
  if(!attempt.session||!attempt.inputStarted)throw new Conflict('This assignment has not been delivered to a native Session.');
  if(!['running','awaiting_report'].includes(attempt.state))throw new Conflict('This attempt is not awaiting a report.');
  const summary=text(input.summary,'a report summary'),paths=strings(input.artifacts,'artifact paths');
  const captured=await Promise.all(paths.map(evidence));
  if(!Array.isArray(input.checks))throw new BadRequest('Expected report checks.');
  const checks=input.checks.map(raw=>{
    const check=object(raw),criterion=text(check.criterion,'an acceptance criterion'),result=text(check.result,'a check result');
    if(!item.acceptance.includes(criterion)||!['passed','failed','not_run'].includes(result))throw new BadRequest('Checks must name an exact task criterion and passed, failed or not_run.');
    const references=strings(check.evidence,'check evidence');
    if(!references.length||references.some(ref=>ref!=='session:'+attempt.session&&!captured.some(a=>a.path===ref))) {
      throw new BadRequest('Each check must reference a submitted artifact or this attempt’s Session.');
    }
    return {criterion,result,evidence:references};
  });
  if(checks.length!==item.acceptance.length||new Set(checks.map(c=>c.criterion)).size!==checks.length)throw new BadRequest('Provide exactly one check for each task acceptance criterion.');
  const limitations=strings(input.limitations,'limitations'),id=randomUUID(),artifacts:Evidence[]=[];
  await mkdir(directory,{recursive:true,mode:0o700});
  try {
    for(const [index,item] of captured.entries()) {
      const snapshot=join(directory,id+'-'+index+'.blob');
      await writeFile(snapshot,item.bytes,{flag:'wx',mode:0o600});
      artifacts.push({path:item.path,hash:item.hash,bytes:item.bytes.length,snapshot});
    }
  } catch(error) {await Promise.all(artifacts.map(a=>rm(a.snapshot)));throw error;}
  return {id,attempt:attempt.id,summary,checks,artifacts,limitations,
    submitted:new Date().toISOString(),decision:'pending',review:null};
}
export async function verifyReport(report:Report) {
  if(report.checks.some(check=>check.result!=='passed'))throw new Conflict('Every acceptance check must pass before accepting this report.');
  for(const artifact of report.artifacts) {
    const current=await evidence(artifact.path);
    if(current.hash!==artifact.hash)throw new Conflict('A reported artifact changed after submission: '+artifact.path);
  }
}
export function metrics(attempt:Attempt) {
  return {accepted:attempt.state==='accepted',elapsedMs:attempt.ended?Date.parse(attempt.ended)-Date.parse(attempt.started):null,
    reports:attempt.usage.length,tokens:attempt.usage.reduce((sum,row)=>sum+row.input_tokens+row.output_tokens,0)};
}
