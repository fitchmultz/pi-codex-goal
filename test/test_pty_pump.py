import errno
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from scripts.pty_pump import PtyPump


class PtyPumpTest(unittest.TestCase):
    def setUp(self):
        self.terminal = PtyPump(42, Path("artifacts/probe"))

    @patch("scripts.pty_pump.select.select", return_value=([], [], []))
    def test_one_poll_per_wait_iteration(self, select):
        predicate = Mock(side_effect=[False, False, True])
        self.terminal.wait_for(predicate, "ready")
        self.assertEqual(select.call_count, 2)
        self.assertEqual(predicate.call_count, 3)

    @patch("scripts.pty_pump.select.select", return_value=([42], [], []))
    def test_closed_child_fails_after_one_final_check(self, select):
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
    def test_final_check_can_succeed(self, read, select):
        self.terminal.wait_for(Mock(side_effect=[False, True]), "ready")
        read.assert_called_once()

    @patch("scripts.pty_pump.select.select", return_value=([42], [], []))
    @patch("scripts.pty_pump.os.read", side_effect=OSError(errno.EBADF, "bad fd"))
    def test_unexpected_read_error_propagates(self, read, select):
        with self.assertRaises(OSError) as raised:
            self.terminal.wait_for(Mock(side_effect=[False, False]), "ready")
        self.assertEqual(raised.exception.errno, errno.EBADF)
