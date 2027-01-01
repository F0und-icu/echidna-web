import type {TomlTable} from 'smol-toml';
import type {ComposerSettings,TaskVision} from '../../shared/composer.js';
import type {CatalogModel} from '../../shared/model-catalog.js';
import type {WorkItem} from '../../shared/mission.js';
import {hasModelCatalog,providerModels} from '../cli/model-catalog.js';
import {subscriptionCommand} from '../cli/subscription.js';
import {configTable,parseConfig} from '../config.js';
import {BadRequest,Conflict} from '../errors.js';
import {providerSelection,visionRoute} from '../settings/composer.js';
import type {ConfigurationFile} from '../storage/configuration.js';
import {optionalText} from './input.js';
import {latestDeclaration,modelEvidence,qualityEvidence,serviceEvidence,type Evidence} from './model-evidence.js';

export interface ModelContext {
  binary:string; source:string; project:string; resources:ConfigurationFile; file:ConfigurationFile;
}

function modality(value:unknown) {
  if(value!=='text'&&value!=='image')throw new BadRequest('Choose text or image input.');
  return value;
}

function minimum(value:unknown) {
  if(value===undefined)return;
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<1||value>4294967295)
    throw new BadRequest('Use a positive minimum context window in tokens.');
  return value;
}

export function taskRequirements(input:Record<string,unknown>,inputs:string[]):Pick<WorkItem,'input_modality'|'min_context'> {
  const kind=input.input_modality===undefined?undefined:modality(input.input_modality);
  const min=minimum(input.min_context);
  return {...(kind?{input_modality:kind}:inputs.some(path=>/\.(png|jpe?g)$/i.test(path))?{input_modality:'image'}:{}),
    ...(min?{min_context:min}:{})};
}

function requirements(input:Record<string,unknown>) {
  const kind=modality(input.input),vision=optionalText(input.vision_provider,'a dedicated vision provider');
  if(vision&&kind!=='image')throw new BadRequest('Use vision_provider only for image input.');
  const activity=optionalText(input.activity,'an activity ID')?.replace(/^activity:/,'');
  return {kind,vision,activity,minimum:minimum(input.min_context),provider:optionalText(input.provider,'a provider ID'),
    model:optionalText(input.model,'a model ID'),effort:optionalText(input.effort,'a reasoning effort')};
}
type Requirements=ReturnType<typeof requirements>;

function preset(config:TomlTable,id:string) {
  const provider=configTable(configTable(config.providers)[id],'Choose a saved shared provider.');
  const selected=providerSelection(config,provider);
  if(!selected)throw new BadRequest('A shared provider needs a preset model.');
  const mapping=configTable(configTable(config.capability_mappings)[String(provider.capability_mapping)]);
  return {id,provider,mapping,...selected};
}
type Preset=ReturnType<typeof preset>;

async function subscription(ctx:ModelContext,id:string,provider:TomlTable,path:string) {
  if(!provider.codex_subscription&&!provider.chatgpt_subscription)return null;
  const status=await subscriptionCommand(ctx.binary,ctx.project,path,id,new AbortController().signal);
  return status.state;
}

async function discover(ctx:ModelContext,p:Preset,restricted:boolean) {
  const {binary,project,resources}=ctx;
  let login:string|null=null,models:Map<string,CatalogModel>|undefined;
  const blockers:string[]=[];
  if(restricted)return {login,models:undefined,blockers};
  try {
    login=await subscription(ctx,p.id,p.provider,resources.info().path);
    if(login&&login!=='connected')blockers.push(login);
    if(!blockers.length&&hasModelCatalog(p.provider)){
      const list=await providerModels({binary,project},resources,p.id);
      models=new Map(list.map(row=>[row.slug,row]));
    }
  } catch(error) {
    if(!(error instanceof BadRequest))throw error;
    blockers.push(error.message);
  }
  return {login,models,blockers};
}
type Discovery=Awaited<ReturnType<typeof discover>>;

function unsupportedEffort(model:CatalogModel|null|undefined,effort:string|null) {
  const levels=model?.supported_reasoning_levels;
  return effort!==null&&levels&&!levels.some(level=>level.effort===effort);
}

