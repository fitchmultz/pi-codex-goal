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
import sys
import termios
import time
from collections.abc import Callable, Generator, Mapping, Sequence
from contextlib import contextmanager, suppress
from dataclasses import dataclass
from pathlib import Path
from types import FrameType
from typing import Literal

try:
    from scripts.pty_pump import PtyPump, write_all
except ModuleNotFoundError:
    from pty_pump import PtyPump, write_all

PROG = "delivery-ownership-pty"
ANSI_ESCAPE = re.compile(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))")
FORBIDDEN_MARKER = re.compile(r"<pi_goal_(?:delivery|continuation)\b")
HANDLED_SIGNALS: tuple[signal.Signals, ...] = (signal.SIGTERM, signal.SIGHUP)
TEARDOWN_SIGNALS: tuple[signal.Signals, ...] = (*HANDLED_SIGNALS, signal.SIGINT)

type SignalHandler = Callable[[int, FrameType | None], object] | int | None


class ProbeArgumentError(ValueError):
    """Raised when CLI inputs or required filesystem paths are invalid."""


class SignalInterruptedError(BaseException):
    """Raised by installed POSIX signal handlers to unwind and clean up."""

    def __init__(self, signum: int) -> None:
        super().__init__(f"Interrupted by signal {signum}")
        self.signum = signum


@dataclass(frozen=True, slots=True)
class ProbeConfig:
    host: Path
    node: Path
    source: Path
    output: Path
    restore: bool
    tui_mode: Literal["regular", "fullscreen"]


@dataclass(frozen=True, slots=True)
class ReadyEvent:
    kind: Literal["ready"] = "ready"


@dataclass(frozen=True, slots=True)
class SettledEvent:
    kind: Literal["settled"] = "settled"


@dataclass(frozen=True, slots=True)
class EditorSnapshotEvent:
    text: str


@dataclass(frozen=True, slots=True)
class ProviderEvent:
    phase: str | None
    messages: tuple[dict[str, object], ...]


@dataclass(frozen=True, slots=True)
class OtherTraceEvent:
    event_type: str


type TraceEvent = (
    ReadyEvent | SettledEvent | EditorSnapshotEvent | ProviderEvent | OtherTraceEvent
)


@dataclass(frozen=True, slots=True)
class JournalContentEntry:
    entry_type: Literal["message", "custom_message"]
    content: object


@dataclass(frozen=True, slots=True)
class ProbeReport:
    automated_follow_up_row: bool
    genuine_follow_up_row: bool
    opaque_terminal_text: bool
    opaque_provider_text: bool
    opaque_saved_content: bool
    genuine_input_reached_provider: bool
    restored_editor: tuple[str, ...]
    restoration_attempted: bool
    exit_code: int | None
    acceptance_passed: bool

    def to_json_dict(self) -> dict[str, object]:
        return {
            "automatedFollowUpRow": self.automated_follow_up_row,
            "genuineFollowUpRow": self.genuine_follow_up_row,
            "opaqueTerminalText": self.opaque_terminal_text,
            "opaqueProviderText": self.opaque_provider_text,
            "opaqueSavedContent": self.opaque_saved_content,
            "genuineInputReachedProvider": self.genuine_input_reached_provider,
            "restoredEditor": list(self.restored_editor),
            "restorationAttempted": self.restoration_attempted,
            "exitCode": self.exit_code,
            "acceptancePassed": self.acceptance_passed,
        }


def _as_json_object(value: object, context: str) -> dict[str, object]:
    if not isinstance(value, dict):
        raise ValueError(
            f"Expected JSON object in {context}, got {type(value).__name__}"
        )
    validated: dict[str, object] = {}
    for key, item in value.items():
        if not isinstance(key, str):
            raise ValueError(
                f"Expected string key in {context}, got {type(key).__name__}"
            )
        validated[key] = item
    return validated


