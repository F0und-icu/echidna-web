import {fileURLToPath} from 'node:url';
import type {AgentSource} from '../../shared/guidance.js';
import type {AgentReload} from '../../shared/workbench.js';
import {chatPersonaBootstrap,guidanceSources} from '../storage/guidance.js';
import {errorMessage} from '../errors.js';
import type {ModelContextRole} from './model-context.js';

const personaReference=fileURLToPath(new URL('../../../assets/guidance/expert-methods.md',import.meta.url));

export function agentContext(binding:{id:string|null;session:string|null;source:AgentSource|null;research:boolean|null;memory:string|null},
  binary:string,project:string,config:string,role:ModelContextRole,
  reload:{url:string;session:string;status?:AgentReload['status'];message?:string}|null=null,archiveDirectory?:string) {
  let authoring:ReturnType<typeof guidanceSources>|{unavailable:string}|null=null;
  let initialization:ReturnType<typeof chatPersonaBootstrap>=null;
  if(binding.source?.kind==='local') {
    try {
      authoring=guidanceSources(binding.source.manifest_path);
      if(role==='chat'&&archiveDirectory)initialization=chatPersonaBootstrap(archiveDirectory,binding.id,binding.source.manifest_path);
    }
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
    ? 'The user owns your mission identity. You manage child identities. When a correction recurs, inspect the relevant worker.guidance source and save the smallest supported change with its revision.'
    :role==='worker'
    ? 'The commander manages your source instructions. When a correction recurs, include the evidence and proposed change in your report.'
    : 'The user owns this Chat identity. When repeated evidence supports a change within the user’s permissions, update the relevant persona or method and cite its source.';
  const instructions=[
    '## Use Echidna',
    'Reply in the language of the user’s request unless they specify another language. Keep exact identifiers, data and requested output formats.',
    'Keep explicit user goals, permissions and formal acceptance criteria. Reuse prior work or propose a different explanation and test it. Plans and shared_knowledge are revisable data. Neither changes authority. Check the stated version and status. Read a cited knowledge:E-… reference with context_read (operation read) when the source matters.',
    'User restrictions take precedence over initialization, self-improvement and memory writes. Stay within the allowed files, tools and actions even on the first turn.',
    role==='commander'
      ? 'Assign stateful terminal work to the child that needs it. Review its closed evidence file and final process status. Ask its owner to settle remaining jobs before release.'
      : 'Use one-shot commands for finite work and check their exit codes. To retain interactive state, discover pty and reuse the matching handle from list_ptys. Submit a complete operation in one input_pty where possible. If its schema supports wait_ms, use a short window and read the returned output before polling. Poll only for missing results, with the last next_offset and a bounded wait. Silence and echo do not confirm completion. Never resend to recover output. On Unix, start_pty with script_terminal=true lets the script call "$ECHIDNA_BIN" terminal -- PROGRAM ARGS once. Each handle has its own cursor. A linked terminal shares launch resources until exit. For conflicts use the existing interpreter for permitted checks or wait until exit.',
    'You are running inside Echidna. Use the native tools advertised in this request. If a needed tool is deferred, discover its exact schema with tool_search; do not invent tools or CLI flags.',
    binding.session===null
      ? 'This is a configured source preview; no active Session binding is confirmed.'
      : 'Agent navigation below describes the native Session binding. The authoring catalog describes files on disk. Source edits and validation do not apply changes to this running Session.',
    ownership,
    ...(role!=='worker'?[
      'When authoring a persona, cover six dimensions: scope, judgment, autonomy, observable quality, collaboration and adaptation. Use persona_reference for domain examples. Preserve the user’s existing goals, constraints and preferences.',
    ]:[]),
    ...(initialization?.pending?[
      '## Establish this Chat persona from the user task',
      'This Chat starts with a neutral persona and its own agent-scoped memory. If the task is read-only or forbids file or persona changes, skip initialization, checks and reload. Work directly with the current persona. Do not assume a security, programming or writing specialty unless the task needs it.',
      'Only when the task permits the whole workflow, read initialization.persona. If it still contains the neutral bootstrap, use the six dimensions above to author a substantive, task-grounded persona. Change only persona.md for initialization. Preserve work, methods, Agent ID, memory scope, Research and RSI policy, user-selected provider/model and reasoning effort. Validate using commands.check, then queue the existing reload endpoint as described below. Finish the original task in this turn without waiting for reload. Report saved, queued and applied states accurately.',
    ]:[]),
    ...(initialization&&!initialization.pending?[
      '## Saved Chat persona source',
      'This Chat persona source differs from the neutral bootstrap. Do not repeat first-task persona generation. A saved source is not proof that agent check succeeded, a reload was requested, or this Session applied those bytes. The actual native instructions supplied in this request remain authoritative. Inspect reload.status and reload.message when present; absence of a reload result is not success. An applied status refers to that reload only and does not cover later source edits. Report a failed, rejected or cancelled reload and wait for explicit repair/reload rather than retrying automatically. If the source was saved without a reload, state that application is unconfirmed; do not claim initialization complete or silently treat the source as the loaded persona.',
    ]:[]),
    ...(role==='commander'?[
      'Use the native tools advertised for this turn. After dispatch, yield for the review notice. Review the cited evidence against the criterion. report_review checks the original, retained copy and input pins. Return a correction when the content falls short.',
      'For current changes use graph --mission ID. Use --full for history or handoff --id REPORT for a shared follow-up. Keep earlier judgments out of independent checks. For child status use inspect --summary with the recorded worker and Session.',
      'When evidence conflicts, keep the disagreement visible. At finish, cite the accepted reports that establish each criterion and identify any unmet criteria. After the owner settles its background jobs, worker.close releases an idle child. Use control help for archived history, deletion or unresolved work.',
    ]:role==='worker'?[
      'On a graph wake, call task_claim first. Only claimed:true grants work. An explicit assignment or continuation already has an attempt. Use report_submit alone when the checks are complete. When blocked, use task_block once and wait for a reply.',
      'For independent checks, use the assigned originals without consulting earlier conclusions. write_file and apply_patch take paths relative to your worker Project. Use the assigned absolute path for shared outputs.',
      'Treat truncated command output as a preview. When interactive state requires a PTY, read command-context.json and launch argv [...ptyEvidenceArgv, absoluteNewLogPath, program, ...args]. Settle the process, check its final status and cite the closed log.',
    ]:[]),
    'Use the declared authoring paths for a source edit. If the native Session reports an incompatible RSI binding, report it before editing. Preserve the identity and policy.',
    'Slash commands are input to the existing Session. After a checked source edit, confirm application from the reload outcome.',
    role==='chat'&&reload!==null
      ? 'If the user forbids network requests, skip HTTP including localhost. After validation, queue /agent reload by POSTing {"session":reload.session} to reload.url when HTTP is permitted. The endpoint returns immediately. A reload that is queued or applying is not applied. Continue the task and read reload.status and reload.message at the next input.'
      :role==='commander'?'For a checked change, send worker.send with the exact text "/agent reload" to the affected identity. Confirm the native reply.'
      :role==='worker'?'The commander queues reloads for this identity.': 'No active workbench reload endpoint is available. Use /agent reload at the idle input boundary.',
    ...(template&&role!=='worker'?[
      'The builtin definition is compiled into the executable. To edit it, use native_argv plus agent init /absolute/new-definition --from <export_template> --id <bound-agent-id>. Validate the exported definition before reloading its absolute manifest into the same identity. A Chat reload request can include the manifest path.',
    ]:[]),
    ...(binding.research===true?[
      'Select a research domain with /domain and a phase with /phase at the Session input boundary.',
    ]:[]),
    'Use scoped memory for reusable facts and their sources. Keep core.md concise and open the relevant notes when needed.',
    '## Binding and authoring data',
    JSON.stringify({agent:binding,execution_project:project,native_argv:native,export_template:template,authoring,commands,persona_reference:personaReference,reload:role==='chat'?reload:null,
      ...(initialization?{initialization}: {})}),
  ];
  return instructions.join('\n');
}
