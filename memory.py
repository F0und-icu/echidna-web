"""Human edits to the current project's scoped Markdown Core Memory."""

import errno
import fcntl
import hashlib
import os
import re
import secrets
import stat
from contextlib import ExitStack
from pathlib import Path


class MemoryConflict(ValueError):
    """The document changed or Echidna currently holds its project writer lock."""


_DIR = os.O_RDONLY | os.O_DIRECTORY


def _open(stack, name, flags, parent=None):
    try:
        fd = os.open(name, flags | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600, dir_fd=parent)
    except OSError as exc:
        if exc.errno in (errno.ENOTDIR, errno.ELOOP):
            raise ValueError("Memory paths must use real directories and regular files.") from exc
        raise
    stack.callback(os.close, fd)
    if not (flags & os.O_DIRECTORY) and not stat.S_ISREG(os.fstat(fd).st_mode):
        raise ValueError("Memory access requires a regular file.")
    return fd


def _memory_directory(stack, control, components, create=False):
    parent = control
    for component in components:
        try:
            child = _open(stack, component, _DIR, parent)
        except FileNotFoundError:
            if not create:
                return None
            os.mkdir(component, mode=0o700, dir_fd=parent)
            os.fsync(parent)
            child = _open(stack, component, _DIR, parent)
        parent = child
    return parent


def _replace(directory, body, existing):
    temporary = f".core-{secrets.token_hex(16)}.tmp"
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=directory)
    try:
        with os.fdopen(fd, "wb") as file:
            if existing:
                mode = os.stat("core.md", dir_fd=directory, follow_symlinks=False).st_mode
                if not stat.S_ISREG(mode):
                    raise ValueError("Core Memory must be a regular file.")
                os.fchmod(file.fileno(), stat.S_IMODE(mode))
            file.write(body)
            file.flush()
            os.fsync(file.fileno())
        os.replace(temporary, "core.md", src_dir_fd=directory, dst_dir_fd=directory)
    except BaseException:
        os.unlink(temporary, dir_fd=directory)
        raise
    os.fsync(directory)


class Memory:
    def __init__(self, project_path, max_core_bytes):
        self.project = Path(project_path).resolve(strict=True)
        if type(max_core_bytes) is not int or max_core_bytes <= 0:
            raise ValueError("The configured Core Memory byte limit must be a positive integer.")
        self.max_core_bytes = max_core_bytes

    def _control(self, stack):
        root = _open(stack, self.project, _DIR)
        names = []
        for name in (".echidna", ".cyber-agent"):
            try:
                os.stat(name, dir_fd=root, follow_symlinks=False)
            except FileNotFoundError:
                continue
            names.append(name)
        if len(names) != 1:
            raise ValueError("Select an initialized Echidna project with one control directory.")
        control = _open(stack, names[0], _DIR, root)
        try:
            _open(stack, "project.toml", os.O_RDONLY, control)
        except FileNotFoundError as exc:
            raise ValueError("The selected Echidna project has no project.toml.") from exc
        return control

    @staticmethod
    def _components(scope, agent_id):
        if scope == "project":
            return ("memory",)
        if scope != "agent":
            raise ValueError("Unknown memory scope.")
        if agent_id is None:
            return ()
        if not isinstance(agent_id, str) or not re.fullmatch(r"[a-z0-9_-][a-z0-9_.-]{0,63}", agent_id):
            raise ValueError("Invalid bound Agent ID.")
        return ("memory", "agents", agent_id)

    def _body(self, directory):
        if directory is None:
            return None
        with ExitStack() as stack:
            try:
                fd = _open(stack, "core.md", os.O_RDONLY, directory)
            except FileNotFoundError:
                return None
            size = os.fstat(fd).st_size
            self._check_size(size)
            with os.fdopen(fd, "rb", closefd=False) as file:
                body = file.read(size + 1)
            if len(body) != size:
                raise MemoryConflict("Core Memory changed while reading. Reload the document.")
            return body

    def _check_size(self, size):
        if size > self.max_core_bytes:
            raise ValueError(f"Core Memory exceeds the configured limit of {self.max_core_bytes} UTF-8 bytes.")

    def _view(self, scope, effective_scope, components, body):
        writable = bool(components) and scope == effective_scope
        present = body is not None
        # Bind even an absent-file revision to its namespace: a draft opened under
        # Agent A must fail its compare-and-swap after the operator switches to B.
        identity = os.fsencode(self.project.joinpath(*components))
        revision = hashlib.sha256(identity + (b"\0+" + body if present else b"\0-")).hexdigest()
        result = {"scope": scope, "available": present or writable, "writable": writable,
                  "present": present, "text": body.decode("utf-8") if present else "", "revision": revision}
        if not components:
            result["reason"] = "No Agent is bound to this session."
        elif not writable:
            result["reason"] = ("This scope is read-only in the current session." if present else
                                "This scope has no core.md and is read-only in the current session.")
        return result

    def read(self, scope, agent_id, effective_scope):
        components = self._components(scope, agent_id)
        body = None
        if components:
            with ExitStack() as stack:
                control = self._control(stack)
                directory = _memory_directory(stack, control, components)
                body = self._body(directory)
        return self._view(scope, effective_scope, components, body)

    def write(self, scope, agent_id, effective_scope, text, revision):
        components = self._components(scope, agent_id)
        if not components or scope != effective_scope:
            raise ValueError("Only Core Memory in the session's current scope is writable.")
        if not isinstance(text, str) or not isinstance(revision, str):
            raise ValueError("Expected UTF-8 text and the revision returned by the memory view.")
        body = text.encode("utf-8")
        self._check_size(len(body))
        with ExitStack() as stack:
            control = self._control(stack)
            # APFS can return ENOENT to a simultaneous first O_CREAT|O_NOFOLLOW
            # open. Exclusive creation identifies exactly which caller opens the existing inode.
            try:
                lock = _open(stack, "writer.lock", os.O_RDWR | os.O_CREAT | os.O_EXCL, control)
            except FileExistsError:
                lock = _open(stack, "writer.lock", os.O_RDWR, control)
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError as exc:
                raise MemoryConflict("The project writer is busy. Try saving again after it finishes.") from exc
            directory = _memory_directory(stack, control, components)
            previous = self._body(directory)
            current = self._view(scope, effective_scope, components, previous)
            if current["revision"] != revision:
                raise MemoryConflict("Core Memory has changed. Review the current document before saving.")
            if previous == body:
                return current
            if directory is None:
                directory = _memory_directory(stack, control, components, create=True)
            _replace(directory, body, previous is not None)
            return self._view(scope, effective_scope, components, self._body(directory))
