import json
import os
import shutil
import subprocess
import unittest

from offline_demo import CORE, NOTES, Demo


class OfflineDemoTests(unittest.TestCase):
    def test_real_cli_repeated_turns_new_session_and_resume(self):
        binary = os.environ.get("ECHIDNA_BIN") or shutil.which("echidna")
        if not binary:
            self.skipTest("Set ECHIDNA_BIN to a JSONL-capable Echidna executable.")

        with Demo(binary) as demo:
            project = demo.project
            self.assertEqual((project / ".echidna/memory/core.md").read_text(), CORE)

            def chat(lines, *args):
                run = subprocess.run(
                    [binary, "--config", demo.config, "chat", "--output-format", "jsonl", *args],
                    cwd=project, input="\n".join([*lines, "/exit", ""]), text=True,
                    capture_output=True, timeout=45,
                )
                self.assertEqual(run.returncode, 0, run.stderr + run.stdout[-1600:])
                frames = [json.loads(line) for line in run.stdout.splitlines()]
                self.assertEqual([e["state"] for e in frames if e["type"] == "turn"], ["completed"] * len(lines))
                self.assertEqual([e["text"] for e in frames if e["type"] == "assistant_delta"], [NOTES] * len(lines))
                tools = [e for e in frames if e["type"] == "tool" and e["stage"] == "recorded"]
                self.assertEqual([e["status"] for e in tools], ["succeeded"] * len(lines))
                self.assertTrue(all(e["name"] == "read_file" and NOTES in e["text"] for e in tools))
                reports = [e["usage"] for e in frames if e["type"] == "usage"]
                self.assertEqual([r["cached_input_tokens"] for r in reports], [320, 820, 1110] * len(lines))
                return next(e for e in frames if e["type"] == "session")

            first = chat(["Summarize the field notes.", "Confirm the review date."])
            second = chat(["Read the field notes."])
            self.assertNotEqual(first["session_id"], second["session_id"])
            resumed = chat(["Read the notes again."], "--resume", first["session_id"])
            self.assertEqual(resumed["disposition"], "resumed")
            self.assertEqual(resumed["session_id"], first["session_id"])
        self.assertFalse(project.exists())
