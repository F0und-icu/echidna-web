import type {ChildProcessWithoutNullStreams} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {realpathSync} from 'node:fs';
import {basename} from 'node:path';
import type {Archive} from '../storage/archive.js';
import type {ConfigurationFile} from '../storage/configuration.js';
import {SessionConfigurations, withAgentSource, type ConfigSnapshot, type RunningConfiguration} from '../storage/session-configurations.js';
import {childExit, deferred, jsonCommand, lines, startChat} from './process.js';
import {modelRequest, modelResponse, numberField, object, parseRecord, stringField, tokenCounts} from './protocol.js';
import {BadRequest, Conflict, errorMessage} from '../errors.js';
import {HistoryCache} from './history-cache.js';
import {TurnDisplay} from './turn-display.js';
import {withoutModelContext} from '../settings/model-context.js';
import {deleteSession,type SessionLifecycleInput} from '../storage/session-lifecycle.js';
import type {ProjectFiles} from '../storage/project-files.js';
import type {AgentSource} from '../../shared/guidance.js';

const refusals = new Set([
  'Task input not accepted or saved: use /resume first, or /context /exit. No old input or Tool will be retried.',
  'Task input not accepted or saved: use /context, /compact or /exit. No old input or Tool will be retried.',
]);
const now = () => new Date().toISOString();

export class WorkspaceClosing extends Conflict {
  constructor() { super('The workspace is closing.'); }
}

export class Runtime {
  readonly binary: string;
  readonly project: string;
  readonly config: string;
  readonly history: HistoryCache;
  private readonly configurations: SessionConfigurations;
  private file?: ConfigurationFile;
  private inheritAgent?: ConfigSnapshot;
  private appliedSnapshot?: ConfigSnapshot;
  appliedRevision: string | null = null;
  session: string | null = null;
  agentId: string | null = null;
  agentSource: AgentSource | null = null;
  researchEnabled: boolean | null = null;
  effectiveScope: 'project' | 'agent' | 'none' | null = null;
  lastTurn: 'completed' | 'cancelled' | 'stopped' | null = null;
  private known = new Set<string>();
  private display = new TurnDisplay();
  private samples = new Map<number, {id:string;session:string;role:string;summary?:object;reasoning?:object}>();
  private runId = '';
  private binding: 'needed' | 'waiting' | 'known' | 'unavailable' = 'needed';
  private child?: ChildProcessWithoutNullStreams;
  private reader?: Promise<void>;
  private running?: RunningConfiguration;
  private started = deferred<void>();
  private paste?: ReturnType<typeof deferred<boolean>>;
  private image?: ReturnType<typeof deferred<string | null>>;
  private imageReply: string | null = null;
  private inputReady = false;
  private broken = false;
  private closing = false;
  private pending: Promise<void> = Promise.resolve();

  constructor(binary: string, project: string, config: string, private archive: Archive, private changed: () => void, history?:HistoryCache) {
    this.binary = realpathSync(binary);
    this.project = realpathSync(project);
    this.config = realpathSync(config);
    this.history = history ?? new HistoryCache(this.binary,this.project);
    this.configurations = new SessionConfigurations(archive.directory, this.config, this.binary, this.project);
  }

  get configuration() {
    if (!this.file) throw new Conflict('Open a session to view its configuration.');
    return this.file;
  }

  get hasConfiguration() { return this.file !== undefined; }

  get appliedConfiguration() {
    if (!this.appliedSnapshot || !this.appliedRevision) throw new Conflict('No configuration is applied to this Session.');
    return this.appliedSnapshot;
  }

  get active() { return !!this.child && this.child.exitCode === null && this.child.signalCode === null && this.child.pid !== undefined; }
  get ready() { return this.inputReady && this.active && !this.broken && !this.child!.stdin.writableEnded; }

  async discover() {
    const list = await jsonCommand(this.binary, this.project, this.config, ['session', 'list']);
    if (!Array.isArray(list.sessions)) throw new Error('The CLI did not list sessions.');
    this.known = new Set(list.sessions.map(row => stringField(object(row), 'session_id')));
    this.changed();
  }

