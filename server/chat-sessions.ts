import type {ConversationCursor} from '../shared/conversation.js';
import {Conflict} from './errors.js';
import {WorkspaceClosing} from './cli/runtime.js';
import type {SessionLifecycleInput} from './storage/session-lifecycle.js';
import {Workbench} from './workbench.js';

/** Foreground selection belongs to the workspace. Each running Chat keeps
 * its own process, transcript, configuration queue and recovery boundary. */
export class ChatSessions {
  current: Workbench;
  private background = new Set<Workbench>();
  private opening?: Workbench;
  private closing = false;
  private navigation: Promise<unknown> = Promise.resolve();

  constructor(private readonly root:Workbench) { this.current=root; }

  private parked(id:unknown) {
    return [...this.background].find(chat=>chat.runtime.session===id);
  }

  // A native Agent may call its own reload URL after the operator has moved on.
  reloadOwner(id:unknown) { return this.parked(id)??this.current; }

  state(cursor?:ConversationCursor|null,display=cursor===undefined?undefined:this.current.runtime.conversation(cursor)) {
    const state=this.current.state();
    state.revision=this.root.events.revision;
    for(const chat of this.background) {
      const row=state.sessions.find(item=>item.id===chat.runtime.session);
      const status=chat.chatStatus();
      if(row&&(status!=='done'||chat.background==='task'))row.background=status;
    }
    if(cursor?.reports&&cursor.reports===state.reportRevision) {
      const {requests,usage,mediaUsage,...rest}=state;
      return {...rest,...display,reportsUnchanged:true};
    }
    return display?{...state,...display}:state;
  }

  private exclusive<T>(action:()=>Promise<T>) {
    const next=this.navigation.then(()=>{
      if(this.closing)throw new WorkspaceClosing();
      return action();
    });
    this.navigation=next.catch(()=>undefined);
    return next;
  }

  // Match the eight retained browser views. Never evict work, live processes
  // or a Session whose recovery or configuration needs operator attention.
  private async makeRoom(target:Workbench|undefined,parkingIdle:boolean) {
    const idle=[...this.background].filter(chat=>chat!==target&&chat.chatStatus()==='done');
    const excess=idle.length+(parkingIdle?1:0)-7;
    for(let i=0;i<excess;i++){
      await idle[i].closeIdle('switch');
      this.background.delete(idle[i]);
    }
  }

  switch(id:string|null,reopen:boolean,revision?:string,cursor?:ConversationCursor|null) {
    return this.exclusive(async()=>{
      const previous=this.current, runtime=previous.runtime;
      const reply=()=>cursor===undefined?{ok:true}:this.state(cursor);
      if(reopen){await previous.switch(id,true,revision);return reply();}
      if(id!==null&&id===runtime.session&&runtime.active)return reply();
      const target=id===null?undefined:this.parked(id);
      const idle=previous.chatStatus()==='done';
      // A saved reopen-only change must still take effect on the next visit.
      const keep=runtime.active&&(!idle||runtime.configuration.read().revision===runtime.appliedRevision);
      const open=(chat:Workbench)=>id===null?chat.newChat(revision):chat.switch(id,false,revision);
      if(!target&&!keep){await open(previous);return reply();}

      let incoming:Workbench;
      if(target){
        if(target.chatStatus()==='done'){
          const saved=target.runtime.configuration.read().revision;
          if(revision!==undefined&&revision!==saved)throw new Conflict('The saved settings changed before the session could reopen.');
          if(saved!==target.runtime.appliedRevision)await target.switch(id,true,revision);
        }
        await this.makeRoom(target,keep&&idle);
        if(!keep)await previous.closeIdle('switch');
        incoming=target;
      }else{
        // Startup observations belong to the new Chat. Publish one change
        // when it is ready, without refreshing the previous Chat mid-switch.
        const next:Workbench=new Workbench(runtime.binary,runtime.project,runtime.config,this.root.archive,this.root.demo,
          ()=>{if(this.opening!==next)this.root.events.changed();},runtime.history,this.root.sharedResources);
        next.agentReloadUrl=this.root.agentReloadUrl;
        this.opening=next;
        try {
          await open(next);
          await this.makeRoom(undefined,keep&&idle);
          incoming=next;
        }catch(error){
          await next.runtime.close();
          throw error;
        }finally{this.opening=undefined;}
      }
      // Validate a retained cursor before changing which Chat receives input.
      const display=cursor===undefined?undefined:incoming.runtime.conversation(cursor);
      this.background.delete(incoming);
      incoming.background=false;
      this.current=incoming;
      if(keep){
        previous.background=idle?'idle':'task';
        this.background.add(previous);
      }
      this.root.events.changed();
      return display?this.state(cursor,display):{ok:true};
    });
  }

  manage(input:SessionLifecycleInput) {
    return this.exclusive(async()=>{
      const owner=this.parked(input.id)??this.current;
      try {return await owner.manageSession(input);}
      finally {
        // A released driver cannot be reused, even if a dependency then blocks deletion.
        if(!owner.runtime.active)this.background.delete(owner);
      }
    });
  }

  releaseForReset() {
    return this.exclusive(async()=>{
      const chats=[...this.background,this.current];
      const busy=chats.find(chat=>chat.chatStatus()==='running');
      if(busy)throw new Conflict('Wait for Chat '+busy.runtime.session+' to finish before resetting the Project.');
      for(const chat of chats) {
        await chat.closeIdle('switch');
        this.background.delete(chat);
      }
    });
  }

  beginShutdown() {
    this.closing=true;
    this.opening?.runtime.beginShutdown();
    for(const chat of [...this.background,this.current])chat.runtime.beginShutdown();
  }

  async close() {
    await this.navigation;
    // The original owner is also closed by main after HTTP teardown.
    await Promise.all([...this.background,this.current].filter(chat=>chat!==this.root).map(chat=>chat.runtime.close()));
  }
}
