import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {userInfo} from 'node:os';
import {basename} from 'node:path';
import type {OperatorTerminal,TerminalScreen} from '../../shared/terminal.js';
import {childExit,deferred,lines} from '../cli/process.js';
import {numberField,parseRecord,stringField} from '../cli/protocol.js';
import {Conflict,errorMessage} from '../errors.js';
import {reserve} from './slots.js';

const liveLimit=256*1024,historyLimit=16*1024;

// Keep a bounded, volatile byte suffix. A reader resumes by byte offset
// and is explicitly told if output was lost while the view was detached.
class Screen {
  private buffer=Buffer.alloc(liveLimit);
  next=0;
  get size(){return Math.min(this.next,this.buffer.length);}
  append(bytes:Buffer) {
    const position=this.next%this.buffer.length;
    const copied=bytes.copy(this.buffer,position);
    if(copied<bytes.length)bytes.copy(this.buffer,0,copied);
    this.next+=bytes.length;
  }
  read(after:number){
    const start=Math.max(after,this.next-this.size),offset=start%this.buffer.length;
    const end=offset+this.next-start;
    const bytes=end<=this.buffer.length?this.buffer.subarray(offset,end):
      Buffer.concat([this.buffer.subarray(offset),this.buffer.subarray(0,end-this.buffer.length)]);
    return {start,next:this.next,data:bytes.toString('base64')};
  }
  retainPreview(){
    const suffix=this.read(Math.max(0,this.next-historyLimit));
    this.buffer=Buffer.alloc(historyLimit);
    this.next=suffix.start;
    this.append(Buffer.from(suffix.data,'base64'));
  }
}

