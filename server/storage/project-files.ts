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
const duplicate = libc.func('int dup(int)');
const openDirectory = libc.func('void *fdopendir(int)');
const nextEntry = libc.func(process.platform==='darwin'?'readdir$INODE64':'readdir','void *',['void *']);
const closeDirectory = libc.func('int closedir(void *)');
const rewindDirectory = libc.func('void rewinddir(void *)');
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

  directory(path:string):number {
    if(!path.startsWith('/'))throw new BadRequest('Project paths must be absolute.');
    // Callers capture canonical roots at initialization. Re-resolving symlinks here could
    // redirect a later deletion, so pin every component from the filesystem root instead.
    let directory=openSync('/',directoryFlags|fs.O_NOFOLLOW|closeOnExec);
    this.handles.push(directory);
    for(const name of path.split('/').filter(Boolean))directory=this.entry(directory,name,directoryFlags);
    return directory;
  }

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
    const root = this.directory(project);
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
    this.lock(control,'writer.lock','The project writer is busy. Try again after it finishes.');
  }

  lockRuntime(control: number): void {
    this.lock(control,'chat.runtime.lock','A Command Map worker still has an active Chat. Close it before resetting.');
  }

  tryTerminalSlot(directory:number,slot:string):boolean {
    try {this.lock(directory,slot,'Terminal slot occupied.');return true;}
    catch(error){if(error instanceof Conflict)return false;throw error;}
  }

  private lock(control:number,name:string,message:string) {
    let fd: number;
    try {
      fd = this.entry(control, name, fs.O_RDWR | fs.O_CREAT | fs.O_EXCL);
    } catch (error) {
      if (!hasCode(error, 'EEXIST')) throw error;
      fd = this.entry(control, name, fs.O_RDWR);
    }
    try {
      checked(flock(fd, 2 | 4), 'lock '+name);  // LOCK_EX | LOCK_NB, shared with the CLI.
    } catch (error) {
      if (hasCode(error, 'EAGAIN')) throw new Conflict(message, {cause:error});
      throw error;
    }
  }

  close(): void {
    for (const fd of this.handles.reverse()) closeSync(fd);
  }
}

/** Enumerate the already-pinned inode, without resolving its former path again. */
export function directoryChildren(fd:number):string[] {
  const copy=checked(duplicate(fd),'duplicate directory'),directory=openDirectory(copy);
  if(directory===null){const error=koffi.errno();closeSync(copy);koffi.errno(error);checked(-1,'open directory stream');}
  const names:string[]=[];
  try {
    rewindDirectory(directory);
    for(;;) {
      koffi.errno(0);
      const entry=nextEntry(directory);
      if(entry===null){if(koffi.errno())checked(-1,'read directory');break;}
      const offset=process.platform==='darwin'?21:19;
      const size=koffi.decode(entry,16,'uint16_t') as number;
      const bytes=Buffer.from(koffi.decode(entry,offset,'uint8_t',size-offset) as Uint8Array);
      const name=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,bytes.indexOf(0)));
      if(name!=='.'&&name!=='..')names.push(name);
    }
    return names;
  } finally {checked(closeDirectory(directory),'close directory stream');}
}

export function mkdirChild(parent: number, name: string): void {
  checked(mkdirAt(parent, name, 0o700), 'create ' + name);
}
export function renameChild(parent: number, from: string, to: string): void {
  checked(renameAt(parent, from, parent, to), 'replace ' + to);
}
export function removeDirectoryChild(parent:number,name:string):void {
  checked(unlinkAt(parent,name,process.platform==='darwin'?0x80:0x200),'remove directory '+name);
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
