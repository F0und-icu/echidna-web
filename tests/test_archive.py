import sqlite3
import tempfile
import unittest
from pathlib import Path

from archive import Archive


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        self.scratch = tempfile.TemporaryDirectory()
        self.addCleanup(self.scratch.cleanup)
        self.path = Path(self.scratch.name) / "project-display" / "cache.sqlite3"
        self.archive = Archive(self.path)
        self.addCleanup(lambda: self.archive.close())

    def test_session_titles_and_last_used(self):
        for session in ["first", "second"]:
            self.archive.session(session)
        self.assertEqual([row["id"] for row in self.archive.recents()], ["second", "first"])
        self.assertEqual(self.archive.recents()[0]["title"], "second")
        self.archive.title("first", "  Summarize \n   notes  " + "蛇" * 60)
        first = self.archive.recents()[0]
        self.assertEqual(first["id"], "first")
        self.assertEqual(len(first["title"]), 52)
        self.assertTrue(first["title"].startswith("Summarize notes 蛇") and first["title"].endswith("…"))
        self.archive.title("first", "never replace the title")
        self.archive.session("second")
        self.assertEqual([row["title"] for row in self.archive.recents()], ["second", first["title"]])

    def test_physical_request_metadata_details_and_reopen(self):
        self.archive.session("alpha")
        one = self.archive.add_request("alpha", "task selection", "started", "first-time")
        two = self.archive.add_request("alpha", "primary", "started", "second-time")
        self.assertNotEqual(one, two)
        self.assertIsNone(self.archive.request("alpha", one)["body"])
        self.assertEqual(self.archive.request("alpha", one)["headers"], {})
        body = ('{   "input" : "蛇\\n' + 'é' * 600000 + '", "s": "\\u0000" }\r\n')
        wire = {"body": body, "method": "POST", "path": "/api/v1/responses",
                "headers": {"Content-Type": "application/json", "Authorization": "Bearer NEVER_CACHE"}}
        self.archive.capture("alpha", two, wire)
        self.archive.sample("alpha", two, "completed")
        self.archive.close()
        self.archive = Archive(self.path)
        self.assertEqual(self.path.parent.stat().st_mode & 0o777, 0o700)
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o600)
        rows = self.archive.requests("alpha")
        self.assertEqual([r["id"] for r in rows], [one, two])
        self.assertEqual([r["detail_revision"] for r in rows], [0, 1])
        self.assertTrue(all("body" not in r and "headers" not in r for r in rows))
        detail = self.archive.request("alpha", two)
        self.assertEqual(detail["body"].encode(), body.encode())
        self.assertEqual(detail["headers"], {"content-type": "application/json"})
        self.assertEqual((detail["method"], detail["path"], detail["time"], detail["state"]),
                         ("POST", "/api/v1/responses", "second-time", "completed"))
        self.assertNotIn(b"NEVER_CACHE", self.path.read_bytes())
        self.archive.capture("alpha", two, {**wire, "body": ""})
        self.assertEqual(self.archive.request("alpha", two)["body"], "")
        self.assertEqual(self.archive.request("alpha", two)["detail_revision"], 2)

    def test_session_isolation_including_usage_foreign_keys(self):
        for session in ["alpha", "beta"]:
            self.archive.session(session)
        request = self.archive.add_request("alpha", "primary", "started", "t")
        wire = {"method": "POST", "path": "/responses", "body": "{}", "headers": {}}
        self.assertIsNone(self.archive.request("beta", request))
        with self.assertRaises(KeyError):
            self.archive.capture("beta", request, wire)
        with self.assertRaises(KeyError):
            self.archive.sample("beta", request, "rejected")
        counts = {"input_tokens": 12, "output_tokens": 3}
        with self.assertRaises(sqlite3.IntegrityError):
            self.archive.usage("beta", "a", request, "t", "primary", counts)
        self.assertEqual(self.archive.usages("beta"), [])
        self.assertIsNone(self.archive.request("alpha", request)["body"])
        self.assertEqual(self.archive.request("alpha", request)["state"], "started")

    def test_usage_idempotence_independent_roles_and_missing_attribution(self):
        for session in ["alpha", "beta"]:
            self.archive.session(session)
        request = self.archive.add_request("alpha", "primary", "started", "t1")
        counts = {"input_tokens": 23, "output_tokens": 4}
        self.archive.usage("alpha", "a", None, "t1", "primary", counts)
        self.archive.usage("alpha", "b", None, "t2", "vision", {**counts, "reasoning_output_tokens": 0})
        self.archive.usage("alpha", "a", request, "t1", "primary", {**counts, "cached_input_tokens": 3})
        self.archive.usage("beta", "a", None, "t3", "primary", counts)
        a, b = self.archive.usages("alpha")
        self.assertEqual((a["audit_id"], a["request_id"], a["cached_input_tokens"]), ("a", request, 3))
        self.assertIsNone(b["request_id"])
        self.assertEqual(b["reasoning_output_tokens"], 0)
        self.assertNotIn("cached_input_tokens", b)
        self.assertEqual(b["role"], "vision")
        self.assertEqual(self.archive.usages("beta"), [{"audit_id": "a", "request_id": None, "time": "t3",
                                                      "role": "primary", **counts}])

    def test_reject_shared_directory_or_symlink_target(self):
        shared = Path(self.scratch.name) / "shared"
        shared.mkdir()
        shared.chmod(0o755)
        with self.assertRaisesRegex(ValueError, "private"):
            Archive(shared / "cache.sqlite3")
        self.assertEqual(shared.stat().st_mode & 0o777, 0o755)
        external = Path(self.scratch.name) / "outside"
        external.write_bytes(b"preserve")
        link = self.path.with_name("other")
        link.symlink_to(external)
        with self.assertRaises(OSError):
            Archive(link)
        self.assertEqual(external.read_bytes(), b"preserve")
