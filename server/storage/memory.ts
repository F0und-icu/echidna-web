import {createHash, randomBytes} from 'node:crypto';
import {constants as fs, fchmodSync, fstatSync, fsyncSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import type {MemoryDoc, MemoryScope} from '../../shared/workbench.js';
import {BadRequest, Conflict} from '../errors.js';
import {configTable,parseConfig} from '../config.js';
import {directoryChildren, directoryFlags, hasCode, mkdirChild, ProjectFiles, readBytes, renameChild, unlinkChild} from './project-files.js';

type CoreFile = {body: Buffer; mode: number};
type DiskMemory = Omit<MemoryDoc, 'identity'>;

const fixedDocuments = ['core.md', 'decisions.md', 'failed-paths.md'];
const noteName = /^[A-Za-z0-9._-]+\.md$/;

export function memoryScope(value: unknown): MemoryScope {
  if (value !== 'project' && value !== 'agent') throw new BadRequest('Select project or agent memory.');
  return value;
}

export function memoryPath(value: unknown = 'core.md'): string {
  if (typeof value !== 'string' || !(fixedDocuments.includes(value) ||
      value.startsWith('notes/') && noteName.test(value.slice(6)))) {
    throw new BadRequest('Select core.md, decisions.md, failed-paths.md or a Markdown file directly inside notes/.');
  }
  return value;
}

export function configuredMemory(project:string,path:string) {
  const settings=parseConfig(readFileSync(path));
  const runtime=configTable(settings.runtime??{},'Expected a runtime configuration table.');
  const budget=configTable(runtime.context_budget??{},'Expected a context budget table.');
  return new Memory(project,(budget.max_core_file_bytes??524288) as number);
}

function components(scope: MemoryScope, agentId: string | null): string[] {
  memoryScope(scope);
  if (scope === 'project') return ['memory'];
  if (agentId === null) return [];
  if (!/^[a-z0-9_-][a-z0-9_.-]{0,63}$/.test(agentId)) throw new BadRequest('Invalid bound Agent ID.');
  return ['memory', 'agents', agentId];
}

function memoryDirectory(files: ProjectFiles, control: number, parts: string[], create = false): number | null {
  let parent = control;
  for (const name of parts) {
    try {
      parent = files.entry(parent, name, directoryFlags);
    } catch (error) {
      if (!hasCode(error, 'ENOENT')) throw error;
      if (!create) return null;
      mkdirChild(parent, name);
      fsyncSync(parent);
      parent = files.entry(parent, name, directoryFlags);
    }
  }
  return parent;
}

function replace(files: ProjectFiles, directory: number, bytes: Buffer, previous: CoreFile | null): void {
  const temporary = '.core-' + randomBytes(16).toString('hex') + '.tmp';
  const fd = files.entry(directory, temporary, fs.O_WRONLY | fs.O_CREAT | fs.O_EXCL);
  try {
    if (previous) fchmodSync(fd, previous.mode & 0o7777);
    writeFileSync(fd, bytes);
    fsyncSync(fd);
    renameChild(directory, temporary, 'core.md');
  } catch (error) {
    unlinkChild(directory, temporary);
    throw error;
  }
  fsyncSync(directory);
}

export class Memory {
  private readonly project: string;
  constructor(project: string, private readonly maxCoreBytes: number) {
    this.project = realpathSync(project);
    if (!Number.isSafeInteger(maxCoreBytes) || maxCoreBytes < 1) {
      throw new BadRequest('The configured Core Memory byte limit must be a positive integer.');
    }
  }

  private checkSize(size: number): void {
    if (size > this.maxCoreBytes) throw new BadRequest(`Core Memory exceeds the configured limit of ${this.maxCoreBytes} UTF-8 bytes.`);
  }

  private file(files: ProjectFiles, directory: number | null, path: string): CoreFile | null {
    if (directory === null) return null;
    const parts = path.split('/');
    if (parts.length === 2) directory = memoryDirectory(files, directory, ['notes']);
    if (directory === null) return null;
    let fd: number;
    try {
      fd = files.entry(directory, parts.at(-1)!, fs.O_RDONLY);
    } catch (error) {
      if (hasCode(error, 'ENOENT')) return null;
      throw error;
    }
    const {size, mode} = fstatSync(fd);
    if (path === 'core.md') this.checkSize(size);
    const body = readBytes(fd, size + 1);
    if (body.length !== size) throw new Conflict('Memory changed while reading. Reload the document.');
    return {body, mode};
  }

  private documents(files: ProjectFiles, directory: number | null): string[] {
    if (directory === null) return [];
    const names = new Set(directoryChildren(directory)), documents: string[] = [];
    function add(parent: number, name: string, path: string) {
      // Close metadata-only handles during enumeration; a large notes folder must not exhaust descriptors.
      const probe = new ProjectFiles();
      try { probe.entry(parent, name, fs.O_RDONLY); documents.push(path); }
      finally { probe.close(); }
    }
    for (const name of fixedDocuments) if (names.has(name)) add(directory, name, name);
    if (names.has('notes')) {
      const notes = files.entry(directory, 'notes', directoryFlags);
      for (const name of directoryChildren(notes).filter(name => noteName.test(name)).sort()) add(notes, name, 'notes/' + name);
    }
    return documents;
  }

  private view(scope: MemoryScope, effectiveScope: string | null, parts: string[], file: CoreFile | null,
      path: string, documents: string[]): DiskMemory {
    const writable = path === 'core.md' && !!parts.length && scope === effectiveScope;
    const present = file !== null;
    const hash = createHash('sha256').update(join(this.project, ...parts));
    if (path !== 'core.md') hash.update('\0document:' + path);
    hash.update(present ? '\0+' : '\0-');
    if (file) hash.update(file.body);
    let text = '';
    if (file) {
      try {
        text = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(file.body);
      } catch (error) {
        throw new BadRequest((path === 'core.md' ? 'Core Memory' : 'Memory document ' + path) + ' must contain valid UTF-8 text.', {cause:error});
      }
    }
    const result: DiskMemory = {scope, path, documents, available:present || writable, writable, present, text, revision:hash.digest('hex')};
    if (!parts.length) result.reason = 'No Agent is bound to this session.';
    else if (!present) {
      const name = scope === 'project' ? 'Project' : 'Agent';
      const current = effectiveScope === 'project' ? 'This Session uses Project memory.'
        : effectiveScope === 'agent' ? 'This Session uses Agent memory.'
        : effectiveScope === 'none' ? 'Memory is disabled for this Session.' : 'No active Session memory scope is available.';
      result.reason = scope === effectiveScope ? name + ' memory is enabled for this Session, but ' + path + ' has not been created yet.'
        : current + ' ' + name + ' memory is not enabled for this Session.';
    } else if (!writable) result.reason = 'This document is read-only in the current session.';
    return result;
  }

  read(scope: MemoryScope, agentId: string | null, effectiveScope: string | null, path = 'core.md'): DiskMemory {
    path = memoryPath(path);
    const parts = components(scope, agentId);
    if (!parts.length) return this.view(scope, effectiveScope, parts, null, path, []);
    const files = new ProjectFiles();
    try {
      const directory = memoryDirectory(files, files.control(this.project), parts);
      const documents = this.documents(files, directory);
      return this.view(scope, effectiveScope, parts, this.file(files, directory, path), path, documents);
    } finally {
      files.close();
    }
  }

  write(scope: MemoryScope, agentId: string | null, effectiveScope: string | null, text: string, revision: string): DiskMemory {
    const parts = components(scope, agentId);
    if (!parts.length || scope !== effectiveScope) throw new BadRequest("Only Core Memory in the session's current scope is writable.");
    const bytes = Buffer.from(text, 'utf8');
    if (bytes.toString('utf8') !== text) throw new BadRequest('Expected valid UTF-8 text.');
    this.checkSize(bytes.length);
    const files = new ProjectFiles();
    try {
      const control = files.control(this.project);
      files.lockWriter(control);
      let directory = memoryDirectory(files, control, parts);
      const previous = this.file(files, directory, 'core.md'), documents = this.documents(files, directory);
      const current = this.view(scope, effectiveScope, parts, previous, 'core.md', documents);
      if (current.revision !== revision) throw new Conflict('Core Memory has changed. Review the current document before saving.');
      if (previous?.body.equals(bytes)) return current;
      directory ??= memoryDirectory(files, control, parts, true)!;
      replace(files, directory, bytes, previous);
      if (!documents.includes('core.md')) documents.unshift('core.md');
      return this.view(scope, effectiveScope, parts, this.file(files, directory, 'core.md'), 'core.md', documents);
    } finally {
      files.close();
    }
  }
}
