# PLAN-10 M6 · Stage 0 evidence-request packet

**Status: REQUEST ONLY — Stage 0 remains HOLD. No preparation, host access, pairing, publication, deletion or live trial is authorized.**

Prepared: 2026-12-18 UTC · Target: Stage 0 only · Operating route requested: Option C (independently contained), subject to proof and separate approval.

This packet lists the exact evidence that actual responsible parties must supply for a Stage 0 decision to become reviewable. It names roles, not people. No person, contact, endpoint, identity reference, attestation, window, limit, digest confirmation or decision is supplied or implied by this packet. Existing holds, Decision 02, the approval checklist and G1a's paused state are unchanged.

## 1. Non-negotiable rules

- **Actual supplier only.** An owner supplies owner records; the named holder of a role supplies that person's role/contact record; an administrator supplies only the host/platform evidence they actually control; the independent validator and custodian supply their own records. An owner or agent must not invent or sign for someone else.
- **No self-validation.** The validator must be independent of the decision author and must not validate their own authorship. The custodian must accept custody independently; neither role may be filled by an assumption or by this packet's author. Independence declarations are still subject to the validator/custodian checks below.
- **No invented prerequisites.** A missing platform, person, acceptance, channel, witness, capability, receipt or owner decision is recorded as `HOLD` or `unsupported`/`unverified`, never filled with a plausible value.
- **Privacy.** Actual names, contacts, endpoints, identity documents, private storage locations and raw evidence stay in private artifacts accessible only to the validator and custodian. The public evidence index carries only opaque references, artifact IDs, media types, classifications, byte lengths and SHA-256 digests.
- **Fixed baseline anchors.** Input must derive from the currently selected tested Harness and reviewed Fleet baseline: Harness source inventory `cd276326cde15b46597f2df64f84f7a6d321fb8c85029abb2a05ad8625dc4aa4`, Harness artifact `a50a3f95cc0cf3208a5ed765fb3b32217f4ce30633f3d3db4303b371970de6e8`, Fleet source tree `73b06d8bbe53bace8d98ea963ff78768a199347941b2bb5d597ae9a2495963df`, runbook base `830027003a904afbe95d04613221c33e06c1c3851c6499d4d5d45eb1ec467999`, workspace protocol `2`. These anchors identify the baseline; they do not identify a staged installation.
- **No artifact changes after digesting.** Any edit creates a new artifact ID/revision and invalidates references to the old digest.

## 2. Canonical format and digest rules

### 2.1 Structured evidence (JSON)

Every structured artifact is exactly one UTF-8 file with no BOM, encoded as **RFC 8785 JSON Canonicalization Scheme (JCS)** bytes: lexicographically sorted object keys, no insignificant whitespace, no duplicate keys, no NaN/Infinity, and no trailing newline beyond the JCS output. Arrays retain the order required below. Only the listed fields are allowed. Values use these types:

- `S` nonempty Unicode string; `B` boolean; `I` JSON integer; `T` RFC 3339 UTC timestamp `YYYY-MM-DDTHH:MM:SSZ`; `H` lowercase 64-hex SHA-256.
- `R` = object `{"artifact_id": S, "sha256": H}` referencing another artifact in `S0-INDEX-01`.
- `P` = opaque role/person reference matching `^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$`; it resolves only through private records held by the validator/custodian. It is not an email address, username, hostname or key fingerprint.
- Common fields in every JSON artifact: `schema` (exact fixed string below), `artifact_id` (exact ID below), `trial_id` (`S`, agreed by owners before submission), `principal_refs` (nonempty sorted array of actual `P` refs; for a single-supplier artifact this is `[supplier_ref]`), `authored_utc` (`T`).

**Digest of a JSON artifact** = `SHA-256` of the complete JCS file bytes, written as lowercase hex. No normalization, reformatting, line-ending conversion or trailing newline is permitted. It is verified with `sha256sum` against the exact bytes. No artifact contains its own digest; digests live in `S0-INDEX-01` and in the referencing `R` values.

### 2.2 Non-JSON artifacts

