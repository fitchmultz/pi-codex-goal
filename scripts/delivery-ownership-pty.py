"""Capture real native Goal queue/bubble/editor behavior without a model or private UI APIs."""

import argparse
import fcntl
import json
import os
import pty
import re
import select
import signal
import struct
import termios
import time
from contextlib import suppress
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument(
    "--host", type=Path, required=True, help="Exact pi-coding-agent package directory"
)
parser.add_argument("--node", type=Path, required=True)
parser.add_argument(
    "--source", type=Path, default=Path(__file__).resolve().parent.parent
)
parser.add_argument("--output", type=Path, required=True)
parser.add_argument("--restore", action="store_true")
parser.add_argument("--tui-mode", choices=["regular", "fullscreen"], default="regular")
args = parser.parse_args()
out = args.output.resolve()
out.mkdir(parents=True, exist_ok=False)
for name in ["home", "project", "agent"]:
    (out / name).mkdir()
# Keep the isolated fullscreen probe clear of the Radius intro on hosts that still show it (Pi 1.9.1).
(out / "agent" / "settings.json").write_text(
    json.dumps({"radiusIntroShown": True}) + "\n"
)
trace = out / "events.jsonl"
command = [
    str(args.node),
    str(args.host / "dist/bundle/cli.js"),
    "--offline",
    "--no-approve",
    "-ne",
    "-ns",
    "-np",
    "-nc",
    "--no-themes",
    "--no-mcp",
    "-nbt",
    "--tui-mode",
    args.tui_mode,
    "-e",
    str(Path(__file__).resolve().with_name("delivery-ownership-provider.ts")),
    "-e",
    str(args.source / "extensions/index.ts"),
    "--model",
    "goal-proof/offline",
    "--session-dir",
    str(out / "sessions"),
]
env = {
    "PATH": str(args.node.parent) + ":/usr/bin:/bin",
    "HOME": str(out / "home"),
    "PI_CODING_AGENT_DIR": str(out / "agent"),
    "PI_OFFLINE": "1",
    "TERM": "xterm-256color",
    "GOAL_PROOF_TRACE": str(trace),
    "PI_PACKAGE_DIR": str(args.host),
}
(out / "invocation.json").write_text(
    json.dumps({"argv": command, "env": env}, indent=2) + "\n"
)
raw = bytearray()
phase_start = 0
reaped_status = None


class TraceReader:
    """Read appended trace JSONL lines from an incremental byte offset."""

    def __init__(self, path):
        self.path = path
        self.offset = 0
        self.partial = b""
        self.events = []

    def read_new(self):
        try:
            with self.path.open("rb") as handle:
                handle.seek(0, os.SEEK_END)
                if handle.tell() < self.offset:
                    self.offset = 0
                    self.partial = b""
                    self.events = []
                handle.seek(self.offset)
                chunk = handle.read()
        except FileNotFoundError:
            return False
        if not chunk:
            return False
        self.offset += len(chunk)
        lines = (self.partial + chunk).split(b"\n")
        self.partial = lines.pop()
        for line in lines:
            if line.strip():
                self.events.append(json.loads(line))
        return True

    def all(self):
        self.read_new()
        return self.events


trace_reader = TraceReader(trace)


def stop_child(pid):
    global reaped_status
    if reaped_status is not None:
        return reaped_status
    ended, status = os.waitpid(pid, os.WNOHANG)
    if ended:
        reaped_status = status
        return status
    with suppress(ProcessLookupError):
        os.kill(pid, signal.SIGTERM)
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline:
        ended, status = os.waitpid(pid, os.WNOHANG)
        if ended:
            reaped_status = status
            return status
        time.sleep(0.05)
    with suppress(ProcessLookupError):
        os.kill(pid, signal.SIGKILL)
    reaped_status = os.waitpid(pid, 0)[1]
    return reaped_status


def pump(seconds, predicate=None):
    until = time.monotonic() + seconds
    while True:
        if predicate is not None and predicate():
            return True
        now = time.monotonic()
        if now >= until:
            return False if predicate is not None else None
        timeout = min(0.01 if predicate is not None else 0.05, until - now)
        if select.select([fd], [], [], timeout)[0]:
            try:
                data = os.read(fd, 65536)
            except OSError:
                return predicate() if predicate is not None else None
            if not data:
                return predicate() if predicate is not None else None
            raw.extend(data)
            # Respond only to terminal capability queries.
            if b"\x1b[6n" in data:
                os.write(fd, b"\x1b[1;1R")
            if b"\x1b[c" in data:
                os.write(fd, b"\x1b[?1;2c")
        trace_reader.read_new()
        if predicate is not None and predicate():
            return True


def capture(name):
    global phase_start
    (out / (name + ".ansi")).write_bytes(raw[phase_start:])
    phase_start = len(raw)


def events():
    return trace_reader.all()


def wait_for(predicate, label):
    until = time.monotonic() + 30
    while time.monotonic() < until:
        if predicate():
            return
        remaining = until - time.monotonic()
        if remaining <= 0:
            break
        if pump(min(0.1, remaining), predicate):
            return
    raise RuntimeError("Timed out waiting for " + label + "; inspect " + str(out))


def send(text):
    os.write(fd, text.encode() + b"\x1b[13u")


