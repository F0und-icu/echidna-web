import {createHash} from 'node:crypto';
import {constants as fs, read} from 'node:fs';
import {promisify} from 'node:util';
import type {ChildListReply, OutputReply, OutputStream} from '../../shared/conversation.js';
import {BadRequest} from '../errors.js';
import {directoryFlags, ProjectFiles, readBytes} from './project-files.js';

const checkpoint = 'tool.subcommand_checkpointed';
const outcome = 'tool.execution_outcome_recorded';
const reused = 'tool.execution_result_reused';
const receipt = 'tool.execution_receipt_recorded';
const cacheHit = 'tool.result_cache_hit';
const eventNames = [checkpoint, outcome, reused, receipt, cacheHit].map(type => Buffer.from(JSON.stringify(type)));
const readChunk = promisify(read);

interface Capture {
  stream: 'stdout' | 'stderr' | 'pty';
  child_index: number | null;
  blob_id: string;
  retained_bytes: number;
  observed_bytes: number;
  complete: boolean;
}
interface Child {
  index: number;
  status: string;
  result: {exit_code?: number | null};
}
interface ToolOutput {
  exit_code?: number | null;
  output_captures?: Capture[];
  commands?: Child[];
}
interface ToolResult {
  tool_name: string;
  call_id: string;
  status: string;
  output: ToolOutput | string | null;
}
interface Receipt {
  execution_id: string;
  output_captures?: Capture[];
}
type CommandEvent =
  | {event_type: typeof checkpoint; payload: Child & {tool_name: string; call_id: string; output_captures: Capture[]}}
  | {event_type: typeof receipt | typeof cacheHit; payload: {receipt: Receipt}}
  | {event_type: typeof outcome; payload: {receipt: Receipt; result: ToolResult}}
  | {event_type: typeof reused; payload: {result: ToolResult}};
interface RecordEntry {
  exit_code: number | null;
  captures: Capture[];
  status: string | null;
}

export class CommandOutput {
  private session: string | null = null;
  private offset = 0;
  private records = new Map<string, Map<number | null, RecordEntry>>();
  private pending: Promise<void> = Promise.resolve();

  constructor(private readonly project: string) {}

  private forCall(id: string): Map<number | null, RecordEntry> {
    let records = this.records.get(id);
    if (!records) {
      records = new Map();
      this.records.set(id, records);
    }
    return records;
  }

  private record(event: CommandEvent): void {
    switch (event.event_type) {
      case receipt:
      case cacheHit: {
        const r = event.payload.receipt;
        const call = r.execution_id.replace(/^execution:/, '');
        for (const capture of r.output_captures || []) {
          const records = this.forCall(call);
          const entry = records.get(capture.child_index) || {exit_code:null, captures:[], status:null};
          entry.captures.push(capture);
          records.set(capture.child_index, entry);
        }
        break;
      }
      case checkpoint: {
        const p = event.payload;
        if (p.tool_name === 'run_commands') this.forCall(p.call_id).set(p.index, {
          exit_code:p.result.exit_code ?? null, status:p.status, captures:p.output_captures
        });
        break;
      }
      case outcome:
      case reused: {
        const result = event.payload.result, output = result.output;
        if (!['run_command', 'run_commands'].includes(result.tool_name) || !output || typeof output !== 'object') return;
        const captures = (event.event_type === outcome ? event.payload.receipt : output).output_captures || [];
        const records = this.forCall(result.call_id);
        if (result.tool_name === 'run_command') {
          records.set(null, {exit_code:output.exit_code ?? null, status:result.status, captures});
        } else {
          for (const child of output.commands || []) records.set(child.index, {
            exit_code:child.result.exit_code ?? null, status:child.status, captures:captures.filter(c => c.child_index === child.index)
          });
        }
      }
    }
  }

  private async index(fd: number): Promise<void> {
    // The CLI can be midway through appending a frame. Advance the durable cursor
    // only across newlines, and leave the incomplete suffix for the next click.
    let position = this.offset;
    let pending: Buffer[] = [];
    for (;;) {
      const bytes = Buffer.allocUnsafe(64 * 1024);
      const {bytesRead} = await readChunk(fd, bytes, 0, bytes.length, position);
      if (!bytesRead) return;
      position += bytesRead;
      const chunk = bytes.subarray(0, bytesRead);
      let start = 0;
      for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, start)) {
        const last = chunk.subarray(start, end);
        const line = pending.length ? Buffer.concat([...pending, last]) : last;
        if (eventNames.some(name => line.includes(name))) this.record(JSON.parse(line.toString('utf8')) as CommandEvent);
        this.offset += line.length + 1;
        pending = [];
        start = end + 1;
      }
      if (start < bytesRead) pending.push(chunk.subarray(start));
    }
  }

  read(session: string, call: string, child: number | null, listChildren = false): Promise<OutputReply | ChildListReply | null> {
    // Concurrent requests share the append cursor. One failed read still rejects
    // its caller while letting the next inspector use the last completed offset.
    const work = this.pending.then(() => this.readNow(session, call, child, listChildren));
    this.pending = work.then(() => undefined, () => undefined);
    return work;
  }

  private async readNow(session: string, call: string, child: number | null, listChildren: boolean): Promise<OutputReply | ChildListReply | null> {
    const files = new ProjectFiles();
    try {
      const control = files.control(this.project);
      const sessions = files.entry(control, 'sessions', directoryFlags);
      const current = files.entry(sessions, session, directoryFlags);
      const events = files.entry(current, 'events.jsonl', fs.O_RDONLY);
      if (session !== this.session) {
        this.session = session;
        this.offset = 0;
        this.records.clear();
      }
      await this.index(events);
      const batch = this.records.get(call);
      if (listChildren) {
        const children: ChildListReply['children'] = [];
        if (batch) for (const [index, item] of batch) {
          if (index !== null) children.push({index, exit_code:item.exit_code, state:item.status});
        }
        return {children:children.sort((a, b) => a.index - b.index)};
      }
      const entry = batch?.get(child);
      if (!entry) return null;
      const streams: OutputStream[] = [];
      let blobs: number | undefined;
      for (const cap of entry.captures) {
        if ((cap.stream !== 'stdout' && cap.stream !== 'stderr') || cap.child_index !== child) continue;
        if (typeof cap.blob_id !== 'string' || !/^[0-9a-f]{64}$/.test(cap.blob_id) ||
            !Number.isSafeInteger(cap.retained_bytes) || cap.retained_bytes < 0 || cap.retained_bytes > 1024 * 1024) {
          throw new BadRequest('Invalid retained command output reference.');
        }
        blobs ??= ['artifacts', 'blobs', 'sha256'].reduce((fd, name) => files.entry(fd, name, directoryFlags), control);
        const bytes = readBytes(files.entry(blobs, cap.blob_id, fs.O_RDONLY), cap.retained_bytes + 1);
        if (bytes.length !== cap.retained_bytes || createHash('sha256').update(bytes).digest('hex') !== cap.blob_id) {
          throw new BadRequest('Retained command output does not match its receipt.');
        }
        streams.push({stream:cap.stream, retained_bytes:cap.retained_bytes, observed_bytes:cap.observed_bytes,
          complete:cap.complete, text:bytes.toString('utf8')});
      }
      return {exit_code:entry.exit_code, streams};
    } finally {
      files.close();
    }
  }
}
