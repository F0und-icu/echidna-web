import {closeSync, constants as fs, fstatSync, openSync, readSync} from 'node:fs';
import {getSystemErrorName} from 'node:util';
import koffi from 'koffi';
import {BadRequest, Conflict} from '../errors.js';

// Node's fs API accepts directory paths but not dirfd-relative paths or flock.
// Pin each directory to its inode until the read or writer transaction finishes.
const libc = koffi.load(null);
const openAt = libc.func('int openat(int, const char *, int, ...)');
const mkdirAt = libc.func('int mkdirat(int, const char *, unsigned int)');
const renameAt = libc.func('int renameat(int, const char *, int, const char *)');
const unlinkAt = libc.func('int unlinkat(int, const char *, int)');
const flock = libc.func('int flock(int, int)');
const closeOnExec = process.platform === 'darwin' ? 0x1000000 : 0o2000000;
export const directoryFlags = fs.O_RDONLY | fs.O_DIRECTORY;
export function hasCode(err: unknown, code: string): boolean {
  return err instanceof Error && 'code' in err && err.code === code;
}

function checked(result: number, operation: string): number {
  if (result !== -1) return result;
  const code = getSystemErrorName(-koffi.errno());
  throw Object.assign(new Error(`${operation}: ${code}`), {code});
}

export class ProjectFiles {
  private readonly handles: number[] = [];

  entry(dir: number, name: string, flags: number): number {
    if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\0')) {
      throw new BadRequest('Invalid project path component.');
    }
    const safeFlags = flags | fs.O_NOFOLLOW | fs.O_NONBLOCK | closeOnExec;
    let fd: number;
    try {
      fd = checked(openAt(dir, name, safeFlags, 'int', 0o600), 'open ' + name);
    } catch (error) {
      if (hasCode(error, 'ELOOP') || hasCode(error, 'ENOTDIR')) {
        throw new BadRequest('Project paths must use real directories and regular files.', {cause:error});
      }
      throw error;
    }
    this.handles.push(fd);
    if (!(flags & fs.O_DIRECTORY) && !fstatSync(fd).isFile()) {
      throw new BadRequest('Project access requires a regular file.');
    }
    return fd;
  }

  control(project: string): number {
    const root = openSync(project, directoryFlags | fs.O_NOFOLLOW);
    this.handles.push(root);
    const controls: number[] = [];
    for (const name of ['.echidna', '.cyber-agent']) {
      try {
        controls.push(this.entry(root, name, directoryFlags));
      } catch (error) {
        if (!hasCode(error, 'ENOENT')) throw error;
      }
    }
    if (controls.length !== 1) throw new BadRequest('Select an initialized Echidna project with one control directory.');
    const control = controls[0];
    try {
      this.entry(control, 'project.toml', fs.O_RDONLY);
    } catch (error) {
      if (hasCode(error, 'ENOENT')) throw new BadRequest('The selected Echidna project has no project.toml.', {cause:error});
      throw error;
    }
    return control;
  }

  lockWriter(control: number): void {
    let fd: number;
    try {
      fd = this.entry(control, 'writer.lock', fs.O_RDWR | fs.O_CREAT | fs.O_EXCL);
    } catch (error) {
      if (!hasCode(error, 'EEXIST')) throw error;
      fd = this.entry(control, 'writer.lock', fs.O_RDWR);
    }
    try {
      checked(flock(fd, 2 | 4), 'lock writer.lock');  // LOCK_EX | LOCK_NB, shared with the CLI.
    } catch (error) {
      if (hasCode(error, 'EAGAIN')) throw new Conflict('The project writer is busy. Try saving again after it finishes.', {cause:error});
      throw error;
    }
  }

  close(): void {
    for (const fd of this.handles.reverse()) closeSync(fd);
  }
}

export function mkdirChild(parent: number, name: string): void {
  checked(mkdirAt(parent, name, 0o700), 'create ' + name);
}
export function renameChild(parent: number, from: string, to: string): void {
  checked(renameAt(parent, from, parent, to), 'replace ' + to);
}
export function unlinkChild(parent: number, name: string): void {
  checked(unlinkAt(parent, name, 0), 'unlink ' + name);
}

export function readBytes(fd: number, limit: number): Buffer {
  const bytes = Buffer.allocUnsafe(limit);
  let end = 0;
  while (end < limit) {
    const count = readSync(fd, bytes, end, limit - end, end);
    if (!count) break;
    end += count;
  }
  return bytes.subarray(0, end);
}
