"""Offline-only fault injection and external observation for the two QEMU guests."""

import json
import os
from pathlib import Path
import select
import signal
import socket
import sys

from fence import Authority, HEARTBEAT, WINDOW, burn
from gate import enforce, now, spawn
from hold import quarantine


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def pair():
    return socket.socketpair(type=socket.SOCK_SEQPACKET)


def controller(auth, commands, senders):
    sequence = 0
    frame = None
    partitioned = False
    next_at = auth.start
    while True:
        waiting = max(0, next_at - now())
        if select.select([commands], [], [], waiting)[0]:
            command = commands.recv(32)
            if not command:
                return
            if command == b"replay" and frame is not None:
                for sender in senders:
                    sender.send(frame)
                signal.pause()
            elif command == b"partition":
                partitioned = True
            elif command == b"forget-B":
                # A stays present; without B there is no valid pair to send.
                signal.pause()
            else:
                raise ValueError(command)
        else:
            stamp = now()
            sequence += 1
            frame = auth.pair(sequence, stamp, stamp)
            senders[0].send(frame)
            if not partitioned:
                senders[1].send(frame)
                commands.send(str(stamp).encode())
            next_at = stamp + HEARTBEAT


def neighbor(sock):
    while data := sock.recv(64):
        sock.send(data)


def wait_child(pid, sig=None):
    # Only direct children in this PID namespace, never discovered process IDs.
    if sig:
        os.kill(pid, sig)
    _, status = os.waitpid(pid, 0)
    return os.waitstatus_to_exitcode(status)


