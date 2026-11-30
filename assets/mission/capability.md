# Echidna command workspace, interface v1

Read `command-context.json` in your execution Project for the absolute Node/CLI
argv, current workspace endpoint, worker ID and source project. Use run_command
with that argv. Append `status` for the compact board, `help` for this interface,
or `command --file /absolute/command.json` for a mutation. Do not invent native
Echidna slash commands for coordination.
This guide is loaded as an Agent method. Use the control CLI's `help` command to
read its current version; do not guess a capability.md path in either Project.

Every mutation JSON requires a stable, unique `operation_id` and an `action`.
Reuse that operation_id only to retrieve the outcome of the identical command.
An unconfirmed outcome needs inspection, never a new automatic dispatch.

Actions and fields (strings unless indicated):

- `worker.create`: id (lowercase letters/digits/hyphens), name, purpose;
  optional persona, methods (text), definition (existing absolute manifest),
  config (explicit Provider TOML), rsi (boolean, default false).
  Agent-originated creation requires both persona and methods unless it reuses
  an existing definition. Design expertise/style/boundaries in persona and the
  procedure/checks/reporting/escalation rules in methods before model selection.
- `task.create`: mission, title, objective, worker; inputs, acceptance,
  dependencies and resources (string arrays). Acceptance must not be empty.
  Resources name exclusive writable files/directories or devices. Use absolute
  file paths. Dependencies contain existing work-item IDs in this mission.
- `task.dispatch`: item; optional new_session (boolean). Accepted dependencies,
  free resources and the mission's parallelism determine when it starts.
- `worker.send`: worker, text. While busy the message is queued until the next
  input boundary. It is not applied to a running sample.
  Agent-originated text is labeled with its sender and is not a user instruction.
  The commander may queue the exact `/agent reload` for itself after saving and
  checking its own source files. Do not wait within that turn for application;
  inspect the native reply on the next turn. `sent` only confirms input delivery.
- `worker.stop`: worker. Requests native interruption; it does not claim the
  interrupted tool had no effects.
- `worker.open`: worker; optional new_session (boolean). Explicitly reopen a
  persisted Session without replaying its previous task. Opening the already
  connected Session does not reapply saved configuration or clear a failed update.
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
- `task.block`: item, reason. Preserve the attempt and report the blocker.
- `task.resolve`: item, outcome (`failed` or `cancelled`), reason. Explicitly
  resolve an unknown or abandoned attempt after inspecting its actual effects.
- `report.submit`: attempt, summary, artifacts (absolute file paths), limitations
  (strings), checks (array of {criterion,result,evidence}). Use the exact task
  criterion exactly once; result is `passed`, `failed` or `not_run`. Each
  `evidence` is a string array containing only exact canonical absolute paths
  from this report's artifacts or `session:<the attempt's session ID>`.
  For example: `{"criterion":"Exact task criterion","result":"passed","evidence":["/absolute/result.json","session:actual-session-id"]}`.
  Put explanations and observed tool exit codes in summary, not in evidence;
  objects, prose, Blob IDs and file URIs are not accepted references.
  Host captures artifact hashes.
- `report.review`: report, decision (`accepted` or `returned`), review. Commander
  or operator only. Verify the criteria and artifacts before acceptance. A
  returned task can receive another attempt; retain its prior report.
- `mission.finish`: mission, report (final report text). Every task must have
  been accepted or explicitly cancelled. Include `verification`, an array of
  {criterion,reports}, mapping each exact mission criterion to accepted report
  IDs from this mission. Explain the substantive verification in the report.
- `mission.pause` / `mission.resume`: mission. Pause holds queued inputs and new
  dispatch; running work continues. Resume reopens the commander without replay
  and does not retry unknown attempts. A restarted workspace begins paused.
- `lesson.record`: worker, report (accepted report ID), lesson, applies_to,
  counterexample. Stores sourced guidance in this identity's native Core Memory.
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

## Choosing child models and reasoning effort

Available provider connections and preset models are shared across the workspace;
each Session keeps its own selected model and reasoning effort. Shared presets do
not change an existing Session's selection. Read the current control `help` using
the exact argv in command-context.json even when your saved Agent methods are older;
do not overwrite existing persona or method files to refresh this interface.

The main Session's selection belongs to the operator. Do not configure commander,
edit its TOML, change its native model or create another commander to evade that
selection. For children, make an explicit choice before dispatch:

1. Call `worker.settings` for the child through `command --file`. This read action
   still needs an operation_id. The response has revision and resourcesRevision,
   provider and current (the saved model/effort), providers (shared compatible
   presets with id/model/effort), and vision (mode/route/provider/current/providers).
   `applied` reports the actual live selection and Runtime values; `update`
   reports whether the saved revision was applied, queued or rejected.
   A provider marked retained is only preserved for an existing selection; do not
   choose it for new work. The text provider ID is not a model ID.
2. For a provider marked `catalog`, call `worker.models` with its provider ID.
   Choose only an actually advertised model and supported effort. Saving through
   worker.configure invokes native `auth select-model --apply-capabilities` on a
   staged configuration, importing advertised capabilities before applying the
   selection at the next input boundary. The configured Codex catalog client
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
