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
6. Explicitly republish returned/failed work after correction or inspection.
   Finish the mission only with the existing accepted-report criterion mappings.

The user's main model and effort remain independent and user-owned. The main
Session retains responsibility for child configuration and source instructions.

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
combines adjacent notices while delivery is pending. An earlier decision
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
reference; `graph --mission ID` is a compact current view.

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
