# Plan 9: one npm package that sets up GatPi, GatPi-Harness and GatPi-Fleet on a new machine

Status: **published (`@gattic/gatpi@0.1.0`, `latest` and `next`); M0 to M6 complete (§8.4)**.
M0 to M6 are done and §6 is recorded in §8.3: `@gattic/gatpi@0.1.0` was assembled and published
from `Gattic/Gattic-GatPi-Package` (`v0.1.0`, `9a1482a26ce0`, run `48661336196`) with SLSA v1
provenance, pinning `GatPi` `340bb003`, `GatPi-Harness` `7da9503`, and `GatPi-Fleet` `cc96474`.
Every x86_64 check, the release-mode gate with `GATPI_INSTANCE_LIST`, provenance/signature
verification, cross-OS reproducibility (CI `ubuntu-24.04` vs local Fedora 44), and live registry
install/fleet reruns pass; arm64 passes for the builds but fails its time limits under emulation
and is not tested on hardware; a person installing from the README alone and macOS remain NOT
TESTED.
The owner settled D1, D3, D5, D7 and D9 on 2026-12-09 and asked for the plan to be implemented in
full; D2, D4, D6 and D8 were not answered and stand as recommended until the owner says otherwise
(§2). Written on 2026-12-09 against GatPi `146f0d877`, GatPi-Harness `f2f027a` (local
`main`, four commits ahead of `origin/main` `66945e4`) and GatPi-Fleet `ed2c26d`, from reading the
three checkouts and probing this machine (Fedora 44, x86_64, Node 22.22.2). When it was written,
nothing in it had been built, packed or installed. Statements in §1 to §7 are marked *observed*
(read in the code or measured that day) or *expected* (to be confirmed in M0); §8.1 records what M0
found for the second kind.

Scope: the three repositories and one new packaging repository. Not in scope: GatPi-Media-Runtime,
GatPi-Benchmarker, the Android app, and moving our existing machines off the source workflow.

## 1. Goal

A person who has Node 22.19 or newer, and nothing else prepared, runs one command without sudo:

```sh
npx @gattic/gatpi init
```

and has the Pi fork, the harness extensions and skills, pi-dash with its host tool and gateway, and
the tools they call, on a machine that starts as a new identity with no history of ours.

### Required outcomes

| Id | Outcome |
|---|---|
| O1 | One published npm package. `init` on a machine with only Node installs the whole stack into directories the user owns |
| O2 | No sudo. The installer never calls a privilege-escalation command, and every required component has an install path that works without one. The known limits are listed in §7 |
| O3 | The package holds none of our state, keys, credentials or instances. This follows from how it is built and is checked on the tarball before every publish |
| O4 | The tools are installed and pinned: ripgrep, fd, CodeGraph, Semgrep, the TypeScript and Python language servers. Jev is wired up for the user's own key. git, GNU screen, ssh, openssl and bubblewrap are used when present and provided without sudo when missing |
| O5 | A new machine is a new identity: its own device id, no logins, no sessions, no hosts, and a gateway CA and device tokens minted on that machine |
| O6 | A new fleet: adding a host installs the same package version on it over ssh, also without sudo, and a fleet update keeps the versions equal |
| O7 | Update, rollback and uninstall are safe: the version switch is atomic, and user state is never deleted |
| O8 | `gatpi doctor` reports, with no model login, what works, what is missing and the next action |
| O9 | A release is reproducible from three pinned commits and carries provenance and license notices |

## 2. Assumptions and decisions

Assumptions:

- **A1.** Node 22.19+ with npm is the one prerequisite on every machine, fleet hosts included. An
  npm package cannot install Node. The README gives the no-sudo route (nvm or fnm). A POSIX shell,
  `tar` and a glibc-based system are assumed with it.
- **A2.** Machines reach the npm registry and GitHub release downloads during install, plus PyPI
  for Semgrep and conda-forge when a system tool is missing. Air-gapped installs are not in scope.
- **A3.** The package is for new machines. Our source-linked machines keep
  `pi-harness-refresh.mjs` and `update-fleet.sh`. `init` stops on a machine whose Pi settings
  already point at a harness checkout, and says so.
- **A4.** "jev" is TypeSafe's hosted Jev classifier (`api.typesafe.ai`), not a program. *Observed*:
  no `jev` binary is on this machine; GatPi has a built-in `typesafe` provider
  (`packages/ai/catalog/providers/typesafe.ts`) and the harness has its own client
  (`src/typesafe-client.js`, model pin `jev-1.13.0`, key from `TYPESAFE_API_KEY`). Installing it
  means shipping that integration and taking the user's key, never ours.
- **A5.** The three repositories are public and MIT (*observed*: anonymous `git ls-remote` over
  https answers for all three; each has an MIT `LICENSE`). One exception is in D5.

Decisions. "Owner" in the last column means the owner settled it on 2026-12-09; "standing" means
the owner did not answer it and the recommendation is used until they say otherwise.

| Id | Question | Decision | Settled by |
|---|---|---|---|
| D1 | Package name | `@gattic/gatpi`, command `gatpi`. Both `@gattic/gatpi` and unscoped `gatpi` returned 404 from the registry on 2026-12-09. The scope ties the name to an org we control and allows provenance | Owner |
| D2 | Where the packaging code lives | A new repository, `Gattic/GatPi-Package`: the installer, the assembler and the release pins. It depends on all three projects and belongs to none of them | Standing |
| D3 | Platforms of the first release | Linux x86_64 and arm64 in full. macOS for Pi and the harness only: the Fleet README requires Linux (`/proc`, cgroup v2) or Windows. Windows follows Plan 8's acceptance as its own milestone | Owner |
| D4 | Hermes | Opt-in (`init --with hermes`). The harness lists it as optional, it needs its own credentials (`hermes setup`), and its installer is an unpinned script fetched from a third party's main branch and piped to bash | Standing |
| D5 | The request queue (`src/pi-queue`, `extensions/pi-queue`) | Left out of the package. It is our DeepSeek queue and serves our Redis broker. The owner offered an MIT license for it; that is not needed while it does not ship | Owner |
| D6 | Default role models | Inherit the session's model. `config/harness-defaults.env` pins ten roles to `DeepSeek-V4.1-Flash-1017`, our local deployment | Standing |
| D7 | A default `AGENTS.md` | Ship a generic one as a template, installed only when the user has none. Ours lives only in `~/.pi/agent/AGENTS.md`, in no repository, so the owner approves the text before it is published (M6). The text of `templates/AGENTS.md` was approved as written on 2026-12-10 | Owner |
| D8 | Where skills are installed | `~/.agents/skills` only (`install-agent-skills.mjs --agents-only`). `~/.claude/skills` belongs to another product; `init --claude-skills` opts in | Standing |
| D9 | Jev's default mode | Ask during `init`, default no. Turning it on sends the redacted prompt (up to 2,000 characters) to a third party, and the harness treats every request as retained. Our own shell sets `PI_JEV_TURN_INTENT=on`; the harness default is `off` | Owner |

Approval checkpoints, each a stop until the owner says go: creating the npm org and the GitHub
repository (external and visible; the packaging repository can exist locally before that); pushing
the M1 changes to `origin/main` of each repository, which a release assembly needs (R1); the first
`npm publish` in M6 (a version number can never be reused, and unpublishing is limited after 72
hours); moving the `latest` tag in M6.

## 3. What the code shows today

### 3.1 How the stack reaches a machine now

*Observed.* Three git clones and a set of scripts, not a package:

- `GatPi-Harness/scripts/pi-harness-refresh.mjs --pi` clones `Gattic/GatPi` beside the harness,
  runs `npm ci`, `hydrate:model-data` and `build:offline`, then `npm link`s
  `packages/coding-agent` into the active npm prefix (`setup-pi-fork.mjs`). It refuses dirty or
  diverged checkouts, a non-writable prefix, and says in its header that it never uses sudo.
- `--extensions` writes three absolute extension paths and `-builtin:codemode` into
  `~/.pi/agent/settings.json` (`install-project-extensions.mjs`, `src/extension-settings.js`).
  `--skills` copies the 153 managed skills to `~/.claude/skills` and `~/.agents/skills`.
