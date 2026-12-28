import type {FastifyInstance,FastifyRequest} from 'fastify';
import {readFile} from 'node:fs/promises';
import {basename} from 'node:path';
import type {Workbench} from '../workbench.js';
import {BadRequest} from '../errors.js';
import {MissionControl} from './controller.js';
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
  const service=(request:FastifyRequest)=>control??=new MissionControl(workbench(),'http://'+request.headers.host);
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
  app.get<{Querystring:Record<string,unknown>}>('/api/missions/graph',request=>service(request).graph(optionalText(request.query.mission,'a mission ID')));
  app.get('/api/missions/sidebar',request=>service(request).sidebar());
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
  app.post('/api/missions/command',request=>service(request).command(request.body));
  app.post<{Querystring:Record<string,unknown>}>('/api/missions/message',async request=>{
    await withImage(request,data=>service(request).sendAttachment(text(request.query.worker,'a worker ID'),data.session,data.text,data.image).then(()=>{}));
    return {ok:true};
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
    if(request.query.inline==='true')return serveMedia(request,reply,await service(request).artifactMedia(text(request.query.report,'a report ID'),index),true);
    const artifact=await service(request).artifact(text(request.query.report,'a report ID'),index);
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
  return {service,async close(){await control?.close();control=undefined;}};
}
