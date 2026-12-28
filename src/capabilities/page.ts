import type {CapabilitySnapshot,Change,Subject} from '../../shared/capabilities.js';
import type {TerminalReport} from '../../shared/terminal.js';
import {api,requireSameScope,watchScope} from '../api.js';
import {at,icon,loadingPreview,node,readable,revealPaperContent,selectControl} from '../dom.js';
import {badge,evidence,labels,profile,stamp,symbols} from './profile.js';

function button(label:string,action:()=>void,symbol?:string){
  const el=node('button','cap-button');
  el.type='button';el.onclick=action;
  if(symbol)el.append(icon(symbol));
  el.append(node('span','',label));
  return el;
}
function errorNotice(cause:unknown,retry:()=>void){
  const box=node('div','cap-error');
  box.setAttribute('role','alert');
  box.append(node('span','',cause instanceof Error?cause.message:String(cause)),button('Retry',retry,'refresh'));
  return box;
}
function identity(s:Subject){
  switch(s.kind){
    case 'model':{
      const {provider,identity,declared,configured}=s.data;
      if(identity)return provider+' · '+identity.version;
      const context=configured?.context_window??declared?.context_window;
      return [provider,context?context.toLocaleString()+' ctx':'',declared?.input_modalities?.map(readable).join(' + ')].filter(Boolean).join(' · ');
    }
    case 'activity':return s.data.definition.condition+' · '+s.revision;
    case 'document':return s.subject_id.slice(9)+' · '+s.revision.slice(0,8);
  }
}
function changedValue(value:unknown):string{
  if(value===null)return 'Unknown';
  if(Array.isArray(value))return value.map(changedValue).join(', ')||'None';
  return typeof value==='object'?JSON.stringify(value):String(value);
}
function historyItem(change:Change,open:()=>void){
  const el=node('article','cap-change');
  const heading=button(change.display_name,open,'path');
  const row=node('div','cap-line');
  row.append(heading,node('small','','#'+change.generation+' · '+stamp(change.at)));
  const states=node('div','cap-line');
  if(change.before&&change.before.state!==change.after.state)states.append(badge(change.before.state),node('span','','→'));
  states.append(badge(change.after.state),node('strong','',readable(change.reason)));
  el.append(row,states);
  const cause=change.cause;
  if(cause)el.append(node('p','cap-note',cause.event_id+(cause.supersedes?' corrected '+cause.supersedes:'')+
    ' · '+stamp(cause.observed_at)+' · '+cause.source_ref));
  if(change.differences.length){
    const table=node('table','cap-comparison cap-differences'),head=table.createTHead().insertRow();
    for(const label of ['Changed field','Before','After'])head.append(node('th','',label));
    const body=table.createTBody();
    for(const {field,before,after} of change.differences){
      const entry=body.insertRow();
      entry.append(node('th','',field.split('.').map(readable).join(' · ')),node('td','',changedValue(before)),node('td','',changedValue(after)));
    }
    el.append(table);
  }
  return el;
}

