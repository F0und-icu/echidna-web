import type {MissionSnapshot} from '../../shared/mission.js';
import {request} from '../api.js';
import {node,waitMark} from '../dom.js';
import {imagePreview} from '../conversation/media.js';
import {renderMarkdown} from '../guidance/markdown.js';

export function renderSessionResults(target:HTMLElement,state:MissionSnapshot,worker:string,session:string|null) {
  const attempts=state.attempts.filter(a=>a.worker===worker&&a.session===session);
  const reports=state.reports.filter(r=>attempts.some(a=>a.id===r.attempt));
  const completed=state.missions.filter(m=>m.commander===worker&&m.reportSession===session);
  const revision=JSON.stringify([worker,session,reports,completed.map(m=>m.id)]);
  if(target.dataset.revision===revision)return;
  target.dataset.revision=revision;target.replaceChildren();
  if(!reports.length&&!completed.length){target.append(node('p','mission-empty','No task reports in this Session yet. Replies and command output are available in Conversation.'));return;}
  for(const mission of completed.reverse()){
    const card=node('article','mission-result'),head=node('header'),body=node('div','mission-prose markdown-body');
    head.append(node('h3','',mission.title),node('span','mission-badge','Final answer'));
    renderMarkdown(body,mission.report!);
    card.append(head,body);target.append(card);
    if(mission.unmet_criteria?.length)card.append(node('h4','','Unmet criteria'),...mission.unmet_criteria.map(c=>node('p','',c)));
  }
  for(const report of [...reports].reverse()){
    const attempt=attempts.find(a=>a.id===report.attempt)!,task=state.items.find(t=>t.id===attempt.item)!;
    const card=node('article','mission-result');card.dataset.report=report.id;
    const head=node('header'),status=node('span','mission-badge',report.decision);status.dataset.state=report.decision;
    head.append(node('h3','',task.title),status);
    const time=node('time','mission-result-time',new Date(report.submitted).toLocaleString());time.dateTime=report.submitted;
    const summary=node('div','mission-prose markdown-body');renderMarkdown(summary,report.summary);
    const checks=node('ul','mission-result-checks');
    for(const check of report.checks){const row=node('li');row.dataset.state=check.result;row.append(node('span','',check.result==='passed'?'✓':check.result==='failed'?'×':'○'),node('span','',check.criterion),node('small','',check.not_applicable?'Not applicable · '+check.not_applicable:check.result.replaceAll('_',' ')));checks.append(row);}
    card.append(head,time,summary,checks);
    if(report.review){const review=node('div','mission-result-review');review.append(node('strong','','Review'));renderMarkdown(review.appendChild(node('div','mission-prose markdown-body')),report.review);card.append(review);}
    if(report.limitations.length){card.append(node('h4','','Limitations'));const limits=node('ul');for(const text of report.limitations)limits.append(node('li','',text));card.append(limits);}
    const directory=report.artifacts[0]?.path.split('/').slice(0,-1)??[];
    for(const artifact of report.artifacts){const parts=artifact.path.split('/');
      while(directory.some((part,index)=>part!==parts[index]))directory.pop();
    }
    for(const [index,artifact] of report.artifacts.entries()){
      const url='/api/missions/artifact?'+new URLSearchParams({report:report.id,index:String(index)}),name=artifact.path.split('/').at(-1)!;
      const file=node('section','mission-result-file'),bar=node('div','mission-result-filebar'),download=node('a','mission-button','Download');download.href=url;
      const title=node('strong','',name);title.title=artifact.path;
      bar.append(title,node('span','',new Intl.NumberFormat().format(artifact.bytes)+' bytes'),download);file.append(bar);
      const relative=artifact.path.split('/').slice(directory.length).join('/');
      if(relative!==name)file.append(node('p','mission-result-filepath',relative));
      const extension=name.split('.').at(-1)!.toLowerCase();
      if(['png','jpg','jpeg','webp','gif','svg'].includes(extension)) {
        file.append(imagePreview(url+'&inline=true',name));
      }else if(['mp3','wav','ogg','flac','m4a','aac','opus'].includes(extension)) {
        const audio=node('audio');audio.controls=true;audio.preload='metadata';audio.src=url+'&inline=true';file.append(audio);
      }else if(['md','markdown','txt','log','json','csv','yaml','yml','toml','xml','html','css','js','mjs','cjs','ts','py','rs','sh'].includes(extension)&&artifact.bytes<=262144){
        const preview=node('details','mission-artifact-preview'),body=node('div','mission-artifact-content markdown-body');preview.append(node('summary','','Preview result'),body);
        let loaded=false;
        async function load(){
          if(loaded||!preview.open)return;loaded=true;body.replaceChildren(waitMark(),'Loading retained result…');
          try{const text=await(await request(url)).text();if(!body.isConnected)return;
            body.replaceChildren();if(extension==='md'||extension==='markdown')renderMarkdown(body,text);else body.append(node('pre','',text));
          }catch(error){if(!body.isConnected)return;loaded=false;body.replaceChildren(node('p','mission-form-error',error instanceof Error?error.message:String(error)));}
        }
        preview.ontoggle=()=>{void load();};preview.open=index===0;file.append(preview);
      }else file.append(node('p','mission-output-hint','Download to view this file. Inline previews support text files up to 256 KiB.'));
      card.append(file);
    }
    target.append(card);
  }
}
