import type {TomlTable, TomlValue} from 'smol-toml';
import type {ComposerEdit, ComposerProvider, ComposerSelection, ComposerSettings, VisionMode, VisionSelection} from '../../shared/composer.js';
import {configTable, parseConfig} from '../config.js';
import {BadRequest, Conflict} from '../errors.js';
import type {ConfigurationFile} from '../storage/configuration.js';
import {savePatchedConfig} from './index.js';
import {tableAt, visionModes} from './schema.js';
import {selectCatalogModel,type CatalogRuntime} from '../cli/model-catalog.js';

export function providerSelection(config: TomlTable, provider: TomlTable): ComposerSelection | null {
  if (typeof provider.model !== 'string' || !provider.model.trim()) return null;
  const effort = typeof provider.capability_mapping === 'string'
    ? tableAt(config, ['capability_mappings', provider.capability_mapping, 'reasoning_effort']) : undefined;
  if (effort !== undefined && typeof effort !== 'string') throw new BadRequest('Expected a text reasoning effort in the capability mapping.');
  return {model:provider.model, effort:effort ?? null};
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
  const {revision,role,mode,provider,model,effort}=input;
  if(typeof revision!=='string')throw new BadRequest('Expected the settings revision.');
  if(role==='vision') {
    if(!isVisionMode(mode)||(provider!==null&&typeof provider!=='string')||
      (model!==undefined&&typeof model!=='string')||(effort!=null&&typeof effort!=='string')) {
      throw new BadRequest('Expected an image route and a vision model selection.');
    }
    return {role,revision,mode,provider,model,effort};
  }
  if((role!==undefined&&role!=='text')||typeof provider!=='string'||typeof model!=='string'||
    (effort!==null&&typeof effort!=='string'))throw new BadRequest('Expected a model selection and its settings revision.');
  return {revision,provider,model,effort};
}

// Mirror the CLI's image route in domain/profile.rs using the profile's declared capabilities.
export function configuredVision(config: TomlTable, profile: TomlTable) {
  const mode = profile.vision_mode;
  if (!isVisionMode(mode)) throw new BadRequest('Expected a configured image routing mode.');
  const primary = configTable(tableAt(config, ['providers', String(profile.primary)]));
  const primaryImage = tableAt(config, ['capability_mappings', String(primary.capability_mapping), 'image_input']) === true;
  const secondary = typeof profile.vision === 'string' ? tableAt(config, ['providers', profile.vision, 'model']) : undefined;
  let route: VisionSelection['route'] = 'unavailable', model: string | null = null;
  if (mode === 'disabled') route = 'disabled';
  else if (mode !== 'secondary_tool' && primaryImage) {
    route = 'primary_direct';
    model = String(primary.model);
  } else if (mode !== 'primary_direct' && typeof secondary === 'string') {
    route = 'secondary_tool';
    model = secondary;
  }
  return {primaryImage, selection:{mode, route, model}};
}