def parse_json_object(raw_line: bytes | str, source: Path) -> dict[str, object]:
    try:
        parsed: object = json.loads(raw_line)
    except json.JSONDecodeError as error:
        raise ValueError(f"Invalid JSON in {source}: {error.msg}") from error
    return _as_json_object(parsed, str(source))


def _require_str(mapping: Mapping[str, object], key: str, source: Path) -> str:
    value = mapping.get(key)
    if not isinstance(value, str):
        raise ValueError(
            f"Expected string for {key!r} in {source}, got {type(value).__name__}"
        )
    return value


def _require_object_tuple(
    mapping: Mapping[str, object], key: str, source: Path
) -> tuple[dict[str, object], ...]:
    value = mapping.get(key)
    if not isinstance(value, list):
        raise ValueError(
            f"Expected list for {key!r} in {source}, got {type(value).__name__}"
        )
    validated: list[dict[str, object]] = []
    for index, item in enumerate(value):
        validated.append(_as_json_object(item, f"{key!r}[{index}] in {source}"))
    return tuple(validated)


def parse_trace_event(raw_line: bytes | str, source: Path) -> TraceEvent:
    event = parse_json_object(raw_line, source)
    event_type = _require_str(event, "type", source)
    if event_type == "ready":
        return ReadyEvent()
    if event_type == "settled":
        return SettledEvent()
    if event_type == "editor-snapshot":
        return EditorSnapshotEvent(text=_require_str(event, "text", source))
    if event_type == "provider":
        raw_phase = event.get("phase")
        if raw_phase is not None and not isinstance(raw_phase, str):
            raise ValueError(
                f"Expected string or null for 'phase' in {source}, got {type(raw_phase).__name__}"
            )
        return ProviderEvent(
            phase=raw_phase,
            messages=_require_object_tuple(event, "messages", source),
        )
    return OtherTraceEvent(event_type=event_type)


def parse_journal_entry(raw_line: str, source: Path) -> JournalContentEntry | None:
    entry = parse_json_object(raw_line, source)
    raw_type = entry.get("type")
    entry_type: Literal["message", "custom_message"]
    if raw_type == "message":
        entry_type = "message"
    elif raw_type == "custom_message":
        entry_type = "custom_message"
    else:
        return None
    message_dict: dict[str, object] | None = None
    if "message" in entry:
        message_dict = _as_json_object(
            entry["message"], f"journal entry 'message' in {source}"
        )
    if "content" in entry:
        return JournalContentEntry(entry_type=entry_type, content=entry["content"])
    if message_dict is None:
        raise ValueError(
            f"Expected 'content' or object 'message' in journal entry in {source}"
        )
    return JournalContentEntry(
        entry_type=entry_type, content=message_dict.get("content")
    )


class TraceReader:
    """Read appended trace JSONL lines from an incremental byte offset."""

    __slots__ = ("events", "offset", "partial", "path")

    def __init__(self, path: Path) -> None:
        self.path = path
        self.offset = 0
        self.partial = b""
        self.events: list[TraceEvent] = []

    def read_new(self) -> bool:
        truncated = False
        base_offset = self.offset
        base_partial = self.partial
        try:
            with self.path.open("rb") as handle:
                handle.seek(0, os.SEEK_END)
                if handle.tell() < base_offset:
                    truncated = True
                    base_offset = 0
                    base_partial = b""
                handle.seek(base_offset)
                chunk = handle.read()
        except FileNotFoundError:
            return False
        if not chunk:
            if truncated:
                self.offset = 0
                self.partial = b""
                self.events = []
            return False
        lines = (base_partial + chunk).split(b"\n")
        next_partial = lines.pop()
        parsed_events = [
            parse_trace_event(line, self.path) for line in lines if line.strip()
        ]
        self.offset = base_offset + len(chunk)
        self.partial = next_partial
        if truncated:
            self.events = parsed_events
        else:
            self.events.extend(parsed_events)
        return True

    def all(self) -> list[TraceEvent]:
        self.read_new()
        return self.events


