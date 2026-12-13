import type {MediaReference} from './media.js';

interface MessageBase {
  text: string;
  time: string | null;
  state: string | null;
}

export interface ChatMessage extends MessageBase {
  role: 'assistant' | 'user' | 'system';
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
}

export interface OutputReply {
  exit_code: number | null;
  streams: OutputStream[];
}

export interface ChildListReply {
  children: {index: number; state: string | null; exit_code: number | null}[];
}
