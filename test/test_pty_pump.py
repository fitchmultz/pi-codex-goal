import errno
import unittest
from pathlib import Path
from unittest.mock import MagicMock, Mock, call, patch

from scripts.pty_pump import PtyPump, write_all


class PtyPumpTest(unittest.TestCase):
    @staticmethod
    def _pump() -> PtyPump:
        return PtyPump(42, Path("artifacts/probe"))

    @patch("scripts.pty_pump.time.monotonic", return_value=100.0)
    @patch("scripts.pty_pump.select.select", return_value=([], [], []))
    def test_one_poll_per_wait_iteration(
        self, select: MagicMock, _monotonic: MagicMock
    ) -> None:
        predicate = Mock(side_effect=[False, False, True])
        self._pump().wait_for(predicate, "ready")
        self.assertEqual(select.call_count, 2)
        self.assertEqual(predicate.call_count, 3)

    @patch("scripts.pty_pump.time.monotonic", return_value=100.0)
    @patch("scripts.pty_pump.select.select", return_value=([42], [], []))
    def test_closed_child_runs_one_final_check(
        self, _select: MagicMock, _monotonic: MagicMock
    ) -> None:
        cases: tuple[tuple[str, bytes | OSError, bool], ...] = (
            ("eof-fails", b"", False),
            ("eio-fails", OSError(errno.EIO, "closed"), False),
            ("eof-succeeds", b"", True),
            ("eio-succeeds", OSError(errno.EIO, "closed"), True),
        )
        for name, result, final_ok in cases:
            with (
                self.subTest(case=name),
                patch("scripts.pty_pump.os.read", side_effect=[result]) as read,
            ):
                predicate = Mock(side_effect=[False, final_ok])
                if final_ok:
                    self._pump().wait_for(predicate, "ready")
                else:
                    with self.assertRaisesRegex(
                        RuntimeError, "child closed.*ready.*artifacts/probe"
                    ):
                        self._pump().wait_for(predicate, "ready")
                read.assert_called_once()
                self.assertEqual(predicate.call_count, 2)

    @patch("scripts.pty_pump.time.monotonic", return_value=100.0)
    @patch("scripts.pty_pump.select.select", return_value=([42], [], []))
    @patch("scripts.pty_pump.os.read", side_effect=OSError(errno.EBADF, "bad fd"))
    def test_unexpected_read_error_propagates(
        self, _read: MagicMock, _select: MagicMock, _monotonic: MagicMock
    ) -> None:
        with self.assertRaises(OSError) as raised:
            self._pump().wait_for(Mock(return_value=False), "ready")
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
            self._pump().wait_for(lambda: False, "held provider")

    @patch("scripts.pty_pump.time.monotonic", return_value=100.0)
    @patch("scripts.pty_pump.select.select", return_value=([42], [], []))
    def test_responds_to_capability_queries(
        self, _select: MagicMock, _monotonic: MagicMock
    ) -> None:
        cases: tuple[tuple[str, tuple[bytes, ...], tuple[bytes, ...]], ...] = (
            (
                "split-chunks",
                (b"boot\x1b", b"[6", b"n-mid-\x1b[", b"c-tail", b"-more-text"),
                (b"\x1b[1;1R", b"\x1b[?1;2c"),
            ),
            (
                "arrival-order",
                (b"\x1b[c\x1b[6n",),
                (b"\x1b[?1;2c", b"\x1b[1;1R"),
            ),
        )
        for name, chunks, expected_replies in cases:
            with (
                self.subTest(case=name),
                patch("scripts.pty_pump.os.read", side_effect=chunks),
                patch(
                    "scripts.pty_pump.os.write",
                    side_effect=lambda _fd, chunk: len(chunk),
                ) as write,
            ):
                terminal = self._pump()
                terminal.wait_for(
                    Mock(side_effect=[*[False] * len(chunks), True]), name
                )
                self.assertEqual(
                    write.call_args_list,
                    [call(42, reply) for reply in expected_replies],
                )
                self.assertEqual(bytes(terminal.raw), b"".join(chunks))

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