- GatPi-Fleet is `npm install`, `pi install ~/GatPi-Fleet`, and hand-made symlinks in
  `~/.local/bin`.
- Everything else is manual, from `wiki/installation.md`: `sudo apt-get install -y git curl
  build-essential python3 python3-venv python3-pip`, nvm, the Hermes installer,
  `npm install -g @colbymchenry/codegraph`, Semgrep through pipx, uv or a Docker wrapper.

So the documented route needs sudo once (base packages), needs git access to three repositories,
and builds the runtime on every machine.

### 3.2 GatPi

- *Observed.* A fork of `earendil-works/pi` (MIT, `NOTICE` kept). Its packages keep the upstream
  names (`@earendil-works/pi-coding-agent` 1.8.0 and seven more it depends on). That npm scope is
  upstream's: we cannot publish to it, and the harness and Fleet import those names.
- *Observed.* `packages/coding-agent/install-lock` pins the runtime tree: 122 packages, none
  specific to an OS or CPU, one with an install script (`protobufjs`). `nix/package.nix` already
  builds an install from that lock with the eight workspace packages replaced by locally packed
  tarballs. That is the model for §4.1.
- *Observed.* `pi-tui` ships prebuilt `.node` files per platform inside its own package. The Nix
  build gives them `libxcb`; what Pi does when `libxcb` is absent is not known (M0).
- *Observed.* `utils/version-check.ts` asks `https://pi.dev/api/latest-version`, and `pi update`
  targets the upstream package name. Both would steer a packaged fork toward upstream.
  `PI_SKIP_VERSION_CHECK` and `PI_SELF_UPDATE_COMMAND` exist in the source and cover this with no
  fork change (*expected*; M0 confirms).
- *Observed.* `utils/tools-manager.ts` looks for `fd` and `rg` in `~/.pi/agent/bin`, then on
  `PATH`, and can download the latest release of each, unpinned and without a checksum.

### 3.3 GatPi-Harness

- *Observed.* `"private": true`, no runtime dependencies at the root; `src/` is plain CommonJS,
  the installers are `.mjs`, and the 54 extension directories (`extensions/` 12,
  `.pi/extensions/` 42) are `.ts` loaded by Pi.
- *Observed.* What would ship is small: `src` 4.1 MB, `extensions` 0.5 MB, `.pi/extensions`
  1.0 MB, `.pi/topologies` 60 KB, `skills/skills` 2.6 MB, `config` 20 KB. What would not:
  `tests` 4.2 MB, `docs` 2.5 MB, `patches`, `skill-bundle.zip`, benchmarks.
- *Observed.* The harness writes into its own directory: `.pi/harness-defaults/posture.json`
  (`src/harness-environment.js`; `fleet-host-update.sh` lists it as expected untracked state). An
  installed package directory is replaced on every update, so that write has to move.
- *Observed.* `scripts/check-pi-drift.mjs` passes only when `pi` is linked to a git checkout of
  the fork. A packaged install has no checkout.
- *Observed.* Tracked files that describe our instance, not the product (§3.7).

### 3.4 GatPi-Fleet

- *Observed.* `"private": true`, one runtime dependency (`ws`), Pi packages as peers.
- *Observed, and it blocks a plain publish.* Node refuses to strip types from files under
  `node_modules`: a two-line `.ts` file run today from such a path fails with
  `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`, and runs from any other path. `bin/pi-dash-host`,
  `bin/pi-dash-server`, `bin/pi-dash-relay` and the systemd unit all start a `.ts` file; only
  `bin/pi-dash` runs from `dist/` (`scripts/build.ts`).
- *Observed.* `pi-dash-host add` builds its payload with `git ls-files` (`src/hosts/main.ts`), so
  it needs a git checkout, and it expects the host to have pi, Node and screen already.
- *Observed.* `config/pi-dash-server.service` hardcodes `/usr/bin/node` and
  `%h/dev/GatPi-Fleet/…` with a comment to edit both.
- *Observed.* `pi-dash-server init` mints the gateway's CA, certificate and key with the `openssl`
  command, in `~/.config/pi-dash-server` (mode 0700). Device tokens are created by `pair`. Nothing
  of the kind is in the repository.

### 3.5 Tools, as they are on this machine

| Tool | Here | Needed for | Root needed today? |
|---|---|---|---|
| ripgrep 15.2.0 | `/usr/bin/rg` (system package) | Pi's `grep` tool | Yes, as installed here |
| fd 10.4.2 | `~/.pi/agent/bin/fd` (downloaded by Pi) | Pi's `find` tool | No |
| CodeGraph 1.5.0 | `~/.codegraph/versions/v1.5.0` (vendor script). npm has 1.6.7 with per-platform packages | `codegraph_*`, `code_context` | No |
| Semgrep 1.173.0 | `uv tool` under `~/.local/share/uv` | `semgrep_*` | No |
| TypeScript and Python language servers | `npm -g`: typescript-language-server 6.0.2, typescript 6.0.3, pyright 1.1.414 | the `lsp` extension | No |
| Jev | no binary; key in a shell file | turn judgment | No |
| Hermes 0.21.6 | `~/.hermes/hermes-agent` | optional advisor | No |
| git 2.56.1 | system | everywhere: verification, worktrees, evidence | Yes |
| GNU screen 5.0.1 | system | Fleet session hosting on Linux | Yes |
| bubblewrap 0.12.0 | system | contained specialist roles | Yes |
| ssh, openssl, tar | system | remote hosts, gateway certificate, host payload | Yes |
| gopls, rust-analyzer, clangd, gh, docker, Obsidian | absent or per project | optional; the adapters report absence | not installed by us |

conda-forge carries git, screen, bubblewrap, openssh and openssl for linux-64 and linux-aarch64
(*observed* today through its package index), which is what makes a no-sudo route possible for
the rows that need root.

### 3.6 What exists on a working machine and must never ship

*Observed* on this machine, by name only; no content was read:

| Where | What |
|---|---|
| `~/.pi/agent/` | `auth.json`, `mcp-auth.json`, `antigravity-oauth.json`, `models.json`, `models-store.json`, `settings.json` (with `deviceId`), `multi-login*`, `provider-failover-*`, `session-permissions-*`, `trust.json`, `sessions/`, `session-archive/`, `traces/`, `hermes-memory-*`, `memory-rollout/`, `typesafe/`, `pi-dash/`, `backups/`, `AGENTS.md` |
| `~/.config/` | `pi-dash/hosts.json`, `pi-dash-server/` (CA, key, `devices.json`, audit), `pi-queue/client.env` and `clients/`, `systemd/user/pi-dash-server.service` |
| `~/.bashrc.d/` | `typesafe.sh` (the Jev key) |
| `~/.hermes/`, `~/.codegraph/`, `~/.cache/pi-dash/`, `~/.local/share/pi-dash/` | other products' state, caches, a deployed copy |
| inside each checkout | `.pi/` runtime state, `.codegraph/`, `node_modules/`, `.worktrees/`, `dist/`, `.env*` |

None of these is tracked by git. That is the basis of rule R1 in §4.5.

### 3.7 Tracked files that describe our instance

A search of the directories that would ship (`src`, `extensions`, `.pi/extensions`,
`.pi/topologies`, `config`, `skills/skills` in the harness; `src`, `bin`, `config` in Fleet) for
our host names, home path and LAN or VPN addresses found nothing (*observed*). What is there:

| File | Content | Change |
|---|---|---|
| Harness `config/harness-defaults.env` | `PI_ROLE_MODEL_*=DeepSeek-V4.1-Flash-1017` for ten roles | Remove; roles inherit (D6) |
| same | `PI_QUEUE=1` | Remove with the queue (D5) |
| Harness `config/multi-login.json` | our account counts and model priority list | Ship without accounts or priorities |
| Harness `config/pi-fork.env` | ssh remotes and source-fork settings | Not shipped; unused by a packaged install |
| Harness `src/role-contracts.js`, `src/role-router.js`, `src/extension-portfolio.js`, `.pi/extensions/runtime-doctor/index.ts` | mention `DeepSeek` | Review each in M1; keep only what is provider-neutral |
| Harness `config/memory-posture.json` | the shipped memory consent (writes on, ceiling M5) | Keep; the owner confirms it as the default for strangers |
| Fleet `config/pi-dash-server.service` | paths of one machine | Becomes a template (§4.6) |
| Fleet Android test fixtures | `sparky0`, `box00` | Not shipped |

