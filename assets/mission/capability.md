# Echidna command workspace, interface v3

Use the native Command Map tools first. The commander can create a child
with worker_create, verify its route with model_apply and publish independent
first tasks with task_launch. After acceptance use task_advance for dependent
work, then submit the answer and report mappings with mission_finish alone.
For a compact status use inspect --summary --worker ID --session ID.
It lists up to eight recent terminals and recorded usage without transcript
or terminal data. Read detailed evidence separately when needed.
On a graph wake call `task_claim` with
no arguments. After checking the work, call `report_submit` by itself.
A successful standalone submission closes the child turn.
The commander inspects the evidence in each review notice and calls
`report_review`. These tools supply Session, actor and operation identity.
They need no preliminary reads, command file or shell process.

For other control actions read `command-context.json` in your execution Project for the absolute Node/CLI
argv, current workspace endpoint, worker ID and source project. Use run_command
with that argv. Append `graph --mission ID` for the next page of commander changes,
`graph --mission ID --after N` to replay from an explicit cursor,
`graph --mission ID --full` for the full graph (including older history),
`handoff --id REPORT` for the reviewed paths, summary and limitations,
`status` for the full board, `help` for this interface,
or `command --file /absolute/command.json` for a mutation. Do not invent native
Echidna slash commands for coordination.
The control CLI's `help` command reads this reference on demand.

Every CLI mutation JSON requires a stable, unique `operation_id` and an `action`.
Reuse that operation_id only to retrieve the outcome of the identical command.
An unconfirmed outcome needs inspection, never a new automatic dispatch.

After a lost `model_apply` response, append `model-operation --id ORIGINAL_OPERATION_ID`
to the control CLI argv. This reads the coordinator ledger, including after a
restart. `completed` contains the original result and `recorded_error` contains
the original error. `unconfirmed` has no terminal record. `not_recorded` can
also mean the command is still queued. Neither state authorizes a retry.

Actions and fields (strings unless indicated):

- `worker.create`: id (lowercase letters/digits/hyphens), name, purpose;
  optional persona, methods (text), definition (existing absolute manifest),
  config (explicit Provider TOML), rsi (boolean, default false).
  Agent-originated creation requires both persona and methods unless it reuses
  an existing definition. Design expertise/style/boundaries in persona and the
  procedure/checks/reporting/escalation rules in methods before model selection.
- `task.create`: mission, title, objective; either `workers` (nonempty array of
  eligible child IDs for pooled work) or `worker` (one explicitly assigned child).
  Use pooled tasks for the ordinary shared-graph workflow. Provide inputs, acceptance,
  dependencies and resources (string arrays). Acceptance must not be empty.
  Resources name exclusive writable files/directories or devices. Use absolute
  file paths. Dependencies contain existing work-item IDs in this mission.
  The commander may set `task_selection: true` for an individual task when
  identifying related history needs an extra model request. Omit for local
  continuation. This choice applies to the assignment only.
  A `proposition` has four strings: `statement`, `version`, `boundary` and `check`.
  Name its deciding acceptance criterion verbatim in `check` and supply at least one
  specific subject such as `component:csv-reader`, `pattern:date-format` or `pv:orders@2027-01`.
  A proposition report supplies its `conclusion`: `supported`, `refuted` or `inconclusive`.
  An accepted refutation closes that proposition. Final evidence for a supported proposition
  cites the separate accepted report that verifies it under the same criterion.
  Optional `question` marks an exploration whose answer determines a route.
  Give the alternatives, comparison, evidence and stopping point. List exact
  canonical artifact paths separately in inputs for versioned dependency checks.
  For read-only files whose version matters, list their absolute paths in `file_inputs`. The host records their SHA-256 when planning, verifies it before delivery and review, and checks it again for final citations. Ordinary `inputs` still accept descriptions and output paths from pending dependencies.
  Use `mission_criteria` for the exact mission criteria this task is intended to support.
  List any criteria that depend on an explicit condition in `conditional_criteria`.
  For an explicitly identified replacement, `replaces` takes the failed task ID.
  Acceptance retires that item only if its failed attempt is still current and the replacement covers its criteria.
  Optional integer `checkpoint_seconds` (1–2147483) requests a single reminder
  if no work result has arrived by that time after the attempt starts.
