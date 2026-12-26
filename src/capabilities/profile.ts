import type {Activity,DocumentSubject,Evidence,Gap,Model,Quality,Subject} from '../../shared/capabilities.js';
import {icon,node,readable} from '../dom.js';

export const labels={activity:'Activities',model:'Models',document:'Documents'};
export const symbols={activity:'capabilities',model:'grid',document:'guidance'};
export const stamp=(time:string|null)=>time?new Date(time).toLocaleString(undefined,{month:'short',day:'numeric',year:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'}):'Unknown';
const number=(n:number|null)=>n===null?'Unknown':n.toLocaleString();
const yes=(allowed:boolean|null)=>allowed===null?'Unconfirmed':allowed?'Allowed':'Denied';
const display=(v:unknown):string=>v==null?'Unknown':typeof v==='boolean'?v?'Yes':'No':typeof v==='number'?number(v):
  Array.isArray(v)?v.map(display).join(', '):typeof v==='object'?JSON.stringify(v):String(v);
export const short=(s:string)=>s.length>32?s.slice(0,12)+'…'+s.slice(-7):s;
const note=(text:string)=>node('p','cap-note',text);
export function badge(value:string){
  const el=node('span','cap-badge',readable(value));
  el.dataset.tone=['recent_success','checked','confirmed','complete','current','success'].includes(value)?'positive':
    ['conflict','unreadable','credential_restricted','rate_limited','image_rejected','stale','recent_failure','superseded'].includes(value)?'attention':'quiet';
  return el;
}

function group(title:string, ...content:Node[]){
  const section=node('section','cap-group');
  section.append(node('h3','',title),...content);
  return section;
}
function rows(fields:[string,unknown][]){
  const list=node('dl','cap-rows');
  for(const [name,value] of fields)list.append(node('dt','',name),node('dd','',display(value)));
  return list;
}
function disclosure(title:string,...children:Node[]){
  const details=node('details','cap-disclosure');
  details.append(node('summary','',title),...children);
  return details;
}

function gaps(items:Gap[]){
  const el=node('div','cap-gaps');
  for(const item of items){
    const row=node('div');
    row.append(node('strong','',readable(item.field)),badge(item.reason),note(item.needs));
    el.append(row);
  }
  return el;
}

function quality(q:Quality){
  const el=node('div','cap-quality');
  if(!q.outputs){
    el.append(note('No matching deliveries. Accuracy remains unknown.'));
    return el;
  }
  const metrics=node('div','cap-metrics');
  for(const [name,n,d] of [
    ['Format valid',q.schema_valid,q.schema_known],['Correct when checked',q.correct_among_checked,q.checked],['Check coverage',q.checked,q.outputs]
  ] as const){
    const stat=node('div'),value=node('strong','',d?number(n):'—');
    if(d)value.append(node('small','',' / '+number(d)));
    stat.append(node('span','',name),value);
    if(d){
      const meter=node('progress');meter.max=d;meter.value=n;meter.setAttribute('aria-label',name);stat.append(meter);
    }
    metrics.append(stat);
  }
  el.append(metrics);
  if(q.schema_known!==q.outputs)el.append(note('Format reported on '+number(q.schema_known)+' of '+number(q.outputs)+' deliveries.'));
  if(q.correct_bounds&&q.accuracy_all===null)el.append(note('Overall accuracy unknown · '+number(q.unreviewed)+' unchecked. '+
      'Between '+number(q.correct_bounds[0])+' and '+number(q.correct_bounds[1])+' of '+number(q.outputs)+' could be correct.'));
  if(q.conflicts.length)el.append(note('Conflicting checks on '+q.conflicts.join(', ')));
  el.append(note(stamp(q.first_sample)+' – '+stamp(q.last_sample)));
  return el;
}

function model(el:HTMLElement,{data:d,revision}:Model){
  const service=d.service,last=service.last;
  const info=group('Channel activity',rows([
    ['Authorization',yes(d.authorization)],['Last observation',last?readable(last.outcome)+' · '+stamp(last.observed_at):'None yet'],
    ['Last success',stamp(service.last_success)],['Valid until',stamp(last?.valid_until??null)],['Attempts',service.attempts],
    ['Reported tokens',number(service.input_tokens)+' in  /  '+number(service.output_tokens)+' out'],
    ['Latency',service.last_latency_ms===null?'Unknown':number(service.last_latency_ms)+' ms'+(service.previous_latency_ms===null?'':' · previous '+number(service.previous_latency_ms)+' ms')],
  ]));
  if(last && service.current==='unconfirmed')info.prepend(note('The last result does not confirm current availability.'));
  const table=node('table','cap-comparison');
  const head=table.createTHead().insertRow();
  for(const text of ['Capability','Configured','Declared'])head.append(node('th','',text));
  const body=table.createTBody();
  for(const [label,configured,declared] of [
    ['Text input',d.configured?.text_input,d.declared?.input_modalities?.includes('text')],
    ['Image input',d.configured?.image_input,d.declared?.input_modalities?.includes('image')],
    ['Context window',d.configured?.context_window,d.declared?.context_window],
    ['Reasoning effort',d.configured?.reasoning_effort,d.declared?.default_reasoning_level],
    ['Tool calls',d.configured?.tool_call,null],['Structured output',d.configured?.structured_output,null],
    ['Hosted image generation',d.configured?.hosted_image_generation,null],
    ['Image API',d.configured?.image_generation,null]
  ] as const){
    const row=body.insertRow();
    row.append(node('th','',label),node('td','',display(configured)),node('td','',display(declared)));
  }
  const sources=group('Capability sources',table);
  const summary=node('div','cap-line');
  summary.append(badge(d.catalog.state),note('Last complete catalog · '+stamp(d.catalog.complete_at)));
  sources.append(summary);
  if(d.catalog.state==='unreadable')sources.append(note('Catalog sync incomplete. Declarations reflect the last complete catalog only.'));
  sources.append(disclosure('Identity and configuration',rows([
    ['Provider',d.provider],['Protocol',d.protocol],['Channel',d.channel],['Version',d.identity?revision:'Unverified · '+revision],
    ['Mapping',d.mapping],['Configuration',d.config_id],['Configuration observed',stamp(d.configured_at??null)],
    ['Catalog checked',stamp(d.catalog.checked_at)],['Image editing',d.configured?.image_edit],
    ['Speech generation',d.configured?.speech_generation],['Transcription',d.configured?.audio_transcription],
  ])));
  el.append(sources,info);
  if(d.public.length){
    const refs=group('Public references');
    for(const {state,claim} of d.public)refs.append(badge(state),rows([[claim.metric,claim.result],['Conditions',claim.condition]]));
    el.append(refs);
  }
}

function documentProfile(el:HTMLElement,doc:DocumentSubject){
  const fields=group('Field checks');
  for(const [name,fact] of Object.entries(doc.data.fields)){
    const item=node('div','cap-field');
    item.append(node('span','',readable(name)),node('strong','',fact.value??'—'),badge(fact.state));
    fields.append(item);
    if(fact.last_known)fields.append(note('Last checked value · '+fact.last_known.value+' · '+stamp(fact.last_known.observed_at)));
    if(fact.evidence_refs.length)fields.append(note('Evidence · '+fact.evidence_refs.join(', ')));
  }
  if(!Object.keys(doc.data.fields).length)fields.append(note('This original has no registered checks.'));
  el.append(fields,disclosure('Original revision',rows([['File ID',doc.subject_id],['SHA-256',doc.revision]])));
}

function activity(el:HTMLElement,{data:d}:Activity){
  const spec=d.definition;
  const target=node('div','cap-field');
  target.append(node('span','',spec.document+' · '+readable(spec.field)),node('strong','',d.fact.value??'—'),badge(d.fact.state));
  el.append(group('Project results',quality(d.quality)),
    group('Acceptance criteria',target,rows([['Input',spec.condition+' · '+spec.modality],['Expected output',spec.output],
      ['Verification',spec.acceptance],['Rule',spec.rule_version],['Original',short(d.document_revision)]])));
  const models=group('By model',note('Only independently attributable deliveries under these conditions are included.'));
  for(const profile of d.models){
    const {alias,provider,attribution,declared_input,authorization,service,unknown}=profile;
    const title=alias+' · '+provider;
    const section=disclosure(title,rows([['Version',attribution.revision],['Configuration',attribution.config_id],
      ['Input declared',display(declared_input)],['Permission',yes(authorization)],['Service',readable(service)]]),
      quality(profile.quality),gaps(unknown));
    section.querySelector('summary')!.append(badge(service));
    models.append(section);
  }
  el.append(models);
  if(d.other_cohorts.length){
    const other=group('Other conditions and shared work');
    for(const c of d.other_cohorts)other.append(disclosure(readable(c.applicability)+' · '+c.condition+' · '+c.rule_version,
      rows([['Attribution',c.attribution?.revision??'Project'],['Configuration',c.attribution?.config_id]]),quality(c.quality)));
    el.append(other);
  }
}

export function profile(subject:Subject){
  const el=node('div','cap-profile');
  switch(subject.kind){
    case 'model':model(el,subject);break;
    case 'document':documentProfile(el,subject);break;
    case 'activity':activity(el,subject);break;
  }
  if(subject.unknown.length)el.append(group('Missing evidence',gaps(subject.unknown)));
  return el;
}

export function evidence(records:Evidence[]){
  const panel=node('div','cap-evidence'),list=node('div');
  if(!records.length)panel.append(note('No observations for this subject yet. Configuration and catalog details are in the profile.'));
  let offset=0,shown=records;
  const kinds=new Set(records.map(r=>r.claim.kind));
  if(kinds.size>1){
    const filters=node('div','cap-line cap-filters');
    filters.setAttribute('role','group');filters.setAttribute('aria-label','Evidence type');
    for(const kind of ['all',...kinds]){
      const option=node('button','cap-button',kind==='all'?'All evidence':readable(kind));
      option.setAttribute('aria-pressed',String(kind==='all'));
      option.onclick=()=>{
        for(const b of filters.querySelectorAll('button'))b.setAttribute('aria-pressed',String(b===option));
        shown=kind==='all'?records:records.filter(r=>r.claim.kind===kind);
        offset=0;list.replaceChildren();page();
      };
      filters.append(option);
    }
    panel.append(filters);
  }
  panel.append(list);
  const more=node('button','small-button','Show more evidence');
  function page(){
    more.remove();
    const end=Math.min(shown.length,offset+20);
    for(;offset<end;offset++){
      const r=shown[offset], c=r.claim;
      const fields:[string,unknown][]=[['Event',r.event_id],['Source',readable(r.source_kind)],['Reference',r.source_ref],
        ['Observed',stamp(r.observed_at)],['Recorded',stamp(r.recorded_at)]];
      if(r.valid_until)fields.push(['Valid until',stamp(r.valid_until)]);
      if(r.supersedes)fields.push(['Corrects',r.supersedes]);
      for(const [key,value] of Object.entries(c)){
        if(key==='kind'||value===null)continue;
        if(typeof value==='object'){
          for(const [name,part] of Object.entries(value))fields.push([readable(key)+' · '+readable(name),part]);
        }else fields.push([readable(key),value]);
      }
      if(r.dependency_refs.length)fields.push(['Depends on',r.dependency_refs]);
      const title=readable(c.kind)+' · '+String(c.field??c.sample_id??c.outcome??r.event_id);
      const item=disclosure(title,rows(fields));
      const summary=item.querySelector('summary')!;
      summary.prepend(icon('path'));
      summary.append(badge(r.freshness));
      if(c.kind==='field')summary.append(node('strong','',display(c.value)));
      list.append(item);
    }
    if(offset<shown.length)list.append(more);
  }
  more.onclick=page;
  page();
  return panel;
}
