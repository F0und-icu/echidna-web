import type {OperatorScope} from './capabilities.js';
import type {McpConnection,McpScope} from './settings.js';

export interface AgentTerminal {
  id:string;
  parentId?:string;
  program:string;
  cwd:string;
  pid:number|null;
  source:'runtime'|'history';
  state:'running'|'stopping'|'completed'|'failed'|'cancelled'|'unconfirmed';
  observedAt:string;
  exitCode:number|null;
  reason:string|null;
  readError:string|null;
  bytes:number;
  truncated:boolean;
}

export interface TerminalPreview {id:string;start:number;next:number;data:string}
export interface TerminalReport {
  session:string;
  scope:OperatorScope;
  terminals:AgentTerminal[];
  preview:TerminalPreview|null;
  companion?:TerminalPreview;
  runtime?:{taskSelection:boolean|null;mcp?:(McpConnection & {scope:McpScope})[]};
}
