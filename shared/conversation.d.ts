import type {MediaReference} from './media.js';

interface MessageBase {
  text: string;
  time: string | null;
  state: string | null;
}

export interface ChatMessage extends MessageBase {
  role: 'assistant' | 'user' | 'system';
  /** Web inbox correlation on a live Mission input. Native history has no queue IDs. */
  inbox_id?:string;
  restored?:true;
  image_name?: string;
  image_artifact?: string;
  audio_artifact?: string;
  media?: MediaReference[];
}

export interface ActivityMessage extends MessageBase {
  role: 'activity';
  kind: 'sample' | 'previews_skipped';
  provider_role?: string;
  request_id?: string | number;
  finished_at?: string;
}

export interface SummaryMessage extends MessageBase {
  role: 'summary' | 'reasoning';
}

export interface ToolFrame extends MessageBase {
  role: 'tool';
  name: string;
  call_id: string;
  stage: string;
  argv?: string[];
  index?: number;
  count?: number;
  exit_code?: number | null;
  result?: Record<string, unknown>;
  media?: MediaReference[];
}

export type Message = ChatMessage | ActivityMessage | SummaryMessage | ToolFrame;

/** A prefix confirmed immutable by the current native display invocation. */
export interface ConversationCursor { id:string; after:number; reports?:string }
export interface ConversationSlice { id:string; start:number; stable:number; total:number }
export interface TimingPoint { phase:string; stage_ms:number; turn_ms:number }
export interface ConversationUpdate { messages:Message[]; conversation?:ConversationSlice; timings?:TimingPoint[] }

export interface OutputStream {
  stream: 'stdout' | 'stderr';
  text: string;
  complete: boolean;
  retained_bytes: number;
  observed_bytes: number;
  preview_truncated?: boolean;
}

export interface CommandReceipt {
  schema_revision: 2;
  scope_ref: string;
  call_id: string;
  child_index: number | null;
  receipt_ref: string | null;
  receipt_state: 'saved' | 'missing' | 'save_failed' | 'not_applicable';
  observed_at: string;
  call_end: 'returned' | 'aborted' | 'wait_expired' | 'unrecorded';
  call_summary: string;
  direct_process: 'exited' | 'terminated' | 'not_started' | 'unconfirmed';
  exit_code: number | null;
  signal: number | null;
  interrupted: boolean;
  capture: 'complete' | 'truncated' | 'incomplete' | 'missing' | 'unknown';
  preview_truncated: boolean;
  coverage: 'direct_only' | 'batch_member' | 'unknown';
  evidence_ref: string;
  summary: string;
}

export interface OutputReply {
  exit_code: number | null;
  streams: OutputStream[];
  receipt?: CommandReceipt;
}

export interface ChildListReply {
  children: {index: number; state: string | null; exit_code: number | null}[];
  receipts?: CommandReceipt[];
}
