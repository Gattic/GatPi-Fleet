"""A sealed synthetic receipt and an independent absence observer, never a restart path."""

import fcntl
import hashlib
import os
from pathlib import Path
import secrets
import subprocess
import time

from fence import overdue


DAY = 86400


def crypt(data, password, operation):
    fd = os.memfd_create("input")
    try:
        os.write(fd, data)
        return subprocess.check_output(
            [
                "openssl",
                "enc",
                "-aes-256-cbc",
                "-pbkdf2",
                "-iter",
                "100000",
                operation,
                "-in",
                f"/proc/self/fd/{fd}",
                "-pass",
                "stdin",
            ],
            input=password,
            pass_fds=(fd,),
            timeout=5,
        )
    finally:
        os.close(fd)


def vacant():
    # This process is PID 1 in a private namespace. Orphaned workloads are children too.
    try:
        os.waitpid(-1, os.WNOHANG)
    except ChildProcessError:
        return
    raise RuntimeError("unexpected child during hold")


def quarantine(receipt, marker: Path, *, full_day: bool):
    vacant()
    password = secrets.token_hex(32).encode() + b"\n"
    ciphertext = crypt(receipt, password, "-e")
    digest = hashlib.sha256(ciphertext).digest()
    fd = os.memfd_create("sealed-report", os.MFD_ALLOW_SEALING | os.MFD_CLOEXEC)
    try:
        os.write(fd, ciphertext)
        fcntl.fcntl(
            fd,
            fcntl.F_ADD_SEALS,
            fcntl.F_SEAL_WRITE
            | fcntl.F_SEAL_GROW
            | fcntl.F_SEAL_SHRINK
            | fcntl.F_SEAL_SEAL,
        )
        print(
            "HOLD started; no guests, gates or controller; sealed bytes",
            len(ciphertext),
            flush=True,
        )
        start = time.monotonic()
        previous = start
        next_log = 3600
        duration = DAY if full_day else 1
        while True:
            vacant()
            sample = time.monotonic()
            elapsed = sample - start
            if sample - previous > 65 or not marker.is_dir():
                raise RuntimeError("observation gap or missing consumed grant")
            previous = sample
            sealed = os.pread(fd, len(ciphertext) + 1, 0)
            if hashlib.sha256(sealed).digest() != digest:
                raise RuntimeError("evidence changed")
            if elapsed >= duration:
                break
            if elapsed >= next_log:
                print("HOLD observed hours", int(elapsed // 3600), flush=True)
                next_log += 3600
            time.sleep(min(duration - elapsed, 60))
        if crypt(sealed, password, "-d") != receipt:
            raise RuntimeError("sealed receipt mismatch")
        vacant()
        # The short test injects only the review clock; do not claim elapsed time.
        if not overdue(elapsed if full_day else DAY):
            raise RuntimeError("missing escalation")
        print(
            "REVIEW OVERDUE: notify lab custodian; keep fenced, no deletion or rearm",
            flush=True,
        )
        print(
            "PASS hold",
            "real-24h" if full_day else "review-clock-model",
            "observed_seconds",
            int(elapsed),
            "receipt recoverable",
            flush=True,
        )
    finally:
        os.close(fd)
