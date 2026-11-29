import {isAbsolute} from 'node:path';
import type {AgentReload, MemoryDoc, MemoryScope, WorkspaceState} from '../shared/workbench.js';
import type {ComposerEdit, ComposerSettings} from '../shared/composer.js';
import type {SettingsScope} from '../shared/settings.js';
import type {Archive} from './storage/archive.js';
import {configTable, parseConfig} from './config.js';
import {CommandOutput} from './storage/command-output.js';
import {TaskLedger} from './storage/task-usage.js';
import {BadRequest, Conflict, errorMessage} from './errors.js';
import {subscriptionCommand, subscriptionLogout} from './cli/subscription.js';
import {providerModels} from './cli/model-catalog.js';
import {testMcp} from './cli/mcp-test.js';
import {authorizeSubscription, prepareSubscription, type SubscriptionLogin} from './settings/subscription.js';
import {WorkspaceEvents} from './http/events.js';
import {Memory,configuredMemory,memoryPath} from './storage/memory.js';
import {mcpTestConfig, readSettings, savePatchedConfig, saveSettings} from './settings/index.js';
import {composerSettings,configuredVision,providerSelection} from './settings/composer.js';
import {withModelContext} from './settings/model-context.js';
import {agentContext} from './settings/agent-context.js';
import {ConfigurationFile} from './storage/configuration.js';
import {GuidanceFiles} from './storage/guidance.js';
import {Runtime} from './cli/runtime.js';
import type {HistoryCache} from './cli/history-cache.js';
import type {SessionLifecycleInput} from './storage/session-lifecycle.js';
import type {ProjectFiles} from './storage/project-files.js';

const signingIn = new WeakSet<ConfigurationFile>();

export class Workbench {
  readonly events: WorkspaceEvents;
  readonly runtime: Runtime;
  private guidance?: GuidanceFiles;
  private readonly outputs: CommandOutput;
  private ledger?: TaskLedger;
  private memory: Memory;
  readonly sharedResources: ConfigurationFile;
  private testingMcp = false;
  private queuedComposer: ComposerSettings | null = null;
  private control: Promise<unknown> = Promise.resolve();
  agentReloadUrl: string | null = null;
  private reloadRequest?: {state:AgentReload};
  private applyingAgentReload = false;

  constructor(binary: string, project: string, config: string, readonly archive: Archive, readonly demo = false,onChange?:()=>void,history?:HistoryCache,
      sharedResources?:ConfigurationFile,private readonly modelRole:'chat'|'commander'|'worker'='chat',readonly resourceArchive=archive.directory) {
    this.events=new WorkspaceEvents(onChange);
    this.runtime = new Runtime(binary, project, config, archive, () => {
      this.advanceAgentReload();
      this.events.changed();
    },history);
    this.sharedResources=sharedResources??new ConfigurationFile(this.runtime.config,this.runtime.binary,this.runtime.project);
    this.outputs = new CommandOutput(this.runtime.project);
    this.memory = this.configuredMemory(this.runtime.config);
  }

  private configuredMemory(path: string) {
    return configuredMemory(this.runtime.project,path);
  }

  state(): WorkspaceState {
    return {...this.runtime.state(), queuedComposer:this.queuedComposer?.session === this.runtime.session ? this.queuedComposer : null,
      agentReload:this.reloadRequest?.state ?? null,
      revision:this.events.revision, demo:this.demo,
      memory_identity:[this.runtime.agentId, this.runtime.effectiveScope]};
  }

  // Check the originating tab's session inside the same queue as switching sessions.
  private exclusive<T>(run: () => T | Promise<T>): Promise<T> {
    const action = this.control.then(run);
    this.control = action.catch(() => undefined);
    return action;
  }

  private active(id: unknown): string {
    const current = this.runtime.session;
    if (!current) throw new Conflict('Open a session first.');
    if (id !== current) throw new Conflict('The active session changed. Refresh the workspace.');
    return current;
  }

