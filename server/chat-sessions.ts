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

  state() {
    const state=this.current.state();
    state.revision=this.root.events.revision;
    for(const chat of this.background) {
      const row=state.sessions.find(item=>item.id===chat.runtime.session);
      if(row)row.background=chat.chatStatus();
    }
    return state;
  }

  private exclusive<T>(action:()=>Promise<T>) {
    const next=this.navigation.then(()=>{
      if(this.closing)throw new WorkspaceClosing();
      return action();
    });
    this.navigation=next.catch(()=>undefined);
    return next;
  }

  switch(id:string|null,reopen:boolean,revision?:string) {
    return this.exclusive(async()=>{
      const previous=this.current, runtime=previous.runtime;
      if(reopen)return previous.switch(id,true,revision);
      if(id!==null&&id===runtime.session&&runtime.active)return;
      const target=id===null?undefined:this.parked(id);
      const keep=runtime.active&&previous.chatStatus()!=='done';
      const open=(chat:Workbench)=>id===null?chat.newChat(revision):chat.switch(id,false,revision);
      if(!target&&!keep)return open(previous);

      if(target){
        if(!keep)await previous.closeIdle('switch');
        this.background.delete(target);
        target.background=false;
        this.current=target;
      }else{
        const next=new Workbench(runtime.binary,runtime.project,runtime.config,this.root.archive,this.root.demo,
          this.root.events.changed,runtime.history,this.root.sharedResources);
        next.agentReloadUrl=this.root.agentReloadUrl;
        this.opening=next;
        try {
          await open(next);
          this.current=next;
        }catch(error){
          await next.runtime.close();
          throw error;
        }finally{this.opening=undefined;}
      }
      if(keep){
        previous.background=true;
        this.background.add(previous);
      }
      this.root.events.changed();
    });
  }

  manage(input:SessionLifecycleInput) {
    return this.exclusive(async()=>{
      // The native delete operation needs the exclusive project lease.
      if(input.action==='delete') {
        if([...this.background,this.current].some(({runtime})=>runtime.active&&(!runtime.ready||runtime.turnInProgress)))
          throw new Conflict('Wait for the running Chat Sessions to finish before deleting a Session.');
        for(const chat of this.background) {
          await chat.closeIdle();
          this.background.delete(chat);
        }
      }
      const owner=this.parked(input.id)??this.current;
      const result=await owner.manageSession(input);
      if(input.action==='archive')this.background.delete(owner);
      return result;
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
