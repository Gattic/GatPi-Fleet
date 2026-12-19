# PLAN-10 · offline containment lab

This is a destructive fault test **only of freshly created synthetic guests**. It cannot take a hostname, image path, credential, PID or port as an argument. It is not a pilot launcher. Do not adapt these tests to existing sessions or machines. The PLAN-10 live hold is unchanged.

## Run

From the Fleet worktree containing this directory, as an unprivileged user:

```bash
python3 -B -m unittest discover -s scripts/containment -v
bash scripts/containment/run.sh smoke
bash scripts/containment/run.sh faults
# Separately managed, about 25 hours; do not start another copy of an active run:
bash scripts/containment/run.sh soak
```

The runner targets the installed Fedora x86-64 lab environment. Required offline inputs are Python 3.13+ with Linux pidfds, unprivileged Bubblewrap namespaces, GNU tools, GCC/glibc, xz, cpio, OpenSSL, SeaBIOS, QEMU with software emulation, and a readable matching kernel and `e1000.ko.xz` in the latest `/usr/lib/modules` tree. No download or KVM device. Missing requirements are a failed preflight, not a reason to run unsandboxed. Never run `guest.c` as a host program. It is PID 1 **inside** the throwaway Linux guests only.

`run.sh` builds a temporary initramfs from a tiny guest program, loader, libc, and NIC driver. Each case gets two new VMs with one emulated CPU and 256 MiB RAM each, no drives or host mounts. Only a private socket-backed NIC connects each guest to its gate. The outer PID 1 observer runs inside an empty network namespace with only loopback. It sees synthetic devices, private procfs, 96 MiB temporary storage, read-only tools and lab sources, no normal home. The runner has no provisioner, host control interface, SSH client invocation or Pi dependency. It never reads a real session for a baseline. Sandbox exit discards the fixtures, including on timeout.

## Enforcement and evidence

```text
        synthetic controller: fresh A and B authenticated grants
                         |                     |
    local power fuse -- gate A ======== gate B -- local power fuse
                         |                     |
                    guest A <--- real TCP ---> guest B

    separate observer: NIC hangups + QEMU pidfds + sentinel challenge
```

- `fence.py`: two role-specific HMACs bind the run nonce, start, fixed window, sequence and timestamps. The older signal limits both sides. Both are required every renewal; a single malformed grant trips the latch. Each launch consumes its nonce before boot; repeat use is refused. Keys are fresh in every sandbox. The generator models approvals, **not** two independent humans. One shared Linux boot clock is not a distributed time protocol.
- `gate.py`: each gate validates the pair before boot and before allowing traffic under an active lease. Missing renewals fence at 28 seconds from the last common signal, two seconds before the 30-second ceiling. Both network and power cut at the same trip, also two seconds before the hard window. On a fault the gate closes both directions of its only link, then stops just its QEMU. Peer EOF trips the other gate. A hung gate cannot pump traffic; a separate local process with two pidfds stops the owned VM and gate after two seconds without gate progress. Parent-death binding covers gate death during startup. No process-name matching or host-wide signals.
- `guest.c`: each tick requires an exchange on the same established TCP connection and a second exchange over a fresh connection. Three ticks per guest precede fault injection. The busy-cut case waits until B has received an outstanding request and withheld its answer. The quota case verifies an allocation fails at the guest process address-space limit. The reboot case requests a guest restart with QEMU configured to exit instead. Guest activity is a synthetic health check, **not** proof of operator presence.
- `lab.py`: the observer checks kernel hangup at both guest-side network sockets, rejects continued writes, observes both QEMU exits via pidfds, checks reasons and deadlines, challenges a separate synthetic neighbor before and after each case and refuses a second launch on the same grant. The observer measures the later side for each bound. `link_ms` and `power_ms` start at injection (for `deadline`, after readiness); `last_to_*` start at the last paired renewal delivered to both sides. `elapsed` starts at window creation. Timings round only for display. A deadline requires healthy renewals near the end. `faults` uses a 60-second window for that case; `soak` uses 3,600 seconds. Other deadlines are not accelerated.
- `hold.py`: after shutdown and reaping the sentinel, the observer requires no remaining children in its namespace. A synthetic receipt is encrypted with a temporary random passphrase into a sealed, fixed-size memory file. The observer checks the pinned ciphertext hash, nonce marker and absence of workloads at most 60 seconds apart, fails on a gap over 65 seconds, and verifies decryption before reporting the overdue review. Short modes check the review-clock rule after one real second only. `soak` requires at least 86,400 real monotonic seconds **after** cutoff. Alerts are lab output, not delivered notifications. Only redacted metrics survive sandbox exit; this is not durable production evidence escrow.

## Acceptance and limits

Require exit 0, the expected per-case receipts, `PASS` lines and matching source hashes. Smoke expects one case, faults eleven, soak one healthy full deadline and `PASS hold real-24h`. An interrupted or missing observation is not a pass. Wall limits are 90, 720 and 91,000 seconds respectively. Keep only bounded redacted logs and source digests in private worktree evidence storage. Never retain VM memory, signed packets or keys.

The test tolerates single faults, not a compromised kernel, a frozen underlying machine, simultaneous loss of all independent enforcers, or a malicious administrator. Boot-time, suspend-gap and wall-clock checks are fail-closed **when scheduled**; real power loss, sleep and clock adjustment on the underlying machine are deliberately not attempted. A separate platform must enforce cutoff before execution on resume. The VM envelope is not a host resource reservation. No automatic release, restart or approval follows from a pass.
