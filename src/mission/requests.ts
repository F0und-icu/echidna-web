import type {WorkerView} from '../../shared/mission.js';
import type {MissionRequests} from '../../shared/mission-requests.js';
import type {RequestDetail} from '../../shared/workbench.js';
import {api} from '../api.js';
import {icon,node,waitMark} from '../dom.js';
import {setupRequests} from '../requests/inspector.js';

type Identity=Pick<WorkerView,'id'|'name'|'commander'>;

/** One selected Session reader. The surrounding Command navigation owns its identity tree. */
export function createMissionRequests(root:HTMLElement,onError:(error:unknown)=>void) {
  root.classList.add('mission-requests');
  const heading=node('header','mission-requests-heading'),title=node('h3'),identity=node('p','mission-requests-identity');
  const refresh=node('button','small-button'),status=node('p','mission-requests-status'),inspector=node('div','mission-request-inspector');
  refresh.type='button';refresh.append(icon('refresh'),node('span','','Refresh requests'));
  title.append(icon('requests'),node('span','','Requests'));
  heading.append(title,refresh);status.setAttribute('role','status');
  root.replaceChildren(heading,identity,status,inspector);
  let target:{worker:Identity;session:string}|undefined,serial=0,visible=false,revision='';
  const query=()=>new URLSearchParams({worker:target!.worker.id,session:target!.session});
  const render=setupRequests(inspector,onError,{
    read:id=>{const params=query();params.set('id',id);return api<RequestDetail>('/api/missions/request?'+params);},
    missingBody:'The native CLI recorded this sample, but did not expose its sent content. Conversation text is not used to reconstruct an unobserved request.',
  });
  async function show(worker:Identity,session:string) {
    const switched=target?.worker.id!==worker.id||target.session!==session,wasVisible=visible;
    target={worker,session};visible=true;root.hidden=false;
    identity.textContent=(worker.commander?'Main Session':'Child Session')+' · '+worker.name+' · '+session;
    const reading=++serial;
    if(switched){revision='';render({session,requests:[]},true,true);}
    if(!revision)status.replaceChildren(waitMark(),'Reading captured requests and responses…');
    try {
      const next=await api<MissionRequests>('/api/missions/requests?'+query());
      if(reading!==serial||!visible)return;
      const nextRevision=JSON.stringify(next.requests),changed=revision!==nextRevision;
      revision=nextRevision;status.textContent='';
      render(next,switched,changed||!wasVisible);
    } catch(error) {
      if(reading!==serial||!visible)return;
      status.textContent='Could not read this Session’s requests: '+(error instanceof Error?error.message:String(error))+' Use Refresh requests to try again.';
    }
  }
  refresh.onclick=()=>{if(target)void show(target.worker,target.session);};
  return {show,hide(){visible=false;serial++;render.hide();root.hidden=true;}};
}
