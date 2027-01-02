# Shared task graph

The main Session plans and reviews. A small pool of persistent child Sessions
claims ready nodes from the existing Command Map store.

```mermaid
flowchart LR
    User[User objective] --> Main[Main Session\nPlan · configure · review]
    Main --> A[Inspect inputs]
    A --> B[Implement]
    A --> C[Independent analysis]
    B --> D[Verify integration]
    C --> D
    D --> Done[Accepted deliverable]
    Pool((Reusable child pool)) -. claim ready node .-> B
    Pool -. claim ready node .-> C
    B -. report .-> Main
    C -. report .-> Main
    Main -. accept and unlock .-> D
```

## One state owner

`MissionStore` already persists tasks, dependencies, attempts, reports, inbox
messages and command outcomes in one SQLite state. Pooled tasks extend those
records. The graph API and visual map are projections of that state, not a
second queue, file, database or native runtime. Each native Session still has
one AgentLoop. No additional dependency or distributed scheduler is required.

`WorkItem.worker` is null until a pooled node is claimed. `eligibleWorkers`
records the children the main Session considers suitable. Existing fixed-worker
tasks keep their original dispatch behavior. Claim ownership and actual model,
configuration, usage and report references belong to the existing Attempt.

## Main Session procedure

1. Plan substantial nodes with concrete deliverables and checkable criteria.
2. Design the required children's personas and methods, then choose their
   available models and supported reasoning effort. Reuse suitable identities
   and their Sessions and scoped memory.
3. Create nodes in dependency order with `task.create`, supplying `workers`
   instead of `worker` for pooled tasks. Dependencies use returned task IDs.
   Declare exclusive writable resources; read-only inputs need no writer lock.
4. Publish a prepared batch with `task.publish {items:[...]}`. End the turn.
5. On a review notice, inspect the cited evidence and call `report_review` to
   accept or return each report. Acceptance
   automatically makes published dependent nodes eligible for another wake.
6. If a review returns `next`, compare the finding with the goal in this turn.
   Advance from the evidence, publish an existing draft, explain why a branch
   stops, or finish when the evidence covers the goal.
7. Explicitly republish returned/failed work after correction or inspection.
   Finish the mission only with the existing accepted-report criterion mappings.

The user's main model and effort remain independent and user-owned. The main
Session retains responsibility for child configuration and source instructions.

## Planning when a result can change the route

Publish routine work immediately. For a question that changes the next action,
set `task.create.question`. Specify a reproducible comparison, the evidence
path, possible actions and the stopping point. Start with one or two independent
questions alongside work that both routes need. Reuse completed checks. If
results conflict, compare the same version under one independent control.
Record what remains unknown when the evidence cannot distinguish the options.

For an exploration, prefix the report summary with `[supported]`, `[excluded]`
or `[inconclusive]`. A diagnostic criterion may be met by ruling something out.
The prefix is for display. Unperformed or failed checks still use `not_run` or
`failed`. Only the commander can judge whether the observations warrant a route.

### Grow the graph after a check

For example, an import comparison can show that the original rows arrived
intact. The commander can use that accepted result to investigate the filter.
This control CLI example uses placeholder IDs.

```json
{
  "action": "task.advance",
  "operation_id": "follow-import-1",
  "mission": "missing-rows",
  "reports": ["accepted-import-report"],
  "reason": "The import preserved every ID. Compare the visible rows before and after the owner filter.",
  "tasks": [{
    "workers": ["reader"],
    "title": "Check the owner filter",
    "question": "Does the filter drop rows with no owner?",
    "objective": "Compare the two ID sets on the same read-only sample. Record which rows disappear.",
    "inputs": ["/project/sample.csv"],
    "resources": [],
    "acceptance": ["The missing IDs and their owner values were checked"]
  }]
}
```

The host derives direct dependencies from current accepted reports in this
mission. It commits the reason and all new tasks together. Each child uses
the usual configuration, capacity, resource and claim checks. Supply several
tasks to test alternatives in parallel or several reports to merge findings.
Repeat with the next accepted evidence. The commander chooses the next test
and can finish immediately if the original goal is already verified.

