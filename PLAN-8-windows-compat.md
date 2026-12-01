# Plan 8: Windows compatibility for GatPi, GatPi-Harness and GatPi-Fleet

Status: **accepted, not started**. The owner settled decisions D1 to D6 on 2026-12-02 (§2). Written
against GatPi `e0e04b145`, GatPi-Harness `5538696` and GatPi-Fleet `fed0a46`, from static inspection
of the three checkouts on Linux. **Nothing in this plan has been run on Windows or WSL.** Every
Windows behavior below is marked either *source* (read in the code) or *expected* (to be confirmed
in M0), and M0 exists to replace the second kind with observations.

Scope: the three repositories. Not in scope: GatPi-Media-Runtime, the Android app, macOS.

## 1. Goal

Each of the three projects installs, runs and passes its checks in three environments:

| Id | Environment | What it is |
|---|---|---|
| E1 | WSL2 | Linux inside Windows. Ubuntu, checkout and Pi state on the Linux filesystem |
| E2 | Native Windows, Git Bash | `node.exe` started from Git Bash, in Windows Terminal |
| E3 | Native Windows, PowerShell | `node.exe` started from PowerShell 7 or Windows PowerShell 5.1, in Windows Terminal |

E2 and E3 are one runtime (Node on `win32`). They differ in how things are started and in the
environment the process inherits: PowerShell runs no `.sh` file, sets no `HOME`, and has only
`Git\cmd` on `PATH` after a default Git for Windows install, so `bash`, `sh` and `openssl` are
not found there. With WSL installed, `bash` in PowerShell is the WSL launcher, which would run a
script in the wrong system. Most of the work is therefore shared, and E3 adds the rule that
nothing a user must run may be a shell script.

E1 is Linux with three differences that matter here: systemd may be off, Windows drives mounted
under `/mnt/c` do not keep POSIX modes, and Windows-native Pi sessions are invisible from inside it.

All three are checked on Windows 10 and on Windows 11 (D1).

### Required outcomes

| Id | Outcome |
|---|---|
| O1 | GatPi builds, links and passes its test suite on native Windows, checked by CI |
| O2 | Pi with the harness loaded starts, runs tools, saves and resumes a session in E1, E2 and E3 |
| O3 | GatPi-Harness installs and updates from a PowerShell prompt and from Git Bash, with no shell script on the path |
| O4 | The harness check suite passes in E1, E2 and E3; tests that cannot apply to Windows are gated by a capability, counted and listed |
| O5 | Harness safety holds on Windows: path policy, shell policy, private state, and background jobs that stop with their whole process tree |
| O6 | `pi-dash` runs on native Windows: it shows and drives local bridged sessions and Linux hosts over ssh |
| O7 | The Fleet test suites pass in E1, E2 and E3 under the same gating rule as O4 |
| O8 | Each repository documents Windows setup, and its doctor reports what is missing |
| O11 | A WSL distribution is a host of a Windows dashboard: its sessions are shown and driven beside the Windows ones |

Not scheduled, done only on request (D5): the mobile gateway on Windows (O9) and a Windows machine
as a remote host (O10).

## 2. Assumptions and decisions

Assumptions the plan is built on. Say so if one is wrong:

- **A1.** Git for Windows is required on native Windows, in PowerShell too. Pi's `bash` tool and
  its `!` commands already need it (`packages/coding-agent/docs/windows.md`), and the harness needs `git`.
- **A2.** Node 22.19 or newer, as today.
- **A3.** Windows Terminal is the supported terminal. Upstream lists mintty (the Git Bash window)
  and the classic console as having known conhost bugs; those are not ours to fix. On Windows 10
  it is not preinstalled and a shell opens in the classic console, so installing it is a setup
  step there (*expected*).
- **A4.** No compatibility layer is kept: where a mechanism is replaced, the old one is deleted on
  every platform.

Decisions, settled by the owner on 2026-12-02:

