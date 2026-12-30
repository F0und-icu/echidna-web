import type {ModelResponse} from '../../shared/model-observation.js';

export interface PromptMessage {
  key:string;
  role:string;
  text:string;
  format:'markdown'|'json'|'text';
  folded:boolean;
}

function isObject(value:unknown):value is Record<string,unknown> {
  return value!==null&&typeof value==='object'&&!Array.isArray(value);
}
const json=(value:unknown)=>JSON.stringify(value,null,2);
const block=(key:string,role:string,text:string,format:PromptMessage['format']='markdown',folded=false):PromptMessage=>
  ({key,role,text,format,folded});

/** Present every captured field. The conversation transcript is not a request source. */
export function promptMessages(rawBody:string|null):PromptMessage[] {
  if(rawBody===null)return [];
  let request:unknown;
  try{request=JSON.parse(rawBody);}catch(error){
    if(!(error instanceof SyntaxError))throw error;
    return [block('body','Captured content',rawBody,'text')];
  }
  if(!isObject(request))return [block('body','Captured content',json(request),'json')];
  const messages:PromptMessage[]=[];
  if(typeof request.instructions==='string')messages.push(block('instructions','System · instructions',request.instructions));
  const channel='messages' in request?'messages':'input',input=request[channel];
  if(typeof input==='string')messages.push(block(channel,'User',input));
  else if(Array.isArray(input))for(const [i,item] of input.entries()){
    const key=channel+':'+i;
    if(channel==='messages'&&isObject(item)&&item.role==='tool'){
      messages.push(block(key,'Tool result',json(item),'json',true));
      continue;
    }
    if(isObject(item)&&(item.type===undefined||item.type==='message')&&typeof item.role==='string'){
      const first=messages.length;
      const role=item.role;
      if(typeof item.content==='string')messages.push(block(key,role,item.content));
      else if(Array.isArray(item.content))for(const [j,part] of item.content.entries()){
        const partKey=key+':'+j;
        if(isObject(part)&&['input_text','output_text','text'].includes(String(part.type))&&typeof part.text==='string'){
          messages.push(block(partKey,role,part.text,'markdown',part.text.length>2400));
          const extras=Object.fromEntries(Object.entries(part).filter(([field])=>field!=='type'&&field!=='text'));
          if(Object.keys(extras).length)messages.push(block(partKey+':fields',role+' · '+part.type+' fields',json(extras),'json',true));
        }else messages.push(block(partKey,role+' · '+(isObject(part)?String(part.type??'content'):'content'),json(part),'json',true));
      }
      const fields=Object.fromEntries(Object.entries(item).filter(([field])=>
        field!=='role'&&field!=='type'&&(field!=='content'||(typeof item.content!=='string'&&!Array.isArray(item.content)))));
      if(Object.keys(fields).length)messages.push(block(key+':fields',Array.isArray(fields.tool_calls)?'Tool calls':role+' · message fields',json(fields),'json',true));
      if(messages.length===first)messages.push(block(key,role+' · message',json(item),'json',true));
    }else{
      const kind=isObject(item)?item.type:undefined;
      const label=kind==='function_call'?'Tool call':kind==='function_call_output'?'Tool result':kind==='reasoning'?'Reasoning':String(kind??'Input item');
      messages.push(block(key,label,json(item),'json',true));
    }
  }
  const fields=Object.fromEntries(Object.entries(request).filter(([field,value])=>
    !(field==='instructions'&&typeof value==='string')&&!(field===channel&&(typeof value==='string'||Array.isArray(value)))));
  if(Object.keys(fields).length)messages.push(block('fields','Request fields',json(fields),'json',true));
  return messages;
}

/** Join adjacent response content while preserving tool/error boundaries and summary paragraphs. */
export function responseMessages(events:readonly ModelResponse[]):PromptMessage[] {
  const messages:PromptMessage[]=[];
  let previousKind:ModelResponse['kind']|undefined;
  for(const [i,event] of events.entries()){
    if(event.kind==='reasoning_item'&&event.matches_deltas){previousKind=event.kind;continue;}
    const previous=messages.at(-1);
    if(event.kind==='response_status')messages.push(block('response:'+i,'HTTP '+event.status,
      'Response status only; the sample outcome is recorded separately.','text',true));
    else if(event.kind==='hosted_image')messages.push(block('response:'+i,'Hosted image · observed, persistence unconfirmed',
      json({item_id:event.item_id,media_type:event.media_type,size_bytes:event.size_bytes,state:event.state}),'json'));
    else if(event.kind==='response_error'){
      const labels={http_error:'HTTP error body',transport_error:'Transport interruption',protocol_rejected:'Protocol rejection',provider_rejected:'Provider rejection',omitted:'Response content omitted'};
      messages.push(block('response:'+i,labels[event.category],event.text,'text'));
    }
    else if(event.kind==='tool_call')messages.push(block('response:'+i,'Tool call · '+event.call.name,json(event.call),'json',true));
    else {
      const role=event.kind==='text_delta'?'Assistant':event.kind==='reasoning_summary'?'Reasoning summary':'Reasoning';
      if(previous?.role===role){
        const newParagraph=event.kind==='reasoning_summary'?event.starts_part:
          event.kind==='reasoning_item'||(event.kind==='reasoning_delta'&&previousKind==='reasoning_item');
        previous.text+=(newParagraph?'\n\n':'')+event.text;
      }else messages.push(block('response:'+i,role,event.text,'markdown',event.kind!=='text_delta'));
    }
    previousKind=event.kind;
  }
  return messages;
}

export function responseText(events:readonly ModelResponse[]):string {
  return responseMessages(events).map(message=>message.role+'\n'+message.text).join('\n\n');
}
