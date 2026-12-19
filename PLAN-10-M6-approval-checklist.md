# PLAN-10 M6 · OrangeLightning ↔ ghome approval checklist

**User approval recorded for both machines · Stage 0 owner Decision 03 recorded 2026-12-19 11:47 UTC: PROCEED with attended live trial · provisioning, hold review and all live outcomes NOT YET RUN.** A = OrangeLightning. B = ghome. G1a stays paused. This is a per-host decision sheet, not an execution script. Except as expressly authorized by a recorded owner decision, neither naming a host nor completing Step B permits inspection, provisioning, contact, pairing, publication, deletion or rollout. Existing sessions and normal accounts are out of scope on **both** hosts.

Basis: [PLAN-10 §7](PLAN-10-cross-project-workspaces.md#7-delivery-order-and-acceptance-gates) and Fleet `docs/WORKSPACE-LIVE-ACCEPTANCE.md` §§1–8 in the reviewed feature worktree. Section numbers below refer to that runbook. Step B source ID: `828cc3b7b8379911f8f5854bff76869b5275f8d7970c775999550c5e57cee6e3`. This identifies reviewed source, **not** a staged offline installation or its manifest. The simulator cannot satisfy any live row.

## Decision record — one window, separate attestations for A and B

Trial ID: ____ · Runbook revision: ____ · UTC start/end: ____ / ____ · Independent stop channel: ____

| Role / local evidence | A · OrangeLightning | B · ghome |
|---|---|---|
| Owner / operator / provisioning administrator | Requester / ____ / Requester | Requester / ____ / Requester |
| Stop contact / recovery owner (D2) | Requester / Requester | Requester / Requester |
| Approved input manifest digest / resource limits reference | ____ / ____ | ____ / ____ |
| Evidence custodian / retention deadline / failure-hold reference | ____ / ____ / ____ | ____ / ____ / ____ |
| Trial approval by requester (D1) | YES — OrangeLightning | YES — ghome |

**D1 · Trial scope, recorded 2026-12-16 20:12 UTC.** Requester: “I approve the trial on both machines.” [Decision 01](PLAN-10-M6-approval-decision.md) records the review before this entry.

**D1 · Ownership confirmed 2026-12-16 20:16 UTC.** Requester: “A. Yes, I own and administer both machines.” The same person holds both roles on OrangeLightning and ghome. This is one person’s statement, not two independent attestations. It does not assign operators, authorize provisioning or confirm isolation. Separate host evidence, decisions and teardown receipts remain required; the later D3d owner decision records Stage 0 GO and Stage 1 P provisioning for the attended trial.

**D2 · Emergency authority and policy approved 2026-12-16 20:17 UTC.** Requester: “A. I’m the emergency stop and recovery authority for both machines and approve the recommended policy.” On either host, stop immediately on unexpected behavior or isolation failure, independently of the peer connection. Disable only pilot communication and access. Never interrupt existing Pi sessions. Preserve failure evidence until reviewed and require fresh approval before resuming. This decision does not assign operators, confirm an independent stop channel or release Stage 0 or live execution.

**D3 · Option B recorded 2026-12-16 20:22 UTC — open.** The requester reported independent administrative access to both machines. Administrative access alone does not confirm an independent local console on each host (§1) or a separate channel for stop notifications (§7).

**D3a · Recovery availability recorded 2026-12-16 20:29 UTC.** The requester reports access to OrangeLightning now, but not to ghome. They can usually access ghome within 24 hours. This is an estimate, not a guarantee or an immediate stop capability. Simultaneous local operator coverage and the independent notification channel remain unconfirmed. Live execution stays on HOLD; elapsed time does not release it.

**D3b · Operating arrangement recorded 2026-12-18 11:24 UTC — Option C, under owner delegation.** Requester: “For the decisions, decide yourself based on what is best for longterm correctness and quality. Also run the approval yourself.” [Decision 02](PLAN-10-M6-approval-decision-02.md) selects the independently contained alternative as the proposed long-term arrangement, subject to verified live infrastructure, an approved runbook amendment, independent validation and every separate stage grant. This records a proposed operating model, not evidence that the platform controls exist or that the independent stop channel is available. D3 remains open; all 18 cells remain HOLD; live execution stays on HOLD and G1a stays paused.

For **each cell** below record YES / NO / HOLD, responsible approver, UTC decision time, validity window, stop contact and private scope/evidence reference. Reference the header only when identical. A blank, expired, changed or disputed decision is HOLD. Both owners must agree before advancing; a YES grants **only** that row. Keep the receivers closed until row 4. Either owner may stop alone. Emergency cutoff must not wait for a signature, connectivity or deletion approval.

| Stage and authority from §1 | A decision / ref | B decision / ref |
|---|---|---|
| 0 · F/C — agree stop, recovery, custody and cleanup boundaries; no deletion | YES — owner Decision 03 (D3d, 2026-12-19 11:47 UTC) | YES — owner Decision 03 (D3d, 2026-12-19 11:47 UTC) |
| 1 · P — authorize isolated preparation only; administrators attest handoff | YES — owner-authorised p10trial provisioning (D3d) | YES — owner-authorised p10trial provisioning (D3d) |
| 2 · P/N — local preflight, synthetic fixtures and independent public identity comparison only | HOLD | HOLD |
| 3 · D/M/F — approve precise scope, local configuration and fault plan; no contact | HOLD | HOLD |
| 4 · N + D + M + F — separate simultaneous release for first contact | HOLD | HOLD |
| 5 · P/F — start and exercise only the new synthetic sessions and faults | HOLD | HOLD |
| 6 · M/F — local seeds, per-digest decisions, disconnect and separately confirmed reconnect | HOLD | HOLD |
| 7 · F — confirm cutoff and rollback; record actual state even after abort | HOLD | HOLD |
| 8 · C — review evidence, then separately authorize each exact removal | HOLD | HOLD |

### 0–1 · Before any preparation (§1)

- [ ] Both owners agree on the synthetic scope, limits, stop contact, who can revoke each dedicated key, recovery responsibility, evidence recipient, minimum retention, expiry and failure hold. Pre-authorize immediate **pilot-only** cutoff. Confirm no other hold prohibits the proposed stage. No administrative action is implied by this draft.
- [ ] After separate P authorization, each administrator attests to a **new**, single-use, nonprivileged `p10trial` UID, exclusive local home, private process view, Screen, runtime, sockets, agent, vault, caches and temporary storage. No shared mounts, startup hooks, unrelated workloads or personal authentication. Changing `HOME` alone is insufficient. No access to existing ghome sessions, even to establish a baseline. If separation cannot be established by the responsible administrator, stop.
- [ ] Each side has bounded CPU, memory and disk, capacity for one input tree plus ≥1 GiB scratch, and only the approved pilot-pair network path. No production installation, service, firewall or shared configuration changes. Local consoles only, never a privileged shell or an existing Pi session.
- [ ] Independently reviewed offline input includes both protocol **v2** trees, uncommitted files, extensions, dependencies, fixtures, relay and tools. Confirm symlink targets and the pilot-only Fleet mapping. Obtain trusted manifest digests out of band. Neither base commits nor the Step B source ID alone suffice. Receiver absent or closed; no fetch or install during trial.

### 2 · Local evidence only (§§2–3)

- [ ] Operators independently confirm role, private home, clean shell, no pre-existing scratch or dashboard host configuration, verified input contents and tool paths/versions including relay selection. Preserve the original side/UID/device/inode receipt privately **outside the deletion target**. Use three separate pilot consoles per side. No normal dashboard.
- [ ] Independently compare destination, server fingerprint, dedicated inbound/outbound key fingerprints and distinct public workspace IDs/keys. Only `p10-peer`, strict host verification and the fixed workspace forced command; no shell, agent, personal keys, forwarding, multiplexing, general relay or Fleet host enrollment. Comparison is **not** permission to connect. No private key, identity file or store transfer.
- [ ] Create only §3 synthetic `commerce` fixtures with fixed inputs. A: `a-shop` and `lib` (`money` v2); B: `b-shop` and `b-bill` (`billing`, v1 dependency). Different layouts; clean, matching `shop` HEAD and content hashes. B has lock evidence, not a local library. The root canary is outside all bindings. No real repositories, accounts, notes, prompts or provider credentials.

### 3 · Review before configuration (§§1, 3, 6)

Authorize **only** these query directions. Each receiver checks the reciprocal policy. All other directions and operations are denied. No automatic sharing, remote edits or copying indexes, sessions or vaults.

| Requester → target | Permitted operations |
|---|---|
| A `a-shop` ↔ B `b-shop` | inventory, presence, search with snippets, reviewed recall |
| A `lib` → B `b-shop`, `b-bill` | inventory, search with snippets, graph, scan |
| B `b-shop`, `b-bill` → A `lib` | inventory, search with snippets, graph, reviewed recall |

- [ ] D: approve §1 metadata (IDs, package/lock evidence, Git snapshots, versions, relative paths, changes, leases, timings and rule hashes), matching synthetic `src/main.js` lines, symbol/call and finding evidence only. Confirm terms `roundTax`, `const side`, `Pilot`, `integer`, bounded query-scoped hashes of audience-eligible topics for copies and at most one competing-claim follow-up per owner. No unrelated paths, raw stores, secrets or conversation content.
- [ ] M: agree the §6 synthetic texts and audiences below **before** enabling recall. If declined, do not apply the full plan. O4 is BLOCKED; a reduced exercise needs a different reviewed scope and cannot pass M6.
- [ ] F: approve only the specified fixture edits, held/restored billing rule, branch switch, pilot exit/resume, missed heartbeat, one delayed exchange, disarm/rearm, conflicting facts, withdrawal and unpairing. No host-wide fault injection.
- [ ] Before §3 `configure`, compare the whole prior and proposed plans, bindings, roots, permissions, rule hashes, identities and routes. Each owner manually approves the exact displayed digest for their own mutation. Never pipe it to apply. Changed scope or digest requires fresh review. Confirm two bindings, one peer, three reciprocal routes and one local self result without contact. Record A/B configuration approval refs: ____ / ____.
- [ ] While closed, capture direct owner baselines and clean read seals. Only A indexes the library. No consumer index, implicit full scan or implicit test execution. Compare like-for-like snapshots.

### 4–6 · Live barriers and acceptance observations (§§4–6)

- [ ] **First contact:** both owners reconfirm P isolation, N/D/M/F, matching scope, approved window and recovery readiness. Only then allow the fixed receiver. First request is inventory, A then B, never a shell probe. Observe §4 before altering fixtures. Synchronize before and after each read-only seal interval.
- [ ] **Sessions:** after parity and rule restoration, allow one new offline `dash-test / scripted` session per side in its exact `shop`, with only `pilot-A` or `pilot-B`. Private dashboard **must** use `--workspace-pilot`; an empty process directory is insufficient. Require exactly one owned local row. No provider sign-in. On a foreign row quit without selection. Resume B first, then A; keep session identifiers local.
- [ ] **Memory:** approve local writes **before** seeding; the helper saves locally before publication review. Never publish `P10_NOTE_CANARY`. Each publisher reviews text, topic, audience, version, provenance and current digest again. Record each private approval reference below, including withdrawals. No automatic adoption.

| Origin and synthetic fact (§6 exact text) | Topic / audience | Publish / withdraw refs |
|---|---|---|
| A `a-shop` · Pilot shop carts expire daily. | `cart` / shop | ____ / ____ |
| A `lib` · Pilot rounding ties go to even cents. | `rounding` / shop and billing, money v2 only | ____ / ____ |
| A `a-shop` · Pilot totals use integer cents. | `units` / shop, disconnected | ____ / ____ |
| B `b-shop` · Pilot totals use decimal numbers. | `units` / shop, disconnected | ____ / ____ |

- [ ] **Reconnect:** both separately confirm approved offline publications, no pending requests and continuing authority before rearming. A/B rearm refs: ____ / ____. Disarming refuses pilot work; it is not a physical outage or credential revocation. Test B’s withdrawal, then B’s unpairing while reachable **before** A removes its peer. Confirm local-only operation on both and withdraw remaining A publications. Review each mutation digest separately.

## O1–O5 evidence sheet (§§4–6, 8)

Use **PASS / FAIL / BLOCKED / NOT RUN**. Record A and B observations independently; reconcile them into one redacted table. A negative control counts only alongside a working positive control. An expected `partial` must explain what is missing. A missing observation cannot pass. Stop at the first unexpected result, even on successful command exit.

| Outcome | Minimum evidence for PASS | A / B evidence refs | Live result / gap |
|---|---|---|---|
| O1 · dependency | Two distinct clean shop origins at identical HEAD; `roundTax` maps to A’s direct v2 definition. A shop linked, B shop v2 candidate only, billing v1 mismatch. No unsupported equivalence. | ____ / ____ | NOT RUN |
| O2 · impact | All three consumer keys, per-owner text parity, fresh unique library export, `cents` import line 1 and possible call line 2. Distinguish matched A shop, candidate B shop and billing upgrade risk. Per consumer: only `src/main.js` scanned, one `fixture-numeric` finding line 2 matching owner ID/hash. Missing indexes explicit; no invented test hints. Held billing rule yields unavailable/unapproved with zero files scanned; others unaffected; restoration returns parity. | ____ / ____ | NOT RUN |
| O3 · copies | Same HEAD, distinct edits/digests, correct origins, active leases, overlap on `src/main.js`, A `main` vs B `pilot-b`. Both exact resumes: new process, same saved ID/file, cwd and echo locally; other side unaffected. Missed B lease goes active → unknown after expiry, not idle. No foreign session access. | ____ / ____ | NOT RUN |
| O4 · decisions | Both shops see cart and rounding; billing v1 neither, v2 only rounding after synthetic manifest **and** lock change. Both `units` origins require review after reconnect, even for `integer` alone. No stale B claim after withdrawal; no local canary or undisclosed content shared. No winner chosen by time. | ____ / ____ | NOT RUN |
| O5 · resilience | Normal, delayed and receiver-closed measurements. Local progress precedes delayed completion; disconnection gives local results, explicit incomplete/unavailable, no remote bodies or active lease. Reconnect restores coverage. Reachable unpaired B refuses A with no returned hit; after both unpair, one local origin only. No silent omissions, misattribution or leaks. | ____ / ____ | NOT RUN |

**Review limits:** §3 intentionally leaves all consumers unindexed. The live O2 evidence is degraded graph coverage plus direct caller and scan comparisons, not a positive affected-test recommendation. Keep the Step B indexed test comparison labelled **local**. Likewise the receiver fault tests refusal, not loss of the physical network. Do not expand scope to manufacture stronger evidence.

## 7–8 · Stop, review, then decide cleanup (§7 steps 1–3 → §8 → §7 step 4)

**Stop on either owner’s request, expiry, missing grant, identity/scope drift, isolation doubt, unexpected load, foreign row/path, canary leak, unrelated change or failed control.** Stop requests and notify the other owner independently. Each side closes its own pilot locally without waiting for the peer. If isolation is uncertain, **do not source pilot files or touch any session**; the administrator immediately revokes pilot access and holds the environment. Never troubleshoot through other users’ processes, sockets, dashboards, histories, logs, credentials or vaults. No broad signals, service changes, further SSH probes or improvised cleanup.

- [ ] **Containment:** close receivers, clear delay and disable execution. Administrators confirm dedicated key revocation in both directions by private fingerprint reference. Closing is not cancellation; wait at least 50 seconds and independently confirm no accepted pilot work remains. Close only positively identified pilot sessions, Screen and dashboards. Escalate uncertainty.
- [ ] **Rollback:** if trusted, restore any held billing rule, remove peers while still bound, withdraw all remaining owner publications, then detach bindings. Verify zero peers, publications and bindings. For early abort record what was never created and which cases remain NOT RUN. If invalid or uncertain, isolate and hold; never force an apply or alter production.
- [ ] **§8 before deletion:** both review private evidence including refusals and displays. Check clean, dirty and note read seals only across read-only intervals; expected owner edits are separate. Check zero `P10_ROOT_CANARY`, `hidden.js` and `P10_NOTE_CANARY` disclosures, including transmitted text, shared rows and audit data. `.local` is not proof of disclosure. Verify audit fields only `counts`, `decision`, `ms`, `op`, `peer`, `time`; counts only `items`, `paths`, `scanned`, `sessions`, `tests`, integers 0–65,536, with successful search/scan controls. Check values as well as field names.
- [ ] **Redaction:** retain one approved table with window, initials, approvals, both input digests, versions, case labels, abbreviated snapshots, coverage/status, canary counts, first-local and total ms, compact JSON bytes (not wire bytes), gaps and both receipt references. No actual paths, keys, credentials, session IDs/files, snippets, note bodies or raw transcripts. Keep this working sheet and raw outputs private under C.
- [ ] **Separate C decision on each side:** only after evidence review, confirm no evidence hold, clients, workers, foreign files, sockets or nested mounts. Match the original independently retained role/UID/device/inode, ownership, mode, canonical scratch target and inventory. Obtain a fresh explicit approval for **that side’s scratch only**. No reuse. Administrators separately retire only the pilot account, dedicated SSH material, mapping and staged inputs. If held, record inaccessible storage, custodian and review deadline; no deletion and no PASS.

### Two independent teardown receipts — required even on abort

Complete each column separately. Use UTC, initials and private verification references, never raw identifying material. Record `NOT CREATED` with justification where appropriate, not a fictitious teardown. One side cannot attest for the other.

| Required receipt field | A · OrangeLightning | B · ghome |
|---|---|---|
| Trial ID / receipt ID / end or abort reason | ____ | ____ |
| Receiver disabled, delay cleared / UTC | ____ | ____ |
| Inbound and outbound access revoked / administrator ref | ____ | ____ |
| Drain interval and no in-flight jobs / owned sessions and dashboards closed | ____ | ____ |
| Held rule restored if applicable / peers, publications, bindings empty | ____ | ____ |
| Read seals, canary and audit review / evidence recipient and expiry | ____ | ____ |
| Scratch identity rechecked / separate C approval ref / absence verified UTC | ____ | ____ |
| Staged inputs, mapping, dedicated keys and login retired / administrator ref | ____ | ____ |
| No unrelated impact attested within scope / exceptions or hold custodian and deadline | ____ | ____ |
| Local operator + administrator confirmation / owner acceptance / UTC | ____ | ____ |
| Receipt disposition | **PENDING** | **PENDING** |

**M6 decision: HOLD.** Require O1–O5 all PASS, zero unattributed targets, disclosures or unrelated impact, two accepted teardown receipts and both owners’ review of the redacted record. Any missing receipt, unresolved hold or non-PASS keeps M6 open. Record decision, reviewer initials, UTC and gaps: ____. Only after review may the approved redacted observations be proposed for the Fleet acceptance record. No automatic rollout, permanent pairing, G1a resumption or change to other holds.

## Citation self-check

Line-number and line-range audit against the current worktree files. This table records citation accuracy only; it does not change any live gate, stage cell or receipt status.

| Source | Citations checked | Result |
|---|---|---|
| `PLAN-10-M6-approval-decision.md` | Checklist lines 31–43, 95–99 and 117–129; runbook lines 166–169, 210, 255, 467 and 640–644; Fleet `CROSS-PROJECT-WORKSPACES.md:40–44`; Step B status/log and Harness/Fleet fixture/test ranges | MATCH |
| `PLAN-10-M6-approval-checklist.md` | No cross-document line-range citations; `line 1` and `line 2` refer to synthetic fixture content | MATCH |
| `PLAN-10-M6-approval-decision-02.md` | No line-range citations; the staged-input manifest statements at lines 44 and 51 agree with the selected baseline and remain open Stage 0 requirements | MATCH |
| `PLAN-10-M6-containment-evidence.md` | `soak.log:3–11`, `12–34`, lines 35–36 and `37–43`; `scripts/containment/hold.py:43–112` | MATCH |
| `PLAN-10-M6-delayed-recovery.md` | Harness `tests/workspace-peers.test.js:30–173`; Fleet `test/workspace.test.ts:12–72` | MATCH |
| `PLAN-10-M6-stage0-evidence-request.md` | No line-range citations; §1, §2.1, §2.2 and §6 resolve to headings; lines 44 and 51 are supplier-table rows (separator and `S0-INPUT-CONFIRM-A/B`) | MATCH |
| `PLAN-10-cross-project-workspaces.md` | No line-range citations; `src/cart.ts:41` is an illustrative example, not a repository target | MATCH |
| Fleet `docs/WORKSPACE-LIVE-ACCEPTANCE.md` | Runbook fixture line citations at lines 268, 291 and 386 resolve to synthetic `src/main.js` lines 1, 2 and 3 produced by Harness `tests/fixtures/workspace.js:28` and the append at runbook line 375 | MATCH |
| `PLAN-10-M6-approval-decision-03.md` | Stage 0 evidence packet §4.4 lines 135–153; containment evidence lines 61–72; delayed recovery lines 41–62; resolved against the current worktree files | MATCH |

## Decision update — D3c

**D3c · Operating arrangement recorded 2026-12-19 08:42 UTC — attended simultaneous local-console plan; Stage 0 HOLD (superseded by D3d).** The requester directed a Stage 0 decision on whether an already-available isolated control platform can enforce both stop deadlines independently of ghome's guest, the pilot link and a person on site, and to adopt the attended local-console plan if not. [Decision 03](PLAN-10-M6-approval-decision-03.md) finds no such platform demonstrated on the current evidence, supersedes Decision 02's Option C operating arrangement (its technical baseline selection and safety boundaries remain), and adopts the attended simultaneous local-console plan. D3 remains open; all 18 cells remained HOLD; live execution stayed HOLD and G1a stayed paused until the owner direction recorded in D3d.

## Decision update — D3d

**D3d · Stage 0 owner decision recorded 2026-12-19 11:47 UTC — PROCEED with the attended live trial.** Requester instruction: “Record my Stage 0 Decision 03: proceed with the attended live trial — provision p10trial with sudo on both hosts, complete the hold review, then run M6 live acceptance.” The single owner/operator (D1) records Stage 0 GO for both hosts and authorises Stage 1 P provisioning of the new single-use nonprivileged `p10trial` UID with admin `sudo`, completion of the hold review, and then the attended M6 live acceptance. This supersedes the prior 08:42 UTC HOLD disposition in D3c; the attended local-console safety boundaries, isolated-account/isolation requirements, stop rules and no-deletion rule remain. At record time provisioning, hold review, live O1–O5 and teardown receipts are NOT RUN/NOT OBSERVED; live outcomes remain NOT RUN and both receipts PENDING. G1a remains paused.
