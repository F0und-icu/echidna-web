import {randomUUID} from 'node:crypto';
import {copyFile,chmod,mkdir,realpath,writeFile,rm} from 'node:fs/promises';
import {constants,fsyncSync,realpathSync} from 'node:fs';
import {join,dirname,basename,extname,isAbsolute} from 'node:path';
import {stringify} from 'smol-toml';
import type {Attempt,GraphChange,InboxMessage,Lesson,Mission,MissionData,MissionSidebar,MissionSnapshot,TaskGraph,Worker,WorkItem,WorkState} from '../../shared/mission.js';
import type {ConversationCursor} from '../../shared/conversation.js';
import type {ContextMode} from '../../shared/knowledge.js';
import type {MissionRequests} from '../../shared/mission-requests.js';
import type {MemoryScope} from '../../shared/workbench.js';
import {needsRecovery,type Runtime} from '../cli/runtime.js';
import {jsonCommand} from '../cli/process.js';
import {providerModels,withCachedCatalogs} from '../cli/model-catalog.js';
import {HistoryCache} from '../cli/history-cache.js';
import {Archive} from '../storage/archive.js';
import {ConfigurationFile} from '../storage/configuration.js';
import {SessionConfigurations} from '../storage/session-configurations.js';
import {configuredMemory} from '../storage/memory.js';
import {CommandOutput} from '../storage/command-output.js';
import type {TerminalSelection} from '../terminals/observations.js';
import {operatorScope} from '../storage/operator-scope.js';
import {GuidanceFiles} from '../storage/guidance.js';
import {hasCode,ProjectFiles,unlinkChild} from '../storage/project-files.js';
import {sessionLifecycleInput,type SessionLifecycleInput} from '../storage/session-lifecycle.js';
import {composerEdit,composerSettings,providerSelection} from '../settings/composer.js';
import {agentContext} from '../settings/agent-context.js';
import {nativeCommand} from '../settings/model-context.js';
import {configTable,parseConfig,rebasePaths} from '../config.js';
import {BadRequest,Conflict,errorMessage} from '../errors.js';
import {Workbench} from '../workbench.js';
import {TaskLedger} from '../storage/task-usage.js';
import {MissionStore} from './store.js';
import {KnowledgeIndex,contextMode,restricted,specificSubject,subjects} from './knowledge.js';
import {boolean,identifier,member,object,optionalText,strings,text} from './input.js';
import {controlCli,provision,writeContext} from './provision.js';
import {assertAwaitingReport,clearMissingReport,discardSnapshots,metrics,queueMissingReport,queueReview,reportArtifact,resolveReview,retainedArtifact,reviewCopies,reviewNotice,reviewTarget,submittedReport,finishVerification,independentVerification,filePin,verifyPins,verifyReport} from './reports.js';
import {advanceSources,attemptPlan,checkPublication,closedBranch,closeDependents,decisionPoints,follow,missionContract,nextInstruction,planNotice,planningSignals,publishTask,queuePlan,resourceConflict,
  retirePlans,reviewImpact,routeDecision,verificationPaths,waitingDecision} from './planning.js';
import type {Attachment} from '../http/image-upload.js';
import type {TaskVision} from '../../shared/composer.js';
import {checkTaskModel,currentModel,matchesChoice,selectModels,taskRequirements} from './model-selection.js';

// Thrown only inside the beforeInput callback. No task bytes have been sent.
class AssignmentBlocked extends Conflict {}

type Connection={workbench:Workbench;runtime:Runtime;archive:Archive;observed?:string;operatorTurnSession?:string;
  claimWake?:{message:string;session:string;baselineAudits:string[];messageStart:number}};
const now=()=>new Date().toISOString();
const terminal=new Set<WorkState>(['accepted','failed','cancelled']);
const live=(attempt:Attempt)=>!terminal.has(attempt.state)&&attempt.state!=='queued';
const executing=(attempt:Attempt)=>live(attempt)&&attempt.ended===null;
const nativeControls=new Set(['/resume','/context','/agent reload']);
const sessionScope=(worker:Worker)=>worker.session?worker.sessionScopes?.[worker.session]:undefined;
function rotateForTask(worker:Worker,item:WorkItem,data:MissionData) {
  const scope=sessionScope(worker);
  return worker.session!==null&&(restricted(item.context_mode)||!!scope?.isolation||scope?.mission!==item.mission||
    data.attempts.some(a=>a.worker===worker.id&&a.session===worker.session&&terminal.has(a.state)));
}
function assignment(item:WorkItem) {
  if(!restricted(item.context_mode))return item;
  // The reason for a change of direction belongs on the commander's map.
  const {decisions,reframe,replaces,...task}=item;
  return task;
}
const messagePriority=(message:InboxMessage)=>nativeControls.has(message.text.trim())?0:message.kind==='operator'?1:
  message.continuation?2:message.awaitingReport?3:message.plan?5:4;
const pendingMessage=(message:InboxMessage)=>message.state==='queued'||message.state==='unknown'&&
  message.graph?.resolution===undefined&&message.continuation?.resolution===undefined;
const defaultsSyncMessage='Saved Session configuration has not been synchronized to worker defaults. Retry worker.configure before opening or sending new work.';
function workerArchive<T>(root:string,worker:Worker,connected:Archive|undefined,read:(archive:Archive)=>T,write=false):T {
  const archive=connected??new Archive(join(root,'workers',worker.id,'display','display.sqlite3'),!write);
  try {return read(archive);}
  finally {if(!connected)archive.close();}
}
function workerStates(root:string,worker:Worker,connected?:Archive) {
  return worker.sessions.length?workerArchive(root,worker,connected,archive=>Object.fromEntries(worker.sessions.map(id=>[id,archive.status(id)]))):{};
}
function sidebar(root:string,workers:Worker[],connections?:Map<string,Connection>):MissionSidebar {
  return {workers:workers.map(worker=>{
    const {id,name,purpose,commander,session,sessions}=worker,connection=connections?.get(id);
    const state=connection?.runtime.overview();
    return {id,name,purpose,commander,session,sessions,sessionStates:workerStates(root,worker,connection?.archive),
      connected:state?.connected??false,ready:state?.ready??false,recovery:state?.recovery};
  })};
}
export function savedSidebar(directory:string) {
  return sidebar(join(directory,'command'),MissionStore.savedWorkers(directory));
}
async function resource(path:string):Promise<string> {
  if(!isAbsolute(path))return path;
  try{return await realpath(path);}
  catch(error){
    if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
    return join(await resource(dirname(path)),basename(path));
  }
}

export class MissionControl {
  readonly store:MissionStore;
  private readonly root:string;
  private readonly connections=new Map<string,Connection>();
  private readonly histories=new Map<string,HistoryCache>();
  private readonly outputs=new Map<string,CommandOutput>();
  private readonly ledgers=new Map<string,TaskLedger>();
  private readonly waiters=new Set<()=>void>();
  private serial:Promise<unknown>=Promise.resolve();
  private scheduled=false;
  private scheduleRequested=false;
  private checkpointTimer?:NodeJS.Timeout;
  private closing=false;
  private knowledgeIndex?:KnowledgeIndex;

  knowledge() {
    const revision=this.store.revision;
    if(this.knowledgeIndex?.revision!==revision)
      this.knowledgeIndex=new KnowledgeIndex(revision,basename(this.workbench.runtime.project),this.store.read());
    return this.knowledgeIndex;
  }

