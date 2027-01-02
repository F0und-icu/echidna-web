# Command workspace reference

For other operations read command-context.json in your execution project.
Pass its exact argv to run_command with one of the following suffixes.

- `help` gives the full control reference on demand.
- `graph --mission ID` reads the next page of changes for the commander. Use `--full` for the complete graph or `--after N` to replay a page.
- `handoff --id REPORT` returns reviewed artifact paths, conclusions and constraints.
- `inspect --summary --worker ID --session ID` shows usage and process
  observations. Omit --summary only when you need the full conversation.
- `command --file ABSOLUTE_PATH` sends a JSON action with a unique
  operation_id. An operation ID identifies exactly one command. Use the
  same ID only to retrieve its original outcome.
