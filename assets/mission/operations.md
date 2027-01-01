# Coordinate a Session

Use the advertised native tools directly. A graph wake needs task_claim
first. When ready, submit the checked result with report_submit alone.
The commander reviews evidence with report_review, publishes dependent
work with task_advance and closes a verified mission with mission_finish.
For later independent work use task_advance with reframe=true and reports=[].
Explicit assignments and continuations already carry an attempt ID.
The commander may request one extra history selection with task_selection
on a task or worker.send. Leave it off for self-contained work.

Use task_block for a temporary hold. The commander can record a terminal boundary
with task_resolve (outcome="blocked", reason and reopen_condition), cancel a queued
coordination message with message_cancel, or release an idle child with worker_close.

For other operations read command-context.json in your execution project.
Pass its exact argv to run_command with one of the following suffixes.

- `help` gives the full control reference on demand.
- `graph --mission ID` shows current work and dependencies.
- `inspect --summary --worker ID --session ID` shows usage and process
  observations. Omit --summary only when you need the full conversation.
- `command --file ABSOLUTE_PATH` sends a JSON action with a unique
  operation_id. An operation ID identifies exactly one command. Use the
  same ID only to retrieve its original outcome.
