import importlib.util
import io
import json
import os
import signal
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from types import ModuleType
from unittest.mock import MagicMock, patch

SCRIPT_PATH = (
    Path(__file__).resolve().parent.parent / "scripts" / "delivery-ownership-pty.py"
)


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
        self.assertEqual(
            probe.parse_trace_event(b'{"type": "ready"}', source),
            probe.ReadyEvent(),
        )
        self.assertEqual(
            probe.parse_trace_event(b'{"type": "settled"}', source),
            probe.SettledEvent(),
        )
        self.assertEqual(
            probe.parse_trace_event(
                b'{"type": "editor-snapshot", "text": "draft"}', source
            ),
            probe.EditorSnapshotEvent(text="draft"),
        )
        self.assertEqual(
            probe.parse_trace_event(
                b'{"type": "provider", "phase": "held", "messages": [{"role": "user"}]}',
                source,
            ),
            probe.ProviderEvent(phase="held", messages=({"role": "user"},)),
        )
        self.assertEqual(
            probe.parse_trace_event(b'{"type": "input", "text": "hi"}', source),
            probe.OtherTraceEvent(event_type="input"),
        )

    def test_parse_trace_event_rejects_malformed_records(self) -> None:
        source = Path("events.jsonl")
        invalid_lines = [
            b"{not-json",
            b"[]",
            b'{"type": 123}',
            b'{"type": "editor-snapshot", "text": 42}',
            b'{"type": "provider", "phase": 7, "messages": []}',
            b'{"type": "provider", "phase": "held", "messages": "bad"}',
            b'{"type": "provider", "phase": "held", "messages": ["not-a-dict"]}',
        ]
        for line in invalid_lines:
            with self.subTest(line=line), self.assertRaises(ValueError):
                probe.parse_trace_event(line, source)

    def test_parse_journal_entry_variants_and_errors(self) -> None:
        source = Path("session.jsonl")
        self.assertIsNone(
            probe.parse_journal_entry('{"type": "session", "id": "1"}', source)
        )
        self.assertEqual(
            probe.parse_journal_entry(
                '{"type": "custom_message", "content": "hello"}', source
            ),
            probe.JournalContentEntry(entry_type="custom_message", content="hello"),
        )
        self.assertEqual(
            probe.parse_journal_entry(
                '{"type": "message", "message": {"role": "user", "content": "nested"}}',
                source,
            ),
            probe.JournalContentEntry(entry_type="message", content="nested"),
        )
        with self.assertRaises(ValueError):
            probe.parse_journal_entry('{"type": "message", "message": "bad"}', source)
        with self.assertRaises(ValueError):
            probe.parse_journal_entry('{"type": "message"}', source)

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
            saved_offset = reader.offset
            saved_partial = reader.partial

            with trace_path.open("ab") as handle:
                handle.write(
                    b'tor-snapshot", "text": "ok"}\n{malformed\n{"type": "settled"}\n{"partial'
                )
            with self.assertRaises(ValueError):
                reader.read_new()

            self.assertEqual(reader.offset, saved_offset)
            self.assertEqual(reader.partial, saved_partial)
            self.assertEqual(reader.events, [probe.ReadyEvent()])

            # Truncation followed by malformed JSON must also leave reader state intact.
            trace_path.write_bytes(b"{broken\n")
            with self.assertRaises(ValueError):
                reader.read_new()

            self.assertEqual(reader.offset, saved_offset)
            self.assertEqual(reader.partial, saved_partial)
            self.assertEqual(reader.events, [probe.ReadyEvent()])


