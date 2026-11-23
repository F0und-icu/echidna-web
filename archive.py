"""Local display observations for one project. The CLI owns session transcripts."""

import json
import os
import sqlite3
import stat
import uuid
from datetime import datetime, timezone
from pathlib import Path

from capture import display_headers


_SCHEMA = """
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY, title TEXT, updated TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS requests (
    session TEXT NOT NULL REFERENCES sessions(id), id TEXT NOT NULL,
    role TEXT NOT NULL, state TEXT NOT NULL, time TEXT NOT NULL,
    detail_revision INTEGER NOT NULL DEFAULT 0,
    method TEXT, path TEXT, headers TEXT NOT NULL DEFAULT '{}', body TEXT,
    PRIMARY KEY (session, id)
);
CREATE TABLE IF NOT EXISTS usages (
    session TEXT NOT NULL REFERENCES sessions(id), audit_id TEXT NOT NULL, request_id TEXT,
    time TEXT NOT NULL, role TEXT NOT NULL, counts TEXT NOT NULL,
    PRIMARY KEY (session, audit_id),
    FOREIGN KEY (session, request_id) REFERENCES requests(session, id)
);
"""


def _now():
    return datetime.now(timezone.utc).isoformat()


class Archive:
    def __init__(self, path):
        path = Path(path)
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        directory = path.parent.lstat()
        if not stat.S_ISDIR(directory.st_mode) or directory.st_mode & 0o077:
            raise ValueError("The display cache requires a private directory (mode 0700).")
        # SQLite opens its file by name. Reserve it with private permissions before
        # connecting, so neither the database nor its journals start out world-readable.
        fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
        try:
            if not stat.S_ISREG(os.fstat(fd).st_mode):
                raise ValueError("The display database must be a regular file.")
            os.fchmod(fd, 0o600)
        finally:
            os.close(fd)
        self._db = sqlite3.connect(path, isolation_level=None)
        self._db.row_factory = sqlite3.Row
        try:
            self._db.executescript(_SCHEMA)
        except sqlite3.Error:
            self._db.close()
            raise

    def close(self):
        self._db.close()

    def session(self, id):
        self._db.execute("""
            INSERT INTO sessions (id, updated) VALUES (?, ?)
            ON CONFLICT(id) DO UPDATE SET updated = excluded.updated
        """, (id, _now()))

    def title(self, session, text):
        preview = " ".join(text.split())
        if preview:
            title = preview if len(preview) <= 52 else preview[:51] + "…"
            updated = self._db.execute("UPDATE sessions SET title = coalesce(title, ?), updated = ? WHERE id = ?",
                                       (title, _now(), session))
            if updated.rowcount != 1:
                raise KeyError("Unknown session.")

    def recents(self):
        rows = self._db.execute("SELECT id, coalesce(title, id) AS title, updated FROM sessions "
                                "ORDER BY updated DESC, rowid DESC")
        return [dict(row) for row in rows]

    def add_request(self, session, role, state, time):
        request_id = uuid.uuid4().hex
        self._db.execute("INSERT INTO requests (session, id, role, state, time) VALUES (?, ?, ?, ?, ?)",
                         (session, request_id, role, state, time))
        return request_id

    def capture(self, session, id, wire):
        result = self._db.execute("""
            UPDATE requests SET body = ?, method = ?, path = ?, headers = ?, detail_revision = detail_revision + 1
            WHERE session = ? AND id = ?
        """, (wire["body"], wire["method"], wire["path"], json.dumps(display_headers(wire["headers"])), session, id))
        if result.rowcount != 1:
            raise KeyError("Unknown request in this session.")

    def sample(self, session, id, state):
        result = self._db.execute("UPDATE requests SET state = ? WHERE session = ? AND id = ?", (state, session, id))
        if result.rowcount != 1:
            raise KeyError("Unknown request in this session.")

    def requests(self, session):
        rows = self._db.execute("""
            SELECT id, role, state, time, detail_revision FROM requests WHERE session = ? ORDER BY rowid
        """, (session,))
        return [dict(row) for row in rows]

    def request(self, session, id):
        row = self._db.execute("""
            SELECT id, role, state, time, detail_revision, body, method, path, headers
            FROM requests WHERE session = ? AND id = ?
        """, (session, id)).fetchone()
        if row is None:
            return None
        detail = dict(row)
        detail["headers"] = json.loads(detail["headers"])
        return detail

    def usage(self, session, audit_id, request_id, time, role, counts):
        # Optional counters may be absent. Preserve zero and unknown separately.
        usage = {key: counts[key] for key in ("input_tokens", "output_tokens")}
        for key in ("cached_input_tokens", "reasoning_output_tokens"):
            if key in counts:
                usage[key] = counts[key]
        self._db.execute("""
            INSERT INTO usages (session, audit_id, request_id, time, role, counts) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(session, audit_id) DO UPDATE SET request_id = excluded.request_id, time = excluded.time,
                role = excluded.role, counts = excluded.counts
        """, (session, audit_id, request_id, time, role, json.dumps(usage)))

    def usages(self, session):
        rows = self._db.execute("SELECT audit_id, request_id, time, role, counts FROM usages "
                                "WHERE session = ? ORDER BY rowid", (session,))
        result = []
        for row in rows:
            observation = dict(row)
            observation.update(json.loads(observation.pop("counts")))
            result.append(observation)
        return result