export class UserTerminal {
  readonly id=randomUUID();
  private readonly screen=new Screen();
  private readonly child;
  private readonly opened=deferred<void>();
  readonly ended:Promise<void>;
  private readonly info:OperatorTerminal;
  private lease?:string;
  private input?:ReturnType<typeof deferred<boolean>>;
  private changed=deferred<void>();
  private confirmed=0;
  private closing=false;
  constructor(binary:string,project:string,scope:string,name:string) {
    this.info={id:this.id,owner:userInfo().username,project:basename(project),scope_ref:scope,name,
      state:'opening',reserved:true,pid:null,shell:'',observedAt:null,outputAt:null,cachedBytes:0,trimmed:false,exitCode:null,signal:null};
    const slot=reserve(scope);
    try {
      this.child=spawn(binary,['workspace-terminal'],{cwd:project,stdio:'pipe',detached:true});
    }catch(error){slot.close();throw error;}
    this.ended=this.supervise().finally(()=>slot.close());
  }
  private wake(){
    this.changed.resolve();
    this.changed=deferred<void>();
  }
  get active(){return this.info.state!=='exited'&&this.info.state!=='unconfirmed';}
  private async supervise(){
    const {child,info}=this;
    let diagnostic='';
    let observedExit=false;
    child.stderr.setEncoding('utf8').on('data',chunk=>{diagnostic=(diagnostic+chunk).slice(-2048);});
    child.stdin.on('error',error=>{diagnostic=error.message;});
    const read=async()=>{
      for await(const {line} of lines(child.stdout,true)){
        const frame=parseRecord(line),at=new Date().toISOString();
        switch(frame.event){
          case 'opened':
            if(frame.scope_ref!==info.scope_ref)throw new Error('Terminal opened in a different project.');
            info.pid=numberField(frame,'pid');info.shell=stringField(frame,'shell');
            info.state='live';this.confirmed=Date.now();info.observedAt=at;
            this.opened.resolve();break;
          case 'observed':
            this.confirmed=Date.now();info.observedAt=at;break;
          case 'input':
            if(!this.input||typeof frame.accepted!=='boolean')throw new Error('Unexpected terminal input acknowledgement.');
            this.input.resolve(frame.accepted);
            this.input=undefined;continue;
          case 'output':
            this.screen.append(Buffer.from(stringField(frame,'data'),'base64'));
            info.outputAt=at;break;
          case 'exited':
            observedExit=true;info.observedAt=at;
            info.exitCode=frame.exit_code===null?null:numberField(frame,'exit_code');
            info.signal=frame.signal===null?null:stringField(frame,'signal');
            info.trimmed=frame.complete!==true;continue;
          default:throw new Error('Unknown native user terminal event.');
        }
        this.wake();
      }
    };
    // If decoding fails, close the input pipe and drain the host before
    // releasing its slot. Never expose a live-sized buffer as history.
    const [exit,frames]=await Promise.allSettled([childExit(child),read().catch(error=>{
      child.stdin.end();child.stdout.resume();throw error;
    })]);
    this.screen.retainPreview();
    if(exit.status==='rejected')info.error=errorMessage(exit.reason);
    else if(frames.status==='rejected')info.error=errorMessage(frames.reason);
    else if(exit.value.code!==0||!observedExit)
      info.error=diagnostic.trim()||'Terminal host closed ('+(exit.value.signal??exit.value.code)+') without a final observation.';
    info.state=info.error===undefined?'exited':'unconfirmed';
    this.input?.reject(new Conflict('Terminal closed before input was confirmed.'));
    this.input=undefined;
    if(!info.shell)this.opened.reject(new Error(info.error||'The terminal did not start.'));
    this.wake();
  }
  async ready(){await this.opened.promise;}
  snapshot():OperatorTerminal {
    const state=this.closing&&this.active?'closing':
      this.info.state==='live'&&Date.now()-this.confirmed>6000?'unconfirmed':this.info.state;
    return {...this.info,state,reserved:this.active,cachedBytes:this.screen.size,trimmed:this.info.trimmed||this.screen.next>this.screen.size};
  }
  attach(){
    if(this.snapshot().state!=='live')throw new Conflict('The original terminal is not confirmed live.');
    this.lease=randomUUID();this.wake();
    return {id:this.id,lease:this.lease};
  }
  detach(lease:unknown){
    if(this.lease===lease)this.revoke();
  }
  revoke(){
    this.lease=undefined;this.wake();
  }
  private check(lease:unknown){
    if(!this.lease||lease!==this.lease)throw new Conflict('Input belongs to a different view. Return to this terminal explicitly.');
  }
  async read(lease:unknown,after:number):Promise<TerminalScreen>{
    this.check(lease);
    if(after>this.screen.next)throw new Conflict('Output cursor does not belong to this terminal.');
    if(this.active&&after===this.screen.next){
      const change=this.changed.promise;
      await new Promise<void>(resolve=>{
        const timer=setTimeout(resolve,2500);
        void change.then(()=>{clearTimeout(timer);resolve();});
      });
      this.check(lease);
    }
    // On exit the client replaces the live scrollback with the same
    // restricted preview it would see when opening the record later.
    return {terminal:this.snapshot(),...this.screen.read(this.active?after:0)};
  }
  history():TerminalScreen {
    if(this.active)throw new Conflict('This is a live resource. Return to its terminal explicitly.');
    return {terminal:this.snapshot(),...this.screen.read(0)};
  }
  async send(lease:unknown,action:{action:'write';text:string}|{action:'resize';cols:number;rows:number}){
    this.check(lease);
    if(this.snapshot().state!=='live')throw new Conflict('Terminal no longer confirmed live. Input was not sent.');
    // The active view serializes writes. Do not let another request consume
    // its acknowledgement, including during an explicit change of view.
    const input=action.action==='write'?deferred<boolean>():undefined;
    if(input){
      if(this.input)throw new Conflict('Previous terminal input is still being confirmed.');
      this.input=input;
    }
    const sent=new Promise<void>((resolve,reject)=>this.child.stdin.write(JSON.stringify(action)+'\n',error=>error?reject(error):resolve()));
    const [,accepted]=await Promise.all([sent,input?.promise]);
    if(accepted===false)throw new Conflict('Terminal input queue full. Input was not accepted. Return to the terminal to continue.');
  }
  async close(){
    if(this.active&&!this.closing){
      this.closing=true;
      this.revoke();
      this.child.stdin.end();
    }
    await this.ended;
    return this.snapshot();
  }
}