def wait_for_exit(timeout):
    global reaped_status
    until = time.monotonic() + timeout
    while time.monotonic() < until:
        if select.select([fd], [], [], 0.02)[0]:
            try:
                data = os.read(fd, 65536)
            except OSError:
                data = b""
            if data:
                raw.extend(data)
        ended, status = os.waitpid(pid, os.WNOHANG)
        if ended:
            reaped_status = status
            return status
    return None


pid, fd = pty.fork()
if pid == 0:
    os.chdir(out / "project")
    os.execve(command[0], command, env)

try:
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 50, 140, 0, 0))
    wait_for(
        lambda: any(e["type"] == "ready" for e in events()), "native session_start"
    )
    pump(0.5)
    capture("startup")
    send("/goal Verify native offline delivery ownership")
    wait_for(
        lambda: any(e.get("phase") == "held" for e in events()), "held provider request"
    )
    pump(0.5)
    capture("working")
    send("/goal pause")
    wait_for(lambda: b"Goal marked paused." in raw, "paused goal confirmation")
    send("/goal resume")
    wait_for(
        lambda: b"Goal follow-up queued." in raw,
        "resumed goal confirmation",
    )
    pump(0.5)
    capture("queued-control")
    # Queue real input using native Alt+Enter. Goal controls must not share its row.
    os.write(fd, b"KEEP_QUEUED_NATIVE_USER\x1b[13;3u")
    wait_for(
        lambda: b"Follow-up: KEEP_QUEUED_NATIVE_USER" in raw,
        "native genuine follow-up row",
    )
    capture("queued")
    if args.restore:
        os.write(fd, b"KEEP_EXISTING_EDITOR_DRAFT")
        wait_for(
            lambda: b"KEEP_EXISTING_EDITOR_DRAFT" in raw,
            "editor draft rendered",
        )
        restored_from = len(raw)
        os.write(
            fd, b"\x1b[1;3A"
        )  # native Alt+Up, not a call to a private restore method
        wait_for(
            lambda: len(raw) > restored_from,
            "queued follow-up restored to editor",
        )
        os.write(fd, b"\x1b[121;6u")  # supported extension shortcut: ctrl+shift+y
        wait_for(
            lambda: any(e["type"] == "editor-snapshot" for e in events()),
            "editor snapshot",
        )
        capture("restored-editor")
        os.write(fd, b"\x1b[13u")
        pump(0.5)
        capture("resubmitted")
    send("/proof-release")
    wait_for(
        lambda: any(e["type"] == "settled" for e in events()), "native final settlement"
    )
    pump(0.5)
    capture("delivered")
    send("/quit")
    wait_for_exit(1.5)
finally:
    exit_code = None
    try:
        exit_code = os.waitstatus_to_exitcode(stop_child(pid))
    finally:
        os.close(fd)
        (out / "process-result.json").write_text(
            json.dumps({"exitCode": exit_code}) + "\n"
        )
        (out / "terminal.ansi").write_bytes(raw)

ansi = re.compile(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))")
queued_control = ansi.sub("", (out / "queued-control.ansi").read_text(errors="replace"))
queued = ansi.sub("", (out / "queued.ansi").read_text(errors="replace"))
delivered = ansi.sub("", (out / "delivered.ansi").read_text(errors="replace"))
editor = [e["text"] for e in events() if e["type"] == "editor-snapshot"]
providers = [e["messages"] for e in events() if e["type"] == "provider"]
provider_text = json.dumps(providers)
forbidden = re.compile(r"<pi_goal_(?:delivery|continuation)\b")
journals = [
    json.loads(line)
    for path in (out / "sessions").glob("*.jsonl")
    for line in path.read_text().splitlines()
]
content = [
    entry.get("content", entry.get("message", {}).get("content"))
    for entry in journals
    if entry["type"] in ("message", "custom_message")
]
report = {
    "automatedFollowUpRow": "Follow-up:" in queued_control,
    "genuineFollowUpRow": "Follow-up: KEEP_QUEUED_NATIVE_USER" in queued,
    "opaqueTerminalText": bool(
        forbidden.search(ansi.sub("", raw.decode(errors="replace")))
    ),
    "opaqueProviderText": bool(forbidden.search(provider_text)),
    "opaqueSavedContent": bool(forbidden.search(json.dumps(content))),
    "genuineInputReachedProvider": "KEEP_QUEUED_NATIVE_USER" in provider_text,
    "restoredEditor": editor,
    "restorationAttempted": args.restore,
    "exitCode": exit_code,
}
report["acceptancePassed"] = (
    not report["automatedFollowUpRow"]
    and report["genuineFollowUpRow"]
    and not report["opaqueTerminalText"]
    and not report["opaqueProviderText"]
    and not report["opaqueSavedContent"]
    and report["genuineInputReachedProvider"]
    and report["exitCode"] == 0
    and (
        not args.restore
        or (
            len(editor) == 1
            and "KEEP_QUEUED_NATIVE_USER" in editor[0]
            and "KEEP_EXISTING_EDITOR_DRAFT" in editor[0]
            and "untrusted_objective" not in editor[0]
        )
    )
)
(out / "report.json").write_text(json.dumps(report, indent=2) + "\n")
print(json.dumps(report, indent=2))
if not report["acceptancePassed"]:
    raise SystemExit(1)