export function forkProviderMapping(id: string, provider: TomlTable, mappings: TomlTable) {
  const mapping = configTable(mappings[String(provider.capability_mapping)]);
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

function updateProvider(selected: ComposerProvider, model: string, effort: string | null | undefined, all: TomlTable, mappings: TomlTable) {
  if (!model.trim() || /[\u0000-\u001f\u007f]/.test(model)) throw new BadRequest('Enter a model ID.');
  if (effort !== undefined && effort !== null && !/^[a-zA-Z0-9_-]{1,64}$/.test(effort)) throw new BadRequest('Enter a valid reasoning effort.');
  if (effort === undefined) effort = selected.effort;
  if (selected.model === model && selected.effort === effort) return false;
  const provider = configTable(all[selected.id]), copy = forkProviderMapping(selected.id,provider,mappings);
  if (effort === null) delete copy.reasoning_effort;
  else copy.reasoning_effort = effort;
  provider.model = model;
  return true;
}

export async function composerSettings(file: ConfigurationFile, session: string, applied: string | null, edit?: ComposerEdit,native?:CatalogRuntime): Promise<ComposerSettings> {
  const current = file.read(), pendingReopen = current.revision !== applied;
  if (edit && edit.revision !== current.revision) throw new Conflict('Settings changed. Reopen the model picker.');
  if (edit && pendingReopen) throw new Conflict('Saved settings are pending. Reopen this session in Configuration first.');
  const config = parseConfig(Buffer.from(current.text));
  const profile = configTable(tableAt(config, ['agent_profiles', String(config.active_agent_profile)]));
  const all = configTable(config.providers), mappings = configTable(config.capability_mappings);
  function choices(revision: string, pending: boolean): ComposerSettings {
    const providers: ComposerProvider[] = [], secondary: ComposerProvider[] = [];
    for (const [id, value] of Object.entries(all)) {
      const provider = configTable(value), selection = providerSelection(config, provider);
      const mapping = configTable(mappings[String(provider.capability_mapping)], 'A provider references a missing or invalid capability mapping.');
      if (!selection || !mapping.text_input || !mapping.streaming) continue;
      if (id !== profile.vision && mapping.tool_call && (profile.vision_mode !== 'primary_direct' || mapping.image_input)) {
        providers.push({id,...selection,...(provider.codex_subscription?{catalog:true as const}:{})});
      }
      if (id !== profile.primary && mapping.image_input && mapping.structured_output) secondary.push({id,...selection,...(provider.codex_subscription?{catalog:true as const}:{})});
    }
    const {primaryImage, selection} = configuredVision(config, profile);
    return {session, revision, pendingReopen:pending, queued:false, provider:String(profile.primary), providers,
      vision:{...selection, primaryImage, provider:typeof profile.vision === 'string' ? profile.vision : null, providers:secondary}};
  }
  const result = choices(current.revision, pendingReopen);
  if (!edit) return result;
  async function select(selected:ComposerProvider,model:string,effort:string|null|undefined) {
    if(!selected.catalog)return updateProvider(selected,model,effort,all,mappings);
    const nextEffort=effort===undefined?selected.effort:effort;
    if(!native)throw new Error('Catalog selection requires the native configuration runtime.');
    await selectCatalogModel(native,file,config,selected.id,model,nextEffort);
    return true;
  }
  let profileChanged: boolean, modelChanged = false;
  if (edit.role === 'vision') {
    const selected = result.vision.providers.find(p => p.id === edit.provider);
    if (edit.provider !== null && !selected) throw new BadRequest('Choose a distinct provider compatible with the vision role.');
    if (edit.mode === 'primary_direct' && !result.vision.primaryImage) throw new BadRequest('The text model does not declare image input.');
    if (edit.mode === 'secondary_tool' && !selected) throw new BadRequest('Choose a dedicated vision provider.');
    if (edit.model !== undefined || edit.effort !== undefined) {
      if (!selected) throw new BadRequest('Choose a vision provider before changing its model settings.');
      modelChanged = await select(selected, edit.model ?? selected.model, edit.effort);
    }
    profileChanged = result.vision.provider !== edit.provider || profile.vision_mode !== edit.mode;
    if (edit.provider === null) delete profile.vision;
    else profile.vision = edit.provider;
    profile.vision_mode = edit.mode;
  } else {
    const selected = result.providers.find(p => p.id === edit.provider);
    if (!selected) throw new BadRequest('Choose a configured provider compatible with the primary role.');
    modelChanged = await select(selected, edit.model, edit.effort);
    profileChanged = profile.primary !== selected.id;
    profile.primary = selected.id;
  }
  if (!profileChanged && !modelChanged) return result;
  if (profileChanged) profile.generation = advance(profile.generation);
  const saved = await savePatchedConfig(file,current,config);
  return choices(saved.revision, true);
}