- Markdown (the proposed amended runbook): UTF-8, no BOM, LF line endings, exactly one final LF, no placeholders. Digest is SHA-256 of the exact file bytes.
- `S0-INPUT-SHA256SUMS-01`: ASCII, one line per regular file as `<64-lowercase-hex><two spaces><relative-POSIX-path>\n`, sorted by path bytes, no comments/headers, excluding itself. It must equal the projection of the regular-file entries in `S0-INPUT-MANIFEST-01` and pass `sha256sum -c` from the input root.
- Supporting evidence (`S0-SUPPORT-*`): any immutable file delivered byte-for-byte as observed/generated (JSON, text, PDF, image or binary); no reformatting. Digest is SHA-256 of exact raw bytes. Its index row records media type and `public`/`private` classification.

### 2.3 Index and references

`S0-INDEX-01` is the authoritative list of every supplied artifact and supporting evidence file, with exact byte length and digest. It cannot contain itself; its own digest is bound in `S0-VALIDATION-01` and `S0-REGISTER-01`. Every `R` in any artifact must resolve to an index row with the same `artifact_id` and `sha256`. Referencing an unfiled or changed artifact is invalid.

## 3. Who must supply each artifact

| Artifact ID / type | Actual supplier required | Purpose |
|---|---|---|
| `S0-ROLE-<opaque>` | Each natural person, for their own roles only | Personal role acceptance and conflict disclosure |
| `S0-CONTACT-<opaque>` | The same person, privately | Actual reach/stop/notification contact; only digest is public |
| `S0-CAPACITY-A`, `S0-CAPACITY-B` | Provisioning administrator for that host | Available/reserved resource limits and clamping conditions |
| `S0-PLATFORM-A`, `S0-PLATFORM-B` | Administrator of the existing independent platform serving that host | Route C capability claims with immutable evidence |
| `S0-RUNBOOK-01-META`, `S0-RUNBOOK-01-MD` | Fleet runbook maintainer or owner-authorized runbook author | Proposed Route C amendment, complete text and base/digest binding |
| `S0-INPUT-MANIFEST-01`, `S0-INPUT-SHA256SUMS-01` | Input preparer (named by the owners; must be an actual actor) | Complete byte-level offline input inventory |
| `S0-INPUT-CONFIRM-A`, `S0-INPUT-CONFIRM-B` | Owner A and Owner B separately | Out-of-band confirmation of the exact input manifest digest |
| `S0-TERMS-01` | Owners A and B jointly | The single agreed Stage 0 scope, window, limits, stop/recovery, retention and failure-hold terms |
| `S0-CUSTODY-01` | Proposed custodian personally | Acceptance of custody, retention terms and failure-evidence hold |
| `S0-DECISION-A`, `S0-DECISION-B` | Owner A and Owner B separately | Attributable Stage 0 decision (`YES`/`NO`/`HOLD`) bound to the exact terms/evidence |
| `S0-INDEX-01` | Independent validator | Complete digest index of all received bytes |
| `S0-VALIDATION-01` | Independent validator | Check-by-check validation and conflicts declaration |
| `S0-REGISTER-01` | Custodian | Registration receipt binding the validator record to retained bytes |
| `S0-SUPPORT-<opaque>` | Whoever observed/created the immutable evidence | Supporting test, measurement, platform or channel evidence |

## 4. Exact artifact fields

All schemas below include the common fields from §2.1. `R` values follow §2.1 exactly. Unless a conditional field is stated, no extra fields are allowed.

### 4.1 `S0-ROLE-<opaque>` — personal role acceptance (JSON)

`schema = "plan10-stage0-role-v1"`; sole principal is `person_ref`. Supplier: only that person.