  constructor(private readonly workbench:Workbench,private readonly origin:string) {
    this.root=join(realpathSync(workbench.archive.directory),'command');
    this.store=new MissionStore(join(this.root,'missions.sqlite3'));
    if(this.store.read().missions.some(m=>m.state==='active'||m.pendingStart?.requested))this.update('workspace.reopened','Resume the mission explicitly after inspecting saved Sessions.',{},data=>{
      for(const mission of data.missions) {
        if(mission.state==='active')mission.state='paused';
        if(mission.pendingStart)mission.pendingStart.requested=false;
      }
    });
    const saved=this.store.read();
    const interrupted=saved.attempts.filter(a=>live(a)&&(a.ended===null||
      a.state==='awaiting_report'&&saved.inbox.some(row=>row.state==='unknown'&&row.continuation?.attempt===a.id)));
    if(interrupted.length) this.update('recovery','The workspace restarted; interrupted attempts require inspection.',{},data=>{
      for(const old of interrupted) {
        const attempt=member(data.attempts,old.id,'attempt');
        attempt.state='unknown';attempt.error='Workspace restarted before the attempt reached a confirmed boundary.';
        clearMissingReport(data,attempt.id);
        member(data.items,attempt.item,'task').state='unknown';
      }
    });
    const wakes=this.store.read().inbox.filter(message=>message.graph&&!message.graph.outcome&&message.state!=='cancelled');
    if(wakes.length)this.update('graph.interrupted','Unfinished graph wake-ups require inspection before publishing again.',{},data=>{
      for(const wake of wakes) {
        const message=member(data.inbox,wake.id,'message');message.graph!.outcome='interrupted';
        if(message.state==='queued')message.state='cancelled';
        const item=member(data.items,message.graph!.item,'task');
        if(item.state==='queued')item.blocker='Workspace restarted before the child claimed this task. Inspect its Session, then publish explicitly.';
      }
    });
    if(saved.workers.some(w=>w.pendingArchive))void this.queue(()=>this.archiveReviewedSessions(this.store.read())).catch(error=>{
      if(!this.closing)this.update('scheduler.error',errorMessage(error),{},()=>{});
    });
  }
  private update(kind:string,message:string,refs:{mission?:string;worker?:string;item?:string;changes?:GraphChange[]},mutate:(data:MissionData)=>void) {
    this.store.update(kind,message,refs,mutate);
    this.workbench.events.changed();
    for(const wake of [...this.waiters])wake();
  }
  private queue<T>(run:()=>Promise<T>):Promise<T> {
    const result=this.serial.then(()=>{if(this.closing)throw new Conflict('The command workspace is closing.');return run();});
    this.serial=result.catch(()=>undefined);
    return result;
  }
  private worker(id:unknown) {return member(this.store.read().workers,id,'worker');}
  private manageWorker(worker:Worker,actor:unknown) {
    if(worker.commander?actor!==undefined:actor!=='commander')throw new Conflict('The operator manages the main Session; the commander manages child Sessions. Child configuration is read-only in the workspace.');
  }
  private managedChild(id:unknown,actor:unknown) {
    const worker=this.worker(id);
    this.manageWorker(worker,actor);
    if(worker.commander)throw new Conflict('Child lifecycle commands cannot reclaim the main Session.');
    return worker;
  }
  configurationWorkbench(id:string,session:string,write:boolean) {
    return this.queue(async()=>{
      const worker=this.worker(id);
      if(write)this.manageWorker(worker,undefined);
      if(worker.session!==session)throw new Conflict('The selected Session changed. Reopen its current configuration.');
      const connection=this.connections.get(worker.id);
      if(!connection||connection.runtime.session!==session)throw new Conflict('Reopen the current Session before editing its full configuration.');
      return connection.workbench;
    });
  }
  private readArchive<T>(id:string,session:string,read:(archive:Archive,worker:Worker)=>T):T {
    const worker=this.worker(id);
    if(!worker.sessions.includes(session))throw new BadRequest('This Session does not belong to the selected worker.');
    return this.withArchive(worker,archive=>{archive.assertReadable(session);return read(archive,worker);});
  }
  private withArchive<T>(worker:Worker,read:(archive:Archive)=>T,write=false):T {
    // An offline Session export may finish after reset has removed its worker.
    if(write&&this.closing)throw new Conflict('The command workspace is closing.');
    return workerArchive(this.root,worker,this.connections.get(worker.id)?.archive,read,write);
  }
  async billing(id:string,session:string) {
    const {project,statement}=this.readArchive(id,session,(archive,worker)=>({project:worker.project,
      statement:{session,project:basename(worker.project),requests:archive.requests(session),usage:archive.usages(session),mediaUsage:archive.mediaUsage(session)}}));
    const key=JSON.stringify([id,session]);
    let ledger=this.ledgers.get(key);
    if(!ledger){ledger=new TaskLedger(project,session);this.ledgers.set(key,ledger);}
    return {statement,tasks:await ledger.read(statement.usage.map(row=>row.audit_id))};
  }
  requests(id:string,session:string):MissionRequests {
    return this.readArchive(id,session,archive=>({worker:id,session,requests:archive.requests(session)}));
  }
  request(id:string,session:string,request:string) {
    return this.readArchive(id,session,archive=>archive.request(session,request));
  }
  private sourceConfiguration() {
    return this.workbench.sharedResources;
  }
  models(provider:string,worker?:string,refresh=false) {
    const project=worker===undefined?this.workbench.runtime.project:this.worker(worker).project;
    return providerModels({binary:this.workbench.runtime.binary,project},this.sourceConfiguration(),provider,{refresh});
  }
  private savedConfiguration(worker:Worker,session:string|null) {
    return new SessionConfigurations(join(this.root,'workers',worker.id,'display'),worker.config,
      this.workbench.runtime.binary,worker.project).selected(session);
  }
  private file(worker:Worker) {
    const runtime=this.connections.get(worker.id)?.runtime;
    if(runtime?.session)return runtime.configuration;
    return this.savedConfiguration(worker,worker.session).file;
  }
  async settings(id:string,catalogs?:string) {
    const worker=this.worker(id),settings=await this.workerSettings(worker);
    return withCachedCatalogs({binary:this.workbench.runtime.binary,project:worker.project},this.sourceConfiguration(),settings,catalogs);
  }
  private async workerSettings(worker:Worker) {
    if(worker.session!==null)this.withArchive(worker,archive=>archive.assertReadable(worker.session!));
    const connection=this.connections.get(worker.id);
    const file=this.file(worker),settings=connection?.runtime.session?await connection.workbench.composer(connection.runtime.session):
      await composerSettings(file,worker.session??'',file.read().revision,undefined,undefined,this.workbench.sharedResources);
    return worker.defaultsSyncSession===undefined?settings:{...settings,pendingReopen:false,
      update:settings.update.status==='failed'?settings.update:{revision:settings.revision,status:'failed' as const,message:defaultsSyncMessage}};
  }
  snapshot():Promise<MissionSnapshot> {
    return this.readSnapshot();
  }
  sidebar():MissionSidebar {
    return sidebar(this.root,this.store.workers(),this.connections);
  }
  private boardData() {
    const data=this.store.read();
    for(const report of data.reports)for(const artifact of report.artifacts)delete artifact.indexTerms;
    return data;
  }
  private async readSnapshot():Promise<MissionSnapshot> {
    const data=this.boardData(),revision=this.store.revision,events=this.store.events(Math.max(0,revision-100)),graph=this.graphProjection(data,revision);
    const states=new Map([...this.connections].map(([id,connection])=>[id,connection.runtime.overview()]));
    for(const attempt of data.attempts){const current=states.get(attempt.worker);
      if(attempt.ended===null&&current?.session===attempt.session)attempt.usage=this.connections.get(attempt.worker)!.archive.usages(attempt.session).filter(row=>!attempt.baselineAudits.includes(row.audit_id));}
    // Capture all inputs before awaiting: a long native restore must not hold board reads.
    const workers=Promise.all(data.workers.map(async worker=>{
      const state=states.get(worker.id),runtime=this.connections.get(worker.id)?.runtime;
      const sessionStates=workerStates(this.root,worker,this.connections.get(worker.id)?.archive),unavailable=worker.session!==null&&['deleting','deleted'].includes(sessionStates[worker.session]);
      return {...worker,sessionStates,connected:state?.connected??false,ready:state?.ready??false,
        recovery:state?.recovery,recoveryRequired:needsRecovery(runtime),
        capacity:state?.session===worker.session?state?.capacity:undefined,
        activity:state?.ready?(state.recovery?'Recovery required':'Ready for input'):state?.activity??'Not connected',activityTime:state?.activityTime??null,
        settings:unavailable||(runtime?.session&&!runtime.hasConfiguration)?null:await this.workerSettings(worker)};
    }));
    const file=this.sourceConfiguration();
    const defaults=composerSettings(file,'',file.read().revision,undefined,undefined,this.workbench.sharedResources);
    return {...data,workers:await workers,revision,events,graph,sourceProject:this.workbench.runtime.project,
      controlCommand:[process.execPath,controlCli],defaults:await defaults};
  }
  wait(after:number,mission:string|undefined,timeout:number,signal:AbortSignal) {
    const read=()=>this.store.events(after,mission);
    const events=read();
    if(events.length)return Promise.resolve({events,cursor:events.at(-1)!.sequence});
    return new Promise<{events:ReturnType<typeof read>;cursor:number}>(resolve=>{
      const finish=()=>{clearTimeout(timer);this.waiters.delete(wake);signal.removeEventListener('abort',finish);const events=read();resolve({events,cursor:events.at(-1)?.sequence??this.store.revision});};
      const wake=()=>{if(read().length||this.closing)finish();};
      const timer=setTimeout(finish,timeout*1000);
      this.waiters.add(wake);signal.addEventListener('abort',finish,{once:true});
      if(signal.aborted)finish();else wake();
    });
  }
  async inspect(id:string,session?:string,cursor?:ConversationCursor|null) {
    const worker=this.worker(id),runtime=this.connections.get(id)?.runtime;
    const selected=session??worker.session;
    if(selected===null) return {worker:id,session:null,connected:false,ready:false,messages:[],requests:[],usage:[]};
    if(!worker.sessions.includes(selected))throw new BadRequest('This Session does not belong to the selected worker.');
    this.withArchive(worker,archive=>archive.assertReadable(selected));
    if(runtime?.session===selected)return cursor===undefined?{worker:id,...runtime.state()}:
      {worker:id,session:selected,...runtime.conversation(cursor)};
    if(cursor!==undefined) {
      const view=await this.history(worker).view(selected,worker.config),epoch='history:'+selected+':'+view.version;
      const start=cursor?.id===epoch?cursor.after:0,total=view.messages.length;
      if(start>total)throw new BadRequest('Conversation cursor extends beyond the saved history.');
      return {worker:id,session:selected,messages:view.messages.slice(start),conversation:{id:epoch,start,stable:total,total}};
    }
    const messages=await this.history(worker).read(selected,worker.config);
    return this.readArchive(id,selected,archive=>({worker:id,session:selected,connected:false,ready:false,messages,
      requests:archive.requests(selected),usage:archive.usages(selected)}));
  }
  async inspectSummary(id:string,session?:string) {
    const selected=session??this.worker(id).session;
    if(!selected)throw new Conflict('This worker has no Session to inspect.');
    const {terminals}=await this.terminals(id,selected,{after:0,metadataOnly:true});
    const runtime=this.connections.get(id)?.runtime,connected=runtime?.session===selected&&runtime.acceptingCommands;
    return this.readArchive(id,selected,archive=>{
      const usage=archive.usages(selected);
      return {worker:id,session:selected,connected,ready:connected&&runtime.ready,
        requests:archive.requests(selected).length,usage:{records:usage.length,
          input_tokens:usage.reduce((sum,row)=>sum+row.input_tokens,0),output_tokens:usage.reduce((sum,row)=>sum+row.output_tokens,0)},
        terminalCount:terminals.length,terminals:terminals.slice(0,8).map(({id,program,pid,state,source,observedAt,exitCode,bytes,truncated})=>
          ({id,program,pid,state,source,observedAt,exitCode,bytes,truncated}))};
    });
  }
  async artifact(reportId:string,index:number) {
    return retainedArtifact(reportArtifact(this.store.read(),reportId,index));
  }
  async media(id:string,session:string,source:string) {
    const worker=this.worker(id);
    if(!worker.sessions.includes(session))throw new BadRequest('This Session does not belong to the selected worker.');
    this.withArchive(worker,archive=>archive.assertReadable(session));
    return this.workbench.mediaFiles.read(this.workbench.runtime.binary,worker.project,worker.config,session,source);
  }
  sendAttachment(id:string,session:string,message:string,attachment:Attachment) {
    return this.queue(async()=>{
      const worker=this.worker(id);
      if(!worker.commander)throw new Conflict('Send child Session instructions through the main conversation.');
      if(worker.session!==session)throw new Conflict('The main Session changed. Refresh before sending the attachment.');
      if(worker.defaultsSyncSession!==undefined)throw new Conflict(defaultsSyncMessage);
      if(!message.trim()||nativeCommand(message))throw new BadRequest('Send attachments with a task message.');
      if(!this.connections.get(id)?.runtime.active)await this.open(worker);
      if(attachment.kind==='image'){
        const settings=await this.workerSettings(worker);
        // Queued configuration applies before the next message. Reopen-only edits do not.
        const {route}=(settings.queued?settings:settings.applied??settings).vision;
        if(route==='disabled'||route==='unavailable')throw new Conflict('Enable image input for the next message before sending this attachment.');
      }
      const directory=join(this.root,'uploads');await mkdir(directory,{recursive:true,mode:0o700});
      const path=join(directory,randomUUID()+extname(attachment.name));await copyFile(attachment.path,path,constants.COPYFILE_EXCL);await chmod(path,0o600);
      try {
        const result=this.addMessage(id,message,'operator',{operatorSession:session,attachment:{...attachment,path}});this.schedule();return result;
      } catch(error){await rm(path);throw error;}
    });
  }
  outputScope(id:string,session:string) {
    return this.readArchive(id,session,(_,worker)=>operatorScope(worker.project,session));
  }
  capabilityTarget(id:string,session:string) {
    return this.readArchive(id,session,(_,worker)=>{
      const runtime=this.connections.get(id)?.runtime;
      const target={binary:this.workbench.runtime.binary,project:worker.project,session};
      if(runtime?.session===session&&runtime.active)return {...target,config:runtime.capabilityConfig};
      const {file,archived}=this.savedConfiguration(worker,session);
      if(!archived)throw new Conflict('No saved configuration is available for this Session.');
      const {path,revision}=file.read();
      return {...target,config:path,revision};
    });
  }
  private commandOutput(id:string,session:string){
    const worker=this.readArchive(id,session,(_,worker)=>worker);
    let output=this.outputs.get(id);
    if(!output){output=new CommandOutput(worker.project);this.outputs.set(id,output);}
    return output;
  }
  async terminals(id:string,session:string,selection:TerminalSelection) {
    const report=await this.commandOutput(id,session).terminals(session,selection,()=>this.connections.get(id)?.runtime);
    this.readArchive(id,session,()=>{});
    return report;
  }
  async commandHistory(id:string,session:string) {
    const report=await this.commandOutput(id,session).history(this.workbench.runtime,session,false);
    this.readArchive(id,session,()=>{});
    return report;
  }
  async output(id:string,session:string,call:string,child:number|null,list:boolean,preview=false) {
    const value=await this.commandOutput(id,session).read(session,call,child,list,preview?this.workbench.runtime:undefined);
    this.readArchive(id,session,()=>{});
    return value;
  }
  memory(id:string,scope:MemoryScope='agent',path='core.md') {
    const worker=this.worker(id);
    return {...configuredMemory(worker.project,this.file(worker).info().path).read(scope,worker.id,'agent',path),
      identity:scope==='project'?'project':'agent:'+worker.id,writable:false};
  }
  guidance(id:string,document?:string) {
    const file=this.file(this.worker(id)),files=new GuidanceFiles(file.info().path,this.workbench.runtime.binary,file.origin);
    return document?files.read(document):files.list();
  }
  operatingGuide(id:string) {
    const worker=this.worker(id),connection=this.connections.get(id);
    if(connection?.runtime.session)return connection.workbench.operatingGuide(connection.runtime.session);
    // A disconnected identity has source files, but no observed running binding.
    return {text:agentContext({id:worker.id,session:null,source:{kind:'local',manifest_path:worker.definition},
      research:null,memory:null},this.workbench.runtime.binary,worker.project,this.file(worker).info().path,
    worker.commander?'commander':'worker')};
  }
  command(raw:unknown,checkCaller?:()=>void) {
    const input=object(raw),id=text(input.operation_id,'an operation ID'),action=text(input.action,'a command action');
    return this.queue(async()=>{
      const prior=this.store.begin(id,JSON.stringify(input));
      if(prior.reused)return prior.result;
      try {
        const result=await this.perform(action,input,checkCaller);
        this.store.finish(id,result);this.schedule();return result;
      } catch(error) {this.store.fail(id,errorMessage(error));throw error;}
    });
  }

  manageSession(workerId:string,input:SessionLifecycleInput) {
    return this.queue(()=>this.changeSession(this.worker(workerId),input));
  }

  releaseForReset(files:ProjectFiles) {
    return this.queue(async()=>{
      const {missions,workers}=this.store.read();
      if(missions.some(mission=>mission.state==='active'))throw new Conflict('Pause active missions in Command Map before resetting the Project.');
      for(const worker of workers) {
        const connection=this.connections.get(worker.id);
        if(connection)await connection.workbench.closeIdle('switch');
        const control=files.control(join(this.root,'workers',identifier(worker.id),'project'));
        files.lockRuntime(control);
        files.lockWriter(control);
      }
    });
  }

  private assertIdleWorker(worker:Worker) {
    const data=this.store.read();
    if(data.attempts.some(attempt=>attempt.worker===worker.id&&(!terminal.has(attempt.state)||attempt.ended===null))||
      data.items.some(item=>(item.worker===worker.id||item.eligibleWorkers?.includes(worker.id))&&item.dispatched&&!terminal.has(item.state))||
      data.inbox.some(message=>message.worker===worker.id&&pendingMessage(message))) {
      throw new Conflict('This identity still has queued, unfinished or unconfirmed work. Resolve it before reclaiming its Sessions.');
    }
  }

  private async releaseWorker(worker:Worker) {
    const connection=this.connections.get(worker.id);
    if(connection) {
      await connection.workbench.closeIdle();
      connection.workbench.events.close();
      connection.archive.close();
      this.connections.delete(worker.id);
    }
    this.histories.delete(worker.id);this.outputs.delete(worker.id);
    for(const session of worker.sessions)this.ledgers.delete(JSON.stringify([worker.id,session]));
  }

  private async changeSession(worker:Worker,input:SessionLifecycleInput,reason?:string) {
    const {id,action}=input;
    if(!worker.sessions.includes(id))throw new BadRequest('This Session does not belong to the selected worker.');
    const pending=action==='archive'&&worker.pendingArchive?.session===id;
    if(pending) {
      if(!this.canArchiveReviewed(worker,this.store.read()))throw new Conflict('The reviewed Session still owns active work, pending input or recovery.');
    } else if(action!=='restore') {
      const data=this.store.read();
      if(data.missions.some(mission=>mission.state!=='completed'&&(mission.commander===worker.id||
        data.items.some(item=>item.mission===mission.id&&(item.worker===worker.id||item.eligibleWorkers?.includes(worker.id)))))) {
        throw new Conflict('This identity belongs to an unfinished mission. Complete the mission before archiving or deleting its Sessions.');
      }
      this.assertIdleWorker(worker);
    }
    let connection=this.connections.get(worker.id),temporary=false;
    if(!connection) {
      const project=await realpath(join(this.root,'workers',identifier(worker.id),'project'));
      if(project!==worker.project)throw new Conflict('The worker Project no longer matches its recorded owner.');
      const archive=new Archive(join(this.root,'workers',worker.id,'display','display.sqlite3'));
      const workbench=new Workbench(this.workbench.runtime.binary,project,worker.config,archive,this.workbench.demo,undefined,this.history(worker),
        this.workbench.sharedResources,worker.commander?'commander':'worker',this.workbench.resourceArchive);
      connection={workbench,runtime:workbench.runtime,archive};temporary=true;
    }
    try {
      if(temporary)await connection.runtime.discover();
      const result=await connection.workbench.manageSession(input,action==='delete'?(files,pending)=>this.prepareAttemptRemoval(worker,id,files,pending):undefined);
      if(action==='delete'){this.history(worker).forget(id);this.outputs.delete(worker.id);this.ledgers.delete(JSON.stringify([worker.id,id]));}
      this.update('session.'+result.status,'Session '+id+' '+result.status+(reason?': '+reason:''),{worker:worker.id},data=>{
        const current=member(data.workers,worker.id,'worker');
        if(action!=='restore'&&current.pendingArchive?.session===id)delete current.pendingArchive;
        if(action!=='restore'&&current.session===id)current.session=null;
        if(action==='restore'&&current.session===null&&current.sessions.at(-1)===id)current.session=id;
        if(action==='delete'&&current.defaultsSyncSession===id)delete current.defaultsSyncSession;
      });
      if(!temporary&&action!=='restore'&&!connection.runtime.active)await this.releaseWorker(worker);
      return result;
    } finally {if(temporary){await connection.runtime.close();connection.workbench.events.close();connection.archive.close();}}
  }

