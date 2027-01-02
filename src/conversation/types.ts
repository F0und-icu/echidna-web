import type { ActivityMessage, ChildListReply, ChatMessage, OutputReply, SummaryMessage, ToolFrame } from '../../shared/conversation.js';
import type {MediaSource} from './media.js';
import type {MediaReference} from '../../shared/media.js';

export type ReadOutput = (call: string, index: number | null) => Promise<OutputReply>;
export type ListChildren = (call: string) => Promise<ChildListReply>;
export type OnError = (error: Error) => void;
export interface Options {
  onError: OnError;
  onReadOutput?: ReadOutput;
  onListChildren?: ListChildren;
  inspectCommand?: (node:ToolElement)=>void;
  mediaSource?:MediaSource;
  presentInput?: (row:HTMLElement,input:ChatMessage)=>void;
}
export interface SessionView { session: string | null; connected: boolean; ready: boolean }
export interface ToolRecord { role: 'tool'; name: string; frames: ToolFrame[] }
export type ActivityItem = ToolRecord | ActivityMessage | SummaryMessage;
export interface Timeline { role: 'timeline'; items: ActivityItem[]; live?: boolean }
export interface MediaRow {role:'media_result';call_id:string;name:string;media:MediaReference[];text:string}
export type Row = ChatMessage | Timeline | MediaRow | {role:'image_pending';call_id:string;name:'generate_image'|'edit_image'};
export type ToolElement = HTMLDetailsElement & {
  syncChildren?: (frames: ToolFrame[]) => void;
  resetCommand?: (reason?:string)=>void;
  showCommand?: ()=>void;
};
export type FrameElement = HTMLElement & {loadOutput?: () => Promise<void>};
