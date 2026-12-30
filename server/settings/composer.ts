import type {TomlTable, TomlValue} from 'smol-toml';
import {isDeepStrictEqual} from 'node:util';
import type {ComposerEdit, ComposerProvider, ComposerSelection, ComposerSettings, RuntimeSettings, VisionMode, VisionSelection} from '../../shared/composer.js';
import {configTable, parseConfig} from '../config.js';
import {BadRequest, Conflict} from '../errors.js';
import type {ConfigurationFile} from '../storage/configuration.js';
import {savePatchedConfig} from './index.js';
import {tableAt, visionModes} from './schema.js';
import {hasModelCatalog,listedModel,selectCatalogModel,type CatalogRuntime} from '../cli/model-catalog.js';
import {applyMediaSelection,isMediaRole,mediaRoles,mediaSettings} from './media.js';

export function providerSelection(config: TomlTable, provider: TomlTable): ComposerSelection | null {
  if (typeof provider.model !== 'string' || !provider.model.trim()) return null;
  const effort = typeof provider.capability_mapping === 'string'
    ? tableAt(config, ['capability_mappings', provider.capability_mapping, 'reasoning_effort']) : undefined;
  if (effort !== undefined && typeof effort !== 'string') throw new BadRequest('Expected a text reasoning effort in the capability mapping.');
  return {model:provider.model, effort:effort ?? null};
}

/** These omissions have explicit native Runtime defaults; applied input has passed native validation. */
export function runtimeSettings(config: TomlTable,commandMap:boolean): RuntimeSettings {
  const runtime=config.runtime===undefined?{}:configTable(config.runtime);
  return {model_request_limit_per_turn:(runtime.model_request_limit_per_turn??0) as number,
    auto_compact:(runtime.auto_compact??false) as boolean,
    task_selection:!commandMap&&((runtime.task_selection??true) as boolean),
    compaction_reasoning_effort:(runtime.compaction_reasoning_effort??null) as string|null,
    task_selection_reasoning_effort:(runtime.task_selection_reasoning_effort??null) as string|null};
}

export function advance(value: TomlValue, max = (1n << 63n) - 1n) {
  if ((typeof value !== 'number' && typeof value !== 'bigint') || value <= 0) throw new BadRequest('Expected a positive generation.');
  const next = BigInt(value) + 1n;
  if (next > max) throw new BadRequest('The configuration generation cannot be advanced.');
  return next > BigInt(Number.MAX_SAFE_INTEGER) ? next : Number(next);
}

export function isVisionMode(value: unknown): value is VisionMode {
  return visionModes.some(mode => mode === value);
}

export function composerEdit(input:Record<string,unknown>):ComposerEdit {
  const {revision,resourcesRevision,role,mode,provider,model,effort,capability_mapping,useSharedCapabilities}=input;
  if(typeof revision!=='string')throw new BadRequest('Expected the settings revision.');
  if(typeof resourcesRevision!=='string')throw new BadRequest('Expected the shared resources revision.');
  if(role==='hosted_image') {
    if(model!==null&&typeof model!=='string')throw new BadRequest('Expected a hosted image model or null.');
    if(useSharedCapabilities!==undefined&&typeof useSharedCapabilities!=='boolean')throw new BadRequest('Expected a shared capability selection.');
    if(model===null&&useSharedCapabilities)throw new BadRequest('Shared capabilities can only be selected while enabling hosted images.');
    return {role,model,revision,resourcesRevision,...(useSharedCapabilities===undefined?{}:{useSharedCapabilities})};
  }
  if(isMediaRole(role)) {
    if(provider!==null&&typeof provider!=='string'||model!==undefined&&typeof model!=='string'||capability_mapping!==undefined&&typeof capability_mapping!=='string')throw new BadRequest('Expected a media provider, model and capability mapping.');
    return {role,provider,model,capability_mapping,revision,resourcesRevision};
  }
  if(input.manual!==undefined&&input.manual!==true)throw new BadRequest('Expected an explicit manual model selection.');
  const manual=input.manual===true?{manual:true as const}:{};
  if(role==='vision') {
    if(mode==='primary_direct'&&provider===undefined)throw new BadRequest('For primary_direct set provider to null when no dedicated vision provider is selected.');
    if(input.manual&&(!provider||!model))throw new BadRequest('Choose a vision connection and model ID.');
    if(!isVisionMode(mode)||(provider!==null&&typeof provider!=='string')||
      (model!==undefined&&typeof model!=='string')||(effort!=null&&typeof effort!=='string')) {
      throw new BadRequest('Expected an image route and a vision model selection.');
    }
    return {role,revision,resourcesRevision,mode,provider,model,effort,...manual};
  }
  if((role!==undefined&&role!=='text')||typeof provider!=='string'||typeof model!=='string'||
    (effort!==null&&typeof effort!=='string'))throw new BadRequest('Expected a model selection and its settings revision.');
  return {revision,resourcesRevision,provider,model,effort,...manual};
}

