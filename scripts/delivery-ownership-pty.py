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
from typing import Any

from pty_pump import PtyPump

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
phase_start = 0
reaped_status: int | None = None


def parse_json_object(raw_line: bytes | str, source: Path) -> dict[str, Any]:
    parsed: object = json.loads(raw_line)
    if not isinstance(parsed, dict):
        raise ValueError(
            f"Expected JSON object in {source}, got {type(parsed).__name__}"
        )
    validated: dict[str, Any] = {}
    for key, value in parsed.items():
        if not isinstance(key, str):
            raise ValueError(
                f"Expected string keys in {source}, got {type(key).__name__}"
            )
        validated[key] = value
    return validated


def require_str(event: dict[str, Any], key: str) -> str:
    value: object = event.get(key)
    if not isinstance(value, str):
        raise ValueError(f"Expected string for {key!r}, got {type(value).__name__}")
    return value


def require_object_list(event: dict[str, Any], key: str) -> list[dict[str, Any]]:
    value: object = event.get(key)
    if not isinstance(value, list):
        raise ValueError(f"Expected list for {key!r}, got {type(value).__name__}")
    validated: list[dict[str, Any]] = []
    for index, item in enumerate(value):
        if not isinstance(item, dict):
            raise ValueError(
                f"Expected object at {key!r}[{index}], got {type(item).__name__}"
            )
        entry: dict[str, Any] = {}
        for item_key, item_value in item.items():
            if not isinstance(item_key, str):
                raise ValueError(
                    f"Expected string keys at {key!r}[{index}], got {type(item_key).__name__}"
                )
            entry[item_key] = item_value
        validated.append(entry)
    return validated


class TraceReader:
    """Read appended trace JSONL lines from an incremental byte offset."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self.offset = 0
        self.partial = b""
        self.events: list[dict[str, Any]] = []

    def read_new(self) -> bool:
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
                self.events.append(parse_json_object(line, self.path))
        return True

    def all(self) -> list[dict[str, Any]]:
        self.read_new()
        return self.events


trace_reader = TraceReader(trace)


def stop_child(pid: int) -> int:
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


def capture(name: str) -> None:
    global phase_start
    (out / (name + ".ansi")).write_bytes(raw[phase_start:])
    phase_start = len(raw)


def events() -> list[dict[str, Any]]:
    return trace_reader.all()


def send(text: str) -> None:
    os.write(fd, text.encode() + b"\x1b[13u")


def wait_for_exit(timeout: float) -> int | None:
    global reaped_status
    until = time.monotonic() + timeout
    while time.monotonic() < until:
        if select.select([fd], [], [], 0.02)[0]:
            terminal.read()
        ended, status = os.waitpid(pid, os.WNOHANG)
        if ended:
            reaped_status = status
            return status
    return None


pid, fd = pty.fork()
if pid == 0:
    os.chdir(out / "project")
    os.execve(command[0], command, env)

terminal = PtyPump(fd, out)
raw = terminal.raw

try:
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 50, 140, 0, 0))
    terminal.wait_for(
        lambda: any(e["type"] == "ready" for e in events()), "native session_start"
    )
    terminal.pump(0.5)
    capture("startup")
    send("/goal Verify native offline delivery ownership")
    terminal.wait_for(
        lambda: any(e.get("phase") == "held" for e in events()), "held provider request"
    )
    terminal.pump(0.5)
    capture("working")
    send("/goal pause")
    terminal.wait_for(lambda: b"Goal marked paused." in raw, "paused goal confirmation")
    send("/goal resume")
    terminal.wait_for(
        lambda: b"Goal follow-up queued." in raw,
        "resumed goal confirmation",
    )
    terminal.pump(0.5)
    capture("queued-control")
    # Queue real input using native Alt+Enter. Goal controls must not share its row.
    os.write(fd, b"KEEP_QUEUED_NATIVE_USER\x1b[13;3u")
    terminal.wait_for(
        lambda: b"Follow-up: KEEP_QUEUED_NATIVE_USER" in raw,
        "native genuine follow-up row",
    )
    capture("queued")
    if args.restore:
        os.write(fd, b"KEEP_EXISTING_EDITOR_DRAFT")
        terminal.wait_for(
            lambda: b"KEEP_EXISTING_EDITOR_DRAFT" in raw,
            "editor draft rendered",
        )
        restored_from = len(raw)
        os.write(
            fd, b"\x1b[1;3A"
        )  # native Alt+Up, not a call to a private restore method
        terminal.wait_for(
            lambda: len(raw) > restored_from,
            "queued follow-up restored to editor",
        )
        os.write(fd, b"\x1b[121;6u")  # supported extension shortcut: ctrl+shift+y
        terminal.wait_for(
            lambda: any(e["type"] == "editor-snapshot" for e in events()),
            "editor snapshot",
        )
        capture("restored-editor")
        os.write(fd, b"\x1b[13u")
        terminal.pump(0.5)
        capture("resubmitted")
    send("/proof-release")
    terminal.wait_for(
        lambda: any(e["type"] == "settled" for e in events()), "native final settlement"
    )
    terminal.pump(0.5)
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
editor = [
    require_str(e, "text") for e in events() if e.get("type") == "editor-snapshot"
]
providers = [
    require_object_list(e, "messages") for e in events() if e.get("type") == "provider"
]
provider_text = json.dumps(providers)
forbidden = re.compile(r"<pi_goal_(?:delivery|continuation)\b")
journals = [
    parse_json_object(line, path)
    for path in (out / "sessions").glob("*.jsonl")
    for line in path.read_text().splitlines()
    if line.strip()
]
content: list[Any] = []
for entry in journals:
    if entry.get("type") in ("message", "custom_message"):
        message_dict: dict[str, Any] | None = None
        if "message" in entry:
            raw_message: object = entry["message"]
            if not isinstance(raw_message, dict):
                raise ValueError(
                    f"Expected object 'message' in journal entry, got {type(raw_message).__name__}"
                )
            message_dict = raw_message
        if "content" in entry:
            content.append(entry["content"])
        else:
            if message_dict is None:
                raise ValueError(
                    "Expected 'content' or object 'message' in journal entry"
                )
            content.append(message_dict.get("content"))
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