| Id | Question | Decision |
|---|---|---|
| D1 | Where is Windows tested? Harness and Fleet have no CI workflow today. | By the owner, by hand, on a separate Windows machine, on both Windows 10 and Windows 11. Each of the three repositories also gets a `windows-latest` GitHub Actions job |
| D2 | What does "PowerShell compatible" include? | Installing and operating everything from a PowerShell prompt, with the model still using `bash` through Git Bash. A call of Pi's `powershell` tool needs approval every time until a structural policy for it exists (M3.5) |
| D3 | Which harness scripts are ported to Node? | The install, update and check path (15 scripts, about 1,500 lines). Fleet-operator and tmux-driven scripts stay bash and run under WSL or Git Bash |
| D4 | How are local sessions hosted on native Windows, where GNU screen does not exist? | `n` opens Pi in a new Windows Terminal tab. Attach and peek are unavailable for local Windows sessions and say why. No ConPTY multiplexer is built |
| D5 | Which of O9, O10 and O11 are wanted? | O11, which joins WSL and Windows sessions in one dashboard. O9 and O10 only on request |
| D6 | Contained specialist roles use bubblewrap. On native Windows? | Unavailable with an explicit reason, as when `bwrap` is missing on Linux today. Available in WSL. No Windows sandbox is built |

What D1 means for the work: the plan is implemented on Linux, so Windows evidence has two sources,
and they cover different things.

- **The CI job** runs the automated suites on every push, on a Windows Server image. It does not
  cover Windows 10 or 11 themselves, a terminal, the TUI or WSL. It is created first (M0.3),
  because it is the only Windows feedback available without the owner's machine.
- **The owner's runs** cover the rest: the two spikes, WSL, the terminals, the dashboard and the
  acceptance matrix, each on Windows 10 and on Windows 11. They are grouped into six checkpoints:
  M0, M1, M2.5, the end of M3, the end of M4, and M5.3. For each, the owner gets the exact
  commands and a place to record the result. A task whose "Done when" needs such a run stays open
  until the result is recorded.

## 3. What the code shows today

### 3.1 All three

- All three check out on Windows: no tracked symlink, reserved name, case collision or long path
  (longest: 139 characters). *Source: `git ls-files` in each repository.*
- Line endings: GatPi sets `* text=auto eol=lf`. Harness has no `.gitattributes`; Fleet's covers
  only `android/gradlew.bat`. With Git for Windows' default `core.autocrlf=true`, every `.sh` file
  and fixture in those two is checked out with CRLF. *Expected:* shell scripts then fail in Git
  Bash and in WSL on a Windows-side checkout, and byte-exact fixtures differ.
- npm runs package scripts through `cmd.exe` on Windows, whichever shell started it.

### 3.2 GatPi

GatPi is upstream Pi 1.5.2 plus 117 changed files. Upstream already supports Git Bash, an optional
`powershell` tool and WSL path handling; the build is Node scripts, and `pi-test.ps1` and
`pi-test.bat` exist. The gaps are in the fork and in verification:

| Finding | Where | Kind |
|---|---|---|
| CI builds and tests on Ubuntu only; Windows appears only in the `pi-env` daemon matrix | `.github/workflows/ci.yml`, `env.yml` | source |
| The fork's private-session hardening opens the session directory as a file descriptor, calls `fchmodSync` on it and compares `dev`/`ino` before and after | `packages/coding-agent/src/core/session-manager.ts:64-106` | source; behavior on Windows expected to fail or to mean nothing |
| `setup:links` runs `bash scripts/fix-module-links.sh` (121 lines); worktrees need it | `package.json`, `scripts/fix-module-links.sh` | source |
| `killProcessTree` (uses `taskkill /T /F` on Windows) and `getShellEnv` are not exported; `getShellConfig` and `getPowerShellConfig` are | `packages/coding-agent/src/utils/shell.ts:220`, `src/index.ts:502` | source |
| `packages/durable` test script sets an environment variable inline (`VAR=0 vitest`), which `cmd.exe` cannot run | `packages/durable/package.json` | source |

### 3.3 GatPi-Harness

About 70,000 lines in `src/`, 361 test files run one by one by `scripts/check-all.sh`. Eight files
check the platform at all.