## 4. Design

### 4.1 What the package is

One tarball, assembled by a script from three pinned commits. It is not any one of the
repositories with `"private"` removed.

```text
@gattic/gatpi
├── bin/gatpi.mjs            the only npm bin; plain JavaScript
├── installer/               init, doctor, update, rollback, uninstall, env
├── harness/                 extensions/ .pi/extensions/ .pi/topologies/ src/ config/
│                            skills/skills/ and the three installer scripts it already has
├── fleet/                   bin/ dist/ config/   (no src/, no .ts started by Node)
├── templates/               AGENTS.md (D7), pi-dash-server.service, launchers
├── node_modules/            bundled: the eight fork packages under their own names, their
│                            pinned third-party tree, and ws
├── tools.lock.json          every downloaded tool: version, URL and sha256 per platform
├── release.json             the three commit ids, build date, component versions
└── LICENSE, NOTICE, THIRD-PARTY-NOTICES.md
```

- **The fork is bundled, not published.** The assembler builds the fork, packs its eight packages,
  installs them with the lock's third-party tree, and sets `bundleDependencies`. The fork keeps
  its `@earendil-works/*` names inside our tarball, so no import changes and nothing is published
  into upstream's scope. The tree has no platform-specific package (§3.2), so one tarball serves
  every platform. *Expected*; M0 proves it with an offline install into an empty prefix. If it
  fails, the fallback is to publish the fork's packages as `@gattic/pi-*` and depend on them
  through npm aliases, which costs eight more published packages.
- **Nothing in the package is a `.ts` file that Node starts.** Fleet ships its `dist/` for all
  four entry points. Pi's own loader handles the `.ts` extensions (*expected* to work under
  `node_modules`, as `pi install npm:…` packages do; M0 confirms).
- **The installer reuses the harness's installers** (`install-project-extensions.mjs`,
  `install-agent-skills.mjs`, `check-project-setup.mjs`) instead of repeating their logic.

### 4.2 What `init` leaves on the machine

```text
~/.local/share/gatpi/               honours XDG_DATA_HOME
├── versions/<version>/             one installed package version; never edited after install
├── current -> versions/<version>   switched atomically; the previous version is kept for rollback
├── tools/                          rg, fd, uv, Semgrep, CodeGraph, language servers; sys/ when needed
├── bin/                            links to those tools
└── install.json                    what this installer created, so uninstall removes only that
~/.local/bin/                       launchers: gatpi, pi, pi-dash, pi-dash-host, pi-dash-server
~/.config/gatpi/env                 mode 0600: the user's keys and PI_* overrides
```

`init` installs the exact version it is running into `versions/<version>` with
`npm install --prefix … --ignore-scripts`, so nothing runs from npx's cache afterwards. Two
versions are kept: the current one and the one before it. Older ones are removed after a
successful update.

A launcher is a short script that puts `~/.local/share/gatpi/bin` first on `PATH`, loads
`~/.config/gatpi/env`, sets `PI_SKIP_VERSION_CHECK=1` and `PI_SELF_UPDATE_COMMAND="gatpi update"`,
and starts the entry point under `current`. The process environment still wins over the harness
defaults, as it does today. The installer does not edit shell startup files; when `~/.local/bin`
is not on `PATH` it prints the one line to add.

`init` then prepares Pi the way the harness does now: the extension entries and
`-builtin:codemode` in `~/.pi/agent/settings.json`, the Fleet bridge in its `packages`, the
managed skills, and the `AGENTS.md` template when none exists. Existing entries that are not ours
are kept. It never writes `auth.json`; it ends by telling the user to run `pi` and `/login`.

### 4.3 Commands

| Command | Does |
|---|---|
| `gatpi init [--yes] [--with hermes] [--claude-skills]` | Preflight, install, tools, Pi settings, skills, launchers, then `doctor`. Running it again repairs what is missing and changes nothing else |
| `gatpi doctor [--json] [--live]` | Checks without a model login: versions, settings, extension smoke, each tool, containment, a second `pi` on `PATH`, Jev key present or not. `--live` adds one authenticated Jev request |
| `gatpi update [--to VERSION]` | Installs the version beside the current one, runs `doctor` against it, then switches `current` |
| `gatpi rollback` | Switches `current` back to the kept version |
| `gatpi env set NAME` / `unset NAME` / `list` | Edits `~/.config/gatpi/env`. Values are read without echo and `list` shows names only |
| `gatpi uninstall` | Removes what `install.json` lists. Leaves `~/.pi/agent`, sessions, logins, the memory vault and gateway configuration, and prints what it left |

`doctor` separates what must work from what may be absent. Required: the runtime, the harness
smoke, ripgrep, fd, CodeGraph, Semgrep, git, and on Linux screen and ssh for Fleet. Reported but
not failing: containment, lingering, Hermes, a Jev key, language servers, the clipboard.

Fleet keeps its own commands (`pi-dash`, `pi-dash-host`, `pi-dash-server`); §4.6 gives what
changes in them. There is no second set of fleet commands under `gatpi`.

### 4.4 Tools without sudo

Every tool has a pinned version. Downloads are checked against `tools.lock.json` before they run.

| Tool | Source | Notes |
|---|---|---|
| ripgrep, fd | The projects' release archives (static builds on Linux) | Always installed, so every machine runs the same version; our `bin` is ahead of the system's on `PATH`, and Pi never needs its own unpinned download |
| uv | Its release archive | Only as the installer for Semgrep |
| Semgrep | `uv` into `tools/semgrep`, with a Python that uv manages | No system Python, pip or pipx. Hash-pinned if M0 shows a workable way; version-pinned otherwise |
| CodeGraph | `@colbymchenry/codegraph` from npm into `tools/npm`, with a shipped lockfile and `--ignore-scripts` | M0 picks 1.5.0 or 1.6.7 by running the harness's CodeGraph checks against each |
| TypeScript and Python language servers | The same `tools/npm` install | gopls, rust-analyzer and clangd belong to the user's language toolchains: detected, not installed |
| Jev | Nothing to download (A4) | `init` offers to take the user's key and stores it with `gatpi env set TYPESAFE_API_KEY`; mode per D9 |
| git, screen, ssh, openssl, bubblewrap | The system's when present. When one is missing: a private conda-forge environment in `tools/sys`, created by `pixi` (one static binary, itself pinned) from a shipped lockfile | The system's copy is preferred because git carries the user's credentials and config, and a distribution's bubblewrap may be permitted where ours is not (§7). `doctor` also prints the one package-manager command for the user's distribution; the installer never runs it |
| Hermes | Its own installer, pinned to a tag, shown before it runs | Only with `--with hermes` (D4) |
| Compiler, system Python, Docker | Not needed | The runtime ships built and the install uses `--ignore-scripts` (*expected*; M0 confirms no native build runs) |

One fetch-verify-extract function serves ripgrep, fd, uv and pixi. npm and uv bring the rest with
their own integrity checks.

### 4.5 Keeping our state out, and starting the user clean

- **R1. Built from git, never from a machine.** The assembler takes `git archive` of each
  repository at a commit that is on `origin/main`, into an empty directory, and builds there. It
  reads no working tree, no `node_modules` of ours and nothing under a home directory. Everything
  in §3.6 is untracked, so none of it can arrive this way.
- **R2. An allowlist decides what ships.** Each component lists the paths it contributes. The
  tarball's file list is compared with a reviewed snapshot kept in the packaging repository; a
  path that appears or disappears fails the build until someone reviews it.
