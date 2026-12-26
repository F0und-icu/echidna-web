import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {basename} from 'node:path';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {TerminalInventory} from '../../shared/terminal.js';
import {BadRequest,Conflict} from '../errors.js';
import {payload} from '../http/configuration-routes.js';
import {operatorScope} from '../storage/operator-scope.js';
import {remaining} from './slots.js';
import {UserTerminal} from './terminal.js';

const ps=promisify(execFile);
async function shellMemory(terminals:UserTerminal[]){
  const live=terminals.map(t=>t.snapshot()).filter(t=>t.state==='live'&&t.pid!==null);
  const amounts:Record<string,number>={};
  if(!live.length)return amounts;
  try{
    const {stdout}=await ps('/bin/ps',['-p',live.map(t=>t.pid).join(','),'-o','pid=,rss=']);
    for(const line of stdout.trim().split('\n')){
      const [pid,kb]=line.trim().split(/\s+/).map(Number);
      const t=live.find(item=>item.pid===pid);
      if(t&&Number.isFinite(kb))amounts[t.id]=kb*1024;
    }
  }catch(error){
    // ps returns 1 when every listed shell has exited between observations.
    if(!(error instanceof Error&&'code' in error&&error.code===1))throw error;
  }
  return amounts;
}

export function terminalRoutes(app:FastifyInstance,project:string,binary:string,privateKey:string|null){
  const sessions=new Map<string,UserTerminal>();
  let authority:ReturnType<typeof operatorScope>|undefined;
  function access(request:FastifyRequest){
    if(!privateKey||request.headers['x-echidna-inspector']!==privateKey)
      throw Object.assign(new Error(privateKey?'Open the private Terminal link printed at startup.':'Interactive terminals are unavailable in the shared demo.'),{statusCode:403});
    try{
      authority=operatorScope(project,undefined,authority);
      return authority.id;
    }catch(error){
      // Regaining access requires a new explicit attachment, even for the
      // same local operator. Do not destroy the user's running process.
      for(const terminal of sessions.values())terminal.revoke();
      throw error;
    }
  }
  function get(id:unknown){
    if(typeof id!=='string'||!sessions.has(id))throw new Conflict('This terminal no longer belongs to the local workspace.');
    return sessions.get(id)!;
  }
  app.get('/api/terminals',async(request):Promise<TerminalInventory>=>{
    const scope=access(request);
    const shells=await shellMemory([...sessions.values()]);
    access(request);
    return {project:basename(project),scope_ref:scope,source:'native_pty',...remaining(scope),
      workbenchBytes:process.memoryUsage().rss,shells,terminals:[...sessions.values()].map(t=>t.snapshot())};
  });
  app.post('/api/terminals',{bodyLimit:128*1024},async request=>{
    const scope=access(request);
    const {action,id,lease,name,after,text,cols,rows,confirm}=payload(request.body);
    if(action==='create'){
      if(typeof name!=='string'||!name.trim()||name.length>64||/[\x00-\x1f]/.test(name))throw new BadRequest('Choose a terminal name of 1–64 characters.');
      const terminal=new UserTerminal(binary,project,scope,name.trim());
      sessions.set(terminal.id,terminal);
      void terminal.ended.then(()=>{
        // Keep the most recent exits, even when old shells outlive newer ones.
        sessions.delete(terminal.id);
        sessions.set(terminal.id,terminal);
        const history=[...sessions.values()].filter(t=>!t.active);
        for(const item of history.slice(0,-8))sessions.delete(item.id);
      });
      await terminal.ready();
      access(request);
      return terminal.attach();
    }
    const terminal=get(id);
    switch(action){
      case 'attach':return terminal.attach();
      case 'detach':terminal.detach(lease);return {ok:true};
      case 'history':return terminal.history();
      case 'close':{
        if(terminal.active&&confirm!==id)throw new BadRequest('Confirm the selected terminal before closing it.');
        const closed=await terminal.close();access(request);return closed;
      }
      case 'read':{
        if(typeof after!=='number'||!Number.isSafeInteger(after)||after<0)throw new BadRequest('Expected a byte offset.');
        const reply=await terminal.read(lease,after);
        access(request);return reply;
      }
      case 'resize':
        if(typeof cols!=='number'||!Number.isInteger(cols)||cols<2||cols>1024||
           typeof rows!=='number'||!Number.isInteger(rows)||rows<1||rows>512)throw new BadRequest('Invalid terminal dimensions.');
        await terminal.send(lease,{action,cols,rows});break;
      case 'write':
        if(typeof text!=='string'||!text||Buffer.byteLength(text)>32768)throw new BadRequest('Enter at most 32 KiB at a time.');
        await terminal.send(lease,{action,text});break;
      default:throw new BadRequest('Unknown terminal operation.');
    }
    return {ok:true};
  });
  app.addHook('preClose',async()=>{
    await Promise.all([...sessions.values()].map(terminal=>terminal.close()));
  });
}
