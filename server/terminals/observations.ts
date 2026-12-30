import type {AgentTerminal,TerminalReport} from '../../shared/terminal.js';
import type {OperatorScope} from '../../shared/capabilities.js';
import {numberField,object,stringField} from '../cli/protocol.js';
import {BadRequest} from '../errors.js';
import type {Capture} from '../storage/command-output.js';

const limit=32*1024;
type Observation={entry:AgentTerminal;bytes:Buffer;capture?:Capture};
type Cursor={id?:string;after:number};
export type TerminalSelection=Cursor & {split?:'auto'|'on';peer?:Cursor;metadataOnly?:boolean};

function cursor(id:unknown,after:unknown):Cursor {
  if(id!==undefined&&(typeof id!=='string'||!id))throw new BadRequest('Expected one PTY ID.');
  if(after!==undefined&&(typeof after!=='string'||!/^\d+$/.test(after)||!Number.isSafeInteger(Number(after))))
    throw new BadRequest('Expected a nonnegative PTY offset.');
  return {id,after:after===undefined?0:Number(after)};
}

export function terminalSelection({id,after,split,peer,peerAfter,view}:Record<string,unknown>):TerminalSelection {
  if(view==='metadata')return {after:0,metadataOnly:true};
  if(view!==undefined)throw new BadRequest('Expected view=metadata.');
  if(split!==undefined&&split!=='auto'&&split!=='on')throw new BadRequest('Expected split=auto or split=on.');
  return {...cursor(id,after),split,peer:cursor(peer,peerAfter)};
}

function nullableText(value:unknown) {
  if(value!==null&&typeof value!=='string')throw new Error('Expected PTY text or null.');
  return value;
}

function processState(row:Record<string,unknown>) {
  const {status,exit_code}=row;
  if(status!=='running'&&status!=='stopping'&&status!=='completed'&&status!=='failed'&&status!=='cancelled')
    throw new Error('Invalid PTY status.');
  if(exit_code!==null&&(typeof exit_code!=='number'||!Number.isSafeInteger(exit_code)))throw new Error('Invalid PTY exit code.');
  const reason=nullableText(row.exit_reason);
  const state:AgentTerminal['state']=reason?.startsWith('pty_process_wait_failed:')?'unconfirmed':status;
  return {state,exitCode:status==='cancelled'?null:exit_code,reason};
}

// Stored only by the driver which received this Session's JSONL stream.
export class TerminalFeed {
  private views=new Map<string,Observation>();
  clear(){this.views.clear();}
  get(id:string){return this.views.get(id);}
  observe(row:Record<string,unknown>){
    const id=stringField(row,'pty_session_id'),size=numberField(row,'observed_bytes');
    const data=stringField(row,'data'),bytes=Buffer.from(data,'base64');
    if(bytes.length!==Math.min(size,limit)||bytes.toString('base64')!==data)throw new Error('Invalid PTY preview.');
    const entry:AgentTerminal={id,program:stringField(row,'program'),cwd:stringField(row,'cwd'),
      pid:row.pid===null?null:numberField(row,'pid'),source:'runtime',...processState(row),
      observedAt:new Date().toISOString(),readError:nullableText(row.read_error),bytes:size,truncated:size>bytes.length};
    this.views.set(id,{entry,bytes});
    const ended=[...this.views.values()].filter(({entry})=>!active(entry));
    if(ended.length>8)this.views.delete(ended[0].entry.id);
  }
}

function active(entry:AgentTerminal){return entry.state==='running'||entry.state==='stopping';}
function eventTime(raw:string) {
  // The native event stores whole nanoseconds without zero padding.
  const stamp=/^unix:(\d+)\.(\d{1,9})$/.exec(raw);
  return stamp?new Date(Number(stamp[1])*1000+Math.floor(Number(stamp[2])/1e6)).toISOString():raw;
}

export class TerminalRecords {
  private records=new Map<string,Observation>();
  private companions=new Map<string,string>();
  clear(){this.records.clear();this.companions.clear();}

