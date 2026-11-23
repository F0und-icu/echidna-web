"""One local Echidna CLI process and its live presentation."""

import asyncio
import json
import os
from datetime import datetime, timezone
from pathlib import Path

from capture import Capture


# The CLI permits local recovery commands at these prompts but rejects /agent.
_RECOVERY_REFUSALS = {
    "Task input not accepted or saved: use /resume first, or /context /exit. No old input or Tool will be retried.",
    "Task input not accepted or saved: use /context, /compact or /exit. No old input or Tool will be retried.",
}


def _now():
    return datetime.now(timezone.utc).isoformat()


async def _lines(stream, *, framed=True):
    # A single JSONL observation can exceed asyncio's default readline limit.
    pending = bytearray()
    while chunk := await stream.read(65536):
        parts = chunk.split(b"\n")
        pending.extend(parts[0])
        if len(parts) > 1:
            yield bytes(pending)
            pending = bytearray(parts[-1])
            for line in parts[1:-1]:
                yield line
    if pending:
        if framed:
            raise ValueError("Incomplete final JSONL display frame.")
        yield bytes(pending)


def _history(export):
    messages = []
    for item in export["transcript"]:
        kind = item["kind"]
        if kind == "text":
            role, text = item["role"], item["text"]
        else:
            role = "tool" if kind in ("tool_result", "tool_call") else "system"
            text = json.dumps(item, ensure_ascii=False)
        messages.append({"role": role, "text": text, "time": None, "state": None})
    return messages


