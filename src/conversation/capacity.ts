import type {ConfigurationUpdate} from '../../shared/composer.js';
import type {SessionSettingsDoc} from '../../shared/settings.js';
import type {ContextCapacity,InputRecovery} from '../../shared/workbench.js';
import {api} from '../api.js';
import {node} from '../dom.js';

type View={
  session:string|null; capacity?:ContextCapacity; enabled?:boolean; change?:ConfigurationUpdate|null;
  ready:boolean; recovery?:InputRecovery; locked:boolean;
};
const numbers=new Intl.NumberFormat('en-US');
const phaseLabels={accepted:'Last accepted input',settled:'Next input estimate',refreshed:'Refreshed estimate',
  stopped:'Rejected input',compacting:'Compacting…',compacted:'Compacted',deferred:'Compaction deferred'};
const guards={tools:'Tool definitions',required:'Required context',rendered:'Rendered input',delivery:'Provider continuation',plan:'Input demand'};
const components={tools:'Tools',instructions:'Instructions',memory:'Memory',summary:'Summary',input:'Protected input',history:'History & results',
  updates:'Turn updates',project:'Project facts'};

export function contextCapacity(refresh:()=>Promise<void>,onError:(cause:unknown)=>void,
  control?:(session:string,text:'/context'|'/compact')=>Promise<unknown>,worker?:string) {
  const element=node('div','context-capacity'),trigger=node('button','capacity-trigger'),ring=node('i'),label=node('span');
  const card=node('section','capacity-card'),head=node('div','capacity-head'),status=node('span'),close=node('button','','×');
  const balance=node('strong','capacity-balance'),scale=node('div','capacity-scale'),fill=node('i'),caption=node('div','capacity-caption');
  const detail=node('details'),summary=node('summary','','Input breakdown'),rows=node('dl'),note=node('p');
  const actions=node('div','capacity-actions'),automatic=node('button','capacity-auto'),autoState=node('span');
  const inspect=node('button','','Inspect'),compact=node('button','capacity-compact','Compact now');
  for(const button of [trigger,close,automatic,inspect,compact])button.type='button';
  trigger.setAttribute('aria-label','Context capacity');
  trigger.setAttribute('aria-haspopup','dialog');
  trigger.popoverTargetElement=card;
  trigger.append(ring,label);
  card.popover='auto';
  card.setAttribute('role','dialog');
  card.setAttribute('aria-label','Context capacity');
  close.setAttribute('aria-label','Close capacity details');
  close.onclick=()=>{card.hidePopover();trigger.focus();};
  status.setAttribute('role','status');
  head.append(node('b','','Context'),status,close);
  automatic.setAttribute('role','switch');
  automatic.setAttribute('aria-label','Automatic compaction');
  automatic.append(node('span','','Automatic compaction'),autoState);
  actions.append(inspect,compact);
  scale.append(fill);
  detail.append(summary,rows);
  card.append(head,balance,scale,caption,detail,automatic,note,actions);
  element.append(trigger,card);
  element.hidden=true;
  card.onbeforetoggle=event=>{
    if(event.newState==='open'){
      const rect=trigger.getBoundingClientRect();
      card.style.setProperty('--anchor-x',rect.right+'px');
      card.style.setProperty('--anchor-y',rect.top+'px');
    }
  };
  let view:View, previous='',previousControls='';
  const pendingSessions=new Set<string>();
  function render() {
    if(!view.session)return;
    const pending=pendingSessions.has(view.session);
    const {capacity,enabled,change,locked,recovery,ready}=view;
    const report=capacity?.report,working=capacity?.phase==='compacting';
    const controls=JSON.stringify([enabled,change,locked,recovery,ready,pending,capacity?.phase]);
    const key=JSON.stringify(capacity)??'none';
    if(controls===previousControls&&key===previous)return;
    previousControls=controls;
    const queued=change&&(change.status==='queued'||change.status==='applying')&&change.autoCompact!==undefined&&change.autoCompact!==enabled;
    const unavailable=locked||pending||working;
    automatic.disabled=!control||unavailable||!!recovery||change?.status!=='applied';
    automatic.hidden=enabled===undefined;
    automatic.setAttribute('aria-checked',String(enabled===true));
    automatic.setAttribute('aria-busy',String(!!queued||pending));
    automatic.title=change&&change.status!=='applied'?change.message:'Applies to this Session at the next safe boundary.';
    autoState.textContent=queued?(change.autoCompact?'On next turn':'Off next turn'):enabled?'On':'Off';
    actions.hidden=!control;
    inspect.disabled=unavailable||!ready;
    compact.disabled=inspect.disabled||recovery==='resume';
    compact.title=recovery==='resume'?'Resume the stopped turn first.':'Summarize saved history with the model. Your draft stays here.';
    note.textContent=!control?'Managed by the commander.':working?'Validating a model handoff. The original context stays active until saved.':
      capacity?.phase==='deferred'?'Original context retained. See the Session for details.':
        'Summaries use model requests and may omit details. Your saved history stays intact.';
    if(key===previous)return;
    previous=key;
    status.textContent=capacity?phaseLabels[capacity.phase]:'No estimate yet';
    element.toggleAttribute('data-working',working);
    const ratio=report?report.needed/report.limit:0;
    element.dataset.level=ratio>=.95?'critical':report&&ratio*10000>=report.threshold?'high':'normal';
    element.style.setProperty('--portion',Math.min(100,ratio*100)+'%');
    label.textContent=working?'…':report?Math.floor(ratio*100)+'%':'—';
    const pressure=report&&ratio*10000>=report.threshold&&ratio<1;
    if(pressure)label.textContent+=' · Save progress';
    detail.hidden=scale.hidden=!report;
    if(!report) {
      balance.textContent='No input measured';
      caption.textContent=control?'Inspect the current plan or send a message.':'A local estimate appears after the next input.';
    } else {
      const fmt=numbers.format,remaining=report.limit-report.needed;
      balance.textContent=fmt(Math.abs(remaining))+(remaining<0?' tokens over':' tokens free');
      caption.textContent=guards[report.stage]+' · '+fmt(report.needed)+' / '+fmt(report.limit)+' tokens';
      rows.replaceChildren();
      const row=(name:string,value:number|string)=>rows.append(node('dt','',name),node('dd','',typeof value==='string'?value:fmt(value)));
      for(const [key,name] of Object.entries(components))row(name,report.components[key as keyof typeof components]);
      row('Required fragments',report.required);
      row('Delivery estimate',report.delivery??'Unavailable');
      row('Model window',report.window);
      row('Output / tool reserve',fmt(report.outputReserve)+' / '+fmt(report.toolReserve));
      row('Trigger / target',report.threshold/100+'% / '+report.target/100+'%');
      row('Images / opaque items',fmt(report.images)+' / '+fmt(report.opaque));
      rows.append(node('small','','Local estimates only. Delivery overlaps the plan. Image cost is unknown.'));
    }
    if(pressure)caption.textContent+=' · Save completed work before the next large input.';
    trigger.title=status.textContent+' · '+balance.textContent+' · Context capacity';
    trigger.setAttribute('aria-description',trigger.title);
  }
  async function run(action:(session:string)=>Promise<unknown>) {
    const session=view.session!;
    pendingSessions.add(session);render();
    try {await action(session);}
    catch(cause){onError(cause);}
    finally {pendingSessions.delete(session);render();}
  }
  automatic.onclick=()=>run(async session=>{
    const path=worker?'/api/missions/configuration/settings?'+new URLSearchParams({worker,session}):'/api/settings';
    const saved=await api<SessionSettingsDoc>(path,'PUT',{session,revision:view.change!.revision,
      changes:[{path:['runtime','auto_compact'],value:!view.enabled}]});
    await refresh();
    if(['failed','rejected','pending_reopen'].includes(saved.update.status))throw new Error(saved.update.message);
  });
  inspect.onclick=()=>run(session=>control!(session,'/context'));
  compact.onclick=()=>run(session=>control!(session,'/compact'));
  function update(next:View) {
    if(next.session!==view?.session){
      if(card.matches(':popover-open'))card.hidePopover();
      detail.open=false;
      previous='';
    }
    view=next;
    element.hidden=!next.session;
    render();
  }
  return {element,update};
}
