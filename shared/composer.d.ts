export interface ComposerSelection {model: string; effort: string | null}
export interface ComposerProvider extends ComposerSelection {id: string; catalog?:true; retained?:true}
export type VisionMode = 'auto' | 'primary_direct' | 'secondary_tool' | 'disabled';
export interface VisionSelection {
  mode: VisionMode;
  route: Exclude<VisionMode, 'auto'> | 'unavailable';
  model: string | null;
}
export interface ComposerSettings {
  session: string;
  revision: string;
  resourcesRevision: string;
  pendingReopen: boolean;
  queued: boolean;
  provider: string;
  current: ComposerSelection;
  providers: ComposerProvider[];
  vision: VisionSelection & {provider: string | null; current: ComposerSelection | null; primaryImage: boolean; providers: ComposerProvider[]};
}
export type ComposerEdit =
  | (ComposerSelection & {role?: 'text'; provider: string; revision: string; resourcesRevision: string})
  | {role: 'vision'; mode: VisionMode; provider: string | null; model?: string; effort?: string | null; revision: string; resourcesRevision: string};
