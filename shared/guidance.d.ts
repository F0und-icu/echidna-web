export type GuidanceGroup = 'persona' | 'work' | 'methods' | 'domains' | 'phases' | 'rules';
export type AgentSource = {kind:'builtin';template:'research'|'technical_writing'} | {kind:'local';manifest_path:string};

export interface OperatingGuide {text: string}

export interface GuidanceEntry {
  id: string;
  group: GuidanceGroup;
  label: string;
  path: string;
}

export interface GuidanceCatalog {
  name: string;
  builtin: boolean;
  research: {enabled:boolean;domain:string|null;phase:string|null};
  rsi: {source: string | null; enabled: boolean; persona: boolean; methods: boolean; improvement: boolean; fixedRulesFile: string | null};
  documents: GuidanceEntry[];
}

export interface GuidanceDocument {
  id: string;
  path: string;
  text: string;
  revision: string;
}