For a terminal finding, replace `tasks` with `"stop":"excluded"`, `"resolved"`
or `"blocked"` and give a reason. A negative diagnosis that informs another
test stays in the chain when used as its parent. Reserve an explicit exclusion
for a side branch. Resolve a blocker before finishing. Each unanswered
exploration needs a continuation, a stop, or a direct final citation.

An accepted leaf, including a routine result, has `needsPlan` in the graph.
The review response invites a decision immediately. Unanswered findings share
one queued reminder behind user input and reviews. Publishing downstream work,
stopping the branch or finishing the mission withdraws its pending reminder.
Holding or cancelling the last published route reopens the decision. Sent or
uncertain deliveries stay recorded. No timer polls the model, and pausing the
mission suspends delivery. A visible pending decision can still need attention
if the commander ends its turn without acting on the reminder.

### Reconsider the problem

The original mission goal, optional `limits` and formal criteria stay in
the workbench context across turns. A claim also returns them in
`missionContract`. A worker may disagree with the proposed explanation and
report a competing interpretation within its assignment. The commander can
keep the graph, use existing results, or test a completely different idea.

For example, the missing rows might be repeated exports of the same record.
Use `task_advance` with these arguments to check identity independently.

```json
{
  "mission": "missing-rows",
  "reframe": true,
  "reports": [],
  "reason": "Compare unique IDs before assuming that the importer lost records.",
  "tasks": [{
    "workers": ["reader"],
    "title": "Reconcile unique IDs",
    "objective": "Compare all rows with the distinct IDs in the read-only sample.",
    "context_mode": "independent",
    "subjects": ["export.id"],
    "inputs": ["/project/sample.csv"],
    "resources": [],
    "acceptance": ["Counts and duplicate IDs recorded"]
  }]
}
```

The coordinator records an independent root. Optional report IDs must be
current accepted reports from this mission and explain the decision only.
Old work remains visible. Resolve unfinished and blocked work explicitly.
To retire an accepted explanation, call `task_advance` with its `mission`,
`reports`, a `reason` and `stop` set to `excluded`, `resolved` or `blocked`.
Omit `tasks` and `reframe` for that decision. Native clients that populate
every field can use `tasks: null` and `reframe: false` for closure, or
`stop: null` for publication. A blocked finding still prevents mission completion.
Verification still requires a mapping for every original criterion.
Only final citations and their dependencies belong on the completed path.

### Choose what the worker should see

The commander sets `context_mode` on each task. Use a neutral brief for a
fresh interpretation. The task's objective, named inputs, permissions and
formal criteria still apply. `reframe` changes the dependencies. The optional
`task_selection` switch controls a separate selection request.

| Mode | Materials supplied by the workbench |
| --- | --- |
| `shared` | Related work in this mission and named project references. This is the default. |
| `evidence_only` | A fresh Session with cited originals. Only original IDs can be requested. |
| `independent` | A fresh Session with the current contract and assignment. Leave references empty. |
| `synthesis` | Related findings, including competing claims and applicable conditions. |

The two fresh modes exclude ambient memory, prior Session history and
previous decision text. They keep their own continuations. These are context
choices, not filesystem sandboxes. A live terminal stays in its original
Session. Use another eligible worker when a new Session is needed.

The commander's `knowledge_search` takes `mission` and a short `query`.
Give a task up to six reviewed project IDs in `knowledge_refs`. Check each
version and condition. Synthesis reserves room for counterclaims within
the same six cards. Narrow an oversized comparison or use cited originals
if a contrary hypothesis is private to a different mission. Matching a
name or path alone never imports another mission's findings.

Use `condition` to record applicability. A claim with a cited original can
link to a current reviewed entry in this mission via `relation`, for example
`{"kind":"refutes","target":"K-…"}`. A refutation keeps both accounts.
`supports` links corroborating evidence. Only a fact for the same subject
and version can mark an entry obsolete with `invalidates`. Alternatively,
use `supersedes` for a revision of the same kind, subject and version.
The review rechecks the target before changing retrieval. Historical
reports and sources remain inspectable.

