import { toolPayload } from './tool-payload.js';
import {node as el} from '../dom.js';
import { attention, label, stamp } from './presentation.js';
import { boundedPreview, commandOutput } from './command-output.js';
import {processBadge} from './receipt.js';
import type { ToolFrame, Message } from '../../shared/conversation.js';
import type { ActivityItem, FrameElement, ListChildren, Options, ReadOutput, Row, ToolElement, ToolRecord } from './types.js';

function badge(text: string, state: string) {
  const item = el('span', 'tool-state', text);
  item.dataset.state = state;
  if (attention.has(state)) item.classList.add('attention');
  return item;
}

export function frameState(msg: ToolFrame) {
  if(msg.name==='run_command'||msg.name==='run_commands'){
    if(msg.stage==='recorded'&&msg.state==='succeeded')return 'Call returned';
    if(msg.stage==='requested'||msg.stage==='unknown')return 'Outcome unconfirmed';
  }
  if (msg.stage === 'checkpointed') return 'Checkpoint saved' + (msg.state && msg.state !== msg.stage ? ' · ' + label(msg.state) : '');
  return label(msg.state || msg.stage);
}

function childTitle(msg: ToolFrame) {
  if (msg.index !== undefined) return 'Subcommand ' + (msg.index + 1) + (msg.count ? '/' + msg.count : '');
  const sub = /subcommand (\d+\/\d+)/i.exec(msg.text.split('\n').find(s => s.trim()) || '');
  return sub ? 'Subcommand ' + sub[1] : 'Subcommand';
}

function childCommand(frame: ToolFrame) {
  let args = frame.argv;
  if (!args && frame.stage === 'checkpointed') {
    // ContentView prints the argv array as consecutive "- value" lines immediately after "Command:".
    const match = /\nCommand:\n((?:- [^\n]*(?:\n|$))+)/.exec(frame.text);
    if (match) args = match[1].replace(/\n$/, '').split('\n').map(line => line.slice(2));
  }
  if (!Array.isArray(args)) return '';
  return args.map(s => {
    if (/^[\w@%+=:,./-]+$/.test(s)) return s;
    return s.includes("'") ? JSON.stringify(s) : "'" + s + "'";
  }).join(' ');
}

const childStages = new Set(['checkpointed', 'child_result', 'retained']);

function frameView(frame: ToolFrame, onReadOutput?: ReadOutput): FrameElement {
  const child = childStages.has(frame.stage);
  const singleOutput = frame.name === 'run_command' && (frame.stage === 'recorded'||frame.stage==='unknown');
  // The tool disclosure owns the single command's output. Each batch child owns its own disclosure.
  if (singleOutput) {
    const block: FrameElement = el('div', 'tool-frame command-result');
    block.loadOutput = commandOutput(block, frame, onReadOutput);
    return block;
  }
  const block = el('details', child ? 'tool-frame subcommand' : 'tool-frame batch-frame');
  const head = el('summary', 'frame-head');
  block.append(head);
  if (child) {
    if(frame.index!==undefined)block.dataset.member=String(frame.index);
    const name = childTitle(frame), command = childCommand(frame);
    head.append(el('span', 'frame-title', name.replace(/^Subcommand /, '')));
    if (command) {
      const code = el('code', 'command-name', command);
      code.title = command;
      head.append(code);
    }
    if (frame.state && frame.state !== frame.stage) head.append(frame.state==='succeeded'?badge('Saved','saved'):badge(label(frame.state), frame.state));
    head.setAttribute('aria-label', [name, command, label(frame.state)].filter(Boolean).join(' · '));
    const load = commandOutput(block, frame, frame.index !== undefined ? onReadOutput : undefined);
    block.ontoggle = () => { if (block.open) void load(); };
  } else {
    const titles: Record<string,string> = {started:'Input', requested:'Input', recorded:'Result', unknown:'Outcome unknown'};
    const title = titles[frame.stage] || label(frame.stage);
    head.append(el('span', 'frame-title', title));
    if (frame.time) head.append(stamp(frame.time));
    if (frame.text) block.append(toolPayload(frame.name==='run_commands'?{...frame,text:boundedPreview(frame.text)}:frame));
    if (frame.stage === 'recorded' && frame.name !== 'run_commands') block.open = true;
  }
  return block;
}

export function sameEvent(a: Message | Row | ActivityItem | undefined, b: Message) {
  if (!a || !('text' in a) || a.role !== b.role || a.text !== b.text || a.time !== b.time || a.state !== b.state) return false;
  if ('media' in a || 'media' in b)if(JSON.stringify('media' in a?a.media:undefined)!==JSON.stringify('media' in b?b.media:undefined))return false;
  if (a.role === 'tool' && b.role === 'tool') return a.stage === b.stage && a.call_id === b.call_id && a.name === b.name;
  if ((a.role === 'user'||a.role==='assistant') && (b.role === 'user'||b.role==='assistant')) return a.inbox_id===b.inbox_id&&a.image_name === b.image_name && a.image_artifact === b.image_artifact&&a.audio_artifact===b.audio_artifact;
  return true;
}

