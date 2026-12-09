import {node as el} from '../dom.js';
import { attention, label, stamp } from './presentation.js';
import { richText } from './rich-text.js';
import {renderMedia,type MediaSource} from './media.js';
import {showActivityReasoning} from './reasoning-display.js';
import { frameState, sameEvent, updateTool } from './tool-activity.js';
import type { Message, ChatMessage } from '../../shared/conversation.js';
import type { Options, ListChildren, OnError, ReadOutput, Row, SessionView, Timeline, ToolElement, ToolRecord } from './types.js';

function chatRow(item: ChatMessage, onError: OnError, mediaSource?:MediaSource) {
  const row = el('article', 'chat-entry ' + item.role), head = el('header', '');
  head.append(el('strong', '', {user:'You', assistant:'Echidna', system:'CLI'}[item.role]));
  if (item.time) head.append(stamp(item.time));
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

function project(messages: Message[]) {
  const rows: Row[] = [];
  let activity: Timeline | undefined, command = false, stopped = false;
  const openTools = new Map<string, ToolRecord>();
  for (const msg of messages) {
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

function updateActivity(box: HTMLDetailsElement, group: Timeline, old: Timeline | undefined, onError: OnError, onReadOutput?: ReadOutput, onListChildren?: ListChildren,mediaSource?:MediaSource) {
  let calls = 0, samples = 0, problem = false, latest = '';
  const list = box.lastElementChild!;
  group.items.forEach((item, i) => {
    const previous = old?.items[i], existing = list.children[i];
    let view: HTMLElement;
    if (item.role === 'tool') {
      calls++;
      problem ||= item.frames.some(m => attention.has(m.state || ''));
      latest = (item.name || 'Tool') + ' · ' + frameState(item.frames[item.frames.length - 1]);
      if (existing && previous?.role === 'tool' && previous.name === item.name && previous.frames[0].call_id === item.frames[0].call_id) {
        updateTool(existing as ToolElement, item, previous, onReadOutput, onListChildren,mediaSource);
        return;
      }
      const detail = el('details', 'tool-record');
      updateTool(detail, item, undefined, onReadOutput, onListChildren,mediaSource);
      view = detail;
    } else {
      const sample = item.role === 'activity' && item.kind === 'sample';
      if (sample) samples++;
      problem ||= attention.has(item.state || '');
      latest = item.role === 'summary' ? 'Reasoning summary' : item.role === 'reasoning' ? 'Model reasoning' : item.text;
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
  const summary = box.querySelector('.activity-count')!;
  let count = [samples ? samples + (samples === 1 ? ' model request' : ' model requests') : '',
    calls ? calls + (calls === 1 ? ' tool call' : ' tool calls') : ''].filter(Boolean).join(' · ');
  const hasReasoning = group.items.some(item => item.role === 'summary' || item.role === 'reasoning');
  if (hasReasoning) count = [count, 'Thinking'].filter(Boolean).join(' · ');
  showActivityReasoning(box, hasReasoning);
  summary.textContent = problem ? [count, 'Needs attention'].filter(Boolean).join(' · ') : group.live ? latest : count || latest;
  summary.classList.toggle('attention', problem);
}

export function updateSelectionProgress(element: HTMLElement, {messages, session, connected, ready}: SessionView & {messages: Message[]}, realtime: boolean) {
  const current = messages.findLast(
    m => m.role === 'user' || (m.role === 'activity' && m.kind === 'sample')
  );
  element.hidden = !(realtime && session && connected && !ready && current?.role === 'activity' &&
    current.provider_role === 'task selection' && current.state === 'started');
}

export function createConversationRenderer(transcript: HTMLElement, {onError, onReadOutput, onListChildren,mediaSource}: Options) {
  let previous: Row[] = [];
  return (messages: Message[], {switched, ready, connected, session}: SessionView & {switched: boolean}) => {
    const pinned = transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop < 56;
    const rows = project(messages);
    if (switched || !previous.length) {
      transcript.replaceChildren();
      previous = [];
    }
    if (!rows.length) {
      transcript.replaceChildren(el('p', 'panel-hint', session ? 'No messages in this session yet.' : 'Start a session to begin a conversation.'));
    } else {
      const lastUser = rows.findLastIndex(item => item.role === 'user');
      rows.forEach((item, i) => {
        const old = previous[i], existing = transcript.children[i];
        if (item.role === 'timeline') {
          item.live = connected && !ready && i > lastUser;
          const reuse = old?.role === 'timeline';
          const card = reuse ? existing as HTMLDetailsElement : activityCard();
          updateActivity(card, item, reuse ? old : undefined, onError, onReadOutput, onListChildren,mediaSource);
          if (!reuse) {
            if (existing) existing.replaceWith(card);
            else transcript.append(card);
          }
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
            state.textContent = label(item.state);
            state.hidden = !item.state;
            if (old.text !== item.text) richText(existing.querySelector('.message-body')!, item.text, onError,mediaSource);
            updateMedia(existing.querySelector<HTMLElement>('.chat-media')!,item,mediaSource);
            return;
          }
          const view = chatRow(item, onError,mediaSource);
          if (existing) existing.replaceWith(view);
          else transcript.append(view);
        }
      });
      while (transcript.children.length > rows.length) transcript.lastElementChild!.remove();
    }
    if (switched || pinned) transcript.scrollTop = transcript.scrollHeight;
    previous = rows;
  };
}
