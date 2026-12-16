import type {FastifyInstance,FastifyRequest} from 'fastify';
import {Readable} from 'node:stream';
import type {Workbench} from '../workbench.js';
import {BadRequest,errorMessage} from '../errors.js';
import {deferred} from '../cli/process.js';
import type {SettingsScope} from '../../shared/settings.js';
import {catalogRefresh} from '../cli/model-catalog.js';

export function payload(input:unknown):Record<string,unknown> {
  if(!input||typeof input!=='object'||Array.isArray(input))throw new BadRequest('Expected a JSON object.');
  return input as Record<string,unknown>;
}
type Query={Querystring:Record<string,string|string[]|undefined>};
const first=(value:string|string[]|undefined)=>Array.isArray(value)?value[0]:value;
function settingsScope(value:unknown):SettingsScope {
  if(value===undefined||value==='session')return 'session';
  if(value==='resources')return 'resources';
  throw new BadRequest('Choose Session settings or Shared resources.');
}

// Both the Overview and the commander editor use the same configuration and OAuth owners.
export function configurationRoutes(app:FastifyInstance,prefix:string,
    select:(request:FastifyRequest,write:boolean)=>Workbench|Promise<Workbench>,shutdown:AbortSignal) {
  app.get<Query>(prefix+'/models',async request=>{
    const provider=first(request.query.provider);
    if(!provider)throw new BadRequest('Choose a provider for the model catalog.');
    return (await select(request,false)).models(first(request.query.session),provider,catalogRefresh(first(request.query.refresh)));
  });
  app.get<Query>(prefix+'/subscription',async request=>{
    const provider=first(request.query.provider);
    if(!provider)throw new BadRequest('Choose a subscription provider.');
    return (await select(request,false)).subscription(first(request.query.session),provider,shutdown);
  });
  app.post(prefix+'/subscription/login',async(request,reply)=>{
    const {session,provider,revision,kind,create=false,presentation='link'}=payload(request.body);
    if(typeof provider!=='string'||!provider||typeof revision!=='string')throw new BadRequest('Expected the provider and settings revision.');
    if((kind!==undefined&&kind!=='chatgpt_subscription'&&kind!=='codex_subscription')||typeof create!=='boolean'||presentation!=='link')throw new BadRequest('Expected a subscription sign-in link request.');
    const workbench=await select(request,true),client=new AbortController(),link=deferred<string>();
    reply.raw.once('close',()=>client.abort());
    const result=workbench.login(session,{provider,revision,kind,create},AbortSignal.any([client.signal,shutdown]),link.resolve);
    const authorizeUrl=await Promise.race([link.promise,result.then(()=>{throw new Error('Missing subscription sign-in link.');})]);
    async function* frames(){
      yield JSON.stringify({authorizeUrl})+'\n';
      try{yield JSON.stringify({status:await result})+'\n';}
      catch(error){yield JSON.stringify({error:errorMessage(error)})+'\n';}
    }
    return reply.type('application/x-ndjson').send(Readable.from(frames()));
  });
  app.post(prefix+'/subscription/logout',async request=>{
    const {session,provider,revision}=payload(request.body);
    if(typeof provider!=='string'||!provider||typeof revision!=='string')throw new BadRequest('Expected the provider and settings revision.');
    return (await select(request,true)).logout(session,provider,revision,shutdown);
  });
  app.get<Query>(prefix+'/settings',async request=>(await select(request,false)).settings(first(request.query.session),undefined,settingsScope(first(request.query.scope))));
  app.put(prefix+'/settings',async request=>{
    const {session,revision,changes,scope}=payload(request.body);
    if(typeof revision!=='string')throw new BadRequest('Expected the settings revision.');
    return (await select(request,true)).settings(session,{revision,changes},settingsScope(scope));
  });
  app.get<Query>(prefix+'/mcp/servers',async request=>(await select(request,false)).mcpServers(first(request.query.session)));
  app.post(prefix+'/mcp/test',async request=>{
    const {session,revision,server,changes}=payload(request.body);
    if(typeof revision!=='string'||typeof server!=='string'||!/^[A-Za-z0-9_-]{1,32}$/.test(server))throw new BadRequest('Expected an MCP server name and settings revision.');
    return (await select(request,true)).testMcp(session,revision,server,changes);
  });
  app.get<Query>(prefix+'/guidance',async request=>(await select(request,false)).guidanceCatalog(first(request.query.session)));
  app.get<Query>(prefix+'/guidance/operating',async request=>(await select(request,false)).operatingGuide(first(request.query.session)));
}