function retainedChildren(node: HTMLDetailsElement, callId: string, onListChildren: ListChildren, onReadOutput?: ReadOutput) {
  const list = el('div', 'retained-children');
  node.append(list);
  let phase: string | null, queried: string | null, known = new Set<number>(), total: number | undefined;
  const supplemental = new Map<number, HTMLElement>();
  const error = el('div', 'output-meta'), retry = el('button', 'small-button', 'Retry');
  retry.type = 'button';
  retry.onclick = () => { queried = null; void discover(); };
  async function discover() {
    if (!node.open || !phase || phase === queried) return;
    const requested = queried = phase;
    error.remove();
    try {
      const {children,receipts} = await onListChildren(callId);
      if (requested !== phase || !node.contains(list)) return;
      const members=receipts?.flatMap(row=>row.child_index===null?[]:[{index:row.child_index,state:null,exit_code:row.exit_code}])??children;
      for (const child of members) {
        if (known.has(child.index) || supplemental.has(child.index)) continue;
        const view = frameView({...child, time:null, text:'', role:'tool', count:total??members.length, stage:'retained', name:'run_commands', call_id:callId}, onReadOutput);
        supplemental.set(child.index, view);
        list.append(view);
      }
      for(const row of receipts??[]) {
        const head=node.querySelector<HTMLElement>('[data-member="'+row.child_index+'"] > summary');
        if(!head)continue;
        const [text,state]=processBadge(row);
        head.querySelector('.tool-state')?.remove();
        head.append(badge(text,state));
        head.setAttribute('aria-label','Subcommand '+(row.child_index!+1)+'/'+members.length+' · '+row.summary);
      }
    } catch (err) {
      if (requested !== phase) return;
      error.replaceChildren('Could not load retained subcommands. ' + (err instanceof Error ? err.message : String(err)) + ' ', retry);
      list.append(error);
    }
  }
  node.ontoggle = () => void discover();
  return (frames: ToolFrame[]) => {
    const stage = frames[frames.length - 1].stage;
    phase = ['recorded', 'unknown', 'requested'].includes(stage) ? stage : null;
    known = new Set(frames.flatMap(f => f.index === undefined ? [] : [f.index]));
    total = frames.find(f => Number.isInteger(f.count))?.count;
    for (const index of known) {
      supplemental.get(index)?.remove();
      supplemental.delete(index);
    }
    if (known.size === total) error.remove();
    void discover();
  };
}

export function updateTool(node: ToolElement, tool: ToolRecord, old: ToolRecord | undefined, {onReadOutput,onListChildren,inspectCommand}:Options) {
  const last = tool.frames[tool.frames.length - 1];
  const failedChild = tool.frames.some(m => ['checkpointed', 'child_result'].includes(m.stage) && m.state === 'failed');
  const warn = failedChild || attention.has(last.state || '');
  if (!old) {
    node.className = 'tool-record';
    const summary = el('summary', 'tool-head');
    summary.append(el('code', 'tool-name', tool.name || 'Tool'), badge('', ''));
    node.append(summary);
  }
  const state = node.querySelector<HTMLElement>(':scope > summary .tool-state')!;
  state.textContent = frameState(last) + (failedChild && last.stage !== 'checkpointed' ? ' · child failed' : '');
  state.dataset.state = failedChild ? 'partial_failure' :
    (tool.name==='run_commands'||tool.name==='run_command')&&last.state==='succeeded'?'saved':last.state || last.stage;
  state.classList.toggle('attention', warn);
  // Defer the actual frames until this disclosure is opened. Keep the latest
  // frames while the access check is in flight or the record is collapsed.
  const check=(tool.name==='run_command'||tool.name==='run_commands')&&inspectCommand;
  function show(){
    delete node.showCommand;
    node.ontoggle=tool.name==='run_command'?()=>{
      if(node.open)void node.querySelector<FrameElement>('.command-result')?.loadOutput?.();
    }:null;
    node.replaceChildren(node.firstElementChild!,el('div','tool-frames'));
    const callId=tool.frames[0].call_id;
    if(tool.name==='run_commands'){
      if(callId&&onListChildren)node.syncChildren=retainedChildren(node,callId,onListChildren,onReadOutput);
      const records=el('details','batch-records');
      records.append(el('summary','','Batch details'),el('div','batch-frames'));
      node.append(records);
    }
    renderFrames(node,tool,undefined,onReadOutput);
  }
  if(check)node.resetCommand=reason=>{
    delete node.syncChildren;
    node.replaceChildren(node.firstElementChild!);
    if(reason&&node.open)node.append(el('p','output-note attention command-unavailable',reason));
    else node.open=false;
    node.showCommand=show;
    node.ontoggle=()=>{if(node.open)check(node);};
  };
  if(!old||node.showCommand){
    node.showCommand=show;
    if(!old)node.ontoggle=()=>{if(node.open)check?check(node):node.showCommand?.();};
    return;
  }
  renderFrames(node, tool, old, onReadOutput);
}

function renderFrames(node: ToolElement, tool: ToolRecord, old: ToolRecord | undefined, onReadOutput?: ReadOutput) {
  const body = node.children[1];
  const batchRecords = tool.name === 'run_commands' ? node.querySelector('.batch-frames') : null;
  let bodyIndex = 0, batchIndex = 0;
  tool.frames.forEach((frame, i) => {
    const inBatchRecord = batchRecords && !childStages.has(frame.stage);
    const parent = inBatchRecord ? batchRecords : body;
    const previous = parent.children[inBatchRecord ? batchIndex++ : bodyIndex++];
    if (previous && sameEvent(old?.frames[i], frame)) return;
    const detail = frameView(frame, onReadOutput);
    if (previous) {
      if (previous instanceof HTMLDetailsElement && previous.open && detail instanceof HTMLDetailsElement) detail.open = true;
      previous.replaceWith(detail);
    } else parent.append(detail);
    if (node.open && 'loadOutput' in detail) void detail.loadOutput?.();
  });
  if (batchRecords) batchRecords.parentElement!.hidden = !batchIndex;
  node.syncChildren?.(tool.frames);
}
