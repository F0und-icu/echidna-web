import type {ComposerSettings} from './composer.js';
import type {ContextMode,Contribution,TurnCost} from './knowledge.js';
import type {InputRecovery,SessionStatus,Usage} from './workbench.js';

export type WorkState = 'queued' | 'running' | 'awaiting_report' | 'review' | 'accepted' | 'failed' | 'cancelled' | 'unknown';
export interface Mission {
  pendingStart?:{requested:boolean;selection?:Record<string,unknown>;error?:string};
  limits?:string;
  id:string; title:string; goal:string; acceptance:string[]; state:'active' | 'paused' | 'completed';
  commander:string; parallelism:number; created:string; report:string | null; reportSession?:string; verification:{criterion:string;reports:string[]}[];
  unmet_criteria?:string[];
}
export interface Worker {
  id:string; name:string; purpose:string; commander:boolean; project:string; definition:string; config:string;
  session:string | null; sessions:string[]; created:string;
  defaultsSyncSession?:string;
  pendingArchive?:{session:string;error?:string};
  sessionScopes?:Record<string,{mission:string;isolation?:'independent'|'evidence_only'}>;
}
export interface WorkItem {
  subjects?:string[]; conditional_criteria?:string[]; mission_criteria?:string[];
  context_mode?:ContextMode;
  knowledge_refs?:string[];
  reframe?:RouteDecision; replaces?:{item:string;attempt:string|null}; supersededBy?:string; closedBy?:string;
  plannedBy?:'commander'|'operator';
  input_modality?:'text'|'image'; min_context?:number; task_selection?:boolean;
  id:string; mission:string; title:string; objective:string; inputs:string[]; acceptance:string[];
  inputPins?:{path:string;hash:string;declaredPath?:string}[];
  dependencies:string[]; resources:string[]; worker:string|null; eligibleWorkers?:string[];
  state:WorkState; dispatched:boolean; blocker:string|null; created:string;
  proposition?:{statement:string;version:string;boundary:string;check:string};
  question?:string; decisions?:RouteDecision[]; checkpointSeconds?:number;
  stop?:{kind:'excluded'|'resolved'|'blocked';reason:string;time:string;reopen_condition?:string};
}
export interface RouteDecision {reports:string[];reason:string;time:string}
export interface ToolObservation {name:string;call:string;status:string;time:string}
export interface Attempt {
  turns?:TurnCost[];
  id:string; item:string; worker:string; session:string | null; state:WorkState; started:string; ended:string | null;
  inputStarted:boolean;
  configRevision:string | null; configPath:string|null; model:string | null; effort:string | null; vision:string | null; visionEffort:string|null;
  baselineAudits:string[]; usage:Usage[]; error:string | null; report:string | null;
  configurations:AttemptConfiguration[];
  claimTiming?:{wakeMs:number;selection?:{requests:number;ms:number;effort:string|null}};
  checkpoint?:{due:string;notified?:string;receipt?:ToolObservation};
  sources?:{report:string;path:string;hash:string}[];
}
export interface AttemptConfiguration {time:string;revision:string;path:string;model:string;effort:string|null;vision:string|null;visionEffort:string|null;task_selection?:boolean}
export interface Evidence {path:string; hash:string; bytes:number; snapshot:string; indexTerms?:string[]}
export interface Report {
  knowledge?:Contribution[];
  id:string; attempt:string; summary:string; checks:{criterion:string; result:string; evidence:string[]; not_applicable?:string; assertions?:{path:string;contains:string}[]}[];
  artifacts:Evidence[]; limitations:string[]; submitted:string; decision:'pending' | 'accepted' | 'returned';
  review:string | null; reviewedBy?:string; verifies?:string;
  conclusion?:'supported'|'excluded'|'inconclusive';
  screenshotWarning?:boolean;
  integrity?:{algorithm:'sha256';verifiedAt:string;originals:number;retainedCopies:number;sourcePins:number;inputPins:number};
}
export interface Lesson {
  author?:'operator'|'commander';
  id:string; worker:string; report:string; lesson:string; appliesTo:string; counterexample:string;
  created:string; memoryPath:string;
}
export interface Evaluation {
  id:string; worker:string; baseline:string; candidate:string; conclusion:string; created:string;
  baselineMetrics:{accepted:boolean; elapsedMs:number | null; reports:number; tokens:number};
  candidateMetrics:{accepted:boolean; elapsedMs:number | null; reports:number; tokens:number};
}
export interface GraphChange {
  kind:'submitted'|'accepted'|'returned'|'blocked'|'unlocked'|'failed'|'unknown';
  item:string; report?:string; reason?:string;
}
export interface MissionEvent {sequence:number; time:string; mission:string | null; worker:string | null; item:string | null; kind:string; text:string}
export interface InboxMessage {
  id:string;worker:string;text:string;kind:'operator'|'host'|'agent';state:'queued'|'sent'|'unknown'|'cancelled';created:string;
  operatorSession?:string;
  graph?:{mission:string;item:string;outcome?:'claimed'|'unclaimed'|'interrupted';resolution?:string};
  awaitingReport?:string;
  task_selection?:boolean;
  continuation?:{attempt:string;session:string;ended:string|null;turn:number;resolution?:string};
  checkpoint?:string;
  cancelReason?:string;
  reviews?:string[];
  plan?:string[];
  attachment?:{path:string;name:string;kind:'image'|'audio'};
}
export interface ReviewImpact {unlocks:string[];choices:string[]}
export interface GraphTask {
  item:string;ready:boolean;reason:string|null;dependencies:string[];
  selectingWorker?:string;
  waitingDecision?:string[];impact?:ReviewImpact;receipt?:ToolObservation;needsPlan?:boolean;
}
export interface GraphWorker {worker:string;state:'idle'|'waking'|'working'|'review'|'blocked'|'disconnected';item:string|null}
export interface VerificationPath {mission:string;criterion:string;ends:string[];items:string[]}
export interface TaskGraph {revision:number;tasks:GraphTask[];workers:GraphWorker[];paths:VerificationPath[]}
export interface MissionData {
  missions:Mission[]; workers:Worker[]; items:WorkItem[]; attempts:Attempt[]; reports:Report[];
  lessons:Lesson[]; evaluations:Evaluation[]; inbox:InboxMessage[];
}
export interface WorkerView extends Worker {
  capacity?:import('./workbench.js').ContextCapacity;
  sessionStates:Record<string,SessionStatus>;
  connected:boolean; ready:boolean; recoveryRequired:boolean; activity:string; activityTime:string|null; settings:ComposerSettings | null;
  recovery?:InputRecovery;
}
export type SidebarWorker=Pick<WorkerView,'id'|'name'|'purpose'|'commander'|'session'|'sessions'|'sessionStates'|'connected'|'ready'|'recovery'>;
export interface MissionSidebar { workers:SidebarWorker[] }
export interface MissionSnapshot extends Omit<MissionData, 'workers'> {
  workers:WorkerView[]; revision:number; events:MissionEvent[]; sourceProject:string; controlCommand:string[]; defaults:ComposerSettings;
  graph:TaskGraph;
}
export interface MissionCommand {operation_id:string; action:string; [key:string]:unknown}
