"""Drive the native delivery probe's PTY while it waits for evidence."""

import errno
import os
import re
import select
import time
from collections.abc import Callable
from pathlib import Path

_TERMINAL_QUERY_RESPONSES: dict[bytes, bytes] = {
    b"\x1b[6n": b"\x1b[1;1R",
    b"\x1b[c": b"\x1b[?1;2c",
}
_TERMINAL_QUERY_PATTERN: re.Pattern[bytes] = re.compile(rb"\x1b\[6n|\x1b\[c")
_QUERY_PREFIXES: tuple[bytes, ...] = tuple(
    sorted(
        {
            query[:length]
            for query in _TERMINAL_QUERY_RESPONSES
            for length in range(1, len(query))
        },
        key=len,
        reverse=True,
    )
)


def write_all(fd: int, data: bytes) -> None:
    """Write every byte in ``data`` to ``fd``, retrying short writes."""
    written = 0
    total = len(data)
    while written < total:
        chunk = data if written == 0 else data[written:]
        count = os.write(fd, chunk)
        if count <= 0:
            raise OSError(errno.EIO, "Short write made no progress on PTY fd")
        written += count


class PtyPump:
    """Drain a borrowed PTY master file descriptor and reply to terminal queries.

    Ownership: ``PtyPump`` borrows ``fd`` for read/write I/O and never closes it.
    The caller retains sole ownership of ``fd`` and is responsible for closing it.
    """

    __slots__ = ("_query_tail", "fd", "out", "raw")

    def __init__(self, fd: int, out: Path) -> None:
        self.fd = fd
        self.out = out
        self.raw = bytearray()
        self._query_tail = b""

    def read(self) -> bytes:
        try:
            data = os.read(self.fd, 65536)
        except OSError as error:
            if error.errno != errno.EIO:
                raise
            return b""
        self.raw.extend(data)
        return data

    def _respond_to_queries(self, data: bytes) -> None:
        # Respond only to terminal capability queries in arrival order, including
        # queries split across consecutive os.read chunks.
        window = self._query_tail + data
        last_end = 0
        for match in _TERMINAL_QUERY_PATTERN.finditer(window):
            write_all(self.fd, _TERMINAL_QUERY_RESPONSES[match.group(0)])
            last_end = match.end()
        unconsumed = window[last_end:]
        self._query_tail = b""
        for prefix in _QUERY_PREFIXES:
            if unconsumed.endswith(prefix):
                self._query_tail = prefix
                break

    def pump(
        self,
        seconds: float,
        predicate: Callable[[], bool] | None = None,
        label: str = "terminal output",
    ) -> bool:
        until = time.monotonic() + seconds
        while True:
            if predicate is not None and predicate():
                return True
            now = time.monotonic()
            if now >= until:
                return False
            timeout = min(0.01 if predicate is not None else 0.05, until - now)
            if select.select([self.fd], [], [], timeout)[0]:
                data = self.read()
                if not data:
                    if predicate is not None and predicate():
                        return True
                    raise RuntimeError(
                        f"PTY child closed while waiting for {label}; inspect {self.out}"
                    )
                self._respond_to_queries(data)

    def wait_for(self, predicate: Callable[[], bool], label: str) -> None:
        if not self.pump(30, predicate, label):
            raise RuntimeError(f"Timed out waiting for {label}; inspect {self.out}")
