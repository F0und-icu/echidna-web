# ADR-WEB-0001 — Local mission workspace

Decision accepted through the operator's implementation request, 2026-11-24.
Local implementation and offline verification completed on 2026-11-24. Scope: the complete
four-stage plan, followed by local verification and handoff. No live model test,
native binary replacement or publication of this new feature is included.

## Decision

One local Web coordinator owns missions, assignments, attempts, reports and
acceptance. Each worker and the commander uses an independent initialized
Project, native Chat process and stable AgentDefinition. The native single
AgentLoop and project runtime lease remain unchanged. No cloud service, remote
queue, workflow DSL, dependency or native protocol change is introduced.

The commander uses the same local command interface as the browser. Planning is
model work; the host owns dependency/resource scheduling and process lifecycle.
Native JSONL is an observation stream, not durable input acknowledgement or task
acceptance. A completed turn waits for a report; acceptance requires explicit
checks and artifact references. A crash never automatically redispatches an
uncertain input. Operation IDs retain command outcomes and reject blind reuse.

Worker identity and Project survive Session rotation. Memory and RSI remain
native; lessons link accepted reports, and comparisons record actual attempt
metrics without claiming general capability improvement. Configuration changes
apply at the next input boundary. Credentials remain in local configuration.

## Acceptance

1. Persistent work items, dependency validation, reports and acceptance.
2. Real offline native commander-to-worker command execution and report closure.
3. Concurrent isolated Projects, resource serialization, interruption, restart,
   no duplicate dispatch, browser task map and Session detail.
4. Session/identity reuse, scoped memory, sourced lessons and measured comparison.

Verification below records focused and affected tests, final backend/browser checks
and a Lean review. Model planning/obedience requires a separately authorized live
run; deterministic fixtures exercise the actual native runtime and control path.

## Implemented ownership

- `MissionStore` holds coordinator facts and operation outcomes in one local
  SQLite database. A separate SQLite exclusive lease prevents a second Web
  coordinator from driving the same store. Event pages retain ordered cursors.
- `MissionControl` alone schedules declared dependencies/resources, manages
  isolated native Runtime instances, captures configurations at input boundaries,
  queues explicit input and observes completion. It adds no native retry.
- `reports` validates report criteria and artifact identity. Review is explicit;
  submitted attachments retain their original bytes when later work overwrites
  working files. They are worker-declared artifacts, not new native execution
  receipts. Mission completion maps every criterion to accepted report IDs.
- Existing ConfigurationFile, composer selection, GuidanceFiles, Core Memory
  writer locking and native Session exports retain their original owners.
- The browser projects tasks, Sessions, reports and experience. It does not
  convert progress text or a completed turn into acceptance.

Meaningful worker outcomes wake an idle commander with a clearly labeled host
event, persisted in the coordinator inbox and submitted through ordinary native
input. The notification is not presented as an operator-authored instruction.
Native `/resume` remains explicit after a stop. Restart pauses the mission;
unconfirmed attempts and operation outcomes cannot be blindly replayed.

Memory writes and coordinator lesson records are separate durable operations.
An error between them stays visible; the operation is not retried automatically.
Likewise a CLI input write does not claim native durable adoption. Native Session
inspection is the recovery source after an ambiguous delivery.

## Verification

- TypeScript checks and build: passed.
- Focused native mission tests: passed, including real control CLI invocation,
  report freshness, Session rotation, memory, parallel workers, shared resources,
  next-input configuration, interruption, wait events and restart without replay.
- Affected runtime/configuration/storage checks: 29 passed before final Gate.
- Final complete backend suite: 87 passed, zero failed or skipped.
- Full desktop/mobile browser suite: passed; final focused mission browser run
  also passed after adding historical report attachment links. Desktop, Session
  and mobile screenshots are retained alongside this document.
- Retained report downloads were checked after source overwrite and coordinator
  restart; modified retained bytes are rejected. Native stop/context/resume
  behavior also passed with leading whitespace in a read-only command.
- One subsequent full run encountered `Unknown system error -316` in existing
  dirfd-based memory storage. The nine storage tests passed unchanged alone.
  The complete unchanged suite then passed 87/87 with zero skipped. No workaround
  was added; the cause of that one failure is not established. This observation
  remains recorded rather than being treated as a diagnosed or fixed defect.

## Lean review

No dependency, copied upstream code, cloud service, native Port or AgentLoop
change. One external coordinator is the only assignment/acceptance authority;
native records remain the execution authority. Configuration edit validation and
configured Core Memory construction were shared with the existing workbench.

Remaining checks address observed failure paths: operation IDs prevent repeated
dispatch after a lost reply; the store lease prevents two local schedulers;
canonical resource paths serialize declared aliases; input-start observations
prevent a previous turn's completion from completing a new assignment; report
hashes detect artifacts modified after submission and altered retained downloads.
The scheduler retains events
arriving while it awaits process startup. Errors reach callers or durable events;
the serial queues contain already-reported failures only to allow later commands.

Automatic semantic task acceptance, model-name capability inference, generated
percentages, automatic unknown-effect retry and automatic method adoption are not
implemented. Evaluation records contain real observed metrics and explicit
comparability limits. General model planning quality and RSI gains remain
unverified by these offline fixtures.

The implementation owner reviewed the final diff for error propagation, reused
configuration/memory ownership, unsupported fallbacks and duplicate dispatch.
This was not an independent audit.

## 2026-11-25 — Graph map and output presentation

The operator clarified that the main view must be a spatial map with multiple
shapes. The previous task-card columns are replaced by one SVG graph: commander,
Session, task, report and memory nodes, worker territories, and typed command,
assignment, dependency, report and memory edges. Pan, zoom, node dragging, a
minimap, keyboard navigation and status highlighting affect only the view. Live
refresh retains the camera, moved nodes, selection and keyboard focus. Node
layout is local to the current browser view; it is not coordinator state.

Session detail reuses the existing conversation and command-output renderers.
Generated handoffs are disclosed without removing their original text. The
worker-scoped output endpoint validates Session ownership and delegates to the
existing receipt-bound CommandOutput reader; it does not introduce another
output parser, storage authority or blob lookup path. Child-index validation is
shared with the Overview route. Historical Session output does not switch or
restart the worker.

Verification: TypeScript checks/build and 26 affected native mission, HTTP and
storage tests passed, including historical output and foreign-Session rejection.
The focused browser check passed graph shapes/edges, pan/zoom/drag, status
highlighting, live view preservation, command stdout/exit status and retained
disclosures. The final complete desktop/mobile browser run also passed, including
collapsed original handoffs and the existing conversation/output regressions.
The final screenshots were visually inspected and retained in this repository.
No dependency, live Provider request, native CLI change or publication was added.

## 2026-11-25 — Main conversation and child Session readers

Recent sessions now nests worker Sessions under the persistent commander. New
missions open the main conversation. Operator messages use the existing commander
input/inbox path, with a per-Session draft retained when browsing children. Child
and historical Sessions open as readers; a Session that becomes historical no
longer retains the current main Session's composer. Session rotation retains the
older child entries and their report/output associations.

The same reader serves the sidebar, Session list and map inspector. Conversation
and Results tabs retain expanded tool output between tab changes. A report node
opens the originating Session's results, including checks, review, limitations
and retained attachments. Known text extensions up to 256 KiB preview inline;
Markdown uses the existing renderer with raw HTML disabled. Downloads keep the
existing retained-byte hash verification. Failed conversation reads remain visible
with an explicit retry; stale reads cannot replace another selected Session.