  record(name:string,result:unknown,captures:Capture[],time:string){
    const value=object(result),id=stringField(value,'pty_session_id');
    if(name==='input_pty'&&value.output===undefined)return; // v1 writes carried no observation.
    const observedAt=eventTime(time);
    if(name==='start_pty'){
      // Older start results carry the directory and handle only.
      const entry:AgentTerminal={id,program:value.program===undefined?'PTY':stringField(value,'program'),
        cwd:stringField(value,'cwd'),pid:value.pid==null?null:numberField(value,'pid'),source:'history',
        state:'unconfirmed',observedAt,exitCode:null,reason:null,readError:null,bytes:0,truncated:false};
      this.records.set(id,{entry,bytes:Buffer.alloc(0)});
      if(value.companion_id!==undefined)this.companions.set(stringField(value,'companion_id'),id);
      return;
    }
    if(value.companion!==undefined) {
      const meta=object(value.companion),parentId=stringField(meta,'parent');
      if(this.companions.get(id)!==parentId)throw new Error('Script terminal was not reserved by this Session.');
      if(!this.records.has(id)){
        const entry:AgentTerminal={id,parentId,program:stringField(meta,'program'),cwd:this.records.get(parentId)!.entry.cwd,
          pid:meta.pid===null?null:numberField(meta,'pid'),source:'history',state:'unconfirmed',observedAt,exitCode:null,
          reason:null,readError:null,bytes:0,truncated:false};
        this.records.set(id,{entry,bytes:Buffer.alloc(0)});
      }
    }
    const record=this.records.get(id);
    if(!record)throw new Error('PTY result has no start in this Session.');
    const {entry}=record;
    entry.observedAt=observedAt;
    if(value.completion!=null){
      const completion=object(value.completion);
      if(completion.pty_session_id!==id||completion.status!==value.status)throw new Error('PTY completion does not match the observed handle.');
      const final=processState(completion);
      if(final.state==='running'||final.state==='stopping')throw new Error('Expected a final PTY status.');
      Object.assign(entry,final);
    }
    const capture=captures.find(item=>item.stream==='pty'&&item.child_index===null);
    if(capture){
      record.capture=capture;
      entry.bytes=capture.retained_bytes;
      entry.readError=nullableText(capture.read_error);
      entry.truncated=!capture.complete||capture.observed_bytes>capture.retained_bytes||entry.bytes>limit;
      record.bytes=Buffer.alloc(0);
    }else if(name==='poll_pty'||name==='input_pty'){
      const output=object(value.output);
      const data=Buffer.from(stringField(output,'data'));
      entry.readError=nullableText(output.read_error);
      if(!data.length)return;
      // The saved display is a lossy, possibly noncontiguous text preview.
      record.bytes=Buffer.from(data.subarray(-limit));
      entry.bytes=record.bytes.length;
      entry.truncated=output.truncated===true||numberField(output,'offset')!==0||data.length>limit;
    }
  }

  report(session:string,scope:OperatorScope,feed:TerminalFeed|undefined,selection:TerminalSelection,read:(capture:Capture)=>Buffer):TerminalReport {
    // A live frame can only supplement the exact start in this Session's log.
    const views=[...this.records.values()].reverse().map(item=>{
      const live=feed?.get(item.entry.id);
      // A terminal outcome can reach the log before the coalesced exit frame.
      if(!live||(active(live.entry)&&item.entry.reason!==null))return item;
      return item.entry.parentId?{...live,entry:{...live.entry,parentId:item.entry.parentId}}:live;
    });
    // A reservation alone is not a process. Until the first poll, only an
    // exact matching native observation can make its pane visible.
    for(const [id,parentId] of this.companions) {
      const live=feed?.get(id);
      if(live&&!this.records.has(id))views.push({...live,entry:{...live.entry,parentId}});
    }
    views.sort((a,b)=>Number(active(b.entry))-Number(active(a.entry)));
    const terminals=views.map(item=>item.entry);
    if(!views.length||selection.metadataOnly)return {session,scope,terminals,preview:null};
    const item=selection.id===undefined?views[0]:views.find(item=>item.entry.id===selection.id);
    if(!item)throw new BadRequest('Unknown PTY in the selected Session.');
    const report:TerminalReport={session,scope,terminals,preview:preview(item,selection,read)};
    if(selection.split){
      const linked=views.find(other=>other.entry.parentId===item.entry.id||other.entry.id===item.entry.parentId);
      const live=views.find(other=>other!==item&&active(other.entry));
      const peer=selection.split==='on'?(linked??live??views.find(other=>other!==item))
        :linked&&(active(item.entry)||active(linked.entry))?linked:active(item.entry)?live:undefined;
      if(peer)report.companion=preview(peer,selection.peer,read);
    }
    return report;
  }
}

function preview(item:Observation,selection:Cursor|undefined,read:(capture:Capture)=>Buffer) {
    const {entry}=item;
    // A history preview can cover a different range than a live byte cursor.
    const after=entry.source==='runtime'&&entry.id===selection?.id&&selection.after<=entry.bytes?selection.after:0;
    const bytes=item.capture?read(item.capture).subarray(-limit):item.bytes;
    const start=Math.max(after,entry.bytes-bytes.length);
    return {id:entry.id,start,next:entry.bytes,data:bytes.subarray(start-entry.bytes+bytes.length).toString('base64')};
}
