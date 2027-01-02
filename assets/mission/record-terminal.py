"""Run inside the owning worker's PTY. Record terminal output from startup to exit."""
import os
import shlex
import sys

if len(sys.argv) < 3 or not os.path.isabs(sys.argv[1]):
    sys.exit("Usage: record-terminal.py ABSOLUTE_NEW_LOG PROGRAM [ARG ...]")
if not os.isatty(0) or not os.isatty(1):
    sys.exit("Launch the recorder inside a PTY.")
if sys.platform not in ("darwin", "linux"):
    sys.exit("Terminal recording requires macOS script or Linux util-linux script.")

# Reserve a new private file. script opens the descriptor so a second attempt
# cannot overwrite a previous recording, even when the requested paths match.
fd = os.open(sys.argv[1], os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
os.set_inheritable(fd, True)
log = f"/dev/fd/{fd}"
command = sys.argv[2:]
if sys.platform == "darwin":
    args = ["script", "-q", "-F", log, *command]
else:
    os.environ["SHELL"] = "/bin/sh"
    args = ["script", "--quiet", "--flush", "--return", "--command",
            "exec " + shlex.join(command), log]
os.execv("/usr/bin/script", args)
