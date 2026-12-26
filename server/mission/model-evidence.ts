import type {CapabilitySnapshot,Model} from '../../shared/capabilities.js';
import {jsonCommand} from '../cli/process.js';
import {Conflict} from '../errors.js';

/** Only native reductions from the source Project and this child participate.
 * Never return the snapshot, document facts, paths or sample IDs to the model. */
async function snapshot(binary:string,project:string,config:string) {
  let raw:Record<string,unknown>;
  try {raw=await jsonCommand(binary,project,config,['capabilities']);}
  catch(cause){throw new Conflict('Cannot read model evidence. Check the local Capabilities source before selecting a model.',{cause});}
  if(raw.schema_version!==1||!Array.isArray(raw.subjects))throw new Conflict('Expected an Echidna capabilities v1 snapshot.');
  if(raw.stale)throw new Conflict('The local Capabilities snapshot is stale. Resolve the sync error before selecting a model.');
  return raw as unknown as CapabilitySnapshot;
}

export async function modelEvidence(binary:string,source:string,shared:string,child:string,config:string) {
  const [project,worker]=await Promise.all([snapshot(binary,source,shared),snapshot(binary,child,config)]);
  // Index once. A provider can publish thousands of aliases.
  const records=new Map<string,Model[]>();
  function index(view:CapabilitySnapshot) {
    const selected=new Map<string,Model>();
    for(const row of view.subjects)if(row.kind==='model') {
      if(row.data.configured)selected.set(row.data.provider,row);
      const key=row.data.channel+':'+row.data.alias;
      const previous=records.get(key);
      if(previous)previous.push(row);
      else records.set(key,[row]);
    }
    return selected;
  }
  return {project:index(project),worker:index(worker),records,activities:project.subjects.filter(s=>s.kind==='activity')};
}

export type Evidence=Awaited<ReturnType<typeof modelEvidence>>;

// A configured alias stays visible even after delisting. Only a completed
// catalog can distinguish absence (null) from no observation (undefined).
export function latestDeclaration(evidence:Evidence,profile:Model) {
  const {provider,channel,alias,catalog,declared}=profile.data;
  const shared=evidence.project.get(provider)?.data;
  const at=shared?.channel===channel?shared.catalog.complete_at:null;
  if(at&&(!catalog.complete_at||Date.parse(at)>Date.parse(catalog.complete_at))) {
    const rows=evidence.records.get(channel+':'+alias)!;
    return rows.find(row=>row.data.catalog.complete_at===at)?.data.declared??null;
  }
  return catalog.complete_at?declared:undefined;
}

export function serviceEvidence(evidence:Evidence,provider:string,model:string,applied:boolean,image:boolean) {
  const scope=applied?evidence.worker:evidence.project;
  const channel=scope.get(provider)?.data.channel;
  if(!channel)throw new Conflict('No current capability mapping for '+provider+'. Read the current settings.');
  const records=evidence.records.get(channel+':'+model)??[];
  const permissions=records.map(m=>m.data.authorization);
  const authorization=permissions.includes(false)?false:permissions.includes(true)?true:null;
  // Success on another Project cannot cancel an active restriction on this channel.
  const blockers:string[]=[];
  if(authorization===false)blockers.push('authorization_denied');
  const services=records.map(m=>m.data.service).filter(s=>s.last)
    .sort((a,b)=>Date.parse(b.last!.observed_at)-Date.parse(a.last!.observed_at));
  const restricted=services.find(s=>s.current==='rate_limited'||s.current==='credential_restricted'||(image&&s.current==='image_rejected'));
  const latest=restricted??services[0];
  if(restricted)blockers.push(restricted.current);
  return {authorization,service:latest?.current??'unconfirmed',valid_until:latest?.last?.valid_until??null,
    latency_ms:latest?.last_latency_ms??null,blockers};
}

export function qualityEvidence(evidence:Evidence,activity:string|undefined,input:string,provider:string,model:string,
    effort:string|null,window:number|null,image:boolean|null) {
  if(!activity)return null;
  const task=evidence.activities.find(a=>a.subject_id==='activity:'+activity);
  if(!task||task.data.definition.modality!==input)return null;
  const preset=evidence.project.get(provider);
  if(!preset?.data.identity||preset.data.alias!==model)return null;
  const config=preset.data.configured!;
  if((config.reasoning_effort??null)!==effort||config.context_window!==window||
    (image!==null&&image!==config.image_input))return null;
  const row=task.data.models.find(m=>m.attribution.model===preset.subject_id&&m.attribution.revision===preset.revision&&
    m.attribution.config_id===preset.data.config_id);
  if(!row||row.quality.conflicts.length||!row.quality.checked)return null;
  const {correct_among_checked:correct,checked,outputs}=row.quality;
  return {correct,checked,outputs};
}