Mission memory is display-only Markdown. The page has no input, form, save action
or manual lesson-writing button, and the `worker.memory` mutation is removed.
Native Agent writes and sourced `lesson.record` remain the memory owners. The
offline commander records its lesson itself after verifying accepted artifacts.
The independent Overview memory editor is unchanged.

The map toolbar uses compact grouped zoom controls and adapts to narrow layouts.
The map inspector stays within the viewport on desktop and mobile, with a close
button and Escape support. Larger node hit areas improve selection.

Lean review: reused the existing conversation, Markdown, command-output and
artifact readers; no new dependency, runtime state machine or storage authority.
The preview byte/extension limit bounds synchronous document rendering. Async
identity checks prevent results from a previously selected Session replacing the
current reader. No automatic command retry, guessed output or new compatibility
fallback was added. This review was performed by the implementation owner.

Verification: TypeScript checks and build passed. All 28 affected mission, HTTP,
storage and offline-provider tests passed, including rejected memory mutation.
The complete desktop/mobile browser suite passed after correcting the history
picker's accessible name. A final focused browser run passed after the small
coordination-event presentation change, with no browser runtime errors. It covers
main/child navigation, draft retention, actual commander input, Session rotation,
history selection across refresh, retained output disclosures, report previews,
read-only rendered memory, report-node routing and mobile inspector bounds.
The final screenshots were visually checked and retained. All verification in
that stage used the offline Provider; live model planning and RSI gains were not
established by those checks.

## 2026-11-25 — Session ownership, configuration and billing

The operator manages the main Session's persona, methods, models and reasoning
effort. Child identities are created and configured by the commander; their
browser views expose instructions, memory, messages, results and settings as
readers. The commander contract requires explicit role and method design before
model selection and dispatch. Child reports become reviewable at a confirmed
turn boundary and notify the commander through a persisted, labeled host input.
Messages sent by another Agent retain their source instead of being presented as
new operator instructions. Native control commands keep their existing meaning.

The map toolbar identifies the selected identity and Session and opens its
configuration or bill in place. Closing a window retains the map camera and
selection. Main Session full configuration embeds the existing editor, including
providers, subscription account, context, MCP and RSI views, with target-scoped
endpoints. OAuth completion returns to that editor. Drafts are retained while
inspecting another Session. Historical instruction/configuration views explicitly
show current identity sources; they are not reconstructed historical bindings.

Overview and mission settings reuse one Workbench owner. Input delivery, model
selection and Session reopen use its serial queue. Attempt configuration captures
the snapshot actually applied at that input boundary, including queued model
changes; saved settings awaiting reopen do not masquerade as applied settings.
Session/revision checks reject stale edits. No new configuration persistence or
execution owner is introduced.

Billing reuses Archive usage observations and the native TaskLedger projection.
It offers Session and task receipts for the selected current or historical
Session, validates ownership and reads historical archives without starting a
native process. Unknown prices remain unknown. The mission summary counts child
attempt usage, not the persistent commander's entire cross-mission history.

Subscription model catalogs and capability imports use existing `auth models`
and `auth select-model --apply-capabilities` commands. Both runtime pickers share
advertised model/effort choices. The provider's catalog client version is editable
in configuration. Account display projects only native public name/email/plan
fields. Logout preserves the distinction between confirmed revocation and local
clearance with remote status unknown; a failed reply triggers a status read, not
another logout. macOS startup inherits configured HTTP/HTTPS proxies, preserves
explicit environment overrides and bypasses loopback callbacks.

Lean review: shared editors, model choices, usage renderers and queue owners were
extended rather than duplicated. Remaining safeguards address stale Session
selection, concurrent configuration/input operations, old async dialog replies,
ambiguous process exits and token-bearing native error output. No speculative
retry, fallback provider, invented billing amount, extra dependency or automatic
redispatch was added. Original interruption and failed-attempt records remain
visible. This Web review is by the integration owner; the native account change
has a separately recorded independent audit.

An independent, bounded Web source audit found two async save callbacks that
could reopen or close a replacement dialog. Both now verify that the originating
DOM still owns the window; delayed-response browser cases cover the fixes.
Browser testing also exposed a map toolbar obstruction and a Session rotation
read race. Inspector positioning now follows the toolbar, and map snapshot reads
share the existing coordinator queue with rotation. A deterministic blocked
rotation fixture verifies matching worker/settings Session IDs without retrying
or suppressing a conflict. The auditor rechecked these changes and issued
APPROVE; final browser and suite results are recorded separately below.

## 2026-11-26 — Real subscription collaboration acceptance

The explicitly authorized GPT subscription run completed mission
`107665a4-9460-4641-88c7-237a6e660883` with two accepted child reports and both
mission criteria mapped to them. The main Session retained the user's
`gpt-6.1-sol / xhigh`; it designed two specialist personas/methods, selected
`gpt-6.1-sol / high` for them, dispatched dependent work, inspected artifacts and
reviewed the reports. A child's completed report produced the persisted host
event, woke the main Session and led to `mission.finish`. The main Session then
returned to input. Scoped memory writes were observed; this is not a measurement
of general learning or RSI improvement.

The run was not interruption-free. The first audit attempt hit its 32-request
budget. An early verifier attempt disconnected with CLI exit 1; its underlying
cause was not established. A later development-tool interruption stopped the
workbench after verification artifacts and a memory change were already durable.
Those attempts remain separate failed records. After inspecting saved Sessions,
the commander explicitly resolved the interrupted attempt and dispatched a
report-only continuation in the same child Session, preserving completed work.
No unknown attempt was silently replayed. The commander's final turn used 30 of
32 request admissions and reported context pressure; another long task may need
explicit native compaction. Unlimited long-running reuse is not established.

The deliverables are a Chinese source audit and independent reproduction, not a
certification of all application behavior. Historical static-check passes,
source hash drift and an obsolete checker-anchor failure are recorded separately.
The independent 141/141 result applies to preserved source and isolated checks;
it does not replace the Web or native test suites. Local acceptance facts and the
commander's report are retained in the dedicated live project's
`artifacts/live-acceptance.json` and `artifacts/mission-completion.md`; no account
tokens or private configuration bytes are copied into this repository.

The separately built account-display candidate was then used by the real Web
workbench. Native status returned connected with an email and plan; the current
token supplied no name. A browser check confirmed the visible profile and
`Sign out` in place of sign-in, without signing out or printing account data.
The same Web/CLI path returned ten catalog models. The original binary and
baseline were preserved. The candidate's SHA-256 is
`ecb86da5a3d7ada360a3b28af280b4ac14b7f09d11a530d8ef31889410453d31`.

Native validation is documented in that repository's
`docs/development/EC_ACCOUNT_DISPLAY_LEAN.md`: 1,235 unique passing tests and
four existing ignored tests in combined coverage, plus fmt, strict Clippy,
locked build and an independent audit. It was not a passing single default
parallel invocation: 14 loopback cases failed in the final parallel run and
passed separately with unchanged assertions/deadlines. The underlying parallel
failure cause remains unresolved; no retry or relaxed deadline was added to the
product or tests to conceal it.