  state() {
    const cached = new Map(this.archive.recents().map(row => [row.id, row]));
    const ids=new Set([...this.known,...[...cached.values()].filter(row=>row.status!=='active').map(row=>row.id)]);
    const sessions = [...ids].map(id => cached.get(id) ?? {id, title:id, updated:null,status:'active' as const});
    sessions.sort((a, b) => (b.updated ?? '').localeCompare(a.updated ?? ''));
    const applied = this.active && !this.broken && this.appliedRevision ? this.running : undefined;
    return {project:basename(this.project), session:this.session, connected:this.active && !this.broken, ready:this.ready,
      composer:applied?.selections.get('primary') ?? null, vision:applied?.vision ?? null,
      sessions, messages:this.display.messages, requests:this.archive.requests(this.session), usage:this.archive.usages(this.session)};
  }

  commandName(call: string) {
    for (const row of this.display.messages) {
      if (row.role === 'tool' && row.call_id === call && (row.name === 'run_commands' || row.name === 'run_command')) return row.name;
    }
    return null;
  }

  private exclusive(operation: () => Promise<void>) {
    const result = this.pending.then(() => {
      if (this.closing) throw new WorkspaceClosing();
      return operation();
    });
    this.pending = result.catch(() => {}); // The caller receives the rejection. The next operation can still run.
    return result;
  }

  switch(id: string | null, reopen = false, expectedRevision?: string) {
    return this.exclusive(async () => {
      if (this.active && !this.ready) throw new Conflict('Echidna is processing this session.');
      if (this.active && id === this.session && !reopen) return;
      if(id!==null){this.archive.assertReadable(id);if(this.archive.status(id)==='archived')throw new Conflict('Restore this archived Session before opening it.');}
      if (id !== null && !this.known.has(id)) throw new BadRequest('Unknown session in this project.');
      const snapshot = this.configurations.snapshot(id);
      if (expectedRevision !== undefined && this.configuration.revision(snapshot.bytes) !== expectedRevision) {
        throw new Conflict('The saved settings changed before the session could reopen.');
      }
      const running=this.configurations.prepare(snapshot);
      let display = new TurnDisplay();
      try {
        if (id !== null) {
          display = new TurnDisplay(await this.history.read(id,running.config));
        }
        await this.close();
      } catch (error) {
        running.close();
        throw error;
      }
      this.display = display;
      this.inputReady = this.broken = false;
      this.lastTurn = null;
      this.session = this.agentId = this.effectiveScope = this.appliedRevision = null;
      this.agentSource = this.researchEnabled = null;
      this.appliedSnapshot = undefined;
      this.file = undefined;
      this.binding = 'needed';
      this.samples.clear();
      this.started = deferred<void>();
      this.running = running;
      this.runId=randomUUID();
      try {
        // Shutdown can begin during export, previous-session cleanup or configuration setup.
        if (this.closing) throw new WorkspaceClosing();
        this.child = startChat(this.binary, this.project, running.config, id);
        this.reader = this.observe(this.child, id, running, snapshot);
        await this.started.promise;
      } catch (error) {
        await this.close();
        if (id !== null && !this.closing) {
          // Resume can fail before the first display frame, after the old CLI already exited.
          // Keep this known session editable so the operator can repair its saved settings.
          this.session = id;
          this.file ??= this.configurations.bind(id, snapshot);
          this.appliedRevision = null;
          this.changed();
        }
        throw error;
      }
    });
  }

  manageSession(input:SessionLifecycleInput,prepareAttemptRemoval?:(files:ProjectFiles,pending:boolean)=>()=>void) {
    return this.exclusive(async()=>{
      const {id,action}=input,status=this.archive.status(id);
      if(!this.known.has(id)&&!this.archive.recents().some(row=>row.id===id&&row.status!=='active'))throw new BadRequest('Unknown Session in this project.');
      if(action==='delete'&&status==='deleted')return;
      if(action!=='delete')this.archive.assertReadable(id);
      if(action==='restore') {
        if(!this.known.has(id))throw new BadRequest('The archived native Session no longer exists.');
        this.archive.setStatus(id,'active');this.changed();return;
      }
      if(this.active&&(action==='delete'||this.session===id)) {
        if(!this.ready)throw new Conflict('Wait for the running Session before changing its lifecycle.');
        await this.close();
      }
      try {
        if(action==='archive')this.archive.setStatus(id,'archived');
        else {
          deleteSession(this.project,id,this.archive,this.configurations,prepareAttemptRemoval);
          this.known.delete(id);this.history.forget(id);
        }
      } finally {
        if(this.session===id&&this.archive.status(id)!=='active') {
          this.session=this.agentId=this.effectiveScope=this.appliedRevision=null;
          this.appliedSnapshot=this.inheritAgent=undefined;this.file=undefined;this.display=new TurnDisplay();this.inputReady=false;
          this.lastTurn=null;
        }
        this.changed();
      }
    });
  }

