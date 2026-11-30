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
