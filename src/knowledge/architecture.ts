import type {KnowledgeGraph,KnowledgeNode} from '../../shared/knowledge.js';
import {icon,node} from '../dom.js';

const layers=[
  ['Originals','Report snapshots','text',(n:KnowledgeNode)=>!!n.artifact],
  ['Local index','Cited sources','search',(n:KnowledgeNode)=>!!n.artifact?.indexed],
  ['Observations','Reviewed findings','vision',(n:KnowledgeNode)=>n.status==='observed'],
  ['Facts','Reviewed facts','check',(n:KnowledgeNode)=>n.status==='verified'],
  ['Lessons','Reviewed experience','memory',(n:KnowledgeNode)=>n.status==='reviewed']
] as const;
export function layerMatches(entry:KnowledgeNode,layer:number) {return layers[layer][3](entry);}

export function architecture(graph:KnowledgeGraph,mission:boolean,explore:(level:number)=>void) {
  const flow=node('div','kg-architecture'),blueprint=node('section','kg-blueprint');
  const lane=(label:string,steps:string[][])=>{
    const row=node('div','kg-lane');
    row.append(node('h3','kg-kicker',label));
    for(const [symbol,name,detail] of steps) {
      const step=node('div','kg-step'),copy=node('div');
      copy.append(node('strong','',name),node('span','',detail));step.append(icon(symbol),copy);row.append(step);
    }
    return row;
  };
  const scopes=lane('Scope',[
    ['capabilities','Global','Model and tool capabilities'],
    ['knowledge','Project','Reviewed sources and versions'],
    ['phases','Mission','Goal, limits, criteria and open questions'],
    ['work','Task','Selected context, checks and reports'],
    ['terminal','Session','Conversation and live processes']
  ]);
  scopes.classList.add('kg-scopes');blueprint.append(scopes);
  const shelf=node('div','kg-shelf'),heading=node('div','kg-line');
  heading.append(icon('knowledge'),node('h3','',mission?'Mission knowledge':'Project knowledge'),node('small','','MissionStore'));
  const stack=node('div','kg-layers');
  layers.forEach(([name,summary,symbol,test],i)=>{
    const entries=graph.nodes.filter(test),disputed=entries.filter(n=>n.disputed).length;
    const layer=node('button','kg-layer'),head=node('span');
    head.append(node('b','','L'+i),icon(symbol));
    layer.type='button';layer.disabled=!entries.length;layer.onclick=()=>explore(i);
    layer.append(head,node('strong','',name),node('span','',entries.length.toLocaleString()+' · '+summary));
    if(disputed)layer.append(node('small','kg-contested',disputed.toLocaleString()+' disputed'));
    stack.append(layer);
  });
  shelf.append(heading,stack,node('p','','Questions and hypotheses stay in their mission. The commander can cite reviewed project sources by ID. A citation alone does not verify a claim.'));
  blueprint.append(shelf,lane('Read',[
    ['search','Local retrieval','Apply the task’s context mode'],
    ['domains','Task selector','Select relevant context when enabled'],
    ['grid','Context planner','Budget the selected cards'],
    ['requests','context_read','Inspect a cited excerpt on demand']
  ]));
  const {cost}=graph;
  const metrics=node('section','kg-cost'),strip=node('div','kg-metrics'),title=node('div','kg-line');
  title.append(icon('timing'),node('h3','','Worker activity'),node('small','','Settled turns · '+(mission?'mission':'project')+' totals'));
  const stat=(name:string,value:string,detail:string)=>{
    const item=node('div');item.append(node('dt','',name),node('dd','',value),node('small','',detail));strip.append(item);
  };
  const usage=cost.usageReports>0;
  stat('Model requests',cost.requests?cost.requests.toLocaleString():'—','Prepared for send');
  stat('Input tokens',usage?cost.input.toLocaleString():'—','Usage reports · '+cost.usageReports.toLocaleString());
  stat('Output tokens',usage?cost.output.toLocaleString():'—','Including reported reasoning');
  const {firstOutputMs:ms,outputs:count}=cost;
  stat('First output',count?Math.round(ms/count).toLocaleString()+' ms':'—','Measured · '+count.toLocaleString()+' of '+cost.requests.toLocaleString());
  stat('First delta',cost.deltas?Math.round(cost.firstDeltaMs/cost.deltas).toLocaleString()+' ms':'—','Measured · '+cost.deltas.toLocaleString()+' of '+cost.requests.toLocaleString());
  stat('Card bytes selected',cost.offeredBytes?Math.round(100*cost.selectedBytes/cost.offeredBytes)+'%':'—','Cards · '+cost.selected.toLocaleString()+' of '+cost.offered.toLocaleString());
  metrics.append(title,strip,node('p','kg-note','From request preparation, First output includes tool calls, summaries and images. First delta counts only text or reasoning chunks. Each average excludes requests with no matching observation. Card share compares selected and offered UTF-8 bytes.'));
  flow.append(blueprint,metrics);return flow;
}