  private prepareAttemptRemoval(worker:Worker,session:string,files:ProjectFiles,pending:boolean) {
    const attempts=this.store.read().attempts.filter(attempt=>attempt.worker===worker.id&&attempt.session===session);
    const directory=join(this.root,'workers',identifier(worker.id),'attempt-configurations');
    const names=new Set<string>();
    for(const attempt of attempts)for(const path of [...attempt.configurations.map(config=>config.path),...(attempt.configPath?[attempt.configPath]:[])]) {
      const name=basename(path);
      if(path!==join(directory,name)||!name.startsWith(attempt.id+'-')||!/^.+-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.toml$/.test(name)) {
        throw new BadRequest('An attempt configuration path does not belong to this worker. Nothing was deleted.');
      }
      names.add(name);
    }
    let parent:number|undefined;
    if(names.size) {
      parent=files.directory(directory);
      for(const name of [...names])try {files.entry(parent,name,constants.O_RDONLY);}
      catch(error){if(pending&&hasCode(error,'ENOENT'))names.delete(name);else throw error;}
    }
    return ()=>{
      if(parent!==undefined){for(const name of names)unlinkChild(parent,name);fsyncSync(parent);}
      this.update('session.projections.removed','Removed Session configuration and usage projections',{worker:worker.id},data=>{
        for(const attempt of data.attempts)if(attempt.worker===worker.id&&attempt.session===session) {
          attempt.configPath=null;attempt.configurations=[];attempt.baselineAudits=[];attempt.usage=[];
        }
      });
    };
  }
  private async createWorker(input:Record<string,unknown>,commander=false) {
    const id=identifier(input.id);
    if(!commander&&input.actor!=='commander')throw new Conflict('Ask the main Session to design and create child Sessions.');
    const persona=optionalText(input.persona,'persona text'),methods=optionalText(input.methods,'method text');
    if(input.actor!==undefined&&!input.definition&&(!persona||!methods))throw new BadRequest('Design the child persona and working methods before creating its Session. Supply persona and methods, or an existing Agent definition.');
    if(id==='commander'&&!commander)throw new BadRequest('The commander identity is created when starting a mission.');
    if(this.store.read().workers.some(worker=>worker.id===id))throw new Conflict('This worker identity already exists.');
    await mkdir(join(this.root,'workers'),{recursive:true,mode:0o700});
    const worker=await provision(this.root,this.workbench.runtime.binary,
      optionalText(input.config,'a configuration path')??this.sourceConfiguration().info().path,{id,name:text(input.name,'a worker name'),
        purpose:text(input.purpose,'a worker purpose'),commander,persona,
        methods,definition:optionalText(input.definition,'an Agent manifest'),rsi:boolean(input.rsi)});
    await writeContext(worker,this.origin,this.workbench.runtime.project);
    this.update('worker.created','Created '+worker.name,{worker:id},data=>data.workers.push(worker));
    if(input.selection!==undefined)await this.configure(worker,object(input.selection),true);
    return worker;
  }
  private async open(worker:Worker,newSession=false,mode?:ContextMode) {
    if(worker.session!==null)this.withArchive(worker,archive=>archive.assertReadable(worker.session!));
    let connection=this.connections.get(worker.id);
    if(worker.defaultsSyncSession!==undefined&&(newSession||!connection?.runtime.active||connection.runtime.session!==worker.session)) {
      throw new Conflict(defaultsSyncMessage);
    }
    const isolation=newSession||!worker.session?(restricted(mode)?mode:undefined):sessionScope(worker)?.isolation;
    if(connection&&connection.runtime.commandMap?.isolation!==isolation) {
      // The native isolation flag belongs to the CLI launcher.
      await this.releaseWorker(worker);
      connection=undefined;
    } else if(connection&&newSession)await connection.workbench.closeIdle('switch');
    if(!connection) {
      await writeContext(worker,this.origin,this.workbench.runtime.project);
      const archive=new Archive(join(this.root,'workers',worker.id,'display','display.sqlite3'));
      const workbench=new Workbench(this.workbench.runtime.binary,worker.project,worker.config,archive,this.workbench.demo,()=>this.observed(worker.id),this.history(worker),
        this.workbench.sharedResources,worker.commander?'commander':'worker',this.workbench.resourceArchive,{port:new URL(this.origin).port,isolation});
      const runtime=workbench.runtime;
      connection={workbench,runtime,archive};this.connections.set(worker.id,connection);
      try {await runtime.discover();}
      catch(error){this.connections.delete(worker.id);archive.close();throw error;}
    }
    await connection.workbench.switch(newSession?null:worker.session);
    if(connection.runtime.agentId!==worker.id||connection.runtime.effectiveScope!=='agent')throw new Conflict('The native Session does not match this worker identity and memory scope.');
    return connection;
  }
  private async openTask(worker:Worker,item:WorkItem) {
    const rotate=rotateForTask(worker,item,this.store.read());
    const connection=this.connections.get(worker.id);
    if(!rotate&&connection?.runtime.active&&connection.runtime.session===worker.session)return connection;
    return this.open(worker,rotate,item.context_mode);
  }
  private history(worker:Worker) {
    let history=this.histories.get(worker.id);
    if(!history){history=new HistoryCache(this.workbench.runtime.binary,worker.project,(read,write)=>this.withArchive(worker,read,write));this.histories.set(worker.id,history);}
    return history;
  }
  private modelContext(worker:Worker) {
    return {binary:this.workbench.runtime.binary,source:this.workbench.runtime.project,
      project:worker.project,resources:this.sourceConfiguration(),file:this.file(worker)};
  }
  private async modelCommand(action:string,input:Record<string,unknown>,checkCaller?:()=>void) {
    const worker=this.managedChild(input.worker,input.actor);
    if(input.native_session===undefined)throw new Conflict('Use a native model tool in the current commander turn.');
    const applying=action==='model.apply';
    if(applying) {
      checkCaller?.();
      const data=this.store.read(),reason=this.workerReason(worker.id,data);
      if(reason)throw new Conflict(reason);
      if(this.pendingWakes(data).some(m=>m.worker===worker.id))throw new Conflict('Wait for this graph wake to settle before changing the model.');
    }
    const settings=await this.workerSettings(worker);
    const {result,choice,route}=await selectModels(this.modelContext(worker),settings,action,input);
    if(!applying)return result;
    if(choice.blockers.length)throw new Conflict('Cannot apply '+choice.provider+'/'+choice.model+': '+choice.blockers.join(', ')+'. Use model_recommend for alternatives.');
    // A disconnected caller may leave a slow catalog lookup behind. Once the
    // configuration step starts, finish its readback and record the outcome.
    checkCaller?.();
    const {revision,resourcesRevision}=settings;
    let actual=await this.configure(worker,{revision,resourcesRevision,provider:choice.provider,model:choice.model,effort:choice.effort},false,route);
    if(!this.connections.get(worker.id)?.runtime.active) {
      await this.open(worker);
      actual=await this.settings(worker.id);
    }
    const current=currentModel(actual,parseConfig(this.connections.get(worker.id)!.runtime.appliedConfiguration.bytes));
    if(!matchesChoice(current,choice))
      throw new Conflict('The requested model and route were not confirmed. '+actual.update.message);
    return {...result,status:'applied',current,revision:actual.revision,resourcesRevision:actual.resourcesRevision};
  }
  private async checkPublicationModels(items:WorkItem[]) {
    for(const item of items) {
      if(!item.input_modality&&!item.min_context)continue;
      for(const id of item.eligibleWorkers??[item.worker!]) {
        const worker=this.worker(id);
        await checkTaskModel(this.modelContext(worker),await this.workerSettings(worker),item);
      }
    }
  }
  private async checkExecution(worker:Worker,connection:Connection,item:WorkItem) {
    const {runtime}=connection;
    try {
      if(item.inputPins)await verifyPins(item.inputPins);
      await checkTaskModel(this.modelContext(worker),await this.workerSettings(worker),item,
      {path:runtime.capabilityConfig,bytes:runtime.appliedConfiguration.bytes});}
    catch(cause){throw new AssignmentBlocked('Task was not sent. '+errorMessage(cause),{cause});}
  }
  private async configure(worker:Worker,selection:Record<string,unknown>,initial=false,taskVision?:TaskVision) {
    const current=await this.settings(worker.id),file=this.file(worker);
    if(worker.defaultsSyncSession!==undefined&&worker.defaultsSyncSession!==current.session) {
      throw new Conflict('Restore the Session awaiting worker defaults synchronization before retrying worker.configure.');
    }
    const edit=composerEdit(initial?{...selection,revision:selection.revision??current.revision,resourcesRevision:selection.resourcesRevision??current.resourcesRevision}:selection);
    if(taskVision&&edit.role===undefined)edit.taskVision=taskVision;
    const connection=this.connections.get(worker.id);
    const previousRevision=file.read().revision,alreadyPending=worker.defaultsSyncSession!==undefined;
    let marked=false;
    const clearPending=()=>{if(this.worker(worker.id).defaultsSyncSession!==undefined)this.update('worker.defaults_synchronized','Synchronized worker defaults',{worker:worker.id},data=>{
      delete member(data.workers,worker.id,'worker').defaultsSyncSession;
    });};
    const beforeSave=()=>{if(file.info().path!==worker.config) {
      this.update('worker.defaults_pending','Session configuration requires worker defaults synchronization',{worker:worker.id},data=>{
        member(data.workers,worker.id,'worker').defaultsSyncSession=current.session;
      });marked=true;
    }};
    const syncDefaults=async(expectedRevision?:string)=>{if(file.info().path!==worker.config) {
      const defaults=new ConfigurationFile(worker.config,this.workbench.runtime.binary,worker.project),previous=defaults.read();
      const source=file.read();
      if(expectedRevision!==undefined&&source.revision!==expectedRevision)throw new Conflict('Session settings changed before worker defaults could be synchronized.');
      let text=source.text;
      if(file.origin!==defaults.origin){const config=parseConfig(Buffer.from(text));rebasePaths(config,file.origin);text=stringify(config);}
      await defaults.save(text,previous.revision,()=>{
        if(file.read().revision!==source.revision)throw new Conflict('Session settings changed before worker defaults could be synchronized.');
      });
    }clearPending();};
    if(alreadyPending&&connection&&needsRecovery(connection.runtime)) {
      if(edit.revision!==current.revision||edit.resourcesRevision!==current.resourcesRevision)throw new Conflict('Settings changed. Read worker.settings before repairing defaults.');
      let sameSelection:boolean;
      if(edit.role==='vision') {
        const config=parseConfig(Buffer.from(file.read().text)),profile=configTable(configTable(config.agent_profiles)[String(config.active_agent_profile)]);
        const dedicated=typeof profile.vision==='string'?providerSelection(config,configTable(configTable(config.providers)[profile.vision])):null;
        sameSelection=edit.mode===current.vision.mode&&edit.provider===current.vision.provider&&
          (edit.provider===null||((edit.model===undefined||edit.model===dedicated!.model)&&(edit.effort===undefined||edit.effort===dedicated!.effort)));
      } else if(edit.role==='hosted_image')sameSelection=edit.model===current.media?.hosted_image.model;
      else if(edit.role==='image'||edit.role==='speech'||edit.role==='transcription') {
        const selected=current.media?.[edit.role];sameSelection=!!selected&&edit.provider===selected.provider&&
          (edit.model===undefined||edit.model===selected.model)&&(edit.capability_mapping===undefined||edit.capability_mapping===selected.capability_mapping);
      } else sameSelection=edit.provider===current.provider&&edit.model===current.current.model&&edit.effort===current.current.effort;
      if(!sameSelection)throw new Conflict('A stopped or cancelled Turn can only repair worker defaults for the exact saved selection. No Session settings were changed.');
      await connection.workbench.synchronizeWorkerDefaults(current.session,current.revision,()=>syncDefaults(current.revision));
      return this.settings(worker.id);
    }
    try {
      if(connection?.runtime.session) {
        await connection.workbench.composer(current.session,edit,syncDefaults,beforeSave);
        if(this.worker(worker.id).defaultsSyncSession!==undefined)await syncDefaults();
      } else {
        await composerSettings(file,current.session,current.revision,edit,{binary:this.workbench.runtime.binary,project:worker.project},this.workbench.sharedResources,beforeSave);
        await syncDefaults();
      }
    } catch(error) {
      if(marked&&!alreadyPending&&file.read().revision===previousRevision)clearPending();
      throw error;
    }
    if(file.read().revision!==previousRevision)
      this.update('worker.configured','Saved configuration for '+worker.name,{worker:worker.id},()=>{});
    return this.settings(worker.id);
  }
  private addMessage(worker:string,message:string|((id:string)=>string),kind:InboxMessage['kind'],
    details:Pick<InboxMessage,'graph'|'attachment'|'continuation'|'task_selection'|'operatorSession'>={}) {
    const id=randomUUID();
    const content=typeof message==='string'?message:message(id);
    this.update('message.queued',kind==='host'?'Queued coordinator event':'Queued a message',{worker},data=>{
      data.inbox.push({id,worker,text:content,kind,state:'queued',created:now(),...details});
    });
    return {id,state:'queued'};
  }
  private notifyCommander(item:WorkItem,message:string) {
    const mission=member(this.store.read().missions,item.mission,'mission');
    if(mission.state!=='active')return;
    this.addMessage(mission.commander,
      '[Echidna host event; not a new operator instruction]\nMission: '+mission.id+'\nTask: '+item.id+'\n'+message+'\nRead the current board, then continue coordination.','host');
    // On disconnect the child will never become ready to wake the inbox.
    this.schedule();
  }
  private observed(id:string) {
    if(this.closing)return;
    const connection=this.connections.get(id);if(!connection)return;
    const runtime=connection.runtime,boundary=JSON.stringify([runtime.session,runtime.active,runtime.ready,runtime.activeProcesses,runtime.lastTurn,runtime.recovery]);
    if(connection.observed===boundary){this.workbench.events.changed();return;}
    connection.observed=boundary;
    const data=this.store.read(),worker=member(data.workers,id,'worker');
    if(runtime.session&&worker.session!==runtime.session) {
      this.update('session.bound','Bound Session '+runtime.session,{worker:id},next=>{
        const selected=member(next.workers,id,'worker');selected.session=runtime.session;
        if(!selected.sessions.includes(runtime.session!))selected.sessions.push(runtime.session!);
        const mission=next.missions.find(m=>m.state!=='completed'&&!m.pendingStart);
        if(mission)(selected.sessionScopes??={})[runtime.session!]??={mission:mission.id,isolation:runtime.commandMap?.isolation};
        const attempt=next.attempts.findLast(a=>a.worker===id&&a.state==='running');
        if(attempt)attempt.session=runtime.session;
      });
    }
    if(connection.claimWake&&((runtime.ready&&runtime.lastTurn!==null)||!runtime.active)) {
      const message=member(this.store.read().inbox,connection.claimWake.message,'message');
      delete connection.claimWake;
      this.endWake(message,'No task_claim receipt. The child ended or disconnected before claiming its graph task. Text announcing a call does not grant an attempt. Inspect its Session, then publish explicitly.');
    }
    const attempt=this.store.read().attempts.findLast(a=>a.worker===id&&live(a));
    if(attempt&&attempt.state!=='unknown'&&attempt.session&&attempt.inputStarted&&attempt.ended===null) {
      let state:WorkState|undefined;
      if(runtime.ready&&runtime.lastTurn==='completed')state=attempt.report?'review':'awaiting_report';
      else if(runtime.ready&&runtime.lastTurn==='cancelled')state='cancelled';
      else if(runtime.ready&&runtime.lastTurn==='stopped')state='failed';
      else if(!runtime.active)state='unknown';
      if(state) {
        const usage=runtime.state().usage.filter(row=>!attempt.baselineAudits.includes(row.audit_id));
        this.update('attempt.'+state,'Execution '+state,{worker:id,item:attempt.item,mission:member(data.items,attempt.item,'task').mission,
          changes:state==='failed'||state==='unknown'?[{kind:state,item:attempt.item}]:undefined},next=>{
          const row=member(next.attempts,attempt.id,'attempt');row.state=state;row.usage=usage;row.ended=now();
          if(runtime.turnCost)(row.turns??=[]).push(runtime.turnCost);
          // The next CLI input clears its turn-local result, even on an in-scope continuation.
          if(row.checkpoint&&!row.checkpoint.receipt)row.checkpoint.receipt=this.receipt(row);
          if(state==='unknown')row.error='CLI disconnected without a confirmed turn boundary.';
          member(next.items,row.item,'task').state=state;
          if(state==='review')queueReview(next,row);
          if(state==='awaiting_report') {
            for(const message of next.inbox) {
              const target=message.continuation;
              if(message.state==='queued'&&target?.attempt===row.id&&target.ended===null&&target.turn===row.configurations.length)target.ended=row.ended;
            }
            queueMissingReport(next,row);
          }
        });
        if(state!=='review'&&state!=='awaiting_report')this.notifyCommander(member(this.store.read().items,attempt.item,'task'),'Execution is '+state+'.');
      }
    }
    this.workbench.events.changed();
    if(runtime.ready||(!runtime.active&&worker.commander&&data.missions.some(m=>m.pendingStart?.requested)))this.schedule();
  }
  private schedule() {
    if(this.closing)return;
    this.scheduleRequested=true;
    if(this.scheduled)return;
    this.scheduled=true;
    queueMicrotask(()=>{void this.queue(async()=>{
      try {
        do{this.scheduleRequested=false;await this.pump();this.checkpoints();}while(this.scheduleRequested&&!this.closing);
      } finally {
        // Release before the queue advances so the next wake cannot join a finished pump.
        this.scheduled=false;
      }
    }).catch(error=>{
      if(!this.closing)this.update('scheduler.error',errorMessage(error),{},()=>{});
    });});
  }
  private receipt(attempt:Attempt) {
    const runtime=this.connections.get(attempt.worker)?.runtime;
    const result=runtime?.lastToolResult;
    // A claim establishes ownership. It says nothing about the assigned check.
    if(runtime?.session===attempt.session&&result&&result.name!=='task_claim'&&result.time>=attempt.started)return result;
  }
  private checkpoints() {
    clearTimeout(this.checkpointTimer);
    if(this.closing)return;
    const data=this.store.read();
    let earliest=Infinity;
    for(const attempt of data.attempts) {
      const point=attempt.checkpoint;
      if(!point||point.notified||point.receipt||attempt.state!=='running'||!attempt.inputStarted)continue;
      const item=member(data.items,attempt.item,'task'),mission=member(data.missions,item.mission,'mission');
      if(mission.state!=='active'||item.blocker)continue;
      const due=Date.parse(point.due);
      if(due>Date.now()){earliest=Math.min(earliest,due);continue;}
      const receipt=this.receipt(attempt),time=now();
      this.update(receipt?'checkpoint.observed':'checkpoint.due',receipt?'Tool result recorded':'Checkpoint reached without a recorded tool result',
        {mission:item.mission,item:item.id,worker:attempt.worker},next=>{
          const checkpoint=member(next.attempts,attempt.id,'attempt').checkpoint!;
          if(receipt){checkpoint.receipt=receipt;return;}
          checkpoint.notified=time;
          const view=this.connections.get(attempt.worker)?.runtime.overview();
          next.inbox.push({id:randomUUID(),worker:mission.commander,kind:'host',state:'queued',created:time,checkpoint:attempt.id,
            text:'[Echidna host event; not a new operator instruction]\n'+JSON.stringify({
              item:item.id,title:item.title,attempt:attempt.id,worker:attempt.worker,due:point.due,activity:view?.activity,time:view?.activityTime,
              instruction:'No recorded work result at the requested checkpoint. Inspect the active Session. A quiet tool may still be running. Do not replay it.'})});
        });
      if(!receipt)this.scheduleRequested=true;
    }
    if(Number.isFinite(earliest))this.checkpointTimer=setTimeout(()=>this.schedule(),Math.max(0,earliest-Date.now())).unref();
  }
  graph(mission?:string) {
    const data=this.boardData();
    if(mission!==undefined)member(data.missions,mission,'mission');
    const items=data.items.filter(item=>mission===undefined||item.mission===mission);
    const attempts=items.flatMap(item=>{const latest=data.attempts.findLast(attempt=>attempt.item===item.id);return latest?[latest]:[];});
    return {...this.graphProjection(data,this.store.revision,mission),
      missions:data.missions.filter(row=>mission===undefined||row.id===mission),items,
      claims:attempts.map(({id,item,worker,session,state,report,error,ended,checkpoint,sources})=>({id,item,worker,session,state,report,error,ended,checkpoint,sources})),
      reports:data.reports.filter(report=>attempts.some(attempt=>attempt.id===report.attempt))};
  }
  private graphProjection(data:MissionData,revision:number,mission?:string):TaskGraph {
    const items=data.items.filter(item=>mission===undefined||item.mission===mission);
    const pool=new Set(items.flatMap(item=>item.eligibleWorkers??[])),points=decisionPoints(data);
    const wakes=this.pendingWakes(data),selecting=new Map<string,string>();
    for(const wake of wakes) {
      const connection=this.connections.get(wake.worker);
      if(connection?.claimWake?.message===wake.id&&connection.claimWake.session===connection.runtime.session&&connection.runtime.selectingContext)
        selecting.set(wake.graph!.item,wake.worker);
    }
    return {revision,paths:verificationPaths(data,mission),tasks:items.map(item=>{
      let reason=this.taskReason(item,data)??this.reservedReason(item,data,wakes);
      if(reason===null) {
        const candidates=item.eligibleWorkers??(item.worker?[item.worker]:[]);
        if(!candidates.some(id=>this.available(id,item,data))) {
          reason=candidates.some(id=>this.keepsProcess(id,item,data))?'Waiting for an idle Session. A live terminal must stay with its owner.':
            'Waiting for an eligible child to become available.';
        }
      }
      const waiting=item.state==='queued'&&waitingDecision(data,item,item.dispatched?item.decisions?.at(-1):undefined);
      const active=item.state==='running'&&data.attempts.findLast(a=>a.item===item.id);
      return {item:item.id,ready:reason===null,reason,dependencies:item.dependencies.filter(id=>member(data.items,id,'dependency').state!=='accepted'),
        selectingWorker:selecting.get(item.id),
        ...(waiting?{waitingDecision:waiting}:{}),...(points.has(item.id)?{needsPlan:true}:{}),
        ...(item.state==='review'?{impact:reviewImpact(data,item)}:{}),
        ...(active?{receipt:this.receipt(active)}:{})};
    }),workers:[...pool].map(id=>{
      const attempt=data.attempts.findLast(row=>row.worker===id&&live(row));
      const wake=data.inbox.find(row=>row.worker===id&&row.graph&&!row.graph.outcome&&row.state!=='cancelled');
      const runtime=this.connections.get(id)?.runtime;
      return {worker:id,item:attempt?.item??wake?.graph?.item??null,state:attempt?(attempt.state==='running'?'working':attempt.state==='review'?'review':'blocked'):
        wake?'waking':!runtime?.active?'disconnected':this.workerReason(id,data)?'blocked':'idle'};
    })};
  }
  private taskReason(item:WorkItem,data:MissionData):string|null {
    const mission=member(data.missions,item.mission,'mission');
    if(mission.state!=='active')return 'Mission is '+mission.state+'.';
    if(item.state!=='queued')return 'Task is '+item.state+'.';
    if(item.blocker)return item.blocker;
    if(waitingDecision(data,item,item.dispatched?item.decisions?.at(-1):undefined))return 'Waiting for a route decision from accepted exploration reports.';
    if(!item.dispatched)return 'Draft; publish this task to allow claims.';
    if(item.knowledge_refs) {
      const problem=this.knowledge().referenceIssue(item.context_mode??'shared',item.knowledge_refs,item.mission);
      if(problem)return problem;
    }
    if(item.dependencies.some(id=>member(data.items,id,'dependency').state!=='accepted'))return 'Waiting for accepted dependency reports.';
    if(this.running(data,mission.id)>=mission.parallelism)return 'Mission parallelism is full.';
    if(data.attempts.some(a=>live(a)&&member(data.items,a.item,'task').resources.some(x=>item.resources.some(y=>resourceConflict(x,y)))))return 'Waiting for exclusive resources.';
    return null;
  }
  private workerReason(id:string,data:MissionData,claim=false):string|null {
    const worker=member(data.workers,id,'worker');
    if(worker.defaultsSyncSession!==undefined)return defaultsSyncMessage;
    if(worker.pendingArchive&&worker.pendingArchive.session===worker.session)
      return worker.pendingArchive.error??'Waiting for the owning child to settle its Session before archival.';
    if(data.attempts.some(a=>a.worker===id&&live(a)))return 'Resolve or review the child’s current attempt.';
    const runtime=this.connections.get(id)?.runtime;
    if(needsRecovery(runtime))return 'The child requires explicit recovery.';
    if(!claim&&runtime?.active&&!runtime.ready)return 'The child is working.';
    return null;
  }
  private pendingWakes(data:MissionData) {
    return data.inbox.filter(message=>message.graph&&!message.graph.outcome&&message.state!=='cancelled');
  }
  private running(data:MissionData,mission:string) {
    return data.attempts.filter(a=>executing(a)&&member(data.items,a.item,'task').mission===mission).length;
  }
  private full(data:MissionData,id:string,wakes=this.pendingWakes(data)) {
    return this.running(data,id)+wakes.filter(message=>message.graph!.mission===id).length>=member(data.missions,id,'mission').parallelism;
  }
  private reservedReason(item:WorkItem,data:MissionData,wakes=this.pendingWakes(data)):string|null {
    if(wakes.some(message=>message.graph!.item===item.id))return 'Waiting for the woken child to claim this task.';
    if(this.full(data,item.mission,wakes))return 'Mission parallelism is reserved by graph wake-ups.';
    if(wakes.some(message=>member(data.items,message.graph!.item,'task').resources.some(x=>item.resources.some(y=>resourceConflict(x,y)))))return 'Exclusive resources are reserved by a graph wake-up.';
    return null;
  }
  private endWake(message:InboxMessage,reason:string) {
    // A disconnect can settle the wake before the pending send rejects.
    const current=this.store.read();
    if(member(current.inbox,message.id,'message').graph!.outcome)return;
    const item=member(current.items,message.graph!.item,'task');
    this.update('graph.unclaimed',reason,{mission:item.mission,item:item.id,worker:message.worker,changes:[{kind:'blocked',item:item.id,reason:reason.slice(0,240)}]},data=>{
      member(data.inbox,message.id,'message').graph!.outcome='unclaimed';
      const task=member(data.items,item.id,'task');if(task.state==='queued')task.blocker=reason;
    });
    this.notifyCommander(item,reason);
  }
  private deferredReload(row:InboxMessage,data:MissionData) {
    // Reloading just after submission would make the worker busy again
    // while the commander is accepting its report.
    return row.state==='queued'&&row.text.trim()==='/agent reload'&&
      (this.connections.get(row.worker)?.runtime.activeProcesses||
        data.attempts.some(a=>a.worker===row.worker&&a.state==='review'));
  }
  private pendingInput(id:string,data:MissionData) {
    // A queued reload must not block the work that can finish this Session's PTY.
    return data.inbox.some(row=>row.worker===id&&pendingMessage(row)&&!this.deferredReload(row,data));
  }
  private eligible(item:WorkItem,data:MissionData) {
    return !item.eligibleWorkers&&item.worker!==null&&this.taskReason(item,data)===null&&this.reservedReason(item,data)===null&&this.available(item.worker,item,data);
  }
  private keepsProcess(id:string,item:WorkItem,data:MissionData) {
    return this.connections.get(id)?.runtime.activeProcesses&&rotateForTask(member(data.workers,id,'worker'),item,data);
  }
  private available(id:string,item:WorkItem,data:MissionData) {
    return this.workerReason(id,data)===null&&!this.pendingInput(id,data)&&!this.keepsProcess(id,item,data);
  }
  private async archiveReviewedSessions(data:MissionData) {
    for(const worker of data.workers) {
      const pending=worker.pendingArchive;
      if(!pending||pending.error||!this.canArchiveReviewed(worker,data))continue;
      try {await this.changeSession(worker,{action:'archive',id:pending.session});}
      catch(error) {
        const message=errorMessage(error);
        this.update('session.archive_failed',message,{worker:worker.id},next=>{
          member(next.workers,worker.id,'worker').pendingArchive!.error=message;
        });
      }
    }
  }
  private canArchiveReviewed(worker:Worker,data:MissionData) {
    if(worker.session!==worker.pendingArchive!.session)return true;
    const runtime=this.connections.get(worker.id)?.runtime;
    return worker.defaultsSyncSession===undefined&&!needsRecovery(runtime)&&!runtime?.activeProcesses&&
      !(runtime?.active&&(!runtime.ready||runtime.turnInProgress))&&
      !data.attempts.some(a=>a.worker===worker.id&&live(a))&&
      !data.inbox.some(row=>row.worker===worker.id&&pendingMessage(row));
  }

