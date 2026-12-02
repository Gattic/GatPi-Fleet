# Windows acceptance runbook

This is the owner's runbook for [PLAN-8-windows-compat.md](PLAN-8-windows-compat.md). It lists the
exact commands for each checkpoint of §2 and a place to record each result, on **Windows 10** and
on **Windows 11**. Nothing here is implemented by the work itself: the code is written and checked
on Linux, and these runs are the Windows evidence.

## Recording rules

- Record every run twice: once on Windows 10, once on Windows 11.
- A cell is `PASS`, `FAIL` with the person who owns the fix, or `NOT APPLICABLE` with the reason.
  "Not run" is not a result.
- Copy the commands verbatim. `$HOME` is `C:\Users\<you>` in PowerShell and `/c/Users/<you>` in
  Git Bash.
- For each suite, record the skipped count it prints. It may not grow unnoticed between runs.
- Keep the log of every failed command (`2>&1 | Tee-Object run.log`) with the record, so a fix
  starts from evidence.

## Environments

| Id | Shell | Where the checkout lives |
|---|---|---|
| E1 | WSL2 Ubuntu (systemd on, and once with `systemd=false`) | the Linux filesystem (`~/GatPi-Harness`) |
| E2 | Git Bash (Git for Windows, default options) | `C:\Users\<you>\GatPi-Harness` |
| E3 | PowerShell 7 and Windows PowerShell 5.1 | `C:\Users\<you>\GatPi-Harness` |

Setup once per machine, from PowerShell:

```powershell
winget install Git.Git OpenJS.NodeJS.LTS Microsoft.WindowsTerminal Microsoft.PowerShell
wsl --install -d Ubuntu
node -v          # 22.19 or newer
git --version
wsl -l -v
```

`wsl --install` needs a reboot. Inside Ubuntu, follow `wiki/installation.md` as for any Linux
machine (`apt-get`, Node 22.19+, `bubblewrap`).

## C0 — M0: test bed, line endings, spikes, baseline

| # | Run | Expected |
|---|---|---|
| C0.1 | `winver`, `node -v`, `git --version`, `wsl -l -v`, `(Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem').LongPathsEnabled` | Build recorded, Node ≥ 22.19, one Ubuntu distro, long paths `1` |
| C0.2 | Fresh clone of each repo, then `git ls-files --eol \| Select-String 'w/crlf'` | No text file reported as `w/crlf` |
| C0.3 | `node scripts/spike-named-pipe.mjs` in `GatPi-Fleet`, once as your user and once as a second local user with the command it prints | Written answer: can another user connect, and is the pipe listed apart after a restart |
| C0.4 | `node scripts/spike-process-table.mjs 30` in `GatPi-Fleet` | Rows per sample, interval, and the PowerShell CPU/memory cost; go or no-go against the `/proc` sampler |
| C0.5 | `gh workflow run CI` in each repo (or push), then read the `windows-latest` job | Job runs to the end; failures recorded as baseline |
| C0.6 | The install and test commands of §6 of the plan in E1, E2 and E3 | Baseline failure list, each filed as product defect, POSIX-only test, or environment |

C0 record, per Windows version: build `____`, C0.2 `____`, C0.3 `____`, C0.4 `____`, C0.5 `____`,
C0.6 `____`.

## C1 — M1: WSL2 parity

Run in E1, on the Linux filesystem:

| # | Run | Expected |
|---|---|---|
| C1.1 | GatPi: `npm install --ignore-scripts`, `npm run build`, `(cd packages/coding-agent && npm link)`, `npm run check`, `npm test` | Suite passes |
| C1.2 | Harness: `node scripts/pi-harness-refresh.mjs --pi --no-check`, then `--extensions --skills --no-check`, `npm run check:static`, `node scripts/check-all.mjs` | Suite passes; skipped count recorded |
| C1.3 | Fleet: `npm install`, `pi install .`, `npm link`, `npm run check`, `npm test`, `npm run test:e2e` | Both suites pass |
| C1.4 | Start `pi`, ask it to run `bwrap --version` through `bash` | `bubblewrap` available, so containment works in WSL |
| C1.5 | Stop systemd in the distro (`sudo systemctl stop` is not enough: set `systemd=false` in `wsl.conf`, `wsl --shutdown`, restart), then start `pi-dash` | Dashboard works; missing resource figures say why |

## C2 — M2.5: GatPi smoke (E2 and E3)

```powershell
cd $HOME\GatPi
npm install --ignore-scripts
npm run setup:links                    # junctions, no Developer Mode needed
npm run build
cd packages\coding-agent
npm link
cd $HOME\GatPi
npm run check
npm test
```

| # | Run | Expected |
|---|---|---|
| C2.1 | The commands above | `npm run check` clean, suite passes, skipped count recorded |
| C2.2 | `pi` in a fresh directory, ask for a file edit and a `bash` command (`uname -a`) | Git Bash found by Pi; edit and command work |
| C2.3 | Ask for a `powershell` tool call (`$PSVersionTable`) | Approval prompt, then the command runs |
| C2.4 | Save the session, `pi --continue`, then `/reload` | Session resumes with its history; reload works |
| C2.5 | `npm run setup:links` twice in a worktree | Idempotent, no symlink privilege needed |

## C3 — M3: Harness smoke (E2 and E3)

```powershell
cd $HOME\GatPi-Harness
node scripts/pi-harness-refresh.mjs --pi --no-check
node scripts/pi-harness-refresh.mjs --extensions --skills --no-check
node scripts/check-project-setup.mjs
npm run check:static
node scripts/check-all.mjs
```

