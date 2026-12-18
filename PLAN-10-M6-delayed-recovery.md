# PLAN-10 M6 · Offline results and proposed delayed-recovery trial

**Offline simulation: PASS. Live trial: HOLD.** This is a proposal, not an amendment to the [approval checklist](PLAN-10-M6-approval-checklist.md), an implementation, or a release to prepare or contact a host. G1a stays paused.

## What ran on 2026-12-16, 20:36:14–20:36:37 UTC

All six recomputed candidate records matched Step B, including the source candidate `828cc3b7b8379911f8f5854bff76869b5275f8d7970c775999550c5e57cee6e3` and both dependency records. Each suite ran in its own Bubblewrap namespace with a clean environment, synthetic home, private PID view, temporary storage, read-only source and masked real SSH. Both reported no external interfaces. Node 22.22.2 ran:

| Worktree | Command inside sandbox | Passed | Failed / skipped | Elapsed |
|---|---|---:|---:|---:|
| `ws-harness` | `node --test --test-concurrency=2 'tests/workspace*.test.js'` | 14 | 0 / 0 | 22.44 s |
| `ws-fleet` | `node --test test/workspace.test.ts` | 4 | 0 / 0 | 0.35 s |

Harness had `GATPI_TEST_FLEET` set to the absolute Fleet worktree. **Case 4 ran, not skipped.** It used two synthetic identities, separate configuration and vaults, a test-local SSH substitute and the actual signed Fleet stdio relay. One two-copy search produced the first local result in **130 ms**, completed in **353 ms** and returned **1,471 JSON bytes** (not wire traffic or a latency target).

- Bidirectional search distinguished divergent copies at the same commit, detected overlap, and excluded the private fixture canary. Provider tests included CodeGraph 1.5.0 and Semgrep 1.173.0, one file scanned in each clean consumer.
- The simulator retained local progress on cancellation, flagged incomplete recall while disconnected, surfaced competing claims on reconnect, and checked withdrawal, denied routes, changed keys and bounded metadata-only audit records.
- Fleet rejected unpaired or incompatible requests and tested pilot startup without host process, cgroup, GPU or provider polling. This does not establish host isolation or actual two-host session resume.

Private receipt in this planning worktree: `.pi/m6-offline-e7uDbIa6/` (`run.txt`, `harness.tap`, `fleet.tap`). All three checksums matched; `SHA256SUMS` digest `1c229e2603ada5551dd11792247bd65774abdafb20ea5f8d167a7aab17763c52`. Source: Harness `tests/workspace-peers.test.js:30–173`, Fleet `test/workspace.test.ts:12–72`. **No live SSH, installation, recovery control or teardown was tested. O1–O5 live: NOT RUN.**

## Proposal: attended trial, automatic cutoff, deferred physical recovery

**Treat 24 hours as an estimate for returning to ghome, never a timeout for containment.** If the owner cannot return on time, the pilot must stay off indefinitely. Do not rely on a remote cleanup command, a timer inside Pi, a presence lease, or a human reaching the machine after a fault.

### Isolation boundary

Use one new, single-use VM on each distinct machine **only if** an existing, independently managed platform can provide the controls below without changes to production services. Each administrator must attest to reserved capacity and hard CPU, memory, disk and I/O limits. No host mounts, device passthrough, agent forwarding, shared clipboard, host PID access, production credentials, or shared user state. No inspection of existing Pi processes, sessions, dashboards, sockets, logs or vaults, even for comparison. No host reboot or host-wide action as a recovery mechanism.

```text
Named operators ── separate console and stop path ──> independent pilot controls
                                                         │ per-VM cutoff
OrangeLightning pilot VM <── restricted signed relay ──> ghome pilot VM
                 no route to existing Pi sessions or management services
```

Inside each VM require the single-use account, verified offline inputs, private stores, synthetic fixtures and `--workspace-pilot` from Fleet `docs/WORKSPACE-LIVE-ACCEPTANCE.md` §§1–6. Guest networking defaults to deny; permit only the two dedicated endpoints and pinned forced-command relay after Stage 4. No ordinary dashboard enrollment, remote shell or real prompts. Keep the supervisory path outside the guests. Use separate disposable keys per trial and per direction.