| Area | Finding | Where |
|---|---|---|
| Install and checks | Everything a user runs is bash: `pi-harness-refresh.sh`, `setup-pi-fork.sh`, `install-project-extensions.sh`, `install-agent-skills.sh`, `check-all.sh`, `check-project-setup.sh` and 30 more. They use `mapfile`, `find -printf`, `sha256sum`, `cp -a`, `chmod`, and source `config/pi-fork.env` | `scripts/*.sh` (36 files, 4,102 lines) |
| Script names in code | Checks are launched as `bash scripts/check-all.sh` and similar | `src/test-runner.js:226-228`, `.pi/extensions/verification-center/index.ts:88-97`, `extensions/role-sidecar/index.ts:28-30`, `.pi/extensions/reasoning-runtime/index.ts:993-996` |
| Home directory | `process.env.HOME` in 8 files. In PowerShell it is unset, so the `~/.ssh` deny prefix never resolves and `~` is not expanded: the path policy silently protects less | `src/runtime-policy.js:14,44-45`, `src/shell-policy.js:257,260`, `src/trace-observability.js:99`, `src/privacy-guard-scan.js:140`, `.pi/extensions/runtime-doctor/index.ts` |
| Denied paths | The default denied prefixes are `/etc`, `/usr`, `/bin`, `/sbin`, `/var`; nothing covers `%SystemRoot%` or `%ProgramFiles%` | `src/runtime-policy.js:14` |
| Shell policy | Only `bash` and `user_bash` calls are classified, and the classifier tokenizes POSIX shell. A `powershell` tool call passes as an ordinary tool | `src/policy-enforcement.js:27`, `src/shell-policy.js` |
| Background jobs | Jobs start as `sh -c` in a detached process group and are stopped with `process.kill(-pgid)` | `src/managed-job-supervisor.js:105`, `src/resource-guard.js:109-113`, `src/build-runner.js:528`, `src/hermes-client.js:96`, `src/visual-verification.js:207` |
| Resource guard | Memory limits read `/proc/<pid>/stat` and `status`; worker slots are held with `/usr/bin/flock` on `/proc/self/fd/3`; build memory reads `/proc/meminfo` and cgroup files | `src/resource-guard.js:48-76,158-174`, `src/build-runner.js:239-249` |
| Process lookup | `pgrep` | `src/run-deck.js:130`, `src/obsidian-adapter.js:414` |
| Sockets | The ACP tool server listens on a unix socket in a private temp directory | `src/acp-harness-tools.js:207-226` |
| Private state | 22 files open with `O_NOFOLLOW`/`O_DIRECTORY`; 91 files set or check modes such as `0o600` | `src/file-integration-storage.js` and others |
| Containment | Contained roles run in `bwrap`. Without it the role reports `bwrap-unavailable` | `src/specialist-primitives.js:236-243`, `src/subagents.js:661-666` |
| Tests | 94 test files reference POSIX modes, 31 create symlinks (needs Developer Mode or elevation on Windows), 55 reference bash or a `.sh` file | `tests/` |

### 3.4 GatPi-Fleet

The README states the requirement: Linux with `/proc` and cgroup v2, GNU screen, `flock`.

| Area | Finding | Where |
|---|---|---|
| Launchers | `pi-dash` is an `sh` script using `readlink -f` and `find -newer`; the server start and stop commands call `systemctl`; install is by `ln -s` | `bin/pi-dash`, `bin/pi-dash-server-start`, `bin/pi-dash-server-stop`, `README.md:151-158` |
| Package scripts | Test globs are in single quotes, which `cmd.exe` passes on literally (*expected:* no test file is found); `start` runs `bin/pi-dash` | `package.json` |
| Bridge transport | One unix socket per Pi process, found by listing `<pid>.sock`, private by `chmod 0600` in a `0700` directory, and told apart after a reload by the socket's inode. Node on Windows cannot listen on a filesystem path, only on a named pipe | `src/bridge/index.ts:943-957`, `src/manager/collectors/bridges.ts`, `src/protocol/index.ts:8-25` |
| Directories | `XDG_RUNTIME_DIR`, `XDG_CACHE_HOME`, `XDG_CONFIG_HOME` with `~/.cache` and `~/.config` as fallbacks | `src/protocol/index.ts:10-16`, `src/manager/remote/hosts.ts:11`, `src/manager/actions/screen-config.ts:9` |
| Process data | CPU, memory and the session's process tree come from `/proc`, cgroup files and `getconf` | `src/manager/collectors/procs.ts` |
| Process identity | "Is this pid still that process" is the Linux boot id plus `/proc` start ticks. On Windows the read fails with `ENOENT`, which this code takes to mean the process is gone | `src/manager/recovery.ts:42-52`, `src/manager/jobs/records.ts:89-93` |
| Session hosting | Launch, attach, peek and stale-claim recovery all go through GNU screen, and launch wraps Pi in `sh -c` | `src/manager/actions/launch.ts:19,180`, `peek.ts:6`, `screen-config.ts`, `src/dashboard/actions/screen.ts` |
| Locking | Shared usage polling takes a lock with `flock` | `src/manager/collectors/quota-state.ts:65-76` |
| Paths | A few places build or split paths with `/`. More important: on a Windows dashboard, `node:path` applied to a path that came from a Linux host would use the wrong rules | `src/dashboard/ui/format.ts:50`, `src/manager/usage/indexer.ts:20,129`; remote paths to be audited |
| Remote hosts | The relay is started as `ssh HOST …/bin/pi-dash-relay`, an `sh` script that reads a login shell and `~/.nvm`. `pi-dash-host` uses `git` (A1), `tar` and `ssh`. The last two ship with Windows 10 and 11, and Git Bash puts its own GNU `tar` first, so E2 and E3 run different programs (*expected*) | `bin/pi-dash-relay`, `src/manager/remote/hosts.ts:50-63`, `src/hosts/main.ts:30-58` |
| Gateway | Certificates are made with the `openssl` command; the service is a systemd unit | `src/server/main.ts:53-54`, `config/pi-dash-server.service` |
| Tests | 36 test files: 10 use screen, 7 create symlinks, 7 read a `/proc` fixture, 6 use unix sockets | `test/`, `test/e2e/` |

