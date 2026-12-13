import assert from 'node:assert/strict';
import test from 'node:test';
import {promptMessages,responseMessages,responseText} from '../public/assets/requests/prompt.js';

const inputText=text=>({type:'input_text',text});
test('captured requests retain runtime context, Core Memory, every role and typed input in order',()=>{
  const context='TASK_CONTEXT_CANDIDATES_V1\n{"context":[{"text":"runtime context"}]}';
  const request={
    model:'fixture',instructions:'System guidance\n',text:{format:{type:'text'}},previous_response_id:'previous',
    input:[
      {type:'message',role:'developer',content:'Developer guidance'},
      {type:'message',role:'user',content:[inputText('{"kind":"project_snapshot_full"}'),inputText('# Core Memory\nRemember the date.'),
        inputText(context),inputText('Operator question'),{type:'input_image',image_url:'data:image/png;base64,dGVzdA=='}]},
      {type:'message',role:'custom_role',content:[{type:'input_text',text:'Custom role text',annotation:'retained'}],id:'message-id'},
      {type:'reasoning',content:[{type:'reasoning_text',text:'Previous reasoning'}]},
      {type:'function_call',call_id:'call-1',name:'read_file',arguments:'{"path":"notes.md"}'},
      {type:'function_call_output',call_id:'call-1',output:'The review is Friday.'},
      {type:'future_input',payload:{keep:'unknown input'}},
      {type:'message',role:'assistant',content:[{type:'output_text',text:'Previous answer'}]},
    ],
  };
  const messages=promptMessages(JSON.stringify(request));
  assert.deepEqual(messages.slice(0,6).map(({role,text})=>({role,text})),[
    {role:'System · instructions',text:request.instructions},{role:'developer',text:'Developer guidance'},
    {role:'user',text:'{"kind":"project_snapshot_full"}'},{role:'user',text:'# Core Memory\nRemember the date.'},
    {role:'user',text:context},{role:'user',text:'Operator question'},
  ]);
  const all=messages.map(message=>message.text).join('\n');
  for(const value of ['data:image/png;base64,dGVzdA==','Custom role text','retained','message-id','Previous reasoning','call-1','notes.md','Friday','unknown input','Previous answer','previous'])assert.ok(all.includes(value),value);
  assert.ok(messages.find(message=>message.role==='Tool result').folded);
  assert.ok(messages.find(message=>message.role==='custom_role'));
});

test('Chat Completions displays messages in order and folds paired tool payloads',()=>{
  const tool={role:'tool',tool_call_id:'a',content:'{"output":"# Unformatted output"}'};
  const calls=[{id:'a',type:'function',function:{name:'read_file',arguments:'{}'}}];
  const messages=promptMessages(JSON.stringify({messages:[
    {role:'system',content:'Use notes.'},{role:'user',content:[{type:'text',text:'Read.'}]},
    {role:'assistant',content:'Checking.',tool_calls:calls},tool,
  ],response_format:{type:'json_object'}}));
  assert.deepEqual(messages.map(m=>m.role),['system','user','assistant','Tool calls','Tool result','Request fields']);
  assert.ok(messages[3].folded&&messages[4].folded);
  assert.deepEqual(JSON.parse(messages[3].text).tool_calls,calls);
  assert.deepEqual(JSON.parse(messages[4].text),tool);
  assert.equal(JSON.parse(messages[5].text).response_format.type,'json_object');
});

test('historical unknown and malformed body content stays readable without a transcript',()=>{
  for(const value of [null,42,['opaque'],{input:{unknown:'input'},instructions:{unknown:'instructions'},tools:[{name:'read_file'}]}]){
    const messages=promptMessages(JSON.stringify(value));
    assert.ok(messages.length);
    assert.deepEqual(JSON.parse(messages[0].text),value);
  }
  assert.equal(promptMessages('exact malformed content')[0].text,'exact malformed content');
  assert.deepEqual(promptMessages(null),[]);
  const messages=promptMessages(JSON.stringify({input:[{role:'tool',content:'result'},{role:'user',content:'No transcript required'}]}));
  assert.deepEqual(messages.map(message=>message.text),['result','No transcript required']);
  const emptyMessage={type:'message',role:'custom',content:[]};
  assert.deepEqual(JSON.parse(promptMessages(JSON.stringify({input:[emptyMessage]}))[0].text),emptyMessage);
});