Final Web verification on the frozen implementation:

- TypeScript checks and production build passed.
- Complete backend suite passed 95/95, zero failures or skipped tests, using
  `node --test --test-concurrency=1 tests/*.test.mjs` and the staged native
  account-display candidate.
- Complete desktop/mobile browser suite passed with the same candidate and the
  offline Provider. Focused map checks additionally observed zero HTTP errors,
  console errors or page errors and covered delayed saves, Session rotation,
  current/historical receipts, model catalog selection, preserved drafts/camera,
  scroll reset and a reachable close button on narrow screens.
- Existing integration expectations were updated for optional/null disconnected
  profile fields and for the exact saved revision carried by an editor's reopen
  request. The final suites ran after those assertion updates.
- The actual signed-in Command Map configuration opened the commander's Session,
  displayed the profile and sign-out control in place, and closed back to the map.
- Representative desktop and mobile screenshots were visually inspected. Diff
  checks passed. No commit, push, installed-binary replacement or real logout was
  performed. The completed mission remains available in the local workbench.

## 2026-11-26 — Command panels and scoped pages

The map and Session reader are mounted once in draggable, resizable panels.
Maximize/restore, keyboard movement, Escape cancellation and saved positions use
the existing PanelCanvas, resize handles and layout preference validation.
Activity and mission overview are optional panels. Mobile uses its own saved
visibility settings and a single column; it retains maximize/restore without
desktop drag handles. The shared conversation renderer still owns tool output,
Markdown, expansion state and result presentation.

Command Map has icon subpages for conversation, Sessions, requests, configuration,
instructions, memory, billing and experience. Identity and Session scope is
encoded in the URL. Direct identity buttons show the main/child relationship;
Session history opens a tree of the commander, children and saved conversations.
These replace the two native identity/history dropdowns. Navigation, Back and
reload use the same selection path. Sidebar navigation and the Session tree have
separate scroll space. Main configuration drafts remain cached by worker/Session;
children remain read-only and Agent memory remains rendered Markdown.

The request page deliberately displays only the existing request list and sent
prompt renderer/copy action. It reuses the captured-body owner and existing
conversation export for the renderer's operator-text matching; it does not
reconstruct missing requests from conversation text. Subscription samples without
an exported body show an explicit unavailable-prompt notice. Usage remains in
Billing. Raw JSON, transport headers, metadata panels and usage tables are not
part of this page. Historical reads never reopen or rotate a Session.

Codex provider Model fields use the existing catalog and CLI capability-import
path. Selection changes only a draft. Save stages the imported capability mapping
and retains the selected reasoning effort before the existing revision check and
atomic write. Unsupported efforts and catalog/import failures remain explicit.
API-key providers retain custom model text entry.

The independent source audit found stale-page callbacks after instruction save
and Session reopen, reader-page shortcuts that failed to update their route, and
local history navigation that failed to update the URL. Each path now retains its
original DOM owner or uses the shared navigation operation. Regression cases
cover delayed replies after switching pages and historical Session selection.
The follow-up navigation test additionally found that selecting a URL already in
the address bar could retain a different local selection; navigation now updates
the selected scope even when no browser history entry is added.

Lean review: no dependency, native runtime or second prompt/geometry owner was
added. The extra request observation projections and generic rendering hooks
were removed when the display was narrowed to sent prompts. Remaining ownership
checks address observed stale replies; saved-layout errors are shown explicitly
before using the initial layout. No retries, inferred usage/request pairing,
automatic model task, or credential-store access was introduced.

Final verification for this revision:

- TypeScript checks and build passed. Complete backend coverage passed 97/97,
  with no failures or skipped tests, using the staged account-display binary.
- The complete desktop/mobile browser suite passed, including model selection,
  window geometry and persistence, tree selection, scoped subpage navigation,
  historical receipts, unsaved drafts, delayed callbacks and prompt-only reads.
- Independent source audit and follow-up checks issued APPROVE. Representative
  offline screenshots were visually reviewed; `git diff --check` passed.
- A final read of the real subscription archive exposed an unnecessary native
  history export when every sample had a null body. The request reader now checks
  for an actual captured prompt before loading matching dialogue. Nine affected
  archive/request tests passed after this change; the sample-only test makes
  `inspect` throw to prove it is never called. The actual 178-sample list then
  returned in 7 ms with no transcript export. This is one local observation, not
  a general latency benchmark.
- Reopening the long-lived real main Session still uses the existing native
  list/export path and can take minutes on its large history. The unchanged
  native startup cost is not covered by the prompt-only optimization. The final
  maintenance reopen retained its exact Session and 178 request records, with
  no new model tasks. The real workbench then passed read-only browser checks:
  two default panels, two children in the history tree, prompt-only requests,
  no native identity dropdowns, signed-in account and ten catalog model options,
  with no page errors. No credential contents were displayed or copied, account
  signed out, native binary replaced, or Git commit/push performed in this revision.
- The final visual check collapsed the long mission brief to one expandable
  summary line so it does not push the panels below the viewport. TypeScript,
  build, an independent source recheck and real-page expand/refresh/collapse
  checks passed after this presentation adjustment. The original Overview
  Session was also restored without sending input.

## 2026-11-26 — More space for Session output

The reader no longer repeats its identity as a large heading or adds a second
close button. The identity picker and status share one row; Conversation/Results
and labelled icon shortcuts share another. Main Session controls use the existing
dialog rather than pushing the transcript down. Model selection remains visible
below a compact, single-line composer, which expands on input focus or a nonempty
draft. Ready-state explanatory text no longer occupies a permanent row.

Maximize now grows the panel vertically and scrolls it into the workspace's
visible area. It keeps the existing geometry, draft, scroll and restore owners.
The conversation font remains 13px. In the same 1672×941 viewport, a 623px reader
has 397px of transcript instead of 262px (64% instead of 42%). Maximized transcript
height is 589px (72% of the window); on a 390×844 viewport it is 502px (70%). A
manually reduced 400px window has 174px of transcript; these measurements do not
claim that arbitrarily tiny windows can retain the same proportion.

TypeScript checks, build and the affected desktop/mobile mission, scoped
navigation and window browser checks passed. Regressions verify the normal
reader devotes at least 60% of its height to output, opening management controls
does not shrink it, and New Session still selects the newly created main Session.
The navigation guard checks operator-selected scope rather than a rendered key
that changes during Session rotation. Independent read-only review and actual
workbench geometry/keyboard/draft checks passed without sending real inputs.
No backend, native runtime, credential or dependency change was needed.

## 2026-11-26 — Publication and new subscription acceptance

The operator authorized remote publication followed by a new real task. Web
commit `14855360dafaf057e2c54d166e9adb830e72e4bb` and native account-display
commit `abc177a3bd77ffb95a3fb77c0c775bcce4cc84fc` were pushed to their respective
main branches and verified by remote read-back before the task was created.
The native default-concurrency limitations above remain unchanged.

Mission `4a85757f-40bb-4dda-a1df-b567159a155c` ran through the signed-in workbench
from 08:54:34 to 09:31:58 UTC. It produced a Node built-in-only Session summary
CLI, its usage guide and actual JSON/Markdown examples. The supplied Session
records were synthetic test data; the implementation, independent execution and
coordination were real GPT subscription work. The existing main Session retained
the operator's `gpt-6.1-sol / xhigh`. It designed two specialist personas/methods,
selected Medium for implementation and High for independent verification,
dispatched them with an acceptance dependency, and resumed through host report
events. Both tasks were accepted, both mission criteria were mapped to accepted
reports, a sourced child lesson was recorded, and all three Sessions returned
to input after mission.finish.

