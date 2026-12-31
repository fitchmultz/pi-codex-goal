import importlib.util
import io
import json
import os
import signal
import sys
import tempfile
import unittest
from collections.abc import Callable
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from types import FrameType, ModuleType
from typing import Literal
from unittest.mock import MagicMock, patch

SCRIPT_PATH = (
    Path(__file__).resolve().parent.parent / "scripts" / "delivery-ownership-pty.py"
)

type SignalHandler = Callable[[int, FrameType | None], object] | int | None


def _load_probe_module() -> ModuleType:
    module_name = "delivery_ownership_pty_under_test"
    existing = sys.modules.get(module_name)
    if existing is not None:
        return existing
    spec = importlib.util.spec_from_file_location(module_name, SCRIPT_PATH)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Unable to load probe script from {SCRIPT_PATH}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    spec.loader.exec_module(module)
    return module


probe = _load_probe_module()


class TraceAndJournalIngressTest(unittest.TestCase):
    def test_parse_trace_event_variants(self) -> None:
        source = Path("events.jsonl")
        cases: tuple[tuple[bytes, object], ...] = (
            (b'{"type": "ready"}', probe.ReadyEvent()),
            (b'{"type": "settled"}', probe.SettledEvent()),
            (
                b'{"type": "editor-snapshot", "text": "draft"}',
                probe.EditorSnapshotEvent(text="draft"),
            ),
            (
                b'{"type": "provider", "phase": "held", "messages": [{"role": "user"}]}',
                probe.ProviderEvent(phase="held", messages=({"role": "user"},)),
            ),
            (
                b'{"type": "provider", "phase": null, "messages": []}',
                probe.ProviderEvent(phase=None, messages=()),
            ),
            (
                b'{"type": "input", "text": "hi"}',
                probe.OtherTraceEvent(event_type="input"),
            ),
        )
        for raw, expected in cases:
            with self.subTest(raw=raw):
                self.assertEqual(probe.parse_trace_event(raw, source), expected)

    def test_parse_trace_event_rejects_malformed_records(self) -> None:
        source = Path("events.jsonl")
        invalid_lines = (
            b"{not-json",
            b"[]",
            b'{"type": 123}',
            b'{"type": "editor-snapshot", "text": 42}',
            b'{"type": "provider", "phase": 7, "messages": []}',
            b'{"type": "provider", "phase": "held", "messages": "bad"}',
            b'{"type": "provider", "phase": "held", "messages": ["not-a-dict"]}',
        )
        for line in invalid_lines:
            with self.subTest(line=line), self.assertRaises(ValueError):
                probe.parse_trace_event(line, source)

    def test_parse_journal_entry_variants_and_errors(self) -> None:
        source = Path("session.jsonl")
        valid_cases: tuple[tuple[str, object], ...] = (
            ('{"type": "session", "id": "1"}', None),
            (
                '{"type": "custom_message", "content": "hello"}',
                probe.JournalContentEntry(entry_type="custom_message", content="hello"),
            ),
            (
                '{"type": "message", "message": {"role": "user", "content": "nested"}}',
                probe.JournalContentEntry(entry_type="message", content="nested"),
            ),
        )
        for raw, expected in valid_cases:
            with self.subTest(valid=raw):
                self.assertEqual(probe.parse_journal_entry(raw, source), expected)

        for raw in (
            '{"type": "message", "message": "bad"}',
            '{"type": "message"}',
        ):
            with self.subTest(invalid=raw), self.assertRaises(ValueError):
                probe.parse_journal_entry(raw, source)

    def test_trace_reader_incremental_partial_and_truncation_reset(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            trace_path = Path(tmp) / "events.jsonl"
            reader = probe.TraceReader(trace_path)

            self.assertFalse(reader.read_new())
            self.assertEqual(reader.all(), [])

            trace_path.write_bytes(b'{"type": "ready"}\n{"type": "edi')
            self.assertEqual(reader.all(), [probe.ReadyEvent()])

            with trace_path.open("ab") as handle:
                handle.write(b'tor-snapshot", "text": "abc"}\n')
            self.assertEqual(
                reader.all(),
                [probe.ReadyEvent(), probe.EditorSnapshotEvent(text="abc")],
            )

            # Truncating the file resets offset, partial buffer, and collected events.
            trace_path.write_bytes(b'{"type": "settled"}\n')
            self.assertEqual(reader.all(), [probe.SettledEvent()])

    def test_trace_reader_read_new_is_atomic_on_malformed_json(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            trace_path = Path(tmp) / "events.jsonl"
            reader = probe.TraceReader(trace_path)

            trace_path.write_bytes(b'{"type": "ready"}\n{"type": "edi')
            self.assertEqual(reader.all(), [probe.ReadyEvent()])
            saved_state = (reader.offset, reader.partial, list(reader.events))

            cases: tuple[tuple[str, Literal["ab", "wb"], bytes], ...] = (
                (
                    "append-corrupt",
                    "ab",
                    b'tor-snapshot", "text": "ok"}\n{malformed\n{"type": "settled"}\n{"partial',
                ),
                ("truncate-corrupt", "wb", b"{broken\n"),
            )
            for name, mode, payload in cases:
                with self.subTest(case=name):
                    with trace_path.open(mode) as handle:
                        handle.write(payload)
                    with self.assertRaises(ValueError):
                        reader.read_new()
                    self.assertEqual(
                        (reader.offset, reader.partial, reader.events),
                        saved_state,
                    )


class CliValidationAndSignalTest(unittest.TestCase):
    @staticmethod
    def _create_valid_inputs(root: Path) -> tuple[Path, Path, Path, Path]:
        node = root / "node"
        node.write_text("#!/bin/sh\n", encoding="utf-8")
        host = root / "host"
        (host / "dist" / "bundle").mkdir(parents=True)
        (host / "dist" / "bundle" / "cli.js").write_text("", encoding="utf-8")
        source = root / "source"
        (source / "extensions").mkdir(parents=True)
        (source / "extensions" / "index.ts").write_text("", encoding="utf-8")
        return node, host, source, root / "out"

    @staticmethod
    def _argv(node: Path, host: Path, source: Path, output: Path) -> list[str]:
        return [
            "--node",
            str(node),
            "--host",
            str(host),
            "--source",
            str(source),
            "--output",
            str(output),
        ]

    def _preserve_signal_state(
        self,
    ) -> tuple[dict[signal.Signals, SignalHandler], set[int]]:
        signals = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)
        prev_handlers: dict[signal.Signals, SignalHandler] = {
            sig: signal.getsignal(sig) for sig in signals
        }
        prev_mask = signal.pthread_sigmask(signal.SIG_BLOCK, set())

        def restore() -> None:
            for sig in signals:
                signal.signal(sig, signal.SIG_IGN)
            signal.pthread_sigmask(signal.SIG_SETMASK, prev_mask)
            for sig, handler in prev_handlers.items():
                signal.signal(sig, handler)

        self.addCleanup(restore)
        return prev_handlers, prev_mask

    def _assert_evidence(self, out: Path, raw_bytes: bytes, exit_code: int) -> None:
        self.assertEqual(
            json.loads((out / "process-result.json").read_text(encoding="utf-8")),
            {"exitCode": exit_code},
        )
        self.assertEqual((out / "terminal.ansi").read_bytes(), raw_bytes)

    def test_help_documents_all_cli_options(self) -> None:
        stdout = io.StringIO()
        stderr = io.StringIO()
        with redirect_stdout(stdout), redirect_stderr(stderr):
            code = probe.main(["--help"])
        self.assertEqual(code, 0)
        self.assertEqual(stderr.getvalue(), "")
        help_text = stdout.getvalue()
        for option in (
            "--host",
            "--node",
            "--source",
            "--output",
            "--restore",
            "--tui-mode",
        ):
            self.assertIn(option, help_text)

    def test_invalid_paths_return_exit_2_without_traceback_or_stdout(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            node, host, source, output = self._create_valid_inputs(root)
            existing_output = root / "existing-out"
            existing_output.mkdir()

            cases = (
                (
                    "missing node",
                    self._argv(root / "missing-node", host, source, output),
                    "node executable not found",
                ),
                (
                    "missing host cli",
                    self._argv(node, root / "empty-host", source, output),
                    "Pi host CLI not found",
                ),
                (
                    "missing source entry",
                    self._argv(node, host, root / "empty-source", output),
                    "extension entry point not found",
                ),
                (
                    "existing output",
                    self._argv(node, host, source, existing_output),
                    "output directory already exists",
                ),
            )
            for name, argv, expected_error in cases:
                with self.subTest(case=name):
                    stdout = io.StringIO()
                    stderr = io.StringIO()
                    with redirect_stdout(stdout), redirect_stderr(stderr):
                        code = probe.main(argv)
                    self.assertEqual(code, 2)
                    self.assertEqual(stdout.getvalue(), "")
                    err_text = stderr.getvalue()
                    self.assertIn("delivery-ownership-pty:", err_text)
                    self.assertIn(expected_error, err_text)
                    self.assertNotIn("Traceback", err_text)

    def test_probe_session_close_reaps_process_group_writes_evidence_and_restores_signals(
        self,
    ) -> None:
        prev_handlers, _ = self._preserve_signal_state()
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            session = probe.ProbeSession(
                out=out,
                trace_reader=probe.TraceReader(out / "events.jsonl"),
                pid=99999,
                fd=77,
            )
            session.terminal.raw.extend(b"captured-bytes")

            session.install_signal_handlers()
            self.assertNotEqual(
                signal.getsignal(signal.SIGTERM), prev_handlers[signal.SIGTERM]
            )
            self.assertNotEqual(
                signal.getsignal(signal.SIGHUP), prev_handlers[signal.SIGHUP]
            )

            with (
                patch.object(probe.os, "waitpid", side_effect=[(0, 0), (99999, 0)]),
                patch.object(probe.os, "killpg") as killpg,
                patch.object(probe.os, "close") as close_fd,
                patch.object(probe.time, "sleep"),
            ):
                exit_code = session.close()

            self.assertEqual(exit_code, 0)
            killpg.assert_called_once_with(99999, signal.SIGTERM)
            close_fd.assert_called_once_with(77)
            self.assertEqual(
                signal.getsignal(signal.SIGTERM), prev_handlers[signal.SIGTERM]
            )
            self.assertEqual(
                signal.getsignal(signal.SIGHUP), prev_handlers[signal.SIGHUP]
            )
            self._assert_evidence(out, b"captured-bytes", 0)

    def test_probe_session_close_masks_sigint_across_teardown(self) -> None:
        prev_handlers, prev_mask = self._preserve_signal_state()
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            session = probe.ProbeSession(
                out=out,
                trace_reader=probe.TraceReader(out / "events.jsonl"),
                pid=99999,
                fd=77,
            )
            session.terminal.raw.extend(b"teardown-bytes")
            session.install_signal_handlers()

            observed_states: list[tuple[set[int], SignalHandler]] = []

            def fake_waitpid(_pid: int, _options: int) -> tuple[int, int]:
                blocked = signal.pthread_sigmask(signal.SIG_BLOCK, set())
                observed_states.append((blocked, signal.getsignal(signal.SIGINT)))
                os.kill(os.getpid(), signal.SIGINT)
                return (99999, 0)

            with (
                patch.object(probe.os, "waitpid", side_effect=fake_waitpid),
                patch.object(probe.os, "close") as close_fd,
            ):
                exit_code = session.close()

            self.assertEqual(exit_code, 0)
            close_fd.assert_called_once_with(77)
            self.assertEqual(len(observed_states), 1)
            blocked_during_close, int_handler_during_close = observed_states[0]
            self.assertTrue(
                {signal.SIGINT, signal.SIGTERM, signal.SIGHUP}.issubset(
                    blocked_during_close
                )
            )
            self.assertEqual(int_handler_during_close, signal.SIG_IGN)
            for sig, expected_handler in prev_handlers.items():
                self.assertEqual(signal.getsignal(sig), expected_handler)
            self.assertEqual(signal.pthread_sigmask(signal.SIG_BLOCK, set()), prev_mask)
            self._assert_evidence(out, b"teardown-bytes", 0)

    def test_main_signal_exit_codes(self) -> None:
        cases = (
            (KeyboardInterrupt(), 130, "SIGINT"),
            (probe.SignalInterruptedError(int(signal.SIGTERM)), 143, "SIGTERM"),
            (probe.SignalInterruptedError(int(signal.SIGHUP)), 129, "SIGHUP"),
        )
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            node, host, source, _ = self._create_valid_inputs(root)
            for raised, expected_code, expected_name in cases:
                with self.subTest(signal=expected_name):
                    fake_session = MagicMock()
                    fake_session.close.return_value = -15
                    stdout = io.StringIO()
                    stderr = io.StringIO()
                    with (
                        patch.object(
                            probe, "start_probe_session", return_value=fake_session
                        ),
                        patch.object(probe, "run_probe_sequence", side_effect=raised),
                        redirect_stdout(stdout),
                        redirect_stderr(stderr),
                    ):
                        code = probe.main(
                            self._argv(
                                node, host, source, root / f"out-{expected_name}"
                            )
                        )
                    self.assertEqual(code, expected_code)
                    self.assertEqual(stdout.getvalue(), "")
                    self.assertIn(
                        f"delivery-ownership-pty: interrupted by {expected_name}",
                        stderr.getvalue(),
                    )
                    fake_session.close.assert_called_once()
