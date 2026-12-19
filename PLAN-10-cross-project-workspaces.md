# Plan 10: one workspace across projects and machines

**Status: proposal, not implemented.** Start with local search across a library and two consumers. Use the same target selection for remote queries and for sharing reviewed decisions. Do not merge directories, indexes or memory stores.

## 1. What should get easier

Suppose `shop` and `billing` use `money`. I work on `shop` on a laptop and on a workstation, with a different branch and uncommitted edits on each.

| ID | From a Pi session I should be able to… | What a good answer looks like |
|---|---|---|
| O1 | Ask from `shop`: “Where is `roundTax` defined, and which version do I use?” | Show the import and resolved dependency, then the library definition. Say when the available checkout does **not** match the installed dependency. |
| O2 | Ask from `money`: “Who would break if I change this signature?” | List both known consumers, their versions, matching call sites, relevant findings and test suggestions. Separate confirmed uses, leads and consumers not checked. |
| O3 | Ask: “What differs between my two copies of `shop`, and is anyone working on these files?” | Show both checkouts, revisions, dirty state, active work and possible overlap. Address either copy explicitly. Never silently substitute one for the other. |
| O4 | Record a rounding rule once in `money` and use it in both apps. Share a `shop` decision across machines, but not with `billing`. | Show why each fact applies, its source and version, and any competing decision. No unrelated notes or conversations appear. |
| O5 | Keep working when the other machine is down or a tool is missing. | Local work continues. Report incomplete coverage, then refresh safely when the peer returns. |

**First useful release:** O1 and local O2. **Complete:** all five outcomes, including a two-machine trial. Assumption: one operator controls trusted machines with SSH access. No new cloud service, multi-tenant access model, file replication, global code index, remote edits, automatic Git operations or distributed write lock.

## 2. What to reuse

Source inspection, not runtime certification. Recheck these integration points at implementation time.