The independent verifier executed 17 CLI cases and recorded 153/154 passing
assertions, exit 1. Its remaining literal-Markdown expectation rejected a valid
escaped hyphen; the unchanged script was not rerun or described as all-green.
The commander also found that its delegated criterion contained the later
commander-review condition. It returned the report, completed its review and
requested a report-only correction in the same child Session. The old returned
report and 27 artifacts remain unchanged beside the new accepted report. This
is bounded deliverable acceptance, not exhaustive correctness certification.
An external read-back checked all 64 report artifact references against their
captured hashes and independently checked the example totals and ordering.
Evidence remains in the dedicated live project's
`artifacts/acceptance-20261126-session-summary/acceptance.json` and
`mission-completion.md`; no private configuration or account data is published.

Real read-only browser checks confirmed the parent/child tree, separate attempts
in one Session, visible tool output and failures, Markdown reports and memory,
read-only child settings and usage. The map reader devoted 520.7 of 682 px to
conversation (76%); the separate conversation view had 712.7 px of body. No
browser page errors were observed. The user identified the remaining Mission
selector alignment and missing Requests content during this run. Review also
found missing `.mjs` previews and ambiguous repeated artifact basenames. These
observations drive the following correction; they are not recorded as passed.

## Request and response observation correction

The missing subscription bodies were not a refresh failure: subscription traffic
bypassed the Web HTTP relay, while native sample events carried no content. The
workbench now consumes native `model_request` and `model_response` observations
from `chat --debug --output-format jsonl` for both connection types. Each CLI run
has a fresh UUID; its process-local request ID and role identify one archive row.
Physical retries remain separate attempts. The request projection is captured
immediately before send and does not itself establish service receipt. Actual
HTTP status, decoded response text, reasoning, public summaries, tool calls and
returned errors are separately visible. The native display protocol remains the
only model encoding and response decoding owner.

The same inspector serves Overview and Command Map. Sent content keeps actual
runtime context and tool items rather than filtering them against a transcript.
Response content updates in place, preserving selection, expanded sections and
scroll position. Both tabs provide Copy and visible read errors with Retry.
Captured partial responses survive terminal failure. If the Turn or child
process ends without a sample terminal event, the request becomes `unknown`;
this records the missing outcome without inventing success or failure. Old
records without bodies or response observations remain unavailable.

The projection explicitly lists omitted tool definitions, transport fields,
image payloads and opaque continuation. Structured SSE rejection diagnostics
also keep opaque continuation inside the Adapter. HTTP errors and unparseable
Standard SSE retain the existing native raw-diagnostic contract. Neither request/response display nor a
reported tool call proves committed History, tool execution, or task acceptance.
Daily request counts mean prepared attempts, separately from reported usage.

Mission selection now uses visible icon buttons with aligned heights and a
scrollable strip. Resizing retains the selected button; invalid Mission URLs do
not fabricate a selection. Result cards distinguish repeated filenames by
relative path and preview `.mjs` / `.cjs` text. Commander guidance now separates
child-checkable criteria from later commander review, and directs returned work
through a new task attempt instead of a duplicate ordinary message. Historical
reports and artifacts are preserved.

Before the new live run, the native implementation received independent read-only
approval, then passed formatting, strict Clippy, a single full serial Gate run
(`RUST_TEST_THREADS=1`), locked build, inline-test scan and Lean Review. The Gate
covered 59 targets: 1,241 unique tests passed and four existing tests remained
ignored. One child-process test appears twice in the raw output and is counted
once. A test-only type-complexity lint failure was fixed and independently
reviewed before the successful Gate; its original log was retained. This serial
result does not establish default-concurrency reliability.

The fixed native candidate has SHA-256
`7813d0c478b91bfe5efa26f6b81c6695d186a556fc4379acd7d54d525b06850a`.
An isolated Web checkout installed its locked dependencies from scratch without
the removed relay dependency. Build and all type checks passed; all 95 backend
tests passed with no skips, followed by the complete desktop/mobile browser
suite using that exact native binary and the local deterministic Provider.
These are offline integration results, not real subscription acceptance.

## Conversation loading and streamed Markdown

The subsequent live recovery exposed a read-path problem: a board request waited
behind native Session restore in the mutation queue. Each streamed display event
also synchronously read and parsed the coordinator state, and historical readers
repeated native exports. Board/settings reads now capture a coherent revision
without waiting for a mutation. Configuration binding remains explicitly
unavailable until observed; the UI never substitutes another model during that
interval. Coordinator scans run at Session, readiness and Turn boundaries;
ordinary output still notifies the browser.

One per-project display cache shares exports between history inspection and
Session startup. It merges reads of the same source version and retains at most
four Session projections. Session and Research file identity, size and timestamps
invalidate a projection, including changes during export. Each caller receives
its own messages. Failed reads remain errors and are not cached. This does not
cache execution or replace native Resume validation; a cold export and native
restore can still require a full source replay.

Conversation answers and model-provided reasoning use the existing safe Markdown
renderer, retaining exact code Copy and streaming disclosure state. The Thinking
control beside Text/Vision is a shared browser display preference, initially on;
it does not alter reasoning effort or request settings. Plaintext observations
and public summaries remain transient display content rather than native
Conversation History. Historical observations remain available in Requests.
Interleaved answer, reasoning and tool segments retain their order and terminal
state. Adjacent Response summary parts are rendered as paragraphs in one region;
text fragments join continuously, while tool/error boundaries remain visible.

Focused cache tests prove one export for concurrent reads and startup reuse,
invalidation on both source streams, caller isolation, bounded retention and
visible errors. A blocked native restore no longer blocks board reads, and 100
display deltas produce 100 notifications with zero coordinator-state reads.
An independent read-only review approved the runtime, cache and response grouping
after both directions of interleaved-output ordering were corrected. Frontend
checks cover safe Markdown, code copying, retained selection, manual folding,
display preference persistence, and unavailable-to-ready settings transitions.
The final isolated backend suite passed all 102 tests with no skips. Build, all
type checks and the complete desktop/mobile browser suite passed. The browser
run also found and verified a correction for model menus covering wrapped
composer controls; long catalogs now scroll within the available viewport area.
Two existing browser assertions were corrected to identify the panel title
independently of Markdown headings and wait for configuration reload completion.
These checks use the deterministic local Provider; subscription acceptance is
recorded separately.

Lean review: no new dependency, native behavior, durable conversation authority,
retry layer or provider router. The bounded cache addresses observed repeat
exports; source identity checks retain the existing file validation boundary.
Unavailable-settings checks address an actual intermediate restore state, and
stream segmentation preserves observed order instead of guessing a later merge.

## Subscription acceptance and restored child configuration

The subsequent subscription run completed both independent and coordinated
Sessions. The independent Session executed Node's `17 * 19`, observed exit 0,
and returned 323 in Markdown. The commander reused the existing child identity
and Session for `23 * 29`; the child exclusively created a new result artifact,
reported 667 and exit 0, and the commander inspected the artifact, execution and
hash before accepting the report and completing the mission. The main model
remained the operator's `gpt-6.1-sol/xhigh`.