What already suits Windows: a dashboard on Windows reaching Linux hosts needs only `ssh`, and
attach to a remote session (`ssh -t HOST screen -rx`) works from a Windows terminal. The remote
link spawns an arbitrary command line (`src/manager/remote/host.ts:173`), which is what makes O11 small.

## 4. Design rules

These hold in every milestone:

1. **One mechanism per concern, on every platform.** Where a Linux-only tool is replaced by
   something portable (the `flock` lock, the shell launchers, the check driver), Linux moves to
   the portable one too and the old one is deleted. A platform branch is used only where the
   operating systems really differ: process data, the bridge endpoint, session hosting.
2. **Platform differences live behind one module per repository**, not in scattered
   `process.platform` checks. Harness: one module for shell launch, process-tree stop, process
   data and locks. Fleet: one for directories, the bridge endpoint, process data and identity,
   and session hosting.
3. **Bash discovery has one source: Pi.** Harness extensions pass the result of Pi's
   `getShellConfig()` to the harness module; `src/` keeps no second search for `bash.exe`.
4. **Safety fails closed.** Where Windows cannot give a guarantee the code relies on (mode bits,
   containment, a classified shell command), the feature is refused or asks for approval. It
   never runs with the check skipped.
5. **Tests are gated by capability, not by platform.** A test needing symlinks, POSIX modes,
   screen or `/proc` probes for that capability and reports itself skipped with the reason. The
   number of skipped tests per environment is recorded and may not grow unnoticed.
6. **Fix what is observed.** Windows file-sharing errors on rename or delete, long paths and the
   like are fixed where M0 or a later run shows them, not by adding retries in advance.

## 5. Milestones

Order: M0 first. M1 and M2 can then run side by side. M3 needs M2 (the harness loads into Pi). M4
needs M3 for the jobs, roadmap and memories pages and M2 for the bridge. M5 is last. The two
spikes in M0 decide the design of M3.4, M3.7, M4.3 and M4.4.

```
M0 ──┬── M1 (WSL) ───────────────────────────────┐
     └── M2 (GatPi) ── M3 (Harness) ── M4 (Fleet) ┴── M5 (docs, doctor, acceptance)
```

Each milestone is done in its own worktree and branch per repository. Rolling back a milestone is
reverting its merge; none changes a stored data format. M4.3 changes the bridge protocol, noted there.

### M0. Test bed, line endings, baseline