```text
person_ref: S                 (must equal principal_refs[0])
side: "A" | "B" | "BOTH"
roles: [S]                    (sorted unique subset of: owner, operator,
                               provisioning_admin, platform_admin, stop_contact,
                               recovery_owner, key_revoker_inbound,
                               key_revoker_outbound, evidence_recipient, custodian,
                               failure_hold_owner, runbook_maintainer,
                               input_preparer, validator)
accepts_roles: B              (must be true to count)
contact: R                    (must reference that person's S0-CONTACT-<opaque>)
conflicts: {
  is_decision_author: B,
  is_operator: B,
  is_admin: B,
  is_custodian: B,
  other_relationship: S       (empty string when none)
}
operator_coverage: {          (REQUIRED only if roles includes operator;
                               forbidden otherwise)
  start_utc: T,
  end_utc: T,
  console_path_ref: S,
  stop_method_ref: S,
  notify_other_side_independently: B
}
```

### 4.2 `S0-CONTACT-<opaque>` — private contact record (JSON, private)

`schema = "plan10-stage0-contact-v1"`; sole principal is `person_ref`. Supplier: that person personally. Never place this file in a public location.

```text
person_ref: S
side: "A" | "B" | "BOTH"
roles: [S]                    (must equal the roles in the role record)
contact_value: S              (actual reachable contact, private)
notification_channel: S       (actual independent notification path, private)
stop_method_ref: S            (nonempty for owner, operator, stop_contact,
                               recovery_owner, custodian, failure_hold_owner;
                               empty string otherwise)
storage_contact_ref: S        (nonempty for custodian and evidence_recipient;
                               empty string otherwise)
```

### 4.3 `S0-CAPACITY-A`, `S0-CAPACITY-B` — resource bounds (JSON)

`schema = "plan10-stage0-capacity-v1"`; sole principal is the provisioning administrator. Supplier: that host's provisioning administrator.

```text
side: "A" | "B"
admin_ref: S
capacity_basis: "reserved" | "measured"
limits: {
  cpu_cores: I                (> 0),
  memory_mib: I               (> 0),
  disk_mib: I                 (> 0),
  io_limit_ref: S             (nonempty exact limit reference),
  scratch_min_mib: I          (>= 1024),
  input_tree_bytes: I         (>= 0)
}
free_before_stage_bytes: I    (>= input_tree_bytes + scratch_min_mib * 1048576)
hard_boundary_ref: S          (responsibility/mechanism reference)
pressure_policy: "STOP_NO_RECLAIM"
evidence_refs: [R]            (nonempty; immutable measurements/reservations)
```

### 4.4 `S0-PLATFORM-A`, `S0-PLATFORM-B` — Route C platform evidence (JSON)

`schema = "plan10-stage0-platform-v1"`; sole principal is the administrator of the existing independent platform serving that side. This requests evidence for the selected Route C arrangement. `support_status: "supported"` requires all twelve controls `supported`, each with nonempty `evidence_refs` and empty `limitation`. Observed evidence must come from outside the guest; a controller command alone is not proof of enforced cutoff.

```text
side: "A" | "B"
platform_identity: S
platform_revision: S
management_boundary_ref: S
support_status: "supported" | "unsupported"
limitations: [S]
controls: [                    (sorted by id; exactly these twelve IDs)
  { id: S, result: "supported" | "unsupported" | "unverified",
    evidence_refs: [R], limitation: S }
]
```

Required control IDs: `C01_outside_guest_enforcement_freeze_and_controller_loss`; `C02_network_cutoff_within_30s`; `C03_guest_poweroff_within_60s`; `C04_presence_every_10s_uses_older_signal`; `C05_reject_replay_stale_and_guest_self_renewal`; `C06_absolute_60m_deadline_including_suspend_and_clock_change`; `C07_no_autostart_auto_rearm_or_snapshot_restore`; `C08_reboot_resume_denial_before_guest_work`; `C09_isolation_from_existing_sessions_and_host_management`; `C10_hard_cpu_memory_disk_io_limits_reserved`; `C11_sealed_encrypted_evidence_recovery_no_auto_delete`; `C12_independent_custodian_notification_and_overdue_escalation`.

### 4.5 `S0-RUNBOOK-01-META` + `S0-RUNBOOK-01-MD` — proposed runbook amendment

Supplier: Fleet runbook maintainer or the owner-authorized author, who must be identified by a matching `S0-ROLE-<opaque>`. `S0-RUNBOOK-01-MD` is the complete proposed amended runbook as raw Markdown per §2.2; no diff-only fragment or unresolved placeholder is valid.