- **R3. The tarball is inspected before publish.** The gate unpacks the exact file that would be
  uploaded and fails on: a secret-scanner finding (Semgrep's secrets rules and the harness's own
  `privacy-guard-scan.js`); a forbidden file name (`auth.json`, `*.pem`, `*.key`, `id_*`, `.env*`,
  `hosts.json`, `devices.json`, `client.env`, `models.json`, `*.jsonl`, `*.db`, `sessions/`,
  `traces/`, `.codegraph/`); or a match against our instance list (host names, user names, home
  paths, LAN and VPN addresses, account names, deployment ids, broker addresses). That list is
  itself sensitive: it lives in the release environment, not in any repository.
- **R4. The installer creates, it does not copy.** It never reads another GatPi checkout or
  another install. Pi creates the device id itself when it is first needed
  (`settings-manager.ts`, a random UUID); `pi-dash-server init` mints the CA and key on the
  machine; `hosts.json` does not exist until the first host is added.
- **R5. Neutral defaults.** The changes in §3.7 land in the sources before the first assembly.

### 4.6 Fleet

- **This machine.** `pi-dash` works after `init`: the bridge is registered and screen is present
  or provided. A screen from `tools/sys` gets its own `SCREENDIR`; a machine uses one screen, and
  `install.json` records which.
- **Adding a host.** In a packaged install `pi-dash-host add HOST` checks over ssh that the host
  has Node 22.19+ (and prints the nvm commands when it does not), runs
  `npx --yes @gattic/gatpi@<this version> init --yes` there, registers the bridge, and probes the
  relay as it does now. The host installs from the registry: this machine sends it no files and no
  credentials, and each host has its own logins. The checkout-copy path stays for source
  checkouts (A3); `payloadFiles()` stops being the only way.
- **Updating a fleet.** `pi-dash-host update [HOST…]` runs `gatpi update --to <this version>` on
  each host, in the order `update-fleet.sh` uses now: preflight every host, update, then read each
  one back from a new ssh session.
- **The gateway.** `pi-dash-server init` and `pair` are unchanged. A new
  `pi-dash-server install-service` writes the user unit from the template with the real Node and
  package paths and runs `systemctl --user enable --now`. Keeping it running after logout needs
  `loginctl enable-linger` for the user's own account (*expected* to work without sudo; M0).

### 4.7 Rules for the work

1. The installer's own code (`bin/`, `installer/`, `templates/`) contains no call to `sudo`, `su`,
   `doas` or `pkexec`, and nothing in the package runs one during an install. When `doctor` prints
   a command that needs root, it says what the command is for and never runs it.
2. Every download is pinned and verified before use. A failed check stops the install.
3. The installer writes only under `~/.local/share/gatpi`, `~/.local/bin`, `~/.config/gatpi`, and
   the Pi and skills paths the harness already manages. Each file it creates is in `install.json`.
4. A step that fails leaves the previous working state in place. `current` moves last.
5. One source of truth: harness logic stays in the harness, Fleet logic in Fleet. The packaging
   repository holds assembly, installation and pins.
6. Source changes land in the repository that owns the code, through that repository's checks.

## 5. Milestones

```text
M0 ─┬─► M1-H ─┐
    ├─► M1-F ─┼─► M2 ─► M3 ─► M4 ─► M5 ─► M6
    └─► M1-P ─┘
```

The three M1 tracks are independent. M2's assembler can be started on today's commits once M0 is
done, but M2 is complete only on commits that contain M1.

| Id | Milestone | Outcomes it serves | Done when |
|---|---|---|---|
| M0 | Spikes | all (replaces *expected* with *observed*) | Every row of the spike table has a recorded result |
| M1 | The three sources can be packaged | O3, O5, O6 | Each repository's own checks pass with the changes below |
| M2 | Packaging repository, assembler, gates | O3, O9 | A tarball is built twice with equal contents and passes the gate |
| M3 | Installer on one machine | O1, O2, O4, O5, O7, O8 | `init`, `doctor`, `update`, `rollback`, `uninstall` pass in containers without sudo |
| M4 | Fleet | O6 | Three machines form a fleet from the package alone |
| M5 | Acceptance and documentation | all | §6 passes and is recorded |
| M6 | Publish | O1, O9 | `latest` points at an accepted version |

### M0. Spikes

Throwaway scripts; no product code. Results go into §8 of this file.

| Id | Question | How | Record |
|---|---|---|---|
| S1 | Does the bundle install? | Assemble by hand (§4.1). `npm install --offline --ignore-scripts --prefix <empty dir> <tarball>` with an empty npm cache | `pi --version` prints the fork's version; no registry request; packed and unpacked size |
| S2 | Where does Node start a `.ts` file? | Search what would ship. Load one harness extension and the Fleet bridge through Pi from a path containing `node_modules` | The list; both load |
| S3 | What does a bare machine lack? | Container, ordinary user, no `sudo` binary, only Node, `tar` and CA certificates; Debian 12, Ubuntu 24.04, Fedora | Missing tools; the `pixi` environment provides git, screen, ssh, openssl, bubblewrap; a screen session is made and reattached; `bwrap --unshare-all true` per distribution |
| S4 | Do the tools install as planned? | ripgrep and fd archives; uv with a managed Python, then Semgrep; CodeGraph from npm at 1.5.0 and 1.6.7 with `--ignore-scripts`; the language servers | Each answers `--version`; the harness's CodeGraph and Semgrep doctors pass; one CodeGraph version chosen |
| S5 | Does the gateway run as a user service? | The unit under `systemctl --user`, `loginctl enable-linger` as the user, on a VM per distribution | The gateway answers after logout, or the reason it does not |
| S6 | What does the fork do unprompted? | Start Pi with no login and record what it contacts; test the two environment variables of §3.2; start it with `libxcb` absent | Each endpoint with a decision; `pi update` runs our command; Pi starts |
| S7 | Is arm64 the same? | S1 and S4 on linux-arm64 | Runs, or the list of what has no arm64 build |

Rollback: delete the scratch directory. If a result contradicts §4, the plan changes before M1.

### M1. Make the sources packageable

Precondition: D1 to D9 answered, M0 recorded. Each item is a normal change in its repository.

**M1-H, GatPi-Harness.** Check: `npm run check`.

| Id | Change | New test |
|---|---|---|
| H1 | Neutral defaults (§3.7): role models, `multi-login.json`, the four files that mention `DeepSeek` | The shipped defaults name no model deployment and no account |
| H2 | `posture.json`, and any other write under the harness's own directory that a search finds, moves to the Pi agent directory | The extension smoke passes with the harness directory read-only |
| H3 | The three installer scripts take a harness root that is not a git checkout; `extension-settings.js` treats successive versions as one root | Install from a copied tree, then from a second copy: settings list one harness root |
| H4 | `check-project-setup.mjs` passes from a packaged tree. It must not require the source link that `check-pi-drift.mjs` asserts; that check stays for source checkouts | Run it from the copied tree |
| H5 | The harness loads and its smoke passes with `extensions/pi-queue` and `src/pi-queue` absent (D5) | The smoke, on a tree without them |
| H6 | `package-files.json`: the paths the harness contributes | Every entry exists; none is under `tests`, `docs` or `patches` |

**M1-F, GatPi-Fleet.** Check: `npm run check && npm test && npm run test:e2e`.

| Id | Change | New test |
|---|---|---|
| F1 | `pi-dash-host`, `pi-dash-server`, `pi-dash-relay` and the service start from `dist/`, as `pi-dash` does, in a checkout and in a package | Copy `bin dist config package.json` under a `node_modules` path; each command answers `--help`; the relay greets |
| F2 | `pi-dash-host add` for a packaged install, and `pi-dash-host update` (§4.6) | Covered in M4 |
| F3 | `pi-dash-server install-service` from a template; the unit no longer asks to be edited by hand | The written unit names paths that exist |
| F4 | `package-files.json` | As H6 |

**M1-P, GatPi.** Only what S6 or S7 shows. None is expected. Check: `npm run check && npm test`.

Rollback for all of M1: revert the commit; nothing has been released.

### M2. Packaging repository, assembler, gates

