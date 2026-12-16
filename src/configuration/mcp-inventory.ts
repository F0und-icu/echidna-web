import type {McpInventory, McpServer} from '../../shared/settings.js';
import {api} from '../api.js';
import {icon, loadingPreview, node} from '../dom.js';
import {action} from './fields.js';

const labels={ready:'Ready',closed:'Closed',unknown:'Unknown',disconnected:'Disconnected',
  applied:'Applied',disabled:'Disabled',removed:'Removed',pending:'Pending',missing:'Not loaded'};
const transports={stdio:'Stdio',http:'HTTP'};

function status({active,applied,pending}:McpServer, session:McpInventory['session']) {
  if(active)return active.enabled?active.connection:'disabled';
  if(!applied)return pending===undefined?'removed':'pending';
  if(!applied.enabled)return 'disabled';
  return session==='running'?'missing':'applied';
}

function serverCard(server:McpServer, session:McpInventory['session']) {
  const {name,applied,pending,active}=server;
  const row=node('li','mcp-server'),mark=node('span','mcp-symbol'),info=node('div','mcp-info');
  const saved=applied??pending,endpoint=active??saved?.endpoint;
  mark.append(icon(!endpoint?'project':endpoint.transport==='stdio'?'terminal':'domains'));
  const identity=node('div','mcp-identity'),meta=node('div','mcp-meta');
  const version=active?.version??saved?.version;
  identity.append(node('strong','',name),node('span','mcp-source',version===0?'Session':'Project'));
  if(endpoint)meta.append(node('span','',transports[endpoint.transport]),node('span','',endpoint.protocol));
  else meta.append(node('span','','Session override'));
  if(version)meta.append(node('span','','v'+version));
  if(active?.enabled)meta.append(node('span','',active.tools+(active.tools===1?' tool':' tools')));
  info.append(identity,meta);
  const state=status(server,session);
  const badge=node('span','mcp-badge',labels[state]);
  badge.dataset.state=state;
  row.append(mark,info,badge);

  const notes:string[]=[];
  if(active&&applied&&active.version!==applied.version)notes.push('Project v'+applied.version+(applied.enabled?' applied':' disabled'));
  if(active&&!applied&&(active.version>0||applied===null))notes.push('Removed from project');
  if(state==='missing')notes.push('No connection in this session');
  if(pending===null)notes.push('Removal pending');
  else if(pending) {
    const transport=pending.endpoint&&pending.endpoint.transport!==endpoint?.transport?' · '+transports[pending.endpoint.transport]:'';
    notes.push('Pending v'+pending.version+transport+(pending.enabled?'':' · Disabled'));
  }
  if(notes.length) {
    const note=node('p','mcp-note',notes.join(' · ')+'. ');
    note.append('Ask the Agent to run ',node('code','','mcp_reload'),'.');
    row.append(note);
  }
  return row;
}

export function mcpInventory(url:string,projectOnly=false) {
  const root=node('section','mcp-inventory'),header=node('header'),list=node('div','mcp-list');
  const title=node('h3','',projectOnly?'Project MCP servers':'Server status');
  const count=node('span','mcp-count'),refresh=action('Refresh',()=>void load(),'mcp-refresh');
  refresh.prepend(icon('refresh'));
  refresh.setAttribute('aria-label','Refresh MCP status');
  refresh.title='Read project settings and the latest session report without reconnecting.';
  header.append(title,count,refresh);
  root.append(header,list);
  list.setAttribute('aria-live','polite');
  let inventory:McpInventory|undefined,request=0;

  async function load() {
    const current=++request;
    refresh.disabled=true;
    list.setAttribute('aria-busy','true');
    if(!inventory)list.replaceChildren(loadingPreview('Reading MCP servers…'));
    try {
      const next=await api<McpInventory>(url);
      if(current!==request)return;
      inventory=next;
      count.textContent=String(next.servers.length);
      const rows=node('ul');
      for(const server of next.servers)rows.append(serverCard(server,next.session));
      list.replaceChildren(next.servers.length?rows:node('p','mcp-hint','No MCP servers registered in this project.'));
      if(next.session==='disconnected')list.append(node('p','mcp-hint','Session disconnected. Showing project settings.'));
      if(next.session==='unreported')list.append(node('p','mcp-hint','This CLI does not report session connections. Showing project settings.'));
    } catch(error) {
      if(current!==request)return;
      inventory=undefined;
      count.textContent='';
      list.replaceChildren(node('p','config-error',error instanceof Error?error.message:String(error)));
    } finally {
      if(current===request) {
        refresh.disabled=false;
        list.removeAttribute('aria-busy');
      }
    }
  }
  return {root,load,has:(name:string)=>inventory?.servers.some(server=>server.name===name)===true};
}
