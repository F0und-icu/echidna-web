import type {TomlTable, TomlValue} from 'smol-toml';
import type {SettingField, SettingGroup, SettingKind, SettingValue} from '../../shared/settings.js';
import {configTable} from '../config.js';
import {BadRequest} from '../errors.js';

export const visionModes = ['auto', 'primary_direct', 'secondary_tool', 'disabled'] as const;

type FieldSpec = Omit<SettingField, 'configured' | 'value' | 'keys'>;
function spec(key: string, label: string, kind: SettingKind, optional = false,
              details: Partial<Pick<FieldSpec, 'options' | 'description' | 'defaultValue' | 'writeOnly' | 'unit'>> = {}): FieldSpec {
  return {path:key.split('.'), label, kind, optional, ...details};
}

const budgetDefaults: Record<string, number> = {
  output_reserve_bps:1250, tool_loop_reserve_bps:1250, pressure_bps:8000, target_bps:5000,
  summary_bps:200, diagnostic_bps:200, diagnostic_task_bps:313, diagnostic_handoff_bps:313,
  tool_output_bps:3200, core_memory_bps:1600, state_section_bps:10, continuation_field_bps:40,
  continuation_goal_part_bps:16, readback_default_bps:100, readback_max_bps:400,
  compaction_reference_items:64, max_core_file_bytes:524288,
};
const budget = Object.entries(budgetDefaults).map(([key, defaultValue]) => {
  const words = key.replace(/_bps$/, '').replaceAll('_', ' ');
  const details = key.endsWith('_bps') ? {defaultValue, unit:'bps' as const} : {defaultValue};
  return spec(key, words[0].toUpperCase() + words.slice(1), 'number', true, details);
});
budget.push(spec('max_content_bytes', 'Maximum content bytes', 'number', true));

export function tableAt(config: TomlTable, path: string[]): TomlValue | undefined {
  let value: TomlValue | undefined = config;
  for (const key of path) {
    if (value === undefined) return undefined;
    const table = configTable(value);
    value = Object.hasOwn(table, key) ? table[key] : undefined;
  }
  return value;
}

function names(config: TomlTable, key: string): string[] {
  const value = tableAt(config, [key]);
  return value === undefined ? [] : Object.keys(configTable(value)).sort();
}

function projectField(config: TomlTable, prefix: string[], field: FieldSpec): SettingField {
  const path = [...prefix, ...field.path];
  const value = tableAt(config, path);
  const result: SettingField = {...field, path, configured:value !== undefined};
  if (value === undefined) return result;
  if (field.kind === 'secretMap') return {...result, keys:Object.keys(configTable(value)).sort()};
  if (field.kind === 'secret' || field.writeOnly) return result;
  if (field.kind === 'number' && typeof value === 'bigint') return {...result, value:value.toString()};
  const validType = field.kind === 'boolean' ? typeof value === 'boolean'
    : field.kind === 'number' ? Number.isSafeInteger(value)
    : field.kind === 'list' ? Array.isArray(value) && value.every(item => typeof item === 'string')
    : typeof value === 'string';
  if (!validType) throw new BadRequest('Unexpected setting type for ' + field.label + '.');
  return {...result, value:value as SettingValue};
}

