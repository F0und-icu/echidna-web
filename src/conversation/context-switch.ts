import type {ConfigurationUpdate} from '../../shared/composer.js';
import type {SessionSettingsDoc} from '../../shared/settings.js';
import {api} from '../api.js';
import {node} from '../dom.js';

export function contextSwitch(refresh:()=>Promise<void>,onError:(error:Error)=>void) {
  const button=node('button','context-switch');
  button.type='button';
  button.hidden=true;
  button.setAttribute('role','switch');
  button.setAttribute('aria-label','Context selection');
  const detail=node('span','context-state');
  button.append(node('span','','Context'),node('span','context-track'),detail);
  let saving=false;
  function update(session:string|null,enabled:boolean|null,change:ConfigurationUpdate|null,locked:boolean) {
    if(!session||enabled===null||!change){
      button.hidden=true;
      button.onclick=null;
      return;
    }
    button.hidden=false;
    const pending=change.status==='queued'||change.status==='applying';
    const queued=pending&&change.taskSelection!==undefined&&change.taskSelection!==enabled;
    button.disabled=saving||locked||change.status!=='applied';
    const busy=String(saving||queued);
    if(button.ariaChecked!==String(enabled))button.ariaChecked=String(enabled);
    if(button.ariaBusy!==busy)button.ariaBusy=busy;
    button.toggleAttribute('data-queued',queued);
    const text=queued?(change.taskSelection?'On next turn':'Off next turn'):enabled?'On':'Off';
    if(detail.textContent!==text){
      detail.textContent=text;
      button.ariaDescription=text;
    }
    const title=change.status!=='applied'?change.message:
      'On selects relevant context when available. A fresh Chat with no context to choose can start directly. Off continues locally. Changes apply on the next turn.';
    if(button.title!==title)button.title=title;
    button.onclick=async()=>{
      saving=true;
      button.disabled=true;
      button.setAttribute('aria-busy','true');
      try {
        const saved=await api<SessionSettingsDoc>('/api/settings','PUT',{session,revision:change.revision,
          changes:[{path:['runtime','task_selection'],value:!enabled}]});
        if(saved.update.status==='failed'||saved.update.status==='rejected')throw new Error(saved.update.message);
      } catch(error) {onError(error instanceof Error?error:new Error(String(error)));}
      finally {
        saving=false;
        await refresh().catch(onError);
      }
    };
  }
  return {button,update};
}
