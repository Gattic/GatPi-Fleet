# PLAN-10 M6 · Approval decision 02 — delegated choices and HOLD

**Decision: HOLD at Stage 0. No preparation, contact, pairing, publication, deletion or live trial is authorized.**

Evidence cut: 2026-12-18 11:24 UTC · Decision authority: explicit owner delegation in this session · A: OrangeLightning · B: ghome

## Delegation and its limits

The requester instructed: “For the decisions, decide yourself based on what is best for longterm correctness and quality. Also run the approval yourself.”

I read this as authority to make the owner-fillable policy choices and to carry the approval record as far as its own controls permit. It does not create live infrastructure evidence, appoint independent people, or authorize live host action. A missing independent stop channel, unverified platform, absent combined staged input and absent independent validation remain HOLD. Treating my own record as independent validation would defeat the control the approval exists to enforce.

## Decisions

| Subject | Ruling | Reason and limit |
|---|---|---|
| **D3b · Operating arrangement** | **Option C — independently contained alternative** | Best aligned with long-term correctness and quality: it avoids depending on simultaneous physical coverage at ghome while keeping the pilot isolated from existing sessions. This selects a proposed architecture only. It does not establish that the required live controls exist, answer D3's independent stop-channel requirement, approve a runbook amendment or release any stage. |
| **Safety and acceptance boundaries** | Preserve all existing controls | Synthetic scope only; immediate pilot-only cutoff on either side; never interrupt existing Pi sessions; preserve failure evidence until reviewed; no deletion without separate C approval; every O1–O5 outcome and both independent teardown receipts remain required. Nothing is waived for speed or convenience. |
| **Technical baseline for a refreshed input** | Use the final tested Harness candidate and reviewed Fleet candidate as the baseline for one new combined staged-input manifest | The selection removes ambiguity about which local source is current. It does not approve staging, installation or execution. The combined manifest and its out-of-band trusted digest still must be created and independently confirmed. |

### Baseline identity

- **Harness:** 1,682-file tested inventory, inventory digest `cd276326cde15b46597f2df64f84f7a6d321fb8c85029abb2a05ad8625dc4aa4`; full suite `398/398`, record revision `content:3c11d44ca68af6f7c51e77fc12135042267d3903e83bd8a034640a3c6dfc6e23`; component artifact `a50a3f95cc0cf3208a5ed765fb3b32217f4ce30633f3d3db4303b371970de6e8`.
- **Fleet:** 378 files, reviewed candidate tree digest `73b06d8bbe53bace8d98ea963ff78768a199347941b2bb5d597ae9a2495963df`; runbook `830027003a904afbe95d04613221c33e06c1c3851c6499d4d5d45eb1ec467999`.
- **Why Step B cannot be reused unchanged:** the current Harness working source differs from Step B's 1,679-file manifest by **10 modified and 3 added files**. Added files are `src/workspace/npm.js`, `tests/helpers/packaged-harness.js` and `tests/workspace-pi.test.js`. The full changed-file list remains available in the retained source records. Step B's candidate cannot identify the staged input for this trial.

## Approval run outcome

| Gate item | Outcome | Remaining gap |
|---|---|---|
| D3b | **RECORDED — Option C** | The choice is a proposed arrangement subject to the conditions above. |
| D3 independent stop channel | **OPEN** | No approved platform attestation or independently enforced stop path has been demonstrated on both hosts. |
| Runbook amendment for Route C | **NOT APPROVED** | Fleet `docs/WORKSPACE-LIVE-ACCEPTANCE.md` still requires local consoles; no reviewed amendment exists. |
| Refreshed combined staged input | **MISSING** | No combined current manifest or owner-confirmed out-of-band digest exists. |
| Operators, administrators, window, limits and custody | **MISSING** | No named operators, concrete UTC window, administrator platform attestations, evidence custodian, retention reference or failure-hold appointment exists. |
| Independent validation and Stage 0 registration | **NOT PERFORMED** | The author of this decision cannot also be its independent validator. No validator or custodian has been appointed. |
| Stage 0 | **HOLD at time of Decision 02** | Both owner cells remained HOLD; policy agreement could not substitute for the missing evidence above. Superseded by the owner's Decision 03 direction recorded 2026-12-19 11:47 UTC. |
| Stages 1–8 | **HOLD / BLOCKED / NOT RUN** | As recorded in [Decision 01](PLAN-10-M6-approval-decision.md); no downstream stage was attempted. |
| Live O1–O5 | **0/5 — ALL NOT RUN** | No live observation supports acceptance. |
| Teardown receipts A / B | **PENDING / PENDING** | No pilot was started and no receipt is claimed. |

## Actions performed

- Recorded the delegated D3b choice and selected the current tested source as the baseline for the next combined staged-input manifest.
- Updated the approval checklist with the attributable delegation and decision.
- Inspected local records and kept all live gates closed. No host was contacted, no existing session or credential was accessed, no test or live run was started, no source was edited, and nothing was committed, pushed, installed, published or deleted.

## What is required to continue

1. Establish and verify a platform that provides the Route C controls, or return to attended simultaneous local coverage with named operators. If neither is demonstrated, remain on HOLD.
2. Create the refreshed combined staged-input manifest from the selected baseline and confirm its digest out of band.
3. Complete every Stage 0 field with actual people, contacts, limits, UTC window, custodian, retention and failure-hold arrangements; approve the required runbook amendment. Have an independent validator and custodian register the completed record.
4. Only after a valid Stage 0 may a separate Stage 1 **P** preparation decision be considered. Live O1–O5 and both teardown receipts remain mandatory for M6 acceptance.
---

**Superseded operating arrangement (2026-12-19):** [Decision 03](PLAN-10-M6-approval-decision-03.md) finds no already-available isolated control platform demonstrated for Option C and adopts the attended simultaneous local-console plan. The Option C ruling above is historical; the technical baseline selection and safety boundaries remain. Stage 0 HOLD was superseded later on 2026-12-19 11:47 UTC by the owner's Decision 03 direction to proceed with the attended live trial.