| Task | Work | Done when |
|---|---|---|
| M0.1 | Test bed (owner): Windows 10 and Windows 11, each with Windows Terminal, PowerShell 7 and 5.1, Git for Windows (default options), Node 22.19+, and WSL2 Ubuntu with systemd on | For each version: the Windows build, `node -v`, `git --version` and `wsl -l -v` recorded |
| M0.2 | Add GatPi's `.gitattributes` rule (`* text=auto eol=lf`, CRLF for `*.bat`, `*.cmd`, `*.ps1`, binaries marked) to Harness and Fleet | On a fresh Windows clone with `core.autocrlf=true`: `git ls-files --eol` shows no `w/crlf` for a text file |
| M0.3 | CI: in each repository, a `windows-latest` job beside an Ubuntu one, running the current install and check commands. Harness and Fleet get their first workflow; the Harness job checks out and builds GatPi first. The Windows job may fail, and does not block merging until that repository's milestone makes it pass (M2.1, M3.10, M4.8) | The three Windows jobs run to the end and their failures are in the baseline of M0.4 |
| M0.4 | Baseline, recorded and not fixed: the failures of the CI jobs of M0.3, and the owner's run of each repository's install and test commands (§6) in E1, E2 and E3 on Windows 10 and on Windows 11. Every failure is filed as product defect, POSIX-only test, or environment | One baseline file per repository with the failure list. This replaces every *expected* in §3 |
| M0.5 | Spike S1, named pipes, as a script the owner runs: can a second local user connect to a pipe Node creates with default settings? Can a pipe be listed and told apart after its owner restarts? | A written answer with the test used. If a second user can connect, the bridge and the ACP server need a per-user secret from a file in the user's profile |
| M0.6 | Spike S2, process data, as a script the owner runs on both Windows versions: measure one long-lived PowerShell process streaming `Win32_Process` rows (pid, parent, command line, working set, CPU times, creation date) at the dashboard's sampling rate | CPU and latency figures against the current `/proc` sampler, and a go or no-go. On no-go, the alternatives are compared before M3.4 starts |

### M1. WSL2 parity (all three)

The expectation is that everything passes as on Linux; the work is confirming it and handling the
three differences.

| Task | Work | Done when |
|---|---|---|
| M1.1 | Run all three suites in WSL2 on the Linux filesystem; fix what fails | GatPi `npm test`, Harness `scripts/check-all.sh`, Fleet `npm test` and `npm run test:e2e` pass |
| M1.2 | systemd off: confirm Fleet's fallbacks (socket directory under the temp directory, no cgroup `app.slice`, no `systemctl --user`) give a working dashboard with reduced resource attribution, and say so in the UI where a figure is missing | Dashboard run with `systemd=false` recorded |
| M1.3 | Windows drives: with a project under `/mnt/c`, confirm what the mode checks do (private state there cannot be made `0600`). Either it works because state is under `~`, or it stops with a message naming the cause | Observed result recorded; an unclear failure becomes a clear one |
| M1.4 | Confirm `bubblewrap`, `screen`, `flock` and GPU reporting inside WSL | Contained role, screen launch and attach, quota polling each exercised once |

### M2. GatPi on native Windows

| Task | Work | Files | Done when |
|---|---|---|---|
| M2.1 | Make the Windows job of M0.3 pass: install, build, test, and one step that runs `pi --version` from `pwsh`. First known failure (*expected*): the `durable` test script sets a variable inline, and npm runs scripts through `cmd.exe` whatever shell the step uses; set the variable portably | `.github/workflows/ci.yml`, `packages/durable/package.json` | The Windows job passes; from here on its failures block merging |
| M2.2 | Fix the fork's failures from M0.4. First candidate: session hardening. Decide and state what it guarantees on Windows (refuse links and non-files; privacy from the profile's ACL, since mode bits do not exist) and implement exactly that | `packages/coding-agent/src/core/session-manager.ts`, `test/session-manager/private-permissions.test.ts` | Windows CI job passes; Linux behavior unchanged |
| M2.3 | Replace `scripts/fix-module-links.sh` with a Node script; links to directories become junctions on Windows | `scripts/`, `package.json` (`setup:links`) | `npm run setup:links` works in a worktree in E2 and E3 |
| M2.4 | Export `killProcessTree` and `getShellEnv` for the harness | `packages/coding-agent/src/index.ts` | Importable from an extension; documented in `docs/extensions.md` |
| M2.5 | Manual smoke in E2 and E3: build, `npm link`, start Pi, prompt, `bash` tool, `powershell` tool, save, resume, `/reload` | none | Checklist recorded for both shells |

Note for M2.5 and M5: PowerShell prefers `pi.ps1` over `pi.cmd`, and the default execution policy
on Windows blocks `.ps1` files. That is npm's behavior for every global command; the doctor (M5)
reports it and the docs give the one-line fix.

### M3. GatPi-Harness on native Windows