  private observedSample(row:Record<string,unknown>) {
    const requestId=numberField(row,'request_id'),sample=this.samples.get(requestId);
    if(!sample||sample.role!==stringField(row,'role'))throw new Error('Native observation has no matching active sample.');
    return {sample,requestId};
  }

  private finishUnknownSamples() {
    for(const [requestId,sample] of this.samples){
      this.archive.sample(sample.session,sample.id,'unknown');
      this.samples.delete(requestId);
    }
  }

  private write(data: string) {
    return new Promise<void>((resolve, reject) => {
      this.child!.stdin.write(data, error => error ? reject(error) : resolve());
    });
  }

  private async input(mode: string) {
    if (this.closing) return;
    if (mode === 'paste' || mode === 'task') this.paste?.resolve(mode === 'paste');
    this.inputReady = false;
    if (mode !== 'task') return;
    if (this.image) this.image.resolve(this.imageReply);
    else if (this.binding === 'needed') {
      this.binding = 'waiting';
      await this.write('/agent\n');
    } else if (this.binding === 'waiting') throw new Error('Echidna did not report the active Agent binding.');
    else {
      this.inputReady = true;
      this.started.resolve();
    }
  }

  private message(text: string) {
    if (this.image) this.imageReply = text.replace(/\n+$/, '');
    else if ((this.binding === 'waiting' || this.binding === 'needed') && refusals.has(text.replace(/\n$/, ''))) {
      this.agentId = this.effectiveScope = null;
      this.agentSource = this.researchEnabled = null;
      this.binding = 'unavailable';
      // Native recovery can refuse /agent. An older session then inherits the operator's
      // selected defaults, as it does for model settings with no prior Web snapshot.
      if (this.inheritAgent) this.bindConfiguration(this.session!, this.inheritAgent);
      this.display.system(text);
    } else if (this.binding === 'waiting') {
      const record = parseRecord(text);
      if (this.session === null || record.session_id !== this.session || !['agent', 'project', 'none'].includes(String(record.memory))) {
        throw new Error('Invalid active Agent binding from Echidna.');
      }
      this.agentId = record.agent_id === null ? null : stringField(record, 'agent_id');
      this.effectiveScope = record.memory as 'agent' | 'project' | 'none';
      const source = object(record.source);
      if (source.kind !== 'local' && source.kind !== 'builtin') throw new Error('Unknown Agent definition source.');
      if (typeof record.research_enabled !== 'boolean') throw new Error('Expected the active Agent research setting.');
      if(source.kind==='builtin'&&source.template!=='research'&&source.template!=='technical_writing')throw new Error('Unknown built-in Agent template.');
      this.agentSource = source.kind==='local' ? {kind:'local',manifest_path:stringField(source,'manifest_path')}
        : {kind:'builtin',template:source.template as 'research'|'technical_writing'};
      this.researchEnabled = record.research_enabled;
      if (this.inheritAgent) {
        const manifest = this.agentSource.kind === 'local' ? this.agentSource.manifest_path : null;
        this.bindConfiguration(this.session, withAgentSource(this.inheritAgent, manifest));
      }
      this.binding = 'known';
    } else this.display.system(text);
  }

  private bindConfiguration(id: string, snapshot: ConfigSnapshot) {
    this.file = this.configurations.bind(id, snapshot);
    this.appliedSnapshot = snapshot;
    this.appliedRevision = this.file.revision(snapshot.bytes);
    this.inheritAgent = undefined;
  }