  private async pump() {
    let data=this.store.read();
    // A reply can release a waiting worker before we reserve slots for new work.
    // Native controls and operator input always retain precedence.
    for(const pending of data.inbox.filter(row=>row.state==='queued').sort((a,b)=>messagePriority(a)-messagePriority(b))) {
      // Earlier deliveries may continue an attempt or allow other children to finish.
      data=this.store.read();
      const message=member(data.inbox,pending.id,'message');
      if(message.state!=='queued'||this.deferredReload(message,data))continue;
      if(message.awaitingReport&&data.inbox.some(row=>row.state==='queued'&&row.continuation?.attempt===message.awaitingReport))continue;
      const worker=member(data.workers,message.worker,'worker'),connection=this.connections.get(message.worker);
      if(message.checkpoint) {
        const source=member(data.attempts,message.checkpoint,'attempt');
        const receipt=source.state==='running'&&this.receipt(source);
        if(source.state!=='running'||receipt||member(data.items,source.item,'task').blocker) {
          this.update('checkpoint.retired','Checkpoint superseded by a result or turn boundary',{item:source.item,worker:source.worker},
            next=>{
              if(receipt)member(next.attempts,source.id,'attempt').checkpoint!.receipt=receipt;
              member(next.inbox,message.id,'message').state='cancelled';
            });
          continue;
        }
      }
      const target=message.continuation;
      const attempt=!message.graph&&!nativeCommand(message.text)?
        data.attempts.findLast(a=>a.worker===message.worker&&live(a)):undefined;
      if(target) {
        if(attempt?.id!==target.attempt||attempt.session!==target.session||worker.session!==target.session||
          connection?.runtime.active&&connection.runtime.session!==target.session||attempt.configurations.length!==target.turn||
          attempt.ended!==target.ended||!['running','awaiting_report'].includes(attempt.state)) {
          const reason='The waiting turn, attempt or Session changed. Withdrew the undelivered reply for '+target.attempt+'.';
          this.update('message.cancelled',reason,{worker:message.worker},next=>{
            Object.assign(member(next.inbox,message.id,'message'),{state:'cancelled',cancelReason:reason});
          });
          continue;
        }
        if(attempt.state==='running')continue;
      }
      if(worker.defaultsSyncSession!==undefined)continue;
      if(message.graph?member(data.missions,message.graph.mission,'mission').state!=='active':
        data.missions.some(m=>m.state==='paused'&&!m.pendingStart&&(m.commander===message.worker||data.items.some(i=>i.mission===m.id&&(i.worker===message.worker||i.eligibleWorkers?.includes(message.worker))))))continue;
      if(!connection?.runtime.ready)continue;
      if(attempt&&(attempt.state!=='awaiting_report'||attempt.session!==connection.runtime.session||
        this.full(data,member(data.items,attempt.item,'task').mission)))continue;
      // A recovered process can still be waiting for a smaller Context.
      // Leave regular messages queued until the native task prompt accepts them.
      if(needsRecovery(connection.runtime)){
        const control=message.text;
        const allowed=control==='/context'||(message.kind==='operator'&&control==='/exit')||
          (connection.runtime.recovery==='context'?control==='/compact':control==='/resume');
        if(!allowed)continue;
      }
      if(message.graph) {
        const current=this.store.read(),item=member(current.items,message.graph.item,'task');
        const reason=this.taskReason(item,current)??this.workerReason(message.worker,current);
        if(reason){this.update('graph.wake.cancelled',reason,{item:item.id,worker:message.worker},next=>{
          const row=member(next.inbox,message.id,'message');row.state='cancelled';row.graph!.outcome='unclaimed';
        });continue;}
      }
      this.update('message.sending','Sending input to CLI',{worker:message.worker},next=>{
        const row=member(next.inbox,message.id,'message');row.state='unknown';
        if(row.reviews)row.text=message.text=reviewNotice(next,row.reviews);
        if(row.plan)row.text=message.text=planNotice(next,row.plan);
        if(attempt&&!target)row.continuation={attempt:attempt.id,session:attempt.session!,ended:attempt.ended,turn:attempt.configurations.length};
      });
      try {
        const item=message.graph?.item??attempt?.item;
        const task=item?member(data.items,item,'task'):undefined;
        const mission=task?member(data.missions,task.mission,'mission'):
          worker.commander?data.missions.find(row=>row.state==='active'):undefined;
        const input=message.reviews?reviewNotice(data,message.reviews,await reviewCopies(data,message.reviews)):message.text;
        await connection.workbench.send(connection.runtime.session,input,message.attachment,async()=>{
          if(task)await this.checkExecution(worker,connection,task);
          if(message.graph) {
            const state=connection.runtime.state();
            connection.claimWake={message:message.id,session:connection.runtime.session!,
              baselineAudits:state.usage.map(row=>row.audit_id),messageStart:state.messages.length};
          }
          if(attempt)await this.captureConfiguration(worker,connection,attempt.id,message.task_selection);
        },message.task_selection,{
          inboxId:message.operatorSession===connection.runtime.session?message.id:undefined,
          contract:mission&&missionContract(mission),
          knowledge:()=>{
            if(task)return this.knowledge().forTask(task.id,message.task_selection);
            if(message.plan)return this.knowledge().forReports(message.plan);
            if(worker.commander&&message.kind==='operator') {
              const query=message.text.startsWith('Echidna mission assignment\n')&&mission?mission.title+' '+mission.goal:message.text;
              if(mission)return this.knowledge().brief(query,mission.id);
            }
          }
        });
        // A direct operator turn after completion can hand off once. An assignment
        // delivered for an active mission cannot start another one on its own.
        connection.operatorTurnSession=worker.commander&&message.kind==='operator'&&!mission?connection.runtime.session??undefined:undefined;
        if(attempt)this.update('attempt.continued','Delivered follow-up work at the next input boundary',{worker:message.worker,item:attempt.item},next=>{
          clearMissingReport(next,attempt.id);
          Object.assign(member(next.attempts,attempt.id,'attempt'),{state:'running',ended:null});
          Object.assign(member(next.items,attempt.item,'task'),{state:'running',blocker:null});
        });
        this.update('message.sent','Input written to CLI; adoption is recorded by the native Session',{worker:message.worker},next=>{
          member(next.inbox,message.id,'message').state='sent';
        });
        if(message.attachment)await rm(message.attachment.path);
      } catch(error) {
        if(error instanceof AssignmentBlocked) {
          const item=message.graph?.item??attempt!.item;
          this.update(message.graph?'graph.wake.cancelled':'message.cancelled',error.message,{worker:message.worker,item},next=>{
            Object.assign(member(next.inbox,message.id,'message'),{state:'cancelled',cancelReason:error.message});
          });
          if(message.graph)this.endWake(message,error.message);
          else this.notifyCommander(member(data.items,item,'task'),error.message+' The attempt is still waiting. Correct the configuration and send the reply again.');
          continue;
        }
        this.update('message.unknown',errorMessage(error),{worker:message.worker},next=>{
          if(!attempt)return;
          clearMissingReport(next,attempt.id);
          Object.assign(member(next.attempts,attempt.id,'attempt'),{state:'unknown',ended:null,error:errorMessage(error)});
          member(next.items,attempt.item,'task').state='unknown';
        });
        if(attempt)this.notifyCommander(member(data.items,attempt.item,'task'),'Continuation delivery needs inspection: '+errorMessage(error));
        if(message.graph){delete connection.claimWake;this.endWake(message,'Graph wake delivery needs inspection: '+errorMessage(error));}
      }
    }
    data=this.store.read();
    const waiting=data.missions.find(m=>m.pendingStart?.requested);
    if(waiting) {
      const worker=member(data.workers,waiting.commander,'worker'),runtime=this.connections.get(worker.id)?.runtime;
      if(!runtime?.active||runtime.ready&&!runtime.turnInProgress&&!runtime.activeProcesses&&
        !data.inbox.some(row=>row.worker===worker.id&&pendingMessage(row))) {
        try {
          if(!runtime?.active||needsRecovery(runtime))throw new Conflict('Inspect the previous Session before starting the mission.');
          await this.startMission(waiting,worker,waiting.pendingStart!.selection);
        } catch(error) {
          this.update('mission.start_failed',errorMessage(error),{mission:waiting.id},next=>{
            const pending=member(next.missions,waiting.id,'mission').pendingStart!;
            pending.requested=false;pending.error=errorMessage(error);
          });
        }
      }
    }
    await this.archiveReviewedSessions(data);
    for(const item of data.items) {
      if(this.eligible(item,this.store.read()))await this.dispatch(item);
    }
    await this.wakeGraphWorkers();
  }
  private async wakeGraphWorkers() {
    for(const candidate of this.store.read().items) {
      const data=this.store.read(),item=member(data.items,candidate.id,'task');
      if(!item.eligibleWorkers||this.taskReason(item,data)!==null)continue;
      const wakes=this.pendingWakes(data);
      if(this.reservedReason(item,data,wakes)!==null)continue;
      const id=item.eligibleWorkers.find(id=>this.available(id,item,data)&&!wakes.some(message=>message.worker===id));
      if(id===undefined)continue;
      const worker=this.worker(id);
      const wake=this.addMessage(id,wake=>'[Echidna graph wake; not a new operator instruction]\n'+JSON.stringify({wake,mission:item.mission,item:item.id,
        ...(item.task_selection?{title:item.title,objective:item.objective}:{}),
        instruction:'First call task_claim with no arguments. The driver binds this wake. Skip older command-context, help, graph and claim-file steps. Only claimed:true grants work. Finish with report_submit alone. Otherwise briefly state the reason and stop without polling.'}),'host',{graph:{mission:item.mission,item:item.id},task_selection:item.task_selection});
      try {
        await this.openTask(worker,item);
        this.scheduleRequested=true;
      } catch(error) {
        const message=member(this.store.read().inbox,wake.id,'message');
        this.update('graph.wake.failed',errorMessage(error),{item:item.id,worker:id},next=>{member(next.inbox,wake.id,'message').state='cancelled';});
        this.endWake(message,'The child could not open for graph work: '+errorMessage(error));
      }
    }
  }
  private async executionConfiguration(worker:Worker,connection:Connection,attemptId:string,taskSelection=false) {
    const runtime=connection.runtime,state=runtime.state(),snapshot=runtime.appliedConfiguration;
    const applied=parseConfig(snapshot.bytes),profile=configTable(configTable(applied.agent_profiles)[String(applied.active_agent_profile)]);
    const vision=typeof profile.vision==='string'?providerSelection(applied,configTable(configTable(applied.providers)[profile.vision])):null;
    const directory=join(this.root,'workers',worker.id,'attempt-configurations');await mkdir(directory,{recursive:true,mode:0o700});
    const path=join(directory,attemptId+'-'+randomUUID()+'.toml');await writeFile(path,snapshot.bytes,{flag:'wx',mode:0o600});
    const config={time:now(),revision:runtime.appliedRevision!,path,task_selection:taskSelection,model:state.composer!.model,effort:state.composer!.effort,
      vision:state.vision!.model,visionEffort:state.vision!.route==='primary_direct'?state.composer!.effort:vision?.effort??null};
    return {configurations:[config],configRevision:config.revision,configPath:path,model:config.model,effort:config.effort,
      vision:config.vision,visionEffort:config.visionEffort};
  }
  private async captureConfiguration(worker:Worker,connection:Connection,attemptId:string,taskSelection:boolean|undefined) {
    const {configurations,...current}=await this.executionConfiguration(worker,connection,attemptId,taskSelection);
    this.update('attempt.configuration','Captured configuration at the input boundary',{worker:worker.id},data=>{
      const attempt=member(data.attempts,attemptId,'attempt');attempt.configurations.push(...configurations);
      Object.assign(attempt,current);
    });
  }
  private async dispatch(item:WorkItem) {
    const worker=this.worker(item.worker),id=randomUUID();
    this.update('attempt.started','Starting '+item.title,{mission:item.mission,item:item.id,worker:worker.id},data=>{
      member(data.items,item.id,'task').state='running';
      const started=now();
      data.attempts.push({id,item:item.id,worker:worker.id,session:null,state:'running',started,ended:null,inputStarted:false,
        ...attemptPlan(data,item,started),
        configRevision:null,configPath:null,model:null,effort:null,vision:null,visionEffort:null,configurations:[],baselineAudits:[],usage:[],error:null,report:null});
    });
    try {
      const connection=await this.openTask(worker,item),runtime=connection.runtime;
      const contract=missionContract(member(this.store.read().missions,item.mission,'mission'));
      await connection.workbench.send(runtime.session,'Echidna work assignment\n'+JSON.stringify({attempt:id,task:assignment(item),
        missionContract:contract,
        sourceProject:this.workbench.runtime.project,controlContext:join(worker.project,'command-context.json')},null,2),undefined,async()=>{
        await this.checkExecution(worker,connection,item);
        this.update('attempt.bound','Selected execution configuration',{mission:item.mission,item:item.id,worker:worker.id},data=>{
          Object.assign(member(data.attempts,id,'attempt'),{session:runtime.session,
            baselineAudits:runtime.state().usage.map(row=>row.audit_id)});
        });
        await this.captureConfiguration(worker,connection,id,item.task_selection);
        this.update('attempt.sending','Starting delivery to the native Session',{mission:item.mission,item:item.id,worker:worker.id},data=>{
          member(data.attempts,id,'attempt').inputStarted=true;
        });
      },item.task_selection,{contract,knowledge:()=>this.knowledge().forTask(item.id,item.task_selection)});
    } catch(error) {
      if(error instanceof AssignmentBlocked) {
        this.update('attempt.failed',error.message,{mission:item.mission,item:item.id,worker:worker.id,changes:[{kind:'failed',item:item.id}]},data=>{
          Object.assign(member(data.attempts,id,'attempt'),{state:'failed',ended:now(),error:error.message});
          Object.assign(member(data.items,item.id,'task'),{state:'failed',blocker:error.message});
        });
        this.notifyCommander(item,error.message);
        return;
      }
      const disconnected=member(this.store.read().attempts,id,'attempt').state==='unknown';
      this.update(disconnected?'attempt.delivery_failed':'attempt.unknown',errorMessage(error),{mission:item.mission,item:item.id,worker:worker.id,changes:disconnected?undefined:[{kind:'unknown',item:item.id}]},data=>{
        const attempt=member(data.attempts,id,'attempt');attempt.state='unknown';attempt.error=errorMessage(error);
        member(data.items,item.id,'task').state='unknown';
      });
      if(!disconnected)this.notifyCommander(item,'Dispatch needs inspection: '+errorMessage(error));
    }
  }
  private async claim(input:Record<string,unknown>) {
    const worker=this.worker(input.actor);
    if(worker.commander)throw new Conflict('Only a child Session can claim graph work.');
    const connection=this.connections.get(worker.id),wake=connection?.claimWake;
    if(!connection||!wake||!connection.runtime.active||connection.runtime.ready||!connection.runtime.turnInProgress||connection.runtime.session!==wake.session) {
      throw new Conflict('Claim once from the active graph wake turn. Explicit assignments and continuations already contain an attempt ID.');
    }
    const data=this.store.read(),message=member(data.inbox,wake.message,'message');
    const native=input.native_session!==undefined;
    if(native&&input.wake!==message.id)throw new Conflict('Claim only the current graph wake ID.');
    const mission=member(data.missions,native?message.graph!.mission:input.mission,'mission'),item=member(data.items,message.graph!.item,'task');
    if(item.mission!==mission.id||input.item!==undefined&&input.item!==item.id)throw new Conflict('Claim the exact task supplied by this graph wake.');
    if(!item.eligibleWorkers?.includes(worker.id))throw new Conflict('This child is not eligible for the graph task.');
    const reason=this.taskReason(item,data)??this.workerReason(worker.id,data,true);
    if(reason){delete connection.claimWake;this.endWake(message,reason);return {claimed:false,reason};}
    const id=randomUUID();
    // Stage the applied configuration before publishing ownership. A disconnect
    // during the file write can end the wake independently of the command queue.
    let configuration;
    try {configuration=await this.executionConfiguration(worker,connection,id,message.task_selection);}
    catch(error) {
      const reason='Could not capture the claim configuration: '+errorMessage(error);
      if(connection.claimWake===wake){delete connection.claimWake;this.endWake(message,reason);}
      throw new Conflict(reason,{cause:error});
    }
    if(connection.claimWake!==wake||!connection.runtime.turnInProgress) {
      await rm(configuration.configPath);
      throw new Conflict('The graph wake ended before the claim could commit.');
    }
    // Count only finished native selector samples belonging to this wake.
    // An enabled switch alone is not evidence of a model request.
    const selection=connection.runtime.selectionSince(wake.messageStart);
    this.update('task.claimed','Claimed '+item.title,{mission:mission.id,item:item.id,worker:worker.id},next=>{
      Object.assign(member(next.items,item.id,'task'),{worker:worker.id,state:'running'});
      member(next.inbox,message.id,'message').graph!.outcome='claimed';
      const started=now();
      next.attempts.push({id,item:item.id,worker:worker.id,session:wake.session,state:'running',started,ended:null,inputStarted:true,
        claimTiming:{wakeMs:Date.parse(started)-Date.parse(message.created),
          ...(selection?{selection:{...selection,effort:connection.runtime.appliedRuntime.task_selection_reasoning_effort??configuration.effort}}:{})},
        ...attemptPlan(next,item,started),
        ...configuration,
        baselineAudits:wake.baselineAudits,usage:[],error:null,report:null});
    });
    delete connection.claimWake;
    const previous=data.attempts.findLast(row=>row.item===item.id&&row.report);
    const prior=previous&&member(data.reports,previous.report,'report');
    return {claimed:true,task:assignment(member(this.store.read().items,item.id,'task')),attempt:id,session:wake.session,missionContract:missionContract(mission),
      ...(!restricted(item.context_mode)&&prior?.decision==='returned'?{correction:prior.review}:{}),
      sourceProject:this.workbench.runtime.project,controlContext:join(worker.project,'command-context.json')};
  }

