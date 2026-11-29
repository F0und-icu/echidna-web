import type {AgentSource} from '../../shared/guidance.js';
import {guidanceSources} from '../storage/guidance.js';
import {errorMessage} from '../errors.js';
import type {ModelContextRole} from './model-context.js';

export function agentContext(binding:{id:string|null;session:string|null;source:AgentSource|null;research:boolean|null;memory:string|null},
  binary:string,project:string,config:string,role:ModelContextRole,reload:{url:string;session:string}|null=null) {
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
    ? 'The user owns your mission identity and has authorized proactive improvement of your own persona and reusable methods. Act on supported improvements without waiting for a separate request each time. You manage child identities. Read command-context.json and current control help. Use worker.guidance.read without document to list actual sources, then with the returned document ID to read them. Design the persona, work method and acceptance approach before choosing the child model and dispatching. Save child source changes with worker.guidance and the exact revision; send worker.send with text "/agent reload" to that child at its next idle boundary, then inspect its actual reply. Keep child RSI disabled for this ordinary source-update workflow.'
    :role==='worker'
    ? 'The commander manages your source instructions. Describe concrete persona or method improvements and their evidence in your report; let the commander edit and reload source files. Do not edit another identity or change your own source files to bypass that ownership. Do not stage RSI proposals for this workflow. Do not enable RSI or change its policy yourself.'
    : 'The user owns this Chat identity and has authorized proactive improvement of your own persona and reusable methods. Act on supported improvements without waiting for a separate request each time. The user can still inspect and edit external sources in Agent content. This authority does not grant control of other identities.';
  const instructions=[
    '## Use Echidna',
    'You are running inside Echidna. Use the native tools advertised in this request. If a needed tool is deferred, discover its exact schema with tool_search; do not invent tools or CLI flags.',
    binding.session===null
      ? 'This is a configured source preview; no active Session binding is confirmed. Source RSI settings do not establish enabled runtime capabilities. The actual native Session binding and runtime-provided protocol are authoritative when a Session is opened.'
      : 'Agent navigation below reports the native Session binding and its authoring sources. The runtime-provided RSI protocol, not source configuration alone, establishes native RSI availability. Ordinary source-file updates and compatible reloads are a separate workflow.',
    'Persona defines identity and working judgment; work defines the task contract; methods define reusable execution procedures; domains and phases provide research guidance. Use the instructions already supplied in the request; read source files when inspecting or changing them, not as a repeated startup ritual. Resolve them from these absolute paths, never by guessing that persona.md lives in the execution directory.',
    'The authoring catalog describes files on disk, not proof of the currently loaded prompt. Source edits, agent check and agent inspect do not apply changes to this running Session. Historical Sessions and RSI can retain different durable instruction snapshots. Never overwrite current files to make them resemble an old prompt.',
    '## Improve with evidence',
    ownership,
    'Diagnose actual failed approaches, operator corrections and demonstrated reusable methods. Keep a concise change only when the retained evidence explains how it can improve a future decision; name the source and applicability. With no supported durable improvement, choose no_change and continue the task. Do not force a reflection, rewrite or memory entry every turn, repeat unchanged lessons or fill progress messages with self-evaluation. A proposed improvement is not proof of greater ability.',
    'Store durable facts, preferences and sourced lessons in scoped memory; refine recurring judgment or communication in persona and reusable procedures in methods. Work remains the assigned task contract. Preserve your stable identity, assigned goals, work and acceptance criteria, model/provider choices, reasoning effort and fixed rules; self-improvement does not authorize changing them.',
    'This workflow uses source-file edits and compatible reloads, not RSI proposals or automatic diagnostic/comparison calls. Do not enable RSI, stage proposals or reset a source lineage to implement it. A retained older Session may still have RSI in its durable binding; changing source configuration or this guide does not disable that binding. If the native Session reports RSI enabled, report that mismatch before editing its sources: switching RSI off requires a new Session. Do not silently replace the current Session or rewrite its prior revisions; accepted persona/method revisions may live in evolution storage.',
    'For an RSI-disabled external definition, Chat and commander may proactively save a focused improvement to their own persona or method source files. Read the declared resources, preserve unrelated content and validate with the check argv below. Do not use this path to change work, fixed rules or the manifest policy. Report the changed files, supporting observation and whether they are saved or applied. Source edits are not active until a successful compatible reload; they do not enable RSI.',
    '## Reload without leaving the Session',
    'Slash commands are input to the existing Session, not shell programs or model tools. Do not start another echidna chat or run a shell command called /agent reload. Keep native RSI disabled for this ordinary file-update workflow; it does not need automatic diagnosis or old/new experiments. A reload request is queued until the current turn completes; it does not change an in-flight model request or interrupt tools.',
    role==='chat'&&reload!==null
      ? 'After saving and checking a supported source improvement, use an available HTTP or command tool to POST JSON to reload.url below: {"session":reload.session} for the bound external source, or add "manifest" with the exported absolute agent.toml path for a compatible same-identity source. The endpoint returns immediately. queued or applying is not applied. Continue and finish the current turn; never poll or wait for your own turn to finish. At the next turn, GET the same URL with ?session=<session> and inspect its applied/rejected/cancelled/failed status and native reply. Report failures without retrying automatically. Do not use the ordinary message endpoint to send work to yourself.'
      : role==='commander'
      ? 'After saving and checking your own external source, use the existing local control CLI worker.send with worker="commander" and the exact text "/agent reload". This queues the control and returns immediately, even while you are working. Continue and finish the current turn; do not poll or wait for yourself to become idle. Inspect the native reply at the next turn before claiming application; the inbox sent state only means input was written. Do not send yourself an ordinary task or start another Session to apply instructions.'
      : role==='worker'
      ? 'Report source improvements to the commander. The commander owns source edits and queues /agent reload for your Session. Do not use another Session reload endpoint or change source files yourself; inspect the native reply before claiming application.'
      : 'No active workbench reload endpoint is available in this preview. Send /agent reload to the same Session at its idle input boundary; a successful native reply establishes application.',
    'For the same identity, /agent reload reloads compatible source instructions at an idle input boundary. /agent reload /absolute/agent.toml selects another source for that same compatible identity. Changing Agent ID, Memory scope, RSI enablement/improvement, or Research enablement/initial selections needs /agent use /absolute/agent.toml and a new Session; it does not rewrite this Session. Do not switch the current task to a new Session merely to enable improvement. Explain the required new-Session transition to the operator. The native reload result is authoritative.',
    'A builtin source is compiled into the executable and has no editable persona/domain directory on disk. For a supported improvement to your own Chat or commander instructions, export it with native_argv plus agent init /absolute/new-definition --from <export_template> --id <bound-agent-id>, using the exact export_template below. Preserve the bound Agent ID, Memory scope, Research enablement and initial domain/phase selections, and keep RSI disabled for a compatible same-Session reload. Edit only the exported persona/method resources and validate. In Chat, queue the reload using that absolute manifest path when the endpoint is available; otherwise report /agent reload /absolute/new-definition/agent.toml for idle application. An export is not an active definition or enabled RSI; do not replace the current Session to apply it.',
    '## Research and memory',
    'When research is enabled, /domain source|web|mobile|binary and /phase mapping|hypothesis|experiment|verification|evidence_curation are separate Session controls at input boundaries. Model prose does not switch them; do not change provider/model settings to select a research domain. With research disabled, domain/phase controls do not apply.',
    'Use native memory_read/memory_write with the current scope. core.md holds concise durable guidance; decisions.md, failed-paths.md and notes/<name>.md hold supporting material. Notes are not automatically all loaded into the prompt: explicitly read relevant notes, preserve sources, and recheck time-sensitive facts. Memory edits do not replace persona or domain prompts.',
    '## Binding and authoring data',
    JSON.stringify({agent:binding,execution_project:project,native_argv:native,export_template:template,authoring,commands,reload:role==='chat'?reload:null}),
  ];
  return instructions.join('\n');
}
