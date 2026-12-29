import {BadRequest,Conflict} from '../errors.js';
import {jsonCommand} from '../cli/process.js';
import {AccessLost,operatorScope} from '../storage/operator-scope.js';

type Target={binary:string;project:string;config:string;session:string|null;revision?:string};

export async function readCapabilities(query:Record<string,unknown>,resolve:()=>Target){
  const {subject,since}=query;
  if(Object.keys(query).some(key=>key!=='subject'&&key!=='since')
    || (subject!==undefined && (typeof subject!=='string'||!/^(model|document|activity):[^\x00-\x1f]+$/.test(subject)))
    || (since!==undefined && (typeof since!=='string'||!/^\d+$/.test(since)||Number(since)>4294967295)))
    throw new BadRequest('Expected a visible subject and an optional snapshot generation.');
  const {binary,project,config,session,revision}=resolve();
  const scope=operatorScope(project,session??undefined);
  const args=['capabilities'];
  if(subject!==undefined)args.push('--subject='+subject);
  if(since!==undefined)args.push('--since='+since);
  const snapshot=await jsonCommand(binary,project,config,args);
  // Applied files have unique paths. Saved settings can be replaced in place.
  const current=resolve();
  if(current.session!==session||current.project!==project||current.config!==config||current.revision!==revision)
    throw new Conflict('The current workspace changed. Read the new snapshot.');
  if(snapshot.schema_version!==1||!Array.isArray(snapshot.subjects))
    throw new Error('Expected an Echidna capabilities v1 snapshot.');
  operatorScope(project,session??undefined,scope);
  if(scope.id!==snapshot.scope)throw new AccessLost();
  return {...snapshot,operator_scope:scope,command_resource:session&&!snapshot.stale?
    {session_id:session,scope_ref:scope.id,schema_revision:2}:null};
}
