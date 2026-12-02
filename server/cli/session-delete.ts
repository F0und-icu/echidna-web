import {spawn} from 'node:child_process';
import {Conflict} from '../errors.js';
import {childExit} from './process.js';
import {object,parseRecord,stringField} from './protocol.js';

export class NativeDeletionBlocked extends Conflict {
  constructor(message:string,readonly pending:boolean) {super(message);}
}

/** Native owns reference validation, leases and removal; Web only decodes this result. */
export async function nativeSessionDeletion(binary:string,project:string,session:string) {
  const child=spawn(binary,['session','delete',session],{cwd:project,stdio:'pipe'});
  child.stdin.end();
  const out:Buffer[]=[],err:Buffer[]=[];
  child.stdout.on('data',chunk=>out.push(chunk));child.stderr.on('data',chunk=>err.push(chunk));
  const {code,signal}=await childExit(child),stdout=Buffer.concat(out).toString(),stderr=Buffer.concat(err).toString().trim();
  const failed=()=>new Error(stderr||stdout.trim()||'Echidna Session deletion exited with '+(signal??code)+'.');
  if(!stdout.trim())throw failed();
  const result=parseRecord(stdout);
  if(result.command!=='session delete'||result.schema_version!==1||result.session_id!==session||typeof result.pending!=='boolean'||!Array.isArray(result.blockers)) {
    throw new Error('Echidna returned an invalid Session deletion response or a different Session ID.');
  }
  const blockers=result.blockers.map(value=>{
    const record=object(value);
    return '['+stringField(record,'kind')+'] '+stringField(record,'source')+': '+stringField(record,'reference');
  });
  if(result.status==='blocked') {
    if(code===null||code===0||!blockers.length)throw new Error('Echidna returned an inconsistent blocked Session deletion result.');
    throw new NativeDeletionBlocked('Session deletion blocked:\n'+blockers.join('\n'),result.pending);
  }
  if(code!==0)throw failed();
  if(blockers.length||(result.status!=='already_absent'&&result.status!=='deleted')||(result.status==='already_absent'&&result.pending)) {
    throw new Error('Echidna did not confirm Session deletion.');
  }
  return result.status;
}
