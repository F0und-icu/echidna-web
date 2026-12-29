import {constants as fs, fstatSync} from 'node:fs';
import {parse} from 'smol-toml';
import type {OperatorScope} from '../../shared/capabilities.js';
import {BadRequest} from '../errors.js';
import {ProjectFiles,readBytes} from './project-files.js';
import {sessionEventFile} from './session-events.js';

export class AccessLost extends Error {
  readonly statusCode=403;
  constructor(cause?:unknown) {super('The workspace is no longer readable. Check the project and Session, then reopen the workspace.', {cause});}
}

export function fileIdentity(fd:number) {
  const info=fstatSync(fd,{bigint:true});
  if(info.uid!==BigInt(process.geteuid!())||(info.mode & 0o022n)!==0n)throw new AccessLost();
  return info.dev+'-'+info.ino;
}

// Recheck the pinned directory and Session identities after asynchronous reads.
export function operatorScope(project:string,session?:string,expected?:OperatorScope):OperatorScope {
  const files=new ProjectFiles();
  try {
    const control=files.control(project);
    const manifest=files.entry(control,'project.toml',fs.O_RDONLY);
    const projectIdentity=fileIdentity(control)+'-'+fileIdentity(manifest);
    const {canonical_root,project_id}=parse(readBytes(manifest,16384).toString('utf8'));
    if(canonical_root!==project||typeof project_id!=='string')throw new AccessLost();
    const sessionIdentity=session?fileIdentity(sessionEventFile(files,control,session)):null;
    if(expected&&(expected.id!==project_id||expected.projectIdentity!==projectIdentity||
        expected.sessionIdentity!==sessionIdentity))throw new AccessLost();
    return {id:project_id, projectIdentity, sessionIdentity};
  }catch(error){
    if(error instanceof AccessLost||error instanceof BadRequest)throw error;
    throw new AccessLost(error);
  }finally{files.close();}
}
