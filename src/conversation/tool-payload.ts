import type { ToolFrame } from '../../shared/conversation.js';
import {node as element} from '../dom.js';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fieldsView(value: Record<string, unknown>, name: string) {
  const view = document.createDocumentFragment();
  const fields = element('dl', 'tool-fields');
  const content = name === 'read_file' && typeof value.content === 'string' ? value.content : undefined;
  for (const [key, item] of Object.entries(value)) {
    if (content !== undefined && (key === 'content' || item === null || (key === 'truncated' && item === false) ||
        (key === 'selected_bytes' && item === value.original_bytes))) continue;
    const title = key.replaceAll('_', ' ');
    const text = typeof item === 'string' ? item : JSON.stringify(item, null, 2);
    const field = element('dd');
    if (text.includes('\n')) field.append(element('pre', 'tool-payload', text));
    else field.textContent = text;
    fields.append(element('dt', '', title.charAt(0).toUpperCase() + title.slice(1)), field);
  }
  if (fields.childElementCount) view.append(fields);
  if (content !== undefined) view.append(element('pre', 'tool-result-text tool-payload', content));
  return view;
}

// ContentView does not escape newlines in field values. Only split a file read
// when the complete fixed trailer follows the first possible content boundary.
function filePreview(body: string, stage: string): Record<string, unknown> | undefined {
  if (stage === 'started') {
    const match = /^path: ([^\n]+)\n*$/.exec(body);
    return match ? {path: match[1]} : undefined;
  }
  if (stage !== 'recorded' || !body.startsWith('content: ')) return;
  const boundary = body.indexOf('\nend_line: ');
  if (boundary < 0) return;
  const trailer = /^\nend_line: (null|\d+)\noriginal_bytes: (\d+)\npath: ([^\n]+)\nselected_bytes: (\d+)\nstart_line: (null|\d+)\ntruncated: (true|false)\n*$/.exec(body.slice(boundary));
  if (!trailer) return;
  return {path: trailer[3], original_bytes: trailer[2], selected_bytes: trailer[4],
    start_line: trailer[5] === 'null' ? null : trailer[5], end_line: trailer[1] === 'null' ? null : trailer[1],
    truncated: trailer[6] === 'true', content: body.slice('content: '.length, boundary)};
}

export function toolPayload(frame: ToolFrame) {
  const view = document.createDocumentFragment();
  let body = frame.text;
  if (!frame.time && ['requested', 'recorded'].includes(frame.stage)) {
    // The session exporter serializes ToolCall.arguments and ToolResult.output as JSON.
    let data: unknown;
    try {
      data = JSON.parse(body);
    } catch (error) {
      if (error instanceof SyntaxError) return element('pre', 'tool-payload', body);
      throw error;
    }
    if (isRecord(data) && Object.keys(data).length) {
      return fieldsView(data, frame.name);
    }
    if (typeof data === 'string') body = data;
  } else {
    const header = /^\n?[┌└] Tool #\d+ · ([^·\n]+) · ([^\n]*)\n/.exec(body);
    if (header && header[1] === frame.name) {
      body = body.slice(header[0].length);
      // Keep a failure reason, cache/reuse note or partial result from the header.
      const status = header[2].split(/ · (?:elapsed [\d.]+s|configured deadline [\d.]+s)(?: |$)/, 1)[0];
      if (!['completed', 'failed', 'cancelled', 'running (result not yet persisted)'].includes(status)) {
        view.append(element('p', 'output-note', status));
      }
      if (frame.name === 'read_file') {
        const file = filePreview(body, frame.stage);
        if (file) {
          view.append(fieldsView(file, frame.name));
          return view;
        }
      }
    }
  }
  if (body) view.append(element('pre', 'tool-payload', body));
  return view;
}
