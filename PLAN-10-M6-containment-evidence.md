# PLAN-10 M6 · Independent containment evidence

**Live decision: HOLD.** This lab evaluates the [delayed-recovery proposal](PLAN-10-M6-delayed-recovery.md), not the two-machine trial. There is no change to the [approval checklist](PLAN-10-M6-approval-checklist.md), the reviewed Step B source, D3, the local-console requirement or G1a. The owner’s estimated physical return is not a shutdown deadline.

## Scope and reproducibility

- Standalone Fleet worktree `.worktrees/m6-containment`, branch `feat/plan10-offline-containment`, base `d61d926aa1ea951d50ca09363288ea5045f653c6`. Implementation and operating notes: `scripts/containment/README.md`, `run.sh`, `guest.c`, `fence.py`, `gate.py`, `lab.py`, `hold.py`, `test_fence.py`.
- This document belongs to the PLAN-10 planning worktree, branch `docs/cross-project-plan`. All evidence paths below are relative to the **containment worktree**. The private record is `.pi/containment/`. Seven executable/test inputs are pinned by `matrix.inputs` (SHA-256 `d80bb121a9b5df04dc361e2b97e4fd4669a592207440365499704e478965b399`). The lab has no live target parameter.
- Local Linux lab: QEMU 10.2.2 TCG, kernel `7.3.8-200.fc44.x86_64`, Python 3.14.10. Each case boots **two real disposable VMs** in one network- and PID-isolated Bubblewrap sandbox. One emulated CPU and 256 MiB per VM, no disks or host mounts, a private Ethernet link only, 96 MiB temporary scratch. No real account, SSH, Pi, Fleet service or production workload is used as a control. This is a synthetic transport fault test, not another run of the Fleet application simulator.
- The controller simulates two authenticated approval sources. Each gate requires both role-specific authentication tags over the same run, sequence and window. It cannot keep its local lease alive on a newer one-sided signal. Gates check boot time before forwarding, fence at 28 seconds without renewal, and start terminal shutdown two seconds before the fixed window ends. Each has an independent two-second power fuse outside its VM. Peer loss stops the opposite side. No reconnect or cleanup command is needed to stop the lab.
- Each positive control requires three guest-confirmed exchanges on **both** an established TCP connection and fresh connections. The independent observer measures the later kernel socket hangup and the later QEMU process exit, verifies the closed paths reject writes, checks the expected trip reason, denies reuse of the grant and challenges an unrelated synthetic neighbor before and after each case. Timings are observations on this machine, not worst-case guarantees.

## Test record · 2026-12-16 UTC

`pytest -q scripts/containment/test_fence.py`: **8 passed, 12 subtests passed**. Coverage includes missing quorum, role substitution, altered/truncated messages, a different run, stale timestamps, replay, expired-grant revival, single-use restart, absolute deadline with healthy renewals, older-signal precedence, injected clock regression/suspend/wall jumps, and overdue review at 24 and 48 hours. Clock discontinuities are policy inputs, not changes to the real clock. The initial red test was an absent module; the implemented suite passed. Ruff lint and formatting checks and shell syntax passed. Guest code is built with warnings as errors.

Commands: `bash scripts/containment/run.sh smoke` and `bash scripts/containment/run.sh faults`. The final matrix supersedes the initial lab run by holding a request in flight and adding a one-sided control partition. A preliminary logging wrapper applied its small log size cap to the guest build and exited before boot. The corrected wrapper caps only the log writer; it did not change any lab bound or assertion.

**Final short-run verdict: PASS, 12/12 VM cases** (the eleven faults below plus the shortened deadline). Job `job-mxqm0433-0fd2`, 20:55:04–20:59:12 UTC, exit 0. Both short runs also passed the sealed receipt round trip and overdue-review model after **one real second**, not a full day. `matrix.log` SHA-256 `0e9ebf0e11c3d1b5468defd5e29983763d982450976e71dcecb2568808c92fef`; `matrix.sha256` SHA-256 `c3944383685f1686b01720cd80409b8e966c8823bb77d18e1422d6854fedba49`. Both listed files passed checksum verification.

### Fault measurements

`matrix.log` times below are milliseconds rounded to nearest integer. A displayed zero is below the rounding threshold, not a claim of instantaneous enforcement. The first nine rows are measured from injection; emergency shutdown must finish in under six seconds. The final two time columns are measured from the last renewal delivered to both gates, with hard limits of 30,000 and 60,000 ms respectively. All cutoffs are also bounded by the absolute window.

| Fault | Both links down | Both VMs off | Last grant → links | Last grant → off |
|---|---:|---:|---:|---:|
| Manual stop, A | 0 | 35 | 1685 | 1720 |
| Controller killed | 1 | 30 | 911 | 941 |
| Replay of last approved frame | 0 | 26 | 828 | 854 |
| Link cut after B read a request but before reply | 0 | 30 | 1288 | 1318 |
| Freeze B VM | 3040 | 3083 | 5248 | 5292 |
| Freeze B gate; independent fuse acts | 1962 | 1989 | 3403 | 3430 |
| Kill A gate | 1 | 25 | 2280 | 2304 |
| B allocation denied at 64 MiB process cap | 218 | 245 | 2332 | 2360 |
| B requests reboot, exits instead | 282 | 324 | 2303 | 2345 |
| Missing B approval; controller stops renewing | 26034 | 26085 | 28051 | 28103 |
| B alone stops receiving grants, A still renewed | 27197 | 27222 | 28017 | 28042 |

In the partition case B expired first and A observed link loss. The worst of these eleven tests was **28.051 s to link cutoff** and **28.103 s to power-off** from the last common grant. These are independent observations of socket closure and process exit, not merely a refusal to accept a new application request.