- `task.advance` (commander or operator). After review, give `mission`,
  `reports` (distinct accepted report IDs from this mission), `reason` (how
  the finding changes the next step) and `tasks` (one or more task.create
  objects without mission or dependencies). The host derives the parents and
  publishes the entire next level in one operation. Use one call per distinct
  evidence set. Repeat with new findings. For an existing draft use the usual
  publication command instead. To end a branch, replace tasks with `stop`
  set to `excluded`, `resolved` or `blocked`. Both the native tool and the CLI accept
  `"stop":null` or omission when publishing, and `"tasks":null` or omission when stopping.
  For a blocked branch, include `reopen_condition` alongside `reason`. It can remain closed at mission finish and cannot supply final evidence. Use mission.finish directly when
  the accepted reports verify all criteria. No extra step count is required.
- `task.publish`: items (nonempty array of exact pooled task IDs). Validate and
  publish the batch together. The host wakes eligible idle workers only when
  dependencies, resources and the parallelism limit permit work. Queued nodes
  remain in the same durable task graph until claimed. Failed/cancelled tasks
  need explicit republication after inspection; unknown execution is never retried.
- `task.claim`: mission; optional item (the exact node named in the wake). Child only, during its active graph-wake
  turn. Atomically claim the reserved eligible node and return `claimed:true` with
  task, attempt and sourceProject. A `claimed:false` reply means no task was
  granted: end the turn without polling or executing. Claim at most one node
  per wake, then submit its report and end. Only the host may wake workers; do
  not send yourself follow-up inputs or change your own model/persona to gain work.
- `task.dispatch`: item; optional new_session (boolean). Accepted dependencies,
  free resources and the mission's parallelism determine when it starts. This
  existing path is for an explicitly assigned task, not a pooled graph node.
- For task.publish and task.dispatch with direct question dependencies, include
  `decision` with `reports` (exactly their accepted report IDs) and `reason`
  (why the evidence warrants this route). Publish separate decisions separately.
  Ordinary dependencies keep automatic release and take no decision.
- `worker.send`: worker, text. The commander may set `task_selection: true`
  for a single ordinary instruction to a child. Each new message defaults to
  local context. For awaiting_report include the waiting `attempt`
  ID to resume in the same Session. Plain replies to an active child also bind
  to that attempt. Delivery waits for an idle boundary and a free execution slot.
  The host withdraws queued replies when the target turn or attempt changes.
  Pending native controls (exact `/resume`, `/context`, `/agent reload`) run first,
  then user/operator messages, continuations, missing-report notices and other
  host/agent messages. Each class
  keeps FIFO order. Priority affects only pending delivery; it never interrupts
  an input already sent or replays it. Messages have no automatic expiry.
  Agent-originated text is labeled with its sender and is not a user instruction.
  The commander may queue the exact `/agent reload` for itself after saving and
  checking its own source files. Do not wait within that turn for application;
  inspect the native reply on the next turn. `sent` only confirms input delivery.
- `worker.stop`: worker. Requests native interruption; it does not claim the
  interrupted tool had no effects.
- `worker.open`: worker; optional new_session (boolean). Explicitly reopen a
  persisted Session without replaying its previous task. Opening the already
  connected Session does not reapply saved configuration or clear a failed update.
- `worker.close`: worker, reason. Commander only, targeting a child. Gracefully
  close its idle native process and release its connection and display caches.
  Keep the current Session, identity, persona, methods, memory, configuration,
  history and reports. Use worker.open later to resume that Session explicitly.
  Running or unreviewed work, queued dispatch and queued or unknown messages
  block closure. This does not interrupt a task or cancel its pending work.
