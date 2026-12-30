import type { ChatMessage, Message, ToolFrame } from '../../shared/conversation.js';
import { mediaReference,numberField, object, stringField } from './protocol.js';

export function historyFromExport(data: Record<string, unknown>): Message[] {
  if (!Array.isArray(data.transcript)) throw new Error('The CLI export has no transcript.');
  const messages: Message[] = [];
  const calls = new Map<string, unknown>();
  for (const raw of data.transcript) {
    const item = object(raw);
    switch (item.kind) {
      case 'text':
      case 'image_artifact': {
        const role = item.role;
        if (role !== 'user' && role !== 'assistant') throw new Error('Invalid CLI transcript role.');
        const entry: ChatMessage = {role, text:'', time:null, state:null,restored:true};
        if (item.kind === 'text') entry.text = stringField(item, 'text');
        else {
          const artifact = stringField(item, 'artifact_id'), previous = messages.at(-1);
          if (role === 'user' && previous?.role === role && !previous.image_artifact) {
            previous.image_artifact = artifact;
            break;
          }
          entry.image_artifact = artifact;
        }
        messages.push(entry);
        break;
      }
      case 'audio_artifact': {
        const role=item.role;if(role!=='user'&&role!=='assistant')throw new Error('Invalid CLI transcript role.');
        const artifact=stringField(item,'artifact_id'),previous=messages.at(-1);
        if(previous?.role===role&&!previous.audio_artifact)previous.audio_artifact=artifact;
        else messages.push({role,text:'',time:null,state:null,restored:true,audio_artifact:artifact});
        break;
      }
      case 'tool_call': {
        const call = object(item.call), id = stringField(call, 'call_id');
        calls.set(id, call.arguments);
        messages.push({role:'tool', name:stringField(call, 'name'), call_id:id, stage:'requested', state:'requested',
          time:null, text:JSON.stringify(call.arguments, null, 2)});
        break;
      }
      case 'tool_result': {
        const result = object(item.result), name = stringField(result, 'tool_name'), id = stringField(result, 'call_id');
        let output = result.output;
        const base = {role:'tool', name, call_id:id, time:null} as const;
        if (name === 'run_commands' && output && typeof output === 'object' && 'commands' in output && Array.isArray(output.commands)) {
          const args = calls.get(id);
          const commands = args && typeof args === 'object' && 'commands' in args && Array.isArray(args.commands) ? args.commands : [];
          for (const rawChild of output.commands) {
            const child = object(rawChild), index = numberField(child, 'index');
            const frame: ToolFrame = {...base, stage:'child_result', state:stringField(child, 'status'), index,
              result:object(child.result), text:JSON.stringify(child.result, null, 2)};
            if (index < commands.length) {
              const argv = object(commands[index]).argv;
              if (!Array.isArray(argv) || !argv.every(a => typeof a === 'string')) throw new Error('Invalid command arguments in CLI transcript.');
              frame.argv = argv;
              frame.count = commands.length;
            }
            messages.push(frame);
          }
          const {commands: _children, ...batch} = object(output);
          output = batch;
        }
        const media=output&&typeof output==='object'&&'media' in output&&Array.isArray(output.media)?output.media.map(mediaReference):undefined;
        messages.push({...base, stage:'recorded', state:stringField(result, 'status'), text:JSON.stringify(output, null, 2),
          ...(output&&typeof output==='object'&&!Array.isArray(output)?{result:object(output)}:{}),...(media?{media}:{})});
        break;
      }
      case 'unsupported':
        messages.push({role:'system', state:null, time:null, text:'Unsupported transcript item (' + stringField(item, 'content_kind') + ').'});
        break;
      // Provider continuation fields are never displayed as conversation history.
    }
  }
  return messages;
}
