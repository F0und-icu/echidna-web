export interface OperatorTerminal {
  id:string;
  name:string;
  owner:string;
  project:string;
  scope_ref:string;
  shell:string;
  reserved:boolean;
  pid:number | null;
  state:'opening'|'live'|'closing'|'exited'|'unconfirmed';
  observedAt:string | null;
  outputAt:string | null;
  cachedBytes:number;
  trimmed:boolean;
  exitCode:number | null;
  signal:string | null;
  error?:string;
}
export interface TerminalInventory {
  project:string;
  scope_ref:string;
  source:'native_pty';
  projectFree:number;
  globalFree:number;
  workbenchBytes:number;
  shells:Record<string,number>;
  terminals:OperatorTerminal[];
}
export interface TerminalConnection {id:string; lease:string}
export interface TerminalScreen {
  terminal:OperatorTerminal;
  start:number;
  next:number;
  data:string;
}
