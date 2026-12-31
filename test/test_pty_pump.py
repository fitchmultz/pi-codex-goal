import errno
import unittest
from pathlib import Path
from unittest.mock import MagicMock, Mock, call, patch

from scripts.pty_pump import PtyPump, write_all


class PtyPumpTest(unittest.TestCase):
    def setUp(self) -> None:
        self.terminal = PtyPump(42, Path("artifacts/probe"))

    @patch("scripts.pty_pump.select.select", return_value=([], [], []))
    def test_one_poll_per_wait_iteration(self, select: MagicMock) -> None:
        predicate = Mock(side_effect=[False, False, True])
        self.terminal.wait_for(predicate, "ready")
        self.assertEqual(select.call_count, 2)
        self.assertEqual(predicate.call_count, 3)

    @patch("scripts.pty_pump.select.select", return_value=([42], [], []))
    def test_closed_child_fails_after_one_final_check(self, select: MagicMock) -> None:
        for result in [b"", OSError(errno.EIO, "closed")]:
            with (
                self.subTest(result=result),
                patch("scripts.pty_pump.os.read", side_effect=[result]),
            ):
                predicate = Mock(side_effect=[False, False])
                with self.assertRaisesRegex(
                    RuntimeError, "child closed.*ready.*artifacts/probe"
                ):
                    self.terminal.wait_for(predicate, "ready")
                self.assertEqual(predicate.call_count, 2)

    @patch("scripts.pty_pump.select.select", return_value=([42], [], []))
    @patch("scripts.pty_pump.os.read", return_value=b"")
    def test_final_check_can_succeed(self, read: MagicMock, select: MagicMock) -> None:
        self.terminal.wait_for(Mock(side_effect=[False, True]), "ready")
        read.assert_called_once()

    @patch("scripts.pty_pump.select.select", return_value=([42], [], []))
    @patch("scripts.pty_pump.os.read", side_effect=OSError(errno.EBADF, "bad fd"))
    def test_unexpected_read_error_propagates(
        self, read: MagicMock, select: MagicMock
    ) -> None:
        with self.assertRaises(OSError) as raised:
            self.terminal.wait_for(Mock(side_effect=[False, False]), "ready")
        self.assertEqual(raised.exception.errno, errno.EBADF)

    @patch("scripts.pty_pump.select.select", return_value=([], [], []))
    @patch("scripts.pty_pump.time.monotonic", side_effect=[100.0, 100.0, 130.0])
    def test_wait_for_timeout_includes_label_and_output_path(
        self, _monotonic: MagicMock, _select: MagicMock
    ) -> None:
        with self.assertRaisesRegex(
            RuntimeError,
            r"Timed out waiting for held provider; inspect artifacts/probe",
        ):
            self.terminal.wait_for(lambda: False, "held provider")

    @patch("scripts.pty_pump.select.select", return_value=([42], [], []))
    @patch("scripts.pty_pump.os.write", side_effect=lambda _fd, chunk: len(chunk))
    def test_responds_to_capability_queries_including_split_chunks(
        self, write: MagicMock, _select: MagicMock
    ) -> None:
        chunks = [
            b"boot\x1b",
            b"[6",
            b"n-mid-\x1b[",
            b"c-tail",
            b"-more-text",
        ]
        done_checks = [False, False, False, False, False, True]
        with patch("scripts.pty_pump.os.read", side_effect=chunks):
            self.terminal.wait_for(Mock(side_effect=done_checks), "queries")

        self.assertEqual(
            write.call_args_list,
            [
                call(42, b"\x1b[1;1R"),
                call(42, b"\x1b[?1;2c"),
            ],
        )
        self.assertEqual(bytes(self.terminal.raw), b"".join(chunks))

    @patch("scripts.pty_pump.select.select", return_value=([42], [], []))
    @patch("scripts.pty_pump.os.write", side_effect=lambda _fd, chunk: len(chunk))
    def test_responds_to_capability_queries_in_arrival_order(
        self, write: MagicMock, _select: MagicMock
    ) -> None:
        chunks = [b"\x1b[c\x1b[6n"]
        done_checks = [False, True]
        with patch("scripts.pty_pump.os.read", side_effect=chunks):
            self.terminal.wait_for(Mock(side_effect=done_checks), "ordered queries")

        self.assertEqual(
            write.call_args_list,
            [
                call(42, b"\x1b[?1;2c"),
                call(42, b"\x1b[1;1R"),
            ],
        )

    @patch("scripts.pty_pump.os.write", side_effect=[2, 5])
    def test_write_all_retries_short_writes(self, write: MagicMock) -> None:
        write_all(42, b"\x1b[?1;2c")
        self.assertEqual(
            write.call_args_list,
            [
                call(42, b"\x1b[?1;2c"),
                call(42, b"?1;2c"),
            ],
        )

    @patch("scripts.pty_pump.os.write", return_value=0)
    def test_write_all_raises_on_zero_progress(self, _write: MagicMock) -> None:
        with self.assertRaises(OSError) as raised:
            write_all(42, b"abc")
        self.assertEqual(raised.exception.errno, errno.EIO)