  async agentReload(id:unknown,manifest?:unknown) {
    if(manifest!==undefined&&(typeof manifest!=='string'||!isAbsolute(manifest)||/[\r\n\0]/.test(manifest)||manifest.trim()!==manifest)) {
      throw new BadRequest('Expected an absolute Agent manifest path without line breaks.');
    }
    // Registration performs no I/O and cannot wait behind catalog/doctor work or its own Turn.
    const session=this.active(id);
    const pending=this.reloadRequest;
    if(pending&&pending.state.session===session&&(pending.state.status==='queued'||pending.state.status==='applying')) {
      if(pending.state.manifest===(manifest??null))return {...pending.state};
      throw new Conflict('An Agent reload is already pending for this Session.');
    }
    if(!this.runtime.acceptingCommands)throw new Conflict('This Session has no running CLI process accepting commands.');
    this.reloadRequest={state:{session,manifest:(manifest as string|undefined)??null,status:'queued',message:'Agent reload queued for the next normal idle boundary.'}};
    this.advanceAgentReload();
    this.events.changed();
    return {...this.reloadRequest.state};
  }

  agentReloadStatus(id:unknown) {
    if(this.reloadRequest&&this.reloadRequest.state.session===id)return {...this.reloadRequest.state};
    this.active(id);
    return null;
  }

  private readyAgentReload() {
    const request=this.reloadRequest;
    if(!request||request.state.status!=='queued')return;
    if(request.state.session!==this.runtime.session||!this.runtime.acceptingCommands||this.runtime.lastTurn==='cancelled'||this.runtime.lastTurn==='stopped'||
        (this.runtime.ready&&this.runtime.turnInProgress)) {
      request.state={...request.state,status:'cancelled',message:'Queued Agent reload cancelled: the Session changed, disconnected, or the Turn did not complete normally. Request a new reload after explicit recovery.'};
      return;
    }
    if(this.runtime.ready&&!this.runtime.turnInProgress)return request;
  }

  private advanceAgentReload() {
    if(!this.readyAgentReload()||this.applyingAgentReload)return;
    this.applyingAgentReload=true;
    void this.exclusive(()=>this.applyAgentReload()).finally(()=>{
      this.applyingAgentReload=false;
      this.advanceAgentReload();
      this.events.changed();
    });
  }

  // Called only while holding control, including by an input already ahead of the idle callback.
  private async applyAgentReload() {
    const request=this.readyAgentReload();
    if(!request)return;
    request.state={...request.state,status:'applying',message:'Agent reload sent; waiting for the native reply, binding and input boundary.'};
    this.events.changed();
    try {
      const result=await this.runtime.reloadAgent(request.state.session,request.state.manifest);
      request.state={...request.state,...result};
    } catch(error) {
      request.state={...request.state,status:'failed',message:errorMessage(error)};
    } finally {this.events.changed();}
    return request.state;
  }

  switch(id: string | null, reopen = false, expectedRevision?: string) {
    return this.exclusive(async () => {
      if (reopen) {
        this.active(id);
        if (this.runtime.active && !this.runtime.ready) throw new Conflict('Wait for the session to be ready before reopening.');
        if (this.runtime.appliedRevision === this.runtime.configuration.read().revision) {
          throw new Conflict('The session already uses the saved configuration.');
        }
      }
      const sameProcess = this.runtime.active && this.runtime.session === id && !reopen;
      await this.runtime.switch(id, reopen, expectedRevision);
      if (!sameProcess) this.queuedComposer = null;
      if (!sameProcess) this.memory = this.configuredMemory(this.runtime.configuration.info().path);
    });
  }

  manageSession(input:SessionLifecycleInput,prepareAttemptRemoval?:(files:ProjectFiles,pending:boolean)=>()=>void) {
    return this.exclusive(async()=>{
      const selected=this.runtime.session===input.id;
      await this.runtime.manageSession(input,prepareAttemptRemoval);
      if(selected&&input.action!=='restore'){this.queuedComposer=null;this.guidance=undefined;}
      if(this.ledger?.session===input.id&&input.action==='delete')this.ledger=undefined;
      this.events.changed();
      return {id:input.id,status:this.archive.status(input.id)};
    });
  }

  settings(id: unknown, edit?: {revision:string; changes:unknown},scope:SettingsScope='session') {
    return this.exclusive(async () => {
      const session = this.active(id), file = scope==='resources'?this.sharedResources:this.runtime.configuration;
      const doc = edit ? await saveSettings(file, edit.revision, edit.changes,{binary:this.runtime.binary,project:this.runtime.project},scope) : readSettings(file);
      if (edit) { if(scope==='session')this.queuedComposer = null; this.events.changed(); }
      return {...doc, session, scope, pendingReopen:scope==='session'&&doc.revision !== this.runtime.appliedRevision};
    });
  }

