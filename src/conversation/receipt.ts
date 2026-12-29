import type {CommandReceipt} from '../../shared/conversation.js';
import {node} from '../dom.js';

const clock=new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'});
export function observationTime(time:string) {
  const stamp=node('time','',Number.isNaN(Date.parse(time))?time:clock.format(new Date(time)));
  stamp.dateTime=time;
  stamp.title=time;
  return stamp;
}

export function processBadge(row:CommandReceipt) {
  if(row.interrupted)return ['Interrupted','interrupted'];
  if(row.direct_process==='not_started')return ['Not started','not_started'];
  if(row.direct_process==='terminated')return ['Terminated','interrupted'];
  if(row.direct_process==='exited'&&row.exit_code!==null)return ['Exit '+row.exit_code,row.exit_code===0?'succeeded':'failed'];
  return ['Unconfirmed','unknown'];
}

export function receiptView(row:CommandReceipt) {
  const box=node('div','command-receipt');
  const [label,state]=processBadge(row);
  box.dataset.state=state;
  const details=node('details','receipt-evidence'),more=node('summary');
  const prefix=row.child_index===null?'':'Batch · ';
  more.append(node('span','',prefix+row.call_summary),observationTime(row.observed_at));
  details.append(more);
  const fields=node('dl');
  for(const [key,value] of [
    ['Coverage',row.coverage==='batch_member'?'This member only':row.coverage==='direct_only'?'Direct process only':'Unknown'],
    ['Project',row.scope_ref],['Source',row.evidence_ref],['Receipt',row.receipt_ref]
  ] as const)if(value)fields.append(node('dt','',key),node('dd','',value));
  details.append(fields);
  box.append(node('strong','',row.summary),details);
  box.setAttribute('aria-label',label+' · '+row.call_summary);
  return box;
}