### Share a finding with other tasks

Declare common `subjects` on tasks. A worker may include this optional field
in a normal `report_submit` alongside the checks and files.

```json
{
  "knowledge": [{
    "kind": "observation",
    "subject": "export.id",
    "version": "2.0",
    "statement": "The sample contains two rows for the same ID.",
    "criterion": "Counts and duplicate IDs recorded"
  }]
}
```

Use the check's exact criterion. A fact must cite a retained artifact
through its check. The commander reviews the proposed findings and evidence
together. Only reviewed, cited sources and their supported conclusions
enter automatic retrieval, alongside published task questions.
Check the version and open the cited `knowledge:E-…` with `context_read`
when the source matters. Read grants last for one input, including tool
continuations. Input links use the original report, path and hash even if
another report cites identical bytes. Search matches do not change task
dependencies.

Only the commander or operator can confirm a sourced lesson for a worker.
The inspector shows who confirmed it and which identity received it.
Historical lessons without an author remain visible as unverified and
stay outside automatic retrieval.

### Publish an existing draft

Keep conditional work in drafts or create it when needed. List every question
that affects it as a direct dependency. Both pooled `task.publish` and assigned
`task.dispatch` require one decision covering exactly those accepted reports.
The example below uses placeholder IDs.

```json
{
  "action": "task.publish",
  "operation_id": "choose-filter",
  "items": ["filter-repair"],
  "decision": {
    "reports": ["source-check", "filter-reproduction"],
    "reason": "The input rows are intact. Only the filter loses the empty owner."
  }
}
```

The host validates the entire batch and records the decision and publication
together. An ordinary dependency can still be pending at publication. Wake and
claim both check readiness. A new finding can hold queued nodes via `task.block`.
If the contract changes, settle any execution, cancel the superseded work and
replace affected drafts. Cancellation never satisfies a dependency.

List a direct dependency's canonical artifact path as an individual read-only
input to bind the check to that report and hash. A writer declares the path
or its directory as a resource instead. When multiple accepted dependencies
supplied the same path, the most recently submitted report supplies its hash.
Review checks that version against the actual file.

At `mission.finish`, each referenced path needs an accepted report for the
current file. Recheck every accepted task that consumed a superseded version.
List the old check and the current producer as direct dependencies and the
canonical path as a read-only input. Cite the producer and all the rechecks.
The original download still serves the submitted snapshot.

## Continue a blocked attempt

Include applicable user constraints, read-only inputs, outputs and scratch
paths in each assignment. Keep control requests beside `command-context.json`
in the execution Project. Encode multiline text with a JSON serializer.

While work can continue, a child uses `worker.send` for counterevidence that
affects active or queued work or needs an immediate decision. Routine results
go directly to review via `report_submit`. When a decision blocks all further
work, the child saves progress and uses only `task.block` with the item and a
reason containing one question and its evidence location. It ends the turn
in plain text. The host combines the question and missing-report notice.
In `awaiting_report`, the same Session
and exclusive resources stay reserved while the execution slot becomes free.

Reply with `worker.send` including `worker`, `attempt` and `text`. The host
checks the Session, attempt, turn boundary, active work and reserved wakes.
It resumes eligible replies before new work. Control and operator inputs keep
priority. A stale queued reply is withdrawn with a recorded reason. Unconfirmed
delivery requires inspection. Explicit mission resume can reopen a waiting
Session for a reply that was never sent.

When a task has a specific deadline for its first result, supply a positive
integer `checkpoint_seconds` up to 2147483 on creation. A single reminder is
eligible if no work tool result has been recorded by that point. A claim alone
does not count. Observed results survive blocked turns and continuations.
Activity and results are visible without periodic model calls.
Silence cannot fail a task, cancel a running tool or trigger a replay.

## Child procedure

