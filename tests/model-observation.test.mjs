import assert from 'node:assert/strict';
import test from 'node:test';
import {modelRequest,modelResponse} from '../dist/server/cli/protocol.js';

const prepared={phase:'prepared_for_send',model:'actual-model',delivery:'incremental',truncated:false,omitted:['image_payload','opaque_continuation'],
  content:{instructions:'All instructions.',input:[{type:'function_call_output',call_id:'call-1',output:'Actual tool output.'}],text:{format:{type:'text'}},previous_response_id:'response-1'}};

test('native observation boundary preserves actual content but never copies extra transport fields',()=>{
  assert.deepEqual(modelRequest({...prepared,headers:{Authorization:'PRIVATE'},content:{...prepared.content,Authorization:'PRIVATE'}}),prepared);
  const response={kind:'tool_call',call:{call_id:'call-1',name:'read_file',arguments:{path:'notes.md'}}};
  assert.deepEqual(modelResponse({...response,headers:{Authorization:'PRIVATE'},call:{...response.call,token:'PRIVATE'}}),response);
  assert.deepEqual(modelResponse({kind:'response_status',status:401,headers:{Authorization:'PRIVATE'}}),{kind:'response_status',status:401});
  for(const category of ['http_error','protocol_rejected','provider_rejected','omitted']){
    assert.deepEqual(modelResponse({kind:'response_error',category,text:'Actual error',headers:{Authorization:'PRIVATE'}}),{kind:'response_error',category,text:'Actual error'});
  }
  for(const change of [{phase:'sent'},{delivery:'guess'},{truncated:true},{omitted:[1]},
    {content:{...prepared.content,input:['invalid']}},{content:{...prepared.content,previous_response_id:3}},
    {content:{input:[],instructions:'missing text',previous_response_id:null}}])assert.throws(()=>modelRequest({...prepared,...change}));
  for(const value of [{kind:'unexpected'},{kind:'reasoning_item',text:'x'},{kind:'reasoning_summary',text:'x'},
    {kind:'text_delta',text:null},{kind:'tool_call',call:{call_id:'x',name:'y'}},{kind:'response_status',status:'401'},
    {kind:'response_error',category:'guessed',text:'x'},{kind:'response_error',category:'omitted',text:null}])assert.throws(()=>modelResponse(value));
});

test('hosted request parameters and image observations retain only the fixed nonbinary wire projection',()=>{
  for(const model of [undefined,'actual-image-model'])for(const quality of [undefined,'low','medium','high','auto']){
    const hosted_image_tool={type:'image_generation',...(model===undefined?{}:{model}),...(quality===undefined?{}:{quality})};
    const content={...prepared.content,input:[{type:'image_generation_call',id:'previous-image',status:'completed',omitted:'image_payload'}],hosted_image_tool};
    assert.deepEqual(modelRequest({...prepared,content}).content,content);
  }
  assert.equal(Object.hasOwn(modelRequest(prepared).content,'hosted_image_tool'),false,'ordinary requests remain unchanged');
  for(const tool of [null,{type:'function',model:'image'},{type:'image_generation',model:null},{type:'image_generation',model:7},
    {type:'image_generation',model:'image',quality:'guess'},{type:'image_generation',model:'image',quality:null}]) {
    assert.throws(()=>modelRequest({...prepared,content:{...prepared.content,hosted_image_tool:tool}}));
  }
  const observation={kind:'hosted_image',item_id:'actual-item',media_type:'image/png',size_bytes:817,state:'observed'};
  assert.deepEqual(modelResponse({...observation,result:'BASE64-MUST-NOT-ENTER-CAPTURE',headers:{authorization:'PRIVATE'}}),observation);
  for(const invalid of [{state:'completed'},{size_bytes:-1},{size_bytes:1.5},{media_type:null},{item_id:7}])assert.throws(()=>modelResponse({...observation,...invalid}));
});
