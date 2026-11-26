import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const run=promisify(execFile);

export function proxyEnvironment(env:NodeJS.ProcessEnv,description:string):NodeJS.ProcessEnv {
  const settings=new Map([...description.matchAll(/^  (\w+) : (.+)$/gm)].map(match=>[match[1],match[2].trim()]));
  const result:NodeJS.ProcessEnv={...env};
  for(const protocol of ['HTTP','HTTPS']){
    if(env[protocol+'_PROXY']||env[protocol.toLowerCase()+'_proxy']||env.ALL_PROXY||env.all_proxy||settings.get(protocol+'Enable')!=='1')continue;
    const host=settings.get(protocol+'Proxy'),port=Number(settings.get(protocol+'Port'));
    if(!host||!Number.isInteger(port)||port<1||port>65535)throw new Error('The macOS '+protocol+' proxy has an invalid host or port.');
    const address=new URL('http://'+(host.includes(':')?'['+host+']':host)+':'+port);
    result[protocol+'_PROXY']=address.origin;
  }
  const bypass=[env.no_proxy,env.NO_PROXY,'127.0.0.1','localhost','::1'].filter(Boolean).join(',');
  result.NO_PROXY=result.no_proxy=bypass;
  return result;
}

export async function systemProxyEnvironment(env:NodeJS.ProcessEnv):Promise<NodeJS.ProcessEnv> {
  if(process.platform!=='darwin')return {...env};
  const {stdout}=await run('/usr/sbin/scutil',['--proxy']);
  return proxyEnvironment(env,stdout);
}
