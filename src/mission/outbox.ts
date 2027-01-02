import type {InboxMessage} from '../../shared/mission.js';
import {icon,node} from '../dom.js';

const phases={sending:'Sending',queued:'Queued',sent:'Syncing',unknown:'Unconfirmed',cancelled:'Cancelled'};

function preview(text:string,file?:string) {
  const row=node('details','mission-pending'),summary=node('summary'),status=node('strong'),body=node('pre');
  summary.append(icon('timing'),status,node('span','mission-pending-text',text.slice(0,240)));
  if(file)summary.append(node('span','mission-pending-file',file));
  summary.append(icon('chevron'));
  row.append(summary,body);
  row.ontoggle=()=>{body.textContent=row.open?(file?file+'\n':'')+text:'';};
  function show(phase:keyof typeof phases) {
    if(row.dataset.phase===phase)return;
    row.dataset.phase=phase;
    status.textContent=phases[phase];
  }
  return {row,show};
}

/** The current commander's sends are separate from the authoritative transcript. */
export class MissionOutbox {
  readonly element=node('div','mission-outbox');
  queued=0;
  private posting?:ReturnType<typeof preview>;
  private pending=new Map<string,ReturnType<typeof preview>>();
  private displayed=new Set<string>();

  constructor(readonly worker:string,readonly session:string|null) {
    this.element.setAttribute('aria-label','Outgoing messages');
    this.element.setAttribute('role','status');
    this.element.setAttribute('aria-atomic','false');
  }

  get sending(){return !!this.posting;}

  start(text:string,file?:string) {
    if(this.pending.size)this.element.scrollTop=0;
    this.posting=preview(text,file);
    this.posting.show('sending');
    this.element.prepend(this.posting.row);
  }

  finish(id?:string) {
    const item=this.posting!;
    this.posting=undefined;
    // Failed requests keep their draft. A live echo can also beat its POST receipt.
    if(id===undefined||this.displayed.has(id)){item.row.remove();return;}
    item.show('queued');
    this.pending.set(id,item);
  }

  sync(inbox:InboxMessage[]) {
    this.queued=0;
    for(const message of inbox){
      if(message.worker!==this.worker)continue;
      if(message.operatorSession!==undefined){
        if(message.operatorSession!==this.session)continue;
        if(message.kind==='operator')this.observe(message);
      }
      if(message.state==='queued')this.queued++;
    }
  }

  private observe(message:InboxMessage) {
    if(this.displayed.has(message.id))return;
    let item=this.pending.get(message.id);
    if(!item) {
      // Restore unresolved inputs after reload. While posting we do not yet
      // know which incoming ID belongs to the local draft.
      if(this.posting||message.state!=='queued'&&message.state!=='unknown')return;
      item=preview(message.text,message.attachment?.name);
      this.pending.set(message.id,item);
      this.element.prepend(item.row);
    }
    item.show(message.state);
  }

  displayedInput(id:string) {
    this.displayed.add(id);
    this.pending.get(id)?.row.remove();
    this.pending.delete(id);
  }
}
