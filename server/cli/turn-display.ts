import type {ActivityMessage, ChatMessage, Message, SummaryMessage, ToolFrame} from '../../shared/conversation.js';

const now = () => new Date().toISOString();

/** Transient observations for this CLI session. Exported CLI history stays authoritative. */
export class TurnDisplay {
  readonly messages: Message[];
  private samples = new Map<string, ActivityMessage>();
  private reasoningPart?: {key:object;message:SummaryMessage};
  private primary?: ActivityMessage;
  private drafts: ChatMessage[] = [];

  constructor(history: Message[] = []) { this.messages = history; }

  system(text: string, state: string | null = null) {
    this.messages.push({role:'system', text, state, time:now()});
  }

  user(text: string, imageName?: string) {
    this.messages.push({role:'user', text, time:now(), state:null, image_name:imageName});
  }

  reasoning(key: object, text: string, role: SummaryMessage['role']) {
    const existing = this.reasoningPart;
    if (existing?.key === key && existing.message === this.messages.at(-1)) existing.message.text += text;
    else {
      const message: SummaryMessage = {role, text, state:null, time:now()};
      this.reasoningPart = {key, message};
      this.messages.push(message);
    }
  }

  sample(role: string, id: number, state: string) {
    const key = role + '/' + id;
    const label = role === 'primary' ? 'Primary model' : role.replaceAll('_', ' ').replace(/^./, c => c.toUpperCase());
    if (state === 'started') {
      const row: ActivityMessage = {role:'activity', kind:'sample', provider_role:role, request_id:id,
        text:label + ' working', state, time:now()};
      this.samples.set(key, row);
      this.messages.push(row);
      if (role === 'primary') {
        this.primary = row;
        this.drafts = [];
      }
    } else {
      const row = this.samples.get(key);
      if (row) {
        Object.assign(row, {state, text:label + ' ' + state, finished_at:now()});
        this.samples.delete(key);
        if (row === this.primary) this.primary = undefined;
      }
      if (role === 'primary') {
        if (state === 'completed') for (const draft of this.drafts) draft.state = 'sample completed';
        if (state === 'interrupted' || state === 'rejected') {
          for (const draft of this.drafts) draft.state = state;
          this.drafts = [];
        }
      }
    }
    return key;
  }

  delta(text: string) {
    if (this.primary) Object.assign(this.primary, {state:'streaming', text:'Writing response'});
    let draft = this.drafts.at(-1);
    if (!draft || draft !== this.messages.at(-1)) {
      draft = {role:'assistant', state:'draft', time:now(), text:''};
      this.drafts.push(draft);
      this.messages.push(draft);
    }
    draft.text += text;
  }

  private finishSamples() {
    for (const row of this.samples.values()) Object.assign(row, {state:'unknown', text:'Sample outcome unavailable'});
    this.samples.clear();
    this.primary = undefined;
  }

  turn(state: string) {
    this.finishSamples();
    for (const draft of this.drafts) draft.state = state === 'completed' ? null : state;
    this.drafts = [];
    if (state !== 'completed') this.system('Turn ' + state + '.', state);
  }

  disconnect() {
    this.finishSamples();
    this.reasoningPart = undefined;
    for (const draft of this.drafts) if (draft.state === 'draft') draft.state = 'interrupted';
    this.drafts = [];
  }

  tool(name: string, callId: string, stage: string, status: string | null, text: string) {
    const row: ToolFrame = {role:'tool', name, call_id:callId, stage, state:status ?? stage, text, time:now()};
    // JSONL v1 exposes the child ordinal only in the CLI-owned header.
    const match = stage === 'checkpointed' && name === 'run_commands' && /^\s*├ Tool #\d+ · subcommand (\d+)\/(\d+) ·/.exec(text);
    if (match) Object.assign(row, {index:Number(match[1]) - 1, count:Number(match[2])});
    this.messages.push(row);
  }

  skipped(count: number) {
    this.messages.push({role:'activity', kind:'previews_skipped', state:null, time:now(), text:count + ' tool previews skipped.'});
  }
}
