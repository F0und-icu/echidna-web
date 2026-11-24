import {constants as fs, read} from 'node:fs';
import {promisify} from 'node:util';
import {directoryFlags, type ProjectFiles} from './project-files.js';

const readChunk = promisify(read);

export function sessionEventFile(files: ProjectFiles, control: number, session: string) {
  const sessions = files.entry(control, 'sessions', directoryFlags);
  const current = files.entry(sessions, session, directoryFlags);
  return files.entry(current, 'events.jsonl', fs.O_RDONLY);
}

/** A session reader advances only over complete, successfully consumed records. */
export class SessionEventCursor {
  private offset = 0;

  async scan(fd: number, names: Buffer[], visit: (line: Buffer) => void) {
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
        if (names.some(name => line.includes(name))) visit(line);
        this.offset += line.length + 1;
        pending = [];
        start = end + 1;
      }
      if (start < bytesRead) pending.push(chunk.subarray(start));
    }
  }
}
