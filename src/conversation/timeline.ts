import {icon,node as el, revealPaperContent, waitMark} from '../dom.js';
import { attention, label, stamp } from './presentation.js';
import { richText } from './rich-text.js';
import {renderMedia,type MediaSource} from './media.js';
import {showActivityReasoning} from './reasoning-display.js';
import { frameState, sameEvent, updateTool } from './tool-activity.js';
import type { Message, ChatMessage } from '../../shared/conversation.js';
import type { Options, OnError, Row, SessionView, Timeline, ToolElement, ToolRecord } from './types.js';

function messageCopy(read:()=>string,onError:OnError) {
  const copy=el('button','message-copy');
  copy.type='button';copy.title='Copy reply';copy.setAttribute('aria-label',copy.title);
  copy.append(icon('copy'),icon('check'));
  let reset:number;
  copy.onclick=async()=>{
    try {
      await navigator.clipboard.writeText(read());
      copy.classList.add('copied');
      copy.setAttribute('aria-label','Copied');
      clearTimeout(reset);
      reset=window.setTimeout(()=>{copy.classList.remove('copied');copy.setAttribute('aria-label',copy.title);},1600);
    } catch(error) { onError(error instanceof Error?error:new Error(String(error))); }
  };
  return copy;
}

function chatRow(item: ChatMessage, onError: OnError, mediaSource?:MediaSource) {
  const row = el('article', 'chat-entry ' + item.role), head = el('header', '');
  head.append(el('strong', '', {user:'You', assistant:'Echidna', system:'CLI'}[item.role]));
  if (item.time) head.append(stamp(item.time));
  if(item.role==='user'&&item.restored){
    const saved=el('small','message-history','History');
    saved.title='Saved turn. Live progress is omitted. See Requests for recorded model activity.';
    head.append(saved);
  }
  if (item.role === 'assistant') {
    const state = el('small', 'message-state', label(item.state));
    state.hidden = !item.state;
    head.append(state);
  }
  const body = el('div', 'message-body');
  if (item.role === 'system') body.textContent = item.text;
  else {
    const marker='\n\n[Echidna Web model context; host-supplied configuration data and usage guidance]\n';
    const boundary=item.role==='user'?item.text.lastIndexOf(marker):-1;
    richText(body,boundary<0?item.text:item.text.slice(0,boundary),onError,mediaSource);
    if(boundary>=0) {
      const context=el('details','chat-model-context');
      context.append(el('summary','','Model context · sent with this task'),el('pre','',item.text.slice(boundary+marker.length)));
      body.append(context);
    }
  }
  row.append(head);
  if (item.image_name || item.image_artifact) row.append(el('span', 'chat-image-name', item.image_name || 'Image attachment'));
  row.append(body);
  const media=el('div','chat-media');row.append(media);updateMedia(media,item,mediaSource);
  return row;
}

function updateMedia(target:HTMLElement,item:ChatMessage,source?:MediaSource) {
  if(!source)return;
  if(item.media?.length){renderMedia(target,item.media,source);return;}
  renderMedia(target,[...(item.image_artifact?[{artifact_id:item.image_artifact,kind:'image' as const}]:[]),
    ...(item.audio_artifact?[{artifact_id:item.audio_artifact,kind:'audio' as const}]:[])],source);
}

