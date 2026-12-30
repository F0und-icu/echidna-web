import {createHash} from 'node:crypto';
import {constants as fs} from 'node:fs';
import type {ChildListReply, CommandReceipt, OutputReply, OutputStream} from '../../shared/conversation.js';
import {BadRequest} from '../errors.js';
import {jsonCommand} from '../cli/process.js';
import {AccessLost,fileIdentity,operatorScope} from './operator-scope.js';
import {directoryFlags, ProjectFiles, readBytes} from './project-files.js';
import {SessionEventCursor, sessionEventFile} from './session-events.js';
import {TerminalRecords,type TerminalSelection} from '../terminals/observations.js';
import type {Runtime} from '../cli/runtime.js';

const checkpoint = 'tool.subcommand_checkpointed';
const outcome = 'tool.execution_outcome_recorded';
const reused = 'tool.execution_result_reused';
const receipt = 'tool.execution_receipt_recorded';
const cacheHit = 'tool.result_cache_hit';
const eventNames = [checkpoint, outcome, reused, receipt, cacheHit].map(type => Buffer.from(JSON.stringify(type)));
const previewLimit=16*1024;
type Driver={binary:string;config:string};

export function commandChild(value:unknown):number|null {
  if(value===undefined)return null;
  if(typeof value!=='string'||!/^\d{1,2}$/.test(value)||Number(value)>=32)throw new BadRequest('Expected a zero-based subcommand index from 0 to 31.');
  return Number(value);
}

export interface Capture {
  stream: 'stdout' | 'stderr' | 'pty';
  child_index: number | null;
  blob_id: string;
  retained_bytes: number;
  observed_bytes: number;
  complete: boolean;
  read_error: string | null;
}
interface Child {
  index: number;
  status: string;
  result: {exit_code?: number | null};
}
interface ToolOutput {
  exit_code?: number | null;
  output_captures?: Capture[];
  commands?: Child[];
}
interface ToolResult {
  tool_name: string;
  call_id: string;
  status: string;
  output: ToolOutput | string | null;
}
interface Receipt {
  execution_id: string;
  output_captures?: Capture[];
}
type CommandEvent =
  | {event_type: typeof checkpoint; payload: Child & {tool_name: string; call_id: string; output_captures: Capture[]}}
  | {event_type: typeof receipt | typeof cacheHit; payload: {receipt: Receipt}}
  | {event_type: typeof outcome; stream_id:string; occurred_at:string; payload: {receipt: Receipt; result: ToolResult}}
  | {event_type: typeof reused; payload: {result: ToolResult}};
interface RecordEntry {
  exit_code: number | null;
  captures: Capture[];
  status: string | null;
}

export class CommandOutput {
  private source: string | null = null;
  private cursor = new SessionEventCursor();
  private records = new Map<string, Map<number | null, RecordEntry>>();
  private readonly ptys=new TerminalRecords();
  private pending: Promise<void> = Promise.resolve();

  constructor(private readonly project: string) {}

  private forCall(id: string): Map<number | null, RecordEntry> {
    let records = this.records.get(id);
    if (!records) {
      records = new Map();
      this.records.set(id, records);
    }
    return records;
  }

  private record(event: CommandEvent,session:string): void {
    switch (event.event_type) {
      case receipt:
      case cacheHit: {
        const r = event.payload.receipt;
        const call = r.execution_id.replace(/^execution:/, '');
        for (const capture of r.output_captures || []) {
          const records = this.forCall(call);
          const entry = records.get(capture.child_index) || {exit_code:null, captures:[], status:null};
          entry.captures.push(capture);
          records.set(capture.child_index, entry);
        }
        break;
      }
      case checkpoint: {
        const p = event.payload;
        if (p.tool_name === 'run_commands') this.forCall(p.call_id).set(p.index, {
          exit_code:p.result.exit_code ?? null, status:p.status, captures:p.output_captures
        });
        break;
      }
      case outcome:
      case reused: {
        const result = event.payload.result, output = result.output;
        if(event.event_type===outcome&&result.status==='succeeded'&&
            ['start_pty','poll_pty','input_pty','stop_pty'].includes(result.tool_name)){
          if(event.stream_id!=='session:'+session)throw new BadRequest('PTY observation belongs to a different Session.');
          this.ptys.record(result.tool_name,output,event.payload.receipt.output_captures??[],event.occurred_at);
          return;
        }
        if (!['run_command', 'run_commands'].includes(result.tool_name) || !output || typeof output !== 'object') return;
        const captures = (event.event_type === outcome ? event.payload.receipt : output).output_captures || [];
        const records = this.forCall(result.call_id);
        if (result.tool_name === 'run_command') {
          records.set(null, {exit_code:output.exit_code ?? null, status:result.status, captures});
        } else {
          for (const child of output.commands || []) records.set(child.index, {
            exit_code:child.result.exit_code ?? null, status:child.status, captures:captures.filter(c => c.child_index === child.index)
          });
        }
      }
    }
  }

  async history(driver:Driver,session:string,check:boolean){
    const scope=operatorScope(this.project,session);
    if(check)return scope;
    const rows=await this.receipts(driver,session,scope.id);
    operatorScope(this.project,session,scope);
    return {session,scope,rows};
  }