class Runtime:
    def __init__(self, binary, project, config, archive, changed):
        self.binary, self.project, self.config = (Path(path).resolve(strict=True) for path in (binary, project, config))
        self.archive, self.changed = archive, changed
        self.session = self.agent_id = self.effective_scope = None
        self._input_ready = False
        self._broken = False
        self._known = {}
        self._messages = []
        self._child = self._reader = self._token = self._relay = None
        self._lock = asyncio.Lock()

    @property
    def active(self):
        return self._child is not None and self._child.returncode is None

    @property
    def ready(self):
        return self._input_ready and self.active and not self._broken

    async def _json(self, *args):
        proc = await asyncio.create_subprocess_exec(self.binary, "--config", self.config, *args, cwd=self.project,
                                                   stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
        out, err = await proc.communicate()
        if proc.returncode:
            raise RuntimeError((err or out).decode(errors="replace").strip() or f"Echidna exited with {proc.returncode}.")
        return json.loads(out)

    async def discover(self):
        result = await self._json("session", "list")
        self._known = {row["session_id"]: row for row in result["sessions"]}
        self.changed()

    def state(self):
        cached = {r["id"]: r for r in self.archive.recents()}
        recent = [cached.get(id, {"id": id, "title": id, "updated": None}) for id in self._known]
        recent.sort(key=lambda r: r["updated"] or "", reverse=True)
        return {"project": self.project.name, "session": self.session, "connected": self.active and not self._broken,
                "ready": self.ready, "sessions": recent, "messages": self._messages,
                "requests": self.archive.requests(self.session), "usage": self.archive.usages(self.session)}

    def _message(self, role, text, state=None):
        message = {"role": role, "text": text, "time": _now(), "state": state}
        self._messages.append(message)
        return message

    def _captured(self, token, wire):
        if self._token is not token or self.session is None:
            return
        # A relay POST has no CLI sample/audit ID. Retain every physical POST,
        # including retries, without assigning a sample completion or usage to it.
        role = " / ".join(wire["roles"])
        try:
            request = self.archive.add_request(self.session, role, "captured", _now())
            self.archive.capture(self.session, request, wire)
        except Exception as exc:
            self._message("system", f"Cannot save the observed provider request: {exc}", "error")
        self.changed()

    async def switch(self, id_or_none):
        async with self._lock:
            if self.active and not self.ready:
                raise RuntimeError("Echidna is processing this session.")
            if self.active and id_or_none == self.session:
                return
            history = []
            if id_or_none is not None:
                if id_or_none not in self._known:
                    raise ValueError("Unknown session in this project.")
                export = await self._json("session", "export", "--format", "json", id_or_none)
                if export["session_id"] != id_or_none:
                    raise ValueError("Session export returned a different session.")
                history = _history(export)
            await self.close()
            loop = asyncio.get_running_loop()
            token = object()
            self._token = token
            self._started = loop.create_future()
            self._paste = None
            self._draft = None
            self._samples = {}
            self._binding = "needed"
            self._broken = False
            self.session = self.agent_id = self.effective_scope = None
            self._messages = history
            relay = Capture(self.config, lambda wire: loop.call_soon_threadsafe(self._captured, token, wire))
            self._relay = await asyncio.to_thread(relay.__enter__)
            env = os.environ.copy()
            bypass = ",".join(filter(None, (env.get("no_proxy"), env.get("NO_PROXY"), "127.0.0.1", "localhost", "::1")))
            env.update(NO_PROXY=bypass, no_proxy=bypass)
            args = ["--resume", id_or_none] if id_or_none is not None else []
            try:
                self._child = await asyncio.create_subprocess_exec(
                    self.binary, "--config", self._relay.config, "chat", "--output-format", "jsonl", *args,
                    # A terminal Ctrl-C targets the foreground process group.
                    # Let the server handle it and close the CLI's pipe normally.
                    cwd=self.project, env=env, start_new_session=True, stdin=asyncio.subprocess.PIPE,
                    stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
                )
            except BaseException:
                await self._close_relay()
                raise
            self._reader = asyncio.create_task(self._observe(self._child, id_or_none))
            await asyncio.shield(self._started)

    def _record(self, e, expected):
        kind = e["type"]
        if e["v"] != 1:
            raise ValueError(f"Unsupported Echidna display version {e['v']!r}.")
        if kind == "session":
            id = e["session_id"]
            if self.session is None and expected is not None and expected != id:
                raise ValueError("Echidna resumed a different session.")
            if self.session is not None and self.session != id:
                self._messages = []
            self.session = id
            self.agent_id = self.effective_scope = self._draft = None
            self._samples.clear()
            self._binding = "needed"
            self._known.setdefault(id, {"session_id": id})
            self.archive.session(id)
        elif kind == "input":
            mode = e["mode"]
            if self._paste and not self._paste.done() and mode in ("paste", "task"):
                self._paste.set_result(mode == "paste")
            self._input_ready = False
            if mode == "task":
                if self._binding == "needed":
                    self._binding = "waiting"
                    self._child.stdin.write(b"/agent\n")
                elif self._binding == "waiting":
                    raise ValueError("Echidna did not report the active Agent binding.")
                else:
                    self._input_ready = True
                    if not self._started.done():
                        self._started.set_result(None)
        elif (kind == "message" and self._binding in ("needed", "waiting")
              and e["text"].removesuffix("\n") in _RECOVERY_REFUSALS):
            self.agent_id = self.effective_scope = None
            self._binding = "unavailable"
            self._message("system", e["text"])
        elif kind == "message" and self._binding == "waiting":
            binding = json.loads(e["text"])
            if binding["session_id"] != self.session or binding["memory"] not in ("project", "agent", "none"):
                raise ValueError("Invalid active Agent binding from Echidna.")
            self.agent_id, self.effective_scope = binding["agent_id"], binding["memory"]
            self._binding = "known"
        elif kind == "sample":
            role, state, key = e["role"], e["state"], (e["role"], e["request_id"])
            if role == "primary":
                if state == "started":
                    self._draft = None
                elif self._draft and state == "completed":
                    self._draft["state"] = "sample completed"
                elif self._draft and state in ("interrupted", "rejected"):
                    self._draft["state"] = state
                    self._draft = None
            provider_role = "vision" if role == "vision" else "primary"
            if provider_role in self._relay.unavailable:
                if state == "started":
                    self._samples[key] = self.archive.add_request(self.session, role, state, _now())
                elif key in self._samples:
                    self.archive.sample(self.session, self._samples.pop(key), state)
        elif kind == "usage":
            self.archive.usage(self.session, e["audit_id"], None, _now(), e["role"], e["usage"])
        elif kind == "assistant_delta":
            if self._draft is None:
                self._draft = self._message("assistant", "", "draft")
            self._draft["text"] += e["text"]
        elif kind == "turn":
            if self._draft:
                self._draft["state"] = None if e["state"] == "completed" else e["state"]
                self._draft = None
            if e["state"] != "completed":
                self._message("system", "Turn " + e["state"] + ".", e["state"])
        elif kind == "tool":
            message = self._message("tool", e["text"], e["status"] or e["stage"])
            message.update(name=e["name"], stage=e["stage"], call_id=e["call_id"])
        elif kind == "previews_skipped":
            self._message("system", f"{e['count']} tool previews skipped.")
        elif kind in ("message", "diagnostic", "mcp", "error", "model_log"):
            self._message("system", e["text"], kind if kind != "message" else None)
            if kind == "error":
                self._input_ready = False
        self.changed()

    async def _observe(self, child, expected):
        async def read_stderr():
            async for line in _lines(child.stderr, framed=False):
                self._message("system", line.decode(errors="replace"), "diagnostic")
                self.changed()

        stderr = asyncio.create_task(read_stderr())
        detail = None
        try:
            async for line in _lines(child.stdout):
                self._record(json.loads(line), expected)
        except Exception as exc:
            detail = f"Cannot read Echidna display: {exc}"
            self._broken = True
            self._input_ready = False
            self._message("system", detail, "error")
            child.stdin.close()
            self.changed()
            # Let an executing turn finish. Drain its pipe so a full pipe cannot
            # prevent the CLI from observing EOF and releasing the project.
            while await child.stdout.read(65536):
                pass
        finally:
            code = await child.wait()
            await stderr
            diagnosis = next((m["text"] for m in reversed(self._messages) if m["state"] in ("error", "diagnostic")), None)
            if code:
                self._message("system", f"Echidna exited with status {code}.", "error")
            if self._draft and self._draft["state"] == "draft":
                self._draft["state"] = "interrupted"
            self._draft = None
            self._input_ready = False
            self.effective_scope = None
            if not self._started.done():
                self._started.set_exception(RuntimeError(detail or diagnosis or f"Echidna exited before startup (status {code})."))
            if self._paste and not self._paste.done():
                self._paste.set_result(False)
            await self._close_relay()
            self.changed()

    async def send(self, text):
        if not isinstance(text, str) or not text.strip():
            raise ValueError("Enter a message.")
        text = text.replace("\r\n", "\n")
        if "\r" in text or text == "/paste" or ("\n" in text and "/end" in text.split("\n")):
            raise ValueError("This message cannot be framed as one Echidna input.")
        async with self._lock:
            if not self.active or not self.ready:
                raise RuntimeError("Echidna is not ready for input.")
            self._input_ready = False
            self.changed()
            pipe = self._child.stdin
            if "\n" in text:
                self._paste = asyncio.get_running_loop().create_future()
                pipe.write(b"/paste\n")
                await pipe.drain()
                # A stopped CLI may reject paste mode. Never enqueue its body
                # before the CLI has explicitly selected the paste input path.
                if not await self._paste:
                    raise RuntimeError("Echidna did not accept paste mode.")
                self._paste = None
                data = text + "\n/end\n"
            else:
                data = text + "\n"
            if (text == "/agent reload" or text.startswith(("/agent reload ", "/agent use "))
                    or self._binding == "unavailable" and text in ("/resume", "/compact")):
                self._binding = "needed"
                self.agent_id = self.effective_scope = None
            self._message("user", text)
            if not text.startswith("/"):
                self.archive.title(self.session, text)
            pipe.write(data.encode())
            await pipe.drain()
            self.changed()

    async def _close_relay(self):
        if self._relay is not None:
            relay, self._relay = self._relay, None
            await asyncio.to_thread(relay.__exit__, None, None, None)

    async def close(self):
        if self._child:
            if self.active:
                # Piped Chat observes EOF at its next input boundary. Keep the
                # observation and relay alive through the current turn's writes.
                self._child.stdin.close()
            await self._reader
            self._child = self._reader = None
        await self._close_relay()
        self._token = None
