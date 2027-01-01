import type {Message,TimingPoint} from './conversation.js';
import type {ComposerSelection, ComposerSettings, ConfigurationUpdate, VisionSelection,MediaSettings} from './composer.js';
import type {ModelResponse,RequestCapture,MediaOperationCapture} from './model-observation.js';

export type SessionStatus = 'active' | 'archived' | 'deleting' | 'deleted';
export type InputRecovery = 'resume' | 'context';
export interface ContextCapacity {
  phase:'accepted'|'settled'|'refreshed'|'stopped'|'compacting'|'compacted'|'deferred';
  report?:{
    stage:'plan'|'tools'|'required'|'rendered'|'delivery';
    window:number; limit:number; outputReserve:number; toolReserve:number; threshold:number; target:number;
    needed:number; delivery:number|null; required:number; images:number; opaque:number;
    components:{tools:number;instructions:number;memory:number;summary:number;input:number;history:number;updates:number;project:number};
  };
}
export interface SessionSummary {
  id: string; title: string; updated: string | null; status: SessionStatus;
  background?: 'running' | 'jobs' | 'done' | 'cancelled' | 'attention' | 'disconnected';
}
export interface RequestSummary { id: string; role: string; state: string; time: string; detail_revision: number }
export interface RequestDetail extends RequestSummary {
  body: string | null; method: string | null; path: string | null; headers: Record<string, string>;
  capture:RequestCapture|null;
  responses:ModelResponse[];
  operation?:MediaOperationCapture|null;
}
export interface TokenCounts {
  input_tokens: number; output_tokens: number; cached_input_tokens?: number | null; reasoning_output_tokens?: number | null;
}
export interface Usage extends TokenCounts { audit_id: string; request_id: string | null; time: string; role: string }
export type MemoryScope = 'project' | 'agent';
export interface MemoryDoc {
  scope: MemoryScope; identity: string | null; available: boolean; writable: boolean; present?: boolean;
  path: string; documents: string[]; text: string; revision: string; reason?: string;
}
export interface MemoryWrite { scope: MemoryScope; session: string | null; revision: string; text: string }
export interface AgentReload {
  session: string; manifest: string | null;
  status: 'queued' | 'applying' | 'applied' | 'rejected' | 'cancelled' | 'failed';
  message: string;
}
export interface WorkspaceState {
  reportRevision?:string;
  timings?:TimingPoint[];
  project: string; session: string | null; connected: boolean; ready: boolean;
  turnInProgress?: boolean;
  recovery?: InputRecovery;
  composer: ComposerSelection | null;
  taskSelection: boolean | null;
  autoCompact?: boolean;
  capacity?: ContextCapacity;
  vision: VisionSelection | null;
  media?:MediaSettings;
  mediaUsage?:{id:string;time:string;capture:MediaOperationCapture}[];
  queuedComposer: ComposerSettings | null;
  configurationUpdate: ConfigurationUpdate | null;
  agentReload: AgentReload | null;
  sessions: SessionSummary[]; messages: Message[]; requests: RequestSummary[]; usage: Usage[];
  revision: number; demo: boolean; memory_identity: [string | null, string | null];
}

export type SessionReports = Pick<WorkspaceState,'requests'|'usage'|'mediaUsage'>;
export type WorkspaceUpdate = WorkspaceState | (Omit<WorkspaceState,keyof SessionReports> & {reportsUnchanged:true;reportRevision:string});