- `session.archive` / `session.restore`: worker, session (exact Session ID),
  reason. Commander only, targeting a child. Archive hides retained conversation
  history from the usual lists; restore makes it available without starting a
  process. Archive disconnects the selected Session when open. Unfinished
  missions, attempts and queued or unknown messages block archival. Archiving a
  historical Session leaves the current process running.
- `session.delete`: worker, session, reason, confirm (the same exact Session ID).
  Commander only, targeting a child. Permanently delete that conversation and
  its request/response captures, usage and Session configuration; the identity,
  persona, methods, memory, Project files and independent reports remain.
  The archive guards also apply. Native validates typed Research and evolution
  references under its leases. Unrelated history remains; retained records that
  depend on this Session block deletion and are identified in the error.
  Archive when those dependencies must remain. An interrupted or unknown result
  keeps the Session unavailable as deleting; inspect the error and explicitly
  retry session.delete to finish cleanup. This does not delete the whole worker or its scratch
  artifacts. The exact-ID field confirms your specific decision; it does not
  require asking the user for permission again within the authorized scope.
- `message.cancel`: message (exact inbox message ID), reason. Commander only,
  for a queued host/agent message addressed to a child or the commander itself.
  Mark that message cancelled while retaining its text, reason and audit record.
  User/operator messages and sent or unknown delivery cannot be cancelled.
  Read status first and cancel only a message whose instruction is obsolete;
  this does not cancel a task or erase a previous delivery. The commander may
  discard its own stale automated notifications after checking current facts.
- `message.resolve`: message (exact graph-wake message ID), reason. Commander
  or operator only. After inspecting the stopped/disconnected child's actual
  Session and effects, explicitly resolve an uncertain graph wake that never
  claimed a task. The host refuses an active turn or a claimed wake. Original
  unknown delivery remains recorded with the inspection reason; it is not
  relabeled sent or cancelled. This releases the delivery blocker only. Inspect
  the task, recover the native Session if required, then explicitly task.publish
  when another attempt is justified. This command cannot resolve ordinary user
  messages or an unknown claimed execution; use existing task.resolve for that.
- `worker.configure`: worker, selection (the same model picker edit returned by
  `worker.settings`), preserving both revision and resourcesRevision. Changes while
  busy apply after normal task completion and before the next input.
  `worker.settings` is a read command with worker. Its `current` and `vision` are
  saved choices; `applied` is the confirmed live model, Vision and Runtime state
  (null while disconnected). `update.status` and `update.message` distinguish
  saved, queued, applying, applied, rejected, failed and pending_reopen.
  Saving is not proof of application; a stopped or cancelled Session cannot be
  silently recovered by a configuration edit.
  The operator selects commander models; the commander selects child models.
  Agent-originated configuration of the commander or configuration by a child
  is rejected. Do not bypass that contract with native commands or file edits.
  Child model/source/session controls are read-only for the operator in the Web
  workspace; the operator sends desired changes through the main conversation.
- `worker.guidance.read`: worker; optional document. Without document returns the
  current source catalog and document IDs; with document returns Markdown text and
  its revision. These are identity source files shared across its Sessions, not a
  reconstruction of a historical prompt.
- `worker.guidance`: worker, document, text, revision. Save the exact document
  revision. Through this command, only the commander edits child sources and only
  the operator edits the main source. The commander's proactive self-improvement
  uses its native file edits and queued reload as described in the current host
  operating guide; it does not bypass this control command's caller rules.
  After saving a child's source, use `worker.send` for that same
  child with the exact text `/agent reload`. A busy child's command is queued;
  inspect its native reply before claiming the new instructions are applied or
  dispatching work that requires them. Never launch another Chat process to
  reload an existing Session. A source save alone does not change a running
  sample or its recorded prompt. Keep RSI disabled for this source-update flow.
  If a retained Session still has native RSI enabled, report the mismatch before
  source editing; changing that binding requires a new Session, not a lineage reset.
