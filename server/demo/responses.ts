import {missionEvents} from './missions.js';
import {withoutModelContext} from '../settings/model-context.js';
export const NOTES = 'The team finished the first draft. The next review is on Friday.';
export const CORE = '# Field notes\n\n## Project decisions\n- Keep summaries concise.\n- Review the draft on Friday.\n';
export const CHECK_TASK = 'Run the two release checks and show the JSON result.';
export const CHECK_ANSWER = 'Both release checks completed.\n\n```json\n{"checks": 2, "status": "passed"}\n```';
export const CHECK_SUMMARY = 'I will compare both command results before reporting the release status.';
export const IMAGE_ANSWER = 'The offline demo received the attached image.';
const candidatesPrefix = 'TASK_CONTEXT_CANDIDATES_V1\n';

interface DemoPart { type?: string; text?: string }
interface DemoInput { type?: string; role?: string; content?: DemoPart[]; call_id?: string; output?: string }
export interface DemoRequest { input: DemoInput[]; tools?: unknown[]; instructions?: string }
export type DemoEvent =
  | {type:'response.output_text.delta'; delta:string}
  | {type:'response.output_item.done'; item:{type:'function_call'; call_id:string; name:string; arguments:string}}
  | {type:'response.reasoning_summary_text.done'; item_id:string; output_index:number; summary_index:number; text:string}
  | {type:'response.completed'; response:{id:string; usage:{
      input_tokens:number; input_tokens_details:{cached_tokens:number}; output_tokens:number;
    }}};

function selection(items: DemoInput[]): string {
  const lists = items.flatMap(item => (item.content ?? []).flatMap(part =>
    part.text?.startsWith(candidatesPrefix) ? [part.text.slice(candidatesPrefix.length)] : []));
  if (lists.length !== 1) throw new Error('Expected one Echidna task selection candidate list.');
  const candidates = JSON.parse(lists[0]) as {tasks:{ref:string}[]; input:{ref:string};
    context:{ref:string; summary_ref?:string; task_ref?:string; summary_task_refs?:string[]}[]};
  const ref = (row: {ref:string}) => {
    if (typeof row.ref !== 'string') throw new Error('Expected a task selection reference.');
    return row.ref;
  };
  const summary = candidates.context.find(row=>row.summary_ref);
  const focus = summary ? candidates.tasks.find(task=>task.ref===summary.task_ref) : candidates.tasks[0];
  if(summary&&!focus)throw new Error('Expected the summary owner in the demo task list.');
  return JSON.stringify({
    relation:focus ? 'continue' : 'new',
    focus:focus ? {kind:'existing',task_ref:ref(focus)} : {kind:'new_from_input',input_ref:ref(candidates.input)},
    related_task_refs:summary?.summary_task_refs?.filter(id=>id!==focus?.ref)??[],
    required_context_refs:summary ? [ref(summary)] : candidates.context.map(ref), unresolved_references:[],
  });
}

function toolAnswer(item: DemoInput): string {
  if (typeof item.output !== 'string' || typeof item.call_id !== 'string') throw new Error('Expected a tool result.');
  if (item.call_id.startsWith('demo-checks-')) {
    const batch = JSON.parse(item.output) as {status:string; output:{commands:{status:string}[]}};
    const commands = batch.output.commands;
    if (batch.status !== 'succeeded' || commands.length !== 2 || commands.some(c => c.status !== 'succeeded')) {
      throw new Error('The release checks did not both complete.');
    }
    return CHECK_ANSWER;
  }
  return item.output.includes(NOTES) ? NOTES :
    'The offline demo received the file result. The original sample notes are unavailable.';
}

export function demoEvents(wire: DemoRequest, number: number): DemoEvent[] {
  const mission=missionEvents(wire,number);if(mission)return mission;
  const events: DemoEvent[] = [];
  let counts: [number, number, number] = [1240, 820, 18];
  if (!wire.tools?.length && wire.instructions?.includes('continuation handoff')) {
    events.push({type:'response.output_text.delta',delta:JSON.stringify({
      concise_progress:'Offline demo handoff. Check the recorded tool results before drawing conclusions.',
      unresolved_questions:[],next_step_notes:[],
    })});
    counts=[710,350,32];
  } else if (!wire.tools?.length) {
    const image = wire.input.some(item => item.content?.some(part => part.type === 'input_image'));
    const delta = image ? JSON.stringify({schema_version:2, summary:IMAGE_ANSWER, extracted_text:null,
      regions:[], task_observations:[], uncertainty:['The offline demo does not analyze image content.']}) : selection(wire.input);
    events.push({type:'response.output_text.delta', delta});
    counts = [560, 320, 48];
  } else {
    // Source refresh can append progress alone after the tool result. A real
    // next instruction may share a message with that progress.
    const latest = wire.input.findLast(item => item.type === 'function_call_output' ||
      (item.role === 'user' && !item.content?.every(part =>
        /^Source-bound task progress for task:[^\n]+; derived navigation, not an independent fact:\n/.test(part.text ?? ''))));
    if (!latest) throw new Error('Expected user input or a tool result.');
    if (latest.type === 'function_call_output') {
      events.push({type:'response.output_text.delta', delta:toolAnswer(latest)});
      counts = [1420, 1110, 24];
    } else if (!Array.isArray(latest.content)) {
      throw new Error('Expected user content parts.');
    } else if (latest.content.some(part => part.type === 'input_image')) {
      events.push({type:'response.output_text.delta', delta:IMAGE_ANSWER});
    } else if (latest.content.some(part => part.text !== undefined && withoutModelContext(part.text) === CHECK_TASK)) {
      events.push({type:'response.reasoning_summary_text.done', item_id:'demo-checks-reasoning-'+number, output_index:0, summary_index:0, text:CHECK_SUMMARY});
      const commands = [{argv:['printf', 'Release checks passed\\n']},
        {argv:[process.execPath, '-e', "console.error('Review reminder')"]}];
      events.push({type:'response.output_item.done', item:{type:'function_call', call_id:'demo-checks-' + number,
        name:'run_commands', arguments:JSON.stringify({mode:'serial', commands})}});
    } else {
      events.push({type:'response.output_item.done', item:{type:'function_call', call_id:'demo-read-' + number,
        name:'read_file', arguments:JSON.stringify({path:'field-notes.md'})}});
    }
  }
  const [input_tokens, cached_tokens, output_tokens] = counts;
  events.push({type:'response.completed', response:{id:'demo-response-' + number,
    usage:{input_tokens, input_tokens_details:{cached_tokens}, output_tokens}}});
  return events;
}
