import {isAbsolute} from 'node:path';
import type {AgentReload, MemoryDoc, MemoryScope, SessionSummary, WorkspaceState} from '../shared/workbench.js';
import type {AppliedConfiguration, ComposerEdit, ComposerSettings, ConfigurationUpdate} from '../shared/composer.js';
import type {McpInventory, McpServer, SettingsScope} from '../shared/settings.js';
import {projectMcp} from './storage/project-mcp.js';
import type {Archive} from './storage/archive.js';
import {configTable, parseConfig} from './config.js';
import {CommandOutput} from './storage/command-output.js';
import type {TerminalSelection} from './terminals/observations.js';
import {TaskLedger} from './storage/task-usage.js';
import {BadRequest, Conflict, errorMessage} from './errors.js';
import {subscriptionCommand, subscriptionLogout} from './cli/subscription.js';
import {clearModelCatalogs,providerModels} from './cli/model-catalog.js';
import {testMcp} from './cli/mcp-test.js';
import {authorizeSubscription, prepareSubscription, type SubscriptionLogin} from './settings/subscription.js';
import {WorkspaceEvents} from './http/events.js';
import {Memory,configuredMemory,memoryPath} from './storage/memory.js';
import {hotSettingsChanges,mcpTestConfig, readSettings, savePatchedConfig, saveSettings} from './settings/index.js';
import {composerSettings,configuredVision,providerSelection,refreshSelectedConnections} from './settings/composer.js';
import {nativeCommand,withModelContext} from './settings/model-context.js';
import {agentContext} from './settings/agent-context.js';
import {ConfigurationFile} from './storage/configuration.js';
import {GuidanceFiles} from './storage/guidance.js';
import {ModelReloadRejected,needsRecovery,Runtime} from './cli/runtime.js';
import type {CommandMapDriver} from './cli/process.js';
import type {HistoryCache} from './cli/history-cache.js';
import type {SessionLifecycleInput} from './storage/session-lifecycle.js';
import type {ProjectFiles} from './storage/project-files.js';
import {MediaFiles} from './storage/media.js';
import {mediaSettings} from './settings/media.js';
import type {KnowledgeBrief} from './mission/knowledge.js';
import type {missionContract} from './mission/planning.js';

const signingIn = new WeakSet<ConfigurationFile>();

export class Workbench {
  readonly events: WorkspaceEvents;
  readonly runtime: Runtime;
  private guidance?: GuidanceFiles;
  private readonly outputs: CommandOutput;
  readonly mediaFiles=new MediaFiles();
  private ledger?: TaskLedger;
  private memory: Memory;
  readonly sharedResources: ConfigurationFile;
  private testingMcp = false;
  private queuedComposer: ComposerSettings | null = null;
  private configurationRequest: {session:string;state:ConfigurationUpdate} | null = null;
  private pendingDefaults: {session:string;message:string} | null = null;
  private applyingConfiguration = false;
  private savingSelection = false;
  private control: Promise<unknown> = Promise.resolve();
  agentReloadUrl: string | null = null;
  private reloadRequest?: {state:AgentReload};
  private applyingAgentReload = false;
  background:false|'idle'|'task'=false;

  constructor(binary: string, project: string, config: string, readonly archive: Archive, readonly demo = false,onChange?:()=>void,history?:HistoryCache,
      sharedResources?:ConfigurationFile,private readonly modelRole:'chat'|'commander'|'worker'='chat',readonly resourceArchive=archive.directory,commandMap?:CommandMapDriver) {
    this.events=new WorkspaceEvents(onChange);
    this.runtime = new Runtime(binary, project, config, archive, () => {
      this.advanceAgentReload();
      this.advanceConfiguration();
      // Background deltas stay in this transcript. A foreground tab only
      // needs updates at input, completion and disconnection boundaries.
      if(!this.background||!this.runtime.turnInProgress||!this.runtime.acceptingCommands||this.runtime.ready)this.events.changed();
    },history,commandMap);
    this.sharedResources=sharedResources??new ConfigurationFile(this.runtime.config,this.runtime.binary,this.runtime.project);
    this.outputs = new CommandOutput(this.runtime.project);
    this.memory = this.configuredMemory(this.runtime.config);
  }