| Task | Work | Files | Done when |
|---|---|---|---|
| M3.1 | Port the install, update and check path to Node and delete the bash versions (D3): refresh, Pi fork setup, extension settings, skills install, queue setup, drift check, project-setup check, lint, types, integration boundary, extension smoke, Hermes static check, the deterministic suite, bootstrap, runtime-state cleanup. Expose them as npm scripts. Update every place that names a `.sh` file. One script per change, each keeping its existing test | `scripts/`, `package.json`, the four code sites in §3.3, `README.md`, `wiki/installation.md`, tests | The Quick start runs from PowerShell and from Git Bash. `rg "\.sh"` finds only the scripts D3 leaves in bash |
| M3.2 | Home and paths: `os.homedir()` in place of `process.env.HOME`; Windows system directories added to the denied prefixes; prefix checks written with a literal `/` reviewed (six candidates, such as `src/specialist-diagnostics.js:39`) and those on filesystem paths moved to `path` functions | `src/runtime-policy.js`, `src/shell-policy.js`, the files of §3.3 | New tests: Pi started with `HOME` unset still denies a read of `~/.ssh` and of `%SystemRoot%` |
| M3.3 | One harness module for shell launch and process-tree stop. Bash comes from Pi (rule 3); stop uses `taskkill /T /F` on Windows and the process group elsewhere. Move the five job-control sites and the `bash -lc` and `sh -lc` sites onto it | `src/managed-job-supervisor.js`, `src/resource-guard.js`, `src/build-runner.js`, `src/hermes-client.js`, `src/visual-verification.js`, `.pi/extensions/reasoning-runtime/index.ts`, `extensions/git-evidence-courier/index.ts` | `bg_run` starts a job that spawns a child; stopping it leaves no process, checked on Linux and Windows |
| M3.4 | Process data and locks in the same module: RSS and liveness for the resource guard (design from S2), total and free memory from `os`, a portable lock in place of `flock` for worker slots, a portable replacement for `pgrep` | `src/resource-guard.js`, `src/build-runner.js`, `src/run-deck.js`, `src/obsidian-adapter.js` | A job over its memory limit is stopped on Windows; two sessions cannot hold the same worker slot |
| M3.5 | Policy for the `powershell` tool (D2): classify it as shell execution everywhere `bash` is (policy, trace, CodeGraph staleness, role tool lists, tool router). Until a structural classifier exists, each call asks for approval in guarded modes | `src/policy-enforcement.js`, `src/shell-policy.js`, `.pi/extensions/trace-observability/index.ts`, `src/codegraph-adapter.js`, `src/role-contracts.js` | A `powershell` call cannot run unclassified; test covers it |
| M3.6 | Private state on Windows: one stated rule in the storage module (refuse links and non-files; modes not checked on `win32`; state must be inside the user profile, otherwise refuse) applied by the 22 files that harden today | `src/file-integration-storage.js`, `src/integration-boundary/common.js` and callers | State is written and read on Windows; a state directory outside the profile is refused |
| M3.7 | ACP tool server on a named pipe on Windows, private per S1 | `src/acp-harness-tools.js` | ACP tools test passes on Windows |
| M3.8 | Containment (D6): confirm a contained role is refused on Windows with a reason a user can act on, and that uncontained subagents and worktree-based roles work | `src/specialist-primitives.js`, `src/subagents.js` | One contained and one uncontained role exercised on Windows |
| M3.9 | Gate tests by capability (rule 5); fix remaining observed failures, including rename and delete under Windows file sharing in the shared memory store | `tests/` | Suite passes in E2 and E3; skipped count recorded per environment |
| M3.10 | CI: the jobs of M0.3 run the ported suite | `.github/workflows/ci.yml` | Both jobs pass; from here on their failures block merging |

### M4. GatPi-Fleet on native Windows

