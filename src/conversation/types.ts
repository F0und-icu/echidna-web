import type { ActivityMessage, ChildListReply, ChatMessage, OutputReply, SummaryMessage, ToolFrame } from '../../shared/conversation.js';

export type ReadOutput = (call: string, index: number | null) => Promise<OutputReply>;
export type ListChildren = (call: string) => Promise<ChildListReply>;
export type OnError = (error: Error) => void;
export interface Options { onError: OnError; onReadOutput?: ReadOutput; onListChildren?: ListChildren }
export interface SessionView { session: string | null; connected: boolean; ready: boolean }
export interface ToolRecord { role: 'tool'; name: string; frames: ToolFrame[] }
export type ActivityItem = ToolRecord | ActivityMessage | SummaryMessage;
export interface Timeline { role: 'timeline'; items: ActivityItem[]; live?: boolean }
export type Row = ChatMessage | Timeline;
export type ToolElement = HTMLDetailsElement & {syncChildren?: (frames: ToolFrame[]) => void};
export type FrameElement = HTMLElement & {loadOutput?: () => Promise<void>};