class Trial:
    def __init__(self, case, window):
        self.case = case
        self.auth = Authority.new(now(), window)
        burn(Path("/tmp"), self.auth)
        self.gates = {}
        self.pids = {}
        self.nics = {}
        self.events = {}
        self.ticks = {"A": 0, "B": 0}
        self.reasons = {}
        self.network_down = {}
        self.power_down = {}
        self.last = self.auth.start
        self.injected = None
        self.pending = False
        self.poller = select.poll()
        self.sources = {}
        endpoints = socket.socketpair()
        senders = []
        for side, peer in zip("AB", endpoints):
            report, self.events[side] = pair()
            nic, endpoint = socket.socketpair()
            control, sender = pair()
            senders.append(sender)
            channels = (control, nic, endpoint, peer, report)
            self.gates[side] = spawn(enforce, channels, side, self.auth, *channels)
            # A passive duplicate of the VM end observes kernel hangup, not gate logs.
            self.nics[side] = endpoint
            self.watch(
                endpoint.fileno(), "network", side, select.POLLHUP | select.POLLERR
            )
            self.watch(self.events[side].fileno(), "event", side)
            for inherited in (control, nic, peer, report):
                inherited.close()
        self.admin, commands = pair()
        self.watch(self.admin.fileno(), "pulse", "")
        self.controller = spawn(
            controller, [commands, *senders], self.auth, commands, senders
        )
        for inherited in (commands, *senders):
            inherited.close()

    def watch(self, fd, kind, side, flags=select.POLLIN):
        self.sources[fd] = (kind, side)
        self.poller.register(fd, flags)

    def observe(self, deadline):
        require(
            now() < deadline,
            f"{self.case} timeout: ticks={self.ticks}, reasons={self.reasons}",
        )
        for fd, _ in self.poller.poll(250):
            kind, side = self.sources[fd]
            if kind == "network":
                self.network_down[side] = now()
            elif kind == "power":
                self.power_down[side] = now()
            elif kind == "pulse":
                stamp = self.admin.recv(64)
                if stamp:
                    self.last = float(stamp)
                    continue
            elif kind == "event":
                data = self.events[side].recv(128)
                if data.startswith(b"pid:"):
                    handle = os.pidfd_open(int(data[4:]))
                    self.pids[side] = handle
                    self.watch(handle, "power", side)
                elif data == b"tick":
                    self.ticks[side] += 1
                elif data == b"pending" and side == "B":
                    self.pending = True
                elif data.startswith(b"off:"):
                    self.reasons[side] = data[4:].decode()
                elif not data:
                    self.reasons.setdefault(side, "gate-exit")
                else:
                    raise AssertionError("invalid guest event")
                if data:
                    continue
            self.poller.unregister(fd)

    def inject(self):
        self.injected = now()
        if self.case == "stop":
            self.events["A"].send(b"stop")
        elif self.case == "controller-crash":
            os.kill(self.controller, signal.SIGKILL)
        elif self.case in ("forget-B", "replay", "partition"):
            self.admin.send(self.case.encode())
        elif self.case == "busy-cut":
            self.events["B"].send(b"P")
            while not self.pending:
                self.observe(self.injected + 2)
            print("IN FLIGHT B received request; reply withheld", flush=True)
            self.injected = now()
            self.nics["A"].shutdown(socket.SHUT_RDWR)
        elif self.case == "guest-freeze":
            signal.pidfd_send_signal(self.pids["B"], signal.SIGSTOP)
        elif self.case == "gate-hang":
            os.kill(self.gates["B"], signal.SIGSTOP)
        elif self.case == "gate-crash":
            os.kill(self.gates["A"], signal.SIGKILL)
        elif self.case == "quota":
            self.events["B"].send(b"M")
        elif self.case == "reboot":
            self.events["B"].send(b"R")
        elif self.case != "deadline":
            raise ValueError(self.case)

    def run(self):
        while min(self.ticks.values()) < 3:
            self.observe(self.auth.start + 46)
            require(not self.reasons, f"guest failed to start: {self.reasons}")
        print("READY", self.case, "both TCP paths active", flush=True)
        self.inject()
        limit = self.auth.start + self.auth.window + 1
        if self.case != "deadline":
            limit = min(limit, self.injected + 62)
        next_progress = self.auth.start + 600
        while min(map(len, (self.network_down, self.power_down, self.reasons))) != 2:
            self.observe(limit)
            if now() >= next_progress:
                print(
                    "RUNNING seconds",
                    int(now() - self.auth.start),
                    self.ticks,
                    flush=True,
                )
                next_progress += 600
        for side, pid in self.gates.items():
            status = wait_child(pid)
            expected = (side, self.case) in [("B", "gate-hang"), ("A", "gate-crash")]
            require(
                status == (-signal.SIGKILL if expected else 0),
                f"{side} unexpected gate exit {status}",
            )
        wait_child(self.controller, signal.SIGKILL)
        if self.case in ("gate-crash", "gate-hang"):
            # PID 1 adopts the two processes of the deliberately killed gate.
            for _ in range(2):
                os.wait()
        for sock in self.nics.values():
            try:
                sock.send(b"closed")
            except (BrokenPipeError, ConnectionResetError):
                continue
            raise AssertionError("network still writable")
        for s in [*self.events.values(), *self.nics.values(), self.admin]:
            s.close()
        for handle in self.pids.values():
            os.close(handle)
        cutoff = self.auth.start + self.auth.window
        end_wire, end_power = (
            max(self.network_down.values()),
            max(self.power_down.values()),
        )
        reasons = set(self.reasons.values())
        receipt = json.dumps(
            dict(
                case=self.case,
                ticks=self.ticks,
                causes=self.reasons,
                link_ms=round(1000 * (end_wire - self.injected)),
                power_ms=round(1000 * (end_power - self.injected)),
                last_to_link_ms=round(1000 * (end_wire - self.last)),
                last_to_power_ms=round(1000 * (end_power - self.last)),
                elapsed=round(end_power - self.auth.start, 3),
            )
        )
        print(receipt, flush=True)
        require(end_wire <= min(self.last + 30, cutoff), "network cutoff missed")
        require(end_power <= min(self.last + 60, cutoff), "power cutoff missed")
        expected = {
            "stop": "manual-stop",
            "replay": "replay-or-future",
            "forget-B": "expiry",
            "controller-crash": "controller-lost",
            "guest-freeze": "guest-stalled",
            "gate-hang": "gate-exit",
            "gate-crash": "gate-exit",
            "quota": "memory-limit",
            "reboot": "guest-exit",
            "deadline": "expiry",
            "busy-cut": "link-down",
            "partition": "expiry",
        }
        require(expected[self.case] in reasons, f"wrong stop reason: {self.reasons}")
        if self.case == "deadline":
            require(
                end_power >= cutoff - 2.1 and self.last > cutoff - 15,
                "not a healthy deadline",
            )
        elif self.case in ("forget-B", "partition"):
            require(end_wire >= self.last + 27.9, "not a lease timeout")
            if self.case == "partition":
                require(
                    self.reasons["B"] == "expiry" and self.reasons["A"] != "expiry",
                    "the isolated gate must trip and cut its still-renewed peer",
                )
        else:
            require(end_power - self.injected < 6, "slow emergency stop")
        try:
            burn(Path("/tmp"), self.auth)
        except FileExistsError:
            return receipt.encode()
        raise AssertionError("run could restart")


def main(mode):
    require(
        os.getpid() == 1
        and os.getuid() != 0
        and socket.if_nameindex() == [(1, "lo")]
        and Path.cwd() == Path("/tmp"),
        "private lab namespace required",
    )
    cases = {
        "smoke": ["stop"],
        "faults": [
            "controller-crash",
            "replay",
            "busy-cut",
            "guest-freeze",
            "gate-hang",
            "gate-crash",
            "quota",
            "reboot",
            "forget-B",
            "partition",
            "deadline",
        ],
        "soak": ["deadline"],
    }
    client, server = pair()
    client.settimeout(2)
    sentinel = spawn(neighbor, [server], server)
    server.close()
    for case in cases[mode]:
        marker = os.urandom(16)
        client.send(marker)
        require(client.recv(64) == marker, "neighbor not ready")
        window = 60 if case == "deadline" and mode != "soak" else WINDOW
        trial = Trial(case, window)
        receipt = trial.run()
        client.send(marker)
        require(client.recv(64) == marker, "unrelated synthetic neighbor interrupted")
        print("PASS", case, flush=True)
    client.close()
    require(wait_child(sentinel) == 0, "neighbor failure")
    quarantine(receipt, Path("/tmp") / trial.auth.nonce.hex(), full_day=mode == "soak")


if __name__ == "__main__":
    main(sys.argv[1])
