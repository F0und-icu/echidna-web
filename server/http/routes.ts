import multipart from '@fastify/multipart';
import Fastify, {type FastifyInstance} from 'fastify';
import {constants as bufferLimits} from 'node:buffer';
import {randomUUID} from 'node:crypto';
import {createReadStream, readdirSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {basename,extname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {BadRequest, Conflict, errorMessage} from '../errors.js';
import {configurationRoutes,payload} from './configuration-routes.js';
import {composerEdit} from '../settings/composer.js';
import {withCachedCatalogs} from '../cli/model-catalog.js';
import {uploadLimit, withImage} from './image-upload.js';
import {ChatSessions} from '../chat-sessions.js';
import {Workbench} from '../workbench.js';
import {ProjectFiles} from '../storage/project-files.js';
import {jsonCommand} from '../cli/process.js';
import {missionRoutes} from '../mission/routes.js';
import type {MissionControl} from '../mission/controller.js';
import {commandChild} from '../storage/command-output.js';
import {sessionLifecycleInput} from '../storage/session-lifecycle.js';
import {memoryPath,memoryScope} from '../storage/memory.js';
import {conversationRead} from './conversation-query.js';
import {mediaQuery,serveMedia} from './media.js';
import {terminalRoutes} from '../terminals/routes.js';
import {AccessLost,operatorScope} from '../storage/operator-scope.js';

const headers = {
  'Cache-Control':'no-store',
  'X-Content-Type-Options':'nosniff',
  'Referrer-Policy':'no-referrer',
  'Content-Security-Policy':"default-src 'self'; img-src 'self' blob: https: http:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
};

function localBrowser(app: FastifyInstance) {
  app.addHook('onRequest', async (request, reply) => {
    reply.headers(headers);
    const {host, origin} = request.headers;
    const port = request.raw.socket.localPort;
    if (host !== '127.0.0.1:' + port && host !== 'localhost:' + port) {
      return reply.code(403).send({error:'Use the local workspace address.'});
    }
    if ((origin !== undefined && origin !== 'http://' + host) || request.headers['sec-fetch-site'] === 'cross-site') {
      return reply.code(403).send({error:'Cross-site workspace access is unavailable.'});
    }
    if (request.method !== 'POST' && request.method !== 'PUT') return;
    const type = request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
    if (type === 'application/json') return;
    if (type !== 'multipart/form-data' || request.method !== 'POST' || request.routeOptions.url!=='/api/message'&&request.routeOptions.url!=='/api/missions/message') {
      return reply.code(415).send({error:'Expected application/json.'});
    }
    if (origin !== 'http://' + host) return reply.code(403).send({error:'Image uploads require a same-origin request.'});
  });
}

function staticFiles(app: FastifyInstance) {
  const root = fileURLToPath(new URL('../../../public/', import.meta.url));
  const types: Record<string,string> = {'.css':'text/css', '.html':'text/html', '.svg':'image/svg+xml', '.js':'text/javascript','.txt':'text/plain'};
  const assets = ['index.html', 'style.css', 'panels.css', 'request-observations.css', 'conversation.css', 'billing.css', 'capabilities.css', 'configuration.css', 'guidance.css', 'mission.css', 'mission-windows.css', 'mission-picker.css', 'mission-requests.css', 'mark.svg','terminal.css','assets/terminal/xterm.css',
    'assets/terminal/xterm-LICENSE.txt','assets/terminal/fit-LICENSE.txt',
    ...readdirSync(join(root, 'assets'), {recursive:true, encoding:'utf8'}).filter(name => name.endsWith('.js')).map(name => 'assets/' + name)];
  for (const file of assets) {
    app.get('/' + file, (request, reply) => reply.type(types[extname(file)]).send(createReadStream(join(root, file))));
  }
  for (const page of ['/', '/billing', '/capabilities', '/configuration', '/guidance', '/missions','/terminal',
    ...['conversation','sessions','requests','configuration','instructions','memory','billing','experience'].map(view=>'/missions/'+view)]) {
    app.get(page, (request, reply) => reply.type('text/html').send(createReadStream(join(root, 'index.html'))));
  }
}

type QueryValue = string | string[] | undefined;
type Query = {Querystring:Record<string,QueryValue>};
// A repeated URL parameter uses its first value, as in the existing HTTP API.
const first = (value: QueryValue) => Array.isArray(value) ? value[0] : value;

// A local HTTP handoff must retain the same drivers and Command Map lease.
export function application(initial:Workbench,chats=new ChatSessions(initial),commandMap?:MissionControl) {
  let workbench=initial;
  const app = Fastify({logger:false, bodyLimit:bufferLimits.MAX_STRING_LENGTH});
  localBrowser(app);
  // Loopback alone cannot distinguish local accounts. Only the launching
  // browser gets the private inspector link. Demo projects are synthetic.
  const inspectorKey=initial.demo?null:randomUUID();
  let resetting=false,writes=0,resetToken=randomUUID();
  app.addHook('preHandler',async(request,reply)=>{
    if(!request.routeOptions.url?.startsWith('/api/'))return;
    if(resetting)throw new Conflict('Project reset is in progress.');
    if((request.method==='POST'||request.method==='PUT')&&request.routeOptions.url!=='/api/project/reset'&&request.routeOptions.url!=='/api/terminals') {
      writes++;
      reply.raw.once('close',()=>{writes--;});
    }
  });
  app.register(multipart, {throwFileSizeLimit:false, limits:{fileSize:uploadLimit, fieldSize:uploadLimit}});
  app.setErrorHandler((error: Error & {statusCode?:number}, request, reply) => {
    reply.code(error.statusCode ?? 500).send({error:error.message});
  });
  staticFiles(app);
  terminalRoutes(app,initial.runtime.project,initial.runtime.binary,inspectorKey);
  app.addHook('onListen',async()=>{
    const address=app.server.address();
    if(address&&typeof address!=='string')workbench.agentReloadUrl='http://127.0.0.1:'+address.port+'/api/agent/reload';
  });
  const shutdown = new AbortController();
  const missions=missionRoutes(app,()=>workbench,shutdown.signal,commandMap);
  configurationRoutes(app,'/api',()=>chats.current,shutdown.signal);
  function capabilityScope(key:unknown){
    if(inspectorKey&&key!==inspectorKey)
      throw Object.assign(new Error('Use the private workspace link printed at startup to view Capabilities.'),{statusCode:403});
    return operatorScope(chats.current.runtime.project);
  }
  app.get('/api/capabilities/scope',async request=>capabilityScope(request.headers['x-echidna-inspector']));
  app.get<Query>('/api/capabilities',async request=>{
    const scope=capabilityScope(request.headers['x-echidna-inspector']);
    const {subject,since}=request.query;
    if(Object.keys(request.query).some(key=>key!=='subject'&&key!=='since')
      || (subject!==undefined && (typeof subject!=='string'||!/^(model|document|activity):[^\x00-\x1f]+$/.test(subject)))
      || (since!==undefined && (typeof since!=='string'||!/^\d+$/.test(since)||Number(since)>4294967295)))
      throw new BadRequest('Expected a visible subject and an optional snapshot generation.');
    const {runtime}=chats.current,session=runtime.session;
    const config=runtime.capabilityConfig;
    const args=['capabilities'];
    if(subject!==undefined)args.push('--subject='+subject);
    if(since!==undefined)args.push('--since='+since);
    const snapshot=await jsonCommand(runtime.binary,runtime.project,config,args);
    if(runtime!==chats.current.runtime||session!==runtime.session||config!==runtime.capabilityConfig||resetting)
      throw new Conflict('The current workspace changed. Read the new snapshot.');
    if(snapshot.schema_version!==1||!Array.isArray(snapshot.subjects))
      throw new Error('Expected an Echidna capabilities v1 snapshot.');
    operatorScope(runtime.project,undefined,scope);
    if(scope.id!==snapshot.scope)throw new AccessLost();
    // Only a locator. The target checks its own current visibility and uses
    // the original observations, independent of this snapshot's generation.
    return {...snapshot,operator_scope:scope,command_resource:session&&!snapshot.stale?
      {session_id:session,scope_ref:scope.id,schema_revision:2}:null};
  });
  app.get<Query>('/api/media',async(request,reply)=>{
    const session=mediaQuery(first(request.query.session));
    if(!workbench.archive.recents().some(row=>row.id===session))throw new BadRequest('Unknown Session.');
    workbench.archive.assertReadable(session);
    const source=mediaQuery(first(request.query.source));
    const file=await workbench.mediaFiles.read(workbench.runtime.binary,workbench.runtime.project,workbench.runtime.config,session,source);
    const blob=first(request.query.blob);if(blob!==undefined&&blob!==file.hash)throw new BadRequest('Media hash changed.');
    return serveMedia(request,reply,file,blob===file.hash);
  });
  app.addHook('onClose',async()=>{
    try{
      await chats.close();
      if(workbench!==initial)await workbench.runtime.close();
    }finally{await workbench.mediaFiles.close();}
  });
  app.post('/api/session/lifecycle',request=>chats.manage(sessionLifecycleInput(payload(request.body))));
  app.post('/api/project/reset',async request=>{
    const {project,confirm,token}=payload(request.body);
    const {runtime,archive,demo,agentReloadUrl}=workbench;
    if(confirm!=='reset' || project!==basename(runtime.project))throw new BadRequest('Confirm reset of the current Project.');
    if(token!==resetToken)throw new Conflict('The workspace has changed. Reopen Manage Sessions to confirm the current Project.');
    if(resetting||writes)throw new Conflict('Wait for pending workspace changes before resetting the Project.');
    const files=new ProjectFiles();
    resetting=true;
    try {
      await missions.service(request).releaseForReset(files);
      await chats.releaseForReset();
      const result=await jsonCommand(runtime.binary,runtime.project,runtime.config,['session','reset','--confirm-project',runtime.project]);
      if(result.command!=='session reset'||result.schema_version!==1||result.status!=='reset'||result.project_root!==runtime.project)
        throw new Error('Echidna did not confirm reset of this Project.');
      resetToken=randomUUID();
      try {
        await missions.close();
        await workbench.mediaFiles.close();
        archive.clearProject();
        // Leave shared subscriptions and files outside the private Web directories alone.
        for(const name of ['command','chat-definitions','session-configuration'])
          await rm(join(archive.directory,name),{recursive:true,force:true});
        const next=new Workbench(runtime.binary,runtime.project,runtime.config,archive,demo);
        next.agentReloadUrl=agentReloadUrl;
        workbench.events.projectReset();
        workbench=next;
        chats=new ChatSessions(next);
      } catch(cause) {
        throw new Error('Native history was cleared, but Web cleanup failed. Reopen Manage Sessions to retry reset. '+errorMessage(cause),{cause});
      }
      return {status:'reset',project};
    } finally {files.close();resetting=false;}
  });
  app.get<Query>('/api/composer', async request => {
    const chat=chats.current,settings=await chat.composer(first(request.query.session));
    return withCachedCatalogs(chat.runtime,chat.sharedResources,settings,first(request.query.catalogs));
  });
  app.put('/api/composer', async request => {
    const input=payload(request.body);
    return chats.current.composer(input.session,composerEdit(input));
  });
  app.get<Query & {Params:{id:string}}>('/api/guidance/:id', async request =>
    chats.current.guidanceDocument(request.query.session, request.params.id));
  app.put<{Params:{id:string}}>('/api/guidance/:id', async request => {
    const {session, text, revision} = payload(request.body);
    if (typeof text !== 'string' || typeof revision !== 'string') throw new BadRequest('Expected Markdown text and its revision.');
    return chats.current.guidanceDocument(session, request.params.id, {text, revision});
  });
  app.get<Query>('/api/state', async request => ({...chats.state(conversationRead(request.query)),resetToken}));
  app.post('/api/agent/reload',request=>{
    const input=payload(request.body);
    if(Object.keys(input).some(key=>key!=='session'&&key!=='manifest'))throw new BadRequest('Expected only session and an optional absolute manifest path.');
    return chats.reloadOwner(input.session).agentReload(input.session,input.manifest);
  });
  app.get<Query>('/api/agent/reload',request=>{
    const id=first(request.query.session);
    return chats.reloadOwner(id).agentReloadStatus(id);
  });
  app.get<Query>('/api/usage/tasks', async request => chats.current.taskUsage(first(request.query.session)));
  app.get<Query>('/api/usage/daily', async request => {
    const days = first(request.query.days) ?? '7', zone = first(request.query.time_zone) ?? 'UTC';
    if (days !== '7' && days !== '30') throw new BadRequest('Choose a range of 7 or 30 days.');
    try { new Intl.DateTimeFormat('en', {timeZone:zone}); }
    catch (error) {
      if (error instanceof RangeError) throw new BadRequest('Choose a valid time zone.');
      throw error;
    }
    return workbench.archive.dailyUsage(Number(days), zone);
  });
  app.get('/api/events', (request, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, {...headers, 'Content-Type':'text/event-stream'});
    workbench.events.subscribe(reply.raw);
  });
  let closing = false;
  app.addHook('preClose', async () => {
    closing = true;
    workbench.agentReloadUrl=null;
    shutdown.abort();
    chats.beginShutdown();
    workbench.events.close();
  });
  app.addHook('onResponse', async () => {
    // server.close() reaps sockets already idle at shutdown. A pending CLI reply
    // can leave its socket idle later, with an entire keep-alive interval left.
    if (closing) app.server.closeIdleConnections();
  });
  app.get<Query>('/api/session/preview',async request=>{
    const session=first(request.query.session);
    if(!session||!workbench.runtime.history.sessions.has(session))throw new BadRequest('Unknown Session.');
    workbench.archive.assertReadable(session);
    if(workbench.archive.status(session)!=='active')throw new BadRequest('Restore this archived Session before opening it.');
    return {session,messages:workbench.runtime.history.preview(session)};
  });
  app.post('/api/session', async request => {
    const input=payload(request.body),{id,reopen,revision}=input,cursor=conversationRead(input);
    if (id !== null && typeof id !== 'string') throw new BadRequest('Expected a session ID or null for a new session.');
    if (reopen !== undefined && typeof reopen !== 'boolean') throw new BadRequest('Expected a boolean reopen flag.');
    if (revision !== undefined && typeof revision !== 'string') throw new BadRequest('Expected the settings revision.');
    return chats.switch(id,reopen===true,revision,cursor);
  });
  app.post('/api/session/stop',request=>chats.current.stopTurn(payload(request.body).session));
  app.post('/api/message', async request => {
    if (request.isMultipart()) {
      await withImage(request, data => chats.current.send(data.session, data.text, data.image));
    } else {
      const {session,text} = payload(request.body);
      if (typeof text !== 'string') throw new BadRequest('Expected a text message.');
      const reload=/^\/agent reload(?: (\/[^\r\n\0]*))?$/.exec(text);
      if(reload&&reload[0]===text&&(!reload[1]||reload[1].trim()===reload[1]))await chats.current.agentReload(session,reload[1]);
      else await chats.current.send(session, text);
    }
    return {ok:true};
  });
  app.get<Query>('/api/request', async (request, reply) => {
    return workbench.archive.request(chats.current.runtime.session, first(request.query.id) ?? '')
      ?? reply.code(404).send({error:'Request not found in the active session.'});
  });
  app.get<Query>('/api/command-output', async (request, reply) => {
    const child = commandChild(first(request.query.child));
    const source=chats.current;
    const result=await source.output(first(request.query.session), first(request.query.call) ?? '', child,request.query.preview==='1');
    if(source!==chats.current||resetting)throw new Conflict('The active Session changed.');
    return result??reply.code(404).send({error:'No retained output record for this command.'});
  });
  app.get<Query>('/api/command-receipts', async request => {
    const source=chats.current;
    const report=await source.commandHistory(first(request.query.session),request.query.check==='1');
    if(source!==chats.current||resetting)throw new Conflict('The active Session changed.');
    return report;
  });
  app.get<Query>('/api/memory', async request => chats.current.document(memoryScope(first(request.query.scope)), undefined, first(request.query.path)));
  app.put('/api/memory', async request => {
    const {scope, session, text, revision, path} = payload(request.body);
    if (typeof text !== 'string' || typeof revision !== 'string') throw new BadRequest('Expected Markdown text and its document revision.');
    return chats.current.document(memoryScope(scope), {session,text,revision}, memoryPath(path));
  });
  return Object.assign(app,{launchFragment:inspectorKey?'#inspector='+inspectorKey:''});
}