`S0-RUNBOOK-01-META`, `schema = "plan10-stage0-runbook-meta-v1"`:

```text
base_document: "docs/WORKSPACE-LIVE-ACCEPTANCE.md"
base_sha256: "830027003a904afbe95d04613221c33e06c1c3851c6499d4d5d45eb1ec467999"
amended_document: R           (must reference S0-RUNBOOK-01-MD)
proposed_route: "C"
changed_sections: [S]
preserved_gates: [S]          (sorted; must include P, N, D, M, F, C)
requires_separate_grants: B   (must be true)
summary: S
maintainer_ref: S
```

### 4.6 `S0-INPUT-MANIFEST-01` + `S0-INPUT-SHA256SUMS-01` — complete input snapshot

Supplier: actual input preparer, with a matching role record. `S0-INPUT-MANIFEST-01` is canonical JSON per §2.1; `S0-INPUT-SHA256SUMS-01` is the raw ASCII checksum list defined in §2.2.

```text
schema: "plan10-stage0-input-manifest-v1"
baseline: {
  harness_artifact_sha256: H   (must equal Harness artifact anchor in §1),
  harness_source_inventory_sha256: H (must equal §1),
  fleet_source_manifest_sha256: H    (must equal §1),
  fleet_runbook_sha256: H      (must equal §1),
  workspace_protocol: I        (must equal 2)
}
root_names: ["bin", "fleet", "harness"]   (exact array, sorted)
entries: [                       (all dirs/files/symlinks under roots; sorted by path)
  { path: S, kind: "file", mode: S, bytes: I, sha256: H }
  | { path: S, kind: "dir", mode: S }
  | { path: S, kind: "symlink", target: S }
]
counts: { dirs: I, files: I, symlinks: I, total_bytes: I }
excluded: [ { pattern: S, reason: S } ]  (sorted by pattern; may be empty)
receiver_state: "absent_or_closed"
fleet_mapping: "/home/p10trial/.local/share/pi-dash -> /home/p10trial/input/fleet"
```

Constraints: paths are relative POSIX paths without leading `/`, `.` or `..` components; `mode` matches `^0[0-7]{3}$`; `kind: "symlink"` uses the exact `readlink` target with no `mode`/`bytes`/`sha256` keys; file/dir entries have no `target` key. Every symlink must resolve inside the input root; no duplicates; counts and SHA256SUMS projection must match entries exactly. No host fetch, install or production tree is part of this request.

### 4.7 `S0-INPUT-CONFIRM-A`, `S0-INPUT-CONFIRM-B` — out-of-band manifest confirmation (JSON)

`schema = "plan10-stage0-input-confirm-v1"`; sole principal is that side's owner. Supplied separately by Owner A and Owner B after each independently receives/compares the manifest digest through a channel distinct from the manifest-delivery channel.

```text
side: "A" | "B"
owner_ref: S
manifest: R                    (must reference S0-INPUT-MANIFEST-01)
confirmed_sha256: H            (must equal manifest.sha256)
received_via_ref: S            (opaque reference to the independent channel)
received_utc: T
confirmed_utc: T
matches_own_copy: B            (must be true)
channel_independent_of_manifest_delivery: B (must be true)
```

### 4.8 `S0-TERMS-01` — agreed Stage 0 terms (JSON)

`schema = "plan10-stage0-terms-v1"`; principals are the Owner A and Owner B refs jointly (may be one actual owner only where existing ownership evidence already says one person owns both; the two separate decisions below are still required). Supplier: Owner A + Owner B.

