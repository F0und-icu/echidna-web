import {randomUUID} from 'node:crypto';
import type {ActivityMessage, ChatMessage, ConversationCursor, Message, SummaryMessage, TimingPoint, ToolFrame} from '../../shared/conversation.js';
import {BadRequest} from '../errors.js';
import type {MediaReference} from '../../shared/media.js';

const now = () => new Date().toISOString();

/** Transient observations for this CLI session. Exported CLI history stays authoritative. */
export class TurnDisplay {
  readonly messages: Message[];
  private id=randomUUID();
  private published=0;
  private checkpoints=new Map<string,TimingPoint>();
  private samples = new Map<string, {message:ActivityMessage;index:number}>();
  private reasoningPart?: {key:object;message:SummaryMessage;index:number};
  private primary?: ActivityMessage;
  private drafts: {message:ChatMessage;index:number}[] = [];
  activity: Message | undefined;

  constructor(history: Message[] = []) {
    this.messages = history;
    this.activity=history.findLast(row=>row.role==='tool'||row.role==='activity'||row.role==='system');
  }

  read(cursor:ConversationCursor|null) {
    let stable=this.messages.length;
    for(const row of this.samples.values())stable=Math.min(stable,row.index);
    for(const row of this.drafts)stable=Math.min(stable,row.index);
    if(this.reasoningPart&&this.reasoningPart.message===this.messages.at(-1))stable=Math.min(stable,this.reasoningPart.index);
    const start=cursor?.id===this.id?cursor.after:0;
    if(start>stable)throw new BadRequest('Conversation cursor extends beyond the stable history.');
    this.published=stable;
    return {messages:this.messages.slice(start),timings:this.timings,conversation:{id:this.id,start,stable,total:this.messages.length}};
  }

  // Media references and structured tool results can follow their first preview.
  // A browser that already retained the preview needs a new cursor in that case.
  private revising(message:Message) {
    if(this.messages.lastIndexOf(message)<this.published){
      this.id=randomUUID();
      this.published=0;
    }
  }

  timing(point:TimingPoint) {
    // Multiple steps can reach the same checkpoint. Show its most recent observation.
    this.checkpoints.delete(point.phase);
    this.checkpoints.set(point.phase,point);
  }

  get timings() { return this.checkpoints.size?[...this.checkpoints.values()]:undefined; }

  system(text: string, state: string | null = null) {
    this.activity={role:'system', text, state, time:now()};
    this.messages.push(this.activity);
  }

  user(text: string, imageName?: string,inboxId?:string) {
    // Capacity actions have no task timing of their own.
    if(text!=='/context'&&text!=='/compact')this.checkpoints.clear();
    this.messages.push({role:'user', text, time:now(), state:null, image_name:imageName,inbox_id:inboxId});
  }

  media(role:'user'|'assistant'|'tool',reference:MediaReference,call:string|null) {
    let message=role==='tool'?this.messages.findLast((row):row is ToolFrame=>row.role==='tool'&&row.call_id===call):
      this.messages.findLast((row):row is ChatMessage=>row.role===role);
    if(role==='assistant'&&(!message||this.messages.lastIndexOf(message)<this.messages.findLastIndex(row=>row.role==='user'))) {
      message={role:'assistant',text:'',time:now(),state:null};this.messages.push(message);
    }
    if(!message)throw new Error('Native media has no matching conversation item.');
    if(!message.media?.some(item=>item.artifact_id===reference.artifact_id)){
      this.revising(message);
      message.media=[...(message.media??[]),reference];
    }
  }

  result(frame:ToolFrame) {
    const existing=this.messages.findLast((row):row is ToolFrame=>row.role==='tool'&&row.call_id===frame.call_id&&row.stage==='recorded');
    if(existing){
      this.revising(existing);
      Object.assign(existing,frame);
    }else this.messages.push(frame);
  }

  reasoning(key: object, text: string, role: SummaryMessage['role']) {
    const existing = this.reasoningPart;
    if (existing?.key === key && existing.message === this.messages.at(-1)) existing.message.text += text;
    else {
      const message: SummaryMessage = {role, text, state:null, time:now()};
      this.reasoningPart = {key, message,index:this.messages.length};
      this.messages.push(message);
    }
  }

  sample(role: string, id: number, state: string) {
    const key = role + '/' + id;
    const label = role === 'primary' ? 'Primary model' : role.replaceAll('_', ' ').replace(/^./, c => c.toUpperCase());
    if (state === 'started') {
      const row: ActivityMessage = {role:'activity', kind:'sample', provider_role:role, request_id:id,
        text:label + ' working', state, time:now()};
      this.samples.set(key, {message:row,index:this.messages.length});
      this.activity=row;
      this.messages.push(row);
      if (role === 'primary') {
        this.primary = row;
        this.drafts = [];
      }
    } else {
      const row = this.samples.get(key)?.message;
      if (row) {
        Object.assign(row, {state, text:label + ' ' + state, finished_at:now()});
        this.samples.delete(key);
        if (row === this.primary) this.primary = undefined;
      }
      if (role === 'primary') {
        if (state === 'completed') for (const draft of this.drafts) draft.message.state = 'sample completed';
        if (state === 'interrupted' || state === 'rejected') {
          for (const draft of this.drafts) draft.message.state = state;
          this.drafts = [];
        }
      }
    }
    return key;
  }

  delta(text: string) {
    if (this.primary) Object.assign(this.primary, {state:'streaming', text:'Writing response'});
    let draft = this.drafts.at(-1)?.message;
    if (!draft || draft !== this.messages.at(-1)) {
      draft = {role:'assistant', state:'draft', time:now(), text:''};
      this.drafts.push({message:draft,index:this.messages.length});
      this.messages.push(draft);
    }
    draft.text += text;
  }

  private finishSamples() {
    for (const row of this.samples.values()) Object.assign(row.message, {state:'unknown', text:'Sample outcome unavailable'});
    this.samples.clear();
    this.primary = undefined;
  }

  turn(state: string) {
    this.finishSamples();
    for (const draft of this.drafts) draft.message.state = state === 'completed' ? null : state;
    this.drafts = [];
    if (state !== 'completed') this.system('Turn ' + state + '.', state);
  }

  disconnect() {
    this.finishSamples();
    this.reasoningPart = undefined;
    for (const draft of this.drafts) if (draft.message.state === 'draft') draft.message.state = 'interrupted';
    this.drafts = [];
  }

  tool(name: string, callId: string, stage: string, status: string | null, text: string) {
    const row: ToolFrame = {role:'tool', name, call_id:callId, stage, state:status ?? stage, text, time:now()};
    // JSONL v1 exposes the child ordinal only in the CLI-owned header.
    const match = stage === 'checkpointed' && name === 'run_commands' && /^\s*├ Tool #\d+ · subcommand (\d+)\/(\d+) ·/.exec(text);
    if (match) Object.assign(row, {index:Number(match[1]) - 1, count:Number(match[2])});
    this.activity=row;
    this.messages.push(row);
  }

  skipped(count: number) {
    this.activity={role:'activity', kind:'previews_skipped', state:null, time:now(), text:count + ' tool previews skipped.'};
    this.messages.push(this.activity);
  }
}
