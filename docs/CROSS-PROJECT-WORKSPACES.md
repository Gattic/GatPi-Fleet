# Cross-project workspaces: Fleet pilot

**Opt in only. Live two-machine acceptance is still required.** Fleet transports one scoped request per exchange to the machine that owns a checkout. Workspace protocol v2 requires matched Fleet and Harness builds; reviewed recall may make one additional exchange per selected owner to check competing claims. Harness resolves the exact checkout, checks its current permissions and runs local tools. There is no hosted database, dashboard subscription, mobile route, remote shell tool or background synchronization. Ordinary session, history and restart actions still target the original host and directory.

For the proposed **OrangeLightning ↔ `ghome`** trial use the [isolated live acceptance runbook](WORKSPACE-LIVE-ACCEPTANCE.md) **instead of the general installation steps below**. Host selection is not permission to connect. Leave all existing sessions, users and installations alone; without dedicated pilot accounts the trial is blocked.

## Setup on two trusted machines

1. Agree on the machines, disposable library and two consuming apps, allowed directions and exactly what may cross the network. Use synthetic data only for the trial. The operator needs an already trusted SSH login with verified host keys. This protocol restricts workspace queries, not the shell capabilities of the operator who owns the SSH account.
2. Use the workspace-aware Fleet and Harness versions on both sides. Follow [remote host installation](../README.md#remote-hosts) only after deployment approval. The receiving installation must include `~/.local/share/pi-dash/bin/pi-dash-relay` with `workspace` support. No active Pi or open dashboard is needed for queries. The transport uses the existing SSH command builder with strict host-key checking, no forwarded agent and the fixed `workspace` argument. This mode is for SSH, not a WSL host entry.
3. Follow GatPi-Harness `docs/cross-project-workspaces.md` for the local directory scope, IDs, picker, CLI inputs, catalog transfer, marker hashes, operation lists, publication preview and removal. Choose the same logical project IDs, but a separate checkout ID for each clone or worktree. A catalog must never include grants, machine paths or private keys.
4. On each host, as the operator, link **local trusted installations**. For example:

   ```sh
   WS=/absolute/path/to/GatPi-Harness/src/workspace/cli.js
   node "$WS" init
   node "$WS" link /absolute/path/to/GatPi-Fleet/src/manager/remote/workspace.ts
   ```

   For a built Fleet installation use its `dist/manager/remote/workspace.js`. Re-link after moving installations. The user-private runtime file points at these modules. Do not point it at code from a project being searched.
5. Verify the public keys out of band. On A list B's public key, local SSH alias and approved checkout handles under `peers`. Add routes with `here` (A checkout), `there` (B checkout), `send` and `receive`. Mirror them on B with the directions reversed. Empty directions deny access. Confirm each machine's `configure` preview before applying its digest. The SSH environment must satisfy the receiver's own directory scope. A dashboard host being online is not a grant.
6. From A, try `project_scope` with `operation: "resolve"` and `targets: "copies"` first. A separately versioned greeting advertises the restricted operations; the client checks the server's signature before sending terms. Both sides verify signed frames bound to a fresh challenge. A changed key requires explicit re-pairing. Requests are size- and time-limited, audited by metadata only, and the relay exits after one request. Normal relay RPC and bridge schemas are unchanged.

## Using Fleet

Select a **local** Pi session in a configured checkout and press **`W`**. If several workspaces include it, set `GATPI_WORKSPACE` to the desired workspace ID when launching the dashboard. The read-only view groups copies by project and shows origin keys, revision, dirty status, recent lease IDs, observation time and paths with potential overlap. It refreshes every 15 seconds while open. Use the normal session picker (`n`, then `→` for history) for actions on a specific host and path.

Presence is a 15-second heartbeat from an opted-in Harness session. Start a new, opted-in session after configuring the binding. Do not restart existing sessions for the pilot. After 45 seconds without renewal the lease is not active. A disconnected peer or missing heartbeat is **unknown**, not idle. Overlap is a warning, not a lock. It cannot detect intentions to edit a clean file. Use Harness `project_scope presence` to continue beyond the first page. Close the view with Escape.

**Troubleshooting.** For `denied` inspect the exact direction, local operation list and requester's binding. For `unavailable` check the SSH alias, verified host key, matching versions, linked modules, provisioned tools, non-interactive SSH environment and current physical directory identity. Inspect `~/.config/gatpi-workspace/requests.jsonl` for decisions, timing and bounded counts of returned items, paths, scanned files, sessions and tests, not query contents. Check the owner-local index, selected file list and pinned rules for `partial` or `not-run`. Never work around an unavailable host by silently using a different checkout.

**Removal.** Withdraw shared facts at their owners, remove the route or peer on both machines with reviewed `configure` replacements, then detach local bindings if desired. Previously seen text is not recalled from another person's notes. No removal of directories, notes, sessions, indexes, normal Fleet hosts or SSH keys is required. Roll back both installations together if the workspace wire contract changes.

## Acceptance record

PLAN-10 Step B, workspace protocol **v2**. Source baselines: Fleet `d61d926`, Harness `a5d962a`; uncommitted candidate, not deployed. The base commits alone do not identify the tested source. The local review record includes tracked and new files, extensions and both npm lockfiles. Node 22.22.2, ripgrep 15.2.0, CodeGraph 1.5.0 and Semgrep 1.173.0. Fixture commits, home directories, credentials and private bodies are disposable, not copied into this record. The simulator uses separate Node processes, real stdio framing and signing, independent HOME/config/vault roots and a test-local SSH stand-in. It **does not** establish network, installation or host-key readiness.

| Outcome | Local/simulated evidence | Live trial |
|---|---|---|
| O1 — dependency provenance | PASS: linked checkout retained despite lock/version mismatch in both directions; contradictory evidence cannot satisfy version rules. Workspace lock scope, changed snapshot and unrelated package isolation checked. | NOT RUN — authorization on hold |
| O2 — consumer impact | PASS: direct provider comparisons, alias and candidate call lines, one file scanned in each clean consumer. Indexed test recommendation matched CodeGraph; no borrowed test for the unindexed consumer. Changed rules refused, invalid rules failed. | NOT RUN |
| O3 — concurrent copies | PASS: same HEAD with distinct dirty digests, branch switch, overlap, expiry and reverse query. Nested checkouts excluded. Pilot startup suppressed host sampling; local session/resume tests passed separately. | NOT RUN — exact two-host resume unproven |
| O4 — governed sharing | PASS: v1 exclusion then v2 inclusion, private canary excluded, competing claims surfaced even when only one matched the search. Incomplete coverage required review. Withdrawal and integrity rejection checked. | NOT RUN |
| O5 — failure isolation | PASS: cancelled slow link, offline local progress, incompatible frame, key change, revocation, missing index and bounded audit counts. No cross-machine store or index copy. | NOT RUN |

One isolated two-copy search measured **143 ms** to first local result, **416 ms** total, **1,471 bytes** returned. This is one synthetic observation, not an SSH performance target. Harness passed 14 workspace cases including the simulator, the 11 adjacent PLAN-10 test files and lint/type checking. Fleet passed type checking, 422 unit tests (one additional user-systemd case skipped) and 56 isolated end-to-end tests. The 4 workspace and 103 adjacent Fleet cases are subsets of its unit suite.

The initial offline scan timed out because Semgrep `--validate` tried to fetch a registry lint pack. Workspace scans now check the pinned local YAML in the actual strict scan with metrics and version checks disabled. The normal adapter retains its cached configuration preflight, using empty stdin for local YAML and `--validate` for registry packs. No network access was needed for the passing run.

Reproduce with dependencies installed, from each corresponding implementation checkout in a disposable offline environment:

```bash
# Harness — use an absolute Fleet source path; this simulator does not contact a host
GATPI_TEST_FLEET=/absolute/path/to/GatPi-Fleet node --test --test-concurrency=2 'tests/workspace*.test.js'
node --test --test-concurrency=3 tests/{project-scope,project-identity,codegraph-worktrees,lexical-search-adapter,build-graph,code-context-service,codegraph-adapter,semgrep-adapter,project-memory-index-scope,project-memory-concurrency,integration-boundary}.test.js
npm run check:static
# Full deterministic suite: use a disposable copy with its Git base and linked Pi
GATPI_TEST_FLEET=/absolute/path/to/GatPi-Fleet npm run check
# Fleet
node --test test/{workspace,relay,server,memory,app}.test.ts
npm run check && npm test
npm run test:e2e  # isolated Linux, screen, tmux and user/network namespaces
```

**Live gate, after approval:** on two distinct machines use synthetic repos in different layouts. Verify A→B and B→A, same HEAD/different file contents, branch switch, exact session resume, presence expiry and reconnection. From the library compare scoped text, graph and scan answers against each owner's baseline; include an offline peer, absent index, unapproved rules, and an unrelated private canary. Record origin snapshots, coverage, versions, response size and first-local/total time. Check the project-only and versioned audience matrix, independent conflicting decisions offline, reconnection, withdrawal and unpairing. Confirm unchanged source, note and Git state after reads, zero leaked canaries and no misattribution. Update each live cell with redacted observations before enabling beyond the pilot.
