import type {TomlTable} from 'smol-toml';
import type {ComposerEdit,MediaRole,MediaSettings} from '../../shared/composer.js';
import {configTable} from '../config.js';
import {BadRequest} from '../errors.js';
import {isDeepStrictEqual} from 'node:util';
import {hasModelCatalog} from '../cli/model-catalog.js';

export const mediaRoles=['image','speech','transcription'] as const;
export function isMediaRole(value:unknown):value is MediaRole{return mediaRoles.some(role=>value===role);}
const capable=(mapping:TomlTable,role:MediaRole)=>role==='image'?mapping.image_generation===true||mapping.image_edit===true:
  mapping[role==='speech'?'speech_generation':'audio_transcription']===true;
const apiProvider=(provider:TomlTable)=>!provider.chatgpt_subscription&&!provider.codex_subscription;
const supportsBuiltIn=(provider:TomlTable)=>provider.wire_api==='responses'&&!provider.chatgpt_subscription;
// Exact operation presets verified against the implemented media APIs. Catalog
// membership only makes these suggestions visible; it never grants capabilities.
const presets:Record<MediaRole,string[]>={image:['gpt-image-2.5-flare'],
  speech:['gpt-4o-mini-tts-2025-12-15'],transcription:['gpt-4o-mini-transcribe-2025-12-15']};

function defaultMapping(mappings:TomlTable,provider:TomlTable,role:MediaRole):string|null {
  const selected=String(provider.capability_mapping);
  if(Object.hasOwn(mappings,selected)&&capable(configTable(mappings[selected]),role))return selected;
  const eligible=Object.entries(mappings).filter(([,mapping])=>capable(configTable(mapping),role));
  return eligible.length===1?eligible[0][0]:null;
}

export function mediaSettings(config:TomlTable,profile:TomlTable,library:TomlTable=config):MediaSettings {
  const media=profile.media===undefined?{}:configTable(profile.media),providers=configTable(config.providers),mappings=configTable(config.capability_mappings);
  const primary=configTable(providers[String(profile.primary)]);
  const sharedProviders=configTable(library.providers),sharedMappings=configTable(library.capability_mappings);
  const declared=configTable(mappings[String(primary.capability_mapping)]).hosted_image_generation===true;
  const sharedPrimary=Object.hasOwn(sharedProviders,String(profile.primary))?configTable(sharedProviders[String(profile.primary)]):null;
  const sharedDeclared=sharedPrimary!==null&&supportsBuiltIn(sharedPrimary)&&apiProvider(sharedPrimary)===apiProvider(primary)
    &&configTable(sharedMappings[String(sharedPrimary.capability_mapping)]).hosted_image_generation===true;
  const availability:MediaSettings['hosted_image']['availability']=!supportsBuiltIn(primary)?'api_required':declared?'ready':sharedDeclared?'shared':'undeclared';
  const imageProvider=typeof media.image_provider==='string'?configTable(providers[media.image_provider]):null;
  const imageMapping=imageProvider?configTable(mappings[String(media.image_capability_mapping??imageProvider.capability_mapping)]):null;
  const result:MediaSettings={image_route:imageProvider?'dedicated':availability!=='ready'?'unavailable':primary.codex_subscription?'codex':'text_model',
    image_capabilities:imageMapping?{generation:imageMapping.image_generation===true,editing:imageMapping.image_edit===true}:
      {generation:availability==='ready',editing:availability==='ready'&&configTable(mappings[String(primary.capability_mapping)]).image_input===true},
    hosted_image:{model:typeof media.hosted_image_model==='string'?media.hosted_image_model:null,
    available:availability==='ready',availability},
    image:{provider:null,model:null,capability_mapping:null},speech:{provider:null,model:null,capability_mapping:null},transcription:{provider:null,model:null,capability_mapping:null},
    providers:Object.entries(sharedProviders).filter(([,raw])=>apiProvider(configTable(raw)))
      .map(([id,raw])=>{const provider=configTable(raw);return {id,model:String(provider.model),effort:null,
        default_mappings:{image:defaultMapping(sharedMappings,provider,'image'),speech:defaultMapping(sharedMappings,provider,'speech'),
          transcription:defaultMapping(sharedMappings,provider,'transcription')},...(hasModelCatalog(provider)?{catalog:true as const}:{})};}),
    presets:structuredClone(presets),
    mappings:Object.entries(configTable(library.capability_mappings)).map(([id,raw])=>{
      const mapping=configTable(raw);return {id,image:capable(mapping,'image'),speech:capable(mapping,'speech'),transcription:capable(mapping,'transcription')};
    }).filter(mapping=>mapping.image||mapping.speech||mapping.transcription)};
  for(const role of mediaRoles) {
    const id=media[role+'_provider'];if(typeof id!=='string')continue;
    const provider=configTable(providers[id]);
    result[role]={provider:id,model:String(media[role+'_model']??provider.model),capability_mapping:String(media[role+'_capability_mapping']??provider.capability_mapping)};
  }
  return result;
}

