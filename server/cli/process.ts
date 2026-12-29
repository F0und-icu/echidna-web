import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { Readable } from 'node:stream';
import { parseRecord } from './protocol.js';

export function childExit(child: ChildProcessWithoutNullStreams): Promise<{code: number | null; signal: NodeJS.Signals | null}> {
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({code, signal}));
  });
}

export async function jsonCommand(binary: string, project: string, config: string, args: string[]) {
  const child = spawn(binary, ['--config', config, ...args], {cwd:project, stdio:'pipe'});
  child.stdin.end();
  const out: Buffer[] = [], err: Buffer[] = [];
  child.stdout.on('data', chunk => out.push(chunk));
  child.stderr.on('data', chunk => err.push(chunk));
  const {code, signal} = await childExit(child);
  if (code !== 0) throw new Error(Buffer.concat(err.length ? err : out).toString().trim() || 'Echidna exited with ' + (signal ?? code) + '.');
  return parseRecord(Buffer.concat(out).toString());
}

export interface CommandMapDriver {port:string;isolation?:'independent'|'evidence_only'}
export function startChat(binary: string, project: string, config: string, resume: string | null, commandMap?:CommandMapDriver) {
  const bypass = [process.env.no_proxy, process.env.NO_PROXY, '127.0.0.1', 'localhost', '::1'].filter(Boolean).join(',');
  const args = ['--config', config, 'chat', '--debug', '--output-format', 'jsonl'];
  if(commandMap)args.push('--command-map-port',commandMap.port);
  if(commandMap?.isolation)args.push('--command-map-isolation',commandMap.isolation);
  if (resume !== null) args.push('--resume', resume);
  // A foreground Ctrl-C goes to the server. The CLI sees EOF and can finish a running turn.
  return spawn(binary, args, {cwd:project, env:{...process.env, NO_PROXY:bypass, no_proxy:bypass}, detached:true, stdio:'pipe'});
}

export async function* lines(stream: Readable, framed: boolean) {
  const decoder = new TextDecoder('utf-8', {fatal:framed});
  let pending: Buffer[] = [];
  for await (const chunk of stream.iterator({destroyOnReturn:false})) {
    const bytes: Buffer = chunk;
    let start = 0;
    let end = bytes.indexOf(10);
    while (end >= 0) {
      pending.push(bytes.subarray(start, end));
      const line = decoder.decode(pending.length === 1 ? pending[0] : Buffer.concat(pending));
      pending = [];
      start = end + 1;
      end = bytes.indexOf(10, start);
      yield {line, last:end < 0};
    }
    if (start < bytes.length) pending.push(bytes.subarray(start));
  }
  if (pending.length) {
    if (framed) throw new Error('Incomplete final JSONL display frame.');
    yield {line:decoder.decode(Buffer.concat(pending)),last:true};
  }
}

export function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {resolve = yes; reject = no;});
  return {promise, resolve, reject};
}