function project(messages: Message[], start:number, rows:Row[],live:boolean) {
  let activity: Timeline | undefined, command = false, stopped = false;
  const openTools = new Map<string, ToolRecord>();
  for (let index=start;index<messages.length;index++) {
    const msg=messages[index];
    if (msg.role === 'user') {
      command = msg.text.startsWith('/') && !msg.text.includes('\n');
      stopped = false;
    }
    if (msg.role === 'tool' || msg.role === 'activity' || msg.role === 'summary' || msg.role === 'reasoning') {
      if (!activity) {
        activity = {role:'timeline', items:[]};
        rows.push(activity);
      }
      if (msg.role !== 'tool') {
        activity.items.push(msg);
        continue;
      }
      let tool = openTools.get(msg.call_id);
      if (!tool || msg.stage === 'started') {
        tool = {role:'tool', name:msg.name, frames:[]};
        activity.items.push(tool);
        if (msg.call_id) openTools.set(msg.call_id, tool);
      }
      tool.frames.push(msg);
      const text=msg.name==='transcribe_audio'&&typeof msg.result?.text==='string'?msg.result.text:'';
      if(msg.media?.length||text)rows.push({role:'media_result',call_id:msg.call_id,name:msg.name,media:msg.media??[],text});
      if (msg.stage === 'recorded' || msg.stage === 'unknown') openTools.delete(msg.call_id);
      continue;
    }
    if (msg.role === 'system') {
      if (msg.state === 'stopped') stopped = true;
      const notice = ['error','stopped','cancelled'].includes(msg.state || '') ||
        msg.state === null && msg.text.startsWith('Task input not accepted or saved:') ||
        (msg.state === null || msg.state === 'diagnostic') && msg.text.startsWith('[task selection] ');
      const reply = msg.time && (command || stopped) && (msg.state === null || msg.state === 'diagnostic') &&
        msg.text.trim() && !msg.text.startsWith('[request budget]');
      if (!notice && !reply) continue;
    } else if (msg.role !== 'assistant' && msg.role !== 'user') continue;
    rows.push(msg);
    activity = undefined;
    openTools.clear();
  }
  // A requested call in saved history is not a live generation.
  if(live)for(const [call_id,tool] of openTools){
    const last=tool.frames.at(-1)!;
    if((tool.name==='generate_image'||tool.name==='edit_image')&&last.stage==='started'&&!last.media?.length)
      rows.push({role:'image_pending',call_id,name:tool.name});
  }
  return rows;
}

function activityCard() {
  const box = el('details', 'chat-activity');
  const heading = el('summary', 'activity-head');
  heading.onclick = () => { box.dataset.manualDisclosure = 'true'; };
  heading.append(el('strong', '', 'Activity'), el('span', 'activity-count'));
  box.append(heading, el('div', 'activity-list'));
  return box;
}

function updateActivity(box: HTMLDetailsElement, group: Timeline, old: Timeline | undefined, options:Options) {
  const {onError,mediaSource}=options;
  let calls = 0, samples = 0, problem = false, latest = '';
  const list = box.lastElementChild!;
  const hasReasoning = group.items.some(item => item.role === 'summary' || item.role === 'reasoning');
  showActivityReasoning(box, hasReasoning);
  // A restored activity can contain hundreds of calls. Keep its heading
  // current, then build the list on first open using the latest frames.
  const deferred=!box.open&&!list.childElementCount;
  box.ontoggle=deferred?()=>{
    if(box.open)updateActivity(box,group,undefined,options);
  }:null;
  group.items.forEach((item, i) => {
    const existing = list.children[i], previous = existing ? old?.items[i] : undefined;
    let view: HTMLElement;
    if (item.role === 'tool') {
      calls++;
      problem ||= item.frames.some(m => attention.has(m.state || ''));
      latest = (item.name || 'Tool') + ' · ' + frameState(item.frames[item.frames.length - 1]);
      if(deferred)return;
      if (existing && previous?.role === 'tool' && previous.name === item.name && previous.frames[0].call_id === item.frames[0].call_id) {
        if(previous.frames.length===item.frames.length&&item.frames.every((frame,index)=>frame===previous.frames[index]))return;
        updateTool(existing as ToolElement, item, previous, options);
        return;
      }
      const detail = el('details', 'tool-record');
      updateTool(detail, item, undefined, options);
      view = detail;
    } else {
      const sample = item.role === 'activity' && item.kind === 'sample';
      if (sample) samples++;
      problem ||= attention.has(item.state || '');
      latest = item.role === 'summary' ? 'Reasoning summary' : item.role === 'reasoning' ? 'Model reasoning' : item.text;
      if(deferred)return;
      if (sameEvent(previous, item)) return;
      if (item.role === 'summary' || item.role === 'reasoning') {
        if (existing && previous?.role === item.role) {
          richText(existing.lastElementChild!, item.text, onError,mediaSource);
          return;
        }
        view = el('section', 'reasoning-summary');
        const body = el('div', 'reasoning-body');
        richText(body, item.text, onError,mediaSource);
        view.append(el('strong', '', latest), body);
      } else {
        view = el('div', sample ? 'activity-sample' : 'activity-notice');
        view.append(el('span', '', item.text));
        if (item.time) view.append(stamp(item.time));
      }
    }
    if (existing) existing.replaceWith(view);
    else list.append(view);
  });
  while(list.children.length>group.items.length)list.lastElementChild!.remove();
  const summary = box.querySelector('.activity-count')!;
  let count = [samples ? samples + (samples === 1 ? ' model request' : ' model requests') : '',
    calls ? calls + (calls === 1 ? ' tool call' : ' tool calls') : ''].filter(Boolean).join(' · ');
  if (hasReasoning) count = [count, 'Thinking'].filter(Boolean).join(' · ');
  const status = problem ? [count, 'Needs attention'].filter(Boolean).join(' · ') : group.live ? latest : count || latest;
  if(summary.textContent!==status)summary.textContent=status;
  box.classList.toggle('is-live',!!group.live);
  summary.classList.toggle('attention', problem);
}

