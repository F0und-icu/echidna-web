import asyncio
import json
import os
import shutil
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from archive import Archive
from memory import Memory
import offline_demo
from offline_demo import Demo, NOTES
from runtime import Runtime


class RuntimeTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        tmp = self.enterContext(tempfile.TemporaryDirectory())
        self.root = Path(tmp)
        self.archive = Archive(self.root / "view.sqlite")
        self.addCleanup(self.archive.close)
        self.notice = asyncio.Event()

    async def wait_for(self, predicate):
        async with asyncio.timeout(25):
            while not predicate():
                self.notice.clear()
                await self.notice.wait()

    def runtime(self, binary, project, config):
        runtime = Runtime(binary, project, config, self.archive, self.notice.set)
        self.addAsyncCleanup(runtime.close)
        return runtime

    async def test_real_cli_capture_multiline_and_resumed_export(self):
        binary = os.environ.get("ECHIDNA_BIN") or shutil.which("echidna")
        if not binary:
            self.skipTest("Set ECHIDNA_BIN to a JSONL-capable Echidna executable.")
        demo = self.enterContext(Demo(binary))
        runtime = self.runtime(binary, demo.project, demo.config)
        await runtime.discover()
        self.assertFalse(runtime.state()["connected"])
        await runtime.switch(None)
        self.assertTrue(runtime.ready)
        self.assertEqual((runtime.agent_id, runtime.effective_scope), ("field-notes-editor", "project"))
        id = runtime.session
        with self.assertRaises(ValueError):
            await runtime.send("Notes\n/end\n/exit")
        text = "Please summarize.\r\nUse the field notes.\n/exit"
        await runtime.send(text)
        with self.assertRaisesRegex(RuntimeError, "processing"):
            await runtime.switch(None)
        await self.wait_for(lambda: runtime.ready)
        state = runtime.state()
        self.assertEqual([m["text"] for m in state["messages"] if m["role"] == "assistant"], [NOTES])
        self.assertEqual([m["state"] for m in state["messages"] if m["role"] == "tool"], ["started", "succeeded"])
        self.assertEqual([(m["name"], m["stage"]) for m in state["messages"] if m["role"] == "tool"],
                         [("read_file", "started"), ("read_file", "recorded")])
        self.assertEqual(len(state["requests"]), 3)
        for req in state["requests"]:
            detail = self.archive.request(id, req["id"])
            self.assertEqual(detail["method"], "POST")
            self.assertEqual(json.loads(detail["body"])["model"], "fixture-text")
            self.assertNotIn("authorization", detail["headers"])
        self.assertEqual([u["request_id"] for u in state["usage"]], [None] * 3)
        with self.assertRaises(ValueError):
            await runtime.switch("unknown-session-id")
        self.assertTrue(runtime.ready)
        await runtime.switch(None)
        self.assertNotEqual(id, runtime.session)
        self.assertFalse(runtime.state()["requests"])
        await runtime.switch(id)
        await runtime.discover()
        state = runtime.state()
        self.assertEqual(len(state["sessions"]), 2)
        user = next(m for m in state["messages"] if m["role"] == "user")
        self.assertEqual(user["text"], text.replace("\r\n", "\n"))
        self.assertIsNone(user["time"])
        self.assertEqual(state["requests"][-1]["id"], req["id"])
        await runtime.send("/exit")
        await self.wait_for(lambda: not runtime.active)
        self.assertFalse(runtime.ready)
        self.assertFalse(runtime.state()["connected"])

    def fake(self, body):
        binary = self.root / "fixture-cli"
        binary.write_text(f"#!{sys.executable}\n" + body)
        binary.chmod(0o700)
        config = self.root / "config.toml"
        config.write_text('active_agent_profile = "one"\n[agent_profiles.one]\nprimary = "p"\n'
                          '[providers.p]\nchatgpt_subscription = {}\n')
        return self.runtime(binary, self.root, config)

    async def test_paste_refusal_never_submits_body_and_pinned_sample_has_no_raw_body(self):
        runtime = self.fake('''
import json, sys
from pathlib import Path
def emit(type, **values):
 print(json.dumps(dict(v=1, type=type, **values)), flush=True)
emit("session", session_id="fixture", disposition="started")
emit("input", mode="task")
for line in sys.stdin:
 line = line.rstrip("\\n")
 with Path("received").open("a") as f: print(line, file=f)
 if line=="/agent":
  emit("message",text=json.dumps(dict(session_id="fixture", agent_id="writer", memory="project")))
 elif line=="/paste":
  emit("message", text="Paste is unavailable during recovery.")
 elif line=="fixture":
  emit("sample", role="primary", request_id=3, state="started")
  emit("assistant_delta", text="Before the tool")
  emit("sample", role="primary", request_id=3, state="completed")
  emit("sample", role="primary", request_id=4, state="started")
  emit("assistant_delta", text="X"*100000)
  emit("sample", role="primary", request_id=4, state="rejected")
  emit("turn", state="stopped")
 emit("input",mode="task")
''')
        await runtime.switch(None)
        with self.assertRaisesRegex(RuntimeError, "paste mode"):
            await runtime.send("first\n/exit")
        self.assertEqual((self.root / "received").read_text().splitlines(), ["/agent", "/paste"])
        await runtime.send("fixture")
        await self.wait_for(lambda: runtime.ready)
        state = runtime.state()
        self.assertEqual(len(state["requests"]), 2)
        row = self.archive.request("fixture", state["requests"][1]["id"])
        self.assertEqual(row["state"], "rejected")
        self.assertIsNone(row["body"])
        previous, draft = [m for m in state["messages"] if m["role"] == "assistant"]
        self.assertEqual(previous["state"], "sample completed")
        self.assertEqual((len(draft["text"]), draft["state"]), (100000, "rejected"))

    async def test_startup_failure_reports_cli_diagnostic(self):
        runtime = self.fake('import sys\nprint("Incompatible CLI format",file=sys.stderr)\nsys.exit(7)\n')
        with self.assertRaisesRegex(RuntimeError, "Incompatible CLI format"):
            await runtime.switch(None)
        self.assertFalse(runtime.ready)
        self.assertFalse(runtime.active)
        self.assertTrue(any("status 7" in m["text"] for m in runtime.state()["messages"]))

    async def test_real_capacity_limited_resume_keeps_commands_available(self):
        binary = os.environ.get("ECHIDNA_BIN") or shutil.which("echidna")
        if not binary:
            self.skipTest("Set ECHIDNA_BIN to a JSONL-capable Echidna executable.")
        demo = self.enterContext(Demo(binary))
        runtime = self.runtime(binary, demo.project, demo.config)
        config = demo.config.read_text()
        await runtime.switch(None)
        session = runtime.session
        await runtime.send("Read the field notes. " + "draft " * 2500)
        await self.wait_for(lambda: runtime.ready)
        requests = runtime.state()["requests"]
        await runtime.close()

        demo.config.write_text(config.replace("context_window = 272000", "context_window = 1024"))
        await runtime.switch(session)
        self.assertTrue(runtime.ready)
        self.assertEqual((runtime.agent_id, runtime.effective_scope), (None, None))
        self.assertTrue(any("use /context, /compact or /exit" in m["text"] for m in runtime.state()["messages"]))
        memory = Memory(demo.project, 524288)
        view = memory.read("project", runtime.agent_id, runtime.effective_scope)
        self.assertFalse(view["writable"])
        with self.assertRaisesRegex(ValueError, "current scope"):
            memory.write("project", runtime.agent_id, runtime.effective_scope, "edited", view["revision"])
        for command, output in (("/context", "[current refreshed candidate]"),
                                ("/compact", "Compaction could not find a smaller admissible Context")):
            await runtime.send(command)
            await self.wait_for(lambda: runtime.ready)
            self.assertTrue(any(output in m["text"] for m in runtime.state()["messages"]))
            self.assertIsNone(runtime.effective_scope)
        self.assertEqual(runtime.state()["requests"], requests)
        await runtime.close()
        demo.config.write_text(config)
        await runtime.switch(session)
        self.assertEqual((runtime.agent_id, runtime.effective_scope), ("field-notes-editor", "project"))

    async def test_real_stopped_reload_and_explicit_resume_recheck_binding(self):
        binary = os.environ.get("ECHIDNA_BIN") or shutil.which("echidna")
        if not binary:
            self.skipTest("Set ECHIDNA_BIN to a JSONL-capable Echidna executable.")
        demo = self.enterContext(Demo(binary))
        with demo.config.open("a") as config:
            config.write("\n[runtime]\nmodel_request_limit_per_turn = 2\n")
        runtime = self.runtime(binary, demo.project, demo.config)
        await runtime.switch(None)
        await runtime.send("Read the field notes.")
        await self.wait_for(lambda: runtime.ready)
        self.assertTrue(any(m["state"] == "stopped" for m in runtime.state()["messages"]))
        requests = runtime.state()["requests"]
        await runtime.send("/agent reload")
        await self.wait_for(lambda: runtime.ready)
        self.assertEqual((runtime.agent_id, runtime.effective_scope), (None, None))
        self.assertTrue(any("use /resume first" in m["text"] for m in runtime.state()["messages"]))
        await runtime.send("/resume")
        await self.wait_for(lambda: runtime.ready)
        self.assertEqual((runtime.agent_id, runtime.effective_scope), ("field-notes-editor", "project"))
        self.assertEqual(runtime.state()["requests"], requests)

    async def test_unrecognized_binding_response_remains_a_protocol_failure(self):
        runtime = self.fake('''
import json, sys
for record in [dict(type="session", session_id="s", disposition="started"), dict(type="input", mode="task")]:
 print(json.dumps(dict(v=1, **record)), flush=True)
if sys.stdin.readline().strip() == "/agent":
 print(json.dumps(dict(v=1,type="message",text="unexpected binding output")), flush=True)
''')
        with self.assertRaisesRegex(RuntimeError, "Cannot read Echidna display"):
            await runtime.switch(None)
        self.assertIsNone(runtime.effective_scope)

    async def test_shutdown_during_real_cli_turn_drains_through_durable_export(self):
        binary = os.environ.get("ECHIDNA_BIN") or shutil.which("echidna")
        if not binary:
            self.skipTest("Set ECHIDNA_BIN to a JSONL-capable Echidna executable.")
        demo = self.enterContext(Demo(binary))
        runtime = self.runtime(binary, demo.project, demo.config)
        entered, release = threading.Event(), threading.Event()
        respond = offline_demo._events

        def hold_first_request(wire, number):
            if number == 1:
                entered.set()
                if not release.wait(15):
                    raise ValueError("The shutdown test did not release the fixture request.")
            return respond(wire, number)

        with patch.object(offline_demo, "_events", hold_first_request):
            await runtime.switch(None)
            child = runtime._child
            self.assertNotEqual(os.getpgid(child.pid), os.getpgrp())
            session = runtime.session
            await runtime.send("Summarize the field notes.")
            self.assertTrue(await asyncio.to_thread(entered.wait, 8))
            closing = asyncio.create_task(runtime.close())
            try:
                await asyncio.wait_for(child.stdin.wait_closed(), 3)
                self.assertFalse(closing.done())
            finally:
                release.set()
            await asyncio.wait_for(closing, 25)

        self.assertEqual(child.returncode, 0)
        self.assertFalse(runtime.state()["connected"])
        exported = await asyncio.create_subprocess_exec(
            binary, "--config", demo.config, "session", "export", "--format", "json", session,
            cwd=demo.project, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
        )
        out, err = await exported.communicate()
        self.assertEqual(exported.returncode, 0, err.decode())
        history = json.loads(out)
        assistant = [m["text"] for m in history["transcript"] if m.get("role") == "assistant"]
        self.assertEqual(assistant, [NOTES])
        self.assertEqual(len(history["execution_receipts"]), 1)
        self.assertEqual(len(runtime.state()["usage"]), 3)
