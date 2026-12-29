import assert from 'node:assert/strict';
import test from 'node:test';
import {MODEL_CONTEXT_MARKER,withModelContext,withoutModelContext} from '../dist/server/settings/model-context.js';

const settings = () => ({
  session:'session-one',revision:'session-revision',resourcesRevision:'library-revision',pendingReopen:false,queued:false,
  provider:'shared-text',current:{model:'session-model',effort:'high'},
  providers:[{id:'shared-text',model:'preset-model',effort:'medium',catalog:true},
    {id:'retired-provider',model:'retired-model',effort:'low',retained:true}],
  vision:{mode:'secondary_tool',route:'secondary_tool',provider:'shared-image',primaryImage:false,
    model:'session-image',current:{model:'session-image',effort:'low'},
    providers:[{id:'shared-image',model:'preset-image',effort:'medium'},
      {id:'retired-image-provider',model:'retired-image',effort:null,retained:true}]},
});
const data = text => JSON.parse(text.slice(text.lastIndexOf('\n') + 1));

test('task model context preserves the user message and distinguishes current choices from shared presets', () => {
  const input='Review the source.\nKeep unrelated files intact.',context=withModelContext(input,settings(),'chat');
  assert.ok(context.startsWith(input+'\n\n[Echidna Web model context;'));
  assert.deepEqual(data(context),{
    revision:'session-revision',resourcesRevision:'library-revision',
    current:{text:{provider:'shared-text',model:'session-model',effort:'high'},
      vision:{mode:'secondary_tool',route:'secondary_tool',provider:'shared-image',selection:{model:'session-image',effort:'low'}}},
    available:{text:[{id:'shared-text',model:'preset-model',effort:'medium',catalog:true}],
      vision:[{id:'shared-image',model:'preset-image',effort:'medium',catalog:false}]},
  });
  assert.match(context,/each Session keeps its own model and effort/);
  assert.match(context,/conversation model pickers/);
  assert.match(context,/grants no mission coordination role/);
  assert.doesNotMatch(context,/command-context|worker\.configure|retired-provider|retired-image/);
});

test('native slash input stays byte-for-byte intact without reading model settings', () => {
  for(const input of ['/resume','  /agent reload','\t/context','/agent use ./reviewer','/exit\r\n']) {
    for(const role of ['chat','commander','worker'])assert.equal(withModelContext(input,null,role),input);
  }
});

test('offline task extraction removes only the final explicit host context boundary', () => {
  for(const input of ['Run the checks and also inspect another file.',
    'Explain [Echidna Web model context] as plain text.',
    'Quoted host marker:'+MODEL_CONTEXT_MARKER+'Keep this user content.']) {
    assert.equal(withoutModelContext(withModelContext(input,settings(),'chat')),input);
  }
  for(const input of ['Plain task text.','Run the checks\n\n[Echidna Web model context] not the host boundary.']) {
    assert.equal(withoutModelContext(input),input);
  }
});

test('model context explicitly projects fields and never serializes private configuration data', () => {
  const privateFields={api_key:'secret-key-sentinel',base_url:'https://url-token-sentinel.invalid',
    credential_ref:'credential-ref-sentinel',auth_store:'/store-sentinel',configuration:'full-toml-sentinel'};
  const source=settings();
  Object.assign(source,privateFields);
  Object.assign(source.current,privateFields);
  Object.assign(source.vision,privateFields);
  Object.assign(source.vision.current,privateFields);
  for(const provider of [...source.providers,...source.vision.providers])Object.assign(provider,privateFields);
  const before=structuredClone(source);
  for(const role of ['chat','commander','worker']) {
    const context=withModelContext('Read the bounded input.',source,role);
    for(const sentinel of Object.values(privateFields))assert.ok(!context.includes(sentinel),sentinel);
  }
  assert.deepEqual(source,before,'projection does not mutate Session choices or shared presets');
});

test('existing commanders read current control help and use both revisions without replacing source guidance', () => {
  const context=withModelContext('Continue the current mission.',settings(),'commander');
  for(const instruction of ['append "help" to its exact argv','invoke run_command','even when your saved Agent methods are older',
    'Do not overwrite persona or method files to refresh this interface','both returned revision and resourcesRevision',
    'use worker.models only for a catalog provider','read settings back before task.dispatch'])assert.ok(context.includes(instruction),instruction);
  for(const name of ['model_apply','model_preflight','model_recommend','input_modality="image"'])assert.ok(context.includes(name),name);
  assert.match(context,/The user selects your own text\/vision\/media models and reasoning effort/);
  assert.match(context,/queued selection applies at the next input boundary/);
});

test('children retain commander ownership without receiving ordinary Chat or commander authority', () => {
  const context=withModelContext('Verify the assigned artifact.',settings(),'worker');
  assert.match(context,/The commander selects this child Session/);
  assert.match(context,/do not change it through control commands, native commands or files/);
  assert.match(context,/Report a concrete capability mismatch to the commander/);
  assert.doesNotMatch(context,/conversation model pickers|You select child Sessions|worker\.configure|command-context/);
});

test('media task context exposes Hosted readiness and catalog choices without granting child self-configuration',()=>{
  const source=settings(),off={provider:null,model:null,capability_mapping:null};
  source.media={image_route:'unavailable',image_capabilities:{generation:false,editing:false},hosted_image:{model:null,available:false,availability:'shared'},image:off,speech:off,transcription:off,
    providers:[{id:'media-api',model:'preset',effort:null,catalog:true}],mappings:[{id:'picture',image:true,speech:false,transcription:false}]};
  const context=withModelContext('Generate a picture.',source,'worker'),media=data(context).available.media;
  assert.deepEqual(media.hosted_image,{provider:source.provider,availability:'shared'});
  assert.deepEqual(media.providers,[{id:'media-api',model:'preset',effort:null,catalog:true}]);
  assert.match(context,/The commander selects this child Session/);
  assert.equal(data(context).current.media.hosted_image_model,null);
  assert.equal(data(context).current.media.image_route,'unavailable');
  assert.match(context,/image generation is unavailable in this Session/);
  assert.match(context,/Do not replace requested model-generated images with Python/);
  source.media.image_route='text_model';
  assert.equal(data(withModelContext('Draw a picture.',source,'chat')).current.media.image_route,'text_model');
  source.media.image_route='codex';
  source.media.image_capabilities.generation=true;
  const codex=withModelContext('Draw a picture.',source,'chat');
  assert.equal(data(codex).current.media.image_route,'codex');
  assert.match(codex,/Codex subscription images call generate_image/);
  source.media.image_capabilities.generation=false;
  source.media.image_route='dedicated';
  source.media.image_capabilities.editing=true;
  const editOnly=withModelContext('Draw a picture.',source,'commander');
  assert.equal(data(editOnly).current.media.image_route,'dedicated');
  assert.deepEqual(data(editOnly).current.media.image_capabilities,{generation:false,editing:true});
  assert.match(editOnly,/edit-only third-party provider stays selected for editing; do not fall back/);
});

test('vision context preserves disabled routing and the actual primary-direct selection', () => {
  const source=settings();
  source.vision={...source.vision,mode:'disabled',route:'disabled',model:null,current:null,provider:null};
  assert.equal(data(withModelContext('Read text.',source,'chat')).current.vision.selection,null);
  source.vision={...source.vision,mode:'auto',route:'primary_direct',model:source.current.model,current:source.current};
  assert.deepEqual(data(withModelContext('Inspect the image.',source,'chat')).current.vision.selection,source.current);
});
