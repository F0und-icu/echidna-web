import type {WorkspaceState} from './workbench.js';

export interface MissionRequests extends Pick<WorkspaceState,'requests'> {
  worker:string;
  session:string;
}