  private async task(data:MissionData,mission:Mission,input:Record<string,unknown>,dependencies:string[],actor:unknown):Promise<WorkItem> {
    if(input.task_selection!==undefined&&actor!==mission.commander)throw new Conflict('Only the commander chooses context selection for a task.');
    if((input.context_mode!==undefined||input.knowledge_refs!==undefined)&&actor!==mission.commander)
      throw new Conflict('Only the commander chooses a context mode and project references.');
    const context_mode=contextMode(input.context_mode);
    const refs=input.knowledge_refs===undefined?[]:this.knowledge().references(context_mode,input.knowledge_refs,mission.id);
    if(input.worker!==undefined&&input.workers!==undefined)throw new BadRequest('Choose one assigned worker or an eligible worker pool.');
    const eligibleWorkers=input.workers===undefined?undefined:[...new Set(strings(input.workers,'eligible workers'))];
    if(eligibleWorkers?.length===0)throw new BadRequest('A pooled task needs at least one eligible child.');
    const workers=(eligibleWorkers??[input.worker]).map(id=>member(data.workers,id,'worker'));
    if(mission.state==='completed'||workers.some(worker=>worker.commander))throw new BadRequest('Choose an unfinished mission and execution children.');
    for(const id of dependencies) {
      const parent=member(data.items,id,'dependency');
      if(parent.mission!==mission.id)throw new BadRequest('Dependencies must belong to the same mission.');
      if(closedBranch(parent))throw new Conflict('A dependency is closed: '+id+'. Use a new route if conditions change.');
    }
    const acceptance=strings(input.acceptance,'task criteria');
    if(!acceptance.length||new Set(acceptance).size!==acceptance.length)throw new BadRequest('Task criteria must be nonempty and distinct.');
    const conditional_criteria=input.conditional_criteria==null?[]:strings(input.conditional_criteria,'conditional criteria');
    if(conditional_criteria.some(criterion=>!acceptance.includes(criterion)))throw new BadRequest('Conditional criteria must be exact task acceptance criteria.');
    const mission_criteria=input.mission_criteria==null?[]:strings(input.mission_criteria,'mission criteria');
    if(mission_criteria.some(criterion=>!mission.acceptance.includes(criterion)))throw new BadRequest('Use exact mission criteria for the planned contribution.');
    let replaces:WorkItem['replaces'];
    if(input.replaces!=null) {
      const prior=member(data.items,input.replaces,'failed task ID in replaces (use null or omit it for new work)');
      if(prior.mission!==mission.id||prior.state!=='failed'||!prior.acceptance.every(c=>
        acceptance.includes(c)&&(!conditional_criteria.includes(c)||prior.conditional_criteria?.includes(c))))
        throw new Conflict('A replacement must cover every criterion of a failed task in this mission.');
      replaces={item:prior.id,attempt:data.attempts.findLast(a=>a.item===prior.id)?.id??null};
    }
    let question=input.question==null?undefined:text(input.question,'a question that changes the next action');
    const names=input.subjects===undefined?undefined:subjects(input.subjects);
    let proposition:WorkItem['proposition'];
    if(input.proposition!=null) {
      if(question)throw new BadRequest('Use proposition.statement or question for one work item.');
      const claim=object(input.proposition);
      if(!names?.some(specificSubject))throw new BadRequest('Give the proposition a component:<id>, pattern:<name> or pv:<target>@<version> subject.');
      question=text(claim.statement,'a falsifiable statement');
      proposition={statement:question,version:text(claim.version,'the subject version'),boundary:text(claim.boundary,'the applicable conditions'),check:text(claim.check,'the deciding observation')};
      if(!acceptance.includes(proposition.check))throw new BadRequest('The deciding check must name an exact task acceptance criterion.');
    }
    const checkpointSeconds=input.checkpoint_seconds;
    if(checkpointSeconds!==undefined&&(typeof checkpointSeconds!=='number'||!Number.isSafeInteger(checkpointSeconds)||checkpointSeconds<1||checkpointSeconds>2147483)) {
      throw new BadRequest('Use a checkpoint between 1 and 2147483 seconds after the attempt starts.');
    }
    const inputs=strings(input.inputs,'inputs');
    const inputPins=await Promise.all([...new Set(strings(input.file_inputs??[],'read-only file inputs'))].map(async declaredPath=>{
      const pin=await filePin(declaredPath);
      return pin.path===declaredPath?pin:{...pin,declaredPath};
    }));
    const resources=[...new Set(await Promise.all(strings(input.resources,'resources').map(resource)))];
    for(const {path} of inputPins) {
      if(resources.some(r=>resourceConflict(r,path)))throw new BadRequest('A pinned read-only input overlaps a writable resource: '+path);
      if(!inputs.includes(path))inputs.push(path);
    }
    return {id:randomUUID(),mission:mission.id,worker:eligibleWorkers?null:workers[0]!.id,...(eligibleWorkers?{eligibleWorkers}:{}),title:text(input.title,'a task title'),
      objective:text(input.objective,'an objective'),inputs,...taskRequirements(input,inputs),acceptance,...(mission_criteria.length?{mission_criteria}:{}),...(replaces?{replaces}:{}),...(conditional_criteria.length?{conditional_criteria}:{}),dependencies,task_selection:boolean(input.task_selection),
      context_mode,...(proposition?{proposition}:{}),...(refs.length?{knowledge_refs:refs}:{}),
      ...(question?{question,plannedBy:actor===undefined?'operator':'commander'}:{}),...(checkpointSeconds?{checkpointSeconds}:{}),
      ...(names?{subjects:names}:{}),
      resources,...(inputPins.length?{inputPins}:{}),
      state:'queued',dispatched:false,blocker:null,created:now()};
  }