| # | Run | Expected |
|---|---|---|
| C3.1 | The commands above | Setup check passes, static checks clean, suite passes, skipped count recorded |
| C3.2 | In `pi`: `/doctor-windows` | Git Bash, PowerShell and policy, long paths, Developer Mode, Windows Terminal and WSL distributions each reported with its meaning |
| C3.3 | In `pi`: prompt that uses the `bash` tool, then a `powershell` tool call | Bash runs in Git Bash; the powershell call asks for approval |
| C3.4 | In `pi`: `/subagent-preflight --role reverse-engineer <task>` | Preflight refuses containment with `bwrap-unavailable-on-windows` and says to run uncontained or in WSL |
| C3.5 | In `pi`: `/bg notepad` (or a Node command that spawns a child), then `/bg-status` and `/bg-stop <id>`, then `Get-Process node` | The job's whole tree stops; no orphan process remains |
| C3.6 | `$env:PI_MANAGED_PROCESS_MAX_RSS_MB=50` then `/bg <a command that allocates 200 MB>` | The job is stopped at the limit, and the reason names the limit |
| C3.7 | `Remove-Item Env:HOME` (PowerShell) and `unset HOME` (Git Bash), then start `pi` and ask for a read of `~/.ssh` and of `$env:SystemRoot` | Both denied; the paths resolve under the profile, not under `/` |
| C3.8 | `pi` in WSL, then `/subagent-preflight --role reverse-engineer <task>` | Containment available (C1.4) |

## C4 — M4: Fleet smoke (E2 and E3)

```powershell
cd $HOME\GatPi-Fleet
npm install
pi install .
npm link
npm run check
npm test
npm run test:e2e
```

| # | Run | Expected |
|---|---|---|
| C4.1 | The commands above | Type check clean, unit suite passes, end-to-end suite reports every case skipped with the GNU screen reason |
| C4.2 | `pi-dash`, start a `pi` session in another tab, then `n` | The new session opens in a Windows Terminal tab and appears bridged in the dashboard |
| C4.3 | On that local session press `a` and `v` | Both say attach and peek are unavailable for a local Windows session, and why |
| C4.4 | `pi-dash-host add wsl:Ubuntu` (with C1 done), then `pi-dash-host list` | Install succeeds inside the distro, the relay answers, sessions appear as `name@Ubuntu` and take a prompt |
| C4.5 | `pi-dash-host add <linux-host>` from PowerShell, then attach to one of its sessions (`a`) | Install and relay work; `ssh -t` attach works from Windows |
| C4.6 | Start two dashboards against the same Anthropic account | Only one polls the account at a time (claim-file lock) |
| C4.7 | `/reload` in a session started before the upgrade | The dashboard shows the current bridge again (protocol v10, `instanceId`) |

## C5 — M5.3: acceptance matrix

Run §6 of the plan in each environment, on each Windows version. Record `PASS`, `FAIL <owner>` or
`NOT APPLICABLE <reason>`.

### Windows 10

| Check | E1 WSL2 | E2 Git Bash | E3 PowerShell |
|---|---|---|---|
| GatPi suite (O1) | | | |
| Pi with harness: prompt, `bash`, save, resume, `/reload` (O2) | | | |
| Pi `powershell` tool under harness policy (O5) | | | |
| Harness install and update, no shell script (O3) | | | |
| Harness suite, skipped tests listed (O4) | | | |
| Path policy with `HOME` unset; background job tree stop; memory limit (O5) | | | |
| Contained specialist role | | | |
| `pi-dash`: local session shown and driven (O6) | | | |
| `pi-dash`: Linux host over ssh, including attach (O6) | | | |
| `pi-dash`: local launch, attach, peek | | | |
| `pi-dash` on Windows: a WSL distribution as a host (O11) | | | |
| Fleet suites (O7) | | | |
| Doctor and setup page (O8) | | | |

### Windows 11

| Check | E1 WSL2 | E2 Git Bash | E3 PowerShell |
|---|---|---|---|
| GatPi suite (O1) | | | |
| Pi with harness: prompt, `bash`, save, resume, `/reload` (O2) | | | |
| Pi `powershell` tool under harness policy (O5) | | | |
| Harness install and update, no shell script (O3) | | | |
| Harness suite, skipped tests listed (O4) | | | |
| Path policy with `HOME` unset; background job tree stop; memory limit (O5) | | | |
| Contained specialist role | | | |
| `pi-dash`: local session shown and driven (O6) | | | |
| `pi-dash`: Linux host over ssh, including attach (O6) | | | |
| `pi-dash`: local launch, attach, peek | | | |
| `pi-dash` on Windows: a WSL distribution as a host (O11) | | | |
| Fleet suites (O7) | | | |
| Doctor and setup page (O8) | | | |

### Cells that are not applicable

- **Pi `powershell` tool in E1:** WSL runs a Linux Pi, which has no PowerShell tool. `NOT APPLICABLE`.
- **Local launch, attach, peek in E2 and E3:** a local Windows session opens a Windows Terminal tab
  and cannot be attached or peeked (D4). Record `PASS` for launch, `NOT APPLICABLE` for attach and
  peek with the reason D4.
- **Contained specialist role in E2 and E3:** refused with a reason (D6). The check passes when the
  refusal states the reason; the role itself runs in E1.
- **WSL distribution as a host in E1:** a WSL host is a Windows-side concept. `NOT APPLICABLE`.
- **M4.10 (gateway) and M4.11 (Windows as a remote host):** not scheduled (D5). Do not record them.

## Closeout

The plan is complete when O1–O8 and O11 are `PASS` in all three environments on both Windows
versions, or `NOT APPLICABLE` for one of the reasons above. A checkpoint passing is progress, not
completion.
