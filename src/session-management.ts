import type {SessionStatus} from '../shared/workbench.js';
import {icon,node,waitMark} from './dom.js';

export interface ManagedSession {
  id:string; title:string; status:SessionStatus;
  group:string; groupTitle:string; symbol:string; current:boolean;
}
type Action='archive'|'restore'|'delete';
type ProjectReset={project:string;run:()=>Promise<void>};

/** Chat and Command Map share the same archive, restore and deletion interaction. */
export function sessionManagement(root:HTMLElement,read:()=>Promise<{rows:ManagedSession[];reset?:ProjectReset}>,
    change:(session:ManagedSession,action:Action,confirm?:string)=>Promise<void>) {
  const dialog=node('dialog','session-manager'),heading=node('header'),body=node('div','session-manager-body');
  const title=node('h2','','Manage Sessions'),close=button('Close','close',()=>dialog.close());
  const notice=node('p','session-manager-status');notice.setAttribute('role','status');
  const tabs=node('nav','session-manager-tabs');tabs.setAttribute('aria-label','Session visibility');
  let rows:ManagedSession[]=[],archived=false,busy=false;
  const current=button('Active','requests',()=>{archived=false;render();});
  const history=button('Archived','archive',()=>{archived=true;render();});
  const footer=node('footer');
  footer.append(notice);
  tabs.append(current,history);heading.append(title,close);dialog.append(heading,tabs,body,footer);root.append(dialog);
  dialog.setAttribute('aria-label','Manage Sessions');
  dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});

  function button(label:string,symbol:string,run:()=>void) {
    const value=node('button','session-manager-action');value.type='button';
    value.append(icon(symbol),node('span','',label));value.onclick=run;return value;
  }
  function pending(value:boolean) {busy=value;body.inert=tabs.inert=value;close.disabled=value;footer.querySelector('button')?.toggleAttribute('disabled',value);}
  async function load() {
    const result=await read();
    rows=result.rows;
    footer.replaceChildren(notice);
    const {reset}=result;
    if(reset){
      const clear=button('Reset Project','refresh',()=>confirmReset(reset));
      clear.classList.add('session-manager-danger');footer.append(clear);
    }
    render();
  }
  async function apply(session:ManagedSession,action:Action,confirmation?:string) {
    pending(true);notice.replaceChildren(waitMark(),action==='delete'?'Checking dependencies and deleting Session…':'Saving…');
    try {
      await change(session,action,confirmation);await load();
      notice.textContent=action==='archive'?'Session archived. Open Archived to restore it.'
        :action==='restore'?'Session restored. Open it from the Session list.':'Session permanently deleted.';
    } catch(error) {
      let message=error instanceof Error?error.message:String(error);
      if(action==='delete') {
        try {
          rows=(await read()).rows;
          if(rows.some(row=>row.id===session.id&&row.group===session.group&&row.status==='deleting'))archived=true;
          render();
        } catch(refreshError) {
          message+='\nCould not refresh Session status: '+(refreshError instanceof Error?refreshError.message:String(refreshError));
        }
      }
      notice.textContent=message;
    }
    finally {pending(false);}
  }
  function confirmReset({project,run}:ProjectReset) {
    const panel=node('section','project-reset');
    const back=button('Cancel','collapse',render);
    const clear=button('Reset permanently','trash',async()=>{
      pending(true);notice.replaceChildren(waitMark(),'Resetting Project…');
      try {await run();}
      catch(error){notice.textContent=error instanceof Error?error.message:String(error);pending(false);}
    });
    clear.classList.add('project-reset-confirm');
    const actions=node('div','session-manager-actions');actions.append(back,clear);
    panel.append(node('h3','','Reset “'+project+'”?'),
      node('p','','Delete all active and archived Chats, including requests, usage records and Session-only settings, connections and keys.'),
      node('p','','Clear Command Map workers, tasks and reports, saved artifacts, and project and Agent memory.'),
      node('p','','Keep working files, shared model settings, shared credentials and project MCP connections.'),
      node('strong','','All workspace tabs will reload. No backup will be kept.'),actions);
    tabs.hidden=true;notice.textContent='';body.replaceChildren(panel);back.focus();
  }
  function confirmDelete(session:ManagedSession) {
    const back=button('Back to Sessions','collapse',render),heading=node('h3','','Permanently delete this Session?');
    const name=node('p','session-manager-name',session.title),id=node('code','',session.id);
    const scope=node('p','','This removes the Session’s conversation, captured requests and responses, usage records and saved Session configuration. It cannot be restored.');
    const connection=node('p','',session.group==='chat'
      ?'Only this Chat will disconnect. Finish its running tasks and background jobs first. Other Chats stay connected.'
      :'An idle connection in the same worker Project will disconnect before deletion. Running tasks must finish first.');
    const dependencies=node('p','','Echidna checks this Session’s references before deletion. Any records that still require it will be listed.');
    const kept=node('p','','Project files, shared connections, Agent persona and memory, and independent mission reports remain.');
    const label=node('label','session-manager-confirm'),input=node('input');input.type='text';input.autocomplete='off';input.spellcheck=false;
    label.append(node('span','','Type the Session ID to confirm'),input);
    const remove=button('Delete permanently','trash',()=>void apply(session,'delete',input.value));
    remove.classList.add('session-manager-danger');remove.disabled=true;
    input.oninput=()=>{remove.disabled=input.value!==session.id;};
    body.replaceChildren(back,heading,name,id,scope,connection,dependencies,kept,label,remove);tabs.hidden=true;notice.textContent='';input.focus();
  }
  function render() {
    tabs.hidden=false;current.setAttribute('aria-pressed',String(!archived));history.setAttribute('aria-pressed',String(archived));
    const visible=rows.filter(row=>archived?row.status==='archived'||row.status==='deleting':row.status==='active');
    body.replaceChildren();
    for(const group of new Set(visible.map(row=>row.group))) {
      const sessions=visible.filter(row=>row.group===group),section=node('section','session-manager-group');
      const heading=node('h3');heading.append(icon(sessions[0].symbol),node('span','',sessions[0].groupTitle));section.append(heading);
      for(const session of sessions) {
        const row=node('article','session-manager-row'),name=node('div','session-manager-label'),actions=node('div','session-manager-actions');
        row.dataset.session=session.id;row.dataset.group=session.group;
        name.append(node('strong','',session.title),node('small','',session.id));
        if(session.current)name.append(node('small','','Current Session · archive or deletion disconnects it when idle'));
        if(session.status==='deleting')name.append(node('small','','Deletion incomplete · retry to finish cleanup'));
        else actions.append(button(session.status==='archived'?'Restore':'Archive',session.status==='archived'?'refresh':'archive',
          ()=>void apply(session,session.status==='archived'?'restore':'archive')));
        const remove=button(session.status==='deleting'?'Retry deletion':'Delete permanently','trash',()=>confirmDelete(session));
        remove.classList.add('session-manager-danger');actions.append(remove);row.append(name,actions);section.append(row);
      }
      body.append(section);
    }
    if(!visible.length)body.append(node('p','',archived?'No archived Sessions.':'No active Sessions.'));
  }
  return {async open() {
    archived=false;rows=[];footer.replaceChildren(notice);body.replaceChildren();notice.replaceChildren(waitMark(),'Reading Sessions…');tabs.hidden=false;
    if(!dialog.open)dialog.showModal();pending(true);
    try {await load();notice.textContent='Archive to keep a Session for later, or permanently delete its local conversation records.';}
    catch(error){notice.textContent=error instanceof Error?error.message:String(error);}
    finally{pending(false);}
  }};
}