Read-only desktop/mobile browser acceptance checked actual Sent/Response copies,
Markdown, Thinking controls, Session hierarchy, child read-only guidance and
memory, and report/artifact navigation. Commander and child Responses visibly
updated during real sampling. A completed request's seven adjacent summary parts
appeared in one Markdown region. No browser writes or page errors were observed.
A test observer's navigation/body-read race was corrected in the local acceptance
script before repeating the child check; this was not a product repair.

The run also exposed a real configuration failure: the commander saved low effort
for a disconnected child, but native restoration selected that Session's archived
medium configuration. The arithmetic acceptance did not establish configuration
acceptance, and the commander's report retained that distinction. Offline reads
and edits now select the same archived configuration owner as Resume. Original
path bases and revision checks remain intact; new-Session defaults follow the
selection without changing other historical Session configurations. Configuration
reads and edits do not start or restore a model Session.

Focused and affected verification passed 20 tests with no skips, including a
native local-fixture restart, disconnected edit, explicit resume and dispatch
that captured the exact saved revision and low effort. Independent read-only
review approved the change. Report guidance now states the existing evidence
contract precisely: string arrays containing exact submitted canonical artifact
paths or the attempt's Session reference, with explanations in the summary.
The reviewed candidate then passed build, all type checks, all 104 backend tests
with no skips, and the complete desktop/mobile browser suite in an isolated
checkout using the same reviewed native binary and local deterministic Provider.

Measured repeated history reads improved from a 9.80-second cold export to 6.07
and 6.35 milliseconds with identical content. Board reads during commander
restoration took 14–21 milliseconds. Native cold restoration itself still exceeded
240 seconds in this run; display caching does not eliminate that replay cost.
An earlier provider stream ended unexpectedly after HTTP 200. Its interrupted
attempts were preserved; an explicit Resume and new continuation input completed
the mission without replaying the arithmetic tool. The specific transport cause
remains in native diagnostics, not a fabricated Response body.

Lean review: this repair adds no dependency, retry or new configuration authority.
The existing archived Session selector is shared by editing and restoration;
path rebasing is necessary when copying a saved configuration to defaults with a
different directory origin. Existing validation and visible failures are retained.

After deployment and a graceful restart, one further subscription mission reused
the same child Session. The commander read its disconnected medium settings,
chose low for a single integer operation, saved and re-read the configuration
before dispatch. Independent observers recorded the disconnected low choice and
its revision; the subsequent attempt captured that exact revision, model, low
effort and original Session. Native idle composer agreed. The commander's model
remained `gpt-6.1-sol/xhigh` throughout.

The child executed Node's `31 * 37` once, exclusively created a separate result
artifact containing 1147 and runtime v22.22.1, and reported actual exit 0. Its
report passed submission on the first try. The commander independently checked
the artifact and execution, verified applied configuration against the saved
choice, accepted the report and completed the mission. The previous result
artifact remained byte-identical. Requests visibly streamed this new response;
no new Session, identity, duplicate task or arithmetic replay was used.
This establishes the bounded disconnected-configuration regression and requested
main/child exchange, not general model quality or performance guarantees.

Completion screenshots exposed a separate header ambiguity after restart: the
standalone Session was disconnected while mission workers were connected.
Command Map now labels the live workspace connection as `Workspace connected`;
individual Session state remains in its own view. Transport/read failures still
show `Reconnecting`, and Overview retains its standalone Session status.
Independent review, focused presentation checks, type checks and a final complete
desktop/mobile browser run passed. This last change affects only the compiled
client entrypoint and needs no server restart or additional model task.

## Sidebar Session navigation

Selecting a standalone Session in the sidebar opens its focused Conversation
view. The currently connected Session remains clickable even while working;
opening its conversation does not reopen the native runtime. Another Session is
shown only after the switch and matching state read succeed. Failed switching
or state reads keep the existing page and show the error. Existing busy and
in-flight switch restrictions still prevent replacing a running Session.
The shared layout owner handles focus, page history and closing the mobile
drawer. Mission worker/history controls and New Session behavior are unchanged.

Independent production review and focused browser checks passed for current and
historical selection, restored message content, busy controls, rejected switches,
failed state reads and mobile drawer navigation. These checks use the local
deterministic Provider and do not send new subscription requests.
The affected Mission fixture now waits for its final report and idle commander
before inspecting final-report panels; child acceptance alone does not establish
mission completion. Its existing assertions and timeout limits are retained.
Build, all type checks and the complete desktop/mobile browser suite passed.

## Composer control presentation

Independent and commander conversations share the same model label renderer and
32px control styling. Model IDs truncate independently of their effort/status
badges, while full names and queued-selection context remain in tooltips. The
controls wrap within narrow readers. `Show thinking` explicitly describes the
existing display preference; its On/Off badge does not change model effort.
No provider selection, subscription request or configuration contract changed.

Build, all type checks, independent review and the complete browser suite passed.
Separate presentation checks covered both entrances at desktop, 390px mobile
and 300px reader widths, including long model IDs, shared/unavailable vision,
and synchronized display toggling with no model/configuration mutations.
The running server registers static JavaScript routes at startup. Deployment
verification caught an unregistered new asset; the formatter now lives in the
existing model-options module, so the presentation update needs no restart.
Served module responses were checked against the tested build bytes.

## 2026-11-30 — Child reclamation and pending message priority

The commander can close an idle child's connection with `worker.close`, or
archive, restore and permanently delete a specific child conversation with
`session.archive`, `session.restore` and `session.delete`. Each action records
its reason; deletion requires the exact Session ID in `confirm`. These commands
reuse the existing Session lifecycle owner. Closing preserves the stable worker,
persona, methods, memory, configuration, history and reports. Archiving remains
reversible; deleting a Session does not delete its worker or entire Project.
Existing unfinished-mission checks still apply to archive/delete, and
Research/evolution retention checks still apply to permanent deletion.

Reclamation cannot clear queued or unknown input, unfinished/unreviewed attempts,
dispatched tasks, stopped/cancelled Turns or unresolved configuration and Agent
reloads. Undispatched planned tasks do not keep a connection alive. Before a
reclamation operation closes a connected Native process, Web requires the advertised
`session_release` capability, a matching `/session release` acknowledgment, a
valid observation stream and successful process exit. Native rejects running or
stopping Jobs/PTYs, queued images and incomplete/recovery-required Turns. An old
binary is never probed with this command because it can treat unknown commands
as ordinary model input. Historical archiving leaves the current process open.

Pending delivery prioritizes exact Native controls (`/resume`, `/context`,
`/agent reload`), then user/operator messages, attempt continuations,
missing-report notices and other host/agent messages.
Each class retains FIFO order. This does not preempt an already sent input or
reorder durable history. `message.cancel` lets the commander cancel an exact
obsolete queued automated message, including its own notifications, with a
recorded reason. User input and sent/unknown delivery cannot be cancelled.
Messages do not expire merely because time has passed.

Independent Native and Web reviews approved the repaired implementation. The
Web review first rejected a path that accepted an early release ACK despite a
later protocol error and exit code zero; the repair propagates the existing
observation error and retains a permanent regression.