test('responses join summary parts and text while retaining tool boundaries without repeated reasoning',()=>{
  const events=[
    {kind:'reasoning_delta',text:'Full '},{kind:'reasoning_delta',text:'reasoning'},
    {kind:'reasoning_item',text:'Full reasoning',matches_deltas:true},
    {kind:'reasoning_summary',text:'First ',starts_part:true},{kind:'reasoning_summary',text:'summary.',starts_part:false},
    {kind:'reasoning_summary',text:'Second summary.',starts_part:true},
    {kind:'tool_call',call:{call_id:'one',name:'read_file',arguments:{path:'notes.md'}}},
    {kind:'text_delta',text:'The review '},{kind:'text_delta',text:'is Friday.'},
    {kind:'reasoning_item',text:'Distinct complete item',matches_deltas:false},
  ];
  const messages=responseMessages(events);
  assert.deepEqual(messages.map(message=>message.role),['Reasoning','Reasoning summary','Tool call · read_file','Assistant','Reasoning']);
  assert.deepEqual(messages.map(message=>message.text),['Full reasoning','First summary.\n\nSecond summary.',JSON.stringify(events[6].call,null,2),'The review is Friday.','Distinct complete item']);
  assert.equal(responseText(events).split('Full reasoning').length,2);
  assert.deepEqual(responseMessages([]),[]);
});

test('streaming response groups retain identity and paragraph boundaries across complete reasoning items',()=>{
  const events=[{kind:'reasoning_delta',text:'First item'},
    {kind:'reasoning_item',text:'First item',matches_deltas:true},
    {kind:'reasoning_delta',text:'Second '},{kind:'reasoning_delta',text:'item'},
    {kind:'reasoning_item',text:'Second item',matches_deltas:true},
    {kind:'reasoning_item',text:'Complete-only item',matches_deltas:false}];
  assert.deepEqual(responseMessages(events).map(row=>[row.key,row.text]),
    [['response:0','First item\n\nSecond item\n\nComplete-only item']]);
  const summaries=[{kind:'reasoning_summary',text:'**Plan**',starts_part:true}];
  const key=responseMessages(summaries)[0].key;
  summaries.push({kind:'reasoning_summary',text:'\n- Read',starts_part:false},
    {kind:'reasoning_summary',text:'**Verify**',starts_part:true});
  assert.deepEqual(responseMessages(summaries).map(row=>[row.key,row.text]),[[key,'**Plan**\n- Read\n\n**Verify**']]);
});

test('HTTP error bodies and rejected response prefixes remain readable and copied in observed order',()=>{
  const body='{"error":{"message":"Unauthorized","code":"token_expired"}}';
  const denied=[{kind:'response_status',status:401},{kind:'response_error',category:'http_error',text:body}];
  const messages=responseMessages(denied);
  assert.equal(messages[0].role,'HTTP 401');assert.ok(messages[0].folded);
  assert.equal(messages[1].role,'HTTP error body');assert.equal(messages[1].text,body);assert.equal(messages[1].folded,false);
  assert.ok(responseText(denied).includes('HTTP 401'));assert.ok(responseText(denied).includes(body));
  const partial=[{kind:'response_status',status:200},{kind:'text_delta',text:'Observed prefix.'},
    {kind:'response_error',category:'protocol_rejected',text:'Conflicting completed item'},
    {kind:'response_error',category:'provider_rejected',text:'Provider refused this response'},
    {kind:'response_error',category:'omitted',text:'Error body exceeded the observation limit'}];
  assert.deepEqual(responseMessages(partial).map(row=>row.role),['HTTP 200','Assistant','Protocol rejection','Provider rejection','Response content omitted']);
  assert.ok(responseText(partial).includes('Observed prefix.'));
});

test('hosted Sent parameters use the existing fields block and observed images never claim durable output',()=>{
  const tool={type:'image_generation',model:'actual-image-model',quality:'low'};
  const messages=promptMessages(JSON.stringify({instructions:'Draw once.',input:[],hosted_image_tool:tool}));
  assert.equal(messages.filter(row=>row.key==='fields').length,1);
  assert.deepEqual(JSON.parse(messages.find(row=>row.key==='fields').text),{hosted_image_tool:tool});
  assert.equal(messages.filter(row=>row.text.includes('actual-image-model')).length,1,'Hosted parameters are not duplicated');
  const observation={kind:'hosted_image',item_id:'remote-image',media_type:'image/png',size_bytes:817,state:'observed'};
  const response=responseMessages([{kind:'response_status',status:200},observation,{kind:'response_error',category:'protocol_rejected',text:'Whole sample rejected.'}]);
  assert.match(response[1].role,/observed, persistence unconfirmed/);assert.equal(response[1].folded,false);
  assert.deepEqual(JSON.parse(response[1].text),{item_id:'remote-image',media_type:'image/png',size_bytes:817,state:'observed'});
  assert.equal(response[2].text,'Whole sample rejected.');assert.ok(!response.some(row=>row.role.startsWith('Tool call')));
});
