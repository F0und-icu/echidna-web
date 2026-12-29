import {node as el,loadingPreview} from '../dom.js';
import {api,requireSameScope,watchScope} from '../api.js';
import type {OperatorScope} from '../../shared/capabilities.js';
import { isRecord } from './tool-payload.js';
import {receiptView} from './receipt.js';
import type { CommandReceipt, ToolFrame, OutputReply, OutputStream } from '../../shared/conversation.js';
import type { ReadOutput, ToolElement } from './types.js';

// One check per transcript, shared by all its command disclosures. Raw frames
// and command names are sensitive too, even before the first output read.
export function commandAccess(log:HTMLElement,path:string) {
  let checked:Promise<OperatorScope>|undefined,scope:OperatorScope|undefined,stop:(()=>void)|undefined;
  function suspend(){
    if(!checked)return;
    checked=undefined;
    stop?.();stop=undefined;
    log.setAttribute('data-command-paused','');
  }
  function clear(reason?:string){
    suspend();
    if(!log.hasAttribute('data-command-paused'))return;
    for(const item of log.querySelectorAll<ToolElement>('.tool-record'))item.resetCommand?.(reason);
    log.removeAttribute('data-command-paused');
  }
  function lost(error:unknown){clear(error instanceof Error?error.message:String(error));}
  async function check() {
    const request=checked??=api<OperatorScope>(path);
    try {
      const latest=await request;
      if(request!==checked)return false;
      if(scope)requireSameScope(latest,scope);
      scope=latest;
      stop??=watchScope(path,scope,lost);
      return true;
    } catch(error){if(request===checked)lost(error);return false;}
  }
  async function inspectCommand(item:ToolElement) {
    if(await check()&&item.open&&log.contains(item))item.showCommand?.();
  }
  // Keep in-flight worker reads attached to their original DOM, but never
  // reveal that cache on return before checking the original identities.
  async function resume(){
    if(!log.hasAttribute('data-command-paused')||!await check())return;
    log.removeAttribute('data-command-paused');
    for(const item of log.querySelectorAll<ToolElement>('.tool-record[open]'))if(item.resetCommand)item.showCommand?.();
  }
  return {inspectCommand,clear,suspend,resume};
}

const previewLimit=16384;
export function boundedPreview(text:string) {
  return text.length>previewLimit?text.slice(0,previewLimit)+'\n… Preview truncated.':text;
}

function originalRecord(text: string) {
  const raw = el('details', 'frame-source');
  const pre = el('pre', 'tool-return', boundedPreview(text));
  pre.tabIndex = 0;
  raw.append(el('summary', '', 'Original record'), pre);
  return raw;
}

function savedCommandResult(frame: ToolFrame): Record<string, unknown> | undefined {
  if (frame.result) return frame.result;
  // Resumed single-command frames contain the JSON emitted by session export.
  if (frame.name === 'run_command' && frame.stage === 'recorded' && !frame.time && frame.text) {
    try {
      const value: unknown = JSON.parse(frame.text);
      return isRecord(value) ? value : undefined;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      // Older descriptive frames still have their original text.
    }
  }
}

function renderOutput(target: HTMLElement, frame: ToolFrame, data: OutputReply | null, shown?:CommandReceipt) {
  const saved = savedCommandResult(frame);
  const preview = !data?.streams.length && saved && ['stdout', 'stderr'].some(key => typeof saved[key] === 'string');
  const title = el('div', 'output-toolbar');
  title.append(el('span', 'output-label', preview ? 'Saved preview' : 'Output'));
  const exit = data?.exit_code;
  if (exit != null) {
    const code = el('span', 'output-exit', 'Exit ' + exit);
    code.dataset.state = exit === 0 ? 'succeeded' : 'failed';
    title.append(code);
  }
  target.replaceChildren();
  if(data?.receipt) {
    if(!shown)target.append(receiptView(data.receipt));
  }
  else if(exit==null)target.append(el('p','output-note attention','Receipt unavailable · Direct process result unconfirmed.'));
  target.append(title);
  type PreviewStream = Pick<OutputStream, 'stream' | 'text'> & {complete?: undefined;preview_truncated?:undefined};
  const streams: Array<OutputStream | PreviewStream> = preview
    ? (['stdout', 'stderr'] as const).flatMap(stream => typeof saved[stream] === 'string' ? [{stream, text:saved[stream]}] : [])
    : data?.streams || [];
  let displayed = false;
  for (const stream of streams) {
    if (!stream.text && stream.complete !== false) continue;
    displayed = true;
    const box = el('section', 'stream-region'), head = el('div', 'stream-heading');
    box.dataset.stream = stream.stream;
    head.append(el('span', 'stream-name', stream.stream));
    if (stream.complete === false) {
      head.append(el('small', 'stream-note', stream.retained_bytes + ' of ' + stream.observed_bytes + ' bytes retained'));
    }
    if(stream.preview_truncated)head.append(el('small','stream-note','Preview truncated'));
    box.append(head, stream.text ? el('pre', 'stream-text', boundedPreview(stream.text)) : el('p', 'output-note', 'No bytes retained.'));
    target.append(box);
  }
  if (preview && saved.truncated) target.append(el('p', 'output-note', 'Preview truncated.'));
  if (!displayed) {
    const bothEmpty = streams.length === 2 && !(preview && saved.truncated);
    target.append(el('p', 'output-note', bothEmpty ? 'No output.' : 'No retained output.'));
  }
  if (typeof saved?.error === 'string' && saved.error) target.append(el('p', 'output-note attention', boundedPreview(saved.error)));
}

export function commandOutput(block: HTMLElement, frame: ToolFrame, onReadOutput?: ReadOutput,shown?:CommandReceipt) {
  const target = el('div', 'output-streams');
  block.append(target);
  let requested = false;
  const load = async () => {
    if (requested) return;
    requested = true;
    target.replaceChildren(loadingPreview('Loading output…'));
    try {
      const data = onReadOutput && frame.call_id ? await onReadOutput(frame.call_id, frame.index ?? null) : null;
      if(shown&&(shown.evidence_ref!==data?.receipt?.evidence_ref||shown.scope_ref!==data.receipt.scope_ref))
        throw new Error('This command record changed. Refresh the history.');
      renderOutput(target, frame, data,shown);
      if(frame.text)block.append(originalRecord(frame.text));
    } catch (error) {
      const missing = error instanceof Error && 'status' in error && error.status === 404;
      target.replaceChildren();
      if (missing) {
        target.append(el('p','output-note attention','No retained output preview.'));
        return;
      }
      const notice = el('p', 'output-note attention', (error instanceof Error ? error.message : String(error)) + ' ');
      const retry = el('button', 'small-button output-retry', 'Retry');
      retry.type = 'button';
      retry.onclick = () => { requested = false; void load(); };
      notice.append(retry);
      target.append(notice);
    }
  };
  return load;
}
