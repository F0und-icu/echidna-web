import fcntl
import os
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier

from memory import Memory, MemoryConflict


class MemoryTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.project = Path(scratch.name)
        self.control = self.project / ".echidna"
        self.control.mkdir()
        (self.control / "project.toml").write_text("project_id = 'fixture'\n")
        self.memory = Memory(self.project, 128)

    def test_missing_creation_and_permission_preserving_readback(self):
        new = self.memory.read("project", "fixture", "project")
        self.assertTrue(new["available"] and new["writable"])
        self.assertFalse(new["present"])
        self.assertFalse((self.control / "memory").exists())
        empty = self.memory.write("project", "fixture", "project", "", new["revision"])
        self.assertTrue(empty["present"])
        self.assertNotEqual(empty["revision"], new["revision"])
        core = self.control / "memory/core.md"
        core.chmod(0o640)
        text = "## Notes\r\n原样保存\r\n"
        current = self.memory.write("project", "fixture", "project", text, empty["revision"])
        self.assertEqual(current["text"], text)
        self.assertEqual(current, self.memory.read("project", "fixture", "project"))
        self.assertEqual(core.read_bytes(), text.encode())
        self.assertEqual(core.stat().st_mode & 0o777, 0o640)
        self.assertFalse((self.control / "research.jsonl").exists())

    def test_agent_scope_alternate_readonly_and_old_session_revision(self):
        first = self.memory.read("agent", "one", "agent")
        with self.assertRaises(MemoryConflict):
            self.memory.write("agent", "two", "agent", "from old draft", first["revision"])
        self.assertFalse((self.control / "memory").exists())
        self.memory.write("agent", "one", "agent", "first", first["revision"])
        self.assertEqual((self.control / "memory/agents/one/core.md").read_text(), "first")
        alternate = self.memory.read("agent", "one", "project")
        self.assertTrue(alternate["available"])
        self.assertFalse(alternate["writable"])
        self.assertTrue(alternate["reason"])
        with self.assertRaises(ValueError):
            self.memory.write("agent", "one", "project", "forbidden", alternate["revision"])
        disabled = self.memory.read("project", "one", None)
        self.assertFalse(disabled["available"] or disabled["writable"])
        self.assertFalse(self.memory.read("agent", None, "project")["available"])

    def test_version_check_and_project_writer_lock(self):
        new = self.memory.read("project", None, "project")
        with (self.control / "writer.lock").open("ab") as lease:
            fcntl.flock(lease, fcntl.LOCK_EX)
            with self.assertRaisesRegex(MemoryConflict, "busy"):
                self.memory.write("project", None, "project", "first", new["revision"])
        current = self.memory.write("project", None, "project", "first", new["revision"])
        (self.control / "memory/core.md").write_text("external edit")
        with self.assertRaisesRegex(MemoryConflict, "changed"):
            self.memory.write("project", None, "project", "stale", current["revision"])
        self.assertEqual(self.memory.read("project", None, "project")["text"], "external edit")

    def test_concurrent_creations_have_one_winner(self):
        version = self.memory.read("project", None, "project")["revision"]
        gate = Barrier(2)

        def save(label):
            gate.wait(2)
            try:
                return self.memory.write("project", None, "project", label, version)["text"]
            except MemoryConflict:
                return None

        with ThreadPoolExecutor(2) as pool:
            results = list(pool.map(save, ["a", "b"]))
        winner, = [content for content in results if content is not None]
        self.assertEqual((self.control / "memory/core.md").read_text(), winner)

    def test_legacy_layout_and_ambiguous_initialization(self):
        self.control.rename(self.project / ".cyber-agent")
        new = self.memory.read("project", None, "project")
        self.memory.write("project", None, "project", "legacy", new["revision"])
        self.assertEqual((self.project / ".cyber-agent/memory/core.md").read_text(), "legacy")
        self.control.mkdir()
        with self.assertRaisesRegex(ValueError, "one control"):
            self.memory.read("project", None, "project")
        self.control.rmdir()
        (self.project / ".cyber-agent/project.toml").unlink()
        with self.assertRaisesRegex(ValueError, "project.toml"):
            self.memory.read("project", None, "project")

    def test_ini_symlinks_agent_escape_and_special_files(self):
        with tempfile.TemporaryDirectory() as external:
            target = Path(external)
            (target / "core.md").write_text("outside")
            memory = self.control / "memory"
            memory.symlink_to(target, target_is_directory=True)
            with self.assertRaises(ValueError):
                self.memory.read("project", None, "project")
            memory.unlink()
            memory.mkdir()
            core = memory / "core.md"
            core.symlink_to(target / "core.md")
            with self.assertRaises(ValueError):
                self.memory.read("project", None, "project")
            core.unlink()
            new = self.memory.read("project", None, "project")
            (self.control / "writer.lock").symlink_to(target / "core.md")
            with self.assertRaises(ValueError):
                self.memory.write("project", None, "project", "wrong", new["revision"])
            self.assertEqual((target / "core.md").read_text(), "outside")
            os.mkfifo(core)
            with self.assertRaises(ValueError):
                self.memory.read("project", None, "project")
        for agent in ("..", "../peer", "A", ".hidden", "x" * 65):
            with self.subTest(agent=agent), self.assertRaises(ValueError):
                self.memory.read("agent", agent, "agent")

    def test_byte_limit_and_utf8(self):
        new = self.memory.read("project", None, "project")
        with self.assertRaisesRegex(ValueError, "128 UTF-8"):
            self.memory.write("project", None, "project", "蛇" * 43, new["revision"])
        memory = self.control / "memory"
        memory.mkdir()
        core = memory / "core.md"
        core.write_bytes(b"x" * 129)
        with self.assertRaisesRegex(ValueError, "128 UTF-8"):
            self.memory.read("project", None, "project")
        core.write_bytes(b"\xff")
        with self.assertRaises(UnicodeDecodeError):
            self.memory.read("project", None, "project")