export function applyMediaSelection(config:TomlTable,profile:TomlTable,library:TomlTable,edit:Extract<ComposerEdit,{role:MediaRole|'hosted_image'}>):boolean {
  // Comparison snapshots normalize prototypes; tables saved below retain TOML's null prototype.
  const before=structuredClone(profile.media),media:TomlTable=profile.media===undefined?Object.create(null):configTable(profile.media);
  if(edit.role==='hosted_image') {
    if(edit.model!==null&&!mediaSettings(config,profile,library).hosted_image.available)throw new BadRequest('The text model does not declare hosted image generation.');
    if(edit.model!==null&&!apiProvider(configTable(configTable(config.providers)[String(profile.primary)])))throw new BadRequest('Image model overrides require an API-key Responses connection.');
    if(edit.model!==null&&!edit.model.trim())throw new BadRequest('Enter the hosted image model ID.');
    if(edit.model===null){delete media.hosted_image_model;delete media.hosted_image_quality;}else media.hosted_image_model=edit.model;
  } else {
    const role=edit.role;
    if(edit.provider===null)for(const field of ['provider','model','capability_mapping'])delete media[role+'_'+field];
    else {
      const available=configTable(library.providers),sharedMappings=configTable(library.capability_mappings);
      if(!Object.hasOwn(available,edit.provider))throw new BadRequest('Choose a shared provider connection.');
      const connection=configTable(available[edit.provider]);
      if(connection.chatgpt_subscription||connection.codex_subscription)throw new BadRequest('Dedicated media requires an API provider connection.');
      const mappingId=edit.capability_mapping??defaultMapping(sharedMappings,connection,role),model=edit.model;
      if(model===undefined||!model.trim()||/[\u0000-\u001f\u007f]/.test(model))throw new BadRequest('Choose a model for this media operation. The text model is not an image or audio model.');
      if(mappingId===null)throw new BadRequest('Choose a compatible capability mapping in Advanced settings.');
      if(!Object.hasOwn(sharedMappings,mappingId)||!capable(configTable(sharedMappings[mappingId]),role))throw new BadRequest('Choose an explicit capability mapping supporting this media operation.');
      const providers=configTable(config.providers),mappings=configTable(config.capability_mappings);
      if(!Object.hasOwn(providers,edit.provider)) {
        providers[edit.provider]=Object.assign(Object.create(null),connection);
        const original=String(connection.capability_mapping);
        if(!Object.hasOwn(mappings,original))mappings[original]=Object.assign(Object.create(null),configTable(sharedMappings[original]));
      }
      // Existing roles may still use an older mapping with the same shared name.
      let selected=mappingId,index=1;
      while(Object.hasOwn(mappings,selected)&&!isDeepStrictEqual(mappings[selected],sharedMappings[mappingId]))selected=mappingId+'-media-'+index++;
      mappings[selected]=Object.assign(Object.create(null),configTable(sharedMappings[mappingId]));
      media[role+'_provider']=edit.provider;media[role+'_model']=model;media[role+'_capability_mapping']=selected;
    }
    // A user choosing an image route returns to the automatic hosted default or
    // selects a dedicated provider. Neither retains the old hosted model override.
    if(role==='image'){delete media.hosted_image_model;delete media.hosted_image_quality;}
  }
  if(Object.keys(media).length)profile.media=media;else delete profile.media;
  return !isDeepStrictEqual(before,structuredClone(profile.media));
}