export function updateSelectionProgress(element: HTMLElement, {messages, session, connected, ready}: SessionView & {messages: Message[]}, realtime: boolean) {
  const current = messages.findLast(
    m => m.role === 'user' || (m.role === 'activity' && m.kind === 'sample')
  );
  element.hidden = !(realtime && session && connected && !ready && current?.role === 'activity' &&
    current.provider_role === 'task selection' && current.state === 'started');
}

const bottomGap=(log:HTMLElement)=>log.scrollHeight-log.clientHeight-log.scrollTop;
const jumpDistance=56;
export const atLatest=(log:HTMLElement)=>bottomGap(log)<jumpDistance;

export function restoreTranscriptScroll(log:HTMLElement,top:number) {
  log.scrollTop=top;
  if(log.scrollTop===top)return;
  // On reattachment, content-visibility placeholders can clamp the offset.
  // The first layout measures the visible rows before the browser paints.
  const layout=new ResizeObserver(()=>{
    layout.disconnect();
    log.scrollTop=top;
  });
  layout.observe(log);
}

export function transcriptStage(log:HTMLElement) {
  const stage=el('div','transcript-stage'),jump=el('button','jump-latest','Jump to latest');
  log.tabIndex=0;log.setAttribute('aria-label','Session transcript');
  jump.type='button';jump.hidden=true;jump.prepend(icon('down'));
  jump.onclick=()=>{
    log.focus({preventScroll:true});
    log.scrollTo({top:log.scrollHeight,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
  };
  let pinnedRow:Element|null=null;
  const position=()=>{
    // Start following at the bottom. Reflow of estimated rows may move the
    // browser's scroll anchor slightly before the resize callback arrives.
    const gap=bottomGap(log),hidden=gap<jumpDistance;
    if(gap<1)pinnedRow=log.lastElementChild;
    else if(!hidden||pinnedRow!==log.lastElementChild)pinnedRow=null;
    if(jump.hidden!==hidden)jump.hidden=hidden;
  };
  log.addEventListener('scroll',position);
  log.addEventListener('reasoning-visibility-change',position);
  // A disclosure or image can grow while the scroll offset stays at zero.
  log.addEventListener('toggle',position,true);
  log.addEventListener('image-preview-resize',()=>{
    // Sample before the placeholder takes on the decoded image's aspect ratio.
    const pinned=atLatest(log);
    queueMicrotask(()=>{
      if(pinned)log.scrollTop=log.scrollHeight;
      position();
    });
  });
  log.addEventListener('transitionend',event=>{if(event.propertyName==='block-size'||event.propertyName==='height')position();});
  // A resize can coincide with replacing the transcript. Follow only the
  // same last row, never a newly opened Session or a restored history offset.
  new ResizeObserver(([entry])=>{
    if(!entry.contentRect.height){pinnedRow=null;return;}
    if(pinnedRow&&pinnedRow===log.lastElementChild)log.scrollTop=log.scrollHeight;
    position();
  }).observe(log);
  stage.append(log,jump);
  return stage;
}

export function createConversationRenderer(transcript: HTMLElement, options: Options) {
  const {onError,mediaSource,presentInput}=options;
  let previous: Row[] = [];
  let rendered:Message[]|undefined, wasLive=false;
  let inputIndex=-1, inputRow=-1;
  return (messages: Message[], {switched, ready, connected, session}: SessionView & {switched: boolean}) => {
    const live=connected&&!ready;
    if(!switched&&rendered===messages&&wasLive===live)return;
    const pinned = atLatest(transcript);
    if (switched || !previous.length) {
      transcript.replaceChildren();
      previous = [];
    }
    // ConversationSource retains objects only in a confirmed immutable prefix.
    // A user input resets all projection state, including open tool groups.
    const retained=inputRow>=0 && previous[inputRow]!==undefined && messages[inputIndex]===previous[inputRow];
    const first=retained?inputRow:0;
    const rows=project(messages,retained?inputIndex:0,previous.slice(0,first),live);
    inputIndex=messages.findLastIndex(item=>item.role==='user');
    inputRow=rows.findLastIndex(item=>item.role==='user');
    if (!rows.length) {
      const empty=el('div','empty-conversation');
      empty.append(icon('butterfly'),el('p','panel-hint',session?'No messages in this session yet.':'Start a session to begin a conversation.'));
      transcript.replaceChildren(empty);
    } else {
      for(let i=first;i<rows.length;i++) {
        const item=rows[i];
        const old = previous[i], existing = transcript.children[i];
        if (item.role === 'timeline') {
          item.live = live && i > inputRow;
          const reuse = old?.role === 'timeline';
          const card = reuse ? existing as HTMLDetailsElement : activityCard();
          updateActivity(card, item, reuse ? old : undefined, options);
          if (!reuse) {
            if (existing) existing.replaceWith(card);
            else transcript.append(card);
          }
        } else if(item.role==='image_pending') {
          if(old?.role==='image_pending'&&old.call_id===item.call_id)continue;
          const frame=el('div','image-preview image-generation'),status=el('span','image-status');
          frame.dataset.state='loading';status.setAttribute('role','status');
          status.append(waitMark(),item.name==='edit_image'?'Editing image…':'Generating image…');
          frame.append(status);
          if(existing)existing.replaceWith(frame);else transcript.append(frame);
        } else if(item.role==='media_result') {
          const reuse=old?.role==='media_result'&&old.call_id===item.call_id;
          const card=reuse?existing as HTMLElement:el('article','chat-entry assistant media-result');
          if(!reuse){const head=el('header');head.append(el('strong','','Echidna'),el('small','',item.name.replaceAll('_',' ')));card.append(head,el('div','message-body'),el('div','chat-media'));}
          if(!reuse||old.text!==item.text)richText(card.querySelector('.message-body')!,item.text,onError,mediaSource);
          if(mediaSource)renderMedia(card.querySelector<HTMLElement>('.chat-media')!,item.media,mediaSource);
          if(!reuse){if(existing)existing.replaceWith(card);else transcript.append(card);}
        } else if (!sameEvent(old, item)) {
          if (item.role === 'assistant' && old?.role === 'assistant' && old.time === item.time) {
            const state = existing.querySelector<HTMLElement>('.message-state')!;
            if(item.state!==old.state){
              state.textContent = label(item.state);
              state.hidden = !item.state;
            }
            if (old.text !== item.text) richText(existing.querySelector('.message-body')!, item.text, onError,mediaSource);
            updateMedia(existing.querySelector<HTMLElement>('.chat-media')!,item,mediaSource);
            continue;
          }
          const view = chatRow(item, onError,mediaSource);
          if(item.role==='assistant')view.querySelector('header')!.append(messageCopy(()=>(previous[i] as ChatMessage).text,onError));
          if(item.role==='user')presentInput?.(view,item.text);
          if (existing) existing.replaceWith(view);
          else transcript.append(view);
        }
      }
      while (transcript.children.length > rows.length) transcript.lastElementChild!.remove();
      if(previous.length && rows.length>previous.length && pinned && !ready)revealPaperContent(transcript.lastElementChild as HTMLElement);
    }
    if (switched || pinned) transcript.scrollTop = transcript.scrollHeight;
    previous = rows;
    rendered=messages;
    wasLive=live;
  };
}
