import type {CatalogModel} from './model-catalog.js';

/** Native read contract. All classifications, denominators and comparisons belong to Echidna. */
export type Gap = {field:string;reason:string;needs:string};
type Base = {subject_id:string;revision:string;display_name:string;state:string;unknown:Gap[]};
type Last = {outcome:string;observed_at:string;valid_until:string|null;event_id:string};
export type Model = Base & {kind:'model';data:{
  provider:string;protocol:string;channel:string;alias:string;identity:{vendor:string;canonical_id:string;version:string}|null;
  authorization:boolean|null;config_id:string|null;configured_at?:string;mapping:string|null;configured:Record<string,unknown>|null;
  declared:CatalogModel|null;
  catalog:{state:string;checked_at:string|null;complete_at:string|null};
  service:{current:string;attempts:number;last:Last|null;last_success:string|null;input_tokens:number|null;output_tokens:number|null;
    last_latency_ms:number|null;previous_latency_ms:number|null};
  public:{event_id:string;state:string;claim:{metric:string;condition:string;result:string}}[];
}};
type Field = {state:string;value:string|null;evidence_refs:string[];last_known?:{value:string;observed_at:string}};
export type DocumentSubject = Base & {kind:'document';data:{fields:Record<string,Field>}};
export type Quality = {outputs:number;schema_valid:number;schema_known:number;checked:number;correct_among_checked:number;
  accuracy_all:number|null;correct_bounds:[number,number]|null;unreviewed:number;first_sample:string|null;last_sample:string|null;conflicts:string[]};
type Attribution = {model:string;revision:string;config_id:string};
export type Activity = Base & {kind:'activity';data:{
  definition:{field:string;document:string;modality:string;condition:string;output:string;acceptance:string;rule_version:string};
  document_revision:string;fact:Field;quality:Quality;
  models:{attribution:Attribution;alias:string;provider:string;declared_input:boolean|null;authorization:boolean|null;service:string;
    quality:Quality;unknown:Gap[]}[];
  other_cohorts:{attribution:Attribution|null;applicability:string;condition:string;rule_version:string;quality:Quality}[];
}};
export type Subject = Model|DocumentSubject|Activity;
export type Evidence = {event_id:string;observed_at:string;recorded_at:string;valid_until:string|null;source_ref:string;
  source_kind:string;supersedes:string|null;dependency_refs:string[];freshness:string;claim:Record<string,unknown> & {kind:string}};
type Summary = {state:string;revision:string;conclusion:Record<string,unknown>};
export type Change = {subject_id:string;display_name:string;generation:number;at:string;reason:string;before:Summary|null;after:Summary;
  cause:{event_id:string;observed_at:string;source_ref:string;supersedes:string|null}|null;
  differences:{field:string;before:unknown;after:unknown}[]};
export interface OperatorScope {id:string;projectIdentity:string;sessionIdentity:string|null}
export interface CapabilitySnapshot {
  operator_scope:OperatorScope;
  command_resource?:{scope_ref:string;session_id:string;schema_revision:2}|null;
  schema_version:1;scope:string;generation:number;as_of:string;evaluated_at:string;has_updates:boolean;
  stale:boolean;sync_error?:string;last_known?:Subject[];
  rule_version:number;subjects:Subject[];changes:Change[]|null;evidence:Evidence[]|null;
  unassigned_audits:{provider:string;alias:string;attempts:number;with_usage:number;input_tokens:number|null;output_tokens:number|null;last_attempt:string}[]|null;
}