  private async startMission(mission:Mission,commander:Worker,selection?:Record<string,unknown>) {
    if(commander.session)await this.releaseWorker(commander);
    if(selection)await this.configure(commander,selection,true);
    const connection=await this.open(commander,commander.session!==null);
    const {pendingStart,...definition}=mission;
    const active={...definition,state:'active' as const};
    this.update(pendingStart?'mission.started':'mission.created',mission.title,{mission:mission.id},data=>{
      if(pendingStart) {
        const saved=member(data.missions,mission.id,'mission');
        saved.state='active';
        delete saved.pendingStart;
      } else data.missions.push(active);
      const worker=member(data.workers,commander.id,'worker');
      (worker.sessionScopes??={})[connection.runtime.session!]={mission:mission.id};
      const assignment={mission:active,sourceProject:this.workbench.runtime.project,
        children:data.workers.filter(w=>!w.commander).map(({id,purpose})=>({id,purpose})),
        controlContext:join(commander.project,'command-context.json')};
      data.inbox.push({id:randomUUID(),worker:commander.id,kind:'operator',state:'queued',created:now(),
        text:'Echidna mission assignment\n'+JSON.stringify(assignment,null,2)});
    });
    this.schedule();
    return active;
  }

  private async perform(action:string,input:Record<string,unknown>,checkCaller?:()=>void):Promise<unknown> {
    if(input.native_session!==undefined) {
      const worker=this.worker(input.actor),runtime=this.connections.get(worker.id)?.runtime;
      if(!runtime?.active||runtime.session!==input.native_session||runtime.agentId!==worker.id||!runtime.turnInProgress) {
        throw new Conflict('This native tool requires the current active Session turn.');
      }
    }
    switch(action) {
      case 'knowledge.search': {
        const mission=member(this.store.read().missions,input.mission,'mission');
        if(input.actor!==mission.commander)throw new Conflict('Only the commander can search the reviewed project library.');
        return this.knowledge().search(input.query);
      }
      case 'model.preflight':case 'model.recommend':case 'model.apply':return this.modelCommand(action,input,checkCaller);
      case 'worker.create': {
        const worker=await this.createWorker(input);
        return input.native_session!==undefined?{id:worker.id}:worker;
      }
      case 'worker.settings':return this.settings(text(input.worker,'a worker ID'));
      case 'worker.guidance.read':return this.guidance(text(input.worker,'a worker ID'),optionalText(input.document,'a guidance document'));
      case 'worker.models': {
        return this.models(text(input.provider,'a provider ID'),text(input.worker,'a worker ID'),boolean(input.refresh));
      }
      case 'worker.configure': {
        const worker=this.worker(input.worker);
        this.manageWorker(worker,input.actor);
        return this.configure(worker,object(input.selection));
      }
      case 'worker.open': {
        const worker=this.worker(input.worker);
        this.manageWorker(worker,input.actor);
        if(this.store.read().attempts.some(a=>a.worker===worker.id&&live(a)))throw new Conflict('Inspect and resolve the current attempt before opening another Session.');
        const fresh=boolean(input.new_session),runtime=this.connections.get(worker.id)?.runtime,
          alreadyOpen=!fresh&&runtime?.active&&runtime.session===worker.session;
        await this.open(worker,fresh);
        return {...this.worker(worker.id),opened:!alreadyOpen,configuration:await this.settings(worker.id)};
      }
      case 'worker.send': {
        const worker=this.worker(input.worker),message=text(input.text,'a message');
        if(input.session!==undefined&&input.session!==worker.session)throw new Conflict('The selected Session changed. Refresh before sending.');
        if(worker.defaultsSyncSession!==undefined)throw new Conflict(defaultsSyncMessage);
        if(!worker.commander)this.manageWorker(worker,input.actor);
        const sender=input.actor===undefined?null:this.worker(input.actor);
        const control=nativeControls.has(message.trim());
        if(input.task_selection!==undefined&&(!sender?.commander||worker.commander||nativeCommand(message))) {
          throw new Conflict('Only the commander can choose context selection for a child work instruction.');
        }
        const task_selection=boolean(input.task_selection);
        if(message.trimStart().startsWith('/agent use'))throw new BadRequest('Create another worker to change its stable identity.');
        const active=this.store.read().attempts.findLast(a=>a.worker===worker.id&&live(a));
        if(input.attempt!==undefined&&(active?.id!==input.attempt||active.state!=='awaiting_report'||active.session!==worker.session||control||nativeCommand(message))) {
          throw new Conflict('Reply to the exact waiting attempt and Session with ordinary text.');
        }
        if(active?.state==='unknown'&&!['/resume','/context'].includes(message.trim()))throw new Conflict('Inspect and resolve the unknown attempt before sending more work.');
        if(active?.state==='review'&&!control)throw new Conflict('Review or return the submitted report before sending more work.');
        let connection=this.connections.get(worker.id);
        if(!connection?.runtime.active)connection=await this.open(worker);
        // Native slash controls must remain executable. Ordinary agent text retains its source in History.
        // Only the managing commander can explicitly compact a blocked child.
        // A child's /compact message to the main Session keeps its attribution.
        const compactChild=!worker.commander&&message==='/compact'&&connection.runtime.recovery==='context';
        if(!worker.commander&&active&&!control&&!compactChild) {
          if(!active.session||active.session!==worker.session)throw new Conflict('The child Session changed before the reply could be queued.');
          const continuation={attempt:active.id,session:active.session,ended:active.ended,turn:active.configurations.length};
          return this.addMessage(worker.id,'[Echidna continuation from commander; same attempt '+active.id+'; do not claim again]\n'+message,'agent',{continuation,task_selection});
        }
        const forwarded=sender&&!control&&!compactChild
          ? '[Echidna agent message from '+sender.id+'; not a new operator instruction]\n'+message:message;
        return this.addMessage(worker.id,forwarded,sender?'agent':'operator',{task_selection,operatorSession:sender?undefined:connection.runtime.session!});
      }
      case 'worker.stop': {
        const worker=this.worker(input.worker),connection=this.connections.get(worker.id);
        this.manageWorker(worker,input.actor);
        if(!connection)throw new Conflict('This worker is not connected.');
        connection.runtime.interrupt();
        this.update('worker.stop_requested','Requested native interruption',{worker:worker.id},()=>{});return {requested:true};
      }
      case 'worker.close': {
        const worker=this.managedChild(input.worker,input.actor),reason=text(input.reason,'a release reason');
        this.assertIdleWorker(worker);
        await this.releaseWorker(worker);
        this.update('worker.closed',reason,{worker:worker.id},()=>{});
        return {worker:worker.id,session:worker.session,connected:false};
      }
      case 'session.archive':case 'session.restore':case 'session.delete': {
        const worker=this.managedChild(input.worker,input.actor),reason=text(input.reason,'a Session lifecycle reason');
        return this.changeSession(worker,sessionLifecycleInput({id:input.session,action:action.slice('session.'.length),confirm:input.confirm}),reason);
      }
      case 'message.cancel': {
        const message=member(this.store.read().inbox,input.message,'message'),reason=text(input.reason,'a cancellation reason');
        if(input.actor!=='commander')throw new Conflict('Only the commander can cancel queued coordination messages.');
        if(message.kind==='operator')throw new Conflict('User messages cannot be cancelled by the commander.');
        if(message.state!=='queued')throw new Conflict('Only a queued message can be cancelled. Sent or unconfirmed input cannot be recalled.');
        this.update('message.cancelled','Cancelled queued message '+message.id+': '+reason,{worker:message.worker},data=>{
          member(data.inbox,message.id,'message').state='cancelled';
          if(message.graph) {
            member(data.inbox,message.id,'message').graph!.outcome='unclaimed';
            member(data.items,message.graph.item,'task').blocker='Graph wake cancelled: '+reason;
          }
        });
        return {id:message.id,state:'cancelled'};
      }
      case 'message.resolve': {
        if(input.actor!==undefined&&input.actor!=='commander')throw new Conflict('The commander or operator resolves uncertain graph wake delivery.');
        const message=member(this.store.read().inbox,input.message,'message'),reason=text(input.reason,'an inspected resolution');
        if(message.state!=='unknown'||!message.graph||message.graph.outcome==='claimed'||message.graph.resolution!==undefined) {
          throw new Conflict('Resolve an unconfirmed, unclaimed graph wake after inspecting its Session.');
        }
        const runtime=this.connections.get(message.worker)?.runtime;
        if(runtime?.active&&!runtime.ready)throw new Conflict('Wait for the graph wake turn to settle before resolving its delivery.');
        this.update(action,'Inspected uncertain graph wake '+message.id+': '+reason,{worker:message.worker,item:message.graph.item},data=>{
          member(data.inbox,message.id,'message').graph!.resolution=reason;
        });return {id:message.id,state:'unknown',resolved:true};
      }
      case 'mission.create': {
        if(input.actor!==undefined&&input.actor!=='commander')throw new Conflict('Only the commander or operator can create a mission.');
        const title=text(input.title,'a mission title'),goal=text(input.goal,'a mission goal'),acceptance=strings(input.acceptance,'mission criteria');
        const limits=optionalText(input.limits,'explicit user limits');
        if(!acceptance.length||new Set(acceptance).size!==acceptance.length)throw new BadRequest('Mission criteria must be nonempty and distinct.');
        const parallelism=input.parallelism??3;
        if(!Number.isSafeInteger(parallelism)||Number(parallelism)<1||Number(parallelism)>8)throw new BadRequest('Parallel workers must be between 1 and 8.');
        let commander=this.store.read().workers.find(w=>w.id==='commander');
        if(!commander)commander=await this.createWorker({id:'commander',name:'Mission commander',purpose:'Plan, delegate, observe, verify and retain sourced lessons.',rsi:boolean(input.rsi)},true);
        if(this.store.read().missions.some(m=>m.state!=='completed'))throw new Conflict('Complete the current mission before starting another with this commander.');
        const data=this.store.read();
        if(commander.session&&data.inbox.some(row=>row.worker===commander.id&&pendingMessage(row)))
          throw new Conflict('Resolve the previous mission’s queued inputs before starting a new mission.');
        const mission:Mission={id:randomUUID(),title,goal,acceptance,...(limits?{limits}:{}),state:'paused',commander:commander.id,parallelism:Number(parallelism),created:now(),report:null,verification:[]};
        const selection=input.selection==null?undefined:object(input.selection);
        if(selection)this.manageWorker(commander,input.actor);
        const connection=this.connections.get(commander.id);
        if(connection?.runtime.active&&(!connection.runtime.ready||connection.runtime.turnInProgress||connection.runtime.activeProcesses)) {
          // A user conversation can request its successor while the calling tool still owns this turn.
          const requested=input.actor===undefined||
            (connection.runtime.turnInProgress&&connection.operatorTurnSession===commander.session);
          mission.pendingStart={requested,selection};
          this.update('mission.queued',title,{mission:mission.id},next=>next.missions.push(mission));
          return mission;
        }
        return this.startMission(mission,commander,selection);
      }
      case 'mission.pause':case 'mission.resume': {
        const mission=member(this.store.read().missions,input.mission,'mission');
        if(mission.state==='completed')throw new Conflict('This mission is complete.');
        if(mission.pendingStart) {
          if(input.actor!==undefined)throw new Conflict('Use the workbench to start or hold this pending mission.');
          const worker=this.worker(mission.commander),runtime=this.connections.get(worker.id)?.runtime;
          const selection=input.selection===null?undefined:input.selection===undefined?mission.pendingStart.selection:object(input.selection);
          if(action==='mission.resume'&&!runtime?.turnInProgress&&!runtime?.activeProcesses&&
            !this.store.read().inbox.some(row=>row.worker===worker.id&&pendingMessage(row))) {
            await this.startMission(mission,worker,selection);
            return {ok:true};
          }
          this.update(action,'Updated pending mission start',{mission:mission.id},data=>{
            member(data.missions,mission.id,'mission').pendingStart={requested:action==='mission.resume',selection};
          });
          return {ok:true};
        }
        if(action==='mission.resume') {
          if(!this.connections.get(mission.commander)?.runtime.active)await this.open(this.worker(mission.commander));
          // An unsent answer survives a pause and restart. Reopen only its original
          // waiting Session. The pump checks the exact turn and capacity again.
          const saved=this.store.read();
          for(const row of saved.inbox)if(row.state==='queued'&&row.continuation&&!this.connections.get(row.worker)?.runtime.active) {
            const attempt=member(saved.attempts,row.continuation.attempt,'attempt'),worker=member(saved.workers,row.worker,'worker');
            if(attempt.state==='awaiting_report'&&worker.session===row.continuation.session&&member(saved.items,attempt.item,'task').mission===mission.id)await this.open(worker);
          }
        }
        this.update(action,action==='mission.pause'?'Paused queued inputs and new dispatch':'Resumed dispatch',{mission:mission.id},data=>{
          member(data.missions,mission.id,'mission').state=action==='mission.pause'?'paused':'active';
        });
        if(action==='mission.resume')this.addMessage(mission.commander,'[Echidna host event; not a new operator instruction]\nMission '+mission.id+' resumed. Check graph --mission '+mission.id+' --full for saved tasks and accepted findings marked needsPlan. Continue from those findings with task.advance or finish a verified goal. Never replay unknown attempts.','host');
        return {ok:true};
      }
      case 'mission.finish': {
        const data=this.store.read(),mission=member(data.missions,input.mission,'mission'),report=text(input.report,'a final report');
        if(input.actor!==undefined&&input.actor!==mission.commander)throw new Conflict('Only the commander or operator can finish the mission.');
        if(mission.state==='completed')throw new Conflict('This mission already has a final report.');
        const items=data.items.filter(item=>item.mission===mission.id);
        const unmet=strings(input.unmet_criteria??[],'unmet criteria');
        const verification=await finishVerification(data,mission,items,input.verification,unmet);
        this.update(action,unmet.length?'Mission closed with unmet criteria':'Mission completed',{mission:mission.id},next=>{
          Object.assign(member(next.missions,mission.id,'mission'),{state:'completed',report,verification,reportSession:input.native_session,...(unmet.length?{unmet_criteria:unmet}:{})});
          delete member(next.missions,mission.id,'mission').pendingStart;
          retirePlans(next,items.map(i=>i.id));
        });return input.native_session===undefined?{ok:true}:{ok:true,mission:mission.id,state:'completed',...(unmet.length?{unmet_criteria:unmet}:{})};
      }
      case 'task.create': {
        if(input.actor!==undefined&&input.actor!=='commander')throw new Conflict('The commander plans the task graph.');
        const data=this.store.read(),mission=member(data.missions,input.mission,'mission');
        const item=await this.task(data,mission,input,[...new Set(strings(input.dependencies,'dependencies'))],input.actor);
        this.update(action,item.title,{mission:mission.id,item:item.id,...(item.worker?{worker:item.worker}:{})},next=>next.items.push(item));return item;
      }
      case 'task.launch':case 'task.advance': {
        const data=this.store.read(),mission=member(data.missions,input.mission,'mission');
        if(input.actor!==undefined&&input.actor!==mission.commander)throw new Conflict('Only the commander or operator can publish work.');
        const initial=action==='task.launch';
        if(initial&&(data.items.some(item=>item.mission===mission.id)||input.reports!==undefined||input.stop!==undefined))
          throw new Conflict('Launch only the initial graph. For later independent work use task_advance with reframe=true and reports=[]; for dependent work cite its accepted reports.');
        const reports=initial?[]:strings(input.reports,'source report IDs'),reason=initial?'Published initial tasks':text(input.reason,'a decision reason'),time=now();
        const reframe=boolean(input.reframe);
        if(reframe&&(initial||input.stop!=null||!data.items.some(item=>item.mission===mission.id)))
          throw new BadRequest('Reframe an existing plan by publishing independent tasks.');
        const sources=initial||reframe&&!reports.length?[]:advanceSources(data,mission,reports);
        const stop=input.stop;
        const reopen=stop==='blocked'?text(input.reopen_condition,'a reopen_condition for this blocked branch'):undefined;
        if(input.reopen_condition!=null&&!reopen)throw new BadRequest('Use reopen_condition only for a blocked branch.');
        if(!reframe&&sources.some(id=>closedBranch(member(data.items,id,'task'))))
          throw new Conflict('This branch is closed. Use a new independent route when the recorded conditions change.');
        if(stop!=null) {
          if(input.tasks!=null)throw new BadRequest('Choose either follow-up tasks or a stop reason.');
          if(stop!=='excluded'&&stop!=='resolved'&&stop!=='blocked')throw new BadRequest('Stop as excluded, resolved or blocked.');
          this.update(action,reason,{mission:mission.id,changes:stop==='blocked'?sources.map(item=>({kind:'blocked',item,reason:reason.slice(0,240)})):undefined},next=>{
            if(stop==='blocked')closeDependents(next,sources);
            else if(next.items.some(i=>i.dispatched&&i.state!=='cancelled'&&i.dependencies.some(id=>sources.includes(id))))
              throw new Conflict('This finding already has downstream work. Resolve that work first.');
            for(const id of sources)member(next.items,id,'task').stop={kind:stop,reason,time,...(reopen?{reopen_condition:reopen}:{})};
            if(stop==='excluded')closeDependents(next,sources.filter(id=>member(next.items,id,'task').proposition));
            retirePlans(next,sources);
          });
          return {stop,items:sources,reports};
        }
        if(!Array.isArray(input.tasks)||!input.tasks.length)throw new BadRequest('Provide at least one follow-up task or a stop.');
        const tasks=await Promise.all(input.tasks.map(raw=>{
          const spec=object(raw);
          if(spec.mission!==undefined||spec.dependencies!==undefined)throw new BadRequest('The mission and dependencies come from the accepted reports.');
          if(initial&&spec.workers===undefined)throw new BadRequest('Launching graph tasks requires eligible workers.');
          return this.task(data,mission,spec,reframe?[]:sources,input.actor);
        }));
        for(const task of tasks)if(task.worker&&member(data.workers,task.worker,'worker').defaultsSyncSession!==undefined)throw new Conflict(defaultsSyncMessage);
        await this.checkPublicationModels(tasks);
        this.update(action,reason,{mission:mission.id,changes:tasks.map(task=>({kind:'unlocked',item:task.id}))},next=>{
          if(reframe)retirePlans(next,sources);
          else follow(next,sources);
          const decision={reports,reason,time};
          for(const task of tasks)next.items.push({...task,dispatched:true,...(initial?{}:reframe?{reframe:decision}:{decisions:[decision]})});
        });
        return {published:tasks.map(task=>task.id)};
      }
      case 'task.publish': {
        if(input.actor!==undefined&&input.actor!=='commander')throw new Conflict('The commander publishes graph work.');
        const data=this.store.read(),ids=[...new Set(strings(input.items,'task IDs'))];
        if(!ids.length)throw new BadRequest('Publish at least one graph task.');
        const items=ids.map(id=>member(data.items,id,'task')),decision=routeDecision(input.decision);
        for(const item of items) {
          if(!item.eligibleWorkers||!['queued','failed','cancelled'].includes(item.state))throw new Conflict('Publish pooled queued tasks, or explicitly retry failed/cancelled tasks after inspection.');
          if(this.pendingWakes(data).some(message=>message.graph!.item===item.id))throw new Conflict('This task already has an unfinished graph wake.');
          if(data.inbox.some(message=>message.graph?.item===item.id&&message.state==='unknown'&&message.graph.resolution===undefined)) {
            throw new Conflict('Inspect the child Session and use message.resolve before publishing its uncertain graph wake again.');
          }
          const lastWake=data.inbox.findLast(message=>message.graph?.item===item.id);
          if(lastWake&&lastWake.graph!.outcome!=='claimed'&&this.connections.get(lastWake.worker)?.runtime.active&&!this.connections.get(lastWake.worker)!.runtime.ready) {
            throw new Conflict('Wait for the previous graph wake turn to finish before publishing again.');
          }
          const latest=data.attempts.findLast(attempt=>attempt.item===item.id);
          if(latest?.ended===null) {
            throw new Conflict('Wait for the previous child turn to settle before publishing again.');
          }
        }
        await this.checkPublicationModels(items);
        const changes:GraphChange[]=[];
        this.update(action,'Published '+items.length+' graph tasks',{changes},next=>{
          for(const id of ids)if(publishTask(next,id,decision))changes.push({kind:'unlocked',item:id});
        });return {published:ids};
      }
      case 'task.claim':return this.claim(input);
      case 'task.dispatch': {
        const data=this.store.read(),item=member(data.items,input.item,'task');
        if(input.actor!==undefined&&input.actor!=='commander')throw new Conflict('The commander dispatches work.');
        if(item.eligibleWorkers)throw new Conflict('Use task.publish for pooled graph work; eligible children claim it.');
        if(member(data.workers,item.worker,'worker').defaultsSyncSession!==undefined)throw new Conflict(defaultsSyncMessage);
        if(!['queued','failed','cancelled'].includes(item.state))throw new Conflict('Resolve or review the current attempt before dispatching again.');
        const decision=routeDecision(input.decision);
        if(boolean(input.new_session)&&!restricted(item.context_mode)) {
          checkPublication(data,item,decision);
          if(data.attempts.some(a=>a.worker===item.worker&&live(a)))throw new Conflict('Resolve the worker’s existing attempt before rotating Sessions.');
          await this.open(this.worker(item.worker),true);
        }
        await this.checkPublicationModels([item]);
        const changes:GraphChange[]=[];
        this.update(action,'Queued '+item.title,{mission:item.mission,item:item.id,worker:item.worker!,changes},next=>{
          if(publishTask(next,item.id,decision))changes.push({kind:'unlocked',item:item.id});
        });return {queued:true,item:item.id};
      }
      case 'task.block': {
        const current=this.store.read(),item=member(current.items,input.item,'task'),reason=text(input.reason,'a blocker');
        if(input.actor!==undefined&&input.actor!=='commander'&&input.actor!==item.worker)throw new Conflict('Only the commander or claimed child can block a task.');
        if(!['queued','running','awaiting_report'].includes(item.state))throw new Conflict('Block queued work or an attempt that still needs a report.');
        if(item.state==='queued'&&input.actor!==undefined&&input.actor!=='commander')throw new Conflict('Only the commander can hold queued work.');
        this.update(action,reason,{mission:item.mission,item:item.id,changes:[{kind:'blocked',item:item.id,reason:reason.slice(0,240)}],...(item.worker?{worker:item.worker}:{})},data=>{
          const task=member(data.items,item.id,'task');task.blocker=reason;
          if(task.state==='queued') {
            task.dispatched=false;
            const wake=data.inbox.find(row=>row.graph?.item===item.id&&row.state==='queued');
            if(wake){wake.state='cancelled';wake.cancelReason=reason;wake.graph!.outcome='unclaimed';}
            if(item.dispatched&&item.dependencies.length)queuePlan(data,member(data.missions,item.mission,'mission'),item.dependencies);
          }
          if(task.state==='awaiting_report')queueMissingReport(data,data.attempts.findLast(a=>a.item===item.id)!);
        });
        return {ok:true};
      }
      case 'task.resolve': {
        const data=this.store.read(),item=member(data.items,input.item,'task'),reason=text(input.reason,'a resolution reason'),outcome=input.outcome;
        if(input.actor!==undefined&&input.actor!=='commander')throw new Conflict('The commander or operator resolves graph work.');
        if(outcome!=='failed'&&outcome!=='cancelled'&&outcome!=='blocked')throw new BadRequest('Resolve as failed, cancelled or blocked.');
        if(member(data.missions,item.mission,'mission').state==='completed')throw new Conflict('This mission is complete.');
        const reopen=outcome==='blocked'?text(input.reopen_condition,'a reopen_condition for this blocked branch'):undefined;
        if(input.reopen_condition!=null&&!reopen)throw new BadRequest('Use reopen_condition only for a blocked branch.');
        const state=outcome==='blocked'?'cancelled':outcome;
        if(this.pendingWakes(data).some(message=>message.graph!.item===item.id))throw new Conflict('Wait for the graph wake to settle before resolving this task.');
        const wake=data.inbox.findLast(message=>message.graph?.item===item.id);
        if(wake&&this.connections.get(wake.worker)?.runtime.active&&!this.connections.get(wake.worker)!.runtime.ready)throw new Conflict('Wait for the graph wake turn to settle before resolving this task.');
        if(item.worker&&this.connections.get(item.worker)?.runtime.active&&!this.connections.get(item.worker)!.runtime.ready)throw new Conflict('Wait for the worker to stop before resolving its task.');
        if(item.state==='accepted'||closedBranch(item))throw new Conflict('An accepted or closed task cannot be resolved again.');
        this.update(action,reason,{mission:item.mission,item:item.id,changes:outcome==='cancelled'?undefined:[{kind:outcome,item:item.id,reason:reason.slice(0,240)}]},next=>{
          const resolved=member(next.items,item.id,'task');
          resolved.state=state;
          if(reopen){resolved.stop={kind:'blocked',reason,reopen_condition:reopen,time:now()};resolved.blocker=null;closeDependents(next,[item.id]);}
          if(state==='cancelled'&&item.state!=='cancelled'&&item.dispatched&&item.dependencies.length) {
            queuePlan(next,member(next.missions,item.mission,'mission'),item.dependencies);
          }
          const attempt=next.attempts.findLast(a=>a.item===item.id);
          if(attempt) {
            clearMissingReport(next,attempt.id);
            for(const message of next.inbox)if(message.state==='unknown'&&message.continuation?.attempt===attempt.id)message.continuation.resolution=reason;
            if(attempt.report)resolveReview(next,attempt.report);
            if(!terminal.has(attempt.state))Object.assign(attempt,{state,ended:attempt.ended??now(),error:reason});
            const worker=member(next.workers,attempt.worker,'worker');
            if(attempt.session&&worker.session===attempt.session)worker.pendingArchive={session:attempt.session};
          }
        });return {ok:true};
      }
      case 'report.submit': {
        const data=this.store.read(),attempt=member(data.attempts,input.attempt,'attempt');
        if(input.actor!==undefined&&input.actor!==attempt.worker)throw new Conflict('Submit the report from its assigned worker.');
        if(input.native_session!==undefined&&input.native_session!==attempt.session)throw new Conflict('Submit the report from the assigned Session.');
        const report=await submittedReport(data,input,join(this.root,'report-artifacts')),item=member(data.items,attempt.item,'task');
        try {
          if(report.knowledge)this.knowledge().checkRevisions(report.knowledge,item.mission);
          this.update(action,'Report submitted',{mission:item.mission,item:item.id,worker:attempt.worker,changes:[{kind:'submitted',item:item.id,report:report.id}]},next=>{
            const row=member(next.attempts,attempt.id,'attempt');
            assertAwaitingReport(row); // The CLI can disconnect while evidence is being captured.
            next.reports.push(report);row.report=report.id;row.state='review';
            member(next.items,row.item,'task').state='review';
            if(row.ended) {
              clearMissingReport(next,row.id);
              queueReview(next,row);
            }
          });
        } catch(error) {
          // update also notifies listeners after commit. Never delete committed evidence.
          if(!this.store.read().reports.some(row=>row.id===report.id))await discardSnapshots(report.artifacts);
          throw error;
        }
        return input.native_session===undefined?report:{id:report.id,attempt:report.attempt,decision:report.decision};
      }
      case 'report.review': {
        const data=this.store.read();
        if(input.actor!==undefined&&input.actor!=='commander')throw new Conflict('Only the commander or operator reviews reports.');
        const report=reviewTarget(data,input.report),attempt=member(data.attempts,report.attempt,'attempt');
        const item=member(data.items,attempt.item,'task'),mission=member(data.missions,item.mission,'mission');
        if(report.decision!=='pending'||attempt.state!=='review'||!attempt.ended)throw new Conflict('Wait for the reported attempt to finish before reviewing it.');
        const runtime=this.connections.get(attempt.worker)?.runtime;
        if(runtime?.active&&!runtime.ready)throw new Conflict('Wait for the worker to settle before reviewing its report.');
        const decision=input.decision,review=text(input.review,'review evidence and conclusion');
        if(decision!=='accepted'&&decision!=='returned')throw new BadRequest('Accept or return the report.');
        if(input.verifies!=null&&decision!=='accepted')throw new BadRequest('Only an accepted report can verify another report.');
        const verifies=input.verifies==null?undefined:await independentVerification(data,report,input.verifies,
          attempt=>this.savedConfiguration(this.worker(attempt.worker),attempt.session).file);
        const integrity=decision==='accepted'?await verifyReport(report,attempt,item.inputPins):undefined;
        if(integrity&&report.knowledge)this.knowledge().checkRevisions(report.knowledge,item.mission);
        const changes:GraphChange[]=[{kind:decision,item:item.id,report:report.id,...(decision==='returned'?{reason:review.slice(0,240)}:{})}];
        let needsPlan=false;
        this.update(action,review,{mission:item.mission,item:item.id,worker:attempt.worker,changes},next=>{
          const worker=member(next.workers,attempt.worker,'worker');
          if(worker.session&&worker.session===attempt.session)worker.pendingArchive={session:worker.session};
          Object.assign(member(next.reports,report.id,'report'),{decision,review,integrity,...(verifies?{verifies}:{}),reviewedBy:input.actor===undefined?'operator':mission.commander,artifacts:report.artifacts});
          const state=decision==='accepted'?'accepted':'failed';member(next.attempts,attempt.id,'attempt').state=state;
          member(next.items,item.id,'task').state=state;
          if(decision==='accepted'&&item.replaces) {
            const prior=member(next.items,item.replaces.item,'task');
            const attempt=next.attempts.findLast(a=>a.item===prior.id);
            if(prior.state==='failed'&&(attempt?.id??null)===item.replaces.attempt) {
              prior.state='cancelled';
              prior.supersededBy=item.id;
              prior.blocker=null;
              closeDependents(next,[prior.id]);
            }
          }
          resolveReview(next,report.id);
          if(decision==='accepted') {
            if(item.proposition&&report.conclusion==='excluded') {
              member(next.items,item.id,'task').stop={kind:'excluded',reason:review,time:now()};
              closeDependents(next,[item.id]);
            }
            else {
              for(const id of reviewImpact(next,item).unlocks)changes.push({kind:'unlocked',item:id});
              needsPlan=queuePlan(next,mission,[item.id]);
            }
          }
        });
        const signals=planningSignals(data,item,report);
        return {decision,...(integrity?{integrity}:{}),...(needsPlan?
          {next:{mission:mission.id,item:item.id,report:report.id,instruction:nextInstruction,signals}}:signals.length?{signals}:{})};
      }
      case 'lesson.record': {
        if(input.actor!==undefined&&input.actor!=='commander')throw new Conflict('Only the commander or operator can record a reviewed lesson.');
        const data=this.store.read(),worker=this.worker(input.worker),report=member(data.reports,input.report,'report');
        if(report.decision!=='accepted'||report.checks.every(c=>c.result==='not_run'))throw new Conflict('Lessons require an accepted source report with an executed check.');
        const lesson:Lesson={id:randomUUID(),author:input.actor??'operator',worker:worker.id,report:report.id,lesson:text(input.lesson,'a lesson'),
          appliesTo:text(input.applies_to,'applicability'),counterexample:text(input.counterexample,'a counterexample or known limitation'),created:now(),memoryPath:'core.md'};
        const runtime=this.connections.get(worker.id)?.runtime;
        if(runtime&&!runtime.ready)throw new Conflict('Record a lesson at an idle worker boundary.');
        const memory=configuredMemory(worker.project,this.file(worker).info().path),current=memory.read('agent',worker.id,'agent');
        memory.write('agent',worker.id,'agent',current.text+'\n\n## Mission lesson '+lesson.id+'\n'+lesson.lesson+
          '\nApplies to: '+lesson.appliesTo+'\nLimits: '+lesson.counterexample+'\nSource report: '+lesson.report+'\n',current.revision);
        this.update(action,'Recorded sourced lesson',{worker:worker.id},next=>next.lessons.push(lesson));return lesson;
      }
      case 'evaluation.record': {
        const data=this.store.read(),worker=this.worker(input.worker),baseline=member(data.attempts,input.baseline,'baseline attempt'),candidate=member(data.attempts,input.candidate,'candidate attempt');
        if(baseline.id===candidate.id||baseline.worker!==worker.id||candidate.worker!==worker.id||!baseline.ended||!candidate.ended||!baseline.report||!candidate.report)throw new BadRequest('Compare two reported attempts from the same worker.');
        const evaluation={id:randomUUID(),worker:worker.id,baseline:baseline.id,candidate:candidate.id,conclusion:text(input.conclusion,'a measured conclusion and comparability limits'),created:now(),
          baselineMetrics:metrics(baseline),candidateMetrics:metrics(candidate)};
        this.update(action,'Recorded an attempt comparison',{worker:worker.id},next=>next.evaluations.push(evaluation));return evaluation;
      }
      case 'worker.guidance': {
        const worker=this.worker(input.worker),file=this.file(worker),files=new GuidanceFiles(file.info().path,this.workbench.runtime.binary,file.origin);
        this.manageWorker(worker,input.actor);
        const result=files.save(text(input.document,'a guidance document'),text(input.text,'guidance text'),text(input.revision,'a guidance revision'));
        this.update(action,'Saved Agent source; reload explicitly to apply to the current Session',{worker:worker.id},()=>{});return result;
      }
      default:throw new BadRequest('Unknown mission action: '+action);
    }
  }
  beginShutdown() {
    clearTimeout(this.checkpointTimer);
    this.closing=true;for(const wake of [...this.waiters])wake();
    for(const {runtime} of this.connections.values())runtime.beginShutdown();
  }
  async close() {
    this.beginShutdown();await this.serial;
    const results=await Promise.allSettled([...this.connections.values()].map(async({workbench,runtime,archive})=>{try{await runtime.close();}finally{workbench.events.close();archive.close();}}));
    this.store.close();
    const failed=results.find(result=>result.status==='rejected');if(failed?.status==='rejected')throw failed.reason;
  }
}