```text
terms_revision: I              (>= 1)
route: "C"
scope_refs: [ { document: S, sha256: H, sections: S } ] (nonempty; current checklist and plan)
runbook_meta: R
runbook_document: R
input_manifest: R
input_confirmations: { A: R, B: R }
platform_evidence: { A: R, B: R }
capacity: { A: R, B: R }
window_start_utc: T
window_end_utc: T
stop_channel_ref: S
notification_channel_ref: S
stop_independent_of_pilot: B
pilot_only_cutoff_preauthorized: B
synthetic_only: B
existing_sessions_excluded: B
operator_refs: { A: [S], B: [S] }             (nonempty sorted arrays)
admin_refs: { A: S, B: S }
key_revokers: {
  A: { inbound: [S], outbound: [S] },
  B: { inbound: [S], outbound: [S] }
}                                               (nonempty sorted arrays)
recovery_owner_refs: { A: S, B: S }
stop_contact_refs: { A: S, B: S }
approved_limits: {
  A: { cpu_cores: I, memory_mib: I, disk_mib: I, io_limit_ref: S,
       scratch_min_mib: I, input_tree_bytes: I },
  B: { cpu_cores: I, memory_mib: I, disk_mib: I, io_limit_ref: S,
       scratch_min_mib: I, input_tree_bytes: I }
}
custodian_role_ref: S
evidence_recipient_refs: [S]   (nonempty sorted)
minimum_retention_days: I      (>= 1)
evidence_expiry_utc: T
failure_hold_owner_ref: S
failure_review_deadline_utc: T
deletion_requires_separate_c: B (must be true)
stage1_requires_separate_decision: B (must be true)
other_holds_checked: [ { ref: S, clear: B } ] (sorted by ref; may be empty)
```

### 4.9 `S0-CUSTODY-01` — custodian acceptance (JSON)

`schema = "plan10-stage0-custody-v1"`; sole principal is the proposed custodian. Supplier: that person personally, after `S0-TERMS-01` exists.

```text
custodian_ref: S
terms: R                       (must reference S0-TERMS-01)
accepts_custodian: B           (must be true)
accepts_retention_policy: B    (must be true)
accepts_failure_hold: B        (must be true)
private_storage_ref: S
evidence_receiving_method_ref: S
conflicts: {
  is_decision_author: B,
  is_operator: B,
  is_admin: B,
  is_validator: B,
  other_relationship: S
}
```

### 4.10 `S0-DECISION-A`, `S0-DECISION-B` — separate Stage 0 owner decisions (JSON)

`schema = "plan10-stage0-decision-v1"`; sole principal is that side's owner. Supplier: Owner A or Owner B separately. A decision is invalid if any referenced digest changes or its validity window has expired.

```text
side: "A" | "B"
owner_ref: S
decision_id: S
decision: "YES" | "NO" | "HOLD"
stage: 0
decision_scope: "Stage 0 only"
checklist_ref: { document: S, sha256: H }
terms: R
input_manifest: R
input_confirmation: R
runbook_meta: R
custody_acceptance: R
valid_from_utc: T
valid_until_utc: T
approved_window_start_utc: T
approved_window_end_utc: T
runbook_amendment_approved: B
conditions: [S]
```

### 4.11 `S0-INDEX-01` — digest index (JSON)

`schema = "plan10-stage0-index-v1"`; sole principal is the independent validator. Supplier: validator. It contains every other supplied artifact and supporting evidence file, including private-classified files by digest only. It excludes itself.

```text
index_revision: I              (>= 1)
artifacts: [                   (sorted by artifact_id; unique)
  { artifact_id: S, path: S, media_type: S,
    classification: "public" | "private", bytes: I,
    sha256: H, principal_refs: [S], authored_utc: T }
]
```

### 4.12 `S0-VALIDATION-01` — independent validation (JSON)

`schema = "plan10-stage0-validation-v1"`; sole principal is the independent validator. Supplier: validator. `checks` is sorted by `check_id` and contains exactly `V01`–`V10` below. No check may be `PASS` without matching `evidence_refs`.

```text
validator_ref: S
index: R
terms: R
decisions: { A: R, B: R }
custody_acceptance: R
runbook_meta: R
runbook_document: R
input_manifest: R
outcome: "VALID_YES" | "HOLD" | "REJECTED"
checks: [ { check_id: S, result: "PASS" | "FAIL" | "HOLD",
            evidence_refs: [R], note: S } ]
conflicts: {
  is_decision_author: B,
  is_operator: B,
  is_admin: B,
  is_custodian: B,
  other_relationship: S
}
```