Precondition: the D2 repository exists (approval checkpoint); M1 is on `origin/main` of each
repository.

- `release.json` (three commit ids), `scripts/assemble.mjs` (R1, R2), `tools.lock.json` with a
  script that refreshes versions and checksums, the notices generator, `scripts/check-tarball.mjs`
  (R3), and the reviewed file-list snapshot.
- The assembler stops if the fork's lock gains an OS- or CPU-specific package, because one tarball
  would then no longer serve every platform.

Check: `npm run assemble` twice from the same pins gives the same file list and the same hash for
every file. `npm run check:tarball` passes. The gate is shown to work by failing: a planted fake
key and a planted instance name each make it exit non-zero. The harness and Fleet test suites run
against the assembled tree, not only against the checkouts.

Rollback: delete the build directory. Nothing is published.

### M3. Installer on one machine

Precondition: an M2 tarball.

The commands of §4.3 and the tool table of §4.4, with unit tests per step against a temporary
home, and container tests on two images per distribution: a usual one (git, screen, ssh present)
and a bare one (the S3 image), each as an ordinary user with no `sudo` binary.

Check, in each container:
`npm exec --yes --package ./gattic-gatpi-<version>.tgz -- gatpi init --yes` exits 0;
`gatpi doctor --json` passes every required check; `pi --version` prints the fork's version; a
second `init` changes nothing; `gatpi update --to <second build>` then `gatpi rollback` return to
the first; `gatpi uninstall` leaves `~/.pi/agent`. A stand-in `sudo` on `PATH` records no call.

Rollback: `gatpi uninstall`; the containers are disposable.

### M4. Fleet

Precondition: M3; F2 and F3 merged.

Three machines on one test network with ssh between them, one of them bare. A throwaway local
registry serves the unpublished tarball, so the host path is exercised before anything is public.

Check: `pi-dash-host add h1 h2` ends with both online at the controller's version;
`pi-dash-host update` after a second build leaves all three equal; no host has an `auth.json`; on
a VM, `pi-dash-server init`, `pair` and `install-service` leave a gateway that answers.

Rollback: `pi-dash-host remove`, `gatpi uninstall` on each machine.

### M5. Acceptance and documentation

Run §6 in full and record it in §8. Write the package README (the install command, the Node
prerequisite, what is installed where, how to remove it). Point the three repositories' install
sections at the package for new machines and keep the source workflow for contributors.

### M6. Publish

Precondition: M5 recorded; the owner's approval for the first publish.

Publish from the packaging repository's CI on a tag, with provenance, under the `next` tag. Run
the M3 and M4 checks again against the registry copy (`npx @gattic/gatpi@next init`). Then, on the
owner's approval, move `latest`.

Rollback: move `latest` back with `npm dist-tag`; mark a bad version with `npm deprecate`. A
published version number is never reused.

## 6. Acceptance

| Outcome | Check | Passes when |
|---|---|---|
| O1 | M3's container runs on Debian 12, Ubuntu 24.04 and Fedora, x86_64 and arm64, usual and bare images | `init` exits 0 and `doctor` passes in every cell |
| O1 | One person who has not read this plan installs on a spare machine from the README alone | They reach a `pi` prompt and `pi-dash` without help |
| O2 | The same runs, as a user with no real `sudo` and a stand-in on `PATH` that records any call; a search of `bin/`, `installer/` and `templates/` for `sudo`, `su`, `doas`, `pkexec` as commands | No call recorded; no match; the bare image ends with every required tool |
| O3 | The tarball gate; the planted-secret and planted-name runs; the file list against its snapshot; the home directory after `init` on an empty home | Gate passes and both plants fail it; lists are equal; no `auth.json`, sessions, `hosts.json` or gateway directory exists |
| O4 | `doctor` against `tools.lock.json`; each tool's `--version`; `/codegraph-doctor` and `/semgrep-doctor` in the provider-free smoke; `doctor --live` with a test Jev key and with none | Versions equal the pins; all answer; with no key, `doctor` says so and nothing is sent |
| O5 | Two fresh installs, each started once, each with a gateway | Different device ids and certificate fingerprints, and neither is ours |
| O6 | M4's check | As stated there |
| O7 | An update whose `doctor` is made to fail; `rollback`; `uninstall`; a Pi session left running across an update | `current` unchanged; previous version restored; user state present and listed; the session keeps working |
| O8 | `doctor --json` on a complete install, with one tool removed, with no key, and with a second `pi` ahead on `PATH` | Each reports the expected status and next action |
| O9 | Assemble again from `release.json`; read the registry entry | Equal per-file hashes; a provenance attestation; notices list every bundled package |

Each result is recorded as PASS, FAIL, NOT TESTED or BLOCKED. A cell that was not run is not a pass.

## 7. Risks and non-goals

Risks:

1. **Containment on Ubuntu.** Ubuntu 23.10 and later restrict unprivileged user namespaces with
   AppArmor, so a bubblewrap we provide is *expected* to fail there (S3 measures it). Contained
   specialist roles then stay unavailable until an administrator installs the distribution's
   bubblewrap. The harness already refuses those roles with a reason and `doctor` will say which
   command fixes it. This is the one known place where no-sudo cannot deliver a feature.
2. **Lingering.** If a system does not let a user enable lingering, the gateway stops at logout.
   `doctor` reports it; the rest is unaffected.
3. **The bundle.** If S1 fails, the fallback in §4.1 adds eight published packages and a rewrite
   of their dependency names at release time.
4. **Two `pi` commands.** An upstream Pi or a source link earlier on `PATH` wins over ours.
   `init` stops on a source-linked machine (A3) and `doctor` reports any other `pi`.
5. **Third-party downloads.** The package pins binaries from other projects, and the conda-forge
   route widens that set. Pins change only by a reviewed commit; the route is used only when a
   tool is missing.
6. **Two install routes.** The source workflow and the package could drift. Both run the same
   harness installers, and release CI tests the assembled tree.
7. **Upstream merges.** A merge from upstream Pi can change the lock. The assembler stops on a
   platform-specific package rather than shipping a tarball that works on one platform.
8. **Names.** The command stays `pi` and the bundled packages keep upstream's names. We describe
   the product as a fork and keep `NOTICE`. Whether that needs more is the owner's call before M6.
9. **Size.** Not measured. S1 sets a budget.
10. **The npm name** is free today and may not be later. Creating the org at the M2 checkpoint
    secures the scoped name.

Non-goals: GatPi-Media-Runtime and GatPi-Benchmarker; the Android APK; Windows in the first
release; musl-based distributions such as Alpine; air-gapped installs; installing Node; migrating
our own machines; providing model
providers, local model servers or a Redis broker; language toolchains and their servers; the
Obsidian app (the memory vault is a directory of Markdown and needs no app); Docker.

## 8. Evidence record

Read: the install, refresh and fleet-update scripts and `config/` of GatPi-Harness, its README and
`wiki/installation.md`, `docs/jev-integration-plan-2026-10-02.md`, `docs/runtime-configuration.md`
(Jev section); GatPi's root and `coding-agent` manifests, `install-lock`, `nix/package.nix`,
`config.ts`, `version-check.ts`, `tools-manager.ts`, `docs/packages.md`; GatPi-Fleet's README,
`bin/`, `config/`, `src/hosts/main.ts`, `src/server/main.ts`, `scripts/build.ts`.

Run today, with results:

| Check | Result |
|---|---|
| Versions and locations of the tools in §3.5 | As listed there |
| `npm view gatpi`, `npm view @gattic/gatpi` | 404 for both |
| `npm view @colbymchenry/codegraph` | 1.6.7; six per-platform optional packages |
| `git ls-remote https://github.com/Gattic/<repo>.git HEAD` for the three | All answer without credentials |
| conda-forge index for screen, bubblewrap, git, openssh, openssl, ripgrep, fd-find | All present for linux-64 and linux-aarch64. The Semgrep lookup failed and is not relied on |
| Fork install lock | 122 packages, 0 platform-specific, 1 install script |
| A `.ts` file under `node_modules`, Node 22.22.2 | `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`; the same file elsewhere runs |
| Search of the directories that would ship for our host names, home path and addresses | No match in the harness or Fleet |
| Names of state files in §3.6 | Listed; no content read |

