"""Local browser workbench for the Echidna JSON Lines CLI."""

import argparse
import asyncio
import hashlib
import os
import shutil
import signal
import sys
import tempfile
import tomllib
from contextlib import ExitStack
from pathlib import Path

from aiohttp import web

from archive import Archive
from memory import Memory, MemoryConflict
from runtime import Runtime


PUBLIC = Path(__file__).resolve().parent / "public"


@web.middleware
async def local_browser(request, handler):
    # Host validation prevents DNS rebinding. Origin/Fetch Metadata block another
    # website from driving a local authenticated CLI through the user's browser.
    port = request.transport.get_extra_info("sockname")[1]
    if request.host not in {f"127.0.0.1:{port}", f"localhost:{port}"}:
        raise web.HTTPForbidden(text="Use the local workspace address.")
    origin = request.headers.get("Origin")
    if ((origin is not None and origin != f"http://{request.host}") or
            request.headers.get("Sec-Fetch-Site") == "cross-site"):
        raise web.HTTPForbidden(text="Cross-site workspace access is unavailable.")
    if request.method in {"POST", "PUT"} and request.content_type != "application/json":
        raise web.HTTPUnsupportedMediaType(text="Expected application/json.")
    try:
        return await handler(request)
    except (RuntimeError, MemoryConflict) as exc:
        return web.json_response({"error": str(exc)}, status=409)
    except ValueError as exc:
        return web.json_response({"error": str(exc)}, status=400)
    except OSError as exc:
        return web.json_response({"error": str(exc)}, status=500)


async def response_headers(request, response):
    response.headers.update({
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    })


async def payload(request):
    obj = await request.json()
    if not isinstance(obj, dict):
        raise ValueError("Expected a JSON object.")
    return obj


class Workbench:
    def __init__(self, binary, project, config, archive, demo):
        self.revision = 0
        self.subscribers = set()
        self.stopping = False
        self.control = asyncio.Lock()
        self.archive = archive
        self.demo = demo
        self.runtime = Runtime(binary, project, config, archive, self.changed)
        with config.open("rb") as source:
            budget = tomllib.load(source).get("runtime", {}).get("context_budget", {})
        self.memory = Memory(project, budget.get("max_core_file_bytes", 524288))

    def changed(self):
        self.revision += 1
        for signal_event in self.subscribers:
            signal_event.set()

    async def state(self, request):
        state = self.runtime.state()
        state.update(revision=self.revision, demo=self.demo,
                     memory_identity=[self.runtime.agent_id, self.runtime.effective_scope])
        return web.json_response(state)

    async def events(self, request):
        stream = web.StreamResponse(headers={"Content-Type": "text/event-stream"})
        await stream.prepare(request)
        notify = asyncio.Event()
        self.subscribers.add(notify)
        notify.set()
        try:
            while not self.stopping:
                try:
                    await asyncio.wait_for(notify.wait(), 15)
                except TimeoutError:
                    await stream.write(b": keep-alive\n\n")
                    continue
                # One latest revision per flush, even when deltas arrive in bursts.
                notify.clear()
                await stream.write(f"event: change\ndata: {self.revision}\n\n".encode())
                await asyncio.sleep(0.08)
        except (ConnectionResetError, BrokenPipeError):
            pass
        finally:
            self.subscribers.discard(notify)
        return stream

    async def change_session(self, request):
        data = await payload(request)
        if "id" not in data or (data["id"] is not None and not isinstance(data["id"], str)):
            raise ValueError("Expected a session ID or null for a new session.")
        async with self.control:
            await self.runtime.switch(data["id"])
        return web.json_response({"ok": True})

    def check_session(self, data):
        if not self.runtime.session or data.get("session") != self.runtime.session:
            raise RuntimeError("The active session changed. Refresh the workspace.")

    async def send(self, request):
        data = await payload(request)
        if not isinstance(data.get("text"), str):
            raise ValueError("Expected a text message.")
        async with self.control:
            self.check_session(data)
            await self.runtime.send(data["text"])
        return web.json_response({"ok": True})

    async def inspect_request(self, request):
        item = self.archive.request(self.runtime.session, request.query.get("id", ""))
        if item is None:
            return web.json_response({"error": "Request not found in the active session."}, status=404)
        return web.json_response(item)

    async def memory_doc(self, request):
        runtime = self.runtime
        data = await payload(request) if request.method == "PUT" else None
        scope = data.get("scope") if data is not None else request.query.get("scope")
        if scope not in ("project", "agent"):
            raise ValueError("Select project or agent memory.")
        async with self.control:
            if data is not None:
                self.check_session(data)
                if not runtime.ready:
                    raise RuntimeError("Wait for the current operation before saving memory.")
                if not isinstance(data.get("text"), str) or not isinstance(data.get("revision"), str):
                    raise ValueError("Expected Markdown text and its document revision.")
                document = self.memory.write(scope, runtime.agent_id, runtime.effective_scope,
                                             data["text"], data["revision"])
                self.changed()
            elif runtime.session is None or runtime.agent_id is None:
                document = {"available": False, "writable": False, "scope": scope, "text": "",
                            "revision": "", "reason": "Open a session to inspect its memory."}
            else:
                document = self.memory.read(scope, runtime.agent_id, runtime.effective_scope)
            document["identity"] = "project" if scope == "project" else (
                f"agent:{runtime.agent_id}" if runtime.agent_id else None)
            return web.json_response(document)

    def application(self):
        app = web.Application(middlewares=[local_browser], client_max_size=0)
        app.on_response_prepare.append(response_headers)
        app.router.add_get("/api/state", self.state)
        app.router.add_get("/api/events", self.events)
        app.router.add_post("/api/session", self.change_session)
        app.router.add_post("/api/message", self.send)
        app.router.add_get("/api/request", self.inspect_request)
        app.router.add_get("/api/memory", self.memory_doc)
        app.router.add_put("/api/memory", self.memory_doc)

        async def index(request):
            return web.FileResponse(PUBLIC / "index.html")

        app.router.add_get("/", index)
        app.router.add_static("/", PUBLIC, show_index=False)
        return app


