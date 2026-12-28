# pi-dash

One terminal tab to watch and drive every running [pi](https://pi.dev) session, on this machine
and on the other machines of your network (over ssh).

New here? The [GatPi-Fleet guide](https://gattic.com/articles/gatpi-fleet-guide/) is a long-form
walkthrough of the architecture, installation, daily use, remote hosts, the Android gateway and
troubleshooting. This README remains the reference for current commands and behavior.

- **State at a glance**: working (with the current tool or thinking/writing), waiting for you,
  error / rate limited, stalled, exited. When a session starts needing you, its row is highlighted,
  and `Tab` jumps to the session that has waited longest. Running background jobs and subagents
  keep a session working rather than waiting for you, in both pi-dash and Android. A session whose
  agent asked you a question (an Antigravity ACP server's multiple-choice question, for one) needs
  you until it is answered, rather than showing the tool that asked it.
  An activity lane shows the last hour,
  even right after pi-dash starts.
- **Crash recovery**: interrupted sessions survive dashboard restarts. Press `e` to find them across
  projects and connected hosts, then confirm a resume of the exact saved conversation. Any project's
  saved conversations are one key away too: `n`, then `→` on the project, then `⏎` on the one to resume.
- **One screen, seven tabs**: sessions, and the selected session's detail (`⏎`), jobs (`J`), usage (`u`),
  context (`K`), roadmap (`o`) and its project's memories (`y`). The title bar names each tab's key,
  `[` `]` walk them, `1`–`9` select a session on every page, and the tabs can be clicked. The
  sessions page keeps account quotas and machines to a few rows at the top (click a machine for its
  details) and gives the rest of a large terminal to the selected session: its roadmap around the
  current item, context, usage, top processes and recent tool runs.
- **Plan progress**: the active roadmap step and a progress bar (from the GatPi-Harness roadmap), and
  how full each session's context window is (CTX). The read-only **roadmap page** (`o`, or
  **Activity → Open roadmap** in Android session detail) is a tree with a cursor, colored by status:
  finished branches start folded and the path to the current item unfolded; fold and unfold
  branches, jump to the current or the next blocked item, and filter to open or blocked items.
  Notes follow their item. It shows separate root-outcome/workflow progress and follows the
  selected session.
- **Resources**: CPU, memory and GPU memory per session, split into the pi process itself (▓) and
  everything it started (▒): tool commands, LSP servers, subagents, background jobs, `build_project`
  systemd units, and detached processes that carry the session's `PI_SESSION_ID`. Running
  `bg_run` jobs and subagents are listed by name (BG). The **jobs page** (`J`) lists the jobs and
  subagents of every session, running and ended in the last 24 hours, read from the records
  GatPi-Harness keeps in each project (`.pi/jobs`, `.pi/subagents`): age, CPU, memory against its
  peak and its guard's limit, and the exit code or why it was stopped. The job under the cursor shows its command, its
  memory and the end of its log, which `⏎` opens full screen. The page only reads.
- **Machines**: one cell per machine at the top of the sessions page (CPU, memory, GPU use and
  memory, with a trend while there is room), ten of them in two rows; `h` opens a table with each
  machine's link, load, cores, sessions and spend, and why an offline one is offline.
- **API usage**: tokens and API-equivalent $ per session (direct, nested tool LLM calls,
  pi's cache-warming requests, subagents), per-minute trends, separate multi-login account cooldowns,
  and a usage view for today / 7 days / 30 days in $ or tokens, across this machine and your
  [remote hosts](#remote-hosts) with a per-host share. Anthropic (including its separate Fable
  week), Codex and xAI subscription
  quotas show account bars, remaining percentages and provider reset countdowns; unavailable or stale
  readings are labelled explicitly. The sessions page shows them as one chip per account (each
  window's share left and the time to its reset) in at most two rows; the usage page lists every window. Sessions on models without a price show tokens (`173Mt`) instead of an empty $.
- **Context breakdown**: each session's model context as pi measures it (tokens, window, fill,
  compact threshold) plus an estimated composition (system prompt, tool declarations, injected,
  user, assistant, tool results, summaries) and an explicit `unattributed` residual. A provider
  that runs the request in its own loop (an ACP server, for example) builds the prompt and the tool
  schemas itself: pi's system part is then empty and the residual is labelled `provider-owned`, so
  the provider's own prompt is never presented as pi's. The detail
  view draws it as a stacked bar; the **context view** (`K`) adds per-session rows (with the
  headroom before compaction, the growth per request and the requests that leaves), a cumulative
  composition, weighted mean fill and `open` / `today` / `30d` scopes. The session under its cursor
  is broken down further: tool results by tool, each injected block, the system prompt's sections,
  the largest tool declarations and the largest messages (after the session's `/reload`). Totals are measured; parts
  are pi's chars/4 estimates and are labelled `est.`. An unknown total (for example right after
  compaction) stays unknown, never zero. Ended sessions show their last-known context and window;
  composition is live-only. Android's **Context** tab shows the same `open` / `today` / `30d`
  scopes and cumulative composition, with a per-session breakdown card in session detail's **Activity** tab.
- **Memories**: what GatPi-Harness remembers about a project, as a list to read, search by text,
  filter (by type, verification, source or tag) and sort (newest, oldest, last recalled, most
  recalled, confidence, title), with each memory in full. GatPi-Harness keeps an assistant turn only
  as a hash of the response; the terminal page shows the response itself, read from the pi session
  log that has it, and finds the turn by its words (a turn whose log is gone shows its size). **Recall** shows the memories a pi session
  would bring back for a prompt, ranked and scored exactly as the session ranks them: either what a
  prompt recalls when a turn starts, or what `/cognitive-memory` lists. The **memories page** (`y`)
  shows the selected session's project; in Android, **Memories** on any project in Projects opens
  the same page. Looking a memory up does not count as a use of it. A memory can be **added,
  edited and removed** by hand from either: its kind, title, text, tags, how well founded it is and
  the confidence in it. A project with pi sessions open is changed through them: all its sessions
  save to one store and merge what the others saved, so a change is kept whichever of them saves
  next. A session that still runs a GatPi-Harness from before that would write its whole copy over
  the change; while one is open the page is read-only and names it (see How it works).
- **Conversation**: the last prompt, the latest reply (previewed under the session list; whole, as
  Markdown, full screen), and the suggested next prompt from the GatPi-Harness prompt suggestions.
  The detail view's **tools** list has a cursor: the run under it shows its arguments and its output
  beside it (as plain text, never as Markdown or terminal sequences), scrollable and full screen, and
  follows the newest run until you move. A provider that runs its tools inside its own request (an
  ACP server) reports them as they start, so they appear live too, and the context and usage figures
  follow the occupancy that provider reports for the request it is running.
- **Ask a session about itself**: "what are you doing right now?", "why did you change X?". The
  session's own model answers from the same context its requests carry (system prompt, tools, the
  whole conversation since the last compaction with its summary, tool calls and their output) plus
  what has not reached the transcript yet (running tools and their output so far, the reply being
  written). Nothing is added to the session and its run is not interrupted.
- **Hermes advisor**: a redacted cross-session management view asks Hermes for typed advice cards
  (or uses local rules if Hermes is unavailable), lets you confirm actions, and records
  shown/accepted/dismissed/executed outcomes so future advice can adapt.
- **Control without switching tabs**: prompt (steer or follow-up while working, or take the
  suggested next prompt), slash commands (skills, prompt templates, extension commands and the
  built-ins pi-dash can run remotely), abort, compact, switch model or thinking level, close,
  close-and-restart, restart (same saved conversation), reload, new conversation, new session, new project (a folder pi has not run in, or a new one), resume any project's saved conversation (`n` then `→`), rename, live read-only peek, full attach, and common
  Git project shortcuts. `m` lists the selected session's commands in one menu.

## Screenshots

**Linux TUI** — the seven pages at 212×50, drawn from the test fleet of `scripts/fleet-fixture.ts`
(9 sessions on 10 machines): sessions with the selected session's dock, detail with the tools
workbench, jobs with a log, the roadmap tree, the context breakdown, usage, and a project's
memories. Each shot links to the full-size capture.

<p align="center">
  <a href="screenshots/linux-tui/screenshot1.png"><img src="screenshots/linux-tui/screenshot1.png" width="49%" alt="Sessions page: quota chips, one cell per machine, the session table, and the selected session's roadmap, context, usage, top processes and recent tool runs"></a>
  <a href="screenshots/linux-tui/screenshot2.png"><img src="screenshots/linux-tui/screenshot2.png" width="49%" alt="Detail page: plan focus, context composition, API usage and top consumers, and the tool runs with the arguments and output of the run under the cursor"></a>
</p>
<p align="center">
  <a href="screenshots/linux-tui/screenshot3.png"><img src="screenshots/linux-tui/screenshot3.png" width="49%" alt="Jobs page: running and ended jobs and subagents with memory against peak and limit and exit codes, and the log of the job under the cursor"></a>
  <a href="screenshots/linux-tui/screenshot4.png"><img src="screenshots/linux-tui/screenshot4.png" width="49%" alt="Roadmap page: a foldable tree colored by status, open at the current item"></a>
</p>
<p align="center">
  <a href="screenshots/linux-tui/screenshot5.png"><img src="screenshots/linux-tui/screenshot5.png" width="49%" alt="Context page: per-session fill, headroom and growth, the cumulative composition, and one session's context by tool, schema, source and largest items"></a>
  <a href="screenshots/linux-tui/screenshot6.png"><img src="screenshots/linux-tui/screenshot6.png" width="49%" alt="Usage page: API-equivalent cost over 7 days by session, host and model, with account quotas"></a>
</p>
<p align="center">
  <a href="screenshots/linux-tui/screenshot7.png"><img src="screenshots/linux-tui/screenshot7.png" width="49%" alt="Memories page: a project's memories with type, title, age, confidence, recalls, verification, source and text, the orders they can be listed in, and the memory under the cursor in full"></a>
</p>

**Android** — the same sessions on your phone: session list, usage and context, and the Chat, Ask
and Manage tabs of a session. The Chat tab's prompt field also takes slash commands: type `/`
for the session's skills, prompt templates, extension commands and supported built-ins, and tap
one to put it at the start of the draft.

<p align="center">
  <img src="screenshots/android-mobile/home-tab.jpeg" width="23%" alt="Android session list with needs-you highlight, jobs and plan progress">
  <img src="screenshots/android-mobile/usage-tab.jpeg" width="23%" alt="Android usage tab with 7-day tokens, cache hit rate and tokens by host">
  <img src="screenshots/android-mobile/context-tab1.jpeg" width="23%" alt="Android context tab: cumulative composition, fill and sessions">
  <img src="screenshots/android-mobile/context-tab2.jpeg" width="23%" alt="Android context tab: breakdown by host and model">
</p>
<p align="center">
  <img src="screenshots/android-mobile/sesh-chat-tab.jpeg" width="23%" alt="Android session Chat tab with the suggested prompt, draft and direction field">
  <img src="screenshots/android-mobile/sesh-ask-tab.jpeg" width="23%" alt="Android session Ask tab for a side question about the session">
  <img src="screenshots/android-mobile/sesh-manage-tab.jpeg" width="23%" alt="Android session Manage tab with run control, model and thinking level">
</p>

## Requirements

- **Linux** (`/proc`, cgroup v2) or **Windows 10/11**. On Linux, GNU screen hosts local sessions.
  On Windows there is no screen: `n` opens the session in a new Windows Terminal tab, and attach
  (`a`) and peek (`v`) report why they are unavailable for a local Windows session. Remote Linux
  hosts keep every action, and a WSL distribution can be added as a host (see below).
- Node ≥ 22.19 (runs the TypeScript sources directly). `pi-dash` itself runs from `dist/`, the
  sources with their types already stripped, which it builds on its first start and again
  whenever a source is newer: stripping them as it loads them would cost the dashboard about 20 MB.
- pi ≥ 1.0 with the bridge extension installed (below). On Windows the bridge listens on a named
  pipe; on Linux on a unix socket. Both are reachable by the current user only.
- Remote hosts (optional): key-based ssh from this machine, and on the host GNU screen, pi, and
  Node ≥ 22.19 on its login PATH or under `~/.nvm` (see [Remote hosts](#remote-hosts)).
- Optional: `nvidia-smi` for GPU stats, GatPi-Harness for roadmap progress and next-prompt
  suggestions, the harness's `multi-login` state for account cooldowns, `hermes` on PATH for the
  advisor's model-refined cards (local rule cards still work without it).

State lives in the usual places: `~/.local/state`-style paths on Linux, and
`%LOCALAPPDATA%\pi-dash` (runtime and cache) plus `%APPDATA%\pi-dash` (config) on Windows.

## Install

On a new machine, without root, the [`@gattic/gatpi`](https://www.npmjs.com/package/@gattic/gatpi) npm
package installs pi, the GatPi harness, pi-dash and the tools they call in one step. It needs only
Node ≥ 22.19:

```sh
npx @gattic/gatpi init
```

The rest of this section installs pi-dash from a checkout, for development or beside a pi you
already have.

Linux or macOS:

```sh
cd ~/GatPi-Fleet && npm install          # dashboard dependencies
pi install ~/GatPi-Fleet                 # bridge extension, loaded by new pi sessions
ln -s ~/GatPi-Fleet/bin/pi-dash ~/.local/bin/pi-dash
ln -s ~/GatPi-Fleet/bin/pi-dash-host ~/.local/bin/pi-dash-host   # remote hosts
```

Windows (PowerShell; no symbolic links, so `npm link` installs the commands):

```powershell
cd $HOME\GatPi-Fleet
npm install
pi install .
npm link                                 # pi-dash and pi-dash-host on PATH
pi-dash
```

The launcher is a Node script that rebuilds `dist/` when a source is newer, so no shell is
involved. If PowerShell refuses `pi.ps1` because of its execution policy, run
`Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once, or use `pi.cmd`.

A WSL distribution is added like any other host, using `wsl:<distro>` as the name:

```powershell
pi-dash-host add wsl:Ubuntu
```

Its sessions appear as `name@Ubuntu`; commands run through `wsl.exe -d Ubuntu` instead of ssh.
The install step copies pi-dash into the distribution's home, so the distro needs `tar`, `bash`,
GNU screen, pi, and Node ≥ 22.19. Adding an ssh host from Windows needs the Windows OpenSSH
client (`ssh.exe`), which is an optional Windows feature.

GatPi-Fleet builds on the public [GatPi](https://github.com/Gattic/GatPi) runtime (the
`@earendil-works/pi-*` packages) and the public
[GatPi-Harness](https://github.com/Gattic/GatPi-Harness) extensions; no local `pi` or
`pi-harness` checkout is required.

`pi install <path>` adds the local package to `~/.pi/agent/settings.json` without copying it. The
bridge loads only in interactive pi sessions, not in `pi -p` or RPC subagents. Sessions started
before the install show up as `? no bridge` (resources only) until they are restarted or resumed.

After an update that changes the bridge protocol, sessions still running the old bridge show
`✖ bridge v2: /reload it`. Restart pi-dash, then type `/reload` in each such session (attach with
`a`): pi loads the current bridge and pi-dash connects to it.

## Use

Run `pi-dash` in a plain terminal tab (not inside screen). Sessions are discovered automatically.

| Key | Action |
|---|---|
| `1`–`9` | select a session, on every page (slots stay stable) |
| `↑↓`, `j k` | move in the page's list: sessions, tool runs, jobs, context rows, roadmap items, memories. `PgUp` `PgDn` move by a page, and the mouse wheel and a click work too |
| `[` `]` | previous / next tab (the tabs in the title bar can be clicked) |
| `Tab` | select the next session that needs you (needs you, error, stalled; longest waiting first) |
| `⏎` / `Esc` | detail view / back to the sessions |
| `h` | hosts table: each machine's link, CPU, load, cores, memory, GPU, sessions and spend. A click on a machine in the `HOSTS` rows opens a small popup with that machine's details: its system, uptime, processor and GPU models, and every figure |
| `p` | prompt the session; while it works, `Tab` switches between **steer** (default; delivered after the current tool) and **follow-up** (after the run). When it is idle, the suggested next prompt shows under the empty editor and `Tab` takes it. Type `/` for the session's slash commands: skills (`/skill:name`), prompt templates, extension commands and the built-ins pi-dash can run remotely (`model`, `thinking`, `compact`, `new`, `reload`, `name`, `quit`); `Tab` completes the highlighted command, and `/model` arguments complete from the session's models. `Ctrl+G` opens a direction field: the next suggestion is regenerated from your input, opinions or constraints, and the draft is untouched |
| `i` | ask the session a side question about its work (full screen: earlier questions and answers above, the editor below; `PgUp` `PgDn` scroll). One question at a time; closing the view does not cancel it, and the footer says when the answer arrives |
| `H` | Hermes advisor: refresh cross-session advice cards, dismiss noisy cards, or confirm a proposed ask / prompt / compact / notification / proposal action |
| `g` | Git shortcuts for the selected project (`u` update/pull, `s` send/push, `b` branch, `v` view `git status` full screen, `c` AI commit-review prompt, `r` refresh) |
| `m` | session menu: the selected session's state and its commands with their keys (abort, said, compact, model, thinking, rename, attach, reload, new conversation, restart, close, recycle, resume, dismiss). A command key runs it; `Esc` closes. The same keys work without the menu; the overview's key bar leaves abort, said, resume and restart to the menu |
| `x` | abort the current run |
| `Z` | compact the conversation (idle sessions; asks first) |
| `M` / `T` | switch the model / thinking level (pi limits the level to what the model supports) |
| `o` | roadmap page of the selected session, read-only: `↑↓` item, `←` `→` fold / unfold, `z` fold everything finished, `.` the current item, `b` the next blocked item, `f` filter (all, open, blocked); `o` or `Esc` returns |
| `s` | read the latest reply full screen (`↑↓` `PgUp` `PgDn` `Home` `End` scroll, `p` prompt). Clicking SAID in the detail view does the same |
| detail view | `↑↓` tool run; `⏎` or `→` puts the keys in its output (`PgUp` `PgDn` scroll, `⏎` again opens it full screen, `Esc` or `←` returns); `f` follows the newest run; `G` swaps the CPU, memory and API trend rows for 30-minute charts |
| `v` | peek: live read-only mirror of the session's screen (catches dialogs that only show in pi) |
| `a` | attach with `screen -rx`; the session stays visible in its original terminal too. `Ctrl-a d` returns |
| `n` | new session: pick a recent project or type a directory path. `→` on a project opens its history instead: its saved conversations, newest first, with the one its exited row was running first; `⏎` resumes the one under the cursor, on that project's host, and it takes over the exited row's slot when there was one. A project with no saved conversation says so. **New project…**, first in the list, is for a folder pi has not run in yet or for a new one: it lists the folders of your home directory (hidden ones last) under `Open pi here`, `New folder…` (asks for a name, makes the folder and starts pi in it) and `..`. `⏎` on a folder enters it, typing filters the folders, and a typed path (`/…` or `~/…`) goes straight there. A folder that cannot be listed, or a name that cannot be a folder's, is said in the list, which stays open; a launch the host refuses (the name exists, no permission) is reported in the footer like any other |
| `r` | resume the selected interrupted session (asks first), otherwise pick a session of its project |
| `e` | find interrupted sessions across projects and connected hosts; resume or dismiss a suggestion |
| `c` / `C` | close / close and start a fresh session in the same project and slot |
| `S` | restart the session: gracefully close pi, then resume the same saved conversation in a new process on the same host. Idle sessions with a saved conversation only; asks first, and the new instance keeps its slot |
| `L` | reload the session: pi re-reads its extensions, skills, prompts, themes and context files without closing or clearing the conversation. Idle sessions only; asks first |
| `N` | new conversation in the same pi, like `/new`: the context is cleared and the old conversation stays saved. Idle sessions only; asks first |
| `R` | rename the session |
| `d` | dismiss an exited row (here, in the gateway and on the phone; dismissing it on the phone removes it here too) |
| `u` | usage view (`t` / `w` / `m`: today, 7 days, 30 days; `$`: cost or tokens) |
| `K` | context view: per-session measured context, window, fill, headroom, growth and composition, and a closer look at the session under the cursor; `f` cycles `open` / `today` / `30d`, `↑↓` session, `⏎` opens its detail, `Esc` back |
| `J` | jobs page, read-only: `bg_run` jobs and subagents of every session, running and ended, with age, CPU, memory against peak and limit, and exit code; `↑↓` job, `⏎` its log full screen, `→` its session, `1`–`9` a session's work, `f` filter (running, recent, failed, all), `Esc` back |
| `y` | memories page: what GatPi-Harness remembers about the selected session's project (`1`–`9` change the session, and so the project). `↑↓` memory, with its text and details below the list; `⏎` reads it full screen; `/` finds by text (every word has to occur in its title, text, tags, paths, symbols, id or source, an assistant turn's text being its response's; an empty text lists everything); `f` filters by type, verification, source or tag, each value with the number of memories it would list; `t` sorts: newest, oldest, last recalled, most recalled, confidence, title. `l` recalls: type a prompt to list the twelve memories a pi session would recall for it, with the session's score and what it weighed; `f` then switches between what a turn recalls and what `/cognitive-memory` lists, and `Esc` returns to the list. `A` adds a memory, `E` edits the one under the cursor and `D` removes it after asking. The form has the memory's kind, title, text, tags, how well founded it is and its confidence: `Tab` and `Shift+Tab` move between them, `←→` choose a kind, `⏎` is a new line in the text, `Ctrl+S` saves and `Esc` leaves without saving; what is refused (an empty title, a text another memory of the kind already has, a memory that changed meanwhile) is said in the form, which keeps what was typed. The summary line says `read-only` while an open session of the project would overwrite a change, and the keys then say which |
| `?` | help and legend |
| `q` | quit (sessions keep running) |

Abort, compact, close, close-and-restart, restart, reload and new conversation ask before they act. Git pull runs `git pull --ff-only`
and asks first; push always asks first and can create an upstream only when there is exactly one
remote; branch switching uses local branches and requires a clean working tree. The commit shortcut
opens the standard AI prompt to review the changes and commit if everything looks good; pi-dash does
not commit directly. Resume refuses when the project has a live session without a current bridge: pi-dash
cannot see which session file that pi has open, and two pi processes writing one file mix its
history. All manager-created resumes use a shared exclusive reservation; a reservation whose recorded
screen is provably gone is reclaimed automatically, and unknown ownership is resolved locally
instead of overridden. Quit asks while a close-and-restart is still waiting for its session to exit, because only a
running pi-dash starts the replacement.

Sessions started from the dashboard run pi in a detached screen named `pi-<project>-<id>`.
When pi exits, its screen ends. Existing screens you started yourself are picked up as they are.

### Screen settings and colors

Configuration is selected **on the machine starting the session**, including remote relays:

1. Use `$XDG_CONFIG_HOME/pi-dash/screenrc` (normally `~/.config/pi-dash/screenrc`) if present.
   This host-owned file replaces the bundled defaults and survives `pi-dash-host add` updates.
   An unreadable, broken-symlink or non-file override fails the launch instead of silently falling back.
2. Otherwise detect `screen --version` and use [`config/screenrc-4`](config/screenrc-4) for
   Screen 4 or [`config/screenrc-5`](config/screenrc-5) for Screen 5. Both source the shared
   [`config/screenrc`](config/screenrc) settings via an absolute include path supplied by the
   launcher (`PI_DASH_SCREENRC_COMMON`), avoiding relative-include crashes in some Screen 5 builds.
   Screen 4 uses letter-based caption/status
   colors; Screen 5 uses numeric colors and enables truecolor. Other versions fail explicitly.

The defaults use `defbce off` so windows retain `TERM=screen-256color`. With BCE forced on,
Screen 4 can advertise `screen-256color-bce`; Ubuntu/Mint's `*-256color` Bash prompt check
then fails and `user@hostname` loses its green color. This is handled in Screen's configuration,
without changing the host's `.bashrc` or falsely advertising terminal capabilities.

To customize a host, create its override directory and copy the **settings only** from that
host's working screenrc into `screenrc`:

```sh
mkdir -p "${XDG_CONFIG_HOME:-$HOME/.config}/pi-dash"
# Edit ${XDG_CONFIG_HOME:-$HOME/.config}/pi-dash/screenrc on the target host.
```

Do not copy `screen`, `chdir`, or `select` commands from `~/.screenrc` or `~/.screenrc-empty`:
those files may create workspace windows or select a different working directory. The override
is a normal Screen config, not a filtered file; keep it settings-only, using syntax supported
by the host's installed Screen. For Screen 4, for example:

```text
startup_message off
altscreen on
autodetach on
defscrollback 100000
term screen-256color
defbce off
vbell off
caption always "%{= bb}%{+b w}%n %t %h %=%l %H %c"
hardstatus alwayslastline "%-Lw%{= BW}%50>%n%f* %t%{-}%+Lw%<"
```

Do not use `truecolor on` or Screen 5's `15;4` color syntax on Screen 4. Pi-dash does not load
`~/.screenrc` or `~/.screenrc-empty` implicitly. To deploy a manager update, run
`pi-dash-host add HOST` from this checkout, then restart the local dashboard (and gateway, if
used) to reconnect with the new relay. Newly launched sessions use the selected config;
existing Screen processes retain their settings and need not be closed or reloaded.

`Stalled` is a tentative tool-only warning after three minutes without Pi events and with little
local CPU activity. A quiet tool waiting on a network or user dialog can trigger it; it is not proof
that the session is stuck. Remote model work (including thinking and compaction) stays working
through silent periods, since local CPU does not measure provider progress.

Slash commands only work inside pi: attach (`a`) to use them.

pi-dash takes mouse input for clicks and the wheel. Dragging selects text and copies it with
OSC 52; where the terminal does not support that, hold `Shift` while dragging to use the
terminal's own selection.

## Recover interrupted sessions

The overview shows an **interrupted sessions** banner when a tracked pi process has ended without
its bridge recording a graceful shutdown. Press `e`, select the session (name, ID and project),
choose **Resume**, and confirm. pi-dash starts `pi --session <saved-file>` in that project's directory
inside a new detached screen. Select the new row and press `a` to attach. On an existing interrupted
row, `r` goes straight to the confirmation and reuses its slot. Nothing resumes automatically.

The bridge writes private, small lifecycle records under
`$PI_CODING_AGENT_DIR/pi-dash/recovery/` (normally `~/.pi/agent/pi-dash/recovery/`). It records the
session ID, exact file (including custom session directories), project, name and process identity;
no conversation text is copied. This works even if pi-dash was closed when pi died, or pi-dash itself
was killed. Linux boot IDs and process start times distinguish a dead session from a reused PID.
An SSH disconnect or an unknown process identity is not treated as a crash. Offline hosts' recovery
suggestions become available once their relay reconnects and checks the host's processes.

Graceful quit, `/new`, `/resume` and `/fork` retire the old bridge's record. `/reload` keeps the record
until the replacement bridge starts, so a crash during reload remains recoverable without flagging
a live process. A newly started bridge retires dead predecessors of that saved session, including
after a manual resume or through a symlink alias. A launch
failure keeps the suggestion; starting screen alone does not clear it. Choose **Dismiss** in the
recovery menu to remove a suggestion without deleting the saved conversation. Unresolved records
stay until resumed or dismissed; resolved records are removed rather than accumulating history.
Dismissing an exited row also clears its recovery suggestion, including from the gateway. Dismissing
an interrupted remote row requires that host to be reachable so the dismissal can be saved there;
a known graceful exit can still be dismissed offline, and the row's host records it when its link
returns. Remote launches recheck process ownership on the host, rather than trusting a potentially
stale dashboard snapshot.
Existing duplicate-session checks and shared launch reservations still apply. Failed reservation
writes and project-directory failures release the reservation created by that attempt. A reservation
records the screen server that owns the conversation, so one left behind by a killed screen is
reclaimed on the next resume. If the owner cannot be proven gone, pi-dash reports the reservation's
path for local inspection instead of risking two writers to the same conversation.

“Interrupted” means **no graceful shutdown was recorded**, not proven OOM. Pi resumes the persisted
conversation, not lost in-memory output or previously running tools. `--no-session` runs cannot be
recovered. Tracking starts when this bridge version is loaded: **restart pi-dash and `/reload` your
currently running pi sessions after this update**. Earlier crashes cannot be reconstructed reliably.
For remote hosts, run `pi-dash-host add HOST` to update the relay, then `/reload` their pi sessions.

## Remote hosts

For an explicitly paired [cross-project workspace](docs/CROSS-PROJECT-WORKSPACES.md), select a local session and press `W` to compare its copies, recent sessions and overlapping edits. This optional pilot is separate from adding a dashboard host.

pi-dash also shows and drives the pi sessions of other machines. It reaches them over ssh, so a
host needs nothing that listens on the network, and adding a machine is one command run here:

```sh
pi-dash-host add box00 box01 boxhome    # install, then list them
pi-dash-host update                     # bring every listed host to this version
pi-dash-host list                       # which hosts answer, and which machine each is
pi-dash-host remove box01              # stop listing it (its install stays)
```

`update` reaches every host before it changes any, installs each, then reads each one back over
a new connection. A host that fails does not stop the others, and the command names it.

When pi-dash was installed as part of the `@gattic/gatpi` npm package, a host is not sent a copy:
`add` and `update` have the host install that package, at this machine's version, from the npm
registry (`npx @gattic/gatpi@VERSION init --yes`). That gives the host pi, the harness and
pi-dash without sudo, and it needs only Node >= 22.19. The rest of this section describes a
checkout.

A host is an ssh destination, usually a `~/.ssh/config` alias. `add` copies this checkout's
`package.json`, `bin`, `config` and `src` (the files git tracks or would track; ignored files such
as `.pi/` stay here) to `~/.local/share/pi-dash` on the host (replacing an earlier copy), registers its bridge with the host's pi (`pi install`), checks that the relay
answers, and adds the host to `~/.config/pi-dash/hosts.json` (`{"hosts": ["box00", …]}`; you can
edit it by hand). Run `add` again after updating pi-dash here: an older or newer host shows
`✖ offline … run pi-dash-host add HOST`. That message names both versions (`host runs relay v3 …,
this pi-dash v2`): when the host's is the newer one, this dashboard or gateway was started before the
update, so restart it; running `add` from the same old checkout would only downgrade the host. pi sessions
already running on a host show `? no bridge` until `/reload`; `add` refuses this machine itself, whose
sessions are already shown. A host that also has its own pi-dash checkout registered (`pi install`) then
has pi-dash in its pi settings twice. A session there loads one bridge, the first of the two in
`settings.json`, and it serves that host's own pi-dash as well as this one.

Remote sessions are listed as `name@host`. Everything in the table above works on them: commands
and asks go to their bridge, `v` peeks and `a` attaches over ssh (`ssh -t HOST screen -rx`), `g`
runs git on the host, and `n` first asks where the new session should run; **New project…** then
lists that host's folders and makes the new one there. The `HOSTS` rows show
one cell per machine: its link (`●` online, `…` connecting, `✖` offline and for how long) and a
gauge each for memory (`mem`) and, where it has one, GPU use (`gpu`) and GPU memory (`vram`). How
full is green, amber from 60 % and red from 85 %; how busy is blue. CPU has a gauge too where four
fit, and a few machines on a wide terminal have their trends and figures beside the gauges. With
many machines the gauges shorten, down to `m━━╸ g━╸━ v━━━` under their initials, before any machine
is left out, and `h` opens the table with every figure, including why an offline host is offline.
A click on a machine's cell opens a small popup under it with everything known about that machine:
its link and for how long (with the machine's own name), its operating system, kernel and
architecture, its uptime, its processor model over the CPU trend, use, cores and load, memory, each
GPU model over the GPU trend and GPU memory, its open sessions by state and today's spend. An
offline host shows why in full. The popup follows the machine while it is open; `Esc`, `q` or a
click beside it closes it, and a click on another machine moves it there. A host says what it is
when its relay greets (relay v11), so hosts installed before that need `pi-dash-host add HOST` once.
pi-dash reconnects on its own, backing off up to a minute. While a host is unreachable its bridged
sessions show `… reconnecting`. The jobs page reads each host's job and subagent records through
its relay, and the memories page reads and changes a remote project's memories there (relay v10),
with its assistant turns' text from that host's session logs (relay v13), and a new project's folder
is chosen and made through it (relay v14). The phone can also **Trust this folder** when starting
a fresh session so Pi need not wait for a decision before the bridge connects (relay v15).
Update older hosts with `pi-dash-host add HOST` once; that does not touch their running pi sessions.

A host's relay runs as you on that host, like its bridges. pi-dash still treats what it sends as
another machine's: text is shown without terminal control sequences, and a relay that sends
something malformed, does not greet within 30 s, or stops answering (30 s; 150 s for git) loses its
link and is reconnected, without affecting the other hosts.

The mobile gateway (`pi-dash-server`) reads the same `hosts.json` when it starts and opens its own
links to the hosts, so the phone shows and drives their sessions too and offers their projects and
folders for new sessions. Its service therefore needs the same non-interactive ssh as pi-dash (keys, or an ssh
agent its environment can reach); restart it after changing the host list.

Usage counts every host. Each relay indexes its own host's pi session files (a few milliseconds at
a time, so the bridges are not held up) and pushes the result, so the usage view, `today (all) $` and the phone's
Usage tab add up this machine and all the hosts, show each host's share (`BY HOST`), name remote
sessions `project@host`, and include a remote session's subagents in its total. A host that is
connecting or still on its first scan is marked `…`; one that is offline (`✖`) keeps the usage it reported
before. Each host keeps a derived cache at `~/.cache/pi-dash/usage-index-relay.json` (30 days, a few hundred
KB), so a reconnect does not re-read its session files; run `pi-dash-host add HOST` once to update a host's
relay for this.

Runs started with `--no-session` count too. Pi writes no file for them, so the bridge logs their token
counts (never prompts or replies) to `~/.pi/agent/pi-dash/no-session/`, one file a day and project, dropped
after 30 days. They appear as one entry per project and day, and not in the context view. A program that also
runs pi with `--no-extensions` can append the same lines itself: a `session` header with `id` and `cwd`, then
`{"type":"message","timestamp":…,"message":{"role":"assistant","provider":…,"model":…,"usage":{…}}}`.

The context breakdown is published by the bridge, so a remote session shows it only after that host's
pi-dash bridge is updated. Until then its row keeps the measured tokens/window and is marked
`no breakdown`; no composition is invented.

Composition is an estimate, not a provider measurement: pi estimates chars/4 (images at 1,200 tokens),
so parts can drift from the real tokenizer and their sum can exceed or undershoot the measured total.
The residual shows that difference instead of forcing the parts to add up. The view does not attribute
tokens to individual tools, files or messages beyond these categories, and it cannot see what a
provider caches or bills. `BY MODEL` groups by the short model id as the session selected it; a routed
or virtual model is not resolved to a physical model.

What stays local: account quotas and cooldowns. They come from this machine's logins; a login that
exists only on a remote host is not polled, because its credentials stay there. A provider reports
its allowance per account, so an account logged in here shows its balance whichever host used it.

## How it works

```
pi (in screen) ── bridge extension ── $XDG_RUNTIME_DIR/pi-dash/<pid>.sock ──┐
pi (in screen) ── bridge extension ── $XDG_RUNTIME_DIR/pi-dash/<pid>.sock ──┼── pi-dash
/proc, cgroups, nvidia-smi, session files, multi-login-state.json ─────────┤
                                                                            │
remote host: bridges, /proc, screen, git ── pi-dash-relay ══ ssh stdio ═════┘
```

- `src/bridge/`: pi extension. It publishes session state (snapshot, then coalesced patches) and runs
  commands over a per-process unix socket (mode 0600, directory 0700).
- `src/protocol/`: LF-delimited JSON messages shared by both sides.
- `src/manager/`: shared headless runtime, collectors, model, usage index and nonterminal actions.
- `src/dashboard/`: the TUI (built on `@earendil-works/pi-tui`), terminal-only interactions and Hermes.
- `src/server/`: authenticated HTTPS/WSS intranet gateway with typed inputs and command receipts.
- `src/relay/`: `pi-dash-relay`, which pi-dash starts on each remote host over ssh. It runs the same
  bridge hub, process sampler and actions there and speaks LF-delimited JSON on stdin/stdout:
  bridge states as a snapshot then patches, and typed requests (command, sample, peek, projects,
  sessions, launch, git, the job and subagent records of its projects with the end of a log, and a
  project's memories and changes to them). `bin/pi-dash-relay` takes PATH from a login shell and picks a Node that
  strips types. `src/manager/remote/` is pi-dash's side; `src/hosts/` is `pi-dash-host`.
- `android/`: native Kotlin/Compose dashboard and optional direct G1 display; see the
  [setup, security and build guide](docs/ANDROID.md) and [acceptance status](docs/ANDROID-ACCEPTANCE.md).
- The Hermes advisor (`H`) runs in pi-dash, not in the bridge. It sends Hermes only a redacted
  dashboard snapshot: session labels, cwd basenames, statuses, timers, activity names, context
  fill, roadmap titles, resource totals, current prompt suggestions, and errors. It does not send
  `lastSaid`, ask answers, raw transcripts, full prompts, or tool output. Hermes must return typed
  action cards, and pi-dash executes only confirmed cards through the same bridge commands you can
  trigger manually. If the Hermes CLI is missing, times out, or returns invalid JSON, local
  deterministic cards are shown instead.
- An ask (`i`) runs in the bridge, inside the pi process: it rebuilds the request the session's
  model would get (`buildSessionContext` + `convertToLlm`, the current system prompt and active
  tools), answers the still-running tool calls with "still running, output so far", adds a status
  block and the question, and streams the answer through the model's provider with the session's
  model, thinking level and session id. The request therefore shares the provider's prompt cache
  with the session: answers typically read 99% of their input from cache (about $0.02 for a 75k
  token context on Claude). Answers live in the bridge's memory for the life of the pi process.
- Memories are GatPi-Harness's cognitive memory of a project: the entries of
  `.pi/cognitive-automation/cognitive-memory.json` in the project directory (or, past 8 MiB, the
  parts the harness splits it into under `!chunks/`), which every pi session there loads and
  rewrites. pi-dash reads it (`src/manager/memory/`) on the machine that has it: a remote
  project's by its host's relay, and for the phone by the gateway, for projects it lists and never
  for a path a client names. An entry without the fields the harness writes is counted and left
  out. Recall reproduces the harness's ranking (`CognitiveMemory.retrieve`) in
  pi-dash: the same candidates, factors, weights and order, with the options a session passes when a
  turn starts (semantic, procedural and strategic memories, without its own transcript and the
  automatic file and verification records; the harness's defaults, which
  `PI_COGNITIVE_HOT_MEMORY_TYPES` can change for a session) or for `/cognitive-memory` (every
  memory), and the session's limit of twelve. `test/fixtures/memory-recall.json` pins it to what the
  harness itself returns, and `scripts/memory-recall-fixture.ts` regenerates that when the harness
  changes its scoring. The page lists the recall itself; of it, the harness puts only a few entries
  into a turn's context. A recall asked again within a minute is not recomputed; the scores decay
  over days. Unlike a session's recall, nothing is written. The page asks again every five seconds
  while it is open, and nothing is read while it is not.
- GatPi-Harness keeps no response text in a project's memory: an `Assistant turn` holds only
  `Assistant response metadata; sha256=…; chars=…; lines=…; bytes=…` of the response. The text it
  hashed (the assistant message's text blocks, one to a line, without thinking or tool calls, cut
  after 1,800 characters with an ellipsis) is still in the session's log, so pi-dash hashes the
  assistant messages of every pi session log of the machine the same way and keeps where each one
  is (`src/manager/memory/responses.ts`). A turn's text is read from its log when the page shows or
  searches the turn; it is checked against the hash, and it is never written: the memory keeps its
  hash, an edit (`E`) starts from what the memory keeps, and the index's cache holds hashes and
  places in logs. The logs are read when a turn is looked for that the index does not know: a few
  milliseconds at a time, and only what was written since the last read (the first read of about
  10 GB of logs takes about 20 s, and the page says `reading session logs…` meanwhile; a later one
  tens of milliseconds). All the machine's logs are read, not only the project's directory, because
  a project that moved has its earlier turns in the directory of its old path. A turn no log has
  (its session was deleted) shows its size, `no session log has it`. A remote project's turns are
  read from its host's logs by its relay. The phone shows what the memory keeps.
  `node scripts/memory-responses.ts [--samples N] <project>...` reads every log afresh and reports,
  per project, how many turns it recovers, from which session directories, the turns it does not
  find by day, and a few recovered texts, each checked against the size the harness kept and found
  again by searching its words.
- A memory is added, edited or removed (`src/manager/memory/change.ts`) on the machine that has
  the project. The change is checked there against the store as it is at that moment: a title and
  a text within the lengths pi-dash shows, tags of one word, no second memory of the kind with the
  same text, and, for an edit or a removal, the memory as the page last listed it (one that a
  session changed since is not written over). An entry longer than a row shows can be removed but
  not edited, since saving it would cut it. What is written is an entry as the harness's own
  `remember` writes one, with source `user`; an edit keeps the entry's id, creation time, recall
  count, paths and symbols, and the change adds a record to the store's audit trail. Every pi
  session open in a project holds a copy of the store, and GatPi-Harness merges that copy into the
  store when the session saves, as one step under the store's lock
  (`cognitive-memory.json.lock`): what other sessions stored since is taken in first, so several
  sessions in one project no longer write over each other's memories (the harness's
  `docs/cognitive-memory-architecture.md` has the rules). A change from pi-dash goes the same
  way. With sessions open in the project it is sent to them as a bridge command, for the memory
  service the harness publishes on pi's event bus at session start (`cognitive-memory:service`,
  `MemoryService` in `src/protocol/index.ts`; the bridge then reports `memoryWriter`):
  `apply({ kind: "put", entry, replaces } | { kind: "remove", id, updatedAt })` stores the change
  under the lock if the entry is still as the page listed it, and refuses it otherwise, so two
  people editing one memory cannot both win. The first session stores it; the others are asked
  too, find it stored and take it into their copies at once instead of at their next save, and one
  that does not answer changes nothing about the outcome. With no session open, pi-dash changes
  the store itself, under the same lock. A session whose harness has no memory service does not
  merge: it would write its whole copy over the store. So while such a session, one without a
  current bridge or one that cannot be reached is open in the project, the change is refused and
  the page is read-only, naming the session; `/reload` it after updating GatPi-Harness.
  `scripts/memory-sessions-check.ts <GatPi-Harness checkout>` runs all of this with real pi
  sessions: two in one project working at once, and their memory changed from pi-dash.
- Roadmap progress comes from the GatPi-Harness roadmap extension, which emits `roadmap:changed` on
  pi's extension event bus. Nested viewer detail is included only in the selected phone session,
  not every overview broadcast. It is bounded to the first 500 entries / 64 KiB (titles 500 characters,
  latest three notes of 200 characters each); an explicit snapshot-limit notice reports omissions.
  Disconnected/exited sessions show last-known state, never implied live progress. No commands,
  model requests or roadmap mutations are sent by either viewer. Update GatPi-Harness as well as
  pi-dash and `/reload` the sessions to publish nested detail; a missing publisher is labelled,
  not displayed as an empty roadmap. The suggested next prompt comes the same way from the GatPi-Harness
  prompt-suggestions extension (`prompt-suggestion:changed`).
- A session that has left its plan is marked: when the roadmap snapshot's `focus.drift` is set, the
  session's row shows `⚠` in the PLAN column and its detail page gives the reason under the plan
  ("9 prompts since a planned item was completed · open: M6"). The signals are counted by
  GatPi-Harness; pi-dash only displays them.
- Before the bridge submits a prompt sent from pi-dash it emits `operator-prompt:submitted` with
  `{ text }` on the extension bus. Pi tags every extension-submitted prompt alike, so this is how
  GatPi-Harness tells the operator's prompts from the continuations it writes itself.

Files written: shared Anthropic usage readings and polling deadlines in `~/.pi/agent/pi-dash/quota/`
(private state/lock files per account, no credentials; see [Account quotas](docs/QUOTAS.md)),
token counts of runs without a session in `~/.pi/agent/pi-dash/no-session/` (30 days),
the usage index cache at `~/.cache/pi-dash/usage-index.json` (derived, keeps
30 days, about 200 KB; remote hosts keep their own as `usage-index-relay.json`), where assistant responses
are in the session logs at `~/.cache/pi-dash/responses-index.json` (derived: hashes and places, about 3 MB
for 10 GB of logs; `responses-index-relay.json` on remote hosts), Hermes advisor feedback at
`~/.cache/pi-dash/hermes-advisor-events.jsonl`, and short-lived peek captures and sockets in
`$XDG_RUNTIME_DIR/pi-dash/` (on remote hosts too; the relay removes its captures when it ends).
Dismissed sessions are empty files in `$XDG_RUNTIME_DIR/pi-dash/dismissed/` on the host that ran
them, which is how pi-dash and the gateway (separate processes, possibly on different machines)
drop the same rows: each host's relay reports its files to controllers elsewhere, and a controller
records a remote row's dismissal on that row's host. Entries older than a week are removed.
`pi-dash-host` writes `~/.config/pi-dash/hosts.json` here, and on each host it adds installs
`~/.local/share/pi-dash` (about 500 KB) and its entry in pi's `settings.json`.
The first start indexes recent session files in a background thread; on this machine that took
about 17 s for 3.6 GB, and later scans take milliseconds.

$ figures are pi's API-equivalent cost, not subscription balances. [Account quotas](docs/QUOTAS.md)
come from read-only Anthropic/Codex/xAI usage endpoints using local Pi OAuth logins, including account aliases.
Bars show the allowance **left**, with provider reset timers. Failed/old readings are explicitly stale;
missing or unsupported data never becomes 100% available. The old `provider-failover-state.json` stays ignored.
Account cooldowns come separately from `multi-login-state.json`: local failover timers, not provider resets.
Quota probes never change cooldowns or model selection. An expired OAuth login is renewed through pi's own
locked refresh, not a dashboard implementation, so usage keeps working while no session is using that provider.
Google Antigravity quotas are disabled: their Code Assist reading disagrees with the IDE, so neither
`google-antigravity` nor `google-antigravity-acp` is polled or listed.
The Google AI Ultra plan (`google-ai-ultra`) has no usage endpoint yet, so its allowance is not shown;
when it runs out, multi-login's cooldown for that login appears instead.
Models without a price count in tokens.
LLM calls that extensions make outside the session transcript are not counted. That includes asks (`i`): each answer shows its own tokens, cache
share and cost, but they are not added to the session's totals.

## Android and Even Realities G1

The optional `pi-dash-server` gateway exposes session management to the Android companion over
local HTTPS/WSS. G1 glasses are a read-only glance surface; actions remain on the phone. A session
waiting on an extension's approval shows an **Approvals** card where the phone can accept or deny
that request, and a question the session's agent asked takes the prompt's place in Chat as a
multiple-choice answer until it is answered. There is no cloud, microphone, arbitrary shell endpoint, or automatic command replay.
Optional background monitoring keeps the host connection after the app closes and notifies you when
a session starts needing you; it runs a `connectedDevice` foreground service (`MonitorService`) with
one minimal service notification and needs the Android 13+ `POST_NOTIFICATIONS` runtime permission.
Android battery policy can still stop it. Use the
[Android guide](docs/ANDROID.md) for pairing, deployment, build/install and recovery.
Physical phone/G1 acceptance is still required before relying on screen-off monitoring or
notification delivery.

## Development

```sh
npm run check      # tsc (strict, type stripping compatible)
npm run build      # dist/: the sources with their types stripped; pi-dash runs this itself when a source is newer
npm test           # unit, attribution (real processes / systemd units) and render tests
npm run test:e2e   # real interactive pi in a detached screen with a local scripted model; real pi-dash TUI quota renewal and session menu
```

The pi e2e test needs `pi` and `screen` on PATH. It uses an isolated agent directory, does not
call any network or API, and cleans up after itself. `npm run` puts `node_modules/.bin` first on
PATH, so `npm run test:e2e` runs the dev dependency's pi; `node --test 'test/e2e/*.test.ts'` runs
the pi you have installed.

**Cross-repository delegation smoke.** From the Fleet checkout, pass the path to the local
GatPi-Harness checkout you want to test. For example, with the two task worktrees side by side:

```sh
node scripts/delegation-smoke.ts ../delegation-lifecycle-harness
```

Use Linux, Node.js 22.19 or newer, Git, a POSIX shell and a Harness-compatible `pi` on PATH
(tested with Pi 1.11.0). Install dependencies in both checkouts first. To select another local
Pi executable, set `PI_SUBAGENT_RPC_COMMAND` to its absolute path. The script runs Harness's
`tests/swarm-e2e-real-rpc.test.js` with real RPC children and a scripted provider on loopback;
no provider credentials, deployed dashboard, `screen` or `tmux` are needed.

Look for two `PASS` lines (interrupted verifier recovery and normal completion), the Harness
suite's success line and exit code 0. Fleet reads the actual child records while they run, then
checks process closure, matching receipts, patch and candidate verification evidence, and the
verifier's test command. Only Fleet's read time advances for the +72-hour live check and the
24-hour expiry checks. A skipped fixture, missing observation or failed assertion exits nonzero.
The script removes its private temporary home, agent state, fixture repositories and worktrees
on success or failure and prints the removed path. A run takes about 30 seconds locally.

`test/e2e/quota-renewal.test.ts` runs the real TUI in tmux against synthetic credentials: an expired
OAuth login is renewed through pi, shutdown waits for a renewal in flight (`q` and SIGTERM), and a
failing renewal is spaced and sanitized. It is Linux only and needs `tmux` and unprivileged user and
network namespaces (`unshare -r -n`, util-linux 2.23 or newer; some hardened distributions disable
them), and fails with that message when they are missing. It is offline by construction: a temporary
HOME and agent directory, an in-process stub for Anthropic's token and usage endpoints, and no network
at all inside the namespace. Its negative controls run mutants of the working tree and must fail exactly
the checks they target, so a check that cannot fail is itself a failure; a mutation target that no longer
matches the code fails loudly and needs updating. A run takes about 40 s. Interrupting it (Ctrl-C, SIGTERM)
kills the TUIs it started and removes its directories; a run whose checks fail keeps its temporary
directory (path in the output) for inspection, and you delete it afterwards.

`test/e2e/session-menu.test.ts` drives the session menu of the real TUI (in tmux) against a real pi in a
screen: the menu's live state, reload, new conversation, restart into a new process, close, and its refusal
to act on a session that was replaced while it was open. It needs `pi`, `screen` and `tmux`, is offline
(`PI_OFFLINE`, a temporary HOME, agent and Screen directory), and takes about 15 s. Other pi sessions on the
machine show in that TUI as `? no bridge` rows; the test selects only its own and removes everything it started.

`test/e2e/pages.test.ts` walks the pages of the real TUI (in tmux) over a real pi in a screen, with a job
record as the harness leaves one in the project. It needs `pi`, `screen` and `tmux`, is offline, and takes
about 10 s. Its TUI does not read the machine's `/proc`: `PI_DASH_PROC_ROOT`, which only the dashboard's
entry point reads, names a tree the test builds with this run's pi as its only process. What the pages
count, such as the failed work of every open session's project, is therefore the same whatever else runs
on the machine. The tree's memory and load are the fixture's own and the test asserts them, so a TUI that
went back to reading `/proc` would fail it.

`scripts/screenshots.sh` regenerates the Linux TUI screenshots from the test fleet of
`scripts/fleet-fixture.ts`; it needs `python3`, `firefox`, ImageMagick and the Source Code Pro font.

The pi packages in `devDependencies` are pinned to the pi release the dashboard is developed and
run against (`pi --version`), so the extension API, the TUI primitives and the session types are the
ones in use. pi reads a request's context from a provider's own `usage.contextTokens` when it
reports one; that field is not in the published types of that release, so pi-dash declares it in
`src/protocol` and reads it there (`contextTokensOf`), keeping the dashboard's figures independent
of which copy of pi's types happens to be installed.
