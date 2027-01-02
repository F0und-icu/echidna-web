import type {FastifyInstance,FastifyRequest} from 'fastify';
import {readFile} from 'node:fs/promises';
import {basename,dirname} from 'node:path';
import type {Workbench} from '../workbench.js';
import {BadRequest,Conflict} from '../errors.js';
import {MissionControl,savedSidebar} from './controller.js';
import {reportArtifact,retainedArtifact,reviewHandoff} from './reports.js';
import {MissionStore} from './store.js';
import {KnowledgeIndex} from './knowledge.js';
import {optionalText,text} from './input.js';
import {commandChild} from '../storage/command-output.js';
import {terminalSelection} from '../terminals/observations.js';
import {configurationRoutes,payload} from '../http/configuration-routes.js';
import {sessionLifecycleInput} from '../storage/session-lifecycle.js';
import {memoryPath,memoryScope} from '../storage/memory.js';
import {catalogRefresh} from '../cli/model-catalog.js';
import {conversationRead} from '../http/conversation-query.js';
import {readCapabilities} from '../http/capabilities.js';
import {mediaQuery,serveMedia} from '../http/media.js';
import {withImage} from '../http/image-upload.js';

export function missionRoutes(app:FastifyInstance,workbench:()=>Workbench,shutdown:AbortSignal,control?:MissionControl) {
  let saved:{directory:string;index:KnowledgeIndex}|undefined;
  const service=(request:FastifyRequest)=>{
    saved=undefined;
    return control??=new MissionControl(workbench(),'http://'+request.headers.host);
  };
  const knowledge=()=>{
    if(control)return control.knowledge();
    const current=workbench(),directory=current.archive.directory,snapshot=MissionStore.snapshot(directory);
    if(saved?.directory!==directory||saved.index.revision!==snapshot.revision)
      saved={directory,index:new KnowledgeIndex(snapshot.revision,basename(current.runtime.project),snapshot.data)};
    return saved.index;
  };
  app.get<{Querystring:Record<string,unknown>}>('/api/knowledge',async(request,reply)=>{
    const graph=knowledge();
    const view=optionalText(request.query.view,'a knowledge view');
    if(view&&view!=='reasoning'&&view!=='library')throw new BadRequest('Unknown knowledge view.');
    if(request.query.after===String(graph.revision))return reply.code(204).send();
    return graph.view(optionalText(request.query.task,'a task ID'),optionalText(request.query.mission,'a mission ID'),view);
  });
  const configuration=(request:FastifyRequest,write:boolean)=>{
    const query=request.query as Record<string,unknown>;
    return service(request).configurationWorkbench(text(query.worker,'a worker ID'),text(query.session,'a Session ID'),write);
  };
  configurationRoutes(app,'/api/missions/configuration',configuration,shutdown);
  app.post('/api/missions/session/lifecycle',request=>{
    const input=payload(request.body);
    return service(request).manageSession(text(input.worker,'a worker ID'),sessionLifecycleInput(input));
  });
  app.post('/api/missions/configuration/session',async request=>{
    const {id,reopen,revision}=payload(request.body);
    if(typeof id!=='string'||reopen!==true)throw new BadRequest('Reopen the selected current Session to apply its settings.');
    if(revision!==undefined&&typeof revision!=='string')throw new BadRequest('Expected the settings revision.');
    const target=await configuration(request,true);
    await target.switch(id,true,revision);
    return {ok:true};
  });
  app.get<{Querystring:Record<string,unknown>}>('/api/missions/billing',request=>service(request).billing(text(request.query.worker,'a worker ID'),text(request.query.session,'a Session ID')));
  app.get<{Querystring:Record<string,unknown>}>('/api/missions/requests',request=>service(request).requests(text(request.query.worker,'a worker ID'),text(request.query.session,'a Session ID')));
  app.get<{Querystring:Record<string,unknown>}>('/api/missions/request',async(request,reply)=>
    service(request).request(text(request.query.worker,'a worker ID'),text(request.query.session,'a Session ID'),text(request.query.id,'a request ID'))
      ?? reply.code(404).send({error:'No request record belongs to this Session.'}));
  app.get('/api/missions',request=>service(request).snapshot());
  app.get<{Querystring:Record<string,unknown>}>('/api/missions/graph-changes',request=>{
    const cursor=request.query.after;
    if(typeof cursor!=='string'||!/^\d+$/.test(cursor)||!Number.isSafeInteger(Number(cursor)))throw new BadRequest('Use a nonnegative graph cursor.');
    return MissionStore.graphChanges(workbench().archive.directory,text(request.query.mission,'a mission ID'),Number(cursor));
  });
  app.get<{Querystring:Record<string,unknown>}>('/api/missions/handoff',request=>
    reviewHandoff(MissionStore.snapshot(workbench().archive.directory).data,text(request.query.report,'a report ID')));
  app.get<{Querystring:Record<string,unknown>}>('/api/missions/graph',request=>service(request).graph(optionalText(request.query.mission,'a mission ID')));
  app.get('/api/missions/sidebar',()=>control?control.sidebar():savedSidebar(workbench().archive.directory));
  app.get<{Querystring:Record<string,unknown>}>('/api/missions/composer',request=>service(request).settings(
    text(request.query.worker,'a worker ID'),optionalText(request.query.catalogs,'a catalog role')));
  app.get<{Querystring:Record<string,unknown>}>('/api/missions/models',request=>service(request).models(text(request.query.provider,'a provider ID'),
    optionalText(request.query.worker,'a worker ID'),catalogRefresh(request.query.refresh)));
  app.get<{Querystring:Record<string,unknown>}>('/api/missions/memory',request=>service(request).memory(text(request.query.worker,'a worker ID'),
    memoryScope(request.query.scope??'agent'),memoryPath(request.query.path)));
  app.get<{Querystring:Record<string,unknown>}>('/api/missions/guidance',request=>request.query.operating==='true'
    ? service(request).operatingGuide(text(request.query.worker,'a worker ID'))
    : service(request).guidance(text(request.query.worker,'a worker ID'),optionalText(request.query.document,'a document ID')));
  app.get('/api/missions/help',async()=>({version:1,guide:await readFile(new URL('../../../assets/mission/capability.md',import.meta.url),'utf8')}));
  app.get<{Querystring:Record<string,unknown>}>('/api/missions/model-operation',request=>
    MissionStore.modelOperation(workbench().archive.directory,text(request.query.id,'an operation ID')));
  app.post('/api/missions/command',(request,reply)=>service(request).command(request.body,()=>{
    if(reply.raw.destroyed)throw new Conflict('The caller disconnected before the model configuration step.');
  }));
  app.post<{Querystring:Record<string,unknown>}>('/api/missions/message',async request=>{
    const receipt=await withImage(request,data=>service(request).sendAttachment(text(request.query.worker,'a worker ID'),data.session,data.text,data.image));
    return {ok:true,...receipt};
  });
  app.get<{Querystring:Record<string,unknown>}>('/api/missions/capabilities',request=>{
    const {worker,session,...query}=request.query;
    const id=text(worker,'a worker ID'),selected=text(session,'a Session ID'),control=service(request);
    return readCapabilities(query,()=>control.capabilityTarget(id,selected));
  });
  app.get<{Querystring:Record<string,unknown>}>('/api/missions/agent-terminals',request=>{
    const worker=text(request.query.worker,'a worker ID'),session=text(request.query.session,'a Session ID');
    return service(request).terminals(worker,session,terminalSelection(request.query));
  });
  app.get<{Querystring:Record<string,unknown>}>('/api/missions/command-receipts',request=>{
    const worker=text(request.query.worker,'a worker ID'),session=text(request.query.session,'a Session ID');
    return request.query.check==='1'?service(request).outputScope(worker,session):service(request).commandHistory(worker,session);
  });
  app.get<{Querystring:Record<string,unknown>}>('/api/missions/output',async(request,reply)=>{
    const query=request.query;
    const worker=text(query.worker,'a worker ID'),session=text(query.session,'a Session ID');
    if(query.check==='1')return service(request).outputScope(worker,session);
    if(query.list!==undefined&&query.list!=='true')throw new BadRequest('Use list=true to read retained subcommands.');
    return await service(request).output(worker,session,text(query.call,'a tool call ID'),commandChild(query.child),query.list==='true',query.preview==='1')
      ?? reply.code(404).send({error:'No retained output record for this command.'});
  });
  app.get<{Querystring:Record<string,unknown>}>('/api/missions/artifact',async(request,reply)=>{
    const index=Number(request.query.index);
    if(!Number.isSafeInteger(index)||index<0)throw new BadRequest('Choose an artifact index.');
    const report=text(request.query.report,'a report ID'),current=workbench();
    const original=()=>reportArtifact(control?control.store.read():MissionStore.snapshot(current.archive.directory).data,report,index);
    if(request.query.inline==='true') {
      const artifact=original();
      const file=await current.mediaFiles.read(current.runtime.binary,dirname(artifact.snapshot),current.runtime.config,'report:'+report,basename(artifact.snapshot));
      if(file.hash!==artifact.hash||file.bytes!==artifact.bytes)throw new Conflict('The retained report artifact does not match its submitted hash.');
      return serveMedia(request,reply,{...file,name:basename(artifact.path)},true);
    }
    const artifact=await (control?control.artifact(report,index):retainedArtifact(original()));
    return reply.type('application/octet-stream').header('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(basename(artifact.path))).send(artifact.bytes);
  });
  app.get<{Querystring:Record<string,unknown>}>('/api/missions/media',async(request,reply)=>{
    const query=request.query,file=await service(request).media(text(query.worker,'a worker ID'),text(query.session,'a Session ID'),mediaQuery(query.source));
    if(query.blob!==undefined&&query.blob!==file.hash)throw new BadRequest('Media hash changed.');
    return serveMedia(request,reply,file,query.blob===file.hash);
  });
  app.get<{Querystring:Record<string,unknown>}>('/api/missions/inspect',request=>{
    if(request.query.summary==='1')return service(request).inspectSummary(text(request.query.worker,'a worker ID'),optionalText(request.query.session,'a Session ID'));
    return service(request).inspect(text(request.query.worker,'a worker ID'),optionalText(request.query.session,'a Session ID'),conversationRead(request.query));
  });
  app.get<{Querystring:Record<string,unknown>}>('/api/missions/wait',async(request,reply)=>{
    const after=Number(request.query.after??0),timeout=Number(request.query.timeout??30);
    if(!Number.isSafeInteger(after)||after<0||!Number.isFinite(timeout)||timeout<0||timeout>45)throw new BadRequest('Use a nonnegative event cursor and a wait between 0 and 45 seconds.');
    const aborted=new AbortController();
    const abort=()=>aborted.abort();reply.raw.once('close',abort);
    try{return await service(request).wait(after,optionalText(request.query.mission,'a mission ID'),timeout,aborted.signal);}
    finally{reply.raw.off('close',abort);}
  });
  app.addHook('preClose',async()=>{control?.beginShutdown();});
  app.addHook('onClose',async()=>{await control?.close();});
  return {service,knowledge,async close(){await control?.close();control=undefined;saved=undefined;}};
}
