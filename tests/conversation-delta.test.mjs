import assert from 'node:assert/strict';
import test from 'node:test';
import {TurnDisplay} from '../dist/server/cli/turn-display.js';
import {conversationRead} from '../dist/server/http/conversation-query.js';
import {application} from '../dist/server/http/routes.js';
import {ConversationSource} from '../public/assets/conversation/source.js';

const wire=value=>JSON.parse(JSON.stringify(value));
const cursor=source=>conversationRead(Object.fromEntries(source.query()));
function reconcile(display,source) {
  const update=wire(display.read(cursor(source)));
  assert.deepEqual(source.apply(update),wire(display.messages));
  return update;
}

test('conversation suffix retains old rows while updating every mutable sample and draft',()=>{
  const history=[{role:'user',text:'Previous task',state:null,time:null},{role:'assistant',text:'Previous result',state:null,time:null}];
  const display=new TurnDisplay(wire(history)),source=new ConversationSource();
  reconcile(display,source);const original=source.messages[0];
  display.user('Next task');display.sample('primary',1,'started');display.delta('First draft');
  let update=reconcile(display,source);assert.equal(update.conversation.start,2);
  assert.strictEqual(source.messages[0],original);
  const reasoning={};display.reasoning(reasoning,'Thought A','reasoning');reconcile(display,source);
  display.tool('run_command','call-1','started',null,'Started');
  display.delta('Second draft');display.sample('vision',2,'started');reconcile(display,source);
  display.sample('primary',1,'completed');update=reconcile(display,source);
  assert.equal(update.conversation.start,3,'the old active sample row is resent on completion');
  display.sample('vision',2,'completed');reconcile(display,source);
  display.turn('completed');reconcile(display,source);
  update=reconcile(display,source);assert.deepEqual(update.messages,[]);
  assert.equal(update.conversation.stable,display.messages.length);
  assert.strictEqual(source.messages[0],original);
});

test('reasoning, rejection, interruption and a new display epoch preserve exact presentation',()=>{
  const source=new ConversationSource(),display=new TurnDisplay();
  reconcile(display,source);
  const reasoning={};display.reasoning(reasoning,'First ','summary');reconcile(display,source);
  display.reasoning(reasoning,'second','summary');reconcile(display,source);
  display.user('Run');display.sample('primary',1,'started');display.delta('Unaccepted draft');reconcile(display,source);
  display.sample('primary',1,'rejected');display.turn('stopped');reconcile(display,source);
  display.user('Continue');display.sample('primary',2,'started');display.delta('Interrupted draft');reconcile(display,source);
  display.disconnect();reconcile(display,source);
  assert.equal(source.messages.at(-1).state,'interrupted');
  const reopened=new TurnDisplay([{role:'assistant',text:'Durable export',state:null,time:null}]);
  const update=reconcile(reopened,source);
  assert.equal(update.conversation.start,0);assert.equal(source.messages.length,1);
  assert.throws(()=>reopened.read({id:update.conversation.id,after:2}),/stable history/);
});

test('late media and structured results refresh already published transcript rows',()=>{
  const source=new ConversationSource(),display=new TurnDisplay();
  display.user('Describe this');
  reconcile(display,source);
  const ref={artifact_id:'img',media_type:'image/png',size_bytes:42,blob_id:'a'.repeat(64),name:'notes.png'};
  display.media('user',ref,null);
  assert.equal(reconcile(display,source).conversation.start,0);
  display.media('user',ref,null);
  assert.equal(reconcile(display,source).messages.length,0,'an unchanged reference keeps the cursor');
  display.tool('read_file','call','recorded','succeeded','Preview');
  reconcile(display,source);
  display.result({role:'tool',name:'read_file',call_id:'call',stage:'recorded',state:'succeeded',time:null,text:'Full result',result:{value:2}});
  assert.equal(reconcile(display,source).conversation.start,0);
  assert.equal(source.messages.at(-1).result.value,2);
  assert.equal(reconcile(display,source).messages.length,0);
});

test('delta query validates cursor boundaries and the legacy API remains opt-in',()=>{
  assert.equal(conversationRead({}),undefined);
  assert.equal(conversationRead({messages:'delta'}),null);
  assert.deepEqual(conversationRead({messages:['delta','ignored'],cursor:['generation','ignored'],after:['42','0']}),{id:'generation',after:42});
  for(const query of [{cursor:'generation',after:'0'},{messages:'delta',cursor:'generation'},
    {messages:'delta',cursor:'',after:'0'},{messages:'delta',cursor:'generation',after:'-1'},
    {messages:'delta',cursor:'generation',after:'1.5'},{messages:'delta',cursor:'generation',after:'9007199254740992'}]) {
    assert.throws(()=>conversationRead(query),error=>error.statusCode===400);
  }
});

test('long completed history is not serialized again during a streaming response',()=>{
  const history=Array.from({length:10000},(_,i)=>({role:i%2?'assistant':'user',text:'History '.padEnd(1024,'x'),state:null,time:null}));
  const display=new TurnDisplay(history),source=new ConversationSource();
  reconcile(display,source);display.user('Continue');display.sample('primary',1,'started');display.delta('New response');
  const update=reconcile(display,source),fullBytes=Buffer.byteLength(JSON.stringify(display.messages)),deltaBytes=Buffer.byteLength(JSON.stringify(update));
  assert.equal(update.conversation.start,10000);
  assert.ok(deltaBytes<fullBytes/1000,`${deltaBytes} suffix bytes vs ${fullBytes} complete bytes`);
});

test('HTTP state exposes exact suffixes while legacy readers still receive complete messages',{timeout:10000},async t=>{
  const display=new TurnDisplay([{role:'user',text:'Retained history',state:null,time:null}]);
  let revision=0;
  const bench={runtime:{conversation:value=>display.read(value),beginShutdown(){}},events:{close(){}},mediaFiles:{close(){}},
    state:()=>({session:'fixture',revision,messages:display.messages,requests:[{id:'request'}],usage:[{audit_id:'audit'}]})};
  const app=application(bench),origin=await app.listen({host:'127.0.0.1',port:0});t.after(()=>app.close());
  const source=new ConversationSource(),read=async path=>{
    const response=await fetch(origin+path);assert.equal(response.status,200,await response.clone().text());return response.json();
  };
  let update=await read('/api/state?'+source.query());assert.deepEqual(source.apply(update),wire(display.messages));
  display.user('Current task');display.sample('primary',1,'started');display.delta('Actual **Markdown**');revision++;
  update=await read('/api/state?'+source.query());assert.equal(update.conversation.start,1);assert.deepEqual(source.apply(update),wire(display.messages));
  assert.deepEqual(update.requests,[{id:'request'}]);assert.deepEqual(update.usage,[{audit_id:'audit'}]);
  const legacy=await read('/api/state');assert.equal(legacy.conversation,undefined);assert.deepEqual(legacy.messages,wire(display.messages));
  const invalid=await fetch(origin+'/api/state?messages=delta&cursor='+update.conversation.id+'&after=999');assert.equal(invalid.status,400);
});