What that table left unrun was run in M0 and M1 (§8.1, §8.2). The four harness commits that were
ahead of `origin/main` have since been pushed.

### 8.1 M0, 2026-12-09 and 10

| Spike | Result |
|---|---|
| S1 | PASS. A hand-assembled 26.8 MB tarball (15,993 files, 162 MB unpacked) installs with `npm install --offline --ignore-scripts` and an empty cache; `pi --version` prints 1.8.0. `require.resolve` of the fork's `package.json` is refused by its `exports`, so the installer reads the manifest by path. The finished package is 27.7 MB, 16,806 files |
| S2 | PASS. Harness extensions and the Fleet bridge load through Pi from a `node_modules` path once the harness's `package.json` and `skills/*.json` ship. Node itself started `.ts` in `pi-dash-relay`, the `bin` stubs and two `fork()` calls; F1 moved those to `dist/` |
| S3 | PASS. Bare Debian 12, Ubuntu 24.04 and Fedora 43 lack git, screen, ssh and bubblewrap; Fedora also openssl. A conda-forge environment made by pixi (git 2.56.1, screen 5.0.3, OpenSSH 10.6p2, OpenSSL 3.6.5, bubblewrap 0.13.1) provides all five: an https clone, a screen session made and reattached, a certificate. On the distributions' own kernels (S5's machines) the private bubblewrap makes a sandbox on Debian 12 and Fedora 43. Ubuntu 24.04 refuses it (`kernel.apparmor_restrict_unprivileged_userns=1`), as §7 risk 1 expected; `doctor` warns and names the fix |
| S4 | PASS. ripgrep 16.0.0, fd 10.5.2, uv 0.13.13 and pixi 0.86.0 match their checksums. Semgrep 1.188.0 installs hash-pinned through uv with a managed Python 3.12. CodeGraph 1.5.0 and 1.6.7 behave the same through the harness adapter; 1.6.7 is pinned, with its usage statistics off (`CODEGRAPH_TELEMETRY=0`). typescript-language-server 6.0.2, TypeScript 6.0.3 and Pyright 1.1.414 answer |
| S5 | PASS, with Fedora's limit. On VMs from the distributions' cloud images, as a user with no administrator rights: on Ubuntu 24.04 and Debian 12 the user turns lingering on, and the gateway service kept its process through a logout with no session open for 30 s. Fedora 43's polkit refuses `loginctl enable-linger` to the user; the gateway stops at logout and starts again at the next login. `doctor` and the README say so (§7 risk 2) |
| S6 | PASS. Unprompted, the fork contacts pi.dev (version check) and GitHub (an fd download). `PI_SKIP_VERSION_CHECK=1` removes the first and fd on `PATH` the second; the launchers do both. `pi update` asks pi.dev before it runs a configured command, so the package sets `PI_SELF_UPDATE_COMMAND="gatpi update"` and the README sends updates there. Pi starts without libxcb; only image paste is lost. No fork change was needed (M1-P) |
| S7 | PASS for the builds; the timing is unmeasured. Every component has a linux-arm64 build and runs on one: Pi, all 53 harness extensions, ripgrep, fd, CodeGraph, Semgrep, the language servers, the private git, screen and bubblewrap, and the gateway as a user service. There is no arm64 machine here and no root for binfmt, so the distributions' arm64 cloud images ran under `qemu-system-aarch64` (unpacked from Fedora's RPMs without root) with TCG, about 30 times slower than this host. At that speed the first `doctor` of an install runs past its time limits (Semgrep's `--version` 60 s, an extension's smoke 90 s) on some runs and not on others. See §6 O1 |

### 8.2 What was built

| Repository | Branch | Commits | Its checks |
|---|---|---|---|
| GatPi | `docs/plan-9-package` | `027dcd5`: the README points new machines at the package | README only; no check affected |
| GatPi-Harness | `feat/plan-9-packageable` | `15c9e4b` H1 to H6, `82cadca` install docs; rebased on `main` `8b8404f` | `npm run check`: all 377 test files pass |
| GatPi-Fleet | `feat/plan-9-packageable` | `cb2f15c` F1 to F4, `a2eacb7` install docs; rebased on `origin/main` `9665a40` | `tsc`; 412 of 412 unit tests; 55 of 55 e2e tests |
| `Gattic/Gattic-GatPi-Package` (D2) | `main` / tag `v0.1.0` | 15 commits on `b66532c`, ending `9a1482a`: the installer, the assembler and gate, the tests, README and CI | `npm test` 17 of 17 (local & CI); `npm run test:package` 7 of 7; CI release run `48661336196` PASS |

The full harness and Fleet suites ran on the checkouts. On the assembled tree, as installed on
every test machine, `doctor` loads all 53 harness extensions in a real Pi RPC session with no
extension error, loads the pi-dash bridge and finds 153 of 153 Agent Skills, and M4 runs the Fleet
commands from the package.

On the owner's approval of 2026-12-10, the three source branches were pushed to their repositories
under the names above, then merged into each `main` with merge commits (`GatPi` `340bb003cf81`,
`GatPi-Harness` `7da950312638`, `GatPi-Fleet` `cc96474defa3`), each passing its own checks before
push. At the owner's direction, `release.json` was then updated (`4698570`) to pin those three
merged `main` commits:
- `GatPi` `340bb003cf81` (includes the Google AI Ultra provider ported from upstream Pi 1.9.0 with
  a machine-supplied OAuth client; package manifests remain `1.8.0`),
- `GatPi-Harness` `7da950312638`,
- `GatPi-Fleet` `cc96474defa3`.

A release build (`node scripts/assemble.mjs`, no `--dev`) requires each pinned commit to be an
ancestor of that repository's `origin/main`; all three validate, and later commits on `main` (such
as `GatPi-Harness` `f515d86` or documentation updates on `GatPi-Fleet`) keep the pins valid. The
packaging repository was published on GitHub as `Gattic/Gattic-GatPi-Package` (`main` and tag
`v0.1.0` at `9a1482a26ce03556a6b94fd1afd98f2315af4d96`).

Found on the way and fixed: uninstall left settings it had added (it now records them); the
publish gate searched no notices (it now fails on a bundled package the notices omit); the
container test left a superseded image per machine per run (now removed after each run); two VM
runs on one host shared a forwarded port and drove the same machine (each machine now gets a free
port and is recognised by a hostname of its own run); on emulated arm64, Semgrep's first start ran
past `doctor`'s 60 s limit and the report read "expected 1.188.0, got: 1.188.0" (the report now
names a timeout or exit status, and Semgrep's modules are compiled at install, as pip would,
instead of on its first start); `google-ai-ultra-oauth.json` was added to the credential filenames
refused by the publish gate (`4698570`); the release-mode gate test was fixed to mark a copy of
`release.json` as a development build so it proves the refusal against release tarballs too
(`861d376`); `scripts/check-tarball.mjs` was fixed to omit the `"no instance list given"` note
when `--instances` has entries (`89472f6`); and before tagging `v0.1.0`, `release.json` was
updated to `https://github.com/Gattic/Gattic-GatPi-Package.git` (so npm provenance matches the
repository), and `.github/workflows/release.yml` was fixed to publish `./build/gattic-gatpi-*.tgz`
(without `./`, `npm publish` treated `build/...` as a GitHub repo shorthand) and append
`$HOME/.local/bin` to `$GITHUB_PATH` after installing Semgrep (`9a1482a`).
Found and not changed: Fleet's `test/launch.test.ts` "a detached launch whose project disappears"
failed once on cleanup (`ENOTEMPTY`) under heavy load and passed eight of eight times alone;
the branch does not touch launch code.

### 8.3 Acceptance (§6)

