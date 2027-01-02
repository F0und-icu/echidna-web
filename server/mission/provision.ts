import {execFile} from 'node:child_process';
import {mkdir,readFile,writeFile,realpath,rm,stat} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {stringify} from 'smol-toml';
import type {Worker} from '../../shared/mission.js';
import {configTable,parseConfig,rebasePaths} from '../config.js';
import {BadRequest} from '../errors.js';

const exec=promisify(execFile);
const assets=fileURLToPath(new URL('../../../assets/mission/',import.meta.url));
export const controlCli=fileURLToPath(new URL('./control.js',import.meta.url));

export async function provision(root:string,binary:string,sourceConfig:string,input:{
  id:string;name:string;purpose:string;commander:boolean;persona?:string;methods?:string;definition?:string;rsi:boolean;
}):Promise<Worker> {
  const directory=join(root,'workers',input.id),project=join(directory,'project'),definition=join(directory,'definition');
  await mkdir(directory,{mode:0o700});
  try {
  await mkdir(project,{mode:0o700});
  await exec(binary,['init'],{cwd:project});
  let manifest:string;
  if(input.definition) {
    manifest=await realpath(input.definition);
    if((await stat(manifest)).isDirectory())manifest=join(manifest,'agent.toml');
    const source=parseConfig(await readFile(manifest));
    if(source.id!==input.id||configTable(source.context).memory!=='agent')throw new BadRequest('A persistent worker requires the same Agent ID and agent-scoped memory in its definition.');
    const command=configTable(source.tools).run_command;
    if(command!=='direct'&&command!=='deferred')throw new BadRequest('A coordinated worker must expose run_command to use the local control CLI.');
  }
  else {
    await mkdir(definition,{mode:0o700});
    const persona=await readFile(join(assets,input.commander?'commander.md':'worker.md'),'utf8')+
      (input.persona?'\n\n## Specialist role\n'+input.persona:'');
    await writeFile(join(definition,'persona.md'),persona+'\n\nAssigned expertise: '+input.purpose+'\n');
    await writeFile(join(definition,'work.md'),await readFile(join(assets,'work.md')));
    await writeFile(join(definition,'capability.md'),await readFile(join(assets,'operations.md')));
    await writeFile(join(definition,'methods.md'),input.methods??'Use direct evidence, scoped checks and concise sourced memory.\n');
    const tools=Object.fromEntries(['read_file','read_files','list_files','search_files','write_file','apply_patch',
      'run_command','run_commands','view_image','http_request','tool_search','memory_read','memory_write','inspect_project'].map(name=>[name,'direct']));
    for(const name of ['start_pty','input_pty','poll_pty','resize_pty','stop_pty'])tools[name]='deferred';
    const config={schema_version:1,id:input.id,name:input.name,
      instructions:{persona_file:'persona.md',work_file:'work.md',method_files:['capability.md','methods.md']},
      context:{personal:'configured',project:'configured',memory:'agent'},tools,
      ...(input.rsi?{rsi:{persona:true,methods:true,improvement:true}}:{})};
    manifest=join(definition,'agent.toml');
    await writeFile(manifest,stringify(config));
  }
  const source=await realpath(sourceConfig),config=parseConfig(await readFile(source));
  rebasePaths(config,dirname(source));
  config.agent_definition=manifest;
  const path=join(directory,'provider.toml');
  await writeFile(path,stringify(config),{mode:0o600});
  await exec(binary,['--config',path,'agent','check',manifest],{cwd:project});
  const version=await exec(binary,['--version'],{cwd:project});
  const help=await exec(binary,['--help'],{cwd:project});
  await writeFile(join(project,'echidna-capabilities.txt'),version.stdout+'\n'+help.stdout);
  return {id:input.id,name:input.name,purpose:input.purpose,commander:input.commander,project:await realpath(project),
    definition:manifest,config:path,session:null,sessions:[],created:new Date().toISOString()};
  } catch(error) {await rm(directory,{recursive:true,force:true});throw error;}
}

export async function writeContext(worker:Worker,origin:string,sourceProject:string) {
  await writeFile(join(worker.project,'command-context.json'),JSON.stringify({version:1,origin,worker:worker.id,
    sourceProject,...(!worker.commander?{ptyEvidenceArgv:['python3',join(assets,'record-terminal.py')]}:{}),
    argv:[process.execPath,controlCli,'--context',resolve(worker.project,'command-context.json')]},null,2),{mode:0o600});
}
