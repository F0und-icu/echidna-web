import {api,watchScope} from '../api.js';
import type {OperatorScope} from '../../shared/capabilities.js';
import {node,icon,loadingPreview} from '../dom.js';
import {receiptView} from '../conversation/receipt.js';
import {commandOutput} from '../conversation/command-output.js';
import type {CommandReceipt, OutputReply} from '../../shared/conversation.js';

type Report={scope:OperatorScope;rows:CommandReceipt[]};

export function commandHistory(root:HTMLElement) {
  let generation=0,stopChecking:(()=>void)|undefined;
  function clear(){
    generation++;
    stopChecking?.();
    root.replaceChildren();
  }
  async function show(session:string|null,worker?:string){
    clear();
    if(!session){
      root.append(node('p','term-note','Open a conversation to inspect its command receipts.'));
      return;
    }
    const ticket=generation;
    const target:Record<string,string>={session};
    if(worker)target.worker=worker;
    const path=(worker?'/api/missions/command-receipts?':'/api/command-receipts?')+new URLSearchParams(target);
    const output=worker?'/api/missions/output?':'/api/command-output?';
    root.append(loadingPreview('Reading local receipts…'));
    function unavailable(error:unknown){
      if(generation!==ticket)return;
      clear();
      root.append(node('p','term-error',error instanceof Error?error.message:String(error)));
    }
    try{
      const {rows,scope}=await api<Report>(path);
      if(generation!==ticket)return;
      const counts=node('div','term-counts');
      const zeros=rows.filter(r=>r.direct_process==='exited'&&r.exit_code===0).length;
      const nonzero=rows.filter(r=>r.direct_process==='exited'&&r.exit_code!==null&&r.exit_code!==0).length;
      const uncertain=rows.filter(r=>r.direct_process==='unconfirmed').length;
      const count=new Set(rows.map(r=>r.call_id)).size;
      counts.append(node('strong','',count+(count===1?' call':' calls')),
        node('span','',rows.length+(rows.length===1?' entry':' entries')),
        node('span','term-zero',zeros+' exited with 0'));
      if(nonzero)counts.append(node('span','term-nonzero',nonzero+' non-zero'));
      if(uncertain)counts.append(node('span','term-uncertain',uncertain+' unconfirmed'));
      const caption=node('p','term-note','Read only · Direct processes and recorded batch members. Resume never reruns a command.');
      const heading=node('header','term-history-heading');
      const source=node('div','term-source');
      source.append(icon('archive'),node('strong','','Command receipts'),node('code','',session));
      heading.append(source,counts,caption);
      const list=node('div','term-receipts');
      if(!rows.length)list.append(node('p','term-note','No commands recorded in this conversation.'));
      const groups=new Map<string,HTMLElement>();
      for(const row of rows) {
        let card=groups.get(row.call_id);
        if(!card){
          card=node('article','term-call');
          const title=node('header');
          title.append(icon('terminal'),node('strong','',row.child_index===null?'run_command':'run_commands'),node('code','',row.call_id));
          card.append(title);groups.set(row.call_id,card);list.prepend(card);
        }
        const member=node('section','term-member');
        if(row.child_index!==null)member.append(node('span','term-index',String(row.child_index+1).padStart(2,'0')));
        member.append(receiptView(row));
        if(row.capture!=='missing'){
          const details=node('details','term-preview');
          details.append(node('summary','','Output preview'));
          const load=commandOutput(details,{role:'tool',name:row.child_index===null?'run_command':'run_commands',
            state:null,stage:'recorded',text:'',time:null,call_id:row.call_id,index:row.child_index??undefined},
            (call,index)=>api<OutputReply>(output+new URLSearchParams({...target,call,preview:'1',
              ...(index===null?{}:{child:String(index)})})),row);
          details.ontoggle=()=>{if(details.open)void load();};
          member.append(details);
        }
        card.append(member);
      }
      root.replaceChildren(heading,list);
      stopChecking=watchScope(path+'&check=1',scope,unavailable);
    }catch(error){unavailable(error);}
  }
  return {show,clear};
}