Tested on the release build `@gattic/gatpi@0.1.0` (updating to `0.1.1-dev.ad25b2266ff5`), assembled
in release mode from the merged `main` pins (`GatPi` `340bb003cf81`, `GatPi-Harness` `7da950312638`,
`GatPi-Fleet` `cc96474defa3`), and re-verified against the published npm registry copy built by
GitHub Actions run `48661336196` from `Gattic/Gattic-GatPi-Package` `v0.1.0` (`9a1482a26ce0`,
`27.7 MB`, `16,833` files, `sha256 ffa352079910935643b10f7cb6a5853ecce09525ce2d0271bc7fa99d133e486e`,
`shasum 685b906449720c00f7ffa3c80228e56b03d2165b`). Under `strace`, the built Pi makes zero
unprompted `AF_INET` connections in 20 s both without and with a stand-in
`google-ai-ultra-oauth.json`.

| Outcome | Check | Result | Evidence |
|---|---|---|---|
| O1 | Containers: Debian 12, Ubuntu 24.04, Fedora 43, usual and bare, x86_64 | PASS | 6 of 6 machines on local `0.1.0`, 51 checks each; plus 3 of 3 (`debian12-bare`, `ubuntu2404-usual`, `fedora43-bare`, 51 checks each) on the downloaded registry tarball, plus live `npx --yes @gattic/gatpi@next init --yes` straight from `registry.npmjs.org` on bare Debian 12 (0 required doctor failures, `pi 1.8.0 (340bb003c)`, 53 extensions `(7da950312)`, 153 skills, clean uninstall). Rootless containers; no `sudo` binary |
| O1 | The same distributions on their own cloud images, x86_64 | PASS | 3 of 3 VMs (KVM) on `0.1.0`, the container scenario plus S5's checks, as a user with no administrator rights: Ubuntu 24.04 and Debian 12 63 of 63, Fedora 43 62 of 62 |
| O1 | The same, arm64, emulated | FAIL | Time limits under TCG emulation, not a missing or broken build. On `0.1.0`, Ubuntu 24.04 arm64 passed 60 of 64 (`pi 1.8.0 (340bb003c)`, `semgrep 1.188.0`, update/rollback under a running session, uninstall, containment, lingering and the gateway service all ran and passed; the 4 failures were `init`'s second doctor timing out 8 of 53 extensions at 90 s — all 53 passed right after — and `/semgrep-doctor`'s 3 s version check limit). Debian 12 and Fedora 43 arm64 were not rerun on `0.1.0` after confirming the builds on the earlier development build (Debian 59 of 64; Fedora second `init` passed all required checks) |
| O1 | A person who has not read this plan installs from the README alone | NOT TESTED | Needs that person |
| O1 | arm64 hardware | NOT TESTED | None here. It is the remaining check for D3's arm64: the container scenario on one arm64 machine |
| O1 | macOS (Pi and the harness, D3) | NOT TESTED | No Mac here. The tool pins have darwin builds; pixi's system tools are Linux only, so a Mac uses its own git and ssh |
| O2 | Stand-ins for sudo, su, doas and pkexec record no call; search of what ships | PASS | Every container, live registry install and fleet machine; the VMs' user has no administrator rights at all; the unit test "nothing the installer ships asks for root" |
| O2 | A bare machine ends with every required tool | PASS | `doctor` on the bare images (including live registry install): git, screen, ssh, openssl from the private environment |
| O3 | The gate; planted key, name, trace, state files and an unnamed package each fail it | PASS | `check-tarball.mjs` PASS on local and downloaded registry `0.1.0` (3,777 of our files scanned, 0 findings); `npm run test:package` 7 of 7 (including `google-ai-ultra-oauth.json`) |
| O3 | The file list against its snapshot | PASS | 16,833 files (957 reviewed snapshot entries); matched in both local and CI release builds |
| O3 | The home directory after `init` | PASS | No `auth.json`, sessions, `hosts.json`, gateway, queue or Hermes directory, no stored setting, no Pi device id (verified on both local and live registry installs) |
| O3 | The gate in release mode, with our instance list | PASS | GitHub Actions run `48661336196` (job `149562741968`): `Semgrep 1.188.0` + private `GATPI_INSTANCE_LIST` in `--release` mode passed with 0 findings |
| O4 | Tools against `tools.lock.json`; `/codegraph-doctor` and `/semgrep-doctor` with no login | PASS | Every container: rg, fd, CodeGraph and Semgrep resolve to this install's pinned copies; both harness doctors, run through Pi with no login, find them, and Semgrep reports the pinned 1.188.0, ready to scan |
| O4 | `doctor --live` with a test Jev key and with none | PASS | A local stand-in for TypeSafe: with no key nothing is sent; with a key and no `--live` nothing is sent; with `--live` exactly one request, with the key |
| O5 | Fresh machines are distinct, and none is ours | PASS | Fleet: h1's gateway certificate differs from the controller's, and neither is this machine's. No machine has a Pi device id before a login (Pi makes one at the first OAuth login); the gate refuses a tarball holding the assembling machine's device id |
| O6 | M4: three machines from a local registry | PASS | 35 of 35 on both local and downloaded registry `0.1.0`: `pi-dash-host add h1 h2` (h2 bare, Node only under `~/.nvm`) brings both online at `0.1.0`; `gatpi update` and `pi-dash-host update` leave all three on `0.1.1-dev.ad25b2266ff5`; an unreachable host fails the update; no host has a login or any trace of the controller's |
| O6 | The gateway as a user service | PASS | S5 |
| O7 | An update whose checks fail | PASS | Every container: an update to a build whose `pi` cannot start exits non-zero, says the version in use stays, and `current` is unchanged |
| O7 | `rollback`; `uninstall`; a pi session open across an update and a rollback | PASS | Every container: a session started before the update and before the rollback still answers, runs a harness command and lists its commands, with no extension error; rollback returns to `0.1.0`; uninstall removes the install and launchers and keeps sessions, settings and stored keys |
| O8 | `doctor --json` complete, with a tool removed, with no key, with another `pi` ahead on `PATH` | PASS | Every container: each is reported with its next action; a removed tool fails `doctor` and `init` repairs it |
| O9 | Assemble again; compare every file | PASS | `scripts/reproduce.mjs` in release mode agrees across all 16,841 entries locally, and the published GitHub Actions `ubuntu-24.04` tarball matches the local Fedora 44 release tarball **byte-for-byte** (`sha256 ffa35207…`, 0 diff across 16,833 files) |
| O9 | Notices list every bundled package | PASS | The gate checks all 122 package manifests against `THIRD-PARTY-NOTICES.md` |
| O9 | Provenance on the registry entry | PASS | Registry attestation endpoint returns `publish/v0.1` + `slsa.dev/provenance/v1` bound to `Gattic/Gattic-GatPi-Package/.github/workflows/release.yml` @ `refs/tags/v0.1.0`, commit `9a1482a26ce0`, run `48661336196`; `npm audit signatures` verified 123 registry signatures and 38 attestations |

Outside §6: `init --with hermes` installs Hermes v0.21.5 at the pinned commit as an ordinary user
when a C++ compiler is present; the one step that asked for root was refused and skipped, and
Hermes's browser tools lack their system libraries. Without a compiler Hermes's installer asks for
root, is refused, and stops; `init` still succeeds. The README says both.

### 8.4 Publish closeout (M6)

All five owner checkpoints are complete as of 2026-12-10:

1. Done: the source branches were merged into each `main` (`GatPi` `340bb003cf81`, `GatPi-Harness`
   `7da950312638`, `GatPi-Fleet` `cc96474defa3`) and pinned in `release.json`.
2. Done: `Gattic/Gattic-GatPi-Package` created and `main` pushed at `9a1482a26ce0`; npm org
   `gattic` created; `NPM_TOKEN` (granular, Bypass 2FA) and `GATPI_INSTANCE_LIST` configured as
   environment secrets in the `npm` GitHub Actions environment.
3. Done: `templates/AGENTS.md` approved (D7).
4. Done: tag `v0.1.0` (`9a1482a26ce0`) triggered CI run `48661336196` (all steps green); npm
   staged publishing cleared at `2026-12-10T22:30:55Z`; live registry install, provenance,
   cross-OS reproducibility, M3 container and M4 fleet checks all passed.
