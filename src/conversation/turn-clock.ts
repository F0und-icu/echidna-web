import type {TimingPoint} from '../../shared/conversation.js';
import {icon,node,readable} from '../dom.js';

export const duration=(ms:number)=>ms<1000?ms+' ms':(ms/1000).toFixed(2)+' s';
const preparation=(point:TimingPoint)=>point.phase.startsWith('task_');

function timingTable(title:string,points:TimingPoint[]) {
  const group=node('section','timing-group');
  const heading=node('h3','',title);
  heading.append(node('span','','Interval'),node('span','','Elapsed'));
  group.append(heading);
  const longest=Math.max(...points.map(point=>point.stage_ms));
  for(const point of points) {
    const row=node('div','timing-row'),phase=node('span','',readable(point.phase));
    if(point.phase==='first_assistant_text'||point.phase==='primary_turn_settled')row.classList.add('milestone');
    const bar=node('i');
    bar.style.width=(longest?100*point.stage_ms/longest:0)+'%';
    phase.append(bar);
    row.append(phase,node('span','',point.stage_ms+' ms'),node('span','',point.turn_ms+' ms'));
    group.append(row);
  }
  return group;
}

export function turnClock() {
  const button=node('button','turn-clock'),elapsed=node('span');
  button.type='button';button.hidden=true;button.append(icon('timing'),elapsed);
  button.setAttribute('aria-haspopup','dialog');button.setAttribute('aria-label','Turn timing');
  const dialog=node('dialog','turn-details'),header=node('header'),close=node('button','icon-button','×'),body=node('div','timing-body');
  dialog.setAttribute('aria-label','Turn timing');dialog.setAttribute('closedby','any');
  close.type='button';close.setAttribute('aria-label','Close timing');close.onclick=()=>dialog.close();
  header.append(icon('timing'),node('h2','','Turn timing'),close);
  dialog.append(header,body,node('p','','Latest observation per phase. Bars compare intervals within each clock. Task preparation has its own clock and can overlap the main turn.'));
  let points:TimingPoint[]=[];
  function details() {
    const turn=points.filter(point=>!preparation(point)),task=points.filter(preparation);
    body.replaceChildren();
    if(turn.length)body.append(timingTable('Main turn',turn));
    if(task.length)body.append(timingTable('Task preparation',task));
  }
  button.onclick=()=>{
    button.after(dialog);
    details();dialog.showModal();
  };
  function update(next:TimingPoint[]=[]) {
    // A streamed text delta often arrives with the same timing snapshot.
    if(next.length===points.length&&next.every(({phase,stage_ms,turn_ms},i)=>
      phase===points[i].phase&&stage_ms===points[i].stage_ms&&turn_ms===points[i].turn_ms))return;
    points=next;
    button.hidden=!points.length;
    if(!points.length){if(dialog.open)dialog.close();return;}
    const latest=points.findLast(point=>!preparation(point))??points.at(-1)!;
    const text=duration(latest.turn_ms);
    if(elapsed.textContent!==text)elapsed.textContent=text;
    button.title=readable(latest.phase)+' · '+latest.turn_ms+' ms';
    if(dialog.open)details();
  }
  return {button,update};
}
