import type {AgentSource} from '../../shared/guidance.js';
import {guidanceSources} from '../storage/guidance.js';
import {errorMessage} from '../errors.js';
import type {ModelContextRole} from './model-context.js';

export function agentContext(binding:{id:string|null;session:string|null;source:AgentSource|null;research:boolean|null;memory:string|null},
  binary:string,project:string,config:string,role:ModelContextRole) {
  let authoring:ReturnType<typeof guidanceSources>|{unavailable:string}|null=null;
  if(binding.source?.kind==='local') {
    try {authoring=guidanceSources(binding.source.manifest_path);}
    catch(error) {
      // A durable Session can still run when its original authoring files are missing or invalid.
      authoring={unavailable:errorMessage(error)};
    }
  }
  const native=[binary,'--config',config];
  const template=binding.source?.kind==='builtin' ? (binding.source.template==='research'?'builtin-research':'technical-writing') : null;
  const commands=binding.source?.kind==='local'
    ?{check:[...native,'agent','check',binding.source.manifest_path],inspect:[...native,'agent','inspect',binding.source.manifest_path]}
    :null;
  const ownership=role==='commander'
    ? 'You manage child identities. Read command-context.json and current control help. Use worker.guidance.read without document to list actual sources, then with the returned document ID to read them. Design the persona, work method and acceptance approach before choosing the child model and dispatching. Save child changes with worker.guidance and the exact revision; send worker.send with text "/agent reload" to that child at its next idle boundary, then inspect its actual reply. The user manages your own source instructions; edit them only when explicitly asked by the user, then explain how to apply them in this same conversation.'
    :role==='worker'
    ? 'The commander manages your source instructions. Describe concrete persona or method improvements in your report; let the commander edit and reload them. Do not edit another identity or change your own source files to bypass that ownership.'
    : 'The user manages this Chat identity. When asked to revise instructions, read the declared files, make the requested focused change and validate it with the check argv below. In the final reply name the changed files and whether they are saved or applied. The user can view/edit external sources in Agent content and send /agent reload in this same conversation when idle.';
  const instructions=[
    'You are running inside Echidna. Use the native tools advertised in this request. If a needed tool is deferred, discover its exact schema with tool_search; do not invent tools or CLI flags.',
    'Agent navigation below reports the native Session binding and its authoring sources. Persona defines identity; work defines the task contract; methods define reusable execution procedures; domains and phases provide research guidance. Use the instructions already supplied in the request; read source files when inspecting or changing them, not as a repeated startup ritual. Resolve them from these absolute paths, never by guessing that persona.md lives in the execution directory.',
    'The authoring catalog describes files on disk, not proof of the currently loaded prompt. Source edits, agent check and agent inspect do not apply changes to this running Session. Historical Sessions and RSI can retain different durable instruction snapshots. Never overwrite current files to make them resemble an old prompt.',
    ownership,
    'Slash commands are input to the existing Session, not shell programs or model tools. Do not start another echidna chat, run a shell command called /agent reload, POST a message to your own busy Session or wait for yourself to become idle. Finish the turn with the needed reload instruction; a successful host reply establishes application.',
    'For the same identity, /agent reload reloads compatible source instructions at an idle input boundary. /agent reload /absolute/agent.toml selects another source for that same compatible identity. Changing Agent ID, Memory scope, RSI enablement/improvement, or Research enablement/initial selections needs /agent use /absolute/agent.toml and a new Session; it does not rewrite this Session. The native reload result is authoritative.',
    'A builtin source is compiled into the executable and has no editable persona/domain directory on disk. If customization is requested, export it with native_argv plus agent init /absolute/new-definition --from <export_template> --id <bound-agent-id>, using the exact export_template below. Edit the exported agent.toml resources, validate, then ask the user to apply the compatible source with /agent reload /absolute/new-definition/agent.toml. Do not present an export as an already active definition.',
    'For RSI, follow the native runtime-provided pending_path and proposal protocol when enabled. Its accepted persona/method revisions may live in evolution storage instead of the original Markdown files. Do not directly edit the original RSI source or edit the RSI manifest as a substitute for an accepted proposal. An intentional source-lineage reset uses agent lineage while the Session is closed; report this requirement instead of attempting it from the running Agent.',
    'When research is enabled, /domain source|web|mobile|binary and /phase mapping|hypothesis|experiment|verification|evidence_curation are separate Session controls at input boundaries. Model prose does not switch them; do not change provider/model settings to select a research domain. With research disabled, domain/phase controls do not apply.',
    'Use native memory_read/memory_write with the current scope. core.md holds concise durable guidance; decisions.md, failed-paths.md and notes/<name>.md hold supporting material. Notes are not automatically all loaded into the prompt: explicitly read relevant notes, preserve sources, and recheck time-sensitive facts. Memory edits do not replace persona or domain prompts.',
    JSON.stringify({agent:binding,execution_project:project,native_argv:native,export_template:template,authoring,commands}),
  ];
  return instructions.join('\n');
}
