import type {ConversationCursor,ConversationUpdate,Message,TimingPoint} from '../../shared/conversation.js';
import type {SessionReports,WorkspaceState,WorkspaceUpdate} from '../../shared/workbench.js';

/** Retain only the prefix the display producer has confirmed immutable. */
export class ConversationSource {
  messages:Message[]=[];
  timings?:TimingPoint[];
  private cursor?:ConversationCursor;
  private reports?:SessionReports & {reportRevision:string;session:string|null};

  query() {
    const query=new URLSearchParams({messages:'delta'});
    if(this.cursor) {
      query.set('cursor',this.cursor.id);
      query.set('after',String(this.cursor.after));
      if(this.reports)query.set('reports',this.reports.reportRevision);
    }
    return query;
  }

  workspace(update:WorkspaceUpdate&ConversationUpdate):WorkspaceState {
    if('reportsUnchanged' in update) {
      if(this.reports?.reportRevision!==update.reportRevision||this.reports.session!==update.session)
        throw new Error('Workspace update has no matching retained reports.');
      return {...update,...this.reports,messages:this.apply(update)};
    }
    const messages=this.apply(update);
    const {session,reportRevision,requests,usage,mediaUsage}=update;
    this.reports=reportRevision?{session,reportRevision,requests,usage,mediaUsage}:undefined;
    return {...update,messages};
  }

  apply(update:ConversationUpdate) {
    const slice=update.conversation;
    if(!slice) {
      this.timings=update.timings;
      this.cursor=undefined;
      return this.messages=update.messages;
    }
    if(slice.start!==0&&(this.cursor?.id!==slice.id||slice.start>this.messages.length)) {
      throw new Error('Conversation update has no matching retained prefix.');
    }
    if(slice.start+update.messages.length!==slice.total||slice.stable<slice.start||slice.stable>slice.total) {
      throw new Error('Conversation update has an inconsistent boundary.');
    }
    this.timings=update.timings;
    if(slice.start!==this.messages.length||update.messages.length)this.messages=this.messages.slice(0,slice.start).concat(update.messages);
    this.cursor={id:slice.id,after:slice.stable};
    return this.messages;
  }
}