Required checks (one-to-one mapping in §6): `V01_input_snapshot_complete_matches_baseline_and_checksums`; `V02_two_out_of_band_input_digest_confirmations`; `V03_route_c_platform_and_independent_stop_proof_both_sides`; `V04_route_c_runbook_amendment_complete_hash_and_gates`; `V05_operators_admins_stop_recovery_revokers_contacts_and_window`; `V06_bounded_resource_limits_and_capacity_both_sides`; `V07_synthetic_scope_safety_boundaries_and_no_other_holds`; `V08_custody_retention_expiry_and_failure_hold_acceptance`; `V09_separate_owner_decisions_yes_and_bound`; `V10_evidence_index_cross_bindings_and_independent_validator_custodian`.

### 4.13 `S0-REGISTER-01` — custodian registration receipt (JSON)

`schema = "plan10-stage0-register-v1"`; sole principal is the custodian. Supplier: custodian. `authored_utc` is the registration time.

```text
registration_id: S
custodian_ref: S
validation: R
index: R
terms: R
decisions: { A: R, B: R }
stored_private_ref: S
outcome: "REGISTERED_VALID_YES" | "REGISTERED_HOLD" | "REJECTED_NOT_REGISTERED"
scope: "Stage 0 evidence receipt only"
conditions: [S]
```

## 5. Assembly order and digest binding

1. Owners agree on a non-invented `trial_id` and on who actually holds each role; each actual person supplies their own `S0-ROLE-<opaque>` and private `S0-CONTACT-<opaque>`. No placeholder person may be inserted to make validation pass.
2. Provisioning administrators supply `S0-CAPACITY-A/B`; platform administrators supply `S0-PLATFORM-A/B` with raw supporting files under `S0-SUPPORT-*`; the runbook maintainer supplies `S0-RUNBOOK-01-META` and the complete `S0-RUNBOOK-01-MD`; the input preparer supplies `S0-INPUT-MANIFEST-01` and `S0-INPUT-SHA256SUMS-01`.
3. Owner A and Owner B each independently supply `S0-INPUT-CONFIRM-A/B` after separate out-of-band confirmation of the exact manifest digest.
4. Owners A and B jointly supply `S0-TERMS-01`, binding the exact artifact digests and terms. The actual custodian then supplies `S0-CUSTODY-01` bound to that terms digest. Owner A and Owner B then separately supply `S0-DECISION-A/B`; both must reference the same terms, input manifest, runbook, custody acceptance and own window/evidence.
5. The independent validator compiles `S0-INDEX-01` from exact delivered bytes, then supplies `S0-VALIDATION-01`. The custodian records `S0-REGISTER-01` bound to the validation and index digests. The full `S0-INDEX-01` digest is bound externally in both the validation and registration records; no self-digest is used.
6. Any changed byte changes its digest. The old `R` references become invalid; the validator must issue a new index/validation and the custodian a new registration. Owners must reissue decisions after any referenced digest or term changes.

## 6. Hold and acceptance mapping

- **Submission alone changes nothing.** This packet and any partial artifacts leave Stage 0 on **HOLD**, all 18 stage cells on **HOLD**, live O1–O5 **NOT RUN**, teardown receipts **PENDING**, and G1a **PAUSED**.
- **No approval exists unless:** `S0-INDEX-01` and `S0-VALIDATION-01` exist and bind every supplied artifact; validation outcome is `VALID_YES`; all ten checks are `PASS`; both `S0-DECISION-A` and `S0-DECISION-B` are `YES` for the same current terms/evidence/window; the validator and custodian are actual independently accepted roles; and `S0-REGISTER-01` records `REGISTERED_VALID_YES`.

**One-to-one check mapping:** each Stage 0 condition below is checked by exactly one V ID, and each V ID checks exactly one condition.