```mermaid
sequenceDiagram
    participant Host as Coordinator
    participant Child as Child Session
    participant Store as MissionStore
    participant Main as Main Session
    Host->>Child: Work available with a unique wake ID
    Child->>Host: task_claim() with the driver-bound wake
    Host->>Store: Commit owner, wake outcome, attempt and configuration
    Host-->>Child: claimed + task + attempt, or no claim
    Child->>Child: Execute and verify one node
    Child->>Host: report_submit
    Child->>Host: End turn
    Host->>Main: Settled reports, checks and evidence references
    Main->>Host: report_review after verification
    Host->>Store: Accept and unlock dependents
```

Use matching Web and native versions with `chat --command-map-port` support.
Web supplies the loopback port only to Command Map JSONL drivers. Each child
gets `task_claim` and `report_submit`. The commander gets `report_review`.
The native tools bind the acting identity, Session and operation ID. The
existing control CLI remains available for planning and inspection.

Use `task_claim` with `{}` as the first tool call. The native driver binds
the ID from the current wake, so a reused Session cannot copy an older ID.
The host resolves the reserved node and checks the active turn, worker,
dependencies, exclusive resources and parallelism. The child starts work only
on `claimed:true`. A refused claim ends the turn without polling. A new attempt
after a return receives the prior correction. After checking the work, submit
the report with its exact attempt ID as a standalone tool call. Success
closes that turn at the recorded receipt and paired result. A failed
submission remains visible for correction.

The completed child boundary queues a notice with criteria, check results,
limitations, Session and cited artifact paths and hashes. The count includes
all attachments. Use the graph to inspect additional attachments. The host
combines adjacent notices while delivery is pending. Reports that clear more
dependencies come first, followed by those enabling route choices. Each
retains its own review. An earlier decision
retires only the matching pending report. Sent and uncertain deliveries,
agent messages and user inputs retain their original records. Each decision
requires a review. Acceptance rechecks every result and all artifact bytes
before releasing dependent work. A return requires explicit republication.

## Failure and recovery

- Exact operation IDs retain the existing idempotence and unknown-outcome rules.
  Concurrent children cannot claim the same node.
- A wake that completes without a claim, stops or disconnects produces a visible
  blocker. It must not generate an endless sequence of model requests.
- Unknown execution remains unknown. Inspect actual effects and explicitly
  resolve it before another attempt; native recovery remains explicit.
- For an unknown graph-wake delivery without a claim, the main Session uses
  `message.resolve {message,reason}` after inspecting the settled child. The
  original unknown delivery and inspection reason are retained. A separate
  explicit publication is still required; ordinary messages and claimed
  executions cannot use this path. Cancelling an unsent graph wake blocks its
  node instead of immediately generating another wake.
- Pause prevents new claims and wakes while allowing already running work to
  finish. Restart begins paused and does not replay unconfirmed work.
- Existing report checks, retained artifact hashes, Session ownership and
  process-release guards continue to apply to pooled workers.

## Interface

**Path** groups ideas by dependency depth. Each step links back to its task
and shows the route decision and accepted finding when available. On completion,
the graph traces each criterion from the reports in `mission.finish.verification`
through their actual prerequisites. `graph --mission ID --full` exposes these as
`paths` with the directly cited `ends` and the full set of `items`. Filtering a
criterion keeps other branches accessible. Independent tasks stay parallel,
including in older missions whose only recorded links are final citations.

The map marks exploration findings and pending decisions. Choose a diamond
link to see the reason and navigate to the supporting reports. The task view
shows the last tool receipt, checkpoint and declared input versions when
available. Adding a branch preserves the current camera and selection.

The existing Task Map is the graph workspace: readable task cards sit in
dependency-depth lanes beside the main Session, report and memory shapes. Each
card shows state, ownership, readiness or a concrete waiting reason, and report
check counts. The header counts accepted nodes; its status track represents
actual task counts, not estimated completion percentages.

