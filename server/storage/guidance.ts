import {execFileSync} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {closeSync, constants as fs, fchmodSync, fstatSync, fsyncSync, mkdtempSync, openSync, readFileSync,
  mkdirSync, realpathSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, dirname, isAbsolute, join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {stringify,type TomlValue} from 'smol-toml';
import type {GuidanceCatalog, GuidanceDocument, GuidanceEntry, GuidanceGroup} from '../../shared/guidance.js';
import {configTable, parseConfig} from '../config.js';
import {BadRequest, Conflict} from '../errors.js';
import {directoryFlags, ProjectFiles, readBytes, renameChild, unlinkChild} from './project-files.js';

const resourceLimit = 64 * 1024;
const coreGroups: GuidanceGroup[] = ['persona', 'work', 'methods'];
const markdown = (path: string) => /\.(md|markdown)$/i.test(path);

const chatAssets=fileURLToPath(new URL('../../../assets/chat/',import.meta.url));

/** A new Chat owns its authoring files and Agent memory identity from its first binding. */
export function createChatDefinition(archiveDirectory:string) {
  const id='chat-'+randomUUID(),root=join(realpathSync(archiveDirectory),'chat-definitions');
  mkdirSync(root,{mode:0o700,recursive:true});
  const directory=join(root,id);mkdirSync(directory,{mode:0o700});
  try {
    for(const file of ['persona.md','work.md','methods.md'])writeFileSync(join(directory,file),readFileSync(join(chatAssets,file)),{mode:0o600});
    const tools=Object.fromEntries([
      ...['read_file','read_files','list_files','search_files','write_file','apply_patch','run_command','run_commands',
        'view_image','http_request','tool_search','memory_read','memory_write','inspect_project','inspect_environment'].map(name=>[name,'direct']),
      ...['read_output','start_job','poll_job','input_job','stop_job','start_pty','poll_pty','input_pty','resize_pty','stop_pty',
        'artifact_store'].map(name=>[name,'deferred']),
    ]);
    const manifest=join(directory,'agent.toml');
    writeFileSync(manifest,stringify({schema_version:1,id,name:'Chat assistant',
      instructions:{persona_file:'persona.md',work_file:'work.md',method_files:['methods.md']},
      context:{personal:'configured',project:'configured',memory:'agent'},tools}),{mode:0o600});
    writeFileSync(join(directory,'bootstrap.json'),JSON.stringify({version:1,id,
      persona_sha256:createHash('sha256').update(readFileSync(join(directory,'persona.md'))).digest('hex')}),{mode:0o600});
    return {manifest,cleanup:()=>rmSync(directory,{recursive:true,force:true})};
  } catch(error) {rmSync(directory,{recursive:true,force:true});throw error;}
}

/** Exact owned identity plus seed hash, never a heuristic over persona wording. */
export function chatPersonaBootstrap(archiveDirectory:string,id:string|null,manifest:string) {
  if(id===null||manifest!==join(realpathSync(archiveDirectory),'chat-definitions',id,'agent.toml'))return null;
  const directory=dirname(manifest),marker=JSON.parse(readFileSync(join(directory,'bootstrap.json'),'utf8'));
  if(marker.version!==1||marker.id!==id||typeof marker.persona_sha256!=='string'||!/^[a-f0-9]{64}$/.test(marker.persona_sha256)) {
    throw new BadRequest('The Chat persona bootstrap record is invalid.');
  }
  const definition=loadDefinition(manifest),entry=definition.entries.find(item=>item.group==='persona')!;
  const document=readEntry(definition,entry);
  return {persona:join(definition.root,entry.path),pending:createHash('sha256').update(document.text).digest('hex')===marker.persona_sha256};
}

interface Definition {
  root: string;
  identity: string;
  name: string;
  research: GuidanceCatalog['research'];
  rsi: GuidanceCatalog['rsi'];
  entries: GuidanceEntry[];
}

function within(root: string, path: string): string {
  const local = relative(root, path);
  if (!local || local === '..' || local.startsWith('../') || isAbsolute(local)) {
    throw new BadRequest('Guidance must stay inside the selected definition directory.');
  }
  return local;
}

function loadDefinition(selection: string): Definition {
  const directory = statSync(selection).isDirectory();
  const manifest = realpathSync(directory ? join(selection, 'agent.toml') : selection);
  within(realpathSync(directory ? selection : dirname(selection)), manifest);
  const fd = openSync(manifest, fs.O_RDONLY | fs.O_NOFOLLOW | fs.O_NONBLOCK);
  let bytes: Buffer;
  try {
    if (!fstatSync(fd).isFile()) throw new BadRequest('The definition manifest must be a regular file.');
    bytes = readBytes(fd, resourceLimit + 1);
  } finally { closeSync(fd); }
  if (bytes.length > resourceLimit) throw new BadRequest('The definition manifest exceeds 64 KiB.');
  const data = parseConfig(bytes);
  if (data.schema_version !== 1 || typeof data.id !== 'string' || typeof data.name !== 'string') {
    throw new BadRequest('Expected a version 1 Agent definition with an ID and a name.');
  }
  const instructions = configTable(data.instructions, 'Expected an instructions table in the definition.');
  const entries: GuidanceEntry[] = [];
  function add(group: GuidanceGroup, id: string, path: TomlValue | undefined, label?: string) {
    if (typeof path !== 'string' || !path || isAbsolute(path) || path.split('/').includes('..') || path.includes('\0')) {
      throw new BadRequest('The definition must declare a relative resource path within its directory.');
    }
    const key = createHash('sha256').update(JSON.stringify([manifest, data.id, id, path])).digest('base64url');
    entries.push({id:key, group, path, label:label ?? basename(path)});
  }
  add('persona', 'persona', instructions.persona_file, 'Persona');
  add('work', 'work', instructions.work_file, 'Work');
  if (!Array.isArray(instructions.method_files)) throw new BadRequest('Expected method_files to be an array.');
  instructions.method_files.forEach((path, i) => add('methods', 'method-' + i, path));
  const research:GuidanceCatalog['research']={enabled:data.research!==undefined,domain:null,phase:null};
  if (data.research !== undefined) {
    const settings = configTable(data.research);
    if(typeof settings.domain!=='string'||typeof settings.phase!=='string')throw new BadRequest('Expected Research domain and phase selections.');
    research.domain=settings.domain;research.phase=settings.phase;
    for (const [group, field] of [['domains', 'domain_prompt_files'], ['phases', 'phase_prompt_files']] as const) {
      for (const [key, path] of Object.entries(configTable(settings[field]))) {
        add(group, group + '-' + key, path, (key[0] ?? '').toUpperCase() + key.slice(1).replaceAll('_', ' '));
      }
    }
  }
  const rsi: GuidanceCatalog['rsi'] = {source:manifest, enabled:data.rsi !== undefined, persona:false, methods:false, improvement:false, fixedRulesFile:null};
  if (data.rsi !== undefined) {
    const settings = configTable(data.rsi), rules = settings.fixed_rules_file;
    if (typeof settings.persona !== 'boolean' || typeof settings.methods !== 'boolean'
        || (settings.improvement !== undefined && typeof settings.improvement !== 'boolean')) {
      throw new BadRequest('Expected boolean RSI switches in the Agent definition.');
    }
    rsi.persona = settings.persona;
    rsi.methods = settings.methods;
    rsi.improvement = settings.improvement ?? false;
    if (rules !== undefined) add('rules', 'fixed-rules', rules, 'Fixed rules');
    rsi.fixedRulesFile = rules === undefined ? null : String(rules);
  }
  const identity = createHash('sha256').update(manifest).update('\0').update(bytes).digest('hex');
  return {root:dirname(manifest), identity, name:data.name, research, rsi, entries};
}

// Resolve the CLI's in-tree symlinks, then open the canonical components relative to a pinned root.
function access<T>(definition: Definition, entry: GuidanceEntry, write: boolean,
  action: (files: ProjectFiles, dir: number, name: string, fd: number, resolved: string) => T): T {
  const root = openSync(definition.root, directoryFlags | fs.O_NOFOLLOW);
  const files = new ProjectFiles();
  try {
    const path = realpathSync(join(definition.root, entry.path));
    const local = within(definition.root, path);
    if (markdown(entry.path) && !markdown(local)) throw new BadRequest('Guidance must resolve to a Markdown file.');
    let dir = root;
    const parts = local.split('/');
    const name = parts.pop()!;
    for (const part of parts) dir = files.entry(dir, part, directoryFlags);
    const fd = files.entry(dir, name, write ? fs.O_RDWR : fs.O_RDONLY);
    return action(files, dir, name, fd, local);
  } finally { files.close(); closeSync(root); }
}

function readDocument(definition: Definition, entry: GuidanceEntry, fd: number, resolved: string): GuidanceDocument {
  const bytes = readBytes(fd, resourceLimit + 1);
  if (bytes.length > resourceLimit) throw new BadRequest('Guidance exceeds the 64 KiB per-file limit.');
  let text: string;
  try { text = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(bytes); }
  catch (error) { throw new BadRequest('Guidance must contain valid UTF-8.', {cause:error}); }
  const {dev, ino} = fstatSync(fd, {bigint:true});
  const revision = createHash('sha256').update(JSON.stringify([definition.identity, entry.id, resolved, String(dev), String(ino)]))
    .update(bytes).digest('hex');
  return {id:entry.id, path:entry.path, text, revision};
}

function readEntry(definition: Definition, entry: GuidanceEntry): GuidanceDocument {
  return access(definition, entry, false, (_files, _dir, _name, fd, resolved) => readDocument(definition, entry, fd, resolved));
}

function catalog(definition: Definition, builtin: boolean): GuidanceCatalog {
  return {name:definition.name, builtin, research:definition.research, rsi:{...definition.rsi, source:builtin ? null : definition.rsi.source},
    documents:definition.entries.filter(entry => markdown(entry.path))};
}

/** Authoring locations on disk, not the Session's loaded instruction snapshot. */
export function guidanceSources(manifest:string) {
  const definition=loadDefinition(manifest);
  return {root:definition.root,research:definition.research,rsi:definition.rsi,documents:definition.entries.map(({group,label,path})=>
    ({group,label,path:join(definition.root,path)}))};
}

export class GuidanceFiles {
  private template?: {catalog: GuidanceCatalog; documents: Map<string, GuidanceDocument>};
  constructor(readonly configPath: string, private readonly binary = 'echidna', private readonly origin = dirname(configPath)) {}

  private external(): Definition | null {
    const value = parseConfig(readFileSync(this.configPath)).agent_definition;
    if (value === undefined) return null;
    if (typeof value !== 'string' || !value.trim()) throw new BadRequest('Expected an agent_definition directory or manifest path.');
    const definition = loadDefinition(isAbsolute(value) ? value : this.origin + '/' + value);
    // Two sessions may deliberately select the same external file. A revision issued to
    // one editor must still be checked against the session that opened that editor.
    definition.identity = this.configPath + '\0' + definition.identity;
    return definition;
  }

  private builtin() {
    if (this.template) return this.template;
    const root = mkdtempSync(join(tmpdir(), 'echidna-guidance-'));
    try {
      const target = join(root, 'definition');
      execFileSync(this.binary, ['agent', 'init', target, '--from', 'builtin-research'], {cwd:root, stdio:'ignore'});
      const definition = loadDefinition(target), view = catalog(definition, true);
      const documents = new Map(view.documents.map(entry => [entry.id, readEntry(definition, entry)]));
      return this.template = {catalog:view, documents};
    } finally { rmSync(root, {recursive:true, force:true}); }
  }

  list(): GuidanceCatalog {
    const definition = this.external();
    return definition ? catalog(definition, false) : this.builtin().catalog;
  }

  read(id: string): GuidanceDocument {
    const definition = this.external();
    const entry = definition?.entries.find(item => item.id === id && markdown(item.path));
    const document = definition ? entry && readEntry(definition, entry) : this.builtin().documents.get(id);
    if (!document) throw new BadRequest('Unknown guidance document in the selected definition.');
    return document;
  }

  save(id: string, text: string, revision: string): GuidanceDocument {
    const definition = this.external();
    if (!definition) throw new BadRequest('The built-in definition is read-only.');
    const changed = () => new Conflict('The guidance file or selected definition changed. Reload before saving.');
    const entry = definition.entries.find(item => item.id === id && markdown(item.path));
    if (!entry) throw changed();
    const bytes = Buffer.from(text, 'utf8');
    if (bytes.toString('utf8') !== text) throw new BadRequest('Expected valid UTF-8 guidance.');
    if (/^\p{White_Space}*$/u.test(text)) throw new BadRequest('Guidance must contain nonblank text.');
    if (bytes.length > resourceLimit) throw new BadRequest('Guidance exceeds the 64 KiB per-file limit.');
    return access(definition, entry, true, (files, dir, name, fd, resolved) => {
      const current = readDocument(definition, entry, fd, resolved);
      if (revision !== current.revision) throw changed();
      const {mode} = fstatSync(fd);
      if (!(mode & 0o222)) throw new BadRequest('The selected guidance file is read-only.');
      if (current.text === text) return current;
      // Count each declared instruction slot, including aliases of the file being replaced.
      let coreSize = 0;
      for (const slot of definition.entries.filter(item => coreGroups.includes(item.group))) {
        coreSize += access(definition, slot, false, (_f, _d, _n, other, local) =>
          local === resolved ? bytes.length : fstatSync(other).size);
      }
      if (coreSize > 256 * 1024) throw new BadRequest('Persona, work and methods together exceed 256 KiB.');
      const temporary = '.guidance-' + randomUUID() + '.tmp';
      const tmp = files.entry(dir, temporary, fs.O_WRONLY | fs.O_CREAT | fs.O_EXCL);
      try {
        writeFileSync(tmp, bytes);
        fchmodSync(tmp, mode & 0o7777);
        fsyncSync(tmp);
        if (this.read(id).revision !== revision) throw changed();
        renameChild(dir, temporary, name);
      } catch (error) { unlinkChild(dir, temporary); throw error; }
      fsyncSync(dir);
      return readDocument(definition, entry, files.entry(dir, name, fs.O_RDONLY), resolved);
    });
  }
}