class ProbeSession:
    """Own the child PTY process, file descriptor, trace reader, and signal cleanup."""

    __slots__ = (
        "_evidence_written",
        "_fd_closed",
        "_previous_handlers",
        "_previous_sigmask",
        "fd",
        "out",
        "phase_start",
        "pid",
        "reaped_status",
        "terminal",
        "trace_reader",
    )

    def __init__(
        self,
        out: Path,
        trace_reader: TraceReader,
        pid: int,
        fd: int,
        *,
        previous_sigmask: set[int] | None = None,
    ) -> None:
        self.out = out
        self.trace_reader = trace_reader
        self.pid = pid
        self.fd = fd
        self.terminal = PtyPump(fd, out)
        self.reaped_status: int | None = None
        self.phase_start = 0
        self._fd_closed = False
        self._evidence_written = False
        self._previous_handlers: dict[signal.Signals, SignalHandler] = {}
        self._previous_sigmask: set[int] | None = previous_sigmask

    def install_signal_handlers(self) -> None:
        def _handle_signal(signum: int, _frame: FrameType | None) -> None:
            raise SignalInterruptedError(signum)

        for sig in HANDLED_SIGNALS:
            self._previous_handlers[sig] = signal.signal(sig, _handle_signal)

    @contextmanager
    def unblock_signals(self) -> Generator[None]:
        if self._previous_sigmask is None:
            yield
            return
        signal.pthread_sigmask(signal.SIG_SETMASK, self._previous_sigmask)
        try:
            yield
        finally:
            signal.pthread_sigmask(signal.SIG_BLOCK, TEARDOWN_SIGNALS)

    def _restore_signal_handlers(
        self, saved_teardown_handlers: Mapping[signal.Signals, SignalHandler]
    ) -> None:
        for sig in TEARDOWN_SIGNALS:
            if sig in self._previous_handlers:
                signal.signal(sig, self._previous_handlers[sig])
            elif sig in saved_teardown_handlers:
                signal.signal(sig, saved_teardown_handlers[sig])
        self._previous_handlers.clear()

    def _signal_child_group(self, sig: signal.Signals) -> None:
        try:
            os.killpg(self.pid, sig)
        except (ProcessLookupError, PermissionError):
            with suppress(ProcessLookupError, PermissionError):
                os.kill(self.pid, sig)

    def stop_child(self) -> int:
        if self.reaped_status is not None:
            return self.reaped_status
        ended, status = os.waitpid(self.pid, os.WNOHANG)
        if ended:
            self.reaped_status = status
            return status
        self._signal_child_group(signal.SIGTERM)
        deadline = time.monotonic() + 3.0
        while time.monotonic() < deadline:
            ended, status = os.waitpid(self.pid, os.WNOHANG)
            if ended:
                self.reaped_status = status
                return status
            time.sleep(0.05)
        self._signal_child_group(signal.SIGKILL)
        self.reaped_status = os.waitpid(self.pid, 0)[1]
        return self.reaped_status

    def capture(self, name: str) -> None:
        (self.out / f"{name}.ansi").write_bytes(self.terminal.raw[self.phase_start :])
        self.phase_start = len(self.terminal.raw)

    def events(self) -> list[TraceEvent]:
        return self.trace_reader.all()

    def write(self, data: bytes) -> None:
        write_all(self.fd, data)

    def send(self, text: str) -> None:
        self.write(text.encode("utf-8") + b"\x1b[13u")

    def wait_for_exit(self, timeout: float) -> int | None:
        until = time.monotonic() + timeout
        while time.monotonic() < until:
            if select.select([self.fd], [], [], 0.02)[0]:
                self.terminal.read()
            ended, status = os.waitpid(self.pid, os.WNOHANG)
            if ended:
                self.reaped_status = status
                return status
        return None

    def _close_fd(self) -> None:
        if not self._fd_closed:
            self._fd_closed = True
            with suppress(OSError):
                os.close(self.fd)

    def _write_final_evidence(self, exit_code: int | None) -> None:
        if not self._evidence_written:
            self._evidence_written = True
            (self.out / "process-result.json").write_text(
                json.dumps({"exitCode": exit_code}) + "\n", encoding="utf-8"
            )
            (self.out / "terminal.ansi").write_bytes(self.terminal.raw)

    def close(self) -> int | None:
        exit_code: int | None = None
        prev_mask = signal.pthread_sigmask(signal.SIG_BLOCK, TEARDOWN_SIGNALS)
        restore_mask = (
            self._previous_sigmask if self._previous_sigmask is not None else prev_mask
        )
        self._previous_sigmask = None
        saved_teardown_handlers: dict[signal.Signals, SignalHandler] = {}
        try:
            for sig in TEARDOWN_SIGNALS:
                saved_teardown_handlers[sig] = signal.signal(sig, signal.SIG_IGN)
            try:
                exit_code = os.waitstatus_to_exitcode(self.stop_child())
            finally:
                self._close_fd()
                self._write_final_evidence(exit_code)
        finally:
            try:
                # Unblock pending teardown signals while they are still ignored.
                signal.pthread_sigmask(signal.SIG_SETMASK, restore_mask)
            finally:
                self._restore_signal_handlers(saved_teardown_handlers)
        return exit_code


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog=PROG,
        description=__doc__,
        epilog=(
            "Writes the JSON probe report to stdout (and report.json) and diagnostics to stderr. "
            "Exits 0 on pass, 1 on probe failure, 2 on invalid arguments, and 128+signal on interruption."
        ),
    )
    parser.add_argument(
        "--host",
        type=Path,
        required=True,
        help="Exact pi-coding-agent package directory containing dist/bundle/cli.js.",
    )
    parser.add_argument(
        "--node",
        type=Path,
        required=True,
        help="Path to the Node.js executable used to launch the Pi CLI.",
    )
    parser.add_argument(
        "--source",
        type=Path,
        default=Path(__file__).resolve().parent.parent,
        help="Path to the pi-codex-goal directory containing extensions/index.ts (default: repository root).",
    )
    parser.add_argument(
        "--output",
        type=Path,
        required=True,
        help="New directory path for probe artifacts and report.json; must not already exist.",
    )
    parser.add_argument(
        "--restore",
        action="store_true",
        help="Exercise native Alt+Up queued follow-up restoration into the editor before releasing.",
    )
    parser.add_argument(
        "--tui-mode",
        choices=("regular", "fullscreen"),
        default="regular",
        help="Pi terminal UI mode to probe (default: regular).",
    )
    return parser