Web verification: type checks/build passed; focused lifecycle/inbox 17/17,
protocol 5/5 and affected tests 60/60 passed. The complete Node run passed 214
tests and cancelled one existing 60-second HTTP test on timeout. That exact test
passed alone in 41.1 seconds with unchanged source, assertions and timeout,
giving composed coverage of 215 unique passing tests, with no skipped cases.
The cause of the first timeout is not established. Evidence:
`/tmp/echidna-child-lifecycle-node-coverage-r9.json` and associated r9 logs.

The first full browser run passed standalone lifecycle checks but attempted a
new commander Session before the preceding summary Turn finished, receiving the
correct busy rejection. The fixture now waits for the actual ready boundary and
an empty pending/unknown commander inbox, polling at 100ms. Its original timeout
and success assertion remain. Independent review approved that fixture change;
the complete second browser run passed standalone lifecycle, Command Map,
desktop and mobile checks. Log: `/tmp/echidna-child-lifecycle-browser-gate-r10.log`;
67 screenshots: `/tmp/echidna-child-lifecycle-browser-r10/`. Initial failure logs
remain retained.

Native verification: focused 6/6, affected 40/40, independent review APPROVE,
format/strict Clippy/locked build and inline/whitespace scans passed. The complete
composed Gate covers 1,280 unique passing tests and four existing ignored tests
across all 57 integration targets and two unit targets. The four-thread CLI run
had four fixture request-wait timeouts; each exact case passed serially without
source, assertion or timeout changes. All 52 targets not reached after that CLI
target failed were subsequently executed. The initial serial run was interrupted
to change test concurrency; it and the four-thread failures remain preserved.
No single uninterrupted all-green Native run is claimed. Native evidence uses
`/tmp/echidna-session-release-*`; the fixed candidate used for Web verification
is SHA-256 `bd09e0275dd86c086881d3fdef81c62ca98c5c078510675c5cbd30dd1d1b7489`.

No real model, installation, workbench restart or Git publication is part of
this local verification.
The running workbench still uses its previous compiled backend. Its help route
reads the source guide dynamically, so newer command documentation can appear
before handlers are deployed; the new commands require the matching Web build
and Native executable. No live queue was cleared or processed for acceptance.

Lean review: existing controller, Workbench, Runtime and native input-loop
owners remain authoritative. No dependency, durable Native event, process
supervisor, generic queue or retry layer was added. The capability check avoids
an actual old-version model request; the release checks preserve real process
handles and explicit recovery rather than treating an idle prompt as permission
to terminate background work.

## Restore and task-selection performance baseline

The following read-only findings describe the state before the 2026-11-30
performance pass. They are retained as the comparison baseline:

- Web awaits a full Session export before starting Native Resume. The export and
  Resume independently reconstruct Session state; task restore additionally reads
  events and reconstructs the selected context. Normal Resume is not a full
  historical request audit.
- The display cache retains four Sessions in memory, includes the control
  directory's revision in its invalidation key, and is lost on reclamation or
  server restart. Event appends invalidate it even when the transcript is
  unchanged. A cache hit still clones the complete message array.
- During an open Session, Native already updates its task index from the new
  suffix. Nevertheless, selected candidate text is serialized into a separate Full model request.
  A source-count bound does not bound the entire request's bytes or model time.
- Ordinary Web inputs repeat the operating guide and model context in durable
  history. UI folding does not reduce this input. Full state snapshots also
  project complete conversations for connected workers.

Recommended order: share the validated restore projection and emit its display
transcript from the resumed process; retain a correctly invalidated derived
transcript across disconnects. To reduce cold Native recovery beyond eliminating
duplicate work, separately evaluate a versioned derived projection checkpoint
plus verified source suffix, retaining full reconstruction after invalidation.
Then use compact task navigation and bounded excerpts
with explicit source expansion; move stable guidance to the stable prompt layer;
then separate light status updates from paged conversation data. Candidate or
prompt changes require versioned reconstruction of old Sessions and regression
coverage for task return/composition, active constraints and Tool pairing.

Measure first-visible history separately from actual ready-for-input time. Split
selector timing into source/index preparation, candidate compilation, request
bytes, provider latency and correction attempts. Compare cold and warm restores
plus long-history continue/return cases on isolated fixtures before claiming a
speedup; do not benchmark by mutating a running user Session.

## 2026-11-30 performance implementation

Local implementation and combined offline verification completed at this
checkpoint without replacing the running workbench. The subsequent authorized
delivery is recorded below.

- New Native startup Resume streams the validated export transcript. Web no
  longer exports before starting Resume. Complete identity, ordering and count
  checks precede installation; an advertised incomplete batch fails visibly.
  Older binaries retain the existing export path after the first input proves
  that no batch was sent. Same-process `/resume` preserves live display.
- Historical display transcripts persist in the existing SQLite archive as
  disposable projections. Session/Research file revisions and executable
  identity invalidate the projection; unrelated control-directory entries do
  not. Replacing the executable during startup prevents caching that child's
  transcript under the new executable's identity. Native recovery still
  validates its sources independently.
- A capability-advertised `/host context` applies the operating guide and
  public model configuration before the user task. Native acknowledges durable
  changes; identical text is a no-op. New user History contains the original
  task text only. Full Primary requests still contain the current guide, and
  Requests continues to display the actual prepared content. Legacy binaries
  keep the previous appended-context behavior. Sessions containing the new Host
  event require a compatible Native binary to reopen.
  Event-bound Host fragments bypass the existing content-only fragment cache:
  that cache does not retain provenance and would otherwise discard the current
  Host event reference, including when text changes from A to B and back to A.
  Strict historical request reconstruction remains enabled.
- The browser requests a stable-prefix cursor and receives only the changing
  conversation suffix. Epoch changes reset the view; unfinished samples,
  assistant drafts and reasoning remain in the mutable suffix. Existing full
  state/inspect callers retain their response format. Hidden browser tabs pause
  polling; an inactive Command Map uses the lightweight sidebar view. Mission
  overview no longer materializes every connected conversation/request list.
- Native selector generation 4 references a task goal only when an ordinary
  candidate's complete excerpt and source match exactly and the reference saves
  bytes. Constraint/Core ranges, captured candidates, historical generations
  0–3 and independent reconstruction retain their prior meaning. This is not a
  total request-size cap or a rewrite of old embedded Host suffixes.

Measured offline results so far:

| Measurement | Before | After | Scope |
| --- | ---: | ---: | --- |
| Native first task input, median of five alternating runs | 451.661 ms | 404.677 ms | Same synthetic Session and 2,648,057-byte event stream, warm OS caches; candidate also emitted the complete transcript batch. About 10.4% less time. |
| Restore to ready, median of five process openings | 589.836 ms | 416.922 ms | Same 20-turn synthetic Session, 40 messages and 8.6 MiB control directory; optimized release versus optimized release. About 29.3% less time. |
| First visible restored history, median of those openings | 587.878 ms | 415.142 ms | Backend observation of the complete display projection, not browser paint time. First empty-display-cache ready time was 670.345 ms versus 416.922 ms; OS filesystem caches were not flushed. |
| Historical display read after reopening its cache | 136–213 ms | 1.25–2.86 ms | Same release exporter, 20 synthetic turns, 40 messages; four reopened cache reads. First uncached read remained 155–156 ms. This is not Native Resume time. |
| Selector presentation, 512 cards with exact duplicate excerpts | 897,154 B | 532,924 B | High-duplication synthetic fixture; instructions plus input, not complete HTTP bytes. |
| Selector presentation, 32 cards / 512 source candidates | 492,034 B | 471,484 B | Sparse synthetic fixture; about 4.18% smaller. |
| State JSON with 10,000 historical 1 KiB messages plus active rows | 10,775,466 B | 570 B | Stable-prefix update; serialization p50 26.986 ms to 0.003375 ms. Excludes request/usage growth and end-to-end UI/network costs. |

