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
