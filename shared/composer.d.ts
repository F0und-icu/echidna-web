export interface ComposerSelection {model: string; effort: string | null}
export interface TaskVision {mode: VisionMode; dedicated?: ComposerSelection & {provider:string}}
export interface ComposerProvider extends ComposerSelection {id: string; catalog?:true; manual?:true; retained?:true}
export type MediaRole = 'image'|'speech'|'transcription';
export interface MediaSelection {provider:string|null;model:string|null;capability_mapping:string|null}
export interface MediaSettings {
  image_route:'text_model'|'codex'|'dedicated'|'unavailable';
  image_capabilities:{generation:boolean;editing:boolean};
  hosted_image:{model:string|null;available:boolean;availability:'ready'|'shared'|'undeclared'|'api_required'};
  image:MediaSelection;
  speech:MediaSelection;
  transcription:MediaSelection;
  providers:(ComposerProvider & {default_mappings:Record<MediaRole,string|null>})[];
  mappings:{id:string;image:boolean;speech:boolean;transcription:boolean}[];
  presets:Record<MediaRole,string[]>;
}
export type VisionMode = 'auto' | 'primary_direct' | 'secondary_tool' | 'disabled';
export interface VisionSelection {
  mode: VisionMode;
  route: Exclude<VisionMode, 'auto'> | 'unavailable';
  model: string | null;
}
export interface RuntimeSettings {
  model_request_limit_per_turn: number;
  auto_compact: boolean;
  task_selection: boolean;
  compaction_reasoning_effort: string | null;
  task_selection_reasoning_effort: string | null;
}
export interface AppliedConfiguration {
  revision: string;
  provider: string;
  current: ComposerSelection;
  vision: VisionSelection & {provider: string | null; current: ComposerSelection | null};
  runtime: RuntimeSettings;
}
export interface ConfigurationUpdate {
  revision: string;
  taskSelection?: boolean;
  autoCompact?: boolean;
  status: 'saved' | 'queued' | 'applying' | 'applied' | 'rejected' | 'failed' | 'pending_reopen';
  message: string;
}
export interface ComposerSettings {
  catalogs?:import('./model-catalog.js').ModelCatalogs;
  session: string;
  revision: string;
  resourcesRevision: string;
  pendingReopen: boolean;
  queued: boolean;
  applied: AppliedConfiguration | null;
  update: ConfigurationUpdate;
  provider: string;
  current: ComposerSelection;
  providers: ComposerProvider[];
  textOnlyProviders?: string[];
  vision: VisionSelection & {provider: string | null; current: ComposerSelection | null; primaryImage: boolean; providers: ComposerProvider[]};
  media?:MediaSettings;
}
export type ComposerEdit =
  | (ComposerSelection & {role?: 'text'; provider: string; manual?:true; revision: string; resourcesRevision: string;taskVision?:TaskVision})
  | {role: 'vision'; mode: VisionMode; manual?:true; provider: string | null; model?: string; effort?: string | null; revision: string; resourcesRevision: string}
  | {[Role in MediaRole]:{role:Role;provider:string|null;model?:string;capability_mapping?:string;revision:string;resourcesRevision:string}}[MediaRole]
  | {role:'hosted_image';model:string|null;useSharedCapabilities?:boolean;revision:string;resourcesRevision:string};