export function settingsGroups(config: TomlTable): SettingGroup[] {
  const providerIds = names(config, 'providers'), profileIds = names(config, 'agent_profiles');
  const capabilityIds = names(config, 'capability_mappings');
  function group(id: string, title: string, prefix: string[], specs: FieldSpec[]): SettingGroup {
    return {id, title, fields:specs.map(field => projectField(config, prefix, field))};
  }
  function collection(id: string, title: string, key: string, ids: string[], specs: FieldSpec[]): SettingGroup {
    return {id, title, collection:key, template:specs.map(field => ({...field, configured:false})),
      fields:ids.flatMap(name => specs.map(field => projectField(config, [key, name], field)))};
  }
  const providers = collection('providers', 'Providers', 'providers', providerIds, [
    spec('model', 'Model', 'text'),
    spec('base_url', 'Base URL', 'text'),
    spec('api_key', 'API key', 'secret', true),
    spec('credential_ref', 'Credential reference', 'text', true),
    spec('capability_mapping', 'Capability mapping', 'select', false, {options:capabilityIds,
      description:'New connections get their own editable text defaults unless you select an existing mapping. Edit capabilities and limits in Capabilities.'}),
    spec('binding', 'Binding', 'select', false, {options:['http_sse'],defaultValue:'http_sse'}),
    spec('wire_api', 'Wire API', 'select', false, {options:['responses','chat_completions'],defaultValue:'responses',
      description:'Choose the streaming endpoint provided by this connection.'}),
    spec('generation', 'Generation', 'number',false,{defaultValue:1}),
    spec('connect_timeout_ms', 'Connect timeout (ms)', 'number', true, {defaultValue:30000}),
    spec('read_timeout_ms', 'Read idle timeout (ms)', 'number', true, {defaultValue:300000}),
    spec('chatgpt_subscription.account', 'ChatGPT account', 'text', true),
    spec('chatgpt_subscription.auth_store', 'ChatGPT auth store path', 'text', true),
    spec('codex_subscription.account', 'Codex account', 'text', true),
    spec('codex_subscription.auth_store', 'Codex auth store path', 'text', true),
    spec('codex_subscription.catalog_client_version', 'Catalog client version', 'text', true,{
      description:'Compatibility version sent when loading the Codex model catalog. Use a major.minor.patch version; blank uses the native default.'}),
    spec('codex_subscription.supports_reasoning_summary_parameter', 'Send reasoning summary parameter', 'boolean', true),
  ]);
  const profiles = collection('profiles', 'Profiles', 'agent_profiles', profileIds, [
    spec('primary', 'Primary provider', 'select', false, {options:providerIds}),
    spec('vision', 'Vision provider', 'select', true, {options:providerIds}),
    spec('vision_mode', 'Vision mode', 'select', false, {options:[...visionModes]}),
    spec('media.hosted_image_model','Hosted image model','text',true),
    spec('media.hosted_image_quality','Hosted image quality','select',true,{options:['low','medium','high','auto']}),
    ...(['image','speech','transcription'] as const).flatMap(role=>[
      spec('media.'+role+'_provider',role+' provider','select',true,{options:providerIds}),
      spec('media.'+role+'_model',role+' model','text',true),
      spec('media.'+role+'_capability_mapping',role+' capabilities','select',true,{options:capabilityIds}),
    ]),
    spec('generation', 'Generation', 'number'),
  ]);
  profiles.fields.unshift(projectField(config, [], spec('active_agent_profile', 'Active profile', 'select', false, {options:profileIds})));
  const capabilities = collection('capabilities', 'Capabilities', 'capability_mappings', capabilityIds, [
    spec('version', 'Mapping version', 'number',false,{defaultValue:1}),
    spec('context_window', 'Context window (tokens)', 'number',false,{defaultValue:1048576,
      description:'New mappings start with a 1M-token context window. Adjust this declaration to the service limit.'}),
    spec('max_output_tokens', 'Maximum output tokens', 'number', true),
    spec('reasoning_effort', 'Reasoning effort', 'text', true),
    spec('text_input', 'Text input', 'boolean',false,{defaultValue:true}), spec('image_input', 'Image input', 'boolean',false,{defaultValue:false}),
    spec('streaming', 'Streaming', 'boolean',false,{defaultValue:true}), spec('tool_call', 'Tool calls', 'boolean',false,{defaultValue:true}),
    spec('structured_output', 'Structured output', 'boolean',false,{defaultValue:false}), spec('incremental_input', 'Incremental input', 'boolean',false,{defaultValue:false}),
    spec('usage_reporting', 'Usage reporting', 'boolean',false,{defaultValue:true}),
    spec('hosted_image_generation','Hosted image generation','boolean',true,{
      description:'Use built-in images with Codex subscriptions or API-key Responses. Enable Image input for edits. A dedicated image model takes priority.'}),
    spec('image_generation','Image generation','boolean',true),spec('image_edit','Image editing','boolean',true),
    spec('speech_generation','Speech generation','boolean',true),spec('audio_transcription','Audio transcription','boolean',true),
  ]);
  const runtime = group('runtime', 'Runtime', ['runtime'], [
    spec('model_request_limit_per_turn', 'Model requests per turn', 'number', true, {defaultValue:0, description:'Defaults to 0 (unlimited requests).'}),
    spec('auto_compact', 'Automatic compaction', 'boolean', true, {defaultValue:true,
      description:'On by default. Uses extra model requests to summarize history under pressure, after a complete tool batch or turn.'}),
    spec('task_selection','Context selection','boolean',true,{defaultValue:true,description:'Select relevant context when available. An empty first Chat selection needs no model request. Off continues locally. Applies to the next Chat turn.'}),
    spec('compaction_reasoning_effort', 'Compaction reasoning effort', 'text', true),
    spec('task_selection_reasoning_effort', 'Task selection reasoning effort', 'text', true),
  ]);
  const prompts = group('prompts', 'Prompts & agent', [], [
    spec('agent_definition', 'Agent definition path', 'text', true, {description:'Selects the files in Agent content. To update this session’s bound instructions, use /agent reload <path>. A different agent identity starts a new session with /agent use <path>.'}),
    spec('prompts.personal_file', 'Personal prompt file', 'text', true),
    spec('prompts.project_file', 'Project prompt file', 'text', true),
  ]);
  const mcp = collection('mcp', 'MCP servers', 'mcp_servers', names(config, 'mcp_servers'), [
    spec('url', 'HTTP endpoint', 'text', true),
    spec('command', 'Stdio command', 'text', true),
    spec('args', 'Command arguments', 'list', true, {writeOnly:true, description:'Replace the complete argument list. It can contain credentials.'}),
    spec('env', 'Environment variables', 'secretMap', true),
    spec('cwd', 'Working directory', 'text', true),
    spec('protocol_version', 'Protocol version', 'select', false, {options:['2025-11-25', '2026-07-28']}),
    spec('credential_ref', 'Bearer credential reference', 'text', true),
    spec('timeout_ms', 'Request timeout (ms)', 'number', true, {defaultValue:60000}),
    spec('startup_timeout_ms', 'Startup timeout (ms)', 'number', true, {description:'Defaults to the request timeout.'}),
  ]);
  return [providers, profiles, capabilities, runtime, group('context', 'Context budget', ['runtime', 'context_budget'], budget), prompts, mcp];
}
