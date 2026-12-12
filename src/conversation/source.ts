import type {ConversationCursor,ConversationUpdate,Message,TimingPoint} from '../../shared/conversation.js';

/** Retain only the prefix the display producer has confirmed immutable. */
export class ConversationSource {
  messages:Message[]=[];
  timings?:TimingPoint[];
  private cursor?:ConversationCursor;

  query() {
    return new URLSearchParams({messages:'delta',...(this.cursor?{cursor:this.cursor.id,after:String(this.cursor.after)}:{})});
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
