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
