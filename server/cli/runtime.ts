import type {ChildProcessWithoutNullStreams} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {realpathSync,statSync} from 'node:fs';
import {basename,join} from 'node:path';
import type {Archive} from '../storage/archive.js';
import type {KnowledgeBrief} from '../mission/knowledge.js';
import type {TurnCost} from '../../shared/knowledge.js';
import type {ConfigurationFile} from '../storage/configuration.js';
import {SessionConfigurations, withAgentSource, type ConfigSnapshot, type RunningConfiguration} from '../storage/session-configurations.js';
import {childExit, deferred, jsonCommand, lines, startChat,type CommandMapDriver} from './process.js';
import {contextCapacity,mcpConnections,mediaReference,modelRequest, modelResponse, numberField, object, parseRecord, stringField, tokenCounts} from './protocol.js';
import {BadRequest, Conflict, errorMessage} from '../errors.js';
import {configTable,parseConfig} from '../config.js';
import {HistoryCache} from './history-cache.js';
import {TurnDisplay} from './turn-display.js';
import {TerminalFeed} from '../terminals/observations.js';
import {nativeCommand,withoutModelContext} from '../settings/model-context.js';
import {deleteSession,type SessionLifecycleInput} from '../storage/session-lifecycle.js';
import type {ProjectFiles} from '../storage/project-files.js';
import type {AgentSource} from '../../shared/guidance.js';
import type {ConversationCursor} from '../../shared/conversation.js';
import type {InputRecovery,SessionReports} from '../../shared/workbench.js';
import {createChatDefinition} from '../storage/guidance.js';
import type {Attachment} from '../http/image-upload.js';
import type {MediaOperation,MediaOperationCapture,ModelResponse} from '../../shared/model-observation.js';
import type {ToolObservation} from '../../shared/mission.js';

const refusals = new Set([
  'Task input not accepted or saved: use /resume first, or /context /exit. No old input or Tool will be retried.',
  'Task input not accepted or saved: use /context, /compact or /exit. No old input or Tool will be retried.',
]);
const now = () => new Date().toISOString();

export class WorkspaceClosing extends Conflict {
  constructor() { super('The workspace is closing.'); }
}

export class ModelReloadRejected extends Conflict {}

