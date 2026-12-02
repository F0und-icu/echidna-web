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
5. On a report event, inspect evidence and accept or return the report. Acceptance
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
    Host->>Child: Work available (ordinary host input)
    Child->>Host: graph --mission ID
    Child->>Host: task.claim
    Host->>Store: Validate and persist one claim atomically
    Host-->>Child: claimed + task + attempt, or no claim
    Child->>Child: Execute and verify one node
    Child->>Host: report.submit
    Child->>Host: End turn
    Host->>Main: Report ready for review
    Main->>Host: report.review
    Host->>Store: Accept and unlock dependents
```

A wake is an opportunity to claim, not permission to execute an arbitrary node.
The host reserves one candidate per wake to avoid waking several models for the
same node; the child claims that candidate after reading the graph. Reservation
is not execution or acceptance. The child must receive `claimed:true`. A no-work response ends the turn without
polling. One wake permits one claim; report submission is followed by the native
completed-turn boundary. Dependencies require acceptance, not merely a report.
The host uses event-driven wakes and existing inbox delivery rather than idle
model calls. It coalesces pending wakes and respects dependency, resource and
parallelism constraints. No timeout automatically steals a claim.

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

## Verification and limits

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
