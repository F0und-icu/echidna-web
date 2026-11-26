import type {WorkspaceState} from './workbench.js';

export interface MissionRequests extends Pick<WorkspaceState,'requests'|'messages'> {
  worker:string;
  session:string;
}