function assess(p:Preset,model:string,effort:string|null,d:Discovery,evidence:Evidence,request:Requirements,secondary:boolean) {
  const image=secondary||request.kind==='image'&&!request.vision;
  const record=d.models?.get(model);
  const declared=record?.input_modalities;
  const service=serviceEvidence(evidence,p.id,model,false,image);
  const blockers=[...d.blockers,...service.blockers],notes:string[]=[];
  if(d.models&&!record)blockers.push('model_not_listed');
  if(!hasModelCatalog(p.provider)&&model!==p.model)blockers.push('model_not_configured');
  if(!p.mapping.text_input||!p.mapping.streaming||(!secondary&&!p.mapping.tool_call))blockers.push('incompatible_role');
  if(declared&&!declared.includes('text'))blockers.push('text_input_missing');
  if(image) {
    if(declared&&!declared.includes('image'))blockers.push('image_input_missing');
    if(!declared&&!blockers.length&&(hasModelCatalog(p.provider)||!p.mapping.image_input))blockers.push('image_input_unverified');
    if(secondary&&!p.mapping.image_input)blockers.push('vision_mapping_missing');
  }
  const levels=record?.supported_reasoning_levels;
  if(unsupportedEffort(record,effort))blockers.push('unsupported_effort');
  if(!blockers.length&&effort!==null&&!levels&&effort!==p.effort)blockers.push('effort_not_advertised');
  const window=record?.context_window??(model===p.model?Number(p.mapping.context_window):null);
  if(!secondary&&request.minimum&&(!window||window<request.minimum))blockers.push('insufficient_context');
  if(service.authorization===null)notes.push('authorization_unverified');
  if(service.service==='unconfirmed')notes.push('inference_unconfirmed');
  if(service.service==='recent_failure')notes.push('recent_request_failed');
  if(!declared&&(record||!hasModelCatalog(p.provider)))notes.push('modalities_not_advertised');
  if(record&&!levels&&effort!==null&&effort===p.effort)notes.push('effort_not_advertised');
  const declared_image=declared?.includes('image')??null;
  const quality=request.vision?null:qualityEvidence(evidence,request.activity,request.kind,p.id,model,effort,window,declared_image);
  if(!secondary&&request.activity&&!quality)notes.push('no_matching_verified_cohort');
  return {provider:p.id,model,effort,context_window:window,declared_image,catalog:d.models?(record?'listed':'missing'):
    hasModelCatalog(p.provider)?'unavailable':'configured',login:d.login,...service,quality,blockers,notes};
}

type Assessment=ReturnType<typeof assess>;
function compare(a:Assessment,b:Assessment) {
  const rank=(row:Assessment)=>row.service==='recent_success'?2:row.service==='recent_failure'?0:1;
  // Compare confirmed correct deliveries over all outputs, then review
  // coverage. This is a lower bound, never an extrapolated accuracy.
  const success=(row:Assessment)=>row.quality?row.quality.correct/row.quality.outputs:0;
  const coverage=(row:Assessment)=>row.quality?row.quality.checked/row.quality.outputs:0;
  return Number(!!a.blockers.length)-Number(!!b.blockers.length)||rank(b)-rank(a)||
    success(b)-success(a)||coverage(b)-coverage(a)||
    (a.service==='recent_success'?(a.latency_ms??Number.MAX_VALUE)-(b.latency_ms??Number.MAX_VALUE):0);
}

export function currentModel(settings:ComposerSettings,config:TomlTable) {
  const live=settings.applied;
  const secondary=settings.vision.route==='secondary_tool';
  const context_window=Number(preset(config,settings.provider).mapping.context_window);
  return {provider:settings.provider,...settings.current,context_window,route:settings.vision.route,
    vision_provider:secondary?settings.vision.provider:null,vision_model:secondary?settings.vision.model:null,
    vision_effort:secondary?settings.vision.current!.effort:null,
    applied:settings.update.status==='applied'&&live?.revision===settings.revision&&live.provider===settings.provider&&
      live.current.model===settings.current.model&&live.current.effort===settings.current.effort&&
      live.vision.route===settings.vision.route&&live.vision.model===settings.vision.model&&
      live.vision.provider===settings.vision.provider&&live.vision.current?.effort===settings.vision.current?.effort};
}