  private async receipts(driver:Driver,session:string,scope:string,call?:string):Promise<CommandReceipt[]> {
    const args=['session','commands',session,'--json'];
    if(call!==undefined)args.push('--call='+call);
    const report=await jsonCommand(driver.binary,this.project,driver.config,args);
    if(report.scope_ref!==scope||report.session_id!==session)throw new AccessLost();
    if(report.schema_revision!==2||!Array.isArray(report.rows)||report.rows.some(row=>
      row.schema_revision!==2||row.scope_ref!==scope||typeof row.summary!=='string'||typeof row.call_summary!=='string'||
      (call!==undefined&&row.call_id!==call)))
      throw new Error('Expected an Echidna command receipt v2 report.');
    return report.rows;
  }

  async terminals(session:string,selection:TerminalSelection,current:()=>Runtime|undefined){
    const scope=operatorScope(this.project,session);
    const report=await this.scan(session,scope.sessionIdentity!,read=>{
      const driver=current();
      const connected=driver?.session===session&&driver.acceptingCommands;
      const report=this.ptys.report(session,scope,connected?driver.terminals:undefined,selection,read);
      if(selection.metadataOnly&&connected)report.runtime={
        taskSelection:driver.appliedRevision?driver.appliedRuntime.task_selection:null,mcp:driver.mcp
      };
      return report;
    });
    operatorScope(this.project,session,scope);
    return report;
  }

  async read(session: string, call: string, child: number | null, listChildren = false, preview?:Driver): Promise<OutputReply | ChildListReply | null> {
    const scope=operatorScope(this.project,session);
    const receipts=preview&&await this.receipts(preview,session,scope.id,call);
    if(receipts)listChildren=child===null&&receipts.some(row=>row.child_index!==null);
    const data=await this.scan(session,scope.sessionIdentity!,read=>this.readNow(call,child,listChildren,!!preview,read));
    operatorScope(this.project,session,scope);
    if(!receipts)return data;
    if(data&&'children' in data)return {...data,receipts};
    const receipt=receipts.find(row=>row.child_index===child);
    if(!receipt)throw new BadRequest('No observation for this command member.');
    return {streams:data?.streams??[],exit_code:receipt.exit_code,receipt};
  }

  private scan<T>(session:string,source:string,project:(read:(cap:Capture)=>Buffer)=>T):Promise<T>{
    // Concurrent requests share the append cursor. One failed read still rejects
    // its caller while letting the next inspector use the last completed offset.
    const work = this.pending.then(async()=>{
      const files = new ProjectFiles();
      try {
        const control = files.control(this.project);
        const events = sessionEventFile(files, control, session);
        if(fileIdentity(events)!==source)throw new AccessLost();
        const key=session+':'+source;
        if (key !== this.source) {
          this.source = key;
          this.cursor = new SessionEventCursor();
          this.records.clear();
          this.ptys.clear();
        }
        await this.cursor.scan(events, eventNames, line => this.record(JSON.parse(line.toString('utf8')) as CommandEvent,session));
        let blobs: number | undefined;
        return project(cap=>{
          if (typeof cap.blob_id !== 'string' || !/^[0-9a-f]{64}$/.test(cap.blob_id) ||
              !Number.isSafeInteger(cap.retained_bytes) || cap.retained_bytes < 0 || cap.retained_bytes > 1024 * 1024) {
            throw new BadRequest('Invalid retained command output reference.');
          }
          blobs ??= ['artifacts', 'blobs', 'sha256'].reduce((fd, name) => files.entry(fd, name, directoryFlags), control);
          const bytes = readBytes(files.entry(blobs, cap.blob_id, fs.O_RDONLY), cap.retained_bytes + 1);
          if (bytes.length !== cap.retained_bytes || createHash('sha256').update(bytes).digest('hex') !== cap.blob_id) {
            throw new BadRequest('Retained command output does not match its receipt.');
          }
          return bytes;
        });
      } finally {
        files.close();
      }
    });
    this.pending = work.then(() => undefined, () => undefined);
    return work;
  }

  private readNow(call:string,child:number|null,listChildren:boolean,preview:boolean,read:(cap:Capture)=>Buffer):OutputReply|ChildListReply|null {
    const batch = this.records.get(call);
    if (listChildren) {
      const children: ChildListReply['children'] = [];
      if (batch) for (const [index, item] of batch) {
        if (index !== null) children.push({index, exit_code:item.exit_code, state:item.status});
      }
      return {children:children.sort((a, b) => a.index - b.index)};
    }
    const entry = batch?.get(child);
    if (!entry) return null;
    const streams: OutputStream[] = [];
    for (const cap of entry.captures) {
      if ((cap.stream !== 'stdout' && cap.stream !== 'stderr') || cap.child_index !== child) continue;
      const bytes=read(cap);
      streams.push({stream:cap.stream, retained_bytes:cap.retained_bytes, observed_bytes:cap.observed_bytes,
        complete:cap.complete, ...(preview&&bytes.length>previewLimit?{preview_truncated:true}:{}),
        text:bytes.toString('utf8',0,preview?previewLimit:bytes.length)});
    }
    return {exit_code:entry.exit_code, streams};
  }
}
