import {createHash} from 'node:crypto';
import {constants,fsyncSync,fstatSync} from 'node:fs';
import {BadRequest,Conflict} from '../errors.js';
import type {Archive} from './archive.js';
import type {SessionConfigurations} from './session-configurations.js';
import {directoryChildren,directoryFlags,hasCode,mkdirChild,moveChild,ProjectFiles,removeDirectoryChild,unlinkChild} from './project-files.js';

export type SessionLifecycleAction='archive'|'restore'|'delete';
export interface SessionLifecycleInput {id:string;action:SessionLifecycleAction;confirm?:string}
export function sessionLifecycleInput(input:Record<string,unknown>):SessionLifecycleInput {
  const {id,action,confirm}=input;
  if(typeof id!=='string'||!/^[a-zA-Z0-9_-]+$/.test(id))throw new BadRequest('Choose a valid Session ID.');
  if(action!=='archive'&&action!=='restore'&&action!=='delete')throw new BadRequest('Choose archive, restore or delete.');
  if(action==='delete'&&confirm!==id)throw new BadRequest('Confirm permanent deletion with the exact Session ID.');
  return {id,action,...(typeof confirm==='string'?{confirm}:{})};
}

function optionalDirectory(files:ProjectFiles,parent:number,name:string):number|null {
  try {return files.entry(parent,name,directoryFlags);}
  catch(error){if(hasCode(error,'ENOENT'))return null;throw error;}
}

function eventDirectory(files:ProjectFiles,directory:number,pending:boolean) {
  const entries=directoryChildren(directory);
  if(entries.some(name=>name!=='events.jsonl')||(!pending&&entries.length!==1)) {
    throw new BadRequest('The Session directory has unexpected contents. Nothing was deleted.');
  }
  for(const name of entries)files.entry(directory,name,constants.O_RDONLY);
  return entries;
}

/** Delete only this native Session and its Web-owned projections, under both native leases. */
export function deleteSession(project:string,id:string,archive:Archive,configurations:SessionConfigurations,
    prepareAttemptRemoval?:(files:ProjectFiles,pending:boolean)=>()=>void) {
  const files=new ProjectFiles(),pending=archive.status(id)==='deleting';
  try {
    const control=files.control(project);
    files.lockRuntime(control);files.lockWriter(control);
    // The native CLI has no deletion/reference-check contract. Nonempty Research history can
    // retain typed Session receipt references; removing those facts requires its own native owner.
    if(fstatSync(files.entry(control,'research.jsonl',constants.O_RDONLY)).size!==0) {
      throw new Conflict('This project has Research history. Permanent deletion requires native reference validation; archive this Session instead.');
    }
    const evolution=optionalDirectory(files,control,'evolution');
    if(evolution!==null&&directoryChildren(evolution).length) {
      throw new Conflict('This project has Agent evolution history. Permanent deletion requires native provenance validation; archive this Session instead.');
    }
    const sessions=files.entry(control,'sessions',directoryFlags),source=optionalDirectory(files,sessions,id);
    const stagingName='.web-session-delete-'+createHash('sha256').update(id).digest('hex');
    let staging=optionalDirectory(files,control,stagingName);
    if(!pending&&staging!==null)throw new Conflict('A Session deletion staging directory already exists. Inspect it before deleting.');
    let staged=staging===null?null:optionalDirectory(files,staging,'session');
    if(staging!==null&&directoryChildren(staging).some(name=>name!=='session'))throw new BadRequest('The Session deletion directory has unexpected contents.');
    if(source!==null&&staged!==null)throw new Conflict('Both the Session and its deletion copy exist. Inspect them before continuing.');
    if(source===null&&staged===null&&!pending)throw new BadRequest('The native Session no longer exists.');
    const directory=source??staged;
    const entries=directory===null?[]:eventDirectory(files,directory,pending);
    const removeConfiguration=configurations.prepareRemoval(id,files,pending);
    const removeAttempts=prepareAttemptRemoval?.(files,pending);
    archive.setStatus(id,'deleting');
    if(source!==null) {
      if(staging===null){mkdirChild(control,stagingName);staging=files.entry(control,stagingName,directoryFlags);fsyncSync(control);}
      moveChild(sessions,id,staging,'session');fsyncSync(sessions);fsyncSync(staging);
      staged=source;
    }
    if(staged!==null) {
      for(const name of entries)unlinkChild(staged,name);
      fsyncSync(staged);removeDirectoryChild(staging!,'session');fsyncSync(staging!);
    }
    if(staging!==null){removeDirectoryChild(control,stagingName);fsyncSync(control);}
    removeConfiguration();removeAttempts?.();
    archive.purgeSession(id);
  } finally {files.close();}
}