// Mirror the CLI's image route in domain/profile.rs using the profile's declared capabilities.
export function configuredVision(config: TomlTable, profile: TomlTable) {
  const mode = profile.vision_mode;
  if (!isVisionMode(mode)) throw new BadRequest('Expected a configured image routing mode.');
  const primary = configTable(tableAt(config, ['providers', String(profile.primary)]));
  const primaryImage = tableAt(config, ['capability_mappings', String(primary.capability_mapping), 'image_input']) === true;
  const secondary = typeof profile.vision === 'string' ? tableAt(config, ['providers', profile.vision, 'model']) : undefined;
  const route=visionRoute(mode,primaryImage,typeof secondary==='string');
  const model=route==='primary_direct'?String(primary.model):route==='secondary_tool'?String(secondary):null;
  return {primaryImage, selection:{mode, route, model}};
}

export function visionRoute(mode:VisionMode,primaryImage:boolean,dedicated:boolean):VisionSelection['route'] {
  if(mode==='disabled')return 'disabled';
  if(mode!=='secondary_tool'&&primaryImage)return 'primary_direct';
  return mode!=='primary_direct'&&dedicated?'secondary_tool':'unavailable';
}

export function forkProviderMapping(id: string, provider: TomlTable, mappings: TomlTable,
    mapping = configTable(mappings[String(provider.capability_mapping)])) {
  // Match native selection generations and preserve the mapping used by other providers.
  let generation = advance(provider.generation);
  let name = id + '-selection-' + generation;
  while (Object.hasOwn(mappings, name)) {
    generation = advance(generation);
    name = id + '-selection-' + generation;
  }
  const copy: TomlTable = Object.assign(Object.create(null), mapping, {version:advance(mapping.version, 65535n)});
  mappings[name] = copy;
  provider.generation = generation;
  provider.capability_mapping = name;
  return copy;
}

function providerMeaning(provider:TomlTable,mapping:TomlTable) {
  const connection={...provider},capabilities={...mapping};
  delete connection.generation;
  delete connection.capability_mapping;
  delete capabilities.version;
  return structuredClone({connection,capabilities});
}