// Local-only recheck after time in the queue. A successful catalog read does
// not establish that the live Session accepts pictures.
export async function checkTaskModel(ctx:ModelContext,settings:ComposerSettings,item:WorkItem,applied?:{path:string;bytes:Buffer}) {
  // A saved-only editor change may be awaiting an explicit reopen. The CLI
  // continues using its previous snapshot, which owns this attempt.
  const live=applied?settings.applied:settings;
  if(!live)throw new Conflict('No running child configuration was confirmed.');
  const image=item.input_modality==='image',direct=live.vision.route==='primary_direct';
  if(image&&!direct&&live.vision.route!=='secondary_tool')
    throw new Conflict('Image input is '+live.vision.route+' for this child Session. Call model_apply with input "image" before publishing.');
  if(applied) {
    const providers=configTable(parseConfig(applied.bytes).providers);
    for(const id of image&&!direct?[live.provider,live.vision.provider!]:[live.provider]) {
      const state=await subscription(ctx,id,configTable(providers[id]),applied.path);
      if(state&&state!=='connected')throw new Conflict('The '+id+' subscription is '+state+'.');
    }
  }
  const data=await modelEvidence(ctx.binary,ctx.source,ctx.resources.info().path,ctx.project,applied?.path??ctx.file.info().path);
  function check(provider:string,model:string,effort:string|null,pictures:boolean) {
    const profile=data.worker.get(provider);
    if(profile?.data.alias!==model)throw new Conflict('The child configuration changed. Check the selected model again.');
    const {blockers}=serviceEvidence(data,provider,model,true,pictures);
    const declared=latestDeclaration(data,profile);
    if(declared===null)blockers.push('model_not_listed');
    if(unsupportedEffort(declared,effort))blockers.push('unsupported_effort');
    if(declared?.input_modalities&&!declared.input_modalities.includes('text'))blockers.push('text_input_missing');
    if(pictures&&(!profile.data.configured!.image_input||
        (declared&&!declared.input_modalities?.includes('image'))))blockers.push('image_input_unverified');
    if(blockers.length)throw new Conflict(provider+'/'+model+' cannot run this task: '+blockers.join(', ')+'. Use model_recommend.');
    const window=Number(profile.data.configured!.context_window);
    return declared?.context_window===undefined?window:Math.min(window,declared.context_window);
  }
  const window=check(live.provider,live.current.model,live.current.effort,image&&direct);
  if(item.min_context&&window<item.min_context)throw new Conflict('The selected model has insufficient context.');
  if(image&&!direct)check(live.vision.provider!,live.vision.model!,live.vision.current!.effort,true);
}