  private async record(row: Record<string, unknown>, expected: string | null, running: RunningConfiguration, snapshot: ConfigSnapshot) {
    if (row.v !== 1) throw new Error('Unsupported Echidna display version ' + row.v + '.');
    switch (row.type) {
      case 'session': {
        const id = stringField(row, 'session_id');
        if (this.session === null && expected !== null && id !== expected) throw new Error('Echidna resumed a different session.');
        const cliSwitched = this.session !== null && this.session !== id;
        if (cliSwitched) this.display = new TurnDisplay();
        this.display.disconnect();
        // /agent use opens another native session inside the same process. Its definition,
        // and the definition of a pre-Web session, come from the native /agent binding.
        if (cliSwitched || (expected !== null && !snapshot.archived)) {
          this.inheritAgent = snapshot;
          this.file = undefined;
          this.appliedRevision = null;
        } else this.bindConfiguration(id, snapshot);
        this.session = id;
        this.agentId = this.effectiveScope = null;
        this.agentSource = this.researchEnabled = null;
        this.binding = 'needed';
        this.samples.clear();
        this.known.add(id);
        this.archive.session(id);
        break;
      }
      case 'input': await this.input(stringField(row, 'mode')); break;
      case 'message': this.message(stringField(row, 'text')); break;
      case 'sample': {
        const role=stringField(row,'role'),state=stringField(row,'state'),requestId=numberField(row,'request_id');
        this.display.sample(role,requestId,state);
        if(state==='started'){
          if(this.samples.has(requestId))throw new Error('Native request ID is already active.');
          this.samples.set(requestId,{id:this.archive.addRequest(this.session!,role,state,now()),session:this.session!,role});
        }else{
          const {sample}=this.observedSample(row);
          this.archive.sample(sample.session,sample.id,state);this.samples.delete(requestId);
        }
        break;
      }
      case 'model_request': {
        const {sample,requestId}=this.observedSample(row);
        this.archive.observeRequest(sample.session,sample.id,modelRequest(row),this.runId,requestId);
        break;
      }
      case 'model_response': {
        const {sample}=this.observedSample(row),event=modelResponse(row);
        this.archive.observeResponse(sample.session,sample.id,event);
        if(event.kind==='reasoning_summary'){
          if(event.starts_part)sample.summary={};
          if(!sample.summary)throw new Error('Native summary continuation has no initial part.');
          this.display.reasoning(sample.summary,event.text,'summary');
        }else if(event.kind==='reasoning_delta'){
          sample.reasoning??={};
          this.display.reasoning(sample.reasoning,event.text,'reasoning');
        }else if(event.kind==='reasoning_item'){
          if(!event.matches_deltas)this.display.reasoning(event,event.text,'reasoning');
          sample.reasoning=undefined;
        }
        break;
      }
      case 'usage': {
        const role = stringField(row, 'role');
        this.archive.usage(this.session!, stringField(row, 'audit_id'), null, now(), role, tokenCounts(row.usage), running.selections.get(role)?.model);
        break;
      }
      case 'assistant_delta': this.display.delta(stringField(row, 'text')); break;
      case 'turn': {
        const state=stringField(row,'state');
        if(state==='completed'||state==='cancelled'||state==='stopped'){
          this.finishUnknownSamples();this.lastTurn=state;
        }
        this.display.turn(state);
        break;
      }
      case 'tool': this.display.tool(stringField(row, 'name'), stringField(row, 'call_id'), stringField(row, 'stage'),
        row.status == null ? null : stringField(row, 'status'), stringField(row, 'text')); break;
      case 'previews_skipped': this.display.skipped(numberField(row, 'count')); break;
      case 'error': case 'diagnostic': case 'mcp':
        this.display.system(stringField(row, 'text'), row.type);
        if (row.type === 'error') this.inputReady = false;
        break;
      default: return; // timing and untyped model_log are not conversation messages.
    }
    this.changed();
  }

