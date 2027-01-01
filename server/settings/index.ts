import {isDeepStrictEqual} from 'node:util';
import {patch} from '@decimalturn/toml-patch';
import type {TomlTable, TomlValue} from 'smol-toml';
import type {ConfigDocument} from '../../shared/configuration.js';
import type {SettingField, SettingsDoc, SettingsScope} from '../../shared/settings.js';
import {configTable, parseConfig, rebasePaths} from '../config.js';
import {BadRequest, Conflict} from '../errors.js';
import type {ConfigurationFile} from '../storage/configuration.js';
import {settingsGroups, tableAt} from './schema.js';
import {selectCatalogModel,type CatalogRuntime} from '../cli/model-catalog.js';

function redacted(document: ConfigDocument, config: TomlTable): SettingsDoc {
  return {path:document.path, revision:document.revision, groups:settingsGroups(config)};
}

export function readSettings(file: ConfigurationFile): SettingsDoc {
  const document = file.read();
  return redacted(document, parseConfig(Buffer.from(document.text)));
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
interface Edit {path: string[]; value: unknown}
function edits(input: unknown): Edit[] {
  if (!Array.isArray(input)) throw new BadRequest('Expected an array of setting changes.');
  const seen = new Set<string>();
  return input.map(change => {
    if (!record(change) || !Array.isArray(change.path) || !change.path.length ||
        !change.path.every(key => typeof key === 'string' && key.length) || !Object.hasOwn(change, 'value')) {
      throw new BadRequest('Each setting change needs a field path and a value.');
    }
    const key = JSON.stringify(change.path);
    if (seen.has(key)) throw new BadRequest('A setting can only be changed once per save.');
    seen.add(key);
    return {path:change.path, value:change.value};
  });
}

function write(config: TomlTable, path: string[], value: TomlValue | null) {
  let parent = config;
  for (const key of path.slice(0, -1)) {
    if (!Object.hasOwn(parent, key)) {
      if (value === null) return;
      parent[key] = Object.create(null);
    }
    parent = configTable(parent[key]);
  }
  const key = path[path.length - 1];
  if (value === null) delete parent[key];
  else parent[key] = value;
}

function applyField(config: TomlTable, field: SettingField, value: unknown) {
  if (value === null) {
    if (!field.optional) throw new BadRequest(field.label + ' is required.');
    write(config, field.path, null);
    // An empty subscription is still an active credential source to Echidna.
    const [collection, , source] = field.path;
    if (collection === 'providers' && (source === 'chatgpt_subscription' || source === 'codex_subscription')) {
      const parent = field.path.slice(0, -1);
      const subscription = tableAt(config, parent);
      if (subscription !== undefined && !Object.keys(configTable(subscription)).length) write(config, parent, null);
    }
    return;
  }
  const invalid = () => new BadRequest('Invalid value for ' + field.label + '.');
  switch (field.kind) {
    case 'text':
    case 'secret':
    case 'select':
      if (typeof value !== 'string' || (field.kind === 'select' && !field.options!.includes(value))) throw invalid();
      write(config, field.path, value);
      break;
    case 'boolean':
      if (typeof value !== 'boolean') throw invalid();
      write(config, field.path, value);
      break;
    case 'number': {
      // JSON numbers cannot represent every CLI u64/usize. Accept an exact decimal string as well.
      if (typeof value === 'string' && /^[0-9]{1,20}$/.test(value)) {
        const integer = BigInt(value);
        write(config, field.path, integer > BigInt(Number.MAX_SAFE_INTEGER) ? integer : Number(integer));
      } else if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
        write(config, field.path, value);
      } else throw invalid();
      break;
    }
    case 'list':
      if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) throw invalid();
      write(config, field.path, value);
      break;
    case 'secretMap':
      if (!record(value)) throw invalid();
      for (const [key, secret] of Object.entries(value)) {
        if (!key.length || key.includes('=') || key.includes('\0') || (typeof secret !== 'string' && secret !== null)) throw invalid();
        write(config, [...field.path, key], secret);
      }
      break;
  }
}

function initializeEntry(config:TomlTable,path:string[],template:SettingField[]) {
  write(config,path,Object.create(null));
  for(const field of template)if(!field.optional&&field.defaultValue!==undefined)
    write(config,[...path,...field.path],field.defaultValue);
}

export function mcpTestConfig(file: ConfigurationFile, revision: string, server: string, changes: unknown): TomlTable {
  const current = file.read();
  if (revision !== current.revision) throw new Conflict('Configuration changed on disk. Reload before testing.');
  const existing = tableAt(parseConfig(Buffer.from(current.text)), ['mcp_servers',server]);
  const candidate = {mcp_servers:{[server]:existing ?? Object.create(null)}} as TomlTable;
  const fields = settingsGroups(candidate).find(group => group.id === 'mcp')!.fields;
  for (const {path, value} of edits(changes)) {
    const field = fields.find(f => path.length === 3 && path[0] === 'mcp_servers' && path[1] === server && path[2] === f.path[2]);
    if (!field) throw new BadRequest('Expected a field of the selected MCP server.');
    applyField(candidate, field, value);
  }
  rebasePaths(candidate, file.origin);
  return candidate;
}