| Stage 0 hold condition | Check |
|---|---|
| 1. Refreshed offline input is complete, matches the fixed baseline/protocol v2, has safe symlinks/mapping and a consistent `SHA256SUMS` projection | `V01` |
| 2. Both owners independently confirm the exact input manifest digest out of band through channels separate from manifest delivery | `V02` |
| 3. Route C platform evidence proves the independent stop channel and outside-guest containment controls on both sides | `V03` |
| 4. Complete Route C runbook amendment matches the base digest and preserves every gate | `V04` |
| 5. Actual operators, administrators, stop/recovery contacts and key revokers accept their roles; operator coverage and UTC window are fixed | `V05` |
| 6. Bounded CPU, memory, disk and I/O limits include the input tree plus ≥1 GiB scratch and fit reserved/measured capacity on both sides | `V06` |
| 7. Synthetic-only scope, excluded existing sessions, pilot-only cutoff, separate deletion approval and no unresolved other holds are agreed | `V07` |
| 8. Custodian, evidence recipient, retention/expiry and failure-hold acceptance are complete | `V08` |
| 9. Owner A and Owner B separately record `YES` for the same current terms, evidence, runbook, custody acceptance and window | `V09` |
| 10. The complete immutable evidence index/cross-bindings are valid and the actual validator and custodian accept their independent roles | `V10` |

The later production of `S0-VALIDATION-01` (`VALID_YES`) and `S0-REGISTER-01` (`REGISTERED_VALID_YES`) is the terminal gate after checks V01–V10; it is not an extra evidence condition.

- **Any missing, unsupported, unverified, expired, conflicting or changed item is `HOLD`.** In particular: a platform that cannot prove a control; no independent platform administrator evidence; an unaccepted custodian/validator; one missing owner decision; no actual operator/contact; an input confirmation not from a separate channel; a runbook hash that differs; or any artifact not in the index. Do not downgrade or infer a `PASS`.
- **Even after a valid Stage 0 record exists:** it permits **consideration of Stage 1 P only**. It does not authorize host inspection, provisioning, key use, contact, pairing, publication, live O1–O5 execution, deletion, rollout or G1a resumption. Those remain separate decisions.
- **No hosts, credentials or production data.** This request requires no host access, no existing-session inspection, no production key material, no normal account changes and no commits. Actual contacts remain private; only their SHA-256 digests and opaque references enter the public evidence record.

## 7. Custodian intake checklist

- [ ] Receive every artifact in its original delivered bytes into private storage; record receipt UTC and byte length; compute `sha256sum` without reformatting or normalization.
- [ ] Confirm every structured file satisfies §2.1, Markdown and checksum files satisfy §2.2, and every reference resolves to one `S0-INDEX-01` row with the same artifact ID and digest.
- [ ] Check `trial_id`, artifact IDs and revisions are unique, no artifact contains its own digest, and no referenced artifact is missing, changed or outside the index.
- [ ] Verify `S0-INDEX-01` matches all received bytes; confirm neither the validator nor custodian has an undeclared conflict, and both are actual accepted roles distinct from the decision author.
- [ ] Verify owner A and owner B decisions reference the same terms, input manifest, runbook, custody acceptance, validity window and exact digests; reject expired or `HOLD` decisions.
- [ ] Verify private contacts and identity references resolve in private storage, public index rows do not contain names, contacts, endpoints or raw private paths, and notification/stop channels are recorded as independent.
- [ ] Confirm validator outcome is `VALID_YES` with all ten checks `PASS` and evidence references; otherwise record `REGISTERED_HOLD` or `REJECTED_NOT_REGISTERED` — never infer a pass or alter a supplier's bytes.
- [ ] Store `S0-VALIDATION-01`, `S0-INDEX-01`, the owner terms/decisions and all supporting artifacts together; record `S0-REGISTER-01` bound to their digests and keep the Stage 0/live holds unchanged.
- [ ] Return a receipt stating registration outcome, exact stored digest list, missing/invalid items if any, and next review deadline; do not authorize staging, host access, deletion or Stage 1 preparation.
---

**Route status (2026-12-19): NOT SELECTED FOR THE ACTIVE PLAN.** [Decision 03](PLAN-10-M6-approval-decision-03.md) adopts the attended simultaneous local-console plan because no already-available Route C platform is demonstrated. This Route C evidence packet is retained as historical specification only; it is not the active Stage 0 path. Stage 0 remains HOLD and all existing holds are unchanged.
