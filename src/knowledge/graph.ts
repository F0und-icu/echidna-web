import type {KnowledgeEdge,KnowledgeKind,KnowledgeNode} from '../../shared/knowledge.js';
import {icon,node,readable} from '../dom.js';

export const kinds:KnowledgeKind[]=['evidence','observation','fact','hypothesis','question'];
const symbols={evidence:'text',observation:'vision',fact:'check',hypothesis:'domains',question:'search'};
export function mark(entry:KnowledgeNode) {
  const glyph=node('span','kg-mark');
  glyph.dataset.kind=entry.kind;glyph.append(icon(entry.lesson?'memory':symbols[entry.kind]));
  return glyph;
}
export function label(entry:KnowledgeNode) {return entry.lesson?'Lesson':readable(entry.kind);}
export function displayStatus(entry:KnowledgeNode) {
  if(entry.disposition?.kind==='blocked')return 'blocked';
  if(entry.conclusion==='excluded')return 'refuted';
  if(entry.disposition?.kind==='excluded')return 'excluded';
  if(entry.verifiedBy)return 'verified';
  return entry.disputed?'disputed':entry.conclusion??entry.status;
}
export function statusLabel(entry:KnowledgeNode) {return readable(displayStatus(entry));}
export function badge(entry:KnowledgeNode) {
  const value=node('span','kg-state',statusLabel(entry));
  value.dataset.state=displayStatus(entry);
  return value;
}
export function entryButton(entry:KnowledgeNode,current:string,choose:(id:string)=>void,style:string) {
  const item=node('button',style);
  item.type='button';item.dataset.entry=entry.id;item.dataset.kind=entry.kind;
  item.setAttribute('aria-pressed',String(entry.id===current));
  item.title=entry.subject+(entry.artifact?'':'\n'+entry.statement);
  item.onclick=()=>choose(entry.id);
  return item;
}
const svg='http://www.w3.org/2000/svg';
function connector(board:HTMLElement,lines:SVGSVGElement,links:KnowledgeEdge[],items:Map<string,HTMLButtonElement>,focus:string) {
  const bounds=board.getBoundingClientRect();
  if(!bounds.width)return;
  const paths:SVGPathElement[]=[];
  const boxes=new Map(Array.from(items,([id,button])=>[id,button.getBoundingClientRect()]));
  for(const edge of links) {
    const a=boxes.get(edge.from),b=boxes.get(edge.to);
    if(!a||!b)continue;
    const vertical=Math.abs(a.left-b.left)<1;
    const x1=(vertical||a.left<b.left?a.right:a.left)-bounds.left;
    const x2=(vertical||a.left>b.left?b.right:b.left)-bounds.left;
    const y1=a.top+a.height/2-bounds.top,y2=b.top+b.height/2-bounds.top;
    const bend=vertical?x1+23:(x1+x2)/2;
    const path=document.createElementNS(svg,'path');
    let route='M'+x1+' '+y1+' C'+bend+' '+y1+' '+bend+' '+y2+' '+x2+' '+y2;
    // A source may support a hypothesis directly. Route it around intermediate
    // cards so the line cannot be mistaken for an observation's own edge.
    if(!vertical&&Math.abs(x2-x1)>a.width) {
      const dir=Math.sign(x2-x1),left=x1+dir*11,right=x2-dir*11;
      const below=y1+y2>=bounds.height;
      const track=below?bounds.height-18:45;
      const turn=below?10:-10;
      route='M'+x1+' '+y1+' Q'+left+' '+y1+' '+left+' '+(y1+turn)+
        ' V'+(track-turn)+' Q'+left+' '+track+' '+(left+dir*10)+' '+track+
        ' H'+(right-dir*10)+' Q'+right+' '+track+' '+right+' '+(track-turn)+
        ' V'+(y2+turn)+' Q'+right+' '+y2+' '+x2+' '+y2;
    }
    path.setAttribute('d',route);
    if(edge.from===focus||edge.to===focus)path.classList.add('kg-active-edge');
    if(edge.relation==='refutes'||edge.relation==='invalidates')path.classList.add('kg-conflict-edge');
    else if(edge.relation==='derived_from')path.classList.add('kg-input-edge');
    else if(edge.relation!=='supports')path.classList.add('kg-dashed');
    paths.push(path);
  }
  lines.replaceChildren(...paths);
}

// A bounded neighbourhood keeps claims and their sources readable. The index
// and the inspector keep every matching node reachable, including older versions.
export function drawGraph(target:HTMLElement,matches:KnowledgeNode[],all:Map<string,KnowledgeNode>,edges:KnowledgeEdge[],
    focus:KnowledgeNode,choose:(id:string)=>void) {
  const board=node('div','kg-board'),lines=document.createElementNS(svg,'svg'),items=new Map<string,HTMLButtonElement>();
  lines.setAttribute('aria-hidden','true');board.append(lines);
  const near=new Set([focus.id]);
  for(const {from,to} of edges) {
    if(from===focus.id)near.add(to);
    if(to===focus.id)near.add(from);
  }
  const pool=new Set(near);
  for(const id of near)for(const source of all.get(id)!.evidence)pool.add(source);
  for(const match of matches.toReversed())pool.add(match.id);
  const members=new Set(matches.map(row=>row.id));
  // Keep findings aligned with their first cited source even when focus moves.
  const order=new Map<string,number>();
  for(const id of all.keys())order.set(id,order.size);
  const position=(row:KnowledgeNode)=>order.get(row.evidence[0]??row.id)!;
  const columns=[['Sources',['evidence']],['Findings',['fact','observation']],['Inquiry',['question','hypothesis']]] as const;
  for(const [title,kinds] of columns) {
    const visible=[...pool].map(id=>all.get(id)!).filter(n=>kinds.some(kind=>kind===n.kind)).slice(0,4);
    if(!visible.length)continue;
    const column=node('div','kg-column'),group=node('div','kg-group');
    column.append(node('h3','kg-column-head',title),group);
    visible.sort((a,b)=>position(a)-position(b)||order.get(a.id)!-order.get(b.id)!);
    for(const row of visible) {
      const card=entryButton(row,focus.id,choose,'kg-card');
      const top=node('span','kg-card-label');
      top.append(mark(row),label(row),node('small','',row.version??(row.revision>1?'r'+row.revision:'')));
      const copy=node('span','kg-card-copy',row.artifact?row.subject:row.statement);
      if(row.artifact)copy.classList.add('kg-file');
      card.append(top,copy,badge(row));
      card.dataset.match=String(members.has(row.id));
      group.append(card);items.set(row.id,card);
    }
    board.append(column);
  }
  target.append(board);
  const visible=edges.filter(link=>items.has(link.from)&&items.has(link.to));
  const relations=new Set(visible.map(edge=>edge.relation));
  const conflict=relations.has('refutes')||relations.has('invalidates');
  if(relations.size>1||relations.has('derived_from')||conflict) {
    const key=node('div','kg-edge-key');
    if(relations.delete('supports'))key.append(node('span','','Cited source'));
    if(relations.delete('derived_from'))key.append(node('span','kg-input-sample','Task input'));
    if(conflict) {
      relations.delete('refutes');relations.delete('invalidates');
      key.append(node('span','kg-conflict-sample','Refutes or invalidates'));
    }
    if(relations.size)key.append(node('span','kg-link-sample','Related finding'));
    target.append(key);
  }
  const observer=new ResizeObserver(()=>connector(board,lines,visible,items,focus.id));
  observer.observe(board);
  return {observer,visible:matches.filter(item=>items.has(item.id)).length};
}