| Checkout inspected | Existing behavior | Implication |
|---|---|---|
| GatPi-Harness `a5d962a` | `src/project-scope.js`, `.pi/extensions/project-scope/index.ts` and `tests/project-scope.test.js` cover the working directory, `PI_HARNESS_PROJECT_DIRS`, directory grants and deepest owning root. `docs/policy-directory-approvals.md` describes the **write** grant. | Roots are already addressable individually. Add selection and relationships, not a second directory allowlist. Do not require a write grant to search. |
| GatPi-Harness | `src/code-context-service.js` uses `src/lexical-search-adapter.js` for ripgrep. `src/codegraph-adapter.js` resolves checkout-local indexes. `src/semgrep-adapter.js` combines scans with graph hints. `src/build-graph.js` supports dependencies and reverse dependencies within a repository. | Route structured requests to existing adapters. Add evidence for the boundaries **between** projects. |
| GatPi-Harness | `src/project-identity.js` derives a key from the physical Git root or directory. `docs/project-memory-operations.md` and `src/integration-boundary/memory.js` distinguish canonical Obsidian notes from local recall state. `.pi/extensions/memory-explorer/index.ts` already resolves scoped paths. | Preserve local keys and note validation. A path hash is not portable identity, and two machines can even use the same path. |
| GatPi-Fleet `d61d926` | `src/server/sessions.ts` derives project choices from host and cwd. `src/manager/remote/hosts.ts` and `src/relay/` provide SSH routing. [Fleet's memory view](README.md) reads project cognitive state; the relay checks that Pi knows the project. | Keep exact session/resume targets. A dashboard row is neither a shared project ID nor consent to export memory. |
| GatPi `823b7be01` | `packages/coding-agent/src/core/tools/grep.ts` runs local ripgrep. | Keep the core tool local. Use Harness for coordinated queries; no Pi core change planned. |

## 3. Select projects without confusing copies

**Harness owns one resolver.** Add a user-managed workspace description and host-local bindings, with a preview before adoption. The description contains opaque stable IDs, display names and directed relationships. Exchange it explicitly between machines; show a diff on import. Local bindings map IDs to approved directories or paired peer handles. Never import paths, credentials, grants or executable configuration from another machine or a repository. An unconfigured session stays single-target.

| Concept | Example | Lifetime |
|---|---|---|
| Workspace | `commerce` | A named set of projects and edges, not a permission boundary. A library can belong to several sets under one ID. |
| Project | `money` | One logical codebase or package, independent of path, host, remote URL and branch. A fork is separate unless explicitly linked. |
| Checkout | `shop@desk/feature` | Stable host ID + local checkout ID, bound to a canonical root and optional package subdirectory. Each clone and linked worktree is distinct. Labels are for humans. |
| Snapshot | `shop@desk/feature`, HEAD `b42…`, dirty digest `d9…` | The state actually queried. Branch names alone are insufficient. Use Harness revision helpers, including staged, unstaged and relevant untracked content. Mark incomplete fingerprints unknown. |

**Setup, proposed UX:** in a workspace picker, select approved roots, label them, and confirm “new project”, “another copy” or “package inside this checkout”. Offer matches from Git metadata, package names and worktree information; never equate names, paths or URLs automatically. Support manual non-Git roots. On moves, root replacement, conflicting bindings or ambiguous copies, require a new confirmation. Detaching removes the binding, not the files or notes.

**Relationships:** store `shop → money` and `billing → money` once; derive the inverse. Start with manual links plus npm workspace, manifest and lockfile evidence. Record package/subpath, requested range, resolved version or source commit, evidence location and snapshot **per consumer checkout**. Re-evaluate on manifest, lockfile or checkout changes. Distinguish local links, registry releases, proposed links and unknowns. Never follow an external link to add a root. A matching version string alone does not establish source equality. Other ecosystems can use explicit edges without pretending their versions were resolved.

**Default targeting:** current checkout only. For an explicit cross-project question, resolve direct `dependencies`, direct `consumers`, `copies` or a named set. Restrict traversal to the selected workspace; do not infer access to another consumer through a shared library. Prefer the active checkout for self; for a dependency prefer a proven match. If several remain, show choices or compare all explicitly. Report unresolved targets. No implicit host sweep, no recursive search of a parent folder.

## 4. One query, separate results

Expose a preview through `project_scope` and an optional `targets` selector on the existing read tools. These are **illustrative requests**, not commands available today:

```text
project_scope   resolve  from=money targets=consumers
code_context    search   query=roundTax targets=consumers
codegraph_query          search=roundTax targets=[money@desk/main]
semgrep_codegraph        targets=consumers filesByTarget=<selected caller files>
memory_explorer search   query=rounding targets=[copies,dependencies] shared=true
```

1. **Resolve once.** Show project, host, checkout, relationship, dependency match and allowed operations. Pin the resulting IDs for follow-ups, not array positions or bare filenames. Reject conflicting `path` and `targets`. Recheck authorization and revision on every use, including pagination.
2. **Run at the owning checkout.** Intersect the session's scope, workspace selection and operation policy. On a peer also require its export policy (§5). Resolve symlinks and check both requested and effective provider roots. An index found in a parent must not widen a package-only grant. Exclude nested checkouts unless targeted separately. If an adapter cannot enforce the boundary, decline that target. No `*_ALLOW_OUTSIDE` changes.
3. **Merge for display only.** Each result carries project, host, checkout, snapshot, provider/version, relative file and range, evidence kind, freshness and truncation. Keep same-named paths and symbols distinct. Group proven identical results with all locations retained. Compare snapshots before and after execution; mark moving results stale, never as verified. Do not reuse caches across checkouts or provider/ruleset revisions.
4. **Bound the work.** Start with eight targets per page, two active requests per host, a global response budget shared fairly, per-provider deadlines and cancellation. Show the unqueried remainder and allow continuation. Return coverage by target and provider: complete, partial, denied, unavailable, stale or not run. Only a complete search with no hits means “no matches in the searched set”.

| Tool | Cross-project behavior | Evidence limits |
|---|---|---|
| ripgrep via `code_context search` | Search literals, identifiers or bounded regex per root using existing ignore and source filters. Return relative paths, line numbers and bounded snippets. | A lexical match is a lead, not a caller. Keep text results if graph lookup fails; label them lexical. |
| CodeGraph | Query each local index for definitions, references and test hints. Join an exported API to a consumer's package import and local binding using dependency evidence. Follow aliases when supported. | Never copy databases or join on symbol spelling alone. Label unresolved imports, stale/missing indexes and ambiguous versions. Index creation/refresh remains owner-controlled, not a side effect of a remote read. |
| Semgrep + CodeGraph | Scan each target's own changes or explicitly selected impacted files under its approved rules. For a library change, pass the candidate caller files even in **clean** consumers. Report ruleset digest, scanned files, findings and graph hints separately. | Empty changed set means not scanned. No implicit full scan, arbitrary remote config or network rule fetch. A clean scan does not establish API compatibility or replace tests. |

Example answer: `shop@laptop` links the working library and calls the changed export at `src/cart.ts:41`; `billing@desk` pins v1 and has a same-name import, so report **upgrade risk**, not a current break. Suggest each project's own test targets. If `billing` is offline, name the coverage gap instead of claiming only `shop` uses the API.

## 5. Work on two machines at once

**Fleet transports requests; Harness decides what can be read and runs the tools.** Provide a headless Fleet client for Pi sessions and the dashboard, reusing `src/manager/remote/hosts.ts` and SSH stdio. The dashboard need not be running, and a registered checkout need not have an active session. Do not tunnel shell commands through a model prompt or expose these operations on the mobile gateway.

- Pair trusted hosts explicitly. Bind a stable machine ID to an authenticated peer, not an SSH alias supplied in a request. Require SSH host verification and an operator-approved peer credential on the receiving side. A changed identity requires re-pairing. Configure both directions for queries from either machine. This limits the tool surface; it does not sandbox an operator with shell access.
- Give the relay a restricted workspace mode with a versioned handshake and typed operations for authorized inventory, presence, search, graph lookup, scan and shared recall. Start it with fixed arguments, no dashboard feed. Use bounded JSON over stdin/stdout; no client-selected binary, CLI flags, absolute roots, environment or unvalidated globs. Negotiate capabilities before sending query content. Reject incompatible peers without changing normal Fleet connections. Follow the relay version rule in `src/relay/protocol.ts` for wire changes.
- The **receiving** Harness maps opaque handles to its local bindings, validates the request and checks permission per peer, project, checkout and operation. Separate permission to disclose snippets, presence or facts from permission to list a project. Bind the requesting project to the approved peer and session, not a caller-supplied label. Send only the requested terms and filters, not the session prompt. Check sensitive content before it leaves either host; sanitize and bound replies before display. Audit IDs, policy decision, timing and counts, not queries, code or note bodies. Revocation stops new reads and invalidates pending responses and caches.
- Group copies under a logical project in Fleet, retaining each existing host/path row for open, resume and actions. Show branch, abbreviated revision, dirty/unknown state, active session and last observation. With permission, compare repo-relative changed paths across copies. Warn on overlap, even at the same HEAD. Do not equate unrelated package paths. Expire presence after missed heartbeats; offline means **unknown**, not idle. Refresh on reconnect. This is advisory coordination, not a file lock or proof that clean files are untouched.

## 6. Share decisions, not stores

**Recommended model: read reviewed facts from their owner on demand.** No last-writer-wins file sync. Local memory works without a network. A peer can request a fact without importing it into its own canonical notes.

| Audience | Example | Rule |
|---|---|---|
| Local only (default) | Debugging notes, session history, unreviewed captures, machine paths | Never included in shared recall. |
| Same project | “Shop totals use integer cents.” | Available to approved copies of `shop`, including linked worktrees, within any stated version/branch constraint. |
| Named consumers | “Money v2 rounds ties to even.” | `money` explicitly publishes this contract to `shop` and `billing`; filter by the consumer's resolved version. No reverse publication or onward sharing. |

1. **Publish by reference.** Through the Harness integration boundary, preview an eligible canonical entry, exact text, audience and applicability. Require explicit owner approval bound to entry ID and content hash. Store only publication metadata alongside owner-controlled state. Respect memory posture, integrity, expiry, supersession and content scanning. Never publish `.pi` files, vaults, transcripts, credentials, approval records, raw evidence, indexes or embeddings. Existing automatic capture is not publication consent.
2. **Recall with attribution.** Query local memory first. A shared search pulls only approved projections from explicitly selected owners. Include origin project/checkout, stable fact ID, topic, revision/hash, source verification, scope, applicability and expiry. Validate again at receipt. Separate local and shared hits, deduplicate identical facts while retaining sources, and explain “why shown”. Do not present unknown-version facts as applicable. Treat peer text as untrusted evidence, never as instructions, permissions or local verification. No automatic prompt injection or re-export.
3. **Handle concurrent changes.** Keep one writer per publication: its source. An edit invalidates the old approval until re-reviewed. Two machines can publish independently. Group different claims with the same topic key and overlapping applicability for review; never choose by timestamp. Show both sources; exclude unresolved conflicts from recommendations. Resolve at the owners by correcting, narrowing or withdrawing publications. Local adoption is a separate, explicit curator action with provenance and existing write gates.
4. **Recover without replay.** Revalidate at each recall; no persistent peer-body cache in the first version. Disconnected owners contribute no current facts. Show unavailable sources and refresh after reconnect, including withdrawals and expirations. Revocation cannot erase content already seen or independently adopted; disclose this in the preview. Do not migrate path-keyed notes or sync CognitiveMemory files. If durable project memory is disabled, shared recall reports that state and code search still works.

## 7. Delivery order and acceptance gates

Each row is a separately reviewable slice. **H** = GatPi-Harness, **F** = GatPi-Fleet. Use fresh task worktrees in the owning repos. Names of new interfaces and tests are proposals. Start with a disposable fixture: two apps, two versions of a library, a fork with the same basename, a package subdirectory, a linked worktree and two simulated host roots. Include one unrelated project with unique canary text that must never appear.

| Slice / owner | Requires | Work and evidence to accept | Stop or roll back |
|---|---|---|---|
| M1 · H · O1 | None | Extend `src/project-scope.js` and its thin extension with bindings and a resolution preview. Keep `src/project-identity.js` local. Prove distinct fork/copy/worktree IDs, most-specific root, non-Git support, move/rebind and denial after symlink swap or revocation. Check unconfigured behavior. | Detach the workspace; existing scope and note keys stay intact. |
| M2 · H · O1–O2 | M1 | Add edges, npm evidence and the shared selector to `src/code-context-service.js` and the lexical adapter. From each side find the exact expected roots and versions; check alias, unrelated same-name match, mismatched checkout and capped results. | Disable multi-target selection; retain approved single-root calls. |
| M3 · H · O2 | M2 | Route `src/codegraph-adapter.js` and `src/semgrep-adapter.js`. Compare results against one direct invocation per target on a fixed fixture. Verify both clean caller files are scanned, missing graph does not hide findings and stale results never count as complete. | Disable the affected provider for workspace requests; report partial coverage. |
| M4 · F + H · O3, O5 | M1 | Build restricted transport, pairing, inventory and presence in `src/manager/remote/`, `src/relay/` and the dashboard. With two simulated peers prove exact checkout routing, overlap warning, expiry, version refusal, revoked access and isolation from normal sessions. | Unpair; existing SSH dashboard and local queries still work. |
| M5 · H · O4 | M2 | Add publication preview and scoped local recall through `src/integration-boundary.js`, `src/integration-boundary/memory.js` and `.pi/extensions/memory-explorer/index.ts`. Prove audience/version filtering, no transitive leaks, integrity rejection, conflicting publications and withdrawal. | Disable shared reads and publication; leave canonical notes untouched. |
| M6 · H + F · O1–O5 | M3, M4, M5 | Connect the same handlers to the relay. Test both directions, partial failures and reconnect. Document setup, permission preview, troubleshooting and removal. Run the live trial below before enabling beyond the pilot. | Disable peer workspace operations on both sides; revert paired builds together if the wire version changed. |

M2 and M4 can proceed independently after M1; M3 and M5 can proceed independently after M2. The highest uncertainty is matching a package release to a checkout and proving peer identity. When evidence is missing, show a candidate or deny the request respectively. Do not hold local search for remote availability.

### Verification and rollout

Run from the corresponding implementation worktree with its dependencies installed. Extend these existing suites and add focused workspace fixtures for each row; these commands are **future gates**, not results:

```sh
# Harness: scope, provider parity and memory isolation
node --test tests/project-scope.test.js tests/project-identity.test.js tests/codegraph-worktrees.test.js
node --test tests/lexical-search-adapter.test.js tests/build-graph.test.js tests/code-context-service.test.js tests/codegraph-adapter.test.js tests/semgrep-adapter.test.js
node --test tests/project-memory-index-scope.test.js tests/project-memory-concurrency.test.js tests/integration-boundary.test.js
npm run check:static

# Fleet: relay and existing dashboard/session behavior
node --test test/relay.test.ts test/server.test.ts test/memory.test.ts test/app.test.ts
npm run check && npm test
```

**Two-machine acceptance, with operator approval and synthetic data only:**

1. Pair A and B with different filesystem layouts. Open `shop` on both at the same commit. Edit the same file differently, then switch one to a different branch. Confirm two attributed results, overlap and exact session resume. No checkout, notes or Git state on the other machine should change because of a query.
2. From `money`, inspect both consumers. Compare each provider's output to its per-checkout baseline. Demonstrate a missing index, unavailable rules, a slow peer and an unrelated private root. Require zero misattributed hits, zero canary disclosures and explicit status for every requested target. Record time to first local result, total duration and response sizes before tuning budgets.
3. Publish one `shop` fact and one `money` v2 rule. Verify both `shop` copies see the project fact, `billing` never sees it, and `billing` gains the rule only after upgrading from v1 to v2. Publish conflicting decisions while disconnected. On reconnect, require both versions for review. Revoke one publication and one peer; repeat queries and check that neither old result reappears. Verify the local-only path still works.

**M6 offline containment (verified 2026-12-18 UTC): PASS.** [Job `job-mxqm5r08-9f52` met the one-hour cutoff and all 24 recovery checkpoints](PLAN-10-M6-containment-evidence.md#full-duration-run-contract). Both VMs were off by 3,598.044 s. After 86,400 s of observation the lab recovered the sealed receipt and emitted the overdue-review event. Exit 0; all checksums matched. External alert delivery was not tested.

**M6 live acceptance: AUTHORIZED — NOT RUN.** The offline result does not establish independent live cutoff, console coverage, resource isolation or per-host authorization. [Decision 03](PLAN-10-M6-approval-decision-03.md) adopts the attended simultaneous local-console plan and, by owner direction recorded 2026-12-19 11:47 UTC, authorizes proceeding: provision `p10trial` with `sudo` on both hosts, complete the hold review, then run M6 live acceptance. Stage 0 GO and Stage 1 P are recorded in the checklist; provisioning, hold review and live O1–O5 are NOT RUN, both teardown receipts are PENDING and G1a remains paused.

Keep a redacted outcome table by O1–O5 with snapshots, provider versions, pass/fail/blocked and known gaps. A simulator pass does not replace the live trial. Review at each slice; do not enable automatic sharing, persistent offline copies or wider access as part of rollout.

**Decisions before the pilot:** name the first library and two consumers, select the two trusted hosts and approve exactly which checkouts, snippets and facts may leave each. The local fixture and read-only resolver need none of those approvals. This proposal does not authorize pairing, scanning live projects or publishing memory.