/** Refresh selected connections while retaining this Session's model-specific declarations. */
export async function refreshSelectedConnections(file:ConfigurationFile,resources:ConfigurationFile,beforeSave:()=>void) {
  const current=file.read(),shared=resources.read(),config=parseConfig(Buffer.from(current.text)),library=parseConfig(Buffer.from(shared.text));
  const profile=configTable(configTable(config.agent_profiles)[String(config.active_agent_profile)]),providers=configTable(config.providers),mappings=configTable(config.capability_mappings);
  const available=configTable(library.providers);
  let changed=false;
  const media=profile.media===undefined?{}:configTable(profile.media);
  for(const id of new Set([String(profile.primary),...(typeof profile.vision==='string'?[profile.vision]:[]),...mediaRoles.flatMap(role=>typeof media[role+'_provider']==='string'?[String(media[role+'_provider'])]:[])])) {
    // Removing a shared preset retains the existing Session-only connection.
    if(!Object.hasOwn(available,id))continue;
    const previous=configTable(providers[id]),mapping=configTable(mappings[String(previous.capability_mapping)]);
    const imported:TomlTable=Object.assign(Object.create(null),configTable(available[id]),{model:previous.model,capability_mapping:previous.capability_mapping});
    if(isDeepStrictEqual(providerMeaning(previous,mapping),providerMeaning(imported,mapping)))continue;
    imported.generation=advance(previous.generation);
    providers[id]=imported;changed=true;
  }
  if(!changed)return {revision:current.revision,changed:false};
  const saved=await savePatchedConfig(file,current,config,()=>{
    if(resources.read().revision!==shared.revision)throw new Conflict('Shared resources changed before their connections could be applied.');
    beforeSave();
  });
  return {revision:saved.revision,changed:true};
}