| Task | Work | Files | Done when |
|---|---|---|---|
| M4.1 | Launchers in Node: `pi-dash` checks `dist/` and builds it as today. The memory budget the shell launcher protects (no type stripper in the dashboard process, 4 MB semi-spaces) is kept and measured. Test globs made safe for `cmd.exe`. Install by `npm link` in place of `ln -s` | `bin/pi-dash`, `package.json`, `README.md` | `pi-dash` starts in E2 and E3; dashboard RSS on Linux is not above its current figure |
| M4.2 | Directories: `%LOCALAPPDATA%` for runtime, cache and config on Windows. Paths received from a host are handled with POSIX rules whatever the dashboard runs on; audit every `node:path` call on such a path | `src/protocol/index.ts`, `src/manager/remote/`, `src/dashboard/ui/format.ts`, `src/manager/usage/indexer.ts` | Test: a dashboard using Windows path rules formats and compares Linux host paths correctly |
| M4.3 | Bridge endpoint: named pipe per Pi process on Windows, with discovery, privacy per S1, and reload detection by the bridge's instance id in place of the socket inode, on all platforms. Bridge protocol version goes up; running sessions need `/reload` | `src/bridge/index.ts`, `src/manager/collectors/bridges.ts`, `src/protocol/index.ts` | A Windows Pi session appears in `pi-dash`, takes a prompt, and survives `/reload` |
| M4.4 | Process data and identity on Windows (design from S2): CPU and memory per session tree; identity from the process creation time, with "unknown" kept distinct from "gone". Stated limits: no working directory for a Pi without a bridge, job attribution by parent tree | `src/manager/collectors/procs.ts`, `src/manager/recovery.ts`, `src/manager/jobs/records.ts` | Resource columns filled for Windows sessions; a reused pid is not taken for the original process |
| M4.5 | Replace the `flock` lock with the claim-file pattern `launch.ts` already has, on every platform; drop `flock` from the requirements | `src/manager/collectors/quota-state.ts` | Existing quota tests pass; two dashboards do not poll the same account twice |
| M4.6 | Session hosting (D4): behind one interface, screen on Linux and a Windows Terminal tab on Windows. Attach and peek on a local Windows session show why they are unavailable; without Windows Terminal, `n` says what to install. Remote Linux sessions keep every action | `src/manager/actions/launch.ts`, `peek.ts`, `screen-config.ts`, `src/dashboard/actions/screen.ts`, `src/dashboard/ui/app.ts` | `n` starts a session on Windows that then appears bridged; `a` and `v` on it give the message; on a Linux host they work from Windows |
| M4.7 | `pi-dash-host add`, `list` and `remove` from Windows against a Linux host | `src/hosts/main.ts` | A Linux host is added from PowerShell and its sessions are shown and driven |
| M4.8 | Gate tests by capability; add tests for the Windows side of M4.2 to M4.6; the CI jobs of M0.3 run both suites | `test/`, `.github/workflows/ci.yml` | `npm test` passes in E2, in E3 and in the Windows CI job; `test:e2e` passes where screen exists and is reported skipped elsewhere |
| M4.9 (O11) | A WSL distribution as a host: relay started with `wsl.exe -d <distro>` in place of `ssh`, attach through the same | `src/manager/remote/hosts.ts`, `src/hosts/main.ts` | WSL sessions appear in a Windows dashboard as `name@distro` |
| M4.10 (O9, on request) | Gateway on Windows: find Git's bundled `openssl` when it is not on `PATH`; start at logon with Task Scheduler in place of the systemd unit | `src/server/main.ts`, `bin/pi-dash-server-*` | Phone pairs with a gateway running on Windows |
| M4.11 (O10, on request) | Windows as a remote host: a relay launcher that works under Windows OpenSSH, and `pi-dash-host add` unpacking there | `bin/pi-dash-relay`, `src/hosts/main.ts` | A Linux dashboard shows a Windows host's sessions |

M4.10 and M4.11 are not scheduled (D5).

### M5. Documentation, doctor, acceptance

| Task | Work | Done when |
|---|---|---|
| M5.1 | Setup pages: Harness `README.md` and `wiki/installation.md` (PowerShell, Git Bash, WSL), Fleet `README.md` Requirements and Install, GatPi notes for the fork where it differs from upstream's `windows.md` | A person following only the page reaches a working setup in each environment |
| M5.2 | Doctor checks on Windows: Git Bash found, PowerShell execution policy, `core.autocrlf` and long-path settings, Developer Mode for symlinks, Windows Terminal | `runtime-doctor` reports each with its fix |
| M5.3 | The owner runs the acceptance matrix of §6 on Windows 10 and on Windows 11 and records it | Every cell is PASS, or FAIL with an owner, or NOT APPLICABLE with the reason |

## 6. Acceptance

Commands, as they will be after M2 to M4. In E2 and E3 they are run from the named shell.