- `worker.models`: worker, provider. Read the current model catalog through the
  native `auth models` command for that worker's saved configuration. Errors are
  visible; never treat a failed catalog read as an empty list. This read command
  also needs a unique operation_id.
- `task.block`: item, reason. The commander can hold queued work until explicit
  publication. A blocked child saves progress, asks one concrete question and
  ends its turn in plain text. It keeps the same attempt and exclusive resources.
- `task.resolve`: item, outcome (`failed` or `cancelled`), reason. Explicitly
  resolve an unknown or abandoned attempt after inspecting its actual effects. For a terminal boundary use outcome `blocked` with a reason and `reopen_condition`. Use `task.block` for a temporary hold.
- `report.submit`: attempt, summary, artifacts (absolute file paths), limitations
  (strings), checks (array of {criterion,result,evidence}). Use the exact task
  criterion exactly once; result is `passed`, `failed` or `not_run`. Each
  `evidence` is a string array containing only exact canonical absolute paths
  from this report's artifacts or `session:<the attempt's session ID>`.
  For example: `{"criterion":"Exact task criterion","result":"passed","evidence":["/absolute/result.json","session:actual-session-id"]}`.
  Put explanations and observed tool exit codes in summary, not in evidence;
  objects, prose, Blob IDs and file URIs are not accepted references.
  A conditional check whose declared condition is false uses `not_run`, a `not_applicable`
  reason and evidence of that condition. An ordinary unperformed check remains open.
  For a literal UTF-8 check, add `"assertions":[{"path":"/absolute/result.txt","contains":"rows=14"}]`
  to the check and cite that file. The host checks the literal against the captured bytes.
  Acceptance verifies the live and retained SHA-256 of every submitted artifact and each pinned dependency input.
  A device assertion applies to the time sampled. For example, capture a read-only Android build
  property with `adb -s SERIAL shell getprop ro.build.version.sdk` into a timestamped artifact.
  Cite its path and assert the expected SDK value. Obtain a new sample for a later state check.
  On a question prefix summary with `[supported]`, `[excluded]` or
  `[inconclusive]`. A properly evidenced exclusion can pass a diagnostic check.
  Keep failed and unperformed checks explicit.
- `report.review`: report, decision (`accepted` or `returned`), review. Commander
  or operator only. Supply the full ID or a unique UUID prefix of at least eight characters. Verify the criteria and artifacts before acceptance. A
  returned task can receive another attempt; retain its prior report.
  To record independent confirmation, set `verifies` on the acceptance of an existing review report.
  Supply the exact supported report ID. The host checks the same mission, independent context,
  separate worker, Session and recorded primary provider connection, a pinned original and
  a separately cited review artifact for the same deciding criterion.
  Cite the supported report and its independent review together under the relevant final criterion.
- `mission.finish`: mission, report (final report text). Every task must have
  been accepted or explicitly cancelled. Include `verification`, an array of
  {criterion,reports}, mapping each exact mission criterion to accepted report
  IDs from this mission. Explain the substantive verification in the report.
  Settle any unanswered exploration, or cite it directly when it verifies a
  diagnostic goal. In a mission using propositions, each verified criterion requires
  a supported proposition and its independent review together. If an excluded or
  blocked branch leaves a criterion unfulfilled, put its exact name in
  `unmet_criteria` and explain it in the final report. Use `verification: []` if
  none were achieved. The closure records unmet criteria separately from evidence.
  Cite the current version for each referenced file. For every accepted task
  that checked a superseded input, cite a recheck that directly depends on
  that task and the replacement producer. Give the recheck the exact file
  path as a read-only input and cite the producer too.
- `mission.create` requires the previous mission to be completed. In a running
  commander turn it can return a mission ID with `state: "paused"` and
  `pendingStart`. Finish the current turn after receiving that acknowledgement.
  A requested start opens a fresh Session after the old input and background
  work settle. A held start or a failed start is visible in the workbench.
- `mission.pause` / `mission.resume`: mission. Pause holds queued inputs and new
  dispatch; running work continues. Resume reopens the commander without replay
  and does not retry unknown attempts. A restarted workspace begins paused.
- `lesson.record` (commander or operator only) takes worker, report (accepted
  report ID), lesson, applies_to and counterexample. Check the lesson against
  the report before recording it in the target worker's native Core Memory.
- `evaluation.record`: worker, baseline and candidate (attempt IDs), conclusion.
  Compares observed time, reports, tokens and acceptance. Explain whether inputs
  and acceptance criteria were comparable. This does not auto-adopt a method.

`wait --after SEQUENCE [--mission ID] [--timeout 30]` waits for durable mission
events and returns the new cursor. Timeout is at most 45 seconds; use a native
tool timeout longer than the wait. No change is an ordinary timeout, not a
failure. Read `status` after meaningful changes. Runtime activity is a live
projection; reports reference native Session facts. `inspect --worker ID
[--session ID]` reads active or historical Session content without switching it.
Status includes the latest 100 durable events. Wait returns at most 100 events
after the supplied cursor; continue from its returned cursor to read history.

## Shared task graph

The main Session plans a dependency DAG, configures a few persistent children,
publishes known work and chooses conditional routes after review. Children claim their
reserved nodes directly. Task, claim/attempt, report and acceptance facts live
in the existing coordinator store; do not duplicate them in a file-based queue.
Graph reads are derived current views, not another authority. Published nodes
unlock only after dependencies are accepted; report submission alone is not
acceptance. After review the host archives an idle execution Session. Later nodes use the same
identity and scoped memory in a fresh Session. A live job or PTY stays with its owner. No model-powered idle polling is required.

Example envelopes (replace all IDs with values returned by control commands):

```json
{"operation_id":"plan-node-1","action":"task.create","mission":"mission-id","title":"Inspect inputs","objective":"Produce the specified inventory.","workers":["reader","reviewer"],"inputs":["/absolute/input"],"acceptance":["Inventory checked against input"],"dependencies":[],"resources":["/absolute/inventory.md"]}
```

```json
{"operation_id":"publish-plan-1","action":"task.publish","items":["task-id-1","task-id-2"]}
```

```json
{"operation_id":"release-ui","action":"task.publish","items":["filter-repair"],"decision":{"reports":["probe-report-id"],"reason":"The rows are intact. Only the UI selects the wrong IDs."}}
```

The child's first native `task_claim` arguments are `{}`. The driver binds the current wake.

After publication the commander ends its turn and reviews reports when woken.
After acceptance, eligible dependent work wakes automatically. Returned work
needs an explicit corrected publication. A wake that ends without a claim or
loses its process becomes a visible blocker, not an endless re-wake loop. The
commander inspects it before republishing. Pause holds new claims and wakes;
restart stays paused and never replays unknown work. Existing operation IDs,
resource locks, native stop/recovery and report evidence rules still apply.

## Reclaim child Sessions

You may reclaim children on the user's instruction or when your current plan no
longer needs them. No idle timer makes that decision for you. Review each target's
current state and retained work; do not treat a child saying "done" as acceptance.
Finish report review and record any useful sourced lesson before retiring its
connection. Inspect actual effects before explicitly resolving abandoned tasks.
Cancel only exact obsolete queued host/agent messages with message.cancel,
including your own stale notifications. Do not cancel user messages or unsatisfied
work merely to unlock cleanup. Preserve unknown delivery for inspection rather
than claiming it was cancelled; age alone is not proof that a message is obsolete.

Use worker.close for ordinary resource release. It retains the reusable Session
and does not require deleting experience. An idle prompt alone is insufficient:
when worker.close, archiving the current Session or any deletion would close a
connected process, the host checks the native release boundary. Live background
Job/PTY work, a stopped or
cancelled turn, required native recovery, or unresolved model/configuration/Agent
reload prevents closing that process. Inspect and finish background work, or
explicitly stop it and settle its outcome using the existing tools. Perform any
required recovery or configuration repair explicitly; never use reclamation to
clear a failed update. The host owns the release handshake; use only the lifecycle
commands above. After the relevant missions are closed,
archive redundant conversations. Use session.delete only when the exact child
conversation and its request/usage records are no longer needed, and explain why
in reason. Prefer archive if a retained report still needs its conversation as
evidence. Never target the commander, bypass guards with file deletion, send
`/exit` through worker.send, or claim resource release from worker.stop alone.
Inspect the command result and status, then report which Sessions were closed,
archived or deleted and which remain blocked. Do not report saved history as
removed disk data or a disconnected process as deleted history.

Example command JSON for closing an idle child:

```json
{"operation_id":"unique-close-reader-1","action":"worker.close","worker":"reader","reason":"The accepted report is retained and no further work is assigned."}
```

For permanent deletion, use the Session ID observed in status for both session
and confirm. Reuse an operation_id only for the identical command result.

## Choosing child models and reasoning effort

Media generation and transcription use the same shared provider connections,
with independent model and capability selections per Session. The operator owns
the commander's media selections; the commander owns child selections.
`worker.settings.media.image_route` is the effective image route: `dedicated`
uses the configured image Provider first; `text_model` uses the selected text
model's declared built-in image tool automatically; `unavailable` means neither
route is available. `image_capabilities.generation` and `.editing` say which
operations are actually enabled: an edit-only dedicated Provider remains the
selected route but cannot generate, and must not fall back to Hosted. Do not
configure a separate Hosted model or mistake
a text model ID for the image tool's backend model. If unavailable, report this
to the user instead of substituting Python/SVG drawing unless that was requested.
`worker.settings.media` lists current `image`, `speech`, `transcription`
and the explicitly declared capability mappings. Dedicated roles
can share the text connection without changing the text model. To select one,
send `worker.configure` with `selection` containing `role` (`image`, `speech` or
`transcription`), `provider`, an explicit media `model`, and the exact
`revision` / `resourcesRevision`. A compatible provider mapping or the sole
compatible shared mapping is selected automatically; provide `capability_mapping`
when several choices remain. Set image `provider:null` to return to the text
model's automatic route and clear old Hosted overrides. For speech/transcription,
`provider:null` disables that role. Read settings back and wait for the applied state.
Media providers marked `catalog:true` support `worker.models`; choose a returned
ID with the appropriate explicitly configured media mapping. An ID-only catalog
does not establish generation, editing or audio capabilities.
Never infer a media capability from a model name or claim a queued selection
has already applied. Native tools return durable media references; report the
actual output paths and limitations through the existing result workflow.

Available provider connections and preset models are shared across the workspace;
each Session keeps its own selected model and reasoning effort. Shared presets do
not change an existing Session's selection. For model setup read the current control `help` using
the exact argv in command-context.json even when your saved Agent methods are older;
do not overwrite existing persona or method files to refresh this interface.

The main Session's selection belongs to the operator. Do not configure commander,
edit its TOML, change its native model or create another commander to evade that
selection. For children, use the native model tools directly. They replace
older file-based model setup sequences. Do not use command files for them.

- Use `model_apply` with `{"worker":"reader","input":"image","effort":"high"}`
  for an independent screenshot check, or `{"worker":"rows","input":"text","effort":"medium"}`
  for ordinary CSV checks. This includes preflight, selection, configuration
  and live readback. Check status `applied`. Supply provider and model only
  to pin a specific choice. Omit effort when support is unknown. For an
  explicitly separate vision connection supply `vision_provider`.
- Use `model_preflight` for a read-only check or `model_recommend` to compare
  candidates. Pass the same input and optional `min_context` and `activity`
  (exact verified activity ID). Respect restrictions and unknowns. Use the
  chosen provider, model, effort and both revisions in model_apply. A
  successful text request does not prove visual capability.
- On task.create and task.advance tasks set `input_modality` to `image` for
  visual work and `text` for file processing without visual interpretation.
  Include any required `min_context`. An image task needs an active
  primary_direct or secondary_tool route. Resolve blockers before publishing.

For manual configuration and diagnosis only:

1. Call `worker.settings` for the child through `command --file`. This read action
   still needs an operation_id. The response has revision and resourcesRevision,
   provider and current (the saved model/effort), providers (shared compatible
   presets with id/model/effort), and vision (mode/route/provider/current/providers).
   `applied` reports the actual live selection and Runtime values; `update`
   reports whether the saved revision was applied, queued or rejected.
   A provider marked retained is only preserved for an existing selection; do not
   choose it for new work. The text provider ID is not a model ID.
2. For a provider marked `catalog`, call `worker.models` with its provider ID.
   Choose only an actually advertised model and supported effort. worker.configure
   imports the catalog on a staged configuration using the same revision's
   cached result or native auth select-model. The configured Codex catalog client
   version is user-editable in Configuration; do not change it without direction.
   Honor explicit user constraints. Otherwise prefer the configured compatible
   model whose observed capability fits the work. If only one is configured, use
   it. Do not invent another provider, capability, context window or price.
3. Choose a supported effort: low for bounded extraction or routine formatting;
   medium for ordinary implementation and small checks; high for uncertain
   diagnosis, integration and independent review; xhigh only when the task's
   ambiguity or verification difficulty warrants its extra work. These are
   decision guidelines, not a claim that every provider supports every level.
   Retain the configured effort when support is unknown. For an explicit
   subscription catalog check, use the native `auth models --provider ID` with
   that worker's config; it does not reveal tokens. An auth error is a blocker,
   never a reason to switch credentials or silently downgrade.
4. Preserve disabled vision for text-only work. For image work use a declared
   primary image route, or a distinct configured vision provider. Dedicated
   vision effort is independent; primary_direct shares the text model effort.
   To use the primary with no dedicated provider, the vision selection is
   `{"role":"vision","mode":"primary_direct","provider":null,"revision":"...","resourcesRevision":"..."}`.
   Do not put the text provider ID in the dedicated provider field.
5. Save both exact revision and resourcesRevision returned by settings. A conflict
   means re-read current settings and reconsider the edit. Confirm `update.status`
   and `applied`; queued changes wait for normal completion, and a saved-only
   disconnected choice is applied when that Session opens. Rejected or failed
   updates retain their actual error and must not be reported as a model switch.
   A worker-defaults synchronization failure remains pending across service
   restarts. Fix the reported file error, then explicitly repeat
   `worker.configure`; selecting the same saved model is valid for this repair.
   Do not use Session rotation or automatic recovery to make a failed update
   appear applied. Record your choice in the task objective. Historical attempt
   snapshots retain the configuration that actually executed their requests.

Example command envelopes (replace all illustrative IDs and the revision):

```json
{"operation_id":"unique-read-id","action":"worker.settings","worker":"reviewer"}
```

```json
{"operation_id":"unique-edit-id","action":"worker.configure","worker":"reviewer","selection":{"role":"text","revision":"exact-returned-revision","resourcesRevision":"exact-returned-resources-revision","provider":"configured-provider-id","model":"configured-model-id","effort":"high"}}
```

```json
{"operation_id":"unique-vision-edit-id","action":"worker.configure","worker":"reviewer","selection":{"role":"vision","revision":"latest-returned-revision","resourcesRevision":"latest-returned-resources-revision","mode":"secondary_tool","provider":"configured-vision-provider-id","model":"configured-vision-model-id","effort":"medium"}}
```

Use a new operation_id for a new command. Keep the same command file and ID when
recovering an identical uncertain submission; inspect its outcome instead of
blindly retrying under a new ID. Read status to obtain real task/report IDs.
Configure a child before dispatching it; worker.open is not required first.
Never put credentials or an auth-store's contents into a task, tool result,
report, memory or model request.

The original Echidna tools remain available through the normal tool catalog:
files/search/editing, argv-based command execution, images, HTTP, memory and
configured MCP. Inspect exact tool schemas before use. Agent-scoped memory is
keyed by Project and stable identity. `/agent reload` explicitly updates the
same identity's instructions; `/agent use` starts another identity's Session.
Changing RSI availability or active improvement requires a new Session. Models and credentials are configured
separately. One Chat process owns each Project. Session export is durable;
JSONL tool previews may be skipped and completion frames do not accept tasks.

`echidna-capabilities.txt` records the installed native version and top-level
command help. Use `<binary> <command> --help` to inspect current flags. Native
`doctor` checks configuration; `agent check` validates definitions; `agent
inspect` describes source instructions and tools, not the running Session's accepted RSI revision; `agent lineage` explicitly
selects an edited source when RSI lineage conflicts. `prompt`, `snapshot`,
`metrics` and `inspect` expose existing audit/derived state. `session list/show/
export` read durable work. `auth` owns Echidna's explicit provider subscriptions
and model catalog. Tool schemas and declared capabilities are the current
contract; historical memory and this index do not override them.

## Project knowledge and independent routes

Choose context_mode for each task. The default shared mode follows local
mission links. Use evidence_only to check originals in a fresh Session,
independent for an unprimed interpretation or synthesis to compare findings.
These choices are independent of task_selection. Continuations keep the
attempt's context mode. A new Session cannot inherit another terminal.
Before planning a proposition, search its exact qualified subject with knowledge_search.
This returns versioned findings and closure records, including the deciding
check, reason and reopen condition where recorded. Choose an approved finding or
original to attach as evidence. For other queries search reviewed material, then attach
up to six knowledge_refs by ID. Evidence Only accepts original IDs. Independent
accepts no prior references. In synthesis, opposing findings count toward
the same six-card budget. Narrow the references if both sides cannot fit.
Project records do not grant authority.

Use up to 12 exact `subjects` on a task to declare common research objects.
A report can optionally contribute up to eight `knowledge` entries. Each
names a kind (observation, fact, hypothesis or question), subject, statement
and exact check criterion. A fact requires a cited artifact. Include version
when relevant. To correct a reviewed entry, name its ID in `supersedes` and
keep its kind, subject and version. A change takes effect at acceptance.
Use condition for applicability. A file-backed finding can instead carry
one relation with kind supports, refutes or invalidates and a target ID in
this mission. A refutation preserves both interpretations. Invalidation
requires a fact for the same subject and version.
A hypothesis remains unverified. Inspect available source excerpts through
`context_read` with operation `read` and a supplied `knowledge:E-…` reference.
Use the references offered for this input. An earlier read stays in the
Session record and cannot authorize another read.

On `task.advance`, set `reframe` to true to test a different interpretation
without inheriting earlier dependencies. Give a reason. Only cite accepted
reports that informed the change, or use an empty reports array. Keep the
original goal, limits and formal criteria. Existing work still requires a
decision. No earlier result or permission is implied by the new route.

## Recording terminal evidence

Use a one-shot command for finite work. Its receipt records the exit code and
whether displayed output was truncated. For interactive work, the owning child
reads `ptyEvidenceArgv` from its command-context.json. In `start_pty.argv`,
append an absolute, unused evidence filename, the program, and its individual
arguments to that prefix. The parent directory must exist. On macOS and Linux
this uses Python 3 and the system `script` utility to record terminal output
from launch while the program still sees a terminal. A recording may contain
prompts, echo and terminal control bytes. Keep secrets out of recorded input.
Wait for exit or stop and collect the terminal outcome. Check the exit code
or cancellation separately and submit the closed file by its absolute path.
Only the owner settles its jobs and PTYs before worker.close.