Select a card to highlight its upstream and downstream paths and the eligible
or owning children in the persistent Session pool. Select a child to highlight
its owned and eligible tasks. The task inspector shows publication, assignment
or claim, report and acceptance stages; requeued work does not present an old
Attempt as current progress. **Depends on** and **Unlocks next** navigate the
graph. **View conversation** opens the actual Attempt Session, including
historical attempts; report shortcuts open that Session's results.

Search by task title, objective, ID or owner, then use **Next** or Enter to
visit matches. **Active** selects and centers the current running, review or
ready task; **Selection** locates the selected node. Large graphs initially
keep cards readable. **Fit overview** explicitly shows the whole graph, with
a minimap on wider canvases. Icon buttons highlight status without hiding
dependencies. Camera, dragged positions and the Session pool's scroll position
survive live refreshes. Existing movable/resizable conversation, configuration
and results windows remain available.

The current operating guide teaches the graph protocol to retained identities
without replacing their personalized source files or memory. New identities
also receive updated commander/worker templates. `help` is the current command
reference; `graph --mission ID` pages new commander events. The CLI remembers
its delivered cursor per mission. An explicit `--after N` leaves that cursor
alone. Use `--full` for a snapshot, including work from before event tracking.

## Original graph verification and limits

The final isolated build passed TypeScript checks, all **274 Node tests** with
zero skips/failures, and the complete desktop/mobile browser suite. Eleven
graph cases use the actual native CLI with a local deterministic Provider:
graph reads, claim/report tools, concurrent claims and operation replay,
dependency release, Session reuse, usage attribution, resource exclusion,
pause/crash recovery, unknown-wake resolution, concurrent-slot accounting and
returned work taken by another available child. These establish the protocol
and runtime behavior, not a real model's planning quality or a measured speedup.

Browser checks cover unclaimed nodes, dependency depth independent of snapshot
order, live readiness, historical Attempt conversations, Markdown, window
behavior and mobile bounds. A synthetic 12-member pool retains the same map fit
scale as the two-member pool. Synthetic presentation data is separate from the
native execution fixtures.

The visualization regressions also cover a synthetic 100-task/50-report graph
at readable scale, upstream/downstream and Session-pool links, search and focus,
returned-task stages, camera and pool-scroll retention, narrow layouts and
reduced motion. These projection checks issue no state-changing requests.

A fresh bounded independent cross-feature audit approved the implementation;
a second narrow review approved the returned-task scheduling correction.
The implementation review removed no existing native integrity safeguards.
The added checks each have a concrete owner: serial commands and SQLite protect
claim uniqueness; wake reservations prevent duplicate model wake-ups; a native
turn boundary retains the concurrent slot after report submission; explicit
inspection resolves unknown delivery without rewriting it as success. The
graph remains a current projection of the existing state. There is no new
database, dependency, expiry timer, automatic task retry or native runtime change.

## GPT-6.1 Sol live acceptance

On 2026-12-02, the configured Codex subscription ran an isolated real software
task: build and independently verify a standard-library Python task-graph CLI.
The main Session designed two children, configured them, published four pooled
nodes, reviewed their evidence and completed the mission. Both children claimed
two nodes using their original Sessions. Prerequisite acceptance events preceded
dependent claims, and all four reports were accepted. All 143 captured requests
identified `gpt-6.1-sol`; applied effort was high for the main and verifier and
medium for the implementer.

Independent provenance review correlated 31 Agent control operations with
Provider-returned Tool arguments and recorded native execution. A separate
70-case functional oracle passed; the final CLI hash was unchanged, and an
independent rerun of its authored unittest suite passed all 20 test methods.
The model verifier's additional 119 direct checks are reported separately.
Nine submitted artifact hashes and byte counts matched their retained reports.

This was not uninterrupted autonomy: one `server_is_overloaded` stop required
an explicit operator `/resume` followed by a same-task continuation. No task was
manually claimed, reported or reviewed, and completed work was not replayed.
The existing user's workspace and its 48 queued messages were unchanged.
This single macOS run establishes the observed workflow, not a throughput,
cost-efficiency, universal reliability or cross-platform guarantee.