  private async observe(child: ChildProcessWithoutNullStreams, expected: string | null, running: RunningConfiguration, snapshot: ConfigSnapshot) {
    // Node emits 'error' as well as invoking individual stdin write callbacks for a broken pipe.
    child.stdin.on('error', () => {});
    const exited = childExit(child).then(({code, signal}) => signal ?? code, error => errorMessage(error));
    const diagnostics = (async () => {
      for await (const line of lines(child.stderr, false)) {
        this.display.system(line, 'diagnostic');
        this.changed();
      }
    })();
    let detail: string | undefined;
    try {
      for await (const line of lines(child.stdout, true)) await this.record(parseRecord(line), expected, running, snapshot);
    } catch (error) {
      detail = 'Cannot read Echidna display: ' + errorMessage(error);
      this.broken = true;
      this.inputReady = false;
      this.display.system(detail, 'error');
      child.stdin.end();
      child.stdout.resume(); // An executing turn must be able to drain its pipe and observe EOF.
      this.changed();
    }
    const status = await exited;
    await diagnostics;
    try {this.finishUnknownSamples();}
    catch(error){
      detail='Cannot save terminal request observations: '+errorMessage(error);
      this.broken=true;this.display.system(detail,'error');
    }
    const diagnosis = this.display.messages.findLast(m => m.state === 'diagnostic' || m.state === 'error')?.text;
    if (status !== 0) this.display.system('Echidna exited with status ' + status + '.', 'error');
    this.display.disconnect();
    this.inputReady = false;
    this.effectiveScope = null;
    this.paste?.resolve(false);
    this.image?.resolve(null);
    try {
      running.close();
    } finally {
      this.running = undefined;
      this.started.reject(this.closing && status === 0 && !detail ? new WorkspaceClosing() :
        new Error(detail ?? diagnosis ?? 'Echidna exited before startup (status ' + status + ').'));
      this.changed();
    }
  }

  send(input: string, image?: {path: string; name: string}) {
    return this.exclusive(async () => {
      if (typeof input !== 'string' || !input.trim()) throw new BadRequest('Enter a message.');
      const text = input.replaceAll('\r\n', '\n');
      if (text.includes('\r') || text === '/paste' || (text.includes('\n') && text.split('\n').includes('/end'))) {
        throw new BadRequest('This message cannot be framed as one Echidna input.');
      }
      if (image && text.trimStart().startsWith('/')) throw new BadRequest('Attach images to task messages. Send CLI commands separately.');
      if (!this.ready) throw new Conflict('Echidna is not ready for input.');
      if(!text.trimStart().startsWith('/')||text.trim()==='/resume')this.lastTurn = null;
      this.inputReady = false;
      this.changed();
      let mayHaveImage = !!image;
      try {
        if (image) {
          this.imageReply = null;
          this.image = deferred<string | null>();
          let reply: string | null;
          try {
            await this.write('/image ' + image.path + '\n');
            reply = await this.image.promise;
          } finally { this.image = undefined; }
          if (reply && (reply.startsWith('Image rejected:') || refusals.has(reply))) {
            mayHaveImage = false;
            this.inputReady = true;
            this.changed();
            throw new Conflict(reply);
          }
          if (!(reply?.startsWith('Queued image `') && reply.endsWith(' and the next Turn.'))) {
            throw new Conflict('Echidna did not confirm the image. Reopen the session before retrying.');
          }
        }
        await this.writeInput(text, image?.name);
      } catch (error) {
        // EOF clears a possibly queued image before another user's message can consume it.
        if (mayHaveImage) await this.close();
        throw error;
      }
    });
  }

  private async writeInput(text: string, imageName?: string) {
    let data = text + '\n';
    if (text.includes('\n')) {
      this.paste = deferred<boolean>();
      try {
        await this.write('/paste\n');
        if (!await this.paste.promise) throw new Conflict('Echidna did not accept paste mode.');
      } finally { this.paste = undefined; }
      data += '/end\n';
    }
    if (text === '/agent reload' || text.startsWith('/agent reload ') || text.startsWith('/agent use ')
        || (this.binding === 'unavailable' && (text === '/resume' || text === '/compact'))) {
      this.binding = 'needed';
      this.agentId = this.effectiveScope = null;
    }
    this.display.user(text, imageName);
    if (!text.startsWith('/')) this.archive.title(this.session!, withoutModelContext(text));
    await this.write(data);
    this.changed();
  }

  beginShutdown() {
    this.closing = true;
    // An HTTP request may be waiting for this child's next prompt. EOF releases
    // it and lets an already executing turn finish with the configuration and archive open.
    this.child?.stdin.end();
  }

  interrupt() {
    if(!this.active) throw new Conflict('This Session has no running CLI process.');
    if(this.ready) return;
    if(!this.child!.kill('SIGINT')) throw new Error('The CLI interruption signal was not delivered.');
  }

  async close() {
    this.child?.stdin.end();
    await this.reader;
    this.child = this.reader = undefined;
    if (this.running) {
      this.running.close();
      this.running = undefined;
    }
  }
}
