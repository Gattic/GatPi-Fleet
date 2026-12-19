"""One-shot lease for the disposable lab. All timestamps share one CLOCK_BOOTTIME."""

import hmac
import math
import secrets
import struct
from dataclasses import dataclass
from pathlib import Path

HEARTBEAT = 10
WINDOW = 3600
# Start fencing early. The limits (30s for traffic, 60s for power) are upper bounds.
MARGIN = 2
SIGNAL = struct.Struct("!Qd")
TAG_SIZE = 32
FRAME_SIZE = 2 * (SIGNAL.size + TAG_SIZE)


class Trip(Exception):
    """Terminal stop; there is deliberately no reset operation."""


@dataclass(frozen=True, repr=False)
class Authority:
    nonce: bytes
    keys: tuple[bytes, bytes]
    start: float
    window: float

    @classmethod
    def new(cls, start: float, window: float = WINDOW):
        if not MARGIN < window <= WINDOW or not math.isfinite(start):
            raise ValueError("invalid lab window")
        return cls(
            secrets.token_bytes(16),
            (secrets.token_bytes(32), secrets.token_bytes(32)),
            start,
            window,
        )

    def tag(self, side: int, signal: bytes) -> bytes:
        scope = self.nonce + struct.pack("!Bdd", side, self.start, self.window)
        return hmac.digest(self.keys[side], scope + signal, "sha256")

    def pair(self, sequence: int, a: float, b: float) -> bytes:
        # Two simulated issuers, never a substitute for a human approval.
        frame = b""
        for side, stamp in enumerate((a, b)):
            signal = SIGNAL.pack(sequence, stamp)
            frame += signal + self.tag(side, signal)
        return frame


class Lease:
    def __init__(self, auth: Authority):
        self.auth = auth
        self.sequence = 0
        self.stamps = [float("-inf"), float("-inf")]
        self.last_check = auth.start
        self.expires = auth.start + auth.window - MARGIN
        self.closed = False

    def _check(self, now: float, slept: float, drift: float) -> None:
        if self.closed:
            raise Trip("latched")
        if not (self.last_check <= now and abs(slept) < 0.25 and abs(drift) < 0.25):
            raise Trip("clock")
        self.last_check = now
        if now >= self.expires:
            raise Trip("expiry")

    def check(self, now: float, slept: float = 0, drift: float = 0) -> None:
        try:
            self._check(now, slept, drift)
            if not self.sequence:
                raise Trip("unarmed")
        except Trip:
            self.closed = True
            raise

    def accept(self, packet: bytes, now: float) -> None:
        try:
            self._check(
                now, 0, 0
            )  # Never let a delayed packet revive an expired grant.
            if len(packet) != FRAME_SIZE:
                raise Trip("frame")
            stamps = []
            for side in range(2):
                offset = side * (SIGNAL.size + TAG_SIZE)
                signal = packet[offset : offset + SIGNAL.size]
                tag = packet[offset + SIGNAL.size : offset + SIGNAL.size + TAG_SIZE]
                if not hmac.compare_digest(self.auth.tag(side, signal), tag):
                    raise Trip("authentication")
                sequence, stamp = SIGNAL.unpack(signal)
                if (
                    sequence != self.sequence + 1
                    or not self.stamps[side] < stamp <= now
                ):
                    raise Trip("replay-or-future")
                if stamp < self.auth.start or now - stamp > HEARTBEAT:
                    raise Trip("stale")
                stamps.append(stamp)
            self.stamps = stamps
            self.sequence += 1
            self.expires = (
                min(self.auth.start + self.auth.window, min(stamps) + 30) - MARGIN
            )
        except Trip:
            self.closed = True
            raise


def burn(directory: Path, auth: Authority) -> None:
    # Claim before launch, never unlink on failure. Each new sandbox uses fresh keys.
    (directory / auth.nonce.hex()).mkdir(mode=0o700)


def overdue(elapsed: float) -> bool:
    return elapsed >= 24 * 3600
