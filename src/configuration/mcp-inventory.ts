import type {McpEndpoint, McpInventory, McpScope, McpServer} from '../../shared/settings.js';
import {api} from '../api.js';
import {icon, loadingPreview, node} from '../dom.js';
import {action} from './fields.js';

const labels={ready:'Ready',closed:'Closed',unknown:'Unknown',disconnected:'Disconnected',
  applied:'Applied',disabled:'Disabled',removed:'Removed',pending:'Pending',missing:'Not loaded',
  saved:'Saved',draft:'Unsaved',overridden:'Overridden'};
const transports={stdio:'Stdio',http:'HTTP'};

export interface EditableServer {
  endpoint:McpEndpoint;
  address:string;
  dirty:boolean;
  controls:HTMLElement;
}

function status({active,applied,pending}:McpServer, session:McpInventory['session'],edit?:EditableServer) {
  if(edit?.dirty)return 'draft';
  if(active)return active.enabled?active.connection:'disabled';
  if(edit&&applied===undefined&&pending===undefined)return session==='running'?'missing':'saved';
  if(!applied)return pending===undefined?'removed':'pending';
  if(!applied.enabled)return 'disabled';
  return session==='running'?'missing':'applied';
}

function serverCard(server:McpServer, session:McpInventory['session'],edit?:EditableServer,overridden=false) {
  const {name,applied,pending,active,scope}=server;
  const row=node('li','mcp-server'),mark=node('span','mcp-symbol'),info=node('div','mcp-info');
  const saved=applied??pending,endpoint=edit?.endpoint??active??saved?.endpoint;
  mark.append(icon(!endpoint?'project':endpoint.transport==='stdio'?'terminal':'domains'));
  const identity=node('div','mcp-identity'),meta=node('div','mcp-meta');
  const version=active?.version??saved?.version;
  identity.append(node('strong','',name),node('span','mcp-source',scope==='session'?'This session':'Project'));
  if(endpoint)meta.append(node('span','',transports[endpoint.transport]),node('span','',endpoint.protocol));
  else meta.append(node('span','','Session override'));
  if(version)meta.append(node('span','','v'+version));
  if(active?.enabled&&!edit?.dirty)meta.append(node('span','',active.tools+(active.tools===1?' tool':' tools')));
  info.append(identity,meta);
  const state=overridden?'overridden':status(server,session,edit);
  const badge=node('span','mcp-badge',labels[state]);
  badge.dataset.state=state;
  row.append(mark,info,badge);
  if(edit) {
    const controls=node('div','mcp-commands');
    controls.append(node('span','mcp-address',edit.address),edit.controls);
    row.append(controls);
  }

  const notes:string[]=[];
  if(active&&applied&&active.version!==applied.version)notes.push((scope==='session'?'Session':'Project')+' v'+applied.version+(applied.enabled?' applied':' disabled'));
  if(active&&!applied&&(active.version>0||applied===null))notes.push('Removed from '+scope);
  if(state==='missing'&&!edit)notes.push('No connection in this session');
  if(pending===null)notes.push('Removal pending');
  else if(pending) {
    const transport=pending.endpoint&&pending.endpoint.transport!==endpoint?.transport?' · '+transports[pending.endpoint.transport]:'';
    notes.push('Pending v'+pending.version+transport+(pending.enabled?'':' · Disabled'));
  }
  if(notes.length) {
    const note=node('p','mcp-note',notes.join(' · ')+'. ');
    if(!overridden)note.append('Ask the Agent to run ',node('code','','mcp_reload'),' for this '+scope+'.');
    row.append(note);
  }
  return row;
}

function group(scope:McpScope) {
  const section=node('section','mcp-group'),header=node('header'),list=node('div','mcp-list');
  section.dataset.scope=scope;
  const title=node('h3','',scope==='project'?'Project MCP servers':'Session connections');
  const count=node('span','mcp-count');
  header.append(title,count);
  section.append(header,list);
  list.setAttribute('aria-live','polite');
  return {section,header,list,count};
}

export function mcpInventory(url:string,projectOnly=false) {
  const root=node('div','mcp-inventory'),project=group('project'),local=group('session');
  const {header,list,count}=projectOnly?project:local;
  const refresh=action('Refresh',()=>void load(),'mcp-refresh');
  refresh.prepend(icon('refresh'));
  refresh.setAttribute('aria-label','Refresh MCP status');
  refresh.title='Read saved settings and the latest session report without reconnecting.';
  header.append(refresh);
  if(!projectOnly)root.append(local.section);
  root.append(project.section);
  project.section.hidden=!projectOnly;
  const actions=node('div','mcp-add');
  if(!projectOnly)header.append(actions);
  let editable=new Map<string,EditableServer>();
  let inventory:McpInventory|undefined,request=0;

  function draw(next:McpInventory) {
    const shared=node('ul'),connections=node('ul');
    const localServers=new Map(next.servers.filter(server=>server.scope==='session').map(server=>[server.name,server]));
    for(const server of localServers.values()) {
      connections.append(serverCard(server,next.session,editable.get(server.name)));
    }
    for(const [name,edit] of editable)if(!localServers.has(name))
      connections.append(serverCard({name,scope:'session'},next.session,edit));
    for(const server of next.servers)if(server.scope==='project') {
      const local=localServers.get(server.name);
      shared.append(serverCard(server,next.session,undefined,!server.active&&local?.applied!==undefined));
    }
    project.section.hidden=!projectOnly&&!shared.childElementCount;
    project.count.textContent=String(shared.childElementCount);
    project.list.replaceChildren(shared.childElementCount?shared:node('p','mcp-hint','No project servers configured.'));
    if(projectOnly)return;
    local.count.textContent=String(connections.childElementCount);
    local.list.replaceChildren(connections.childElementCount?connections:node('p','mcp-hint','No servers configured just for this session.'));
    if(next.session==='disconnected')list.append(node('p','mcp-hint','Session disconnected. Showing saved settings.'));
    if(next.session==='unreported')list.append(node('p','mcp-hint','This CLI does not report session connections. Showing saved settings.'));
  }

  async function load() {
    const current=++request;
    refresh.disabled=true;
    list.setAttribute('aria-busy','true');
    if(!inventory)list.replaceChildren(loadingPreview('Reading MCP servers…'));
    try {
      const next=await api<McpInventory>(url);
      if(current!==request)return;
      inventory=next;
      draw(next);
    } catch(error) {
      if(current!==request)return;
      inventory=undefined;
      project.section.hidden=!projectOnly;
      count.textContent='';
      list.replaceChildren(node('p','config-error',error instanceof Error?error.message:String(error)));
    } finally {
      if(current===request) {
        refresh.disabled=false;
        list.removeAttribute('aria-busy');
      }
    }
  }
  function configure(add:HTMLButtonElement,servers:Map<string,EditableServer>) {
    actions.replaceChildren(add);
    editable=servers;
    if(inventory)draw(inventory);
  }
  return {root,load,configure,has:(name:string)=>inventory?.servers.some(server=>server.name===name)===true};
}