export async function composerSettings(file: ConfigurationFile, session: string, applied: string | null, edit?: ComposerEdit,
    native?:CatalogRuntime, resources:ConfigurationFile=file,beforeSave?:()=>void): Promise<ComposerSettings> {
  const current = file.read(), pendingReopen = current.revision !== applied;
  const resourceDocument = resources.read();
  if (edit && edit.revision !== current.revision) throw new Conflict('Settings changed. Reopen the model picker.');
  const checkResources = () => {
    if (resources.read().revision !== resourceDocument.revision) throw new Conflict('Shared resources changed. Reopen the model picker.');
  };
  if (edit && edit.resourcesRevision !== resourceDocument.revision) throw new Conflict('Shared resources changed. Reopen the model picker.');
  if (edit && pendingReopen) throw new Conflict('Saved settings are pending. Reopen this session in Configuration first.');
  const config = parseConfig(Buffer.from(current.text));
  let resourceConfig = parseConfig(Buffer.from(resourceDocument.text));
  const profile = configTable(tableAt(config, ['agent_profiles', String(config.active_agent_profile)]));
  const all = configTable(config.providers), mappings = configTable(config.capability_mappings);
  function choices(revision: string, pending: boolean, resourcesRevision=resourceDocument.revision): ComposerSettings {
    const providers: ComposerProvider[] = [], secondary: ComposerProvider[] = [],textOnlyProviders:string[]=[];
    const coordinated=edit?.role===undefined&&edit?.taskVision&&revision===current.revision;
    for (const [id, value] of Object.entries(configTable(resourceConfig.providers))) {
      const provider = configTable(value), selection = providerSelection(resourceConfig, provider);
      const mapping = configTable(configTable(resourceConfig.capability_mappings)[String(provider.capability_mapping)], 'A provider references a missing or invalid capability mapping.');
      if (!selection || !mapping.text_input || !mapping.streaming) continue;
      const choice:ComposerProvider={id,...selection};
      if(hasModelCatalog(provider))choice.catalog=true;
      if(provider.api_key!==undefined||provider.credential_ref!==undefined)choice.manual=true;
      if ((coordinated||id !== profile.vision) && mapping.tool_call) {
        if(!coordinated&&profile.vision_mode==='primary_direct'&&!mapping.image_input)textOnlyProviders.push(id);
        else providers.push(choice);
      }
      if ((coordinated||id !== profile.primary) && mapping.image_input) secondary.push(choice);
    }
    const {primaryImage, selection} = configuredVision(config, profile);
    function retained(id:string,list:ComposerProvider[]) {
      const saved=providerSelection(config,configTable(all[id]));
      if(!saved)throw new BadRequest('The Session provider requires a model.');
      if(!list.some(provider=>provider.id===id))list.push({id,...saved,retained:true});
      return saved;
    }
    const selected=retained(String(profile.primary),providers);
    const visionProvider=typeof profile.vision==='string'?profile.vision:null;
    const dedicated=visionProvider===null?null:retained(visionProvider,secondary);
    return {session, revision, resourcesRevision, pendingReopen:pending, queued:false, applied:null,
      update:{revision,status:'saved',message:'Saved selection; no running configuration is confirmed.'},provider:String(profile.primary), current:selected, providers,
      ...(textOnlyProviders.length?{textOnlyProviders}:{}),media:mediaSettings(config,profile,resourceConfig),
      vision:{...selection, current:selection.route==='primary_direct'?selected:selection.route==='secondary_tool'?dedicated:null,
        primaryImage, provider:visionProvider, providers:secondary}};
  }
  const result = choices(current.revision, pendingReopen);
  if (!edit) return result;
  async function select(selected:ComposerProvider,model:string,effort:string|null|undefined,manual?:true) {
    if(selected.retained)throw new BadRequest('This provider is retained only by this Session. Choose an available shared provider.');
    if (!model.trim() || /[\u0000-\u001f\u007f]/.test(model)) throw new BadRequest('Enter a model ID.');
    if (effort != null && !/^[a-zA-Z0-9_-]{1,64}$/.test(effort)) throw new BadRequest('Enter a valid reasoning effort.');
    if(manual&&(!selected.manual||effort!=null))throw new BadRequest('Manual IDs require an API connection and its configured reasoning setting.');
    const useCatalog=selected.catalog&&!manual;
    const nextEffort=manual||effort===undefined?selected.effort:effort;
    const importedResources=parseConfig(Buffer.from(resourceDocument.text));
    const provider=configTable(configTable(importedResources.providers)[selected.id]);
    const mapping=configTable(configTable(importedResources.capability_mappings)[String(provider.capability_mapping)]);
    provider.model=model;
    if(nextEffort===null)delete mapping.reasoning_effort;
    else mapping.reasoning_effort=nextEffort;
    const previous=Object.hasOwn(all,selected.id)?configTable(all[selected.id]):undefined;
    const previousMapping=previous?configTable(mappings[String(previous.capability_mapping)]):undefined;
    // Imported connections use this Session's generations and never overwrite another provider's mapping.
    if(previous&&previousMapping) {
      if(!useCatalog&&isDeepStrictEqual(providerMeaning(provider,mapping),providerMeaning(previous,previousMapping)))return false;
      if(BigInt(previous.generation as number|bigint)>BigInt(provider.generation as number|bigint))provider.generation=previous.generation;
      if(BigInt(previousMapping.version as number|bigint)>BigInt(mapping.version as number|bigint))mapping.version=previousMapping.version;
    }
    all[selected.id]=provider;
    const imported=forkProviderMapping(selected.id,provider,mappings,mapping);
    const importedName=String(provider.capability_mapping);
    if(useCatalog) {
      if(!native)throw new Error('Catalog selection requires the native configuration runtime.');
      const choice=await listedModel(native,resources,resourceDocument.revision,selected.id,model,nextEffort,provider.codex_subscription!==undefined);
      if(choice) {
        // Mirror the native capability import on the newly forked mapping.
        // Doctor validates the complete candidate before it is published.
        if(choice.context_window!==undefined)imported.context_window=choice.context_window;
        if(choice.input_modalities!==undefined) {
          imported.text_input=choice.input_modalities.includes('text');
          imported.image_input=choice.input_modalities.includes('image');
        }
        if(choice.supports_reasoning_summary_parameter!==undefined)
          configTable(provider.codex_subscription).supports_reasoning_summary_parameter=choice.supports_reasoning_summary_parameter;
      } else {
        await selectCatalogModel(native,file,config,selected.id,model,nextEffort);
        if(provider.capability_mapping!==importedName)delete mappings[importedName];
      }
    }
    // A fresh catalog may update capabilities, but unchanged semantics do not need a new runtime generation.
    if(previous&&previousMapping&&isDeepStrictEqual(providerMeaning(provider,configTable(mappings[String(provider.capability_mapping)])),
      providerMeaning(previous,previousMapping))) {
      delete mappings[String(provider.capability_mapping)];
      all[selected.id]=previous;
      return false;
    }
    return true;
  }
  let profileChanged: boolean, modelChanged = false;
  if(edit.role==='hosted_image'||edit.role==='image'||edit.role==='speech'||edit.role==='transcription') {
    if(edit.role==='hosted_image'&&edit.model!==null&&edit.useSharedCapabilities&&!result.media!.hosted_image.available) {
      if(result.media!.hosted_image.availability!=='shared')throw new BadRequest('The shared API connection does not declare hosted image generation for this Session.');
      const primary=configTable(all[String(profile.primary)]);
      forkProviderMapping(String(profile.primary),primary,mappings).hosted_image_generation=true;
      modelChanged=true;
    }
    profileChanged=applyMediaSelection(config,profile,resourceConfig,edit);
  } else if (edit.role === 'vision') {
    const selected = result.vision.providers.find(p => p.id === edit.provider);
    if (edit.provider !== null && (!selected || (selected.retained && edit.provider!==result.vision.provider))) throw new BadRequest('Choose a distinct provider compatible with the vision role.');
    if (edit.mode === 'primary_direct' && !result.vision.primaryImage) throw new BadRequest('The text model does not declare image input.');
    if (edit.mode === 'secondary_tool' && !selected) throw new BadRequest('Choose a dedicated vision provider.');
    if (edit.provider !== null && (edit.provider!==result.vision.provider || edit.model !== undefined || edit.effort !== undefined)) {
      if (!selected) throw new BadRequest('Choose a vision provider before changing its model settings.');
      const saved=edit.provider===result.vision.provider?providerSelection(config,configTable(all[edit.provider!])):null;
      modelChanged = await select(selected, edit.model ?? saved?.model ?? selected.model,
        edit.effort===undefined?(saved?saved.effort:selected.effort):edit.effort,edit.manual);
    }
    profileChanged = result.vision.provider !== edit.provider || profile.vision_mode !== edit.mode;
    if (edit.provider === null) delete profile.vision;
    else profile.vision = edit.provider;
    profile.vision_mode = edit.mode;
  } else {
    const selected = result.providers.find(p => p.id === edit.provider);
    if (!selected) throw new BadRequest('Choose a configured provider compatible with the primary role.');
    modelChanged = await select(selected, edit.model, edit.effort, edit.manual);
    profileChanged = profile.primary !== selected.id;
    profile.primary = selected.id;
    // Build both roles in the same candidate. Doctor and the revision checks
    // below must succeed before either change can become visible.
    const route=edit.taskVision;
    if(route) {
      const vision=route.dedicated;
      if(vision){
        const dedicated=result.vision.providers.find(p=>p.id===vision.provider);
        if(!dedicated||vision.provider===selected.id)throw new BadRequest('Choose a separate image-capable provider.');
        modelChanged=await select(dedicated,vision.model,vision.effort)||modelChanged;
        profileChanged=profileChanged||profile.vision!==vision.provider;
        profile.vision=vision.provider;
      }
      profileChanged=profileChanged||profile.vision_mode!==route.mode;
      profile.vision_mode=route.mode;
    }
  }
  if (!profileChanged && !modelChanged) return result;
  if (profileChanged) profile.generation = advance(profile.generation);
  checkResources();
  const saved = await savePatchedConfig(file,current,config,()=>{checkResources();beforeSave?.();});
  const sharedFile=file.info().path===resources.info().path;
  if(sharedFile)resourceConfig=config;
  return choices(saved.revision, true,sharedFile?saved.revision:resourceDocument.revision);
}
