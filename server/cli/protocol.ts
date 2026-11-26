import type { TokenCounts } from '../../shared/workbench.js';
import type {ModelRequest,ModelResponse} from '../../shared/model-observation.js';

export function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a CLI record.');
  return value as Record<string, unknown>;
}

export function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== 'string') throw new Error('Expected CLI text field ' + key + '.');
  return value;
}

export function numberField(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('Expected CLI count ' + key + '.');
  return value;
}

export function tokenCounts(raw: unknown): TokenCounts {
  const row = object(raw);
  const counts: TokenCounts = {input_tokens:numberField(row, 'input_tokens'), output_tokens:numberField(row, 'output_tokens')};
  for (const key of ['cached_input_tokens', 'reasoning_output_tokens'] as const) {
    if (key in row) counts[key] = row[key] == null ? null : numberField(row, key);
  }
  return counts;
}

export function parseRecord(text: string): Record<string, unknown> {
  return object(JSON.parse(text));
}

export function modelRequest(row:Record<string,unknown>):ModelRequest {
  const content=object(row.content);
  if(row.phase!=='prepared_for_send'||!['full','incremental'].includes(String(row.delivery))||row.truncated!==false||
    !Array.isArray(row.omitted)||!row.omitted.every(value=>typeof value==='string')||
    !Array.isArray(content.input)||!('text' in content)||
    (content.previous_response_id!==null&&typeof content.previous_response_id!=='string'))throw new Error('Invalid native request observation.');
  return {phase:row.phase,model:stringField(row,'model'),delivery:row.delivery as ModelRequest['delivery'],truncated:false,
    omitted:row.omitted,content:{instructions:stringField(content,'instructions'),input:content.input.map(object),
      text:content.text,previous_response_id:content.previous_response_id}};
}

export function modelResponse(row:Record<string,unknown>):ModelResponse {
  const kind=stringField(row,'kind');
  switch(kind){
    case 'response_status':return {kind,status:numberField(row,'status')};
    case 'response_error':{
      const category=stringField(row,'category');
      if(category==='http_error'||category==='protocol_rejected'||category==='provider_rejected'||category==='omitted'){
        return {kind,category,text:stringField(row,'text')};
      }
      throw new Error('Unsupported native response error category '+category+'.');
    }
    case 'text_delta':case 'reasoning_delta':return {kind,text:stringField(row,'text')};
    case 'reasoning_item':
      if(typeof row.matches_deltas!=='boolean')throw new Error('Expected native reasoning match flag.');
      return {kind,text:stringField(row,'text'),matches_deltas:row.matches_deltas};
    case 'reasoning_summary':
      if(typeof row.starts_part!=='boolean')throw new Error('Expected native summary part flag.');
      return {kind,text:stringField(row,'text'),starts_part:row.starts_part};
    case 'tool_call':{
      const call=object(row.call);if(!('arguments' in call))throw new Error('Expected native tool arguments.');
      return {kind,call:{call_id:stringField(call,'call_id'),name:stringField(call,'name'),arguments:call.arguments}};
    }
    default:throw new Error('Unsupported native response observation '+kind+'.');
  }
}