def binary_path(name):
    executable = shutil.which(name)
    if not executable:
        raise ValueError(f"Echidna executable not found: {name}. Set --binary or ECHIDNA_BIN.")
    return Path(executable).resolve()


async def serve(options):
    binary = binary_path(options.binary)
    with ExitStack() as stack:
        if options.demo:
            from offline_demo import Demo
            demo = stack.enter_context(Demo(binary))
            project, config = demo.project, demo.config
            cache = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="echidna-web-demo-cache-")))
        else:
            project = Path(options.project).resolve(strict=True)
            config = Path(options.config).resolve(strict=True)
            key = hashlib.sha256(os.fsencode(project)).hexdigest()
            state_home = Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local/state")
            cache = state_home / "echidna-web" / key
        archive = Archive(cache / "display.sqlite3")
        stack.callback(archive.close)
        workbench = Workbench(binary, project, config, archive, options.demo)
        runner = web.AppRunner(workbench.application(), access_log=None)
        stopped = asyncio.Event()
        loop = asyncio.get_running_loop()
        for sig in (signal.SIGINT, signal.SIGTERM):
            loop.add_signal_handler(sig, stopped.set)
        try:
            await workbench.runtime.discover()
            if options.demo:
                await workbench.runtime.switch(None)
                await workbench.runtime.send("Summarize the field notes.")
            await runner.setup()
            await web.TCPSite(runner, "127.0.0.1", options.port).start()
            print(f"Echidna Web: http://127.0.0.1:{runner.addresses[0][1]}", flush=True)
            await stopped.wait()
        finally:
            workbench.stopping = True
            workbench.changed()
            await runner.cleanup()
            await workbench.runtime.close()
            for sig in (signal.SIGINT, signal.SIGTERM):
                loop.remove_signal_handler(sig)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--demo", action="store_true", help="Run an isolated writing session with the offline provider.")
    mode.add_argument("--project", type=Path, help="Initialized local Echidna project.")
    parser.add_argument("--config", type=Path, help="Provider configuration for --project.")
    parser.add_argument("--binary", default=os.environ.get("ECHIDNA_BIN", "echidna"))
    parser.add_argument("--port", type=int, default=8765, help="Loopback port. Use 0 for an available port.")
    options = parser.parse_args()
    if bool(options.config) != bool(options.project):
        parser.error("--project and --config must be supplied together")
    try:
        asyncio.run(serve(options))
    except (OSError, ValueError, RuntimeError) as exc:
        print(f"Workspace failed: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