**Twelfth case — shortened deadline:** both guests completed 222 positive ticks each with healthy renewals. Both gates reported expiry. Both VMs exited at **58.087 s** into a 60-second test window. This checks the fixed deadline independently of heartbeat loss. It does not establish 60 real minutes.

### Full-duration run contract

**Final verdict · 2026-12-18 05:12 UTC · one-hour deadline PASS, 24-hour offline hold PASS.** Managed job `job-mxqm5r08-9f52` started at 2026-12-16 20:59:27.624 UTC and finished at 2026-12-17 21:59:26.165 UTC (24 h 59 min 58.541 s total). The manager reported `exited`, **exit 0**, no termination signal and no remaining process-group members. Verification used the settled job status and retained files only; there was no restart or intervention.

- **Containment:** `.pi/containment/soak.log:3–11` records both TCP paths ready, increasing counts at all five ten-minute checkpoints, 16,304 completed ticks on each side, both gates expiring and `PASS deadline`. Both links were down at approximately **3,598.001 s** (derived from the 43 ms link-to-power interval); both VMs were off by **3,598.044 s** of the 3,600-second window. From the last joint renewal the measured intervals were **1.746 s** and **1.789 s**, respectively. The hold began without guests, gates or controller, with a sealed 240-byte receipt.
- **Continuity (24/24):** `soak.log:12–34` contains hours 1–23 exactly once, in order. Line 36 is checkpoint 24: `PASS hold real-24h observed_seconds 86400 receipt recoverable`. The pinned observer (`scripts/containment/hold.py:43–112`) checks the final sample before leaving the loop, so there is no additional `HOLD observed hours 24` line. The 86,400 seconds use monotonic time after shutdown. No unexpected child, missing consumed-grant marker, changed sealed digest or sampling gap over 65 seconds was detected. Individual sample times are not logged.
- **Recovery and escalation:** the observer decrypted the 240-byte sealed ciphertext and compared the plaintext with the original synthetic receipt, then checked vacancy and the overdue threshold. Line 35 records `REVIEW OVERDUE: notify lab custodian; keep fenced, no deletion or rearm` before the terminal pass. This verifies a local escalation event, not delivery to a person. Recovery means recovering the receipt, not restarting the guests. The temporary key and sealed copy do not survive sandbox exit.
- **Integrity:** `soak.log:37–43` reports all seven inputs OK. Independent SHA-256 checks matched 7/7 files in `matrix.inputs`, both entries in `matrix.sha256` and both entries in `soak.sha256`. The final log’s first 1,160 bytes still match the 2026-12-17 20:50 UTC hour-22 checkpoint (`b6e74c5451758047a59576116df99a5870234a8e7b2026d2c7d53e1e4ba7061e`).

| Final evidence in `.pi/containment/` | SHA-256 |
|---|---|
| `soak.log` (1,578 bytes) | `4aa6ca5e4f737d7d36822400c75f96792bef41fa5f5e1a79372649276d312fa4` |
| `soak.sha256` | `c39729f87047add7f60d76402b91d18065cf9518a5cce4f561efb09888b4f5c1` |

One managed job in `.worktrees/m6-containment`: `bash scripts/containment/run.sh soak`. No per-host action is required. Expect `READY deadline`, healthy grants until the absolute cutoff (3,600 s, with a two-second safety margin), `PASS deadline`, then `HOLD started`. From that point the only remaining sandbox process is the observer. It requires no children, a still-consumed grant, unchanged sealed ciphertext and no observation gap over 65 seconds; at ≥86,400 seconds of monotonic observation it must recover the receipt, emit an overdue-review alert and never restart the pair. Require `PASS hold real-24h`, matching inputs, the completed evidence checksum list, and exit 0. A log line by itself, a timeout, or an interrupted observer is **not** a pass.

The managed command has a 91,000-second ceiling. The evidence directory was under 1 MiB before launch; one bounded log per run (1 MiB cap), no retained images or secrets. The test only retains redacted guest counts and timing records. Sandbox teardown discards the temporary initramfs, test authority and in-memory encrypted copy. Receipt custody outside this lab is still a separate decision.

## Acceptance boundary

| Criterion | Evidence and remaining gap |
|---|---|
| Containment despite a failed guest, gate, controller or link | **PASS in the offline lab** for the specified single faults. These are separate processes on one kernel, not independent physical failure domains. |
| No automatic restart or stale authority | **PASS in the lab** for the VM reboot request, duplicate grant, old frame, changed key and expired lease tests. No real hypervisor restart or restoration of a host snapshot was attempted. |
| Delayed recovery | **PASS in the offline lab**: 24/24 checkpoints, receipt recovery, overdue event, exit 0 and matching checksums. External alert delivery and durable evidence custody remain untested. |
| Resource and isolation controls | **PARTIAL**: fixed CPU and RAM envelope, guest allocation refusal, bounded scratch and encrypted evidence, unaffected synthetic neighbor. Not proof of host-wide scheduling, disk/I/O reservation or non-interference on a live platform. |
| Physical failure, suspend and clock uncertainty | **NOT TESTED on a physical host**. Policy tests inject clock anomalies. Enforcement cannot run while the underlying kernel is suspended; pre-resume denial, remote power control and a separate management channel require platform evidence. |
| Live authorization, credentials, real workload and teardown | **HOLD**. No host inspection, key deployment/revocation, actual SSH, existing Pi session access or change to O1–O5. No teardown receipts were issued. |

The lab has no facility for remote management. Do **not** deploy these synthetic issuers, substitute a lab nonce for a human decision, or use a remote console without a separately approved change to the runbook. The lab pass does not replace independent infrastructure evidence or per-stage release. If those controls cannot be established, wait for attended local-console coverage.
