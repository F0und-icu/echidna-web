import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {promisify} from 'node:util';
import {stringify,type TomlTable} from 'smol-toml';
import type {CatalogModel,ModelCatalogs} from '../../shared/model-catalog.js';
import type {ComposerSettings} from '../../shared/composer.js';
import {configTable,parseConfig,rebasePaths} from '../config.js';
import {BadRequest} from '../errors.js';
import type {ConfigurationFile} from '../storage/configuration.js';

const run=promisify(execFile);
export interface CatalogRuntime {binary:string;project:string}
const catalogTtl=5*60*1000;
const catalogs=new Map<string,{result:Promise<CatalogModel[]>;expires:number|null}>();

function catalogKey(runtime:CatalogRuntime,file:ConfigurationFile,revision:string,provider:string) {
  return JSON.stringify([runtime.binary,runtime.project,file.origin,revision,provider]);
}

// A subscription grant can change without a TOML edit.
export function clearModelCatalogs() { catalogs.clear(); }

export function catalogRefresh(value:unknown):boolean {
  if(value===undefined||value==='false')return false;
  if(value==='true')return true;
  throw new BadRequest('Use refresh=true to reload the model catalog.');
}

export function hasModelCatalog(provider:TomlTable):boolean {
  return provider.codex_subscription!==undefined||provider.api_key!==undefined||provider.credential_ref!==undefined;
}

function decodeCatalog(stdout:string):CatalogModel[] {
  const invalid=()=>new Error('Echidna returned an invalid model catalog.');
  let value:unknown;
  try {value=JSON.parse(stdout);} catch {throw invalid();}
  if(!Array.isArray(value))throw invalid();
  return value.map(raw=>{
    if(!raw||typeof raw!=='object'||Array.isArray(raw))throw invalid();
    const {slug,display_name,default_reasoning_level,supported_reasoning_levels,context_window,max_context_window,
      input_modalities,supports_reasoning_summary_parameter}=raw;
    if(typeof slug!=='string'||!slug||typeof display_name!=='string'||
      (default_reasoning_level!==undefined&&typeof default_reasoning_level!=='string')||
      (supported_reasoning_levels!==undefined&&(!Array.isArray(supported_reasoning_levels)||!supported_reasoning_levels.every(level=>
        level&&typeof level==='object'&&typeof level.effort==='string'&&typeof level.description==='string')))||
      [context_window,max_context_window].some(n=>n!==undefined&&(!Number.isSafeInteger(n)||n<=0))||
      (input_modalities!==undefined&&(!Array.isArray(input_modalities)||!input_modalities.every(mode=>typeof mode==='string')))||
      (supports_reasoning_summary_parameter!==undefined&&typeof supports_reasoning_summary_parameter!=='boolean'))throw invalid();
    return {slug,display_name,default_reasoning_level,supported_reasoning_levels,context_window,max_context_window,
      input_modalities,supports_reasoning_summary_parameter};
  });
}

async function stagedCommand(runtime:CatalogRuntime,file:ConfigurationFile,config:TomlTable,args:string[]) {
  const stage=await mkdtemp(join(dirname(file.info().path),'.model-catalog-'));
  try {
    const path=join(stage,'provider.toml'),native=parseConfig(Buffer.from(stringify(config)));
    rebasePaths(native,file.origin);
    await writeFile(path,stringify(native),{mode:0o600,flag:'wx'});
    let stdout:string;
    try {({stdout}=await run(runtime.binary,['--config',path,'auth',...args],{cwd:runtime.project,maxBuffer:1024*1024}));}
    catch(error) {
      // Provider errors can quote token-bearing responses. Keep those diagnostics out of the browser.
      throw new BadRequest('Echidna could not '+(args[0]==='models'?'load the model catalog. Check the provider connection and catalog access.':
        'select this catalog model and effort. Reload the catalog and check the provider configuration.'),{cause:error});
    }
    return {stdout,config:parseConfig(await readFile(path))};
  } finally {await rm(stage,{recursive:true,force:true});}
}

