import type { ContextCapacity, TokenCounts } from '../../shared/workbench.js';
import type {ModelRequest,ModelResponse} from '../../shared/model-observation.js';
import type {MediaReference} from '../../shared/media.js';
import type {McpConnection,McpScope} from '../../shared/settings.js';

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

/** An ephemeral estimate from the current driver. Never forward arbitrary
 * frame fields, prompt content or a previous Session's report. */
export function contextCapacity(row:Record<string,unknown>,previous?:ContextCapacity):ContextCapacity {
  const {phase}=row;
  if(phase==='compacting'||phase==='deferred')return {phase,report:previous?.report};
  if(phase!=='accepted'&&phase!=='settled'&&phase!=='refreshed'&&phase!=='stopped'&&phase!=='compacted')
    throw new Error('Invalid native Context phase.');
  const report=object(row.report),{stage}=report,budget=object(report.budget),parts=object(report.components);
  if(stage!=='plan'&&stage!=='tools'&&stage!=='required'&&stage!=='rendered'&&stage!=='delivery')
    throw new Error('Invalid native Context guard.');
  const window=numberField(budget,'context_window_tokens'),outputReserve=numberField(budget,'reserved_output_tokens'),
    toolReserve=numberField(budget,'reserved_tool_loop_tokens'),limit=window-outputReserve-toolReserve,
    threshold=numberField(budget,'pressure_bps'),target=numberField(budget,'target_bps');
  if(limit<=0||threshold>10000||target<1||target>threshold)throw new Error('Invalid native Context budget.');
  const needed=numberField(report,'needed'),count=(key:string)=>numberField(parts,key);
  if(phase==='stopped'&&(stage==='plan'||needed<=limit))throw new Error('Invalid native Context rejection.');
  return {phase,report:{stage,window,limit,outputReserve,toolReserve,threshold,target,
    needed,delivery:report.delivery===null?null:numberField(report,'delivery'),
    required:count('required_fragments'),images:count('images'),opaque:count('opaque_items'),
    components:{tools:count('tool_schema_tokens'),instructions:count('instructions'),memory:count('memory'),
      summary:count('summary'),input:count('input'),history:count('history'),updates:count('turn_updates'),project:count('project_facts')}}};
}

export function mcpConnections(raw:unknown):(McpConnection & {scope:McpScope})[] {
  if(!Array.isArray(raw))throw new Error('Expected the active MCP catalog.');
  return raw.map(item=>{
    const row=object(item),name=stringField(row,'name'),{enabled,connection,transport}=row;
    const version=numberField(row,'active_version');
    // Older drivers only supported TOML connections (v0) and project registrations.
    const scope=row.scope===undefined?(version===0?'session':'project'):row.scope;
    if(!/^[A-Za-z0-9_-]{1,32}$/.test(name)||typeof enabled!=='boolean'||(transport!=='stdio'&&transport!=='http')||
       (scope!=='session'&&scope!=='project')||
       (connection!=='ready'&&connection!=='closed'&&connection!=='unknown'&&connection!=='disconnected')) {
      throw new Error('Invalid active MCP server observation.');
    }
    return {name,scope,enabled,connection,transport,protocol:stringField(row,'protocol_version'),
      version,tools:numberField(row,'tool_count')};
  });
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

export function mediaReference(raw:unknown):MediaReference {
  const row=object(raw),blob=stringField(row,'blob_id'),type=stringField(row,'media_type');
  if(!/^[0-9a-f]{64}$/.test(blob)||!['image/','audio/'].some(prefix=>type.startsWith(prefix))||
    (row.name!==null&&typeof row.name!=='string'))throw new Error('Invalid native media reference.');
  return {artifact_id:stringField(row,'artifact_id'),media_type:type,size_bytes:numberField(row,'size_bytes'),blob_id:blob,name:row.name};
}

export function modelRequest(row:Record<string,unknown>):ModelRequest {
  const content=object(row.content);
  if(row.phase!=='prepared_for_send'||!['full','incremental'].includes(String(row.delivery))||row.truncated!==false||
    !Array.isArray(row.omitted)||!row.omitted.every(value=>typeof value==='string'))throw new Error('Invalid native request observation.');
  const metadata:Omit<ModelRequest,'content'>={phase:row.phase,model:stringField(row,'model'),delivery:row.delivery as ModelRequest['delivery'],
    truncated:false,omitted:row.omitted};
  if('messages' in content) {
    if(row.delivery!=='full'||!Array.isArray(content.messages)||!('response_format' in content)||'input' in content)
      throw new Error('Invalid native Chat Completions observation.');
    return {...metadata,content:{messages:content.messages.map(object),response_format:content.response_format}};
  }
  if(!Array.isArray(content.input)||!('text' in content)||
    (content.previous_response_id!==null&&typeof content.previous_response_id!=='string'))throw new Error('Invalid native request observation.');
  let hosted:Extract<ModelRequest['content'],{input:unknown}>['hosted_image_tool'];
  if(content.hosted_image_tool!==undefined){
    const tool=object(content.hosted_image_tool),quality=tool.quality;
    if(tool.type!=='image_generation'||quality!==undefined&&(typeof quality!=='string'||!['low','medium','high','auto'].includes(quality))) {
      throw new Error('Invalid native hosted image tool observation.');
    }
    hosted={type:'image_generation',...(tool.model!==undefined?{model:stringField(tool,'model')}:{}),
      ...(quality!==undefined?{quality:quality as NonNullable<typeof hosted>['quality']}:{})};
  }
  return {...metadata,content:{instructions:stringField(content,'instructions'),input:content.input.map(object),
      text:content.text,previous_response_id:content.previous_response_id,...(hosted?{hosted_image_tool:hosted}:{})}};
}

export function modelResponse(row:Record<string,unknown>):ModelResponse {
  const kind=stringField(row,'kind');
  switch(kind){
    case 'response_status':return {kind,status:numberField(row,'status')};
    case 'hosted_image':
      if(row.state!=='observed')throw new Error('Invalid native hosted image observation state.');
      return {kind,item_id:stringField(row,'item_id'),media_type:stringField(row,'media_type'),size_bytes:numberField(row,'size_bytes'),state:row.state};
    case 'response_error':{
      const category=stringField(row,'category');
      if(category==='http_error'||category==='transport_error'||category==='protocol_rejected'||category==='provider_rejected'||category==='omitted'){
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
