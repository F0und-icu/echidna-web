import {constants, readFileSync} from 'node:fs';
import type {McpInventory, McpRegistration, McpScope, McpServer} from '../../shared/settings.js';
import {BadRequest} from '../errors.js';
import {directoryFlags, hasCode, ProjectFiles} from './project-files.js';

function table(value:unknown): value is Record<string,unknown> {
  return value!==null && typeof value==='object' && !Array.isArray(value);
}

function registration(value:unknown):McpRegistration|null {
  if(value===null)return null;
  if(!table(value)||typeof value.version!=='number'||!Number.isSafeInteger(value.version)||value.version<1||
     typeof value.enabled!=='boolean')throw new BadRequest('Invalid MCP registration in mcp.json.');
  const {version,enabled,config}=value;
  if(config==null)return {version,enabled,endpoint:null};
  if(!table(config)||(config.protocol_version!=='2025-11-25'&&config.protocol_version!=='2026-07-28')||
     (typeof config.command==='string')===(typeof config.url==='string'))throw new BadRequest('Invalid MCP transport in mcp.json.');
  // Launch settings can contain credentials. Only project the fields used in the list.
  return {version,enabled,endpoint:{transport:typeof config.command==='string'?'stdio':'http',protocol:config.protocol_version}};
}

function registry(files:ProjectFiles,control:number,scope:McpScope):Pick<McpInventory,'version'|'servers'> {
    let fd:number;
    try {fd=files.entry(control,'mcp.json',constants.O_RDONLY);}
    catch(error) {
      if(hasCode(error,'ENOENT'))return {version:0,servers:[]};
      throw error;
    }
    const bytes=readFileSync(fd);
    let data:unknown;
    try {data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
    catch(cause) {throw new BadRequest('Invalid '+scope+' MCP registry. Check mcp.json.',{cause});}
    if(!table(data)||typeof data.version!=='number'||!Number.isSafeInteger(data.version)||data.version<0||
       !table(data.applied)||!table(data.pending))throw new BadRequest('Invalid '+scope+' MCP registry. Check mcp.json.');
    const servers:McpServer[]=[];
    for(const name of new Set([...Object.keys(data.applied),...Object.keys(data.pending)])) {
      if(!/^[A-Za-z0-9_-]{1,32}$/.test(name))throw new BadRequest('Invalid MCP server name in mcp.json.');
      const server:McpServer={name,scope};
      if(Object.hasOwn(data.applied,name))server.applied=registration(data.applied[name]);
      if(Object.hasOwn(data.pending,name))server.pending=registration(data.pending[name]);
      servers.push(server);
    }
    return {version:data.version,servers};
}

export function projectMcp(project:string,session?:string):Pick<McpInventory,'version'|'servers'> {
  const files=new ProjectFiles();
  try {
    const control=files.control(project);
    const shared=registry(files,control,'project');
    if(session!==undefined) {
      const sessions=files.entry(control,'sessions',directoryFlags);
      const current=files.entry(sessions,session,directoryFlags);
      shared.servers.push(...registry(files,current,'session').servers);
    }
    return shared;
  } finally {files.close();}
}