| Repository | Install | Checks |
|---|---|---|
| GatPi | `npm install --ignore-scripts`, `npm run build`, `npm link` in `packages/coding-agent` | `npm run check`, `npm test` |
| GatPi-Harness | the Node refresh command of M3.1 with `--pi`, then `--extensions --skills` | the ported deterministic suite and project-setup check, `npm run check:static` |
| GatPi-Fleet | `npm install`, `pi install <checkout>`, `npm link` | `npm run check`, `npm test`, `npm run test:e2e` |

Matrix recorded in M5.3, once for Windows 10 and once for Windows 11:

| Check | E1 WSL2 | E2 Git Bash | E3 PowerShell |
|---|---|---|---|
| GatPi suite (O1) | required | required | required |
| Pi with harness: prompt, `bash` tool, save, resume, `/reload` (O2) | required | required | required |
| Pi `powershell` tool under harness policy (O5) | not applicable | required | required |
| Harness install and update, no shell script (O3) | required | required | required |
| Harness suite, skipped tests listed (O4) | required | required | required |
| Path policy with `HOME` unset; background job tree stop; memory limit (O5) | required | required | required |
| Contained specialist role | required | refused with reason | refused with reason |
| `pi-dash`: local session shown and driven (O6) | required | required | required |
| `pi-dash`: Linux host over ssh, including attach (O6) | required | required | required |
| `pi-dash`: local launch, attach, peek | required | launch only (D4) | launch only (D4) |
| `pi-dash` on Windows: a WSL distribution as a host (O11) | not applicable | required | required |
| Fleet suites (O7) | required | required | required |
| Doctor and setup page (O8) | required | required | required |

The plan is complete when O1 to O8 and O11 are PASS in all three environments on both Windows
versions. A milestone passing is progress, not completion.

## 7. Risks and non-goals

| Risk | Effect | Handling |
|---|---|---|
| A named pipe is reachable by other local users | Another user could send prompts to a session | S1 decides before M3.7 and M4.3; a per-user secret is the fallback |
| Reading process data through PowerShell is too slow or heavy | Resource columns and memory limits on Windows | S2 decides before M3.4 and M4.4 |
| The fork drifts further from upstream Pi | Harder upstream merges | M2 changes are kept to the fork's own code and two export lines; anything that is an upstream bug goes upstream |
| Porting 1,500 lines of bash changes behavior on Linux | The install path the fleet uses | One script per change, each with its existing test, checked on Linux before Windows |
| Test gating hides real failures | False green on Windows | Rule 5: gate by capability, record and review the skipped count |
| On Windows 10, Windows Terminal is not preinstalled and shells open in the classic console (*expected*) | The TUI problems upstream lists for that console; `n` has no tab to open | Installing it is a setup step, the doctor checks for it (M5.2), and both Windows versions are in the matrix |
| Windows is checked by hand, on a machine the work is not done on | Work waits for a run; a defect is found late | The CI job comes first (M0.3) and covers the suites; the owner's runs are grouped into six checkpoints (§2) |
| Bridge protocol change in M4.3 | Running sessions show the old-bridge message until `/reload`; hosts need `pi-dash-host add` | Same rollout as earlier protocol changes |

Not goals: a GNU screen replacement or ConPTY multiplexer for Windows; a Windows sandbox for
contained roles; `cmd.exe` as an interactive shell; mintty and the classic console; porting the
fleet-operator scripts (`fleet-host-update.sh`, `update-fleet.sh`) or the tmux-driven TUI checks;
Windows on ARM beyond what CI gives for free.

## 8. Evidence record

- Inspected: `git ls-files` of all three repositories for names, links and collisions;
  `.gitattributes`; CI workflows; `package.json` scripts; `bin/` and `scripts/`; searches of
  `src/` and extensions for child processes, `/proc`, cgroups, signals, sockets, modes, links,
  `HOME` and XDG variables; GatPi's diff against upstream tag `v1.5.2`; GatPi's
  `docs/windows.md`.
- Not done: no command was run on Windows or in WSL, no test suite was run for this plan, and the
  remote-path audit (M4.2), the full list of `.sh` references (M3.1) and the per-file mode
  handling (M3.6) are counted, not read file by file.
- Decisions D1 to D6 were settled by the owner on 2026-12-02 (§2). None is open.