export function setupCapabilities(root:HTMLElement,openTerminals:(history:boolean)=>void,target?:{worker:string;session:string}){
  const read=(params:Record<string,string>={})=>{
    const query=new URLSearchParams({...target,...params});
    return api<CapabilitySnapshot>((target?'/api/missions/capabilities':'/api/capabilities')+(query.size?'?'+query:''));
  };
  const stage=node('div','cap-stage'),header=node('header','cap-header'),info=node('div','cap-info');
  const toolbar=node('div','cap-toolbar'),content=node('div','cap-content');
  const profiles=button('Profiles',()=>void show(),'capabilities');
  const timeline=button('Changes',()=>void showChanges(),'timing');
  const refresh=button('Refresh',()=>void show(),'refresh');
  const runtime=button('Runtime',()=>void showRuntime(),'terminal');
  const receipts=button('Receipts',()=>openTerminals(true),'archive');
  receipts.hidden=runtime.hidden=true;
  let scopeCheck:(()=>void)|undefined;
  function stopChecking(){
    scopeCheck?.();
    receipts.hidden=runtime.hidden=true;
  }
  function unavailable(error:unknown){
    hide();content.append(errorNotice(error,()=>void show()));
  }
  let snapshot:CapabilitySnapshot|undefined,selection:string|undefined;
  let request=0,from:number|undefined;
  let command:{subject?:string;since?:number}|undefined;
  function openCommand(text:string){
    const match=/^\/capabilities(?:\s+(?:--since\s+(\d+)|((?:activity|document|model):.+)))?$/.exec(text);
    if(!match||Number(match[1])>4294967295)throw new Error('Use /capabilities [subject-id | --since generation].');
    command={subject:match[2],since:match[1]===undefined?undefined:Number(match[1])};
    at('.workspace-nav [data-view="capabilities"]').click();
  }
  toolbar.append(profiles,timeline,runtime,receipts,refresh);
  header.append(info,toolbar);stage.append(header,content);root.append(stage);
  function context(data:CapabilitySnapshot){
    stopChecking();
    receipts.hidden=runtime.hidden=data.command_resource?.scope_ref!==data.scope;
    const check=target?'/api/missions/command-receipts?'+new URLSearchParams({...target,check:'1'}):'/api/capabilities/scope';
    scopeCheck=watchScope(check,data.operator_scope,unavailable);
    const heading=node('div','cap-line');
    heading.append(node('strong','','Snapshot '+data.generation),node('span','cap-local',target?'Worker project':'Local index'));
    const observed=node('span','cap-note','Updated '+stamp(data.as_of));
    observed.title='Evaluated '+stamp(data.evaluated_at)+' · Rule v'+data.rule_version+' · '+data.scope;
    info.replaceChildren(heading,observed);
  }
  function showStale(data:CapabilitySnapshot){
    context(data);
    const section=node('section','cap-timeline');
    section.append(errorNotice('Current status unknown. '+data.sync_error,()=>void show()),
      node('h3','','Last known · '+stamp(data.as_of)));
    for(const subject of data.last_known!){
      const item=node('details','cap-disclosure');
      item.append(node('summary','',subject.display_name+' · '+identity(subject)),profile(subject));
      section.append(item);
    }
    snapshot=undefined;
    content.replaceChildren(section);
  }
  function active(tab:HTMLButtonElement){
    profiles.setAttribute('aria-pressed',String(tab===profiles));
    timeline.setAttribute('aria-pressed',String(tab===timeline));
    runtime.setAttribute('aria-pressed',String(tab===runtime));
  }
  async function showRuntime(){
    if(!snapshot?.command_resource)return;
    const ticket=++request,session=snapshot.command_resource.session_id;
    active(runtime);
    const query=new URLSearchParams({...target,session,view:'metadata'});
    content.replaceChildren(loadingPreview('Reading Session resources…'));
    try{
      const report=await api<TerminalReport>((target?'/api/missions/':'/api/')+'agent-terminals?'+query);
      if(ticket!==request)return;
      if(report.session!==session)throw new Error('The selected Session changed.');
      requireSameScope(report.scope,snapshot.operator_scope);
      const {terminals,runtime:driver}=report;
      const area=node('section','cap-runtime'),heading=node('header','cap-title'),identity=node('div');
      const mode=driver?.taskSelection;
      identity.append(node('p','cap-eyebrow',target?target.worker:'Chat'),node('h2','',driver?'Session resources':'Recorded resources'),
        node('code','cap-note',session));
      heading.append(identity,node('span','cap-badge',mode==null?'Context selection unconfirmed':
        target?'Context selection · Per instruction':'Context selection · '+(mode?'On':'Off')));
      const group=(title:string,symbol:string)=>{
        const block=node('section','cap-resource'),line=node('h3','cap-line');
        line.append(icon(symbol),title);
        block.append(line);area.append(block);return block;
      };
      const row=(label:string,note:string,status:string)=>{
        const item=node('div','cap-resource-item'),text=node('div');
        text.append(node('strong','',label),node('p','cap-note',note));
        item.append(text,badge(status));return item;
      };
      area.append(heading);
      const ptys=group('Agent terminals','terminal');
      for(const t of terminals){
        const id=t.pid===null?t.id:'PID '+t.pid+' · '+t.id.slice(-9);
        const link=t.parentId?' · Linked to '+t.parentId.slice(-9):'';
        ptys.append(row(t.program,id+link+' · '+readable(t.source)+' · '+stamp(t.observedAt),t.state));
      }
      if(!terminals.length)ptys.append(node('p','cap-note','No terminals recorded in this Session.'));
      ptys.append(button('View terminals',()=>openTerminals(false),'expand'));
      const servers=group('MCP connections','grid');
      if(!driver?.mcp)servers.append(node('p','cap-note','No current connection report.'));
      else if(!driver.mcp.length)servers.append(node('p','cap-note','No MCP servers reported.'));
      else for(const m of driver.mcp)servers.append(row(m.name,readable(m.scope)+' · '+m.transport+' · '+m.tools+' tools',
        m.enabled?m.connection:'disabled'));
      area.append(node('p','cap-note','Last reported for this Session. Refresh to check again. Opening this view starts no processes or connections.'));
      content.replaceChildren(area);revealPaperContent(area);
    }catch(error){if(ticket===request)unavailable(error);}
  }
  function showProfiles(){
    if(!snapshot)return;
    request++;active(profiles);context(snapshot);
    const layout=node('div','cap-layout'),rail=node('aside','cap-directory'),body=node('article','cap-body');
    const search=node('input','cap-search');
    search.type='search';search.placeholder='Find a resource';search.setAttribute('aria-label','Find a resource');
    const list=node('div','cap-list'),select=selectControl('cap-select');
    select.setAttribute('aria-label','Choose a resource');
    const subjects:Subject[]=[];
    const buttons=new Map<string,HTMLButtonElement>();
    for(const kind of ['activity','model','document'] as const){
      const group=snapshot.subjects.filter(s=>s.kind===kind);
      if(!group.length)continue;
      const section=node('section'),label=node('h3','',labels[kind]);
      label.append(node('span','',String(group.length)));section.append(label);
      const options=node('optgroup');options.label=labels[kind];
      for(const s of group){
        subjects.push(s);
        const item=button(s.display_name,()=>choose(s),'');
        item.className='cap-item';item.dataset.status=s.state;
        const text=node('span','cap-item-text');
        text.append(node('strong','',s.display_name),node('small','',identity(s)));
        item.replaceChildren(icon(symbols[s.kind]),text,node('span','cap-dot'));
        item.title=s.display_name+' · '+identity(s)+' · '+readable(s.state);
        buttons.set(s.subject_id,item);
        section.append(item);options.append(new Option(s.display_name+' · '+identity(s),s.subject_id));
      }
      list.append(section);select.append(options);
    }
    select.onchange=()=>choose(subjects.find(s=>s.subject_id===select.value)!);
    search.oninput=()=>{
      const query=search.value.trim().toLowerCase();
      for(const b of buttons.values())b.hidden=!b.title.toLowerCase().includes(query);
      for(const section of list.querySelectorAll('section'))section.hidden=!section.querySelector('button:not([hidden])');
      nothing.hidden=!!list.querySelector('button:not([hidden])');
    };
    const nothing=node('p','cap-note','No matching resources.');nothing.hidden=true;
    rail.append(search,list,nothing,select);
    if(snapshot.unassigned_audits?.length){
      const legacy=node('details','cap-disclosure');
      legacy.append(node('summary','','Unassigned audits'),node('p','cap-note','Missing channel identity. Excluded from current status.'));
      for(const row of snapshot.unassigned_audits)legacy.append(node('p','cap-note',
        row.provider+' · '+row.alias+' · '+row.attempts+' attempts · '+row.with_usage+' with usage · '+stamp(row.last_attempt)));
      rail.append(legacy);
    }
    layout.append(rail,body);content.replaceChildren(layout);
    function choose(s:Subject){
      request++;
      selection=s.subject_id;select.value=selection;
      for(const [key,item] of buttons)item.setAttribute('aria-pressed',String(key===selection));
      const title=node('header','cap-title'),copy=node('div'),line=node('div','cap-line');
      copy.append(node('p','cap-eyebrow',labels[s.kind]+'  /  '+identity(s)),node('h2','',s.display_name));
      const status=badge(s.state);
      if(s.kind==='model'){
        status.prepend('Service · ');
        const {attempts,last}=s.data.service;
        const count=attempts?attempts.toLocaleString()+(attempts===1?' project request':' project requests'):'No project requests yet';
        copy.append(node('p','cap-note',count+(last?' · Last result · '+readable(last.outcome)+' · '+stamp(last.observed_at):'')));
      }
      const result=node('div','cap-result');
      const sources=button('Evidence',()=>void explain(),'path');
      line.append(status,sources);title.append(copy,line);
      const render=()=>{
        request++;sources.querySelector('span')!.textContent='Evidence';sources.onclick=()=>void explain();
        result.replaceChildren(profile(s));
      };
      const explain=async()=>{
        const ticket=++request;
        sources.querySelector('span')!.textContent='Profile';sources.onclick=render;
        result.replaceChildren(loadingPreview('Reading evidence…'));
        try{
          const data=await read({subject:s.subject_id});
          if(ticket!==request)return;
          if(data.stale){showStale(data);return;}
          if(data.scope!==snapshot!.scope||data.generation!==snapshot!.generation){
            snapshot=undefined;
            context(data);
            content.replaceChildren(button('Snapshot changed · Refresh profile',()=>void show(),'refresh'));
            return;
          }
          result.replaceChildren(evidence(data.evidence!));
        }catch(e){
          if(ticket===request)unavailable(e);
        }
      };
      render();body.replaceChildren(title,result);revealPaperContent(result);
      if(body.getBoundingClientRect().top<root.closest('[data-workspace-page]')!.getBoundingClientRect().top)body.scrollIntoView({block:'start'});
    }
    const configured=target&&subjects.find(s=>s.kind==='model'&&s.data.configured);
    if(subjects.length)choose(subjects.find(s=>s.subject_id===selection)??configured??subjects[0]);
    else body.append(node('p','cap-note','No visible resources in this project.'));
  }

  async function showChanges(){
    if(!snapshot)return;
    const ticket=++request;
    active(timeline);
    const panel=node('section','cap-timeline'),form=node('form','cap-line'),input=node('input','cap-from');
    const label=node('label','','Since snapshot ');
    input.type='number';input.min='0';input.max=String(snapshot.generation);input.required=true;
    input.value=String(from??Math.max(0,snapshot.generation-1));
    label.append(input);
    const compare=node('button','cap-button','Compare');compare.type='submit';form.append(label,compare);
    form.onsubmit=event=>{event.preventDefault();from=input.valueAsNumber;void showChanges();};
    const results=node('div');
    results.append(loadingPreview('Comparing snapshots…'));
    panel.append(form,results);content.replaceChildren(panel);
    try{
      const data=await read({since:input.value});
      if(ticket!==request)return;
      if(data.stale){showStale(data);return;}
      context(data);
      const rows=data.changes!;
      input.max=String(data.generation);
      results.replaceChildren(node('p','cap-note',rows.length?rows.length+' changes through snapshot '+data.generation:'No changes since this snapshot.'));
      for(const change of rows)results.append(historyItem(change,()=>{selection=change.subject_id;void show();}));
    }catch(error){if(ticket===request)unavailable(error);}
  }
  async function show(){
    if(root.hidden)return;
    stopChecking();
    const ticket=++request;
    refresh.setAttribute('aria-busy','true');
    content.replaceChildren(loadingPreview('Reading the local index…'));
    info.replaceChildren();
    try{
      const data=await read();
      if(ticket!==request)return;
      if(data.stale){showStale(data);return;}
      if(snapshot&&snapshot.scope===data.scope&&data.generation>snapshot.generation)from=snapshot.generation;
      snapshot=data;
      if(!command&&data.command_resource&&runtime.getAttribute('aria-pressed')==='true'){
        context(data);
        await showRuntime();
        return;
      }
      if(command){
        const {subject,since}=command;
        command=undefined;
        if(subject&&!data.subjects.some(s=>s.subject_id===subject))throw new Error('This resource is unavailable in the current project.');
        selection=subject;
        if(since!==undefined){from=since;await showChanges();return;}
      }
      showProfiles();
    }catch(error){
      if(ticket===request)unavailable(error);
    }finally{refresh.removeAttribute('aria-busy');}
  }
  function hide(){
    stopChecking();
    active(profiles);
    request++;snapshot=undefined;from=undefined;command=undefined;
    content.replaceChildren();info.replaceChildren();
  }
  return {show,hide,openCommand};
}