  chatStatus():NonNullable<SessionSummary['background']> {
    const runtime=this.runtime;
    if(!runtime.acceptingCommands)return 'disconnected';
    if(this.savingSelection||!runtime.ready||runtime.turnInProgress)return 'running';
    if(runtime.lastTurn==='cancelled'&&!runtime.recovery)return 'cancelled';
    if(needsRecovery(runtime))return 'attention';
    // Saved reopen-only settings survive an ordinary switch without a live process.
    const reload=this.reloadRequest?.state;
    if(this.configurationRequest?.session===runtime.session&&!['applied','pending_reopen'].includes(this.configurationRequest.state.status)||
       reload?.session===runtime.session&&reload.status!=='applied'&&!(reload.status==='queued'&&runtime.activeProcesses))return 'attention';
    return runtime.activeProcesses?'jobs':'done';
  }

  private configuredMemory(path: string) {
    return configuredMemory(this.runtime.project,path);
  }

  state(): WorkspaceState {
    const session=this.runtime.session;
    return {...this.runtime.state(),turnInProgress:this.runtime.turnInProgress, queuedComposer:this.queuedComposer?.session === this.runtime.session ? this.queuedComposer : null,
      configurationUpdate:session&&this.runtime.hasConfiguration?this.configurationState(session,this.runtime.configuration.read().revision):null,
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

  private appliedConfiguration():AppliedConfiguration|null {
    if(!this.runtime.acceptingCommands||!this.runtime.appliedRevision)return null;
    const config=parseConfig(this.runtime.appliedConfiguration.bytes),profile=configTable(configTable(config.agent_profiles)[String(config.active_agent_profile)]);
    const providers=configTable(config.providers),provider=String(profile.primary),current=providerSelection(config,configTable(providers[provider]));
    if(!current)throw new Error('The applied Session provider requires a model.');
    const visionProvider=typeof profile.vision==='string'?profile.vision:null,{selection}=configuredVision(config,profile);
    const vision=visionProvider===null?null:providerSelection(config,configTable(providers[visionProvider]));
    return {revision:this.runtime.appliedRevision,provider,current,runtime:this.runtime.appliedRuntime,
      vision:{...selection,provider:visionProvider,current:selection.route==='primary_direct'?current:selection.route==='secondary_tool'?vision:null}};
  }

  private configurationState(session:string,revision:string):ConfigurationUpdate {
    if(this.pendingDefaults?.session===session)return {revision,status:'failed',message:this.pendingDefaults.message};
    const request=this.configurationRequest;
    if(request?.session===session&&request.state.revision===revision&&
      (this.runtime.acceptingCommands||request.state.status!=='applied'))return request.state;
    if(!this.runtime.acceptingCommands)return {revision,status:'saved',message:'Saved settings; this Session is disconnected.'};
    if(request?.session===session&&['failed','rejected'].includes(request.state.status))return {revision,status:'pending_reopen',
      message:'Saved settings changed after the previous update '+request.state.status+'. Reopen this Session explicitly. Previous update: '+request.state.message};
    return revision===this.runtime.appliedRevision
      ? {revision,status:'applied',message:'The running Session uses these settings.'}
      : {revision,status:'pending_reopen',message:'Saved settings have not been applied. Reopen this Session explicitly.'};
  }

  private checkConfigurationEdit(repairDefaults=false) {
    if(this.runtime.lastTurn==='stopped'||this.runtime.lastTurn==='cancelled')throw new Conflict('The Turn did not complete normally. Configuration was not changed; inspect the stopped Session first.');
    if(this.runtime.active&&!this.runtime.acceptingCommands)throw new Conflict('The Session is disconnected or closing. Configuration was not changed.');
    if(this.pendingDefaults?.session===this.runtime.session&&!repairDefaults)throw new Conflict(this.pendingDefaults.message);
  }

  private canApplyConfiguration(session:string,revision:string) {
    if(this.pendingDefaults?.session===session)return false;
    const request=this.configurationRequest;
    return revision===this.runtime.appliedRevision||(request?.session===session&&request.state.revision===revision&&
      ['queued','applying','failed','rejected'].includes(request.state.status));
  }

  private queueConfiguration(session:string,revision:string,changes?:Pick<ConfigurationUpdate,'taskSelection'|'autoCompact'>) {
    this.configurationRequest={session,state:{revision,...changes,status:this.runtime.acceptingCommands?'queued':'saved',
      message:this.runtime.acceptingCommands?'Saved; waiting for the current Turn to complete normally.':'Saved settings; this Session is disconnected.'}};
    this.events.changed();
  }

  private readyConfiguration() {
    const request=this.configurationRequest;
    if(!request||request.state.status!=='queued')return;
    if(request.session!==this.runtime.session||!this.runtime.acceptingCommands||this.runtime.lastTurn==='cancelled'||this.runtime.lastTurn==='stopped'||
        (this.runtime.ready&&this.runtime.turnInProgress)) {
      request.state={...request.state,status:'rejected',message:'Saved settings were not applied: the Session changed, disconnected, or the Turn did not complete normally. No recovery or retry was started.'};
      this.queuedComposer=null;
      return;
    }
    // The CLI refuses /model reload at a context prompt. Preserve the edit for reopen.
    if(this.runtime.recovery==='context'){
      request.state={...request.state,status:'pending_reopen',message:'Settings saved. Reopen this Session to apply them during context recovery.'};
      this.queuedComposer=null;
      return;
    }
    if(this.runtime.ready&&!this.runtime.turnInProgress)return request;
  }

  private advanceConfiguration() {
    if(!this.readyConfiguration()||this.applyingConfiguration)return;
    this.applyingConfiguration=true;
    void this.exclusive(()=>this.applyConfiguration()).finally(()=>{
      this.applyingConfiguration=false;
      this.advanceConfiguration();
      this.events.changed();
    });
  }

  // The same serial owner is used by idle observations, edits and new input.
  private async applyConfiguration() {
    const request=this.readyConfiguration();
    if(!request)return;
    request.state={...request.state,status:'applying',message:'Applying saved settings; waiting for the native acknowledgement.'};
    this.events.changed();
    try {
      await this.runtime.reloadModels(request.session,request.state.revision);
      request.state={...request.state,status:'applied',message:'The running Session confirmed the saved settings.'};
    } catch(error) {
      request.state={...request.state,status:error instanceof ModelReloadRejected?'rejected':'failed',message:errorMessage(error)};
    } finally {this.queuedComposer=null;this.events.changed();}
    return request.state;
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
    if(request.state.session!==this.runtime.session||!this.runtime.acceptingCommands||needsRecovery(this.runtime)||
        (this.runtime.ready&&this.runtime.turnInProgress)) {
      request.state={...request.state,status:'cancelled',message:'Queued Agent reload cancelled: the Session changed, disconnected, or the Turn did not complete normally. Request a new reload after explicit recovery.'};
      return;
    }
    // Native rejects Agent replacement while it owns processes. Let the same
    // Agent service those handles in subsequent turns before changing bindings.
    if(this.runtime.activeProcesses) {
      request.state.message='Agent reload queued until background jobs and terminals exit. You can keep working with the current Agent.';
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
    return this.openSession(id,reopen,expectedRevision);
  }

  newChat(expectedRevision?:string) {
    return this.openSession(null,false,expectedRevision,true);
  }

  stopTurn(id:unknown) {
    return this.exclusive(()=>{
      this.active(id);
      if(!this.runtime.turnInProgress||this.runtime.ready)throw new Conflict('No task is running in this Session.');
      this.runtime.interrupt();
      return {ok:true};
    });
  }

  private openSession(id:string|null,reopen:boolean,expectedRevision?:string,newChat=false) {
    return this.exclusive(async () => {
      if(this.pendingDefaults?.session===this.runtime.session&&(reopen||id!==this.runtime.session||!this.runtime.active)) {
        throw new Conflict(this.pendingDefaults.message);
      }
      if (reopen) {
        this.active(id);
        if (this.runtime.active && !this.runtime.ready) throw new Conflict('Wait for the session to be ready before reopening.');
        if (this.runtime.appliedRevision === this.runtime.configuration.read().revision) {
          throw new Conflict('The session already uses the saved configuration.');
        }
      }
      const sameProcess = this.runtime.active && this.runtime.session === id && !reopen;
      await this.runtime.switch(id, reopen, expectedRevision,newChat);
      if (!sameProcess) {this.queuedComposer = null;this.configurationRequest=null;this.pendingDefaults=null;}
      if (!sameProcess) this.memory = this.configuredMemory(this.runtime.configuration.info().path);
    });
  }

  manageSession(input:SessionLifecycleInput,prepareAttemptRemoval?:(files:ProjectFiles,pending:boolean)=>()=>void) {
    return this.exclusive(async()=>{
      const selected=this.runtime.session===input.id;
      // Command Map still reclaims a worker and its attempt data as one owner.
      const release=selected||(input.action==='delete'&&this.modelRole!=='chat');
      await this.runtime.manageSession(input,release?()=>this.checkRelease():undefined,prepareAttemptRemoval);
      if(selected&&input.action!=='restore'){this.queuedComposer=null;this.configurationRequest=null;this.pendingDefaults=null;this.guidance=undefined;}
      if(this.ledger?.session===input.id&&input.action==='delete')this.ledger=undefined;
      this.events.changed();
      return {id:input.id,status:this.archive.status(input.id)};
    });
  }

  closeIdle(reason:'switch'|'close'='close') {
    return this.exclusive(async()=>{
      this.checkRelease(reason);
      if(this.runtime.active)await this.runtime.release();
      else await this.runtime.close();
    });
  }

  private checkRelease(reason:'switch'|'close'='close') {
    if(needsRecovery(this.runtime))throw new Conflict('The last Turn did not complete normally. Inspect and explicitly recover the Session before releasing its connection.');
    if(this.runtime.active) {
      if(!this.runtime.ready||this.runtime.turnInProgress)throw new Conflict('Wait for the running Session to finish before releasing it.');
      const session=this.runtime.session!,configuration=this.configurationState(session,this.runtime.configuration.read().revision);
      if(configuration.status!=='applied'&&!(reason==='switch'&&configuration.status==='pending_reopen'))
        throw new Conflict('Resolve the unapplied Session configuration before releasing its connection. '+configuration.message);
      if(this.reloadRequest?.state.session===session&&this.reloadRequest.state.status!=='applied') {
        throw new Conflict('Resolve the pending or failed Agent reload before releasing its connection. '+this.reloadRequest.state.message);
      }
    }
  }

  settings(id: unknown, edit?: {revision:string; changes:unknown},scope:SettingsScope='session') {
    return this.exclusive(async () => {
      const session = this.active(id), file = scope==='resources'?this.sharedResources:this.runtime.configuration;
      const hot=scope==='session'&&edit!==undefined&&hotSettingsChanges(edit.changes,this.modelRole==='chat'),before=file.read();
      const canApply=hot&&this.canApplyConfiguration(session,before.revision);
      if(hot)this.checkConfigurationEdit();
      const doc = edit ? await saveSettings(file, edit.revision, edit.changes,{binary:this.runtime.binary,project:this.runtime.project},scope,
        hot?()=>this.checkConfigurationEdit():undefined) : readSettings(file);
      if(this.modelRole!=='chat') {
        const runtime=doc.groups.find(group=>group.id==='runtime')!;
        runtime.fields=runtime.fields.filter(field=>field.path[1]!=='task_selection');
      }
      if(edit&&scope==='session') {
        this.queuedComposer=null;
        if(doc.revision!==this.runtime.appliedRevision&&canApply) {
          this.queueConfiguration(session,doc.revision,hot);
          await this.applyConfiguration();
        } else this.configurationRequest={session,state:{revision:doc.revision,status:!this.runtime.acceptingCommands?'saved':doc.revision===this.runtime.appliedRevision?'applied':'pending_reopen',
          message:!this.runtime.acceptingCommands?'Saved settings; this Session is disconnected.':doc.revision===this.runtime.appliedRevision?'The running Session uses these settings.':'Saved settings include changes that require an explicit Session reopen.'}};
      }
      if(edit&&scope==='resources')await this.refreshSharedConnections(session);
      if(edit)this.events.changed();
      const update=this.configurationState(session,scope==='resources'?this.runtime.configuration.read().revision:doc.revision);
      return {...doc, session, scope, pendingReopen:scope==='session'&&update.status==='pending_reopen',
        resourcesSaved:scope==='resources'&&edit!==undefined,applied:this.appliedConfiguration(),update};
    });
  }

  private async refreshSharedConnections(session:string) {
    const selected=this.runtime.configuration.read(),canApply=this.canApplyConfiguration(session,selected.revision);
    try {
      this.checkConfigurationEdit();
      const refreshed=await refreshSelectedConnections(this.runtime.configuration,this.sharedResources,()=>this.checkConfigurationEdit());
      if(refreshed.changed) {
        this.queuedComposer=null;
        if(canApply) {
          this.queueConfiguration(session,refreshed.revision);
          await this.applyConfiguration();
        } else this.configurationRequest={session,state:{revision:refreshed.revision,status:this.runtime.acceptingCommands?'pending_reopen':'saved',
          message:this.runtime.acceptingCommands?'Shared resources and selected connections were saved. Earlier unapplied Session changes still require an explicit reopen.':'Shared resources and selected connections were saved; this Session is disconnected.'}};
      }
    } catch(error) {
      this.configurationRequest={session,state:{revision:this.runtime.configuration.read().revision,
        status:this.runtime.lastTurn==='stopped'||this.runtime.lastTurn==='cancelled'?'rejected':'failed',
        message:'Shared resources were saved, but this Session was not refreshed: '+errorMessage(error)}};
    }
  }

  mcpServers(id:string|undefined):McpInventory {
    if(id!==undefined)this.active(id);
    const project=projectMcp(this.runtime.project,id);
    if(id===undefined)return {...project,session:'none'};
    if(!this.runtime.acceptingCommands)return {...project,session:'disconnected'};
    if(!this.runtime.mcp)return {...project,session:'unreported'};
    const servers=new Map<string,McpServer>(project.servers.map(server=>[server.scope+'/'+server.name,server]));
    for(const {scope,...active} of this.runtime.mcp) {
      const key=scope+'/'+active.name;
      servers.set(key,{...servers.get(key),scope,name:active.name,active});
    }
    return {version:project.version,session:'running',servers:[...servers.values()]};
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
      clearModelCatalogs();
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
      clearModelCatalogs();
      if (changed) await this.exclusive(async () => {
        if (signal.aborted) throw new Conflict('Subscription request interrupted.');
        if (this.runtime.session !== session || file.read().revision !== current.revision) {
          throw new Conflict('Signed in. The session or settings changed, so the connection was not applied.');
        }
        await savePatchedConfig(file,current,config);
        await this.refreshSharedConnections(session);
        this.events.changed();
      });
      return status;
    } finally { signingIn.delete(file); }
  }

  composer(id: unknown, edit?: ComposerEdit, saved?:()=>Promise<void>,beforeSave?:()=>void) {
    const readOrEdit=async () => {
      const session = this.active(id);
      const current=this.runtime.configuration.read(),repairDefaults=!!saved&&this.pendingDefaults?.session===session,
        canApply=repairDefaults||this.canApplyConfiguration(session,current.revision);
      if(edit)this.checkConfigurationEdit(repairDefaults);
      let selection = await composerSettings(this.runtime.configuration, session, canApply?current.revision:this.runtime.appliedRevision, edit,
        {binary:this.runtime.binary,project:this.runtime.project},this.sharedResources,()=>{this.checkConfigurationEdit(repairDefaults);beforeSave?.();});
      if(edit&&(selection.pendingReopen||repairDefaults)) {
        try {await saved?.();this.pendingDefaults=null;}
        catch(error) {
          const message='Session settings were saved, but worker defaults could not be synchronized. Retry worker.configure after fixing the defaults file: '+errorMessage(error);
          this.pendingDefaults={session,message};
          this.queuedComposer=null;
          this.configurationRequest={session,state:{revision:selection.revision,status:'failed',message}};
          this.events.changed();throw error;
        }
        this.queueConfiguration(session,selection.revision);
        this.queuedComposer=this.runtime.acceptingCommands?{...selection,pendingReopen:false,queued:true}:null;
        const result=await this.applyConfiguration();
        if(result&&(result.status==='failed'||result.status==='rejected'))throw new Conflict('Settings were saved, but the update was not applied. '+result.message);
        selection=await composerSettings(this.runtime.configuration,session,this.runtime.appliedRevision,undefined,undefined,this.sharedResources);
      }
      const update=this.configurationState(session,selection.revision),pending=update.status==='queued'||update.status==='applying';
      return {...selection,queued:pending,pendingReopen:update.status==='pending_reopen',applied:this.appliedConfiguration(),update};
    };
    if(!edit)return readOrEdit();
    return this.exclusive(async()=>{
      // Catalog validation and doctor can still be pending when the user
      // moves to another Chat. Keep this driver until its edit settles.
      this.savingSelection=true;
      try {return await readOrEdit();}
      finally {this.savingSelection=false;if(this.background)this.events.changed();}
    });
  }

  synchronizeWorkerDefaults(id:string,revision:string,synchronize:()=>Promise<void>) {
    return this.exclusive(async()=>{
      const session=this.active(id);
      if(this.runtime.configuration.read().revision!==revision)throw new Conflict('Session settings changed before worker defaults could be synchronized.');
      await synchronize();
      this.pendingDefaults=null;this.queuedComposer=null;
      this.configurationRequest={session,state:{revision,status:'pending_reopen',
        message:'Worker defaults were synchronized. The running Session still uses its previous settings; inspect the stopped or cancelled Turn and explicitly reopen to apply the saved configuration.'}};
      this.events.changed();
    });
  }

  models(id: unknown, provider: string, refresh = false) {
    this.active(id);
    return providerModels({binary:this.runtime.binary,project:this.runtime.project},this.sharedResources,provider,{refresh});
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
    const reload=this.reloadRequest?.state;
    return agentContext({id:this.runtime.agentId,session:this.runtime.session,source:this.runtime.agentSource,
      research:this.runtime.researchEnabled,memory:this.runtime.effectiveScope},
    this.runtime.binary,this.runtime.project,this.runtime.configuration.info().path,this.modelRole,
      this.modelRole==='chat'&&this.agentReloadUrl&&this.runtime.session?{url:this.agentReloadUrl,session:this.runtime.session,
        ...(reload?.session===this.runtime.session?{status:reload.status,message:reload.message}:{})}:null,
      this.archive.directory);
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

  send(id: unknown, text: string, image?: {path:string; name:string;kind?:'image'|'audio'}, beforeInput?:()=>Promise<void>,taskSelection=false,
    sources?:{inboxId?:string;contract?:ReturnType<typeof missionContract>;knowledge:(enabled:boolean)=>Promise<KnowledgeBrief|undefined>|undefined}) {
    return this.exclusive(async () => {
      const session = this.active(id);
      if (!this.runtime.ready) throw new Conflict('Echidna is not ready for input.');
      if(!nativeCommand(text)) {
        const appliedReload=await this.applyAgentReload();
        const reload=this.modelRole==='chat'?this.reloadRequest?.state:appliedReload;
        if(reload?.session===session&&['rejected','failed','cancelled'].includes(reload.status)) {
          throw new Conflict('Task was not sent because the Agent reload '+
            (reload.status==='rejected'?'was rejected: ':reload.status==='cancelled'?'was cancelled: ':'could not be confirmed: ')+reload.message);
        }
        await this.applyConfiguration();
        const state=this.configurationState(session,this.runtime.configuration.read().revision);
        const request=this.configurationRequest;
        if(['queued','applying','failed','rejected'].includes(state.status)||
          (request?.session===session&&['failed','rejected'].includes(request.state.status))) {
          throw new Conflict('Task was not sent because the saved configuration is not applied. '+state.message);
        }
        if(this.runtime.recovery)throw new Conflict(this.runtime.recovery==='resume'
          ? 'Resume the stopped Session before sending a new task.'
          : 'Inspect the context budget or compact the Session before sending a new task.');
        const settings=await this.composer(session),applied=parseConfig(this.runtime.appliedConfiguration.bytes);
        const profile=configTable(configTable(applied.agent_profiles)[String(applied.active_agent_profile)]),providers=configTable(applied.providers);
        const current=providerSelection(applied,configTable(providers[String(profile.primary)]));
        if(!current)throw new Error('The applied Session provider requires a model.');
        const {primaryImage,selection}=configuredVision(applied,profile);
        const visionProvider=typeof profile.vision==='string'?profile.vision:null;
        const dedicated=visionProvider===null?null:providerSelection(applied,configTable(providers[visionProvider]));
        const hostSettings={...settings,media:mediaSettings(applied,profile),revision:this.runtime.appliedRevision!,provider:String(profile.primary),current,
          vision:{...settings.vision,...selection,primaryImage,provider:visionProvider,
            current:selection.route==='primary_direct'?current:selection.route==='secondary_tool'?dedicated:null}};
        // A new focus can omit an earlier claim. Keep the original contract
        // outside optional knowledge selection, including on continuations.
        const guide=this.agentInstructions()+(sources?.contract?
          '\n\nOriginal mission contract. Preserve these terms on every route. Only a claim or explicit assignment grants work.\n'+JSON.stringify(sources.contract):'');
        if(this.runtime.supportsHostContext)await this.runtime.updateHostContext(withModelContext('',hostSettings,this.modelRole,guide),
          this.runtime.supportsKnowledge?await sources?.knowledge(this.runtime.appliedRuntime.task_selection):undefined);
        else text=withModelContext(text,hostSettings,this.modelRole,guide);
      }
      if(taskSelection&&!this.runtime.supportsMapSelection)throw new Conflict('This CLI does not support per-instruction context selection.');
      await beforeInput?.();
      return this.runtime.send(text, image,taskSelection,sources?.inboxId);
    });
  }

  async terminals(id:unknown,selection:TerminalSelection) {
    const session=this.active(id);
    this.archive.assertReadable(session);
    const report=await this.outputs.terminals(session,selection,()=>this.runtime);
    this.archive.assertReadable(this.active(id));
    return report;
  }

  async commandHistory(id:unknown,check:boolean) {
    const session=this.active(id);
    this.archive.assertReadable(session);
    const report=await this.outputs.history(this.runtime,session,check);
    this.archive.assertReadable(this.active(id));
    return report;
  }

  async output(id: unknown, call: string, child: number | null, preview=false) {
    const session = this.active(id);
    this.archive.assertReadable(session);
    // Legacy raw reads require a display entry. A preview is authorized by
    // the native Session projection even when a live display frame was lost.
    const name = preview ? null : this.runtime.commandName(call);
    if (!preview && name !== 'run_commands' && !(name === 'run_command' && child === null)) return null;
    const result = await this.outputs.read(session, call, child, name === 'run_commands' && child === null,preview?this.runtime:undefined);
    this.archive.assertReadable(this.active(id));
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
