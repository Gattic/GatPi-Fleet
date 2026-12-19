# PLAN-10 M6 · Approval decision 01 — OrangeLightning / ghome

**Decision: HOLD at Stage 0. No preparation, pairing or trial authorized.**

Evidence cut: 2026-12-16 20:09 UTC · Reviewer: coding assistant, delegated evidence review · A: OrangeLightning · B: ghome

**I approve the unchanged Step B source as the local technical baseline** and accept the proposed synthetic cases, stop procedure and evidence criteria for owner review. I do not approve their execution. The evidence establishes what was tested locally, not who can authorize actions on either machine. G1a stays paused. No host, account, session, credential or live service was accessed for this review.

## Basis for the decision

- [PLAN-10 §7](PLAN-10-cross-project-workspaces.md#7-delivery-order-and-acceptance-gates), lines 128–136, requires an approved two-machine trial. The [approval checklist](PLAN-10-M6-approval-checklist.md), lines 31–43, requires a current decision from each owner at each stage. **All 18 owner cells are HOLD.** Neither the trial window, independent stop channel, responsible people nor custody terms are filled in. No separate attestations were supplied for this review. This is missing evidence, not a finding that a machine is unsafe.
- **Runbook** below means Fleet `docs/WORKSPACE-LIVE-ACCEPTANCE.md`. Its §1 makes a missing grant blocking. The current request delegates assessment, not the independent acts of both owners or administrators. I left their fields untouched. A technical acceptance here cannot serve as a signature, deployment manifest or per-mutation consent.
- **Step B** below means `.worktrees/ws-fleet/.pi/step-b.SDINAdyR/`. I checked the retained checksum list against its previously recorded digest, verified **57/57** listed files, then ran the reviewed `candidate.py` in no-write mode. All **6/6** recomputed records matched: both source manifests, both installed-dependency records, the change inventory and the candidate ID. They cover 1,679 Harness and 378 Fleet source files, 44 modified/new. The runbook hash matches the Fleet source manifest. This checks consistency with the local record, not independent authentication of either staged input.

| Decision subject | SHA-256 at review |
|---|---|
| Step B `reviewed/candidate.json` | `828cc3b7b8379911f8f5854bff76869b5275f8d7970c775999550c5e57cee6e3` |
| Step B `SHA256SUMS` | `6b545f93f476bce2fa104debe90a76e856375d9a3cc1b660bfd4d47adce3e4d0` |
| Fleet runbook | `830027003a904afbe95d04613221c33e06c1c3851c6499d4d5d45eb1ec467999` |
| M6 checklist | `5e9e9ffe89bf2bbc71a05d1f0fb509f2242bc0b4f687a50e942307746c515f85` |
| PLAN-10 | `35a14033f768afca224f6d4c67ac0df30c81f009081c11a885c1d8c86e2c5f9d` |

## Stage rulings

These are my decisions on the evidence available for **both** sides. Downstream stages were assessed independently for gaps, not attempted. A missing approval never delays an emergency stop.

| Stage | Ruling | Evidence accepted and what is still required |
|---|---|---|
| 0 · Recovery and custody | **HOLD** | Runbook §§1, 7–8 define independent cutoff, review before deletion and retention on failure. Accept those controls on paper. Neither owner has bound them to a window, people, limits and custody terms. See the decision request below. |
| 1 · Preparation | **BLOCKED** | Local source identity passes. No P authorization or separate administrator handoffs for exclusive login, process visibility, private storage and sockets, resource ceilings, restricted connectivity or trusted staged inputs. The simulator proves none of these. |
| 2 · Local preflight | **BLOCKED** | Harness `tests/fixtures/workspace.js:20–31` and runbook §3 define synthetic `shop`, `money` and `billing`. No per-side preflight receipts, tooling checks, public identity comparisons, matched clean shop snapshots or out-of-scope canary observations. |
| 3 · Scope and configuration | **BLOCKED** | The three route groups at runbook lines 166–169 match the checklist, including different permissions for impact vs. dependency queries. Both source protocol constants are v2. The four synthetic publication texts and policies match. No bilateral D/M/F decisions, topic-hash and follow-up consent, owner-reviewed configuration digests or direct baselines. Configuration at line 210 is a separate mutation **before** contact. |
| 4 · Contact | **BLOCKED** | No joint release under §4 line 255, verified live peer bindings or first inventory. A local signed stdio exchange does not establish a trusted network path. |
| 5 · Sessions and faults | **BLOCKED** | The pilot collector test and local resume tests passed. There is no independent evidence of private dashboards, exact resume on both hosts, peer non-interference, read seals or approved fault observations. No existing session may be used as a control. |
| 6 · Sharing and reconnect | **BLOCKED** | Local conflict and withdrawal cases passed. §6 line 467 saves a local note **before** publication review. Neither seed authority, individual digest approvals, bilateral rearm nor live withdrawal and unpairing observations are recorded. |
| 7 · Cutoff | **NOT RUN** | No pilot was started by this review. No evidence of disabled receivers, dedicated key revocation, drain, session closure or removal of pilot grants. No claim of teardown or of resources never having existed. |
| 8 · Evidence and cleanup | **HOLD** | No live evidence package, independent scratch identity checks, accepted receipts or separate C deletion decisions. §8 review must precede §7 step 4. No deletion authorized. |

## What the passing tests actually establish

These are retained results, not a new test run. `wide-candidate.status:1,19` confirms exit 0 and 397 Harness test files; `reviewed/REVIEW.md` records seven individual platform/runtime skips. `f-tests.log:208,442–447` records 422 passes and one user-systemd skip; `wide-fleet.log:63–68` records 56 end-to-end passes. `h-workspaces-final.log:89–94` and `f-focused.log:27–32` show 14 and 4 workspace passes, respectively. The narrower suites overlap the larger ones.

| Outcome | Accepted local evidence (Step B log lines) | Missing two-machine observation | Live |
|---|---|---|---|
| O1 | `h-workspaces-final.log:41–59,77` — binding, version disagreement and lock scope | Both origins, linked vs. candidate and billing mismatch against the same library | NOT RUN |
| O2 | `h-workspaces-final.log:27–35,71` — clean consumer scans, indexed test parity and missing-index behavior | Three checkout keys, owner comparisons, held rule and restoration. The planned live consumers are unindexed; positive test-selection evidence stays local. | NOT RUN |
| O3 | `f-focused.log:15`, `wide-fleet.log:60–61`, `h-workspaces-final.log:53` — collector isolation, local resume and nested presence | Both exact resumes, overlap, branch split, expiry and unchanged read seals | NOT RUN |
| O4 | `h-workspaces-final.log:3–22` — audience, version, conflicting claims and withdrawal | Two-owner publication decisions, billing upgrade, asymmetric recall, exclusions and withdrawal | NOT RUN |
| O5 | `h-workspaces-final.log:20–22` — simulated signed relay, disconnection and revocation; first local 143 ms, total 416 ms, 1,471 JSON bytes | Live slow/refused requests, recovery, unpaired denial, local-only continuity, audit and zero disclosure. Receiver refusal is not a physical outage. | NOT RUN |

The checklist lines 95–99, runbook lines 640–644 and Fleet `docs/CROSS-PROJECT-WORKSPACES.md:40–44` agree: **0/5 live passes**. Teardown receipts: **A PENDING · B PENDING** (checklist lines 117–129). Neither silence nor a successful offline cleanup counts as a receipt.

## Smallest decision that can change the hold

Only Stage 0 needs to be reconsidered now. Obtain **two independent, attributable decisions** for the same review scope: one from A’s owner and one from B’s. Private record references suffice. Each must identify:

1. Trial ID, reviewed revision, UTC start/end, decision time, responsible owner, operator and administrator.
2. Independent stop channel, local stop/recovery contact, dedicated-key revocation responsibility, agreed resource limits and authority for immediate pilot-only cutoff.
3. Evidence recipient/custodian, retention and expiry, failure-hold owner and review deadline. Agree to one redacted report and separate future approval for destruction.

Do not send keys, personal data, raw logs or session details. Matching Stage 0 decisions would permit **considering Stage 1 only**. They would not authorize provisioning, inspection, SSH, publication or cleanup. Reassess any changed input or expired decision; do not carry approvals forward automatically. M6 remains open until every live row passes and both owners accept their independent teardown receipts.