The browser fixture also preserved all old message/DOM/Markdown identities
through 20 updates over 1,000 historical messages; no historical Markdown nodes
were mutated. The renderer still visits rows, so this does not establish
virtualization or constant-time rendering. These measurements do not establish
real model latency, model obedience, or a universal long-session speedup.

Restore comparison uses the same synthetic source bytes at their original
canonical Project path; each five-run group restores its initial Session event
bytes afterwards. No real Session is copied, altered or sampled. Release
baseline SHA-256 is `c0220c22432edfe5b5ff845dc0de779a121388fe6d1cfd30962687f9adef166c`;
candidate SHA-256 is `ee80f1680bbada63cebb14467660e95ba6caee270d80dccbf27966fbc626855d`.
Evidence: `/tmp/echidna-restore-web-{before,after}-final.json`,
`/tmp/echidna-history-cache-before-r2.json`,
`/tmp/echidna-history-cache-after.json`, and
`/tmp/echidna-state-perf-comparison.json`. Native-only timing and per-item
transcript equivalence are recorded in `/tmp/echidna-native-resume-benchmark.json`.
The first two attempted benchmark
copies were correctly rejected because Project identity binds its canonical
path; validation was retained and measurement moved to the isolated fixture's
original path.

Web verification on fixed Native debug candidate
`e500f1e8807972bb8dfc9e050a6533d68b66e9059c5c98b36c40bb6864e0c83a`:
the complete Node suite passed **236/236, zero skipped**, and the full desktop
and mobile offline browser suite passed. Logs:
`/tmp/echidna-performance-web-gate-r2.log` and
`/tmp/echidna-performance-browser-final.log`; screenshots:
`/tmp/echidna-performance-browser-final-screenshots/`.
Independent Web production review and subsequent test-migration review both
APPROVE. The initial full Node run retained five failures from old fixture
assumptions about Host text in user input and an incomplete fake cache interface;
all were corrected to check actual fixed instructions and exact user content,
with 52/52 affected tests before the second complete Gate. No assertion or
timeout was weakened.

Native strict Clippy subsequently required the equivalent selector matcher
`Some(2..=4)` in place of `Some(2 | 3 | 4)`. Independent narrow review verified
that reversing only this text restored the previously reviewed file's exact
hash; there was no behavior change. The final debug candidate
`0c661a1a95b0fa3409f3278d0f2c75eb72129bd61c1ac7260e76c652466f37e4`
passed the 17-test Web Host/restore/cache critical set with zero skips
(`/tmp/echidna-performance-web-final-critical.log`). Release timing above uses
the pre-lint candidate and is not presented as a different performance change.

Native final independent review APPROVE; focused and affected checks preceded
the full locked Gate. Format, strict Clippy, all-target/all-feature tests, build,
inline-test and whitespace scans passed. The single complete second Gate has
**1,291 unique passing tests and four existing ignored tests** across 57
integration and two unit targets. The raw log contains 1,292 pass lines because
one test invokes a nested test runner; that internal execution is not counted
twice. Evidence: `/tmp/echidna-perf-gate-{fmt,clippy,test,build}-r2.log`.
The original strict-Clippy failure and Host provenance regression logs remain
retained. Native local STATUS, ADR-0112 / v1.102 and its Lean Review record the
contract and exact verification; those development records remain local-only.

Lean review: reuse the existing Archive, HistoryCache, Runtime, TurnDisplay and
Mission owners. The only new production modules are the HTTP cursor parser and
client conversation-prefix owner, each with live consumers. No dependency,
general task framework, automatic execution retry, native persistent projection
checkpoint or virtualized renderer was added. Cache invalidation, complete-batch
checks and Host acknowledgments remain because a changed binary/source, partial
transcript or unconfirmed instruction update would otherwise show or send the
wrong content. Legacy paths are exercised against explicitly absent Native
capabilities. All compilation and browser verification used isolated Web mirrors;
the live checkout's served build was preserved.

## 2026-12-01 workbench delivery

The existing workbench at `http://127.0.0.1:60925` now runs the matching Web build
and the exact final Native release, SHA-256
`4ebbd28d682381054b048cf1895965a07a89be18adf76a1c03d0e15b77123038`.
The release passed an additional two-test offline Host/Resume and Session
lifecycle smoke with no skips. Installation retained the old binary and built
assets, and backed up configuration, authentication, Agent files and Session
state before replacement.

Only the original standalone Chat was reopened. Its user and assistant text
matched the prior display exactly; its durable history retained the complete
original prefix and appended only `session.resumed`. Logical comparison of all
13 databases preserved existing request/response, usage and Mission records.
The new transcript cache, display timestamp, transient runtime/SQLite files and
three existing project-inspection caches account for the derived changes; the
inspection manifest now includes the versioned binary. The commander remained
disconnected, preserving its stopped Session and all 48 queued messages without
delivery. No model request was sent.

The live read checks covered Chat, Command Map pages, lifecycle help, the light
sidebar and the conversation cursor: after the initial 1,829-message projection,
an unchanged cursor returned an empty message suffix. This existing Chat's
303,677,342-byte event stream took 77.56 seconds to reopen in this single
measurement. There is no matched live baseline, and the synthetic speedups above
do not establish fast cold recovery of this larger Session.

## 2026-12-01 — Native Session deletion and retained references

Permanent deletion now delegates Native facts to `echidna session delete <id>`.
Native validates typed dependencies under its runtime and writer leases before
removing the exact Session. Unrelated Research, Memory and evolution history
remains unchanged; records depending on the Session block deletion with their
source and reference. The former blanket refusal for nonempty history no longer
applies. Corrupt history and lock failures remain visible errors.

Web validates and pins its own cleanup paths, records `deleting`, and makes one
Native delete call. A typed blocker without a pending Native stage restores the
previous active or archived state. Pending stages and unknown failures stay
unavailable for explicit retry, including after a workbench restart. Native
completion is followed by Web request/response, usage and configuration cleanup.
An already-absent Native Session can still have its remaining Web data removed.
Neither a staged deletion nor an unknown result is reported as completed.

The main command guide and capability help describe the same dependency and
retry rules. Permanent deletion still requires the exact Session confirmation;
it does not remove worker identity, persona, memory, artifacts or independent
reports. Filesystem commands must not bypass retained-reference checks.

Independent Web audit, typecheck and all 262 Node tests passed. Final optimized
Native release `c9c48bc058f6b040b8bfdfc68136b846555bc7889243a10290383beb3bfe50f5`
passed all 28 protocol/real-CLI focus cases without skips, real typed blocker
and old-stage/restart checks, and the complete desktop/mobile browser suite.
Those isolated browser fixtures verify actual Chat and Command Map Session
removal, retained Research/report/artifact bytes and 410 on deleted conversations.
The small feedback fixture separately verifies blocker wrapping and retry UI;
it is presentation evidence, not a substitute for the Native integration.

