import type {Report,VerificationPath,WorkItem} from './mission.js';

export type KnowledgeKind='evidence'|'observation'|'fact'|'hypothesis'|'question';
export type ContextMode='shared'|'evidence_only'|'independent'|'synthesis';
export type ClaimRelation='supports'|'refutes'|'invalidates';
export interface Contribution {
  kind:Exclude<KnowledgeKind,'evidence'>;
  subject:string;
  statement:string;
  criterion:string;
  version?:string;
  supersedes?:string;
  condition?:string;
  relation?:{kind:ClaimRelation;target:string};
}
export interface KnowledgeOrigin {
  mission:string;task:string;worker:string;report?:string;time:string;
}
export type KnowledgeStatus='pending'|'returned'|'retained'|'observed'|'verified'|'open'|'resolved'|'unverified'|'superseded'|'invalidated'|'reviewed';
export interface KnowledgeNode {
  id:string;kind:KnowledgeKind;subject:string;statement:string;version?:string;
  revision:number;status:KnowledgeStatus;origins:KnowledgeOrigin[];
  condition?:string;disputed?:boolean;
  evidence:string[];criterion?:string;lesson?:{id:string;worker:string};limit?:string;
  citations?:{criterion:string;path:string;hash:string;report:string;index:number}[];
  conclusion?:Report['conclusion']; disposition?:WorkItem['stop']; verifiedBy?:string;
  artifact?:{report:string;index:number;bytes:number;hash:string;indexed:boolean};
}
export interface KnowledgeEdge {
  from:string;to:string;relation:ClaimRelation|'addresses'|'supersedes'|'derived_from'|'learned_from';
}
export interface TurnCost {
  requests:number;
  firstDeltaMs:number;
  deltas:number;
  firstOutput?:{ms:number;count:number};
  knowledge?:{offered:number;selected:number;offeredBytes:number;selectedBytes:number};
}
export interface KnowledgeCost {
  firstOutputMs:number;outputs:number;
  requests:number;usageReports:number;input:number;output:number;
  firstDeltaMs:number;deltas:number;offered:number;selected:number;offeredBytes:number;selectedBytes:number;
}
export interface KnowledgeGraph {
  project:string;revision:number;nodes:KnowledgeNode[];edges:KnowledgeEdge[];
  cost:KnowledgeCost;
  tasks:{id:string;title:string;mission:string;subjects:string[];context_mode?:ContextMode;knowledge_refs?:string[]}[];
  missions:{id:string;title:string;goal:string;limits?:string;acceptance:string[]}[];
  related?:{id:string;reasons:string[]}[];
  reasoning?:{steps:ReasoningStep[];paths:VerificationPath[]};
}
export interface ReasoningStep extends Pick<WorkItem,'id'|'title'|'objective'|'state'|'question'|'reframe'|'dependencies'|'decisions'|'stop'|'context_mode'|'blocker'|'mission_criteria'|'replaces'|'supersededBy'|'closedBy'|'proposition'> {
  reports:(Pick<Report,'id'|'summary'|'conclusion'|'review'|'reviewedBy'|'verifies'|'decision'> & {worker:string;session:string|null;checks:Pick<Report['checks'][number],'criterion'|'result'|'not_applicable'>[]})[];
  attempts:number;
  needsPlan:boolean;
}