  async testMcp(id: unknown, revision: string, server: string, changes: unknown) {
    const candidate = await this.exclusive(() => {
      this.active(id);
      if (this.testingMcp) throw new Conflict('An MCP connection test is in progress.');
      const config = mcpTestConfig(this.runtime.configuration, revision, server, changes);
      this.testingMcp = true;
      return config;
    });
    try { return await testMcp(this.runtime.binary, candidate); }
    finally { this.testingMcp = false; }
  }

  private subscriptionConfig(id: unknown, provider: string) {
    this.active(id);
    const doc = this.sharedResources.read();
    const providers = configTable(parseConfig(Buffer.from(doc.text)).providers);
    const entry = Object.hasOwn(providers,provider) && configTable(providers[provider]);
    if (!entry || !(entry.chatgpt_subscription || entry.codex_subscription)) throw new BadRequest('Select a saved subscription provider.');
    return doc;
  }

  subscription(id: unknown, provider: string, signal: AbortSignal) {
    return this.exclusive(() => {
      const doc = this.subscriptionConfig(id,provider);
      return subscriptionCommand(this.runtime.binary,this.runtime.project,doc.path,provider,signal);
    });
  }

  logout(id: unknown, provider: string, revision: string, signal: AbortSignal) {
    return this.exclusive(async () => {
      const doc = this.subscriptionConfig(id,provider);
      if (signingIn.has(this.sharedResources)) throw new Conflict('Wait for subscription sign-in to finish.');
      if (doc.revision !== revision) throw new Conflict('The settings changed. Refresh before signing out.');
      const outcome = await subscriptionLogout(this.runtime.binary,this.runtime.project,doc.path,provider,signal);
      this.events.changed();
      return {outcome};
    });
  }

  async login(id: unknown, input: SubscriptionLogin, signal: AbortSignal, authorize: (url: string) => void) {
    const selection = await this.exclusive(async () => {
      const session = this.active(id), file = this.sharedResources;
      if (signingIn.has(file)) throw new Conflict('A subscription sign-in is already in progress.');
      signingIn.add(file);
      try { return {...await prepareSubscription(file,this.resourceArchive,input),session,file}; }
      catch(error) { signingIn.delete(file);throw error; }
    });
    const {config,current,session,file,changed} = selection;
    try {
      const status = await authorizeSubscription(this.runtime.binary,this.runtime.project,this.resourceArchive,file.origin,
        config,input.provider,signal,authorize);
      if (changed) await this.exclusive(async () => {
        if (signal.aborted) throw new Conflict('Subscription request interrupted.');
        if (this.runtime.session !== session || file.read().revision !== current.revision) {
          throw new Conflict('Signed in. The session or settings changed, so the connection was not applied.');
        }
        await savePatchedConfig(file,current,config);
        this.events.changed();
      });
      return status;
    } finally { signingIn.delete(file); }
  }

  composer(id: unknown, edit?: ComposerEdit) {
    const readOrEdit=async () => {
      const session = this.active(id);
      const queued = this.queuedComposer?.session === session ? this.queuedComposer : null;
      const selection = await composerSettings(this.runtime.configuration, session, queued?.revision ?? this.runtime.appliedRevision, edit,
        {binary:this.runtime.binary,project:this.runtime.project},this.sharedResources);
      if (!edit || !selection.pendingReopen) return {...selection, queued:!!queued && !selection.pendingReopen};
      this.queuedComposer = {...selection, pendingReopen:false, queued:true};
      this.events.changed();
      if (!this.runtime.ready) return this.queuedComposer;
      await this.applyComposer(session);
      return composerSettings(this.runtime.configuration, session, this.runtime.appliedRevision,undefined,undefined,this.sharedResources);
    };
    return edit ? this.exclusive(readOrEdit) : readOrEdit();
  }

  models(id: unknown, provider: string, refresh = false) {
    this.active(id);
    return providerModels({binary:this.runtime.binary,project:this.runtime.project},this.sharedResources,provider,{refresh});
  }

  private async applyComposer(session: string) {
    const selection = this.queuedComposer;
    if (!selection || selection.session !== session) return;
    // Apply only at an idle input boundary. A rejected update stays visible and is not retried by the next send.
    this.queuedComposer = null;
    try { await this.runtime.reloadModels(session, selection.revision); }
    catch (error) {
      this.events.changed();
      throw new Conflict('Settings were saved, but the model update failed. Review the session in Configuration. ' + errorMessage(error), {cause:error});
    }
  }

  private selectedGuidance(session: unknown) {
    this.active(session);
    const file = this.runtime.configuration;
    if (this.guidance?.configPath !== file.info().path) {
      this.guidance = new GuidanceFiles(file.info().path, this.runtime.binary, file.origin);
    }
    return this.guidance;
  }

