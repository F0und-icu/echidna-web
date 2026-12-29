import {icon,node} from '../dom.js';
import {workspaceLink} from '../layout.js';

export function missionGraphs(mission:string,current:'tasks'|'knowledge'|'reasoning',task?:string) {
  const nav=node('nav','mission-graphs');
  nav.setAttribute('aria-label','Mission graphs');
  for(const [key,symbol,caption] of [['tasks','grid','Task graph'],['knowledge','knowledge','Knowledge graph'],['reasoning','path','Reasoning map']] as const) {
    const query:Record<string,string>={mission};
    if(key==='reasoning')query.view=key;
    if(task&&key!=='knowledge')query[key==='reasoning'?'step':'task']=task;
    const link=workspaceLink(key==='tasks'?'missions':'knowledge',caption,query);
    link.prepend(icon(symbol));
    if(current===key)link.setAttribute('aria-current','page');
    nav.append(link);
  }
  return nav;
}

export function requestedSources(ids:string[]) {
  const section=node('section','kg-requested'),links=node('div');
  section.append(node('h4','kg-kicker','Requested project sources'),
    node('p','kg-note','Selected by the commander for consideration. Check the report for actual use.'),links);
  for(const id of ids) {
    const link=workspaceLink('knowledge',id,{view:'index',node:id});
    link.className='kg-reference';link.prepend(icon('knowledge'));links.append(link);
  }
  return section;
}