export async function selectModels(ctx:ModelContext,settings:ComposerSettings,action:string,input:Record<string,unknown>) {
  const request=requirements(input),shared=ctx.resources.read(),saved=ctx.file.read();
  if(shared.revision!==settings.resourcesRevision||saved.revision!==settings.revision||
     ((input.revision!==undefined||input.resourcesRevision!==undefined)&&
      (input.revision!==settings.revision||input.resourcesRevision!==shared.revision)))
    throw new Conflict('Model settings changed. Repeat the selection with the latest revisions.');
  const config=parseConfig(Buffer.from(shared.text)),providers=configTable(config.providers);
  if(request.kind==='image'&&!request.vision&&settings.vision.route==='secondary_tool')
    request.vision=settings.vision.provider!;
  const broad=action==='model.recommend'&&!request.provider&&!request.model;
  const ids=broad?[settings.provider,...Object.keys(providers).filter(id=>id!==settings.provider)]:
    [request.provider??settings.provider];
  const primary=ids.filter(id=>!broad||Object.hasOwn(providers,id)).map(id=>preset(config,id))
    .filter(p=>!broad||p.mapping.tool_call&&p.id!==(request.vision??settings.vision.provider));
  if(!primary.length)throw new BadRequest('No shared text provider matches this request.');
  if(primary.some(p=>p.id===(request.vision??settings.vision.provider)))
    throw new BadRequest('Choose distinct providers for the text and dedicated vision roles.');
  const vision=request.vision?preset(config,request.vision):null;
  const savedConfig=parseConfig(Buffer.from(saved.text));
  const previous=settings.vision.provider?preset(savedConfig,settings.vision.provider):null;
  const visual=vision?.id===previous?.id?previous:vision;
  const selected=(p:Preset)=>p.id===settings.provider?settings.current:p;
  const evidence=await modelEvidence(ctx.binary,ctx.source,ctx.resources.info().path,ctx.project,ctx.file.info().path);
  const compareModels=action==='model.recommend'&&!request.model;
  const catalogs=new Map(await Promise.all([...primary,...(vision?[vision]:[])].map(async p=>{
    const dedicated=p===vision;
    const model=dedicated?visual!.model:request.model??selected(p).model;
    const restricted=(dedicated||!compareModels)&&serviceEvidence(evidence,p.id,model,false,
      dedicated||request.kind==='image'&&!vision).blockers.length>0;
    return [p.id,await discover(ctx,p,restricted)] as const;
  })));
  const secondary=vision?assess(vision,visual!.model,visual!.effort,catalogs.get(vision.id)!,evidence,request,true):null;
  const candidates=primary.flatMap(p=>{
    const catalog=catalogs.get(p.id)!,preferred=selected(p);
    const names=new Set([request.model??preferred.model]);
    if(compareModels) {
      names.add(p.model);
      for(const model of catalog.models?.keys()??[])names.add(model);
    }
    return [...names].map(model=>{
      const effort=request.effort??(model===preferred.model?preferred.effort:catalog.models?.get(model)?.default_reasoning_level??p.effort);
      const row=assess(p,model,effort,catalog,evidence,request,false);
      if(secondary) {
        row.blockers.push(...secondary.blockers.map(b=>'vision: '+b));
        row.notes.push(...secondary.notes.map(n=>'vision: '+n));
      }
      // A text task need not change the child's existing image settings. The
      // only incompatible saved mode is direct vision on a text-only model.
      const image=row.declared_image??p.mapping.image_input===true;
      const mode:TaskVision['mode']=secondary?'secondary_tool':request.kind==='image'?'primary_direct':
        settings.vision.mode==='primary_direct'&&!image?'disabled':settings.vision.mode;
      const route=visionRoute(mode,image,!!(secondary||settings.vision.provider));
      const dedicated=route==='secondary_tool'?visual??previous:null;
      return {...row,mode,route,vision_provider:dedicated?.id??null,
        vision_model:dedicated?.model??null,vision_effort:dedicated?.effort??null};
    });
  }).sort(compare).slice(0,5);
  if(ctx.file.read().revision!==settings.revision||ctx.resources.read().revision!==settings.resourcesRevision)
    throw new Conflict('Model settings changed while checking capabilities.');
  const choice=candidates[0],current=currentModel(settings,savedConfig);
  const sameConnection=(id:string)=>evidence.project.get(id)!.data.channel===evidence.worker.get(id)?.data.channel;
  const ready=matchesChoice(current,choice)&&sameConnection(choice.provider)&&(!secondary||sameConnection(secondary.provider));
  const status=choice.blockers.length?'blocked':ready?'ready':'change_required';
  const route:TaskVision={mode:choice.mode};
  if(secondary)route.dedicated={provider:secondary.provider,model:secondary.model,effort:secondary.effort};
  return {route,choice,result:{worker:input.worker,input:request.kind,revision:settings.revision,
    resourcesRevision:settings.resourcesRevision,current,status,candidates,...(secondary?{vision_check:secondary}:{})}};
}

type Choice=Omit<ReturnType<typeof currentModel>,'applied'|'context_window'>&{context_window:number|null};
export function matchesChoice(current:ReturnType<typeof currentModel>,choice:Choice) {
  return current.applied&&current.provider===choice.provider&&current.model===choice.model&&current.effort===choice.effort&&
    (choice.context_window===null||current.context_window===choice.context_window)&&
    current.route===choice.route&&current.vision_provider===choice.vision_provider&&
    current.vision_model===choice.vision_model&&current.vision_effort===choice.vision_effort;
}