  guidanceCatalog(session: unknown) {
    return this.exclusive(() => this.selectedGuidance(session).list());
  }

  private agentInstructions() {
    return agentContext({id:this.runtime.agentId,session:this.runtime.session,source:this.runtime.agentSource,
      research:this.runtime.researchEnabled,memory:this.runtime.effectiveScope},
    this.runtime.binary,this.runtime.project,this.runtime.configuration.info().path,this.modelRole,
      this.modelRole==='chat'&&this.agentReloadUrl&&this.runtime.session?{url:this.agentReloadUrl,session:this.runtime.session}:null);
  }

  operatingGuide(session: unknown) {
    return this.exclusive(() => {
      this.active(session);
      return {text:this.agentInstructions()};
    });
  }

  guidanceDocument(session: unknown, id: string, edit?: {text:string; revision:string}) {
    return this.exclusive(() => {
      const files = this.selectedGuidance(session);
      return edit ? files.save(id, edit.text, edit.revision) : files.read(id);
    });
  }

  send(id: unknown, text: string, image?: {path:string; name:string}, beforeInput?:()=>Promise<void>) {
    return this.exclusive(async () => {
      const session = this.active(id);
      if (!this.runtime.ready) throw new Conflict('Echidna is not ready for input.');
      if(!text.trimStart().startsWith('/')) {
        const reload=await this.applyAgentReload();
        if(reload?.status==='rejected'||reload?.status==='failed') {
          throw new Conflict('Task was not sent because the Agent reload '+
            (reload.status==='rejected'?'was rejected: ':'could not be confirmed: ')+reload.message);
        }
      }
      await this.applyComposer(session);
      if(!text.trimStart().startsWith('/')) {
        const settings=await this.composer(session),applied=parseConfig(this.runtime.appliedConfiguration.bytes);
        const profile=configTable(configTable(applied.agent_profiles)[String(applied.active_agent_profile)]),providers=configTable(applied.providers);
        const current=providerSelection(applied,configTable(providers[String(profile.primary)]));
        if(!current)throw new Error('The applied Session provider requires a model.');
        const {primaryImage,selection}=configuredVision(applied,profile);
        const visionProvider=typeof profile.vision==='string'?profile.vision:null;
        const dedicated=visionProvider===null?null:providerSelection(applied,configTable(providers[visionProvider]));
        text=withModelContext(text,{...settings,revision:this.runtime.appliedRevision!,provider:String(profile.primary),current,
          vision:{...settings.vision,...selection,primaryImage,provider:visionProvider,
            current:selection.route==='primary_direct'?current:selection.route==='secondary_tool'?dedicated:null}},this.modelRole,
          this.agentInstructions());
      }
      await beforeInput?.();
      return this.runtime.send(text, image);
    });
  }

  async output(id: unknown, call: string, child: number | null) {
    const session = this.active(id);
    const name = this.runtime.commandName(call);
    if (name !== 'run_commands' && !(name === 'run_command' && child === null)) return null;
    const result = await this.outputs.read(session, call, child, name === 'run_commands' && child === null);
    this.active(id);
    return result;
  }

  async taskUsage(id: unknown) {
    const session = this.active(id);
    if (this.ledger?.session !== session) this.ledger = new TaskLedger(this.runtime.project, session);
    const result = await this.ledger.read(this.archive.usageAuditIds(session));
    this.active(id);
    return result;
  }

  document(scope: MemoryScope, edit?: {session: unknown; text:string; revision:string}, path = 'core.md'): Promise<MemoryDoc> {
    return this.exclusive(() => {
      path = memoryPath(path);
      const {session, agentId, effectiveScope} = this.runtime;
      const identity = scope === 'project' ? scope : agentId && 'agent:' + agentId;
      if (edit) {
        if (path !== 'core.md') throw new BadRequest('Only core.md can be edited in the workbench.');
        this.active(edit.session);
        if (!this.runtime.ready) throw new Conflict('Wait for the current operation before saving memory.');
        const document = this.memory.write(scope, agentId, effectiveScope, edit.text, edit.revision);
        this.events.changed();
        return {...document, identity};
      }
      if (!session || !agentId) return {scope, identity, path, documents:[], available:false, writable:false, text:'', revision:'',
        reason:'Open a session to inspect its memory.'};
      return {...this.memory.read(scope, agentId, effectiveScope, path), identity};
    });
  }
}