def parse_config(argv: Sequence[str] | None = None) -> ProbeConfig:
    namespace = build_parser().parse_args(argv)
    raw_host: object = getattr(namespace, "host", None)
    raw_node: object = getattr(namespace, "node", None)
    raw_source: object = getattr(namespace, "source", None)
    raw_output: object = getattr(namespace, "output", None)
    raw_restore: object = getattr(namespace, "restore", None)
    raw_tui_mode: object = getattr(namespace, "tui_mode", None)
    if (
        not isinstance(raw_host, Path)
        or not isinstance(raw_node, Path)
        or not isinstance(raw_source, Path)
        or not isinstance(raw_output, Path)
        or not isinstance(raw_restore, bool)
    ):
        raise ProbeArgumentError(
            "parsed CLI arguments had unexpected types; re-run with --help to inspect valid options"
        )
    tui_mode: Literal["regular", "fullscreen"]
    if raw_tui_mode == "regular":
        tui_mode = "regular"
    elif raw_tui_mode == "fullscreen":
        tui_mode = "fullscreen"
    else:
        raise ProbeArgumentError(
            f"unsupported --tui-mode value {raw_tui_mode!r}; pass 'regular' or 'fullscreen'"
        )
    return ProbeConfig(
        host=raw_host,
        node=raw_node,
        source=raw_source,
        output=raw_output,
        restore=raw_restore,
        tui_mode=tui_mode,
    )


