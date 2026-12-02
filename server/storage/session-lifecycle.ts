import {BadRequest} from '../errors.js';
import {nativeSessionDeletion,NativeDeletionBlocked} from '../cli/session-delete.js';
import type {Archive} from './archive.js';
import type {SessionConfigurations} from './session-configurations.js';
import {ProjectFiles} from './project-files.js';

export type SessionLifecycleAction='archive'|'restore'|'delete';
export interface SessionLifecycleInput {id:string;action:SessionLifecycleAction;confirm?:string}
export function sessionLifecycleInput(input:Record<string,unknown>):SessionLifecycleInput {
  const {id,action,confirm}=input;
  if(typeof id!=='string'||!/^[a-zA-Z0-9_-]+$/.test(id))throw new BadRequest('Choose a valid Session ID.');
  if(action!=='archive'&&action!=='restore'&&action!=='delete')throw new BadRequest('Choose archive, restore or delete.');
  if(action==='delete'&&confirm!==id)throw new BadRequest('Confirm permanent deletion with the exact Session ID.');
  return {id,action,...(typeof confirm==='string'?{confirm}:{})};
}

/** Native removes its facts under its leases; this owner removes only Web projections. */
export async function deleteSession(binary:string,project:string,id:string,archive:Archive,configurations:SessionConfigurations,
    prepareAttemptRemoval?:(files:ProjectFiles,pending:boolean)=>()=>void) {
  const files=new ProjectFiles(),previous=archive.status(id),pending=previous==='deleting';
  try {
    const removeConfiguration=configurations.prepareRemoval(id,files,pending);
    const removeAttempts=prepareAttemptRemoval?.(files,pending);
    archive.setStatus(id,'deleting');
    try {await nativeSessionDeletion(binary,project,id);}
    catch(error) {
      // Only a blocker without staged Native deletion proves the original Session remains in place.
      if(error instanceof NativeDeletionBlocked&&!error.pending)archive.setStatus(id,previous);
      throw error;
    }
    removeConfiguration();removeAttempts?.();
    archive.purgeSession(id);
  } finally {files.close();}
}
