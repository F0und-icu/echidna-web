export type GuidanceGroup = 'persona' | 'work' | 'methods' | 'domains' | 'phases' | 'rules';

export interface GuidanceEntry {
  id: string;
  group: GuidanceGroup;
  label: string;
  path: string;
}

export interface GuidanceCatalog {
  name: string;
  builtin: boolean;
  rsi: {source: string | null; enabled: boolean; persona: boolean; methods: boolean; improvement: boolean; fixedRulesFile: string | null};
  documents: GuidanceEntry[];
}

export interface GuidanceDocument {
  id: string;
  path: string;
  text: string;
  revision: string;
}