**Change requiring review:** §1 currently requires independent local consoles. To operate without someone physically at ghome, approve an isolated VM console on an independent management path as a substitute, with named operators able to stop each side and notify each other outside the relay. They must be present throughout. Preserve all manual scope, mutation-digest, publication and reconnect approvals. No scripted consent. If this substitution or independent control is unavailable, wait for local coverage. Do not create a new host management service to make the trial possible.

### Proposed limits, not observed capabilities

| Condition | Required behavior and responsible party |
|---|---|
| Before enabling either side | Administrators bind a unique run ID to both VM identities, input digests, key references, limits and one UTC window. Pre-arm and prove cutoff **before** allowing traffic. All gates start closed. |
| While attended | Every **10 seconds**, both independent enforcers must receive fresh authenticated presence and health signals for **both** sides over the separate control path. Base the deadline on the older signal. Reject replay, stale signals and guest self-renewal. |
| Stop request, unexpected fault, isolation doubt, or loss of control | Immediately deny new traffic, terminate established pilot flows and disable pilot credentials at the boundary. A short lease enforced independently on each side must expire within **30 seconds of the last valid signal** even if the controller crashes. Stop both pilot VMs within **60 seconds of the last valid signal**. Never wait for the peer. |
| Absolute deadline | Proposed **60-minute** non-extendable window from pilot start. End exercises by minute 50 for normal rollback; both VMs off by minute 60 at the latest, even with healthy signals. Earlier cutoff always wins. Use elapsed-time enforcement that includes suspend; on reboot, resume or uncertain time, deny access before any guest work. No autostart, automatic rearm or reuse. |
| Physical return delayed beyond 24 hours | Keep compute off, access denied and bounded encrypted evidence sealed. Notify the designated custodian independently. Escalate an overdue review; never reopen access or delete evidence because a timer expired. |

The platform must enforce the network and compute deadlines **outside the pilot**, even if the guest freezes or the supervisory process dies. A controller that must issue a final stop command is insufficient. A host or control-plane outage is not proof of shutdown: keep the other side closed and record the missing evidence. No guarantee against underlying hardware failure is implied.

The planned slow request, expired application heartbeat and controlled receiver refusal are not safety signals. Exercise them only while independent supervision is healthy. A real unplanned link failure ends this run; reconnect testing never overrides a safety trip.

### Evidence required before proposing release

1. **Prove containment on disposable lab guests first, not on ghome.** Test the positive relay path, then remove operator signals, stop the controller, freeze a guest, interrupt a busy exchange, replay an old signal, and simulate restart, suspend and time changes. Confirm both new and existing flows stop within the bound, both guests stop on time, and neither can restart with old authority. Exercise the hard deadline with healthy signals. Record evidence from outside each guest; use synthetic neighboring workloads, never existing Pi sessions, to test isolation.
2. **Prove delayed recovery.** Leave the lab pair fenced for at least 24 hours through a simulated operator absence. Verify no reactivation, no resource growth beyond quotas and recoverable evidence. Test the missed-review escalation. A missing observation, unrelated impact, leaked canary or missed deadline blocks use. None of these tests ran in the workspace simulation.
3. **Require a separately reviewed runbook and fresh grants.** Verify that the actual platform supports the tested controls before provisioning, and obtain separate host-specific receipts before opening traffic. Agree the stop channel, operators, limits, evidence custodian, retention and failure hold. Preserve P/N/D/M/F/C and each approval barrier; no automatic first contact.
4. **Finish or quarantine.** Normally close receivers, revoke both directions, allow the required ≥50-second drain and verify no work, restore fixtures, withdraw publications and detach peers/bindings. On a safety trip do not delay containment for graceful cleanup. Record unfinished steps as unresolved. Require a separate approved offline recovery procedure, evidence review, both teardown receipts and explicit per-target cleanup decisions before disposal. VM power-off alone is neither rollback nor a passing receipt.

**Decision today: HOLD.** The next question is whether an already available, isolated control platform can enforce both deadlines without relying on ghome’s guest, the pilot connection or a person on site. If not, use the attended local-console plan instead. No platform capability has been assumed or inspected.