// Older CLI builds only expose the final turn state. A newer prompt can also
// require a smaller context after /resume has cleared that state.
export const needsRecovery=(runtime?:Runtime)=>!!runtime?.recovery||runtime?.lastTurn==='cancelled'||runtime?.lastTurn==='stopped';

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
  recovery?: InputRecovery;
  private capacity?:ReturnType<typeof contextCapacity>;
  turnInProgress = false;
  lastToolResult?:ToolObservation;
  activeProcesses = false;
  readonly terminals = new TerminalFeed();
  mcp?:ReturnType<typeof mcpConnections>;
  private display = new TurnDisplay();
  private samples = new Map<number, {id:string;session:string;role:string;summary?:object;reasoning?:object;preparedAt?:number;outputSeen?:boolean}>();
  // A completed sample is observed before the corresponding durable usage.
  private completedAudits = new Map<string,string>();
  turnCost?:TurnCost;
  private responses?: {id:string;session:string;events:ModelResponse[]};
  private runId = '';
  private binding: 'needed' | 'waiting' | 'known' | 'unavailable' = 'needed';
  private child?: ChildProcessWithoutNullStreams;
  private reader?: Promise<void>;
  private running?: RunningConfiguration;
  private runningSnapshot?: ConfigSnapshot;
  private modelReload?: {
    done:ReturnType<typeof deferred<void>>;
    running:RunningConfiguration;
    snapshot:ConfigSnapshot;
    revision:string;
    servers?:string[];
    result?:{status:'applied'|'rejected';message:string};
  };
  private agentReload?: {
    done:ReturnType<typeof deferred<{status:'applied'|'rejected';message:string}>>;
    session:string;
    agent:string|null;
    manifest:string|null;
    digest?:string;
    result?:{status:'applied'|'rejected';message:string};
  };
  private releaseRequest?: {done:ReturnType<typeof deferred<void>>;result?:{status:'released'|'rejected';message:string}};
  private releaseSupported = false;
  private hostSupported = false;
  supportsKnowledge = false;
  private mapSelectionSupported = false;
  private autoContext = false;
  private appliedHostText?: string;
  private hostUpdate?: {text?:string;done:ReturnType<typeof deferred<void>>;result?:{status:'applied'|'rejected';message:string}};
  private restoring?: {session:string;binaryVersion:string;items:unknown[]|null;complete:boolean;version?:string};
  private started = deferred<void>();
  private paste?: ReturnType<typeof deferred<boolean>>;
  private image?: ReturnType<typeof deferred<string | null>>;
  private imageReply: string | null = null;
  private inputReady = false;
  private broken = false;
  private closing = false;
  private pending: Promise<void> = Promise.resolve();

  constructor(binary: string, project: string, config: string, private archive: Archive, private changed: () => void, history?:HistoryCache,
      readonly commandMap?:CommandMapDriver) {
    this.binary = realpathSync(binary);
    this.project = realpathSync(project);
    this.config = realpathSync(config);
    this.history = history ?? new HistoryCache(this.binary,this.project,read=>read(this.archive));
    this.configurations = new SessionConfigurations(archive.directory, this.config, this.binary, this.project, commandMap!==undefined);
  }

  get configuration() {
    if (!this.file) throw new Conflict('Open a session to view its configuration.');
    return this.file;
  }

  get hasConfiguration() { return this.file !== undefined; }
  // Saved edits can be pending or rejected. The native driver reads the
  // staged file until it acknowledges a replacement.
  get capabilityConfig() { return this.running?.config ?? this.file?.info().path ?? this.config; }

  get appliedRuntime() {return this.running!.runtime;}
  get appliedConfiguration() {
    if (!this.appliedSnapshot || !this.appliedRevision) throw new Conflict('No configuration is applied to this Session.');
    return this.appliedSnapshot;
  }

  get active() { return !!this.child && this.child.exitCode === null && this.child.signalCode === null && this.child.pid !== undefined; }
  get acceptingCommands() { return this.active && !this.broken && !this.closing && !this.child!.stdin.writableEnded; }
  get ready() { return this.inputReady && this.acceptingCommands; }
  get supportsHostContext() { return this.hostSupported; }
  get supportsMapSelection() { return this.mapSelectionSupported; }
  get selectingContext() {
    return this.active&&!this.broken&&[...this.samples.values()].some(s=>s.role==='task selection'&&s.session===this.session);
  }
  selectionSince(start:number) {
    let requests=0,ms=0;
    for(const row of this.display.messages.slice(start)) {
      if(row.role==='activity'&&row.provider_role==='task selection'&&row.time&&row.finished_at) {
        requests++;
        ms+=Date.parse(row.finished_at)-Date.parse(row.time);
      }
    }
    return requests?{requests,ms}:undefined;
  }

  async discover() {
    const list = await jsonCommand(this.binary, this.project, this.config, ['session', 'list']);
    if (!Array.isArray(list.sessions)) throw new Error('The CLI did not list sessions.');
    this.history.sessions = new Set(list.sessions.map(row => stringField(object(row), 'session_id')));
    this.changed();
  }

  private reports?: {session:string|null; version:string; data:SessionReports & {reportRevision:string}};

  state() {
    const cached = new Map(this.archive.recents().map(row => [row.id, row]));
    const ids=new Set([...this.history.sessions,...cached.keys()]);
    const sessions = [...ids].map(id => cached.get(id) ?? {id, title:id, updated:null,status:'active' as const});
    sessions.sort((a, b) => (b.updated ?? '').localeCompare(a.updated ?? ''));
    const applied = this.active && !this.broken && this.appliedRevision ? this.running : undefined;
    const version=this.archive.reportVersion(this.session);
    if(this.reports?.session!==this.session||this.reports.version!==version) {
      this.reports={session:this.session,version,data:{reportRevision:randomUUID(),
        requests:this.archive.requests(this.session),usage:this.archive.usages(this.session),mediaUsage:this.archive.mediaUsage(this.session)}};
    }
    return {project:basename(this.project), session:this.session, connected:this.active && !this.broken, ready:this.ready,
      recovery:this.recovery,
      composer:applied?.selections.get('primary') ?? null, vision:applied?.vision ?? null,
      media:applied?.media,taskSelection:applied?.runtime.task_selection??null,
      autoCompact:applied?.runtime.auto_compact,capacity:this.capacity,
      sessions, messages:this.display.messages, timings:this.display.timings, ...this.reports.data};
  }

  overview() {
    const activity=this.display.activity;
    return {session:this.session,connected:this.active&&!this.broken,ready:this.ready,
      recovery:this.recovery,capacity:this.capacity,
      activity:activity?.role==='tool'?activity.name+' · '+(activity.state??activity.stage):activity?.text,activityTime:activity?.time};
  }

  conversation(cursor:ConversationCursor|null) { return this.display.read(cursor); }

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

  switch(id: string | null, reopen = false, expectedRevision?: string, newChat = false) {
    return this.exclusive(async () => {
      if (this.active && !this.ready) throw new Conflict('Echidna is processing this session.');
      if (this.active && id === this.session && !reopen) return;
      if(id!==null){this.archive.assertReadable(id);if(this.archive.status(id)==='archived')throw new Conflict('Restore this archived Session before opening it.');}
      if (id !== null && !this.history.sessions.has(id)) throw new BadRequest('Unknown session in this project.');
      let snapshot = this.configurations.snapshot(id,expectedRevision);
      const definition=newChat?createChatDefinition(this.archive.directory):null;
      let running:RunningConfiguration;
      try {
        if(definition)snapshot=withAgentSource(snapshot,definition.manifest);
        running=this.configurations.prepare(snapshot);
        try {
          await this.close();
          // Shutdown can begin during previous-session cleanup or configuration setup.
          if(this.closing)throw new WorkspaceClosing();
        } catch(error) {running.close();throw error;}
      } catch (error) {
        // Native has not started, so this definition cannot have a durable Session binding.
        definition?.cleanup();
        throw error;
      }
      this.display = new TurnDisplay();
      this.restoring=id===null?undefined:{session:id,binaryVersion:this.history.binaryVersion(),items:null,complete:false};
      this.inputReady = this.broken = false;
      this.lastTurn = null;
      this.turnInProgress = false;
      this.session = this.agentId = this.effectiveScope = this.appliedRevision = null;
      this.mcp=undefined;
      this.agentSource = this.researchEnabled = null;
      this.appliedSnapshot = undefined;
      this.file = undefined;
      this.binding = 'needed';
      this.samples.clear();
      this.completedAudits.clear();
      this.started = deferred<void>();
      this.running = running;
      this.runningSnapshot = snapshot;
      this.runId=randomUUID();
      try {
        this.child = startChat(this.binary, this.project, running.config, id, this.commandMap);
        this.reader = this.observe(this.child, id);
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

  reloadModels(session:string,expectedRevision:string) {
    return this.exclusive(async()=>{
      if(this.session!==session||!this.ready)throw new Conflict('Wait for this Session to be ready before applying model settings.');
      const snapshot=this.configurations.snapshot(session);
      if(this.configuration.revision(snapshot.bytes)!==expectedRevision)throw new Conflict('The saved settings changed before the models could be applied.');
      const running=this.configurations.prepare(snapshot,{applied:this.appliedConfiguration,running:this.running!}),done=deferred<void>();
      this.modelReload={done,running,snapshot,revision:expectedRevision};
      this.inputReady=false;
      this.changed();
      try {
        await Promise.all([this.write('/model reload '+running.config+'\n'),done.promise]);
      } finally {
        this.modelReload=undefined;
        if(this.running!==running)running.close();
      }
    });
  }

  reloadAgent(session:string,manifest:string|null) {
    let result:{status:'applied'|'rejected';message:string};
    return this.exclusive(async()=>{
      if(this.session!==session||!this.ready)throw new Conflict('Wait for this Session to be ready before reloading its Agent.');
      const done=deferred<{status:'applied'|'rejected';message:string}>();
      this.agentReload={done,session,agent:this.agentId,manifest};
      this.inputReady=false;
      this.changed();
      try {
        const [,reply]=await Promise.all([this.writeInput('/agent reload'+(manifest===null?'':' '+manifest)),done.promise]);
        result=reply;
      } finally {this.agentReload=undefined;}
    }).then(()=>result);
  }

  updateHostContext(text:string,knowledge?:KnowledgeBrief) {
    return this.exclusive(async()=>{
      if(!this.ready||!this.hostSupported)throw new Conflict('The running Session is not ready for Host context.');
      // Grants expire on send. Only unchanged guidance with no pending
      // grant can skip the host acknowledgement.
      if(!knowledge&&this.appliedHostText===text)return;
      const done=deferred<void>();
      this.hostUpdate={text:knowledge?undefined:text,done};this.inputReady=false;this.changed();
      try {await Promise.all([this.write('/host context '+JSON.stringify({text,knowledge})+'\n'),done.promise]);}
      finally {this.hostUpdate=undefined;this.changed();}
    });
  }

  manageSession(input:SessionLifecycleInput,beforeClose:(()=>void)|undefined,prepareAttemptRemoval?:(files:ProjectFiles,pending:boolean)=>()=>void) {
    return this.exclusive(async()=>{
      const {id,action}=input,status=this.archive.status(id);
      if(!this.history.sessions.has(id)&&!this.archive.recents().some(row=>row.id===id))throw new BadRequest('Unknown Session in this project.');
      if(action==='delete'&&status==='deleted')return;
      if(action!=='delete')this.archive.assertReadable(id);
      if(action==='restore') {
        if(!this.history.sessions.has(id))throw new BadRequest('The archived native Session no longer exists.');
        this.archive.setStatus(id,'active');this.changed();return;
      }
      if(this.active&&beforeClose) {
        beforeClose();
        await this.releaseAtInputBoundary();
      }
      try {
        if(action==='archive')this.archive.setStatus(id,'archived');
        else {
          await deleteSession(this.binary,this.project,id,this.archive,this.configurations,prepareAttemptRemoval);
          this.history.sessions.delete(id);this.history.forget(id);
        }
      } finally {
        if(this.session===id&&this.archive.status(id)!=='active') {
          this.session=this.agentId=this.effectiveScope=this.appliedRevision=null;
          this.appliedSnapshot=this.inheritAgent=undefined;this.file=undefined;this.display=new TurnDisplay();this.inputReady=false;
          this.lastTurn=null;
          this.turnInProgress=false;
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
    this.completedAudits.clear();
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

  private async input(mode: string, recovery: unknown, activeProcesses: unknown, mcp:unknown) {
    if (this.closing) return;
    if (mode === 'paste' || mode === 'task') this.paste?.resolve(mode === 'paste');
    this.inputReady = false;
    if (mode !== 'task') return;
    if(recovery!==undefined && recovery!=='resume' && recovery!=='context')throw new Error('Invalid Echidna input recovery state.');
    if(activeProcesses!==undefined&&typeof activeProcesses!=='boolean')throw new Error('Invalid Echidna background process state.');
    this.recovery=recovery;
    this.activeProcesses=activeProcesses===true;
    this.mcp=mcp===undefined?undefined:mcpConnections(mcp);
    // A recovery prompt accepts commands but cannot answer a binding probe.
    if(recovery && this.binding==='needed')this.bindingUnavailable();
    if(this.restoring) {
      const restore=this.restoring;
      if(restore.items!==null&&!restore.complete)throw new Error('Echidna did not finish the restored transcript.');
      // Older binaries do not stream history. Export only after detecting that
      // absence, before exposing the first editable input or sending /agent.
      if(!restore.complete) {
        const history=await this.history.read(restore.session,this.running!.config);
        this.display=new TurnDisplay([...history,...this.display.messages]);
      }
      this.restoring=undefined;
    }
    if(this.hostUpdate) {
      const update=this.hostUpdate;
      if(!update.result)throw new Error('Echidna did not confirm the Host context update.');
      this.inputReady=true;
      if(update.result.status==='applied') {this.appliedHostText=update.text;update.done.resolve();}
      else update.done.reject(new Conflict(update.result.message));
    } else if(this.releaseRequest) {
      this.inputReady=true;
      const result=this.releaseRequest.result;
      this.releaseRequest.done.reject(new Conflict(result?.status==='rejected'?result.message:
        'Echidna did not confirm Session release. The connection remains open; use a binary supporting /session release.'));
    } else if(this.modelReload) {
      const reload=this.modelReload;
      if(!reload.result)throw new Error('Echidna did not confirm the model update.');
      const {servers}=reload;
      if(servers) {
        const active=this.mcp?.filter(server=>server.enabled).map(server=>server.name);
        if(!active||active.length!==servers.length||active.some((name,index)=>name!==servers[index])) {
          throw new Error('Echidna confirmed a different active MCP catalog.');
        }
      }
      if(reload.result.status==='applied') {
        const previous=this.running!;
        this.running=reload.running;
        this.runningSnapshot=this.appliedSnapshot=reload.snapshot;
        this.appliedRevision=reload.revision;
        previous.close();
        reload.done.resolve();
      } else reload.done.reject(new ModelReloadRejected(reload.result.message));
      this.inputReady=true;
    } else if (this.image) this.image.resolve(this.imageReply);
    else if (this.binding === 'needed') {
      this.binding = 'waiting';
      await this.write('/agent\n');
    } else if (this.binding === 'waiting') throw new Error('Echidna did not report the active Agent binding.');
    else {
      this.inputReady = true;
      this.started.resolve();
      const reload=this.agentReload;
      if(reload) {
        if(this.session!==reload.session)throw new Error('Echidna changed the Session during Agent reload.');
        if(!reload.result)throw new Error('Echidna did not confirm the Agent reload.');
        if(reload.result.status==='applied'&&(this.binding!=='known'||this.agentId!==reload.agent)) {
          throw new Error('Echidna confirmed a different Agent binding after reload.');
        }
        reload.done.resolve(reload.result);
      }
    }
  }

  private bindingUnavailable() {
    this.agentId = this.effectiveScope = null;
    this.agentSource = this.researchEnabled = null;
    this.releaseSupported = false;
    this.hostSupported = false;
    this.mapSelectionSupported = false;
    this.autoContext = false;
    this.binding = 'unavailable';
    if (this.inheritAgent) this.bindConfiguration(this.session!, this.inheritAgent);
  }

  private message(text: string) {
    if(this.agentReload&&this.binding==='needed') {
      const message=text.replace(/\n+$/, '');
      const applied=/^Agent `([^`]+)` reloaded at definition `([^`]+)`; ProviderSession rebuilt\. No model request or Tool execution was started\. Enter a new instruction\.$/.exec(message);
      if(applied&&applied[1]===this.agentReload.agent) {
        this.agentReload.result={status:'applied',message};
        this.agentReload.digest=applied[2];
      } else if(message.startsWith('Agent reload rejected:')||message.startsWith('Agent change rejected:')||
          message.startsWith('Agent changes require ')||refusals.has(message)) {
        this.agentReload.result={status:'rejected',message};
      }
    }
    if (this.image) this.imageReply = text.replace(/\n+$/, '');
    else if ((this.binding === 'waiting' || this.binding === 'needed') && refusals.has(text.replace(/\n$/, ''))) {
      // Older binaries signal this by refusing /agent.
      this.bindingUnavailable();
      this.display.system(text);
    } else if (this.binding === 'waiting') {
      const record = parseRecord(text);
      if (this.session === null || record.session_id !== this.session || !['agent', 'project', 'none'].includes(String(record.memory))) {
        throw new Error('Invalid active Agent binding from Echidna.');
      }
      this.agentId = record.agent_id === null ? null : stringField(record, 'agent_id');
      this.releaseSupported = record.session_release === true;
      this.hostSupported = record.host_context === true;
      this.supportsKnowledge = record.shared_knowledge === true;
      this.mapSelectionSupported = record.map_task_selection === true;
      this.autoContext = record.auto_context === true;
      if(this.commandMap?.isolation&&record.map_isolation!==this.commandMap.isolation)
        throw new Error('The CLI did not confirm the assigned context isolation.');
      this.effectiveScope = record.memory as 'agent' | 'project' | 'none';
      const source = object(record.source);
      if (source.kind !== 'local' && source.kind !== 'builtin') throw new Error('Unknown Agent definition source.');
      if (typeof record.research_enabled !== 'boolean') throw new Error('Expected the active Agent research setting.');
      if(source.kind==='builtin'&&source.template!=='research'&&source.template!=='technical_writing')throw new Error('Unknown built-in Agent template.');
      this.agentSource = source.kind==='local' ? {kind:'local',manifest_path:stringField(source,'manifest_path')}
        : {kind:'builtin',template:source.template as 'research'|'technical_writing'};
      const reload=this.agentReload;
      if(reload?.result?.status==='applied') {
        if(stringField(record,'definition_digest')!==reload.digest)throw new Error('Echidna reported a different definition digest after Agent reload.');
        if(reload.manifest!==null) {
          const manifest=realpathSync(statSync(reload.manifest).isDirectory()?join(reload.manifest,'agent.toml'):reload.manifest);
          if(this.agentSource.kind!=='local'||this.agentSource.manifest_path!==manifest)throw new Error('Echidna reported a different Agent source after reload.');
        }
      }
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

  private flushResponses() {
    if(!this.responses)return;
    const {session,id,events}=this.responses;
    this.responses=undefined;
    this.archive.observeResponses(session,id,events);
    this.changed();
  }

  private async record(row: Record<string, unknown>, expected: string | null, last=true) {
    if (row.v !== 1) throw new Error('Unsupported Echidna display version ' + row.v + '.');
    // Only combine adjacent stream observations already in this pipe read.
    // Commit before lifecycle events, another attempt, or waiting for more bytes.
    if(row.type!=='model_response'&&row.type!=='assistant_delta'&&row.type!=='model_log')this.flushResponses();
    switch (row.type) {
      case 'session': {
        const snapshot=this.runningSnapshot!;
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
        this.capacity=undefined;
        this.terminals.clear();
        this.turnInProgress = false;
        this.agentId = this.effectiveScope = null;
        this.agentSource = this.researchEnabled = null;
        this.releaseSupported = false;
        this.hostSupported = false;
        this.mapSelectionSupported = false;
        this.autoContext = false;
        this.appliedHostText = undefined;
        this.binding = 'needed';
        this.samples.clear();
        this.completedAudits.clear();
        this.history.sessions.add(id);
        this.archive.session(id);
        break;
      }
      case 'context_capacity':
        if(stringField(row,'session_id')!==this.session)throw new Error('Context estimate belongs to another Session.');
        this.capacity=contextCapacity(row,this.capacity);
        break;
      case 'pty':
        if (stringField(row,'session_id')!==this.session)throw new Error('PTY observation belongs to another Session.');
        if(typeof row.active_processes!=='boolean')throw new Error('Invalid PTY process observation.');
        this.terminals.observe(row);
        if(this.activeProcesses===row.active_processes)return;
        this.activeProcesses=row.active_processes;
        break;
      case 'input': await this.input(stringField(row, 'mode'),row.recovery,row.active_processes,row.mcp); break;
      case 'resume_history_start': {
        const restore=this.restoring;
        if(!restore||row.session_id!==this.session||row.session_id!==restore.session||restore.items!==null)throw new Error('Unexpected restored transcript start.');
        restore.version=this.history.sourceVersion(restore.session);
        restore.items=[];break;
      }
      case 'resume_history_item': {
        const restore=this.restoring;
        if(!restore?.items||restore.complete||row.session_id!==restore.session||row.index!==restore.items.length)throw new Error('Out-of-order restored transcript item.');
        restore.items.push(object(row.item));break;
      }
      case 'resume_history_end': {
        const restore=this.restoring;
        if(!restore?.items||restore.complete||row.session_id!==restore.session||row.count!==restore.items.length)throw new Error('Incomplete restored transcript.');
        // A binary replaced after spawn cannot identify this child's projection.
        const version=this.history.binaryVersion()===restore.binaryVersion?restore.version:undefined;
        const history=this.history.remember(restore.session,version,restore.items);
        this.display=new TurnDisplay([...history,...this.display.messages]);
        restore.complete=true;break;
      }
      case 'host_context': {
        const update=this.hostUpdate;
        if(!update||update.result||row.session_id!==this.session||(row.status!=='applied'&&row.status!=='rejected')||
          (row.status==='applied'?typeof row.revision!=='string'||!row.revision:row.revision!==null&&typeof row.revision!=='string')) {
          throw new Error('Unexpected Echidna Host context acknowledgement.');
        }
        update.result={status:row.status,message:stringField(row,'message')};break;
      }
      case 'session_release': {
        const request=this.releaseRequest;
        if(!request||request.result||row.session_id!==this.session||(row.status!=='released'&&row.status!=='rejected')) {
          throw new Error('Unexpected Echidna Session release acknowledgement.');
        }
        request.result={status:row.status,message:stringField(row,'message')};
        this.display.system(request.result.message);
        if(row.status==='released')request.done.resolve();
        break;
      }
      case 'model_reload': {
        const reload=this.modelReload;
        if(!reload||reload.result||row.session_id!==this.session||(row.status!=='applied'&&row.status!=='rejected')) {
          throw new Error('Unexpected Echidna model update acknowledgement.');
        }
        const selected=(row.status==='applied'?reload.running:this.running!).selections.get('primary')!;
        if(row.model!==selected.model||row.reasoning_effort!==selected.effort)throw new Error('Echidna confirmed a different model selection.');
        const running=row.status==='applied'?reload.running:this.running!,
          snapshot=row.status==='applied'?reload.snapshot:this.appliedSnapshot!;
        const config=parseConfig(snapshot.bytes),profile=configTable(configTable(config.agent_profiles)[String(config.active_agent_profile)]);
        const vision=running.selections.get('vision');
        if(row.vision_mode!==profile.vision_mode||row.vision_model!==(vision?.model??null)||row.vision_reasoning_effort!==(vision?.effort??null)) {
          throw new Error('Echidna confirmed a different vision configuration.');
        }
        for(const [key,value] of Object.entries(running.runtime))if(row[key]!==value)throw new Error('Echidna confirmed a different Runtime setting: '+key+'.');
        const servers=Object.keys(config.mcp_servers===undefined?{}:configTable(config.mcp_servers)).sort();
        // Newer drivers distinguish the Session TOML from the connections after project overrides.
        const configured=row.configured_mcp_servers===undefined?row.mcp_servers:row.configured_mcp_servers;
        if(!Array.isArray(configured)||configured.length!==servers.length||configured.some((name,index)=>name!==servers[index])) {
          throw new Error('Echidna confirmed different MCP servers.');
        }
        if(row.configured_mcp_servers!==undefined) {
          if(!Array.isArray(row.mcp_servers))throw new Error('Missing active MCP server list.');
          reload.servers=row.mcp_servers;
        }
        if(!Array.isArray(row.mcp_tools)||row.mcp_tools.some((name,index,tools)=>typeof name!=='string'||!name||index>0&&String(tools[index-1])>=name)) {
          throw new Error('Echidna did not confirm a sorted MCP tool catalog.');
        }
        // A successful reload replaces the provider session even for the same model.
        if(row.status==='applied')this.capacity=undefined;
        reload.result={status:row.status,message:stringField(row,'message')};
        break;
      }
      case 'message': this.message(stringField(row, 'text')); break;
      case 'sample': {
        const role=stringField(row,'role'),state=stringField(row,'state'),requestId=numberField(row,'request_id');
        this.display.sample(role,requestId,state);
        if(state==='started'){
          if(role==='primary'||role==='task selection')this.turnInProgress=true;
          if(this.samples.has(requestId))throw new Error('Native request ID is already active.');
          this.samples.set(requestId,{id:this.archive.addRequest(this.session!,role,state,now()),session:this.session!,role});
        }else{
          const {sample}=this.observedSample(row);
          if(state==='completed'&&row.audit_id!==undefined){
            const audit=stringField(row,'audit_id');
            if(this.completedAudits.has(audit))throw new Error('Repeated completed request audit.');
            this.completedAudits.set(audit,sample.id);
          }
          this.archive.sample(sample.session,sample.id,state);this.samples.delete(requestId);
        }
        break;
      }
      case 'model_request': {
        const {sample,requestId}=this.observedSample(row);
        if(this.turnCost) {
          this.turnCost.requests++;
          sample.preparedAt=performance.now();
        }
        this.archive.observeRequest(sample.session,sample.id,modelRequest(row),this.runId,requestId);
        break;
      }
      case 'model_response': {
        const {sample}=this.observedSample(row),event=modelResponse(row);
        if(this.turnCost&&sample.preparedAt!==undefined&&event.kind!=='response_status'&&event.kind!=='response_error'
          &&(event.kind==='tool_call'||event.kind==='hosted_image'||event.text)) {
          const elapsed=Math.round(performance.now()-sample.preparedAt);
          if(!sample.outputSeen) {
            const output=this.turnCost.firstOutput??={ms:0,count:0};
            output.ms+=elapsed;
            output.count++;
            sample.outputSeen=true;
          }
          if(event.kind==='text_delta'||event.kind==='reasoning_delta'){
            this.turnCost.firstDeltaMs+=elapsed;
            this.turnCost.deltas++;
            delete sample.preparedAt;
          }
        }
        if(this.responses?.id!==sample.id)this.flushResponses();
        this.responses??={session:sample.session,id:sample.id,events:[]};
        this.responses.events.push(event);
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
        const audit=stringField(row,'audit_id');
        this.archive.usage(this.session!,audit,this.completedAudits.get(audit)??null,now(),role,tokenCounts(row.usage),this.running!.selections.get(role)?.model);
        this.completedAudits.delete(audit);
        break;
      }
      case 'media': {
        if(row.session_id!==this.session||!['user','assistant','tool'].includes(String(row.role))||
          row.call_id!==null&&typeof row.call_id!=='string')throw new Error('Invalid native media event.');
        this.display.media(row.role as 'user'|'assistant'|'tool',mediaReference(row.media),row.call_id as string|null);break;
      }
      case 'media_operation': {
        const operation=stringField(row,'operation'),phase=stringField(row,'phase'),details=object(row.details);
        if(row.session_id!==this.session||!['generate_image','edit_image','generate_speech','transcribe_audio'].includes(operation)||
          !['started','completed','failed','unknown'].includes(phase))throw new Error('Invalid native media operation.');
        if(phase==='started'){stringField(details,'endpoint');stringField(details,'model');object(details.request);}
        else if(phase==='completed'){object(details.response);if(details.request_id!==null&&typeof details.request_id!=='string')throw new Error('Invalid media request ID.');}
        else {
          stringField(details,'error');
          if(details.response!==undefined)object(details.response);
          if(details.request_id!==undefined&&details.request_id!==null&&typeof details.request_id!=='string')throw new Error('Invalid media request ID.');
        }
        this.archive.mediaOperation(this.session!,stringField(row,'call_id'),operation as MediaOperation,phase as MediaOperationCapture['phase'],details,now());break;
      }
      case 'tool_result': {
        if(row.session_id!==this.session)throw new Error('Tool result belongs to a different Session.');
        const result=object(row.result),output=object(result.output);
        const name=stringField(result,'tool_name'),call=stringField(result,'call_id'),status=stringField(result,'status'),time=now();
        this.lastToolResult={name,call,status,time};
        this.display.result({role:'tool',name,call_id:call,stage:'recorded',
          state:status,time,text:JSON.stringify(output,null,2),result:output,
          ...(Array.isArray(output.media)?{media:output.media.map(mediaReference)}:{})});
        this.archive.restoreMedia(this.session!,[{kind:'tool_result',result}]);break;
      }
      case 'assistant_delta': this.display.delta(stringField(row, 'text')); break;
      case 'knowledge_selection': {
        if(!this.turnCost)throw new Error('Unexpected knowledge selection outside a task input.');
        const offered=numberField(row,'offered'),selected=numberField(row,'selected');
        const offeredBytes=numberField(row,'offered_bytes'),selectedBytes=numberField(row,'selected_bytes');
        if(selected>offered||selectedBytes>offeredBytes)throw new Error('Invalid knowledge selection counts.');
        this.turnCost.knowledge={offered,selected,offeredBytes,selectedBytes};
        break;
      }
      case 'timing':
        // Startup Resume uses the same event type, before there is a user Turn.
        if(!this.turnInProgress)return;
        this.display.timing({phase:stringField(row,'phase'),stage_ms:numberField(row,'stage_ms'),turn_ms:numberField(row,'turn_ms')});
        break;
      case 'turn': {
        const state=stringField(row,'state');
        if(state==='completed'||state==='cancelled'||state==='stopped'){
          this.finishUnknownSamples();this.lastTurn=state;this.turnInProgress=false;
        }
        this.display.turn(state);
        break;
      }
      case 'tool': {
        const name=stringField(row,'name'),call=stringField(row,'call_id'),stage=stringField(row,'stage');
        const status=row.status==null?null:stringField(row,'status');
        // Ordinary tools report durable outcomes here. Only media also sends tool_result.
        if(stage==='recorded'&&status!==null)this.lastToolResult={name,call,status,time:now()};
        this.display.tool(name,call,stage,status,stringField(row,'text'));break;
      }
      case 'previews_skipped': this.display.skipped(numberField(row, 'count')); break;
      case 'error': case 'diagnostic': case 'mcp':
        this.display.system(stringField(row, 'text'), row.type);
        if (row.type === 'error') this.inputReady = false;
        break;
      case 'model_log':
        if(last)this.flushResponses();
        return;
      default: return;
    }
    if(!this.responses)this.changed();
    else if(last)this.flushResponses();
  }

  private async observe(child: ChildProcessWithoutNullStreams, expected: string | null) {
    // Node emits 'error' as well as invoking individual stdin write callbacks for a broken pipe.
    child.stdin.on('error', () => {});
    const exited = childExit(child).then(({code, signal}) => signal ?? code, error => errorMessage(error));
    const diagnostics = (async () => {
      for await (const {line} of lines(child.stderr, false)) {
        this.display.system(line, 'diagnostic');
        this.changed();
      }
    })();
    let detail: string | undefined;
    try {
      try {
        for await (const {line,last} of lines(child.stdout,true)) await this.record(parseRecord(line),expected,last);
      } finally {
        // A malformed next frame must not discard the preceding valid observations.
        this.flushResponses();
      }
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
    this.terminals.clear();
    this.recovery = undefined;
    this.capacity=undefined;
    this.effectiveScope = null;
    this.paste?.resolve(false);
    this.image?.resolve(null);
    try {
      this.running?.close();
    } finally {
      this.running = undefined;
      this.runningSnapshot = undefined;
      this.modelReload?.done.reject(new Error(detail ?? diagnosis ?? 'Echidna exited before confirming the model update.'));
      this.agentReload?.done.reject(new Error(detail ?? diagnosis ?? 'Echidna exited before confirming the Agent reload.'));
      this.releaseRequest?.done.reject(new Error(detail ?? diagnosis ?? 'Echidna exited before confirming Session release.'));
      this.hostUpdate?.done.reject(new Error(detail ?? diagnosis ?? 'Echidna exited before confirming Host context.'));
      this.started.reject(this.closing && status === 0 && !detail ? new WorkspaceClosing() :
        new Error(detail ?? diagnosis ?? 'Echidna exited before startup (status ' + status + ').'));
      this.changed();
    }
  }

  send(input: string, image?: {path: string; name: string;kind?:Attachment['kind']},taskSelection=false,inboxId?:string) {
    return this.exclusive(async () => {
      if (typeof input !== 'string' || !input.trim()) throw new BadRequest('Enter a message.');
      const normalized=input.replaceAll('\r\n','\n'),command=nativeCommand(normalized);
      // The CLI compares control lines verbatim. Preserve ordinary task spacing.
      const text=command??normalized;
      // A local read belongs in the inspector, never in the transcript archive.
      if(/^\/capabilities(?:\s|$)/.test(text.trimStart()))throw new BadRequest('Use Capabilities to inspect the local snapshot.');
      // The picker owns the saved/applied revision handshake for this command.
      if(text.trimStart().startsWith('/model reload'))throw new BadRequest('Use the model picker to apply model settings in this workbench.');
      if(text.trimStart().startsWith('/session release'))throw new BadRequest('Use Session lifecycle commands to release this connection.');
      if(text.trimStart().startsWith('/host context'))throw new BadRequest('Host context is supplied by the workbench.');
      if (normalized.includes('\r') || text === '/paste' || text==='/paste --task-selection' || text==='/paste --auto-context' || (text.includes('\n') && text.split('\n').includes('/end'))) {
        throw new BadRequest('This message cannot be framed as one Echidna input.');
      }
      if (image && command) throw new BadRequest('Attach images to task messages. Send CLI commands separately.');
      if (!this.ready) throw new Conflict('Echidna is not ready for input.');
      if(!command||text==='/resume') {
        this.turnCost={requests:0,firstDeltaMs:0,deltas:0};
        this.lastTurn=null;
        this.lastToolResult=undefined;
      }
      if(text==='/resume')this.turnInProgress=false;
      this.inputReady = false;
      this.changed();
      let mayHaveImage = !!image;
      try {
        if (image) {
          this.imageReply = null;
          this.image = deferred<string | null>();
          let reply: string | null;
          try {
            await this.write('/'+(image.kind??'image')+' ' + image.path + '\n');
            reply = await this.image.promise;
          } finally { this.image = undefined; }
          if (reply && (reply.startsWith('Image rejected:') || reply.startsWith('Audio rejected:') || refusals.has(reply))) {
            mayHaveImage = false;
            this.inputReady = true;
            this.changed();
            throw new Conflict(reply);
          }
          if (!(reply?.startsWith('Queued '+(image.kind??'image')+' `') && reply.endsWith(' and the next Turn.'))) {
            throw new Conflict('Echidna did not confirm the image. Reopen the session before retrying.');
          }
        }
        const auto=!command&&this.autoContext&&this.appliedHostText!==undefined&&this.appliedRuntime.task_selection&&!this.commandMap
          &&text!=='/end'&&!this.display.messages.some(row=>row.role==='user'&&!nativeCommand(row.text));
        await this.writeInput(text, image?.name,taskSelection,auto,inboxId);
      } catch (error) {
        // EOF clears a possibly queued image before another user's message can consume it.
        if (mayHaveImage) await this.close();
        throw error;
      }
    });
  }

  private async writeInput(text: string, imageName?: string,taskSelection=false,auto=false,inboxId?:string) {
    let data = text + '\n';
    if (taskSelection||auto||text.includes('\n')) {
      this.paste = deferred<boolean>();
      try {
        await this.write(taskSelection?'/paste --task-selection\n':auto?'/paste --auto-context\n':'/paste\n');
        if (!await this.paste.promise) throw new Conflict('Echidna did not accept paste mode.');
      } finally { this.paste = undefined; }
      data += '/end\n';
    }
    if (text === '/agent reload' || text.startsWith('/agent reload ') || text.startsWith('/agent use ')
        || (this.binding === 'unavailable' && (text === '/resume' || text === '/compact'))) {
      this.binding = 'needed';
      this.agentId = this.effectiveScope = null;
    }
    this.display.user(text, imageName,inboxId);
    if(!nativeCommand(text)){
      this.turnInProgress=true;
      this.archive.title(this.session!, withoutModelContext(text));
    }
    await this.write(data);
    this.changed();
  }

  beginShutdown() {
    this.closing = true;
    // An HTTP request may be waiting for this child's next prompt. EOF releases
    // it and lets an already executing turn finish with the configuration and archive open.
    this.child?.stdin.end();
    this.changed();
  }

  interrupt() {
    if(!this.active) throw new Conflict('This Session has no running CLI process.');
    if(this.ready) return;
    if(!this.child!.kill('SIGINT')) throw new Error('The CLI interruption signal was not delivered.');
  }

  release() {
    return this.exclusive(()=>this.releaseAtInputBoundary());
  }

  private async releaseAtInputBoundary() {
    if(!this.ready||this.turnInProgress)throw new Conflict('Wait for the running Session to finish before releasing it.');
    if(!this.releaseSupported)throw new Conflict('This Echidna binary does not advertise Session release support. The connection remains open.');
    const request={done:deferred<void>()};
    this.releaseRequest=request;this.inputReady=false;this.changed();
    try {
      await Promise.all([this.write('/session release\n'),request.done.promise]);
      await this.reader;
      if(this.broken)throw new Error(this.display.messages.findLast(row=>row.state==='error')!.text);
      if(this.child!.exitCode!==0||this.child!.signalCode!==null)throw new Error('Echidna did not exit cleanly after acknowledging Session release.');
      await this.close();
    } finally {this.releaseRequest=undefined;this.changed();}
  }

  async close() {
    this.child?.stdin.end();
    this.changed();
    await this.reader;
    this.child = this.reader = undefined;
    if (this.running) {
      this.running.close();
      this.running = undefined;
    }
  }
}