export function hotSettingsChanges(changes:unknown,chat:boolean) {
  const fields=edits(changes);
  const selection=fields.find(({path})=>path[0]==='runtime'&&path[1]==='task_selection');
  const compact=fields.find(({path})=>path[0]==='runtime'&&path[1]==='auto_compact');
  if(selection&&!chat)throw new BadRequest('The commander chooses context selection for each instruction.');
  if(!fields.length||!fields.every(({path})=>path[0]==='mcp_servers'||(path.length===2&&path[0]==='runtime'&&
    ['model_request_limit_per_turn','auto_compact','task_selection','compaction_reasoning_effort','task_selection_reasoning_effort'].includes(path[1]))))return;
  return {taskSelection:typeof selection?.value==='boolean'?selection.value:undefined,
    autoCompact:typeof compact?.value==='boolean'?compact.value:undefined};
}

export async function saveSettings(file: ConfigurationFile, revision: string, changes: unknown,native?:CatalogRuntime,scope?:SettingsScope,beforeSave?:()=>void): Promise<SettingsDoc> {
  const current = file.read();
  if (current.revision !== revision) throw new Conflict('Configuration changed on disk. Reload before saving.');
  const config = parseConfig(Buffer.from(current.text));
  const groups=settingsGroups(config);
  const collections = new Map(groups.filter(group=>group.collection).map(group=>[group.collection!,group]));
  const addedProviders:string[]=[];
  const fields: Edit[] = [];
  for (const change of edits(changes)) {
    const {path, value} = change;
    const resource = path[0] === 'providers' || path[0] === 'capability_mappings';
    if (scope !== undefined && resource !== (scope === 'resources')) {
      throw new BadRequest(resource ? 'Edit shared providers and capabilities in Shared resources.' : 'Edit this field in Session settings.');
    }
    if (path.length !== 2 || !collections.has(path[0])) {
      fields.push(change);
      continue;
    }
    const exists = tableAt(config, path) !== undefined;
    if (value === null && exists) write(config, path, null);
    else if (!exists && record(value) && !Object.keys(value).length) {
      initializeEntry(config,path,collections.get(path[0])!.template!);
      if(path[0]==='providers')addedProviders.push(path[1]);
    }
    else throw new BadRequest('Expected a new named entry or removal of an existing entry.');
  }
  // Resolve editable paths and reference choices after applying all entity additions/removals.
  const allowed = new Map(settingsGroups(config).flatMap(group => group.fields.map(field => [JSON.stringify(field.path), field] as const)));
  for (const {path, value} of fields) {
    const field = allowed.get(JSON.stringify(path));
    if (!field) throw new BadRequest('Unknown settings field.');
    applyField(config, field, value);
  }
  for(const provider of addedProviders)if(tableAt(config,['providers',provider,'capability_mapping'])===undefined) {
    let mapping=provider+'-default',suffix=2;
    while(tableAt(config,['capability_mappings',mapping])!==undefined)mapping=provider+'-default-'+suffix++;
    initializeEntry(config,['capability_mappings',mapping],collections.get('capability_mappings')!.template!);
    write(config,['providers',provider,'capability_mapping'],mapping);
  }
  for(const field of settingsGroups(config).flatMap(group=>group.fields)) {
    if(!field.optional&&(!field.configured||(typeof field.value==='string'&&!field.value.trim()))) {
      throw new BadRequest('Complete '+field.label+' ('+field.path.join('.')+').');
    }
    if(field.configured&&field.kind==='select'&&!field.options!.includes(field.value as string)) {
      throw new BadRequest('Choose a valid '+field.label+' ('+field.path.join('.')+').');
    }
  }
  for(const {path,value} of fields) {
    if(path.length!==3||path[0]!=='providers'||path[2]!=='model')continue;
    const provider=configTable(configTable(config.providers)[path[1]]);
    if(!provider.codex_subscription)continue;
    if(!native)throw new Error('Catalog selection requires the native configuration runtime.');
    // Settings schema validation above guarantees the required model string.
    const effort=tableAt(config,['capability_mappings',String(provider.capability_mapping),'reasoning_effort']) as string|undefined;
    await selectCatalogModel(native,file,config,path[1],value as string,effort??null);
  }
  const saved = await savePatchedConfig(file, current, config,beforeSave);
  return redacted(saved, config);
}

export async function savePatchedConfig(file: ConfigurationFile, current: ConfigDocument, config: TomlTable, beforeCommit?:()=>void) {
  let candidate: string;
  try {
    candidate = patch(current.text, config);
    if (!isDeepStrictEqual(parseConfig(Buffer.from(candidate)), config)) throw new Error('TOML patch changed additional values.');
  } catch {
    // Parser/formatter diagnostics can contain source lines, including inline credentials.
    throw new BadRequest('Could not preserve the TOML configuration while applying these edits.');
  }
  return file.save(candidate, current.revision, beforeCommit);
}