5. Done: npm assigned `latest: 0.1.0` and `next: 0.1.0` when `0.1.0` cleared staged publishing,
   and the owner approved leaving `latest` at `0.1.0`.

The cells marked NOT TESTED above (README-only stranger install, arm64 hardware, macOS) remain
open as recorded.

## 9. Publish checkpoints (historical record for `v0.1.0` & future releases)

All steps below were completed for `v0.1.0` on 2026-12-10 using `Gattic/Gattic-GatPi-Package` at
commit `9a1482a26ce03556a6b94fd1afd98f2315af4d96` (CI run `48661336196`). Kept as the runbook for
subsequent releases (bump `release.json` pins and version, update `files.snapshot.txt` if needed,
push `main`, tag `vX.Y.Z`, verify `@next`, then move `latest`).

### 1. Create `Gattic/GatPi-Package` and push `89472f6`

Create an empty public repository `Gattic/GatPi-Package` on GitHub (do not initialize it with a
README or license; the local repository already carries `LICENSE`, `NOTICE`, `README.md` and 14
commits on `b66532c`).

Verify the exact commit and add `origin`:

```sh
cd .worktrees/GatPi-Package
git rev-parse --verify feat/plan-9-package
# expected: 89472f6e020fdb50b7c9b014bdd0378c42669d30
git remote add origin git@github.com:Gattic/GatPi-Package.git
```

Push `89472f6` as `main`, then fast-forward local `main` and set its upstream tracking branch
(pushing a raw SHA does not set upstream tracking with `-u`, so `-u` is omitted):

```sh
git push origin 89472f6:refs/heads/main
git checkout main && git merge --ff-only 89472f6
git branch --set-upstream-to=origin/main main
```

Or, if you want to review the branch on GitHub before merging it into `main`:

```sh
git push origin 89472f6:refs/heads/feat/plan-9-package
```

(If any commits are added during PR review before merging into `main`, tag the resulting `main`
commit in step 3 rather than `89472f6`.)

Confirm remote matches local:

```sh
git ls-remote origin refs/heads/main refs/heads/feat/plan-9-package
```

### 2. Create the `gattic` npm org and configure CI secrets

1. Create the `gattic` organization on npmjs.com (securing the `@gattic` scope and enabling
   provenance attestations).
2. Create an npm granular access token with **Read & Write** access scoped to the **`@gattic` org /
   All packages** (not a single package, since `@gattic/gatpi` does not exist yet on npm) and
   **Bypass 2FA (automation)** enabled, or `npm publish` in CI will fail with `EOTP`.
3. In `Gattic/GatPi-Package` → **Settings → Environments**, create the `npm` environment
   (`.github/workflows/release.yml` targets `environment: npm`; optionally require manual reviewer
   approval on it).
4. Add two secrets to the `npm` environment (or repository secrets) — never commit either value:
   - `NPM_TOKEN`: the npm granular publish token for the `@gattic` scope.
   - `GATPI_INSTANCE_LIST`: private newline-separated list of our own machine, account and
     deployment names that `scripts/check-tarball.mjs --release --instances ...` must refuse
     anywhere in the tarball. Matching is case-insensitive substring matching (`indexOf`) across
     all ~16,807 text files including bundled `node_modules/`, so keep entries specific (no short
     generic words) and dry-run locally before tagging:

     ```sh
     cd .worktrees/GatPi-Package
     npm run check:tarball -- build/gattic-gatpi-0.1.0.tgz --release --instances /path/to/private-instances.txt
     ```

### 3. Tag `v0.1.0` to publish under `next`

Once `89472f6` is on `origin/main` and the secrets are in place, tag `v0.1.0` and push the tag.
`.github/workflows/release.yml` verifies the tag matches `release.json` (`0.1.0`), clones the three
repositories, runs `npm test`, `npm run assemble` (release mode, validating the `origin/main` pins
and `files.snapshot.txt`), runs `npm run check:tarball -- --release --instances ...`, and publishes
with `--provenance --access public --tag next`:

```sh
cd .worktrees/GatPi-Package
git tag -a v0.1.0 89472f6e020fdb50b7c9b014bdd0378c42669d30 -m "v0.1.0"
git push origin refs/tags/v0.1.0
```

After the workflow succeeds:
- Check the `Gate` step log to confirm `Semgrep 1.188.0 ran its secrets rules` (not skipped).
- Inspect the published metadata, dist-tags and provenance (`npm view @gattic/gatpi@next` and
  `npm dist-tag ls @gattic/gatpi`).
- Rerun the M3 container/VM checks and M4 fleet check against the registry copy: either run
  `npx --yes @gattic/gatpi@next init --yes && gatpi doctor` (and `pi-dash-host add`) directly in a
  fresh container/VM, or fetch the published tarball (`npm pack @gattic/gatpi@next`) to pass into
  `test/container/run.mjs` / `test/fleet/run.mjs` alongside a second build.

### 4. Move `latest`

Only after `@gattic/gatpi@next` passes the registry checks and you approve making it the default
(requires a local `npm login` session with publish rights on `@gattic`, plus 2FA/OTP if enabled):

```sh
npm login
npm dist-tag add @gattic/gatpi@0.1.0 latest
npm dist-tag ls @gattic/gatpi
```

Rollback: point `latest` at a known-good version (`npm dist-tag add @gattic/gatpi@<version> latest`)
and deprecate the bad version (`npm deprecate @gattic/gatpi@0.1.0 "<reason>"`). A published version
number is never reused.

### 5. Pre-publish review gaps and watch-items (2026-12-10)

Recorded from reviewing §9 against `.github/workflows/release.yml`, `scripts/assemble.mjs` and
`scripts/check-tarball.mjs` at `89472f6`:

1. **`git push` with raw SHA (fixed above):** `-u` does not set upstream tracking when pushing a
   raw SHA; §9.1 now uses `git push origin 89472f6:refs/heads/main` and sets upstream explicitly on
   local `main`.
2. **First-publish npm token scope & 2FA (recorded in §9.2):** `NPM_TOKEN` must be scoped to
   `@gattic` / All packages with Bypass 2FA (automation) enabled; a per-package token cannot be
   created before the first publish, and a non-bypass token fails in CI with `EOTP`.
3. **Semgrep `PATH` in `release.yml` (fixed in `9a1482a`):** `release.yml` now appends
   `$HOME/.local/bin` to `$GITHUB_PATH` after `pipx install semgrep==1.188.0`; verified in CI run
   `48661336196`.
4. **`GATPI_INSTANCE_LIST` matching & cosmetic log note (note fixed in `89472f6`):**
   `check-tarball.mjs` matches every entry case-insensitively across all text files including
   `node_modules/`, so dry-run locally before tagging. The cosmetic quirk where
   `scripts/check-tarball.mjs` printed `"no instance list given..."` even when `--instances` was
   non-empty is fixed in `89472f6` and covered by `test/package/gate.test.mjs`.
5. **Tagging after PR review & `origin/main` ancestry:** `release.yml` verifies `origin/main`
   ancestry for the three component pins, not for the tagged packaging commit itself. If commits
   are added in a PR before merging to `main`, tag the merged `main` commit.
6. **Registry rerun interface & local auth:** `test/container/run.mjs` and `test/fleet/run.mjs`
   accept two local `.tgz` paths rather than a registry dist-tag (see §9.3), and §9.4 requires
   `npm login` locally before `npm dist-tag add`.
7. **First-publish `latest` dist-tag behavior on npm (confirmed on `v0.1.0`):** on a brand-new
   package, npm created holding stub `0.0.0-stage` during staged-publishing review and then
   automatically assigned both `latest: 0.1.0` and `next: 0.1.0` when `0.1.0` cleared review at
   `2026-12-10T22:30:55Z`. Subsequent releases will stage under `next` without moving `latest`
   until promoted by hand.
8. **`npm publish` local tarball prefix (fixed in `9a1482a`):** `npm publish build/...` without a
   leading `./` is parsed by npm as a GitHub repo shorthand; `release.yml` now uses
   `./build/gattic-gatpi-*.tgz`.