export async function providerModels(runtime:CatalogRuntime,file:ConfigurationFile,provider:string,{refresh=false}:{refresh?:boolean}={}):Promise<CatalogModel[]> {
  const document=file.read(),config=parseConfig(Buffer.from(document.text));
  if(!Object.hasOwn(configTable(config.providers),provider))throw new BadRequest('Choose a saved provider.');
  const now=Date.now();
  for(const [key,entry] of catalogs)if(entry.expires!==null&&entry.expires<=now)catalogs.delete(key);
  const key=catalogKey(runtime,file,document.revision,provider),cached=catalogs.get(key);
  if(cached&&(!refresh||cached.expires===null))return cached.result;
  const entry:{result:Promise<CatalogModel[]>;expires:number|null}={expires:null,
    result:stagedCommand(runtime,file,config,['models','--provider',provider]).then(({stdout})=>{
      const models=decodeCatalog(stdout);entry.expires=Date.now()+catalogTtl;return models;
    }).catch(error=>{if(catalogs.get(key)===entry)catalogs.delete(key);throw error;})};
  catalogs.set(key,entry);
  return entry.result;
}

/** A menu read must never wait on another provider's in-flight discovery. */
function cachedModels(runtime:CatalogRuntime,file:ConfigurationFile,revision:string,provider:string) {
  const entry=catalogs.get(catalogKey(runtime,file,revision,provider));
  if(entry?.expires && entry.expires>Date.now())return entry.result;
}

export async function withCachedCatalogs(runtime:CatalogRuntime,file:ConfigurationFile,settings:ComposerSettings,scope?:string):Promise<ComposerSettings> {
  if(scope===undefined)return settings;
  const providers=scope==='text'?settings.providers:scope==='media'?settings.media!.providers:
    scope==='vision'?[...settings.vision.providers,...settings.providers.filter(row=>row.id===settings.provider)]:null;
  if(!providers)throw new BadRequest('Choose text, vision or media catalogs.');
  const catalogs:ModelCatalogs=Object.create(null);
  for(const provider of providers) {
    if(!provider.catalog||provider.retained)continue;
    const models=cachedModels(runtime,file,settings.resourcesRevision,provider.id);
    if(models)catalogs[provider.id]=await models;
  }
  return {...settings,catalogs};
}

/** Selection can join discovery for the requested connection. Cold Codex
 * selections also populate the same directory for following Sessions. */
export async function listedModel(runtime:CatalogRuntime,file:ConfigurationFile,revision:string,provider:string,model:string,effort:string|null,codex:boolean) {
  const entry=catalogs.get(catalogKey(runtime,file,revision,provider));
  const list=entry&&(entry.expires===null||entry.expires>Date.now())?entry.result:
    codex?providerModels(runtime,file,provider):undefined;
  const choice=(await list)?.find(row=>row.slug===model);
  // The CLI distinguishes omitted effort support from an explicitly empty
  // list. Leave unadvertised choices to that authoritative check.
  if(effort!==null&&!choice?.supported_reasoning_levels?.some(level=>level.effort===effort))return;
  return choice;
}

export async function selectCatalogModel(runtime:CatalogRuntime,file:ConfigurationFile,config:TomlTable,provider:string,model:string,effort:string|null) {
  const original=configTable(configTable(config.providers)[provider]);
  const args=['select-model','--provider',provider,'--model',model];
  if(original.codex_subscription!==undefined)args.push('--apply-capabilities');
  else args.push('--apply-available-capabilities');
  if(effort!==null)args.push('--reasoning-effort',effort);
  const result=await stagedCommand(runtime,file,config,args);
  const selected=configTable(configTable(result.config.providers)[provider]);
  for(const key of ['model','generation','capability_mapping'])original[key]=selected[key];
  if(selected.codex_subscription!==undefined) {
    const summary=configTable(selected.codex_subscription).supports_reasoning_summary_parameter;
    if(summary!==undefined)configTable(original.codex_subscription).supports_reasoning_summary_parameter=summary;
  }
  const name=String(selected.capability_mapping);
  configTable(config.capability_mappings)[name]=configTable(result.config.capability_mappings)[name];
}