def validate_config(config: ProbeConfig) -> ProbeConfig:
    host = config.host.resolve()
    node = Path(os.path.abspath(config.node))
    source = config.source.resolve()
    output = config.output.resolve()

    if not node.is_file():
        raise ProbeArgumentError(
            f"node executable not found at {node}; pass a valid Node.js binary with --node"
        )
    host_cli = host / "dist" / "bundle" / "cli.js"
    if not host_cli.is_file():
        raise ProbeArgumentError(
            f"Pi host CLI not found at {host_cli}; pass a valid pi-coding-agent package directory with --host"
        )
    extension_entry = source / "extensions" / "index.ts"
    if not extension_entry.is_file():
        raise ProbeArgumentError(
            f"extension entry point not found at {extension_entry}; pass a valid pi-codex-goal directory with --source"
        )
    if output.exists():
        raise ProbeArgumentError(
            f"output directory already exists at {output}; choose a new --output path or remove the existing directory"
        )

    return ProbeConfig(
        host=host,
        node=node,
        source=source,
        output=output,
        restore=config.restore,
        tui_mode=config.tui_mode,
    )


def build_invocation(
    config: ProbeConfig, trace_path: Path
) -> tuple[list[str], dict[str, str]]:
    provider_path = Path(__file__).resolve().with_name("delivery-ownership-provider.ts")
    command = [
        str(config.node),
        str(config.host / "dist/bundle/cli.js"),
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
        config.tui_mode,
        "-e",
        str(provider_path),
        "-e",
        str(config.source / "extensions/index.ts"),
        "--model",
        "goal-proof/offline",
        "--session-dir",
        str(config.output / "sessions"),
    ]
    env = {
        "PATH": f"{config.node.parent}:/usr/bin:/bin",
        "HOME": str(config.output / "home"),
        "PI_CODING_AGENT_DIR": str(config.output / "agent"),
        "PI_OFFLINE": "1",
        "TERM": "xterm-256color",
        "GOAL_PROOF_TRACE": str(trace_path),
        "PI_PACKAGE_DIR": str(config.host),
    }
    return command, env


def prepare_workspace(
    config: ProbeConfig, command: Sequence[str], env: Mapping[str, str]
) -> None:
    try:
        config.output.mkdir(parents=True, exist_ok=False)
        for name in ("home", "project", "agent"):
            (config.output / name).mkdir()
        # Keep the isolated fullscreen probe clear of the Radius intro on hosts that still show it (Pi 1.9.1).
        (config.output / "agent" / "settings.json").write_text(
            json.dumps({"radiusIntroShown": True}) + "\n", encoding="utf-8"
        )
        (config.output / "invocation.json").write_text(
            json.dumps({"argv": list(command), "env": dict(env)}, indent=2) + "\n",
            encoding="utf-8",
        )
    except FileExistsError as error:
        raise ProbeArgumentError(
            f"output directory already exists at {config.output}; choose a new --output path or remove the existing directory"
        ) from error
    except OSError as error:
        raise ProbeArgumentError(
            f"failed to initialize output directory {config.output}: {error}; verify the parent path and permissions"
        ) from error


