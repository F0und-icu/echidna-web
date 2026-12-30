/** Readable projection of the native Adapter's encoded request; never a complete wire body. */
export interface ModelRequest {
  phase:'prepared_for_send';
  model:string;
  delivery:'full'|'incremental';
  content:{instructions:string;input:Record<string,unknown>[];text:unknown;previous_response_id:string|null;
    hosted_image_tool?:{type:'image_generation';model?:string;quality?:'low'|'medium'|'high'|'auto'}}
    | {messages:Record<string,unknown>[];response_format:unknown};
  omitted:string[];
  truncated:false;
}
export interface RequestCapture extends Omit<ModelRequest,'content'> {run_id:string;request_id:number}
export type ModelResponse =
  | {kind:'response_status';status:number}
  | {kind:'hosted_image';item_id:string;media_type:string;size_bytes:number;state:'observed'}
  | {kind:'response_error';category:'http_error'|'transport_error'|'protocol_rejected'|'provider_rejected'|'omitted';text:string}
  | {kind:'text_delta'|'reasoning_delta';text:string}
  | {kind:'reasoning_item';text:string;matches_deltas:boolean}
  | {kind:'reasoning_summary';text:string;starts_part:boolean}
  | {kind:'tool_call';call:{call_id:string;name:string;arguments:unknown}};

export type MediaOperation = 'generate_image'|'edit_image'|'generate_speech'|'transcribe_audio';
export interface MediaOperationCapture {
  operation:MediaOperation;
  call_id:string;
  phase:'started'|'completed'|'failed'|'unknown';
  request:Record<string,unknown>|null;
  response:Record<string,unknown>|null;
  request_id:string|null;
  error:string|null;
}
