"""One local gate owns one QEMU and its only Ethernet path. No host APIs."""

import ctypes
import os
import select
import signal
import socket
import subprocess
import time

from fence import FRAME_SIZE, Lease, Trip


def now():
    return time.clock_gettime(time.CLOCK_BOOTTIME)


def spawn(target, sockets, *args):
    # Never retain an unrelated endpoint: losing a controller or gate must produce EOF.
    if os.getpid() != 1:
        raise RuntimeError("run only via the private PID namespace launcher")
    child = os.fork()
    if not child:
        retain = {s.fileno() for s in sockets}
        for fd in range(3, 128):
            if fd not in retain:
                os.closerange(fd, fd + 1)
        try:
            target(*args)
        except BaseException:
            import traceback

            traceback.print_exc()
            os._exit(1)
        os._exit(0)
    return child


def power_fuse(guest_fd, gate_fd, feed):
    # A separate process, not the controller, owns the fallback kill. A stopped
    # gate cannot forward, but must not leave its guest running indefinitely.
    limit = now() + 2
    while now() < limit:
        ready, _, _ = select.select([feed, guest_fd, gate_fd], [], [], 0.1)
        if guest_fd in ready:
            return
        if gate_fd in ready:
            break
        if feed in ready:
            data = feed.recv(64)
            if not data:
                break
            limit = float(data) + 2
    for handle in (guest_fd, gate_fd):
        try:
            signal.pidfd_send_signal(handle, signal.SIGKILL)
        except ProcessLookupError:
            pass  # The owned process has already exited.


def start_fuse(guest):
    feed, reader = socket.socketpair(type=socket.SOCK_SEQPACKET)
    guest_fd = os.pidfd_open(guest.pid)
    gate_fd = os.pidfd_open(os.getpid())
    child = os.fork()
    if not child:
        for fd in range(3, 128):
            if fd not in (reader.fileno(), guest_fd, gate_fd):
                os.closerange(fd, fd + 1)
        power_fuse(guest_fd, gate_fd, reader)
        os._exit(0)
    reader.close()
    os.close(guest_fd)
    os.close(gate_fd)
    feed.setblocking(False)
    return child, feed


def boot(side, endpoint):
    parent = os.getpid()

    def bind_lifetime():
        # PR_SET_PDEATHSIG: also cover the gap between fork and fuse startup.
        if (
            ctypes.CDLL(None).prctl(1, signal.SIGKILL, 0, 0, 0)
            or os.getppid() != parent
        ):
            os._exit(125)

    return subprocess.Popen(
        [
            "qemu-system-x86_64",
            "-no-user-config",
            "-nodefaults",
            "-no-reboot",
            "-display",
            "none",
            "-monitor",
            "none",
            "-serial",
            "stdio",
            "-audio",
            "none",
            "-accel",
            "tcg,thread=single",
            "-cpu",
            "max",
            "-smp",
            "1",
            "-m",
            "256M",
            "-bios",
            "/usr/share/seabios/bios-256k.bin",
            "-kernel",
            "linux",
            "-initrd",
            "initrd",
            "-append",
            f"console=ttyS0 quiet panic=-1 lab_side={side} random.trust_cpu=on",
            "-netdev",
            f"socket,id=wire,fd={endpoint.fileno()}",
            "-device",
            f"e1000,netdev=wire,romfile=,mac=52:54:00:00:01:0{1 if side == 'A' else 2}",
        ],
        pass_fds=(endpoint.fileno(),),
        preexec_fn=bind_lifetime,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        bufsize=0,
    )


def enforce(side, auth, control, nic, endpoint, peer, report):
    lease = Lease(auth)
    origin = now()
    active = time.monotonic()
    wall = time.time()

    def check():
        current = now()
        age = current - origin
        lease.check(
            current, age - (time.monotonic() - active), age - (time.time() - wall)
        )
        return current

    # No guest is created before a complete, valid grant.
    control.settimeout(3)
    grant = control.recv(FRAME_SIZE + 1)
    lease.accept(grant, now())
    guest = boot(side, endpoint)
    endpoint.close()
    fuse, feed = start_fuse(guest)
    report.setblocking(False)
    nic.setblocking(False)
    peer.setblocking(False)
    reason = "internal-error"
    try:
        report.send(f"pid:{guest.pid}".encode())
        next_feed = 0
        progress_by = origin + 45
        console = b""
        while True:
            t = check()
            if guest.poll() is not None:
                raise Trip("guest-exit")
            if t >= next_feed:
                feed.send(str(t).encode())
                next_feed = t + 0.2
            if t >= progress_by:
                raise Trip("guest-stalled")
            ready, _, _ = select.select(
                [control, nic, peer, guest.stdout, report], [], [], 0.1
            )
            check()
            if control in ready:
                frame = control.recv(FRAME_SIZE + 1)
                if not frame:
                    raise Trip("controller-lost")
                lease.accept(frame, now())
            if report in ready:
                command = report.recv(2)
                if command not in (b"M", b"R", b"P"):
                    raise Trip("manual-stop")
                guest.stdin.write(command)
            if guest.stdout in ready:
                chunk = os.read(guest.stdout.fileno(), 4096)
                if not chunk:
                    raise Trip("guest-exit")
                console += chunk
                while b"\n" in console:
                    line, console = console.split(b"\n", 1)
                    if line == b"tick":
                        progress_by = now() + 3
                        report.send(b"tick")
                    elif line == b"pending":
                        report.send(b"pending")
                    elif line == b"quota":
                        raise Trip("memory-limit")
                    elif line.strip():
                        print(side, line[:180], flush=True)
                if len(console) > 4096:
                    raise Trip("console-overflow")
            for source, dest in ((nic, peer), (peer, nic)):
                if source in ready:
                    chunk = source.recv(65536)
                    if not chunk:
                        raise Trip("link-down")
                    check()
                    if dest.send(chunk) != len(chunk):
                        raise Trip("backpressure")
    except Trip as stop:
        reason = str(stop)
    except (BrokenPipeError, ConnectionResetError, BlockingIOError):
        reason = "transport-fault"
    finally:
        # Drop both directions, including in-flight traffic, before power-off.
        nic.close()
        peer.close()
        control.close()
        guest.kill()
        guest.wait(timeout=2)
        feed.close()
        _, status = os.waitpid(fuse, 0)
        if status:
            raise RuntimeError("power fuse failed")
        report.send(f"off:{reason}".encode())
