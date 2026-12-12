import {node as el,loadingPreview} from '../dom.js';
import { isRecord } from './tool-payload.js';
import type { ToolFrame, OutputReply, OutputStream } from '../../shared/conversation.js';
import type { ReadOutput } from './types.js';

function originalRecord(text: string) {
  const raw = el('details', 'frame-source');
  const pre = el('pre', 'tool-return', text);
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

function renderOutput(target: HTMLElement, frame: ToolFrame, data: OutputReply | null) {
  const saved = savedCommandResult(frame);
  const preview = !data?.streams.length && saved && ['stdout', 'stderr'].some(key => typeof saved[key] === 'string');
  const title = el('div', 'output-toolbar');
  title.append(el('span', 'output-label', preview ? 'Saved preview' : 'Output'));
  const exit = data?.exit_code ?? saved?.exit_code ?? frame.exit_code;
  if (exit != null) {
    const code = el('span', 'output-exit', 'Exit ' + exit);
    code.dataset.state = exit === 0 ? 'succeeded' : 'failed';
    title.append(code);
  }
  target.replaceChildren(title);
  type PreviewStream = Pick<OutputStream, 'stream' | 'text'> & {complete?: undefined};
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
    box.append(head, stream.text ? el('pre', 'stream-text', stream.text) : el('p', 'output-note', 'No bytes retained.'));
    target.append(box);
  }
  if (preview && saved.truncated) target.append(el('p', 'output-note', 'Preview truncated.'));
  if (!displayed) {
    const bothEmpty = streams.length === 2 && !(preview && saved.truncated);
    target.append(el('p', 'output-note', bothEmpty ? 'No output.' : 'No retained output.'));
  }
  if (typeof saved?.error === 'string' && saved.error) target.append(el('p', 'output-note attention', saved.error));
}

export function commandOutput(block: HTMLElement, frame: ToolFrame, onReadOutput?: ReadOutput) {
  const target = el('div', 'output-streams');
  block.append(target);
  if (frame.text) block.append(originalRecord(frame.text));
  let requested = false;
  const load = async () => {
    if (requested) return;
    requested = true;
    target.replaceChildren(loadingPreview('Loading output…'));
    try {
      const data = onReadOutput && frame.call_id ? await onReadOutput(frame.call_id, frame.index ?? null) : null;
      // A retained Session view may be detached while this read completes.
      renderOutput(target, frame, data);
    } catch (error) {
      const missing = error instanceof Error && 'status' in error && error.status === 404;
      if (missing || savedCommandResult(frame)) renderOutput(target, frame, null);
      else target.replaceChildren();
      if (missing) return;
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
