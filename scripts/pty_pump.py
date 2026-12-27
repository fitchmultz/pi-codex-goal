"""Drive the native delivery probe's PTY while it waits for evidence."""

import errno
import os
import select
import time
from collections.abc import Callable
from pathlib import Path


class PtyPump:
    def __init__(self, fd: int, out: Path) -> None:
        self.fd = fd
        self.out = out
        self.raw = bytearray()

    def read(self) -> bytes:
        try:
            data = os.read(self.fd, 65536)
        except OSError as error:
            if error.errno != errno.EIO:
                raise
            return b""
        self.raw.extend(data)
        return data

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
                # Respond only to terminal capability queries.
                if b"\x1b[6n" in data:
                    os.write(self.fd, b"\x1b[1;1R")
                if b"\x1b[c" in data:
                    os.write(self.fd, b"\x1b[?1;2c")

    def wait_for(self, predicate: Callable[[], bool], label: str) -> None:
        if not self.pump(30, predicate, label):
            raise RuntimeError(f"Timed out waiting for {label}; inspect {self.out}")