def start_probe_session(
    config: ProbeConfig,
    command: Sequence[str],
    env: Mapping[str, str],
    trace_path: Path,
) -> ProbeSession:
    previous_mask = signal.pthread_sigmask(signal.SIG_BLOCK, TEARDOWN_SIGNALS)
    try:
        pid, fd = pty.fork()
    except BaseException:
        signal.pthread_sigmask(signal.SIG_SETMASK, previous_mask)
        raise
    if pid == 0:
        try:
            try:
                for sig in TEARDOWN_SIGNALS:
                    signal.signal(sig, signal.SIG_DFL)
                signal.pthread_sigmask(signal.SIG_UNBLOCK, TEARDOWN_SIGNALS)
                os.chdir(config.output / "project")
                os.execve(command[0], list(command), dict(env))
            except BaseException as error:
                with suppress(OSError):
                    os.write(
                        2,
                        f"{PROG}: child exec failed: {error}\n".encode(
                            "utf-8", errors="replace"
                        ),
                    )
                raise
        finally:
            os._exit(127)
    session = ProbeSession(
        config.output,
        TraceReader(trace_path),
        pid,
        fd,
        previous_sigmask=previous_mask,
    )
    try:
        session.install_signal_handlers()
    except BaseException:
        session.close()
        raise
    return session


def run_probe_sequence(config: ProbeConfig, session: ProbeSession) -> None:
    with session.unblock_signals():
        terminal = session.terminal
        raw = terminal.raw

        fcntl.ioctl(session.fd, termios.TIOCSWINSZ, struct.pack("HHHH", 50, 140, 0, 0))
        terminal.wait_for(
            lambda: any(isinstance(e, ReadyEvent) for e in session.events()),
            "native session_start",
        )
        terminal.pump(0.5)
        session.capture("startup")
        session.send("/goal Verify native offline delivery ownership")
        terminal.wait_for(
            lambda: any(
                isinstance(e, ProviderEvent) and e.phase == "held"
                for e in session.events()
            ),
            "held provider request",
        )
        terminal.pump(0.5)
        session.capture("working")
        session.send("/goal pause")
        terminal.wait_for(
            lambda: b"Goal marked paused." in raw, "paused goal confirmation"
        )
        session.send("/goal resume")
        terminal.wait_for(
            lambda: b"Goal follow-up queued." in raw,
            "resumed goal confirmation",
        )
        terminal.pump(0.5)
        session.capture("queued-control")
        # Queue real input using native Alt+Enter. Goal controls must not share its row.
        session.write(b"KEEP_QUEUED_NATIVE_USER\x1b[13;3u")
        terminal.wait_for(
            lambda: b"Follow-up: KEEP_QUEUED_NATIVE_USER" in raw,
            "native genuine follow-up row",
        )
        session.capture("queued")
        if config.restore:
            session.write(b"KEEP_EXISTING_EDITOR_DRAFT")
            terminal.wait_for(
                lambda: b"KEEP_EXISTING_EDITOR_DRAFT" in raw,
                "editor draft rendered",
            )
            restored_from = len(raw)
            # native Alt+Up, not a call to a private restore method
            session.write(b"\x1b[1;3A")
            terminal.wait_for(
                lambda: len(raw) > restored_from,
                "queued follow-up restored to editor",
            )
            # supported extension shortcut: ctrl+shift+y
            session.write(b"\x1b[121;6u")
            terminal.wait_for(
                lambda: any(
                    isinstance(e, EditorSnapshotEvent) for e in session.events()
                ),
                "editor snapshot",
            )
            session.capture("restored-editor")
            session.write(b"\x1b[13u")
            terminal.pump(0.5)
            session.capture("resubmitted")
        session.send("/proof-release")
        terminal.wait_for(
            lambda: any(isinstance(e, SettledEvent) for e in session.events()),
            "native final settlement",
        )
        terminal.pump(0.5)
        session.capture("delivered")
        session.send("/quit")
        session.wait_for_exit(1.5)