The workbench at `127.0.0.1:60925` now uses that release. Installation retained
33,287 protected entries, 13 database business-row projections, all Session
history and the 48 queued messages without reopening disconnected runtimes.
The exact release's read-only check found the selected real Session eligible;
no existing user Session was deleted and no model request was made. Evidence:
`/tmp/echidna-session-delete-delivery-c7ueh0go/`,
`/tmp/echidna-session-delete-browser-release.log`,
`/tmp/echidna-session-delete-web-release-focused.tap` and
`/tmp/echidna-session-delete-web-release-typed-blocker.log`.
Native verification is composed coverage (1,311 unique passes, four ignored):
one whole-run fixture timeout passed alone unchanged and remains recorded as
an original failure, not a clean full invocation.

## 2026-12-02 — Shared graph and reusable child pool

The main Session now plans a dependency graph, configures eligible child
identities and publishes pooled nodes with `task.publish`. Event-driven host
wakes let children read the current graph and atomically `task.claim` one node
within their active native turn. Reports use the existing acceptance owner;
acceptance unlocks published dependents without another per-node dispatch.
Existing fixed-worker dispatch remains supported. See [the graph contract and
diagrams](task-graph.md) for role guidance, commands and recovery semantics.

One SQLite mission state still owns tasks, attempts, reports and wake records.
Claim reservations reuse the existing inbox. Native Session/configuration/usage
ownership is unchanged, and no native code or dependency was added. Unknown
wake delivery requires explicit `message.resolve` after inspection, preserving
the original unknown fact; uncertain execution still requires task recovery.
Unclaimed wakes become visible blockers instead of repeating model calls.
The main's selected models remain user-owned; child personas, methods and model
choices remain main-managed. Retained identities learn the new protocol through
their current operating guide without replacing their sources or memory.

The map shows dependency levels and all nodes, including unclaimed tasks. A
separate scrollable child pool avoids shrinking the graph as identities grow.
Icon filters, waiting reasons, dependency navigation and actual Attempt Session
links preserve the existing window and conversation behavior. Graph wake JSON
is folded into an expandable original handoff, keeping result text prominent.

Verification: final typecheck/build, **274/274 Node tests with zero skips**, and
the complete desktop/mobile browser suite passed. Eleven new real-native offline
graph cases cover the control CLI, atomic claims, usage, Session reuse, review
gates, resource/parallel limits, returned-task handover, pause, interruption and
explicit uncertain-delivery recovery. A fresh independent cross-feature audit
APPROVE and two bounded final-delta reviews APPROVE preceded completion. The
final browser suite was repeated after the handoff-rendering fix and passed.
No real model planning/obedience or general efficiency improvement is claimed.

Logs: `/tmp/echidna-task-graph-full-node.log`,
`/tmp/echidna-task-graph-final-browser.log`; final screenshots:
`/tmp/echidna-task-graph-final-screenshots/`.

The existing workbench at `127.0.0.1:60925` was updated from the verified isolated
build, preserving its native binary. Data comparison covered **33,279 protected
entries** and retained **13 database business projections, all original history
prefixes and 48 queued messages**. Only the previously connected Chat was restored; its
history appended only `session.resumed`. The commander and children stayed
disconnected. Read-only graph CLI and current commander-guide checks passed on
the existing data at mission revision 1299. The last client-only handoff update
was installed atomically without a second process restart and served bytes were
verified. Evidence and rollback copies are under
`/tmp/echidna-task-graph-delivery-bjyx1m5w/` and
`/tmp/echidna-task-graph-backup-x1oolhgc/`.

Lean review: reuse the current coordinator, queue, report, configuration and
renderer owners. No extra task database, generic workflow layer, idle polling,
lease-expiry takeover, automatic execution retry or memory replacement. Added
guards address observed duplicate claims, unclaimed wake loops, unknown delivery
deadlock, report-before-turn-end concurrency and historical Session navigation.
Returned work can rejoin the pool while its former owner is busy elsewhere;
the actual old turn must have ended before that re-publication.

## 2026-12-02 — Integrated Task Map visualization

The existing Task Map now presents readable task cards in dependency lanes,
alongside main Session, report and memory shapes. Selecting a task highlights
its upstream/downstream path and owning or eligible children; selecting a child
highlights its tasks. Search, next-match navigation, active-work focus, selection
focus and explicit overview fit keep large graphs usable. Live refreshes retain
the camera, dragged positions and pool scroll. The task inspector links both
dependency directions, actual Attempt conversations and reports, and displays
recorded publication/claim/report/acceptance stages. Returned tasks do not carry
old Attempt stages forward. See [the interface guide](task-graph.md#interface).

Verification: final typecheck/build and the complete isolated desktop/mobile
browser suite passed. Focused checks cover 100 tasks/50 reports, a 12-child
pool, path and owner links, search/focus, returned-task stages, historical
conversation/report navigation, refresh retention and reduced motion. The
independent visualization audit and final narrow re-review both APPROVE. Test
log: `/tmp/echidna-map-visual-final-browser.log`; screenshots:
`/tmp/echidna-map-visual-final-screenshots/`. These are offline presentation and
integration checks, not new real-model execution evidence.

The verified frontend assets were installed at `127.0.0.1:60925` without a
server restart. The served JavaScript/CSS match the tested build; emitted server
code is byte-identical. A read-only browser smoke rendered the existing
100-task mission and 10-child pool at readable scale, with zero page errors
or state-changing requests. Before/after state, mission and sidebar snapshots
match exactly: mission revision 1299, 48 queued messages, 68 Chat requests and
all command workers disconnected. Evidence and prior asset backups:
`/tmp/echidna-map-visual-delivery-_kpy5kql/`.

Lean review: this visualization uses the existing graph projection and window
owners, with no backend, protocol, dependency or model-request changes. Status
counts and stages come from recorded facts; no estimated progress, duplicate
task state, retry or hidden recovery path was added. Dense views stay readable
through presentation-only camera behavior rather than hiding task nodes.

## 2026-12-02 — GPT-6.1 Sol real graph acceptance

An isolated Codex subscription task completed four model-planned pooled nodes
using two reusable children, each with two claims in its original Session.
Main high / implementer medium / verifier high all used `gpt-6.1-sol`, confirmed
by 143 captured requests and applied configuration. The independent audit
correlated 31 Agent control operations with native model Tool execution,
verified acceptance-before-claim dependency ordering and all nine report
artifact hashes. The functional oracle passed 70/70; independently rerunning
the model-authored suite passed 20/20. The model's 119 extra checks remain a
separate evidence set. The mission is completed and all workers idle.

One Provider `server_is_overloaded` failure required explicit `/resume` and
same-task continuation. That recovery intervention is retained, not reported
as an uninterrupted run. No task-level operation was performed for the models.
The existing workbench remains at revision 1299 with all 48 queued messages
unchanged. Task and artifacts:
`/Users/f0und/2026/echidna-graph-live-20261202-cFTwFF/`; provenance report:
`evidence/independent-provenance-audit.json`. External oracle and final check:
`/tmp/echidna-gpt61sol-oracle-preliminary.json`,
`/tmp/echidna-gpt61sol-final-acceptance.json`. See the
[live acceptance limits](task-graph.md#gpt-61-sol-live-acceptance).
