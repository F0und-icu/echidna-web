import asyncio
import os
import shutil
import tempfile
import unittest
from pathlib import Path

from aiohttp.test_utils import TestClient, TestServer

from archive import Archive
from offline_demo import Demo
from server import Workbench


BINARY = shutil.which(os.environ.get("ECHIDNA_BIN", "echidna"))


@unittest.skipUnless(BINARY, "set ECHIDNA_BIN to run local CLI integration")
class ServerIntegration(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.demo = Demo(BINARY)
        await asyncio.to_thread(self.demo.__enter__)
        self.addAsyncCleanup(asyncio.to_thread, self.demo.__exit__, None, None, None)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.database = Path(tmp.name) / "store" / "display.sqlite3"
        self.archive = Archive(self.database)
        self.addCleanup(self.archive.close)
        self.app = Workbench(BINARY, self.demo.project, self.demo.config, self.archive, True)
        await self.app.runtime.discover()
        self.addAsyncCleanup(self.app.runtime.close)
        self.client = TestClient(TestServer(self.app.application()))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)

    async def state(self):
        return await (await self.client.get("/api/state")).json()

    async def test_local_http_boundary_and_empty_workspace(self):
        self.assertIsNone((await self.state())["session"])
        self.assertIn("Session workspace", await (await self.client.get("/")).text())
        self.assertEqual((await self.client.post("/api/session", data="id=null")).status, 415)
        for headers in ({"Host": "not-local.example"}, {"Origin": "https://cross-site.example"},
                        {"Sec-Fetch-Site": "cross-site"}):
            self.assertEqual((await self.client.post("/api/session", json={"id": None}, headers=headers)).status, 403)
        self.assertEqual((await self.client.post("/api/session", json={"id": "../absent"})).status, 400)
        self.assertEqual((await self.client.get("/api/request?id=missing")).status, 404)
        self.assertIsNone((await self.state())["session"])

    async def test_saved_memory_reaches_physical_request_and_survives_resume(self):
        self.assertEqual((await self.client.post("/api/session", json={"id": None})).status, 200)
        active = (await self.state())["session"]
        info = await (await self.client.get("/api/memory?scope=project")).json()
        note = "Use the revision mark PONDER-732."
        edit = {"scope": "project", "text": info["text"] + "\n" + note, "revision": info["revision"],
                "session": active}
        self.assertEqual((await self.client.put("/api/memory", json=edit)).status, 200)
        self.assertEqual((await self.client.put("/api/memory", json=edit)).status, 409)
        stale = await self.client.post("/api/message", json={"text": "not delivered", "session": "old"})
        self.assertEqual(stale.status, 409)
        self.assertEqual((await self.client.post("/api/message", json={"session": active, "text": "Read the notes."})).status, 200)
        async with asyncio.timeout(45):
            while not (state := await self.state())["ready"]:
                await asyncio.sleep(0.05)
        self.assertEqual(len(state["requests"]), 3)
        self.assertEqual(len(state["usage"]), 3)
        bodies = {}
        for req in state["requests"]:
            self.assertNotIn("body", req)
            record = await (await self.client.get("/api/request", params={"id": req["id"]})).json()
            self.assertEqual(record["path"], "/v1/responses")
            self.assertNotIn("authorization", record["headers"])
            bodies[req["id"]] = record["body"]
        self.assertTrue(any(note in text for text in bodies.values()))
        self.assertTrue(any("Friday" in m["text"] for m in state["messages"] if m["role"] == "assistant"))
        self.assertEqual((await self.client.post("/api/session", json={"id": None})).status, 200)
        self.assertEqual((await self.client.get("/api/request", params={"id": next(iter(bodies))})).status, 404)
        self.assertEqual((await self.client.post("/api/session", json={"id": active})).status, 200)
        self.assertEqual(len((await self.state())["usage"]), 3)
        for id, body in bodies.items():
            self.assertEqual((await (await self.client.get("/api/request", params={"id": id})).json())["body"], body)