class CliValidationAndSignalTest(unittest.TestCase):
    def _create_valid_inputs(self, root: Path) -> tuple[Path, Path, Path, Path]:
        node = root / "node"
        node.write_text("#!/bin/sh\n", encoding="utf-8")
        host = root / "host"
        (host / "dist" / "bundle").mkdir(parents=True)
        (host / "dist" / "bundle" / "cli.js").write_text("", encoding="utf-8")
        source = root / "source"
        (source / "extensions").mkdir(parents=True)
        (source / "extensions" / "index.ts").write_text("", encoding="utf-8")
        output = root / "out"
        return node, host, source, output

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

            cases = [
                (
                    "missing node",
                    [
                        "--node",
                        str(root / "missing-node"),
                        "--host",
                        str(host),
                        "--source",
                        str(source),
                        "--output",
                        str(output),
                    ],
                    "node executable not found",
                ),
                (
                    "missing host cli",
                    [
                        "--node",
                        str(node),
                        "--host",
                        str(root / "empty-host"),
                        "--source",
                        str(source),
                        "--output",
                        str(output),
                    ],
                    "Pi host CLI not found",
                ),
                (
                    "missing source entry",
                    [
                        "--node",
                        str(node),
                        "--host",
                        str(host),
                        "--source",
                        str(root / "empty-source"),
                        "--output",
                        str(output),
                    ],
                    "extension entry point not found",
                ),
                (
                    "existing output",
                    [
                        "--node",
                        str(node),
                        "--host",
                        str(host),
                        "--source",
                        str(source),
                        "--output",
                        str(existing_output),
                    ],
                    "output directory already exists",
                ),
            ]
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
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            session = probe.ProbeSession(
                out=out,
                trace_reader=probe.TraceReader(out / "events.jsonl"),
                pid=99999,
                fd=77,
            )
            session.terminal.raw.extend(b"captured-bytes")

            prev_term = signal.getsignal(signal.SIGTERM)
            prev_hup = signal.getsignal(signal.SIGHUP)
            session.install_signal_handlers()
            self.assertNotEqual(signal.getsignal(signal.SIGTERM), prev_term)
            self.assertNotEqual(signal.getsignal(signal.SIGHUP), prev_hup)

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
            self.assertEqual(signal.getsignal(signal.SIGTERM), prev_term)
            self.assertEqual(signal.getsignal(signal.SIGHUP), prev_hup)
            self.assertEqual(
                json.loads((out / "process-result.json").read_text(encoding="utf-8")),
                {"exitCode": 0},
            )
            self.assertEqual((out / "terminal.ansi").read_bytes(), b"captured-bytes")

    def test_probe_session_close_masks_sigint_across_teardown(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            session = probe.ProbeSession(
                out=out,
                trace_reader=probe.TraceReader(out / "events.jsonl"),
                pid=99999,
                fd=77,
            )
            session.terminal.raw.extend(b"teardown-bytes")

            prev_int = signal.getsignal(signal.SIGINT)
            prev_term = signal.getsignal(signal.SIGTERM)
            prev_hup = signal.getsignal(signal.SIGHUP)
            prev_mask = signal.pthread_sigmask(signal.SIG_BLOCK, set())
            session.install_signal_handlers()

            observed_states: list[tuple[set[int], object]] = []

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
            self.assertEqual(signal.getsignal(signal.SIGINT), prev_int)
            self.assertEqual(signal.getsignal(signal.SIGTERM), prev_term)
            self.assertEqual(signal.getsignal(signal.SIGHUP), prev_hup)
            self.assertEqual(signal.pthread_sigmask(signal.SIG_BLOCK, set()), prev_mask)
            self.assertEqual(
                json.loads((out / "process-result.json").read_text(encoding="utf-8")),
                {"exitCode": 0},
            )
            self.assertEqual((out / "terminal.ansi").read_bytes(), b"teardown-bytes")

    def test_main_signal_exit_codes(self) -> None:
        cases = [
            (KeyboardInterrupt(), 130),
            (probe.SignalInterruptedError(int(signal.SIGTERM)), 143),
            (probe.SignalInterruptedError(int(signal.SIGHUP)), 129),
        ]
        for raised, expected_code in cases:
            with (
                self.subTest(expected_code=expected_code),
                tempfile.TemporaryDirectory() as tmp,
            ):
                root = Path(tmp)
                node, host, source, output = self._create_valid_inputs(root)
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
                        [
                            "--node",
                            str(node),
                            "--host",
                            str(host),
                            "--source",
                            str(source),
                            "--output",
                            str(output),
                        ]
                    )
                self.assertEqual(code, expected_code)
                self.assertEqual(stdout.getvalue(), "")
                self.assertIn(
                    "delivery-ownership-pty: interrupted by", stderr.getvalue()
                )
                fake_session.close.assert_called_once()