def build_report(
    config: ProbeConfig, session: ProbeSession, exit_code: int | None
) -> ProbeReport:
    queued_control = ANSI_ESCAPE.sub(
        "",
        (config.output / "queued-control.ansi").read_text(
            encoding="utf-8", errors="replace"
        ),
    )
    queued = ANSI_ESCAPE.sub(
        "",
        (config.output / "queued.ansi").read_text(encoding="utf-8", errors="replace"),
    )
    all_events = session.events()
    editor = tuple(
        event.text for event in all_events if isinstance(event, EditorSnapshotEvent)
    )
    providers = [
        list(event.messages) for event in all_events if isinstance(event, ProviderEvent)
    ]
    provider_text = json.dumps(providers)
    saved_content: list[object] = []
    for path in sorted((config.output / "sessions").glob("*.jsonl")):
        for line in path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                parsed_entry = parse_journal_entry(line, path)
                if parsed_entry is not None:
                    saved_content.append(parsed_entry.content)

    automated_follow_up_row = "Follow-up:" in queued_control
    genuine_follow_up_row = "Follow-up: KEEP_QUEUED_NATIVE_USER" in queued
    opaque_terminal_text = bool(
        FORBIDDEN_MARKER.search(
            ANSI_ESCAPE.sub("", session.terminal.raw.decode("utf-8", errors="replace"))
        )
    )
    opaque_provider_text = bool(FORBIDDEN_MARKER.search(provider_text))
    opaque_saved_content = bool(FORBIDDEN_MARKER.search(json.dumps(saved_content)))
    genuine_input_reached_provider = "KEEP_QUEUED_NATIVE_USER" in provider_text
    acceptance_passed = (
        not automated_follow_up_row
        and genuine_follow_up_row
        and not opaque_terminal_text
        and not opaque_provider_text
        and not opaque_saved_content
        and genuine_input_reached_provider
        and exit_code == 0
        and (
            not config.restore
            or (
                len(editor) == 1
                and "KEEP_QUEUED_NATIVE_USER" in editor[0]
                and "KEEP_EXISTING_EDITOR_DRAFT" in editor[0]
                and "untrusted_objective" not in editor[0]
            )
        )
    )
    return ProbeReport(
        automated_follow_up_row=automated_follow_up_row,
        genuine_follow_up_row=genuine_follow_up_row,
        opaque_terminal_text=opaque_terminal_text,
        opaque_provider_text=opaque_provider_text,
        opaque_saved_content=opaque_saved_content,
        genuine_input_reached_provider=genuine_input_reached_provider,
        restored_editor=editor,
        restoration_attempted=config.restore,
        exit_code=exit_code,
        acceptance_passed=acceptance_passed,
    )


def main(argv: Sequence[str] | None = None) -> int:
    try:
        config = validate_config(parse_config(argv))
    except SystemExit as exc:
        return exc.code if isinstance(exc.code, int) else 2
    except ProbeArgumentError as error:
        print(f"{PROG}: {error}", file=sys.stderr)
        return 2

    trace_path = config.output / "events.jsonl"
    command, env = build_invocation(config, trace_path)
    try:
        prepare_workspace(config, command, env)
    except ProbeArgumentError as error:
        print(f"{PROG}: {error}", file=sys.stderr)
        return 2

    try:
        session = start_probe_session(config, command, env, trace_path)
        try:
            run_probe_sequence(config, session)
        finally:
            exit_code = session.close()
        report = build_report(config, session, exit_code)
    except KeyboardInterrupt:
        print(
            f"{PROG}: interrupted by SIGINT; inspect captured evidence in {config.output}",
            file=sys.stderr,
        )
        return 128 + int(signal.SIGINT)
    except SignalInterruptedError as interrupted:
        try:
            signal_name = signal.Signals(interrupted.signum).name
        except ValueError:
            signal_name = f"signal {interrupted.signum}"
        print(
            f"{PROG}: interrupted by {signal_name}; inspect captured evidence in {config.output}",
            file=sys.stderr,
        )
        return 128 + interrupted.signum
    except (OSError, RuntimeError, ValueError) as error:
        print(
            f"{PROG}: probe failed ({error}); inspect {config.output}",
            file=sys.stderr,
        )
        return 1

    payload = report.to_json_dict()
    (config.output / "report.json").write_text(
        json.dumps(payload, indent=2) + "\n", encoding="utf-8"
    )
    print(json.dumps(payload, indent=2))
    return 0 if report.acceptance_passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
