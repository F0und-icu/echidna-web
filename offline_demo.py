"""A temporary writing project and a deterministic loopback Responses provider."""

import itertools
import json
import subprocess
import tempfile
import threading
from contextlib import ExitStack
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


NOTES = "The team finished the first draft. The next review is on Friday."
CORE = "# Field notes\n\n## Project decisions\n- Keep summaries concise.\n- Review the draft on Friday.\n"
_CANDIDATES = "TASK_CONTEXT_CANDIDATES_V1\n"

_AGENT = """schema_version = 1
id = "field-notes-editor"
name = "Field notes editor"

[instructions]
persona_file = "persona.md"
work_file = "work.md"
method_files = []

[context]
personal = "none"
project = "none"
memory = "project"

[tools]
read_file = "direct"
"""

_CONFIG = """schema_version = 1
active_agent_profile = "default"
agent_definition = "./writer"

[providers.primary]
binding = "http_sse"
wire_api = "responses"
base_url = "http://127.0.0.1:{port}/v1"
model = "fixture-text"
api_key = "local-offline-demo"
capability_mapping = "fixture"
generation = 1

[capability_mappings.fixture]
version = 1
text_input = true
image_input = false
streaming = true
tool_call = true
structured_output = true
incremental_input = false
usage_reporting = true
context_window = 272000

[agent_profiles.default]
primary = "primary"
vision_mode = "disabled"
generation = 1
"""


def _events(wire, number):
    items = wire["input"]
    if not wire.get("tools"):
        # The selector asks for references to the actual candidate records.
        payloads = [part["text"][len(_CANDIDATES):]
                    for item in items for part in item.get("content", [])
                    if part.get("text", "").startswith(_CANDIDATES)]
        if len(payloads) != 1:
            raise ValueError("Expected one Echidna task selection candidate list.")
        candidates = json.loads(payloads[0])
        tasks = candidates["tasks"]
        focus = ({"kind": "existing", "task_ref": tasks[0]["ref"]} if tasks else
                 {"kind": "new_from_input", "input_ref": candidates["input"]["ref"]})
        decision = {"relation": "continue" if tasks else "new", "focus": focus,
                    "related_task_refs": [], "required_context_refs": [c["ref"] for c in candidates["context"]],
                    "unresolved_references": []}
        output = {"type": "response.output_text.delta", "delta": json.dumps(decision)}
        counts = (560, 320, 48)
    else:
        latest = next(item for item in reversed(items)
                      if item.get("type") == "function_call_output" or item.get("role") == "user")
        if latest.get("type") == "function_call_output":
            answer = (NOTES if NOTES in latest["output"] else
                      "The offline demo received the file result. The original sample notes are unavailable.")
            output = {"type": "response.output_text.delta", "delta": answer}
            counts = (1420, 1110, 24)
        else:
            output = {"type": "response.output_item.done", "item": {
                "type": "function_call", "call_id": f"demo-read-{number}", "name": "read_file",
                "arguments": json.dumps({"path": "field-notes.md"})
            }}
            counts = (1240, 820, 18)
    total_input, cached, total_output = counts
    completed = {"type": "response.completed", "response": {
        "id": f"demo-response-{number}",
        "usage": {"input_tokens": total_input, "input_tokens_details": {"cached_tokens": cached},
                  "output_tokens": total_output}
    }}
    return output, completed


class _Provider(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass  # The workspace already displays the captured requests.

    def do_POST(self):
        if self.path != "/v1/responses":
            self.send_error(404, "Unknown offline demo route.")
            return
        try:
            body = self.rfile.read(int(self.headers["Content-Length"]))
            events = _events(json.loads(body), next(self.server.request_numbers))
        except (KeyError, TypeError, ValueError, StopIteration) as exc:
            self.send_error(400, f"Unsupported offline demo request: {exc}")
            return
        data = "".join(f"data: {json.dumps(event)}\n\n" for event in events).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


class Demo:
    """Own the temporary project and its provider for one web server lifetime."""

    label = "Offline demo"

    def __init__(self, binary):
        self.binary = binary

    def __enter__(self):
        with ExitStack() as stack:
            root = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="echidna-web-demo-")))
            self.project = root / "Field notes"
            self.project.mkdir()
            subprocess.run([self.binary, "init"], cwd=self.project, check=True, stdout=subprocess.DEVNULL)
            (self.project / "field-notes.md").write_text(NOTES + "\n", encoding="utf-8")
            memory = self.project / ".echidna/memory"
            memory.mkdir(exist_ok=True)
            (memory / "core.md").write_text(CORE, encoding="utf-8")
            agent = root / "writer"
            agent.mkdir()
            (agent / "agent.toml").write_text(_AGENT, encoding="utf-8")
            (agent / "persona.md").write_text("You are a concise field notes editor.\n", encoding="utf-8")
            (agent / "work.md").write_text("Read the field notes and summarize the draft and review date.\n", encoding="utf-8")
            server = stack.enter_context(ThreadingHTTPServer(("127.0.0.1", 0), _Provider))
            server.request_numbers = itertools.count(1)
            self.config = root / "provider.toml"
            self.config.write_text(_CONFIG.format(port=server.server_port), encoding="utf-8")
            worker = threading.Thread(target=server.serve_forever, name="echidna-demo-provider", daemon=True)
            worker.start()
            stack.callback(worker.join)
            stack.callback(server.shutdown)
            self._cleanup = stack.pop_all()
        return self

    def __exit__(self, *_):
        self._cleanup.close()
