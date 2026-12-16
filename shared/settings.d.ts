import type {AppliedConfiguration, ConfigurationUpdate} from './composer.js';

export type SettingKind = 'text' | 'secret' | 'select' | 'number' | 'boolean' | 'list' | 'secretMap';
export type SettingValue = string | number | boolean | string[];
export interface SettingField {
  path: string[];
  label: string;
  kind: SettingKind;
  unit?: 'bps';
  optional: boolean;
  configured: boolean;
  value?: SettingValue;
  defaultValue?: string | number | boolean;
  options?: string[];
  description?: string;
  writeOnly?: boolean;
  keys?: string[];
}
export interface SettingGroup {
  id: string;
  title: string;
  fields: SettingField[];
  collection?: string;
  template?: SettingField[];
}
export interface SettingsDoc {
  path: string;
  revision: string;
  groups: SettingGroup[];
}
export type SettingsScope = 'session' | 'resources';
export interface SessionSettingsDoc extends SettingsDoc {
  session: string;
  scope: SettingsScope;
  resourcesSaved: boolean;
  pendingReopen: boolean;
  applied: AppliedConfiguration | null;
  update: ConfigurationUpdate;
}
export interface SettingChange {
  path: string[];
  value: SettingValue | Record<string, string | null> | null;
}

export interface McpEndpoint {
  transport: 'stdio' | 'http';
  protocol: string;
}
export type McpScope = 'project' | 'session';
export interface McpRegistration {
  version: number;
  enabled: boolean;
  endpoint: McpEndpoint | null;
}
export interface McpConnection extends McpEndpoint {
  name: string;
  version: number;
  enabled: boolean;
  connection: 'ready' | 'closed' | 'disconnected' | 'unknown';
  tools: number;
}
export interface McpServer {
  name: string;
  scope: McpScope;
  // Absent leaves the inherited setting alone. Null explicitly masks it.
  applied?: McpRegistration | null;
  pending?: McpRegistration | null;
  active?: McpConnection;
}
export interface McpInventory {
  version: number;
  session: 'none' | 'disconnected' | 'unreported' | 'running';
  servers: McpServer[];
}
