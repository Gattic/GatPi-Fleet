# pi-dash — Plan 7: TUI redesign and reorganization

Status: **implemented** (branch `feat/tui-redesign`), with decisions D1–D6 accepted as written,
and relay 8 rolled out to the nine remote hosts. One acceptance figure is not met: the CPU budget
of §14.4, which the code before the redesign does not meet either. It is logged as a known gap
(§18.5). Results, what differs from the design below, and the rollout are in §18. Written against pi-dash at `01e9e51`, from the source of
`src/dashboard/ui`, the six screenshots then in `screenshots/linux-tui`, and the owner's
page-by-page feedback (quoted in §2).

Scope: the terminal dashboard (`src/dashboard/ui`) and the data it needs from the manager, relay
and bridge. The Android app and the gateway API are not changed.

## 1. Goal

Make every row of every page earn its place, without disturbing the one part that already works
best: the session table.

Three things are wrong today, and they are the same three on most pages:

1. **Space goes to the wrong content.** On the main page, about half the screen is the latest
   reply, which is not read. On the context page, more than half is blank.
2. **Detail is all-or-nothing.** Nine remote hosts make the HOSTS line too wide, so every host
   loses its numbers at once. A large roadmap makes the milestone line too wide, so it is cut
   wherever the terminal ends.
3. **Lists cannot be used.** Tools, jobs and roadmap items are printed, not selectable. The data
   to inspect them (tool arguments and output, job logs and exit codes) already exists and is
   not shown.

The plan fixes those three, page by page, on one small set of shared parts.

### Required outcomes

Stable ids; §13 maps each to a milestone and §14 to its acceptance check.

| Id | Outcome |
|---|---|
| O1 | Main page: quotas take at most 2 rows, whatever the number of accounts |
| O2 | Main page: every host shows memory, and GPU where it has one, at any host count and width |
| O3 | Main page: the session table renders exactly as today; it only gains scrolling when it overflows |
| O4 | Main page: the reply preview is replaced by an inspector of the selected session |
| O5 | Detail page: the plan block always shows the current item, what is next and what is blocked, for any roadmap size |
| O6 | Detail page: tool runs are a navigable list; a selected run shows its arguments and output |
| O7 | Detail page: context breakdown, top consumers and API tokens stay; CPU/memory charts collapse to one row and expand on a key |
| O8 | Jobs page: running and finished work, selectable, with exit status, memory against its limit, and the log |
| O9 | Context page: the empty half becomes a per-session deep dive, from data the dashboard already has |
| O10 | Context page: a second level of breakdown (by tool, by source, largest items) from the bridge |
| O11 | Roadmap page: a colored, foldable tree that opens at the current item |
| O12 | One navigation model for all pages; help, README and screenshots match it |
| O13 | Usage page: unchanged |

### Non-goals

- Android, the gateway API (`/api/v1`) and the G1 display.
- Changing what the session table shows, its columns, its colors or its keys.
- Stopping or restarting jobs from the dashboard (§16, D4).
- Themes, configuration files for layout, or persisted view settings (§17).

## 2. Findings: the feedback, in the code

| Feedback | Cause | Plan |
|---|---|---|
| "Having too many [quotas] can easily start to take up too much space" | `quotaLines` (`views/shared.ts`) prints one row per account window, one row per account that has no quota endpoint, and `cooldownLine` always adds a row, even for "none recorded". Screenshot 6: 7 rows | §5.2 |
| "Having many hosts disables the stats and only shows online/offline" | `hostsLine` tries every host with numbers, and if the line is wider than the terminal it drops the numbers of **all** hosts. In screenshot 6, 8 hosts use about 195 of 212 columns; `hosts.json` now has 9 | §5.3 |
| "Memory/RAM and if relevant GPU utilization is very important" | Each relay sample already carries the host's GPU (`RemoteHost.vitals.gpu`). `hostCell` never draws it | §5.3 |
| "The session list … is extremely good as is" | — | §5.4: pinned by a test before anything else changes |
| "The section below the session list … I honestly never look at it" | `selectedSummary` gives SAID every row the table leaves free: about 20 of 50 rows in screenshot 6 | §5.5 |
| "I do not find myself almost ever using this page [detail]" | It is a longer copy of the main page's summary, reachable only by leaving the session list, and nothing on it can be acted on | §5.5 brings its useful blocks to the main page; §6 makes the page the place to inspect |
| "The roadmap section … for super large roadmaps is not super useful" | `headerLines` (`views/detail.ts`) joins **all** milestones on one line and truncates it. With many milestones the active one can be cut off | §6.1 |
| "The context breakdown is compact but still fully informative" | — | Kept as is (`contextLines`) |
| "I do like Top Consumers and API Tokens" | — | Kept; also shown on the main page |
| "CPU/RAM usage over time … not extremely useful" | Two charts take up to 6 rows of the page's best position | §6.2 |
| "Tools … we should be able to select a row to view its information and output" | `toolLines` prints name, summary and duration. `ToolRun.arguments` and `ToolRun.result` (4,000 characters each, 20 runs) are already in the session state and already shown on the phone | §6.3: no new data needed |
| "[Jobs] is extremely basic and undeveloped" | `jobRows` lists live processes only, with scroll and no selection. A job disappears when it ends. Its record, exit code, memory guard and log sit in `<cwd>/.pi/jobs/` unread (except name and command) | §7 |
| "[Usage] is extremely used and useful as is" | — | §8: untouched |
| "[Context] … more than half of the screen [is empty]" | Two short columns. `ContextBreakdown.history` (the context size of the last 32 requests) is sent by every bridge and drawn nowhere | §9 |
| "[Roadmap] is a giant white wall of text" | `openRoadmap` shows `roadmapText()` in a `Reader` with `plain: true`: one color, no structure, no folding | §10 |

Two structural findings that the page work depends on:

- `App` (`ui/app.ts`, 1,288 lines) handles the keys of every page in one `if / else` chain and
  holds each page's state as its own fields (`jobsOffset`, `contextScope`, `contextOffset`, …).
  Four new interactive lists do not fit that shape (§12).
- The same blocks are written twice: `selectedSummary` in `overview.ts` and their longer forms
  in `detail.ts`. The two-column join exists three times (`side` in `detail.ts`, inline in
  `usage.ts` and `context.ts`).

## 3. Design principles

Additions to PLAN.md §4.1, which stays in force.

- **P1. The session table is protected.** A test pins its output before the first change (§14.1).
- **P2. No row without information.** A row that would say "none", "unsupported" or nothing is
  not drawn. At 120×40 and larger, a page with data does not end in a blank half.
- **P3. Shrink the shape, keep the number.** When space runs out, a cell loses its sparkline,
  then its gauge, then its absolute sizes. It does not lose the figure that matters. Order of
  survival for a host: memory %, GPU memory %, GPU use, CPU, sizes, trends.
- **P4. One renderer per concept, two sizes.** The roadmap tree, the context block, the tool
  list and the consumer list are each written once and drawn small (main page) or large (their
  page).
- **P5. One way to move.** Digits pick a session on every page. `↑↓` / `j k` move the cursor of
  the page's list. `⏎` opens what is under the cursor. `Esc` goes back one level. A page's own
  keys never reuse a letter that is a session command elsewhere.
- **P6. Honest numbers.** The rules of PLAN-6 §1.2 apply to everything new: unknown is not zero,
  estimates are labelled, stale is labelled.
- **P7. Untrusted text stays text.** Tool output, job logs, commands and roadmap titles come from
  processes. They are stripped of terminal control sequences and drawn as plain text, never as
  Markdown.
- **P8. No regression in cost.** The dashboard stays inside PLAN.md §8 (under 2 % of a core,
  under 150 MB), measured against the figures of `73152a7` (§14.4).

The look does not change: thin rules, dim capital labels, `│` between columns, no boxes. Colors
keep one meaning everywhere: green working / done, amber waiting / warning, red error / blocked,
blue pi itself / current, violet indirect work. Context categories keep the colors of
`CONTEXT_PARTS` on every page.

## 4. Shell: tabs, keys, footer

**Tabs.** The title bar lists six pages, each with its key, so the footer no longer has to:

```
 pi-dash  sessions  detail ⏎  jobs J  usage u  context K  roadmap o        ⠹ 7 working  ◆ 2 needs you  ⚙ 6 jobs   $73.4 today  15:23
```

- The roadmap becomes a page (it is a full-screen overlay today), so all six behave alike.
- `[` and `]` go to the previous and next tab. The existing keys (`⏎`, `J`, `u`, `K`, `o`,
  `Esc`) keep working as they do.
- The right side gains two figures that are fleet-wide: running background work (`⚙ 6 jobs`) and
  today's spend, which moves here from the HOST line. Narrow terminals drop, in order: today's
  spend, the jobs count, the words (as now).

**Keys.** Global on every page: `1`–`9`, `Tab`, `[` `]`, the tab keys, `h` (hosts, §5.3), `?`,
`q`, and the session commands on the selected session (as today, except on the jobs page).
Page keys:

| Page | Keys |
|---|---|
| sessions | `↑↓` `j k` select a session; `⏎` detail |
| detail | `↑↓` `j k` tool cursor; `⏎` / `→` read its output; `f` follow the newest run; `G` charts |
| jobs | `↑↓` `j k` cursor; `⏎` log full screen; `→` the owning session's detail; `f` filter |
| usage | unchanged: `t` `w` `m` `$` `←` `→` |
| context | `↑↓` `j k` cursor; `⏎` detail; `f` scope (today: `a`, see D3) |
| roadmap | `↑↓` `j k` cursor; `←` `→` fold / unfold; `z` fold or unfold everything done; `.` jump to the current item; `b` next blocked; `f` filter |

Existing keys change on the detail page only: `↑↓` `j k` move the tool cursor instead of
changing the session (digits and `Tab` still change it), and `⏎` opens the run under the cursor
instead of returning to the sessions page (`Esc` returns, as now). See D2.

The usage page's `m` (30 days) is also the session menu's key elsewhere. It predates P5 and
stays, because that page does not change (O13).

**Footer.** Unchanged in form. Each page lists its own keys; the sessions page loses the four
hints that are now tab labels (`o`, `u`, `K`, `J`).

**Mouse** (pi-tui already delivers clicks and the wheel; only SAID uses them today). A click on a
tab opens it, on a session row selects it, on a list row moves the cursor there; the wheel
scrolls the list under the pointer. Last milestone, small.

## 5. Sessions page (main)

### 5.1 Layout and vertical budget

```
 pi-dash  sessions  detail ⏎  jobs J  usage u  context K  roadmap o        ⠹ 7 working  ◆ 2 needs you  ⚙ 6 jobs   $73.4 today  15:23
 QUOTA  codex 5h ━╸━━━━ 17% ↻2h14m · 7d ╸━━━━━ 4% ↻2d19h    anthropic 7d ━━━╸━━ 60% ↻3d15h    xai 7d ━━━━━━ 99% ↻5d4h    +2 no data
 HOSTS  ● robert 34% 8.3/15G g0% 0/4G    ● gbig03 25% 8.0/63G    ● gbig00   0% 2.9/55G                  ● gbig01   1% 9.3/77G
        ● gbig04  1% 12/94G              ✖ ghome  offline 3h     ● sparky0 14% 115/123G g62% 98/123G    ● sparky1 14% 114/123G g3% 96/123G

   SESSION           STATE                 PLAN                                                       CTX CPU         MEM ▓▒        API/m  BG      $
 1 HavenCity         ⠹ … model 4m42s       ▰▰▰▱▱▱ 14/31 Implement Plan 2 — per-cell HLOD proxies      58% ▃▅▇█▇ 1.5c  ▓▒░░░░░  749M ▁▁▂▁▁▁         389
 …                                         (the table, exactly as today)
▌6 GatticLang@gbig03 ⠹ ⚙ bash 2m04s        ▰▰▰▰▰▱ 17/20 Extend native/stdlib/tooling outcomes         29% ▇▇██▇ 2.3c  ▓▓▒▒░░░  2.5G ▃▅▂▁▇▅  1j     126

── 6 GatticLang@gbig03 · /home/rob/dev/GatticLang · claude-opus-5-5 · xhigh · ctx ━━╸━━━━━ 29% · screen 1304443.pi-GatticLang-1ea5af33 ──
 PLAN    GatticLang remaining full-language implementation ▸ Remaining effects, traits, packages ▸ Extend native/stdlib/tooling   ▰▰▰▰▰▰▰▰▱▱ 17/20
 NOW     ⚙ bash  cmake --build build -j8  2m04s     ↳ cc1plus 3.1c 6.1G
 60m     ████████████▒▒▒▒██████████░░░░██████████████████████████████████████████   █ working  ▒ waiting on you  ░ idle
 ROADMAP 17/20 · ⚠ 1 blocked                 │ CONTEXT                                       │ ACTIVITY
   ✔ 3.1.1 Specify destruction order         │ ▓▓▓▓▒▒▒░░░░░░│░ 76.0k / 262k 29%              │ ⠹ bash  cmake --build build -j8             2m04s
 ▶ 3.1.2 Implement resource management       │ est. ■ system 44%  ■ tools 7%  ■ assistant 24%│ ✔ edit  src/mir/lower.cpp
   ○ 3.1.3 Dynamic semantics conformance     │ compacts at 246k · 170k headroom              │ ✔ bash  ctest --preset debug -R decimal        41s
   ○ 3.2   Native execution pipeline         │ trend ▁▂▃▃▄▅▅▆ +2.1k per request · ~80 left   │ ✖ bash  ./build/debug/gattic t/rfz5.gat         1s
   ⚠ 4.2   Independent review                │ USAGE  $126 · 275M tok · cache hit 93%        │ ✔ read  docs/STATUS.md
 CONSUMERS                    cpu    mem     │ tok/min ▁▂▅▇▅▂▁▂▃▅▆▇▅▃▂                       │ ✔ bash  git diff --check
   ▒ cc1plus -O2 lower.cpp    3.1c   6.1G    │ direct    ████████████ $124                   │ ✔ bash  git add -A && git commit -m …
   ▓ pi (self)                0.9c   1.1G    │ subagents ▏ $2.10                             │ …
   job asan-suite 12m · subagent coder 4m    │                                               │
 PROMPT  "Continue with our GatticLang implemention in full. Do not stop per increment, that is just a way to organize yourself."
 SAID    Shipped and pushed 1ab68af — BigDecimal text conversion.  · 41 more lines · s reads it
 NEXT    —
 1-9 select  Tab next ◆  ⏎ detail  p prompt  i ask  H Hermes  g git  m menu  v peek  a attach  n new  e interrupted  c close  ? help  q quit
```

The drawing is 150 columns wide with 8 machines, so its grid is at tier 3 (§5.3).

Rows before the table, with the fleet of screenshot 6 (6 accounts, 8 remote hosts) at its 212
columns: **4** (title, 1 quota row, 2 host rows), against **10** today. At 50 rows and 9
sessions the dock gets 33 rows.

The table is laid out first and takes the rows it needs. The dock takes what is left:

| Rows left for the dock | The dock shows |
|---|---|
| under 4 | nothing; the table has the page |
| 4 – 9 | its rule, PLAN, NOW, the 60m lane, one line of SAID, PROMPT, NEXT: today's summary without the reply, in that order, as many as fit |
| 10 and more | the same, with the cards between the lane and PROMPT |

### 5.2 Quota strip (O1)

A new `quotaStrip` for this page. `quotaLines`, the full list with one row per window, stays as
it is on the usage page, which is where the detail belongs.

- **One chip per account**, its windows side by side: `codex 5h ━╸━━━━ 17% ↻2h14m · 7d ╸━━━━━ 4% ↻2d19h`.
- Chips flow left to right in the accounts' order (stable positions) and wrap. At most **2 rows**.
- When they do not fit in 2 rows, all chips step down together:
  1. gauge, % left, reset time (above)
  2. no gauge: `codex 5h 17% ↻2h14m · 7d 4% ↻2d19h`
  3. only the tightest window of each account: `codex 4% ↻2d19h`
  4. only accounts under 25 % left, then `+N ok`
- An account without a quota endpoint has no number to show. It is counted at the end
  (`+2 no data`) and listed on the usage page.
- A cooldown shows on its account's chip while it runs (`codex ⏳ 12m`). There is no row for "no
  cooldown". When the cooldown state cannot be read, a dim `cooldowns unknown` chip says so:
  unknown is not none.
- Stale readings stay dim with `stale`, as today. `% left` keeps `levelColor`.

### 5.3 Host grid (O2)

HOST and HOSTS become one grid in which this machine is the first cell and every machine has the
same cell.

- Hosts fill the grid row by row in `hosts.json` order, so each keeps its place. A column is as
  wide as its widest cell, so cells line up and a column of hosts without a GPU stays narrow.
- All cells use one tier:

  | Tier | Cell of a host with a GPU | About |
  |---|---|---|
  | 1 | `● sparky0  cpu ▂▃▅ 14%  mem ━━━━━╸ 115/123G  gpu ▁▃▆ 62% 98/123G` | 62 columns |
  | 2 | `● sparky0 14% ━━━━━╸ 115/123G gpu 62% 98/123G` | 45 |
  | 3 | `● sparky0 14% 115/123G g62% 98/123G` | 36 |
  | 4 | `● sparky0 m93% g80%` | 20 |

  Tier 3 is what a host shows today, plus its GPU. Without a GPU a cell is about 16 columns
  shorter and that part is simply absent; nothing is invented.
- The grid uses the richest tier that fits in **2 rows**. It takes a third row before it gives
  up the sizes of tier 3. Memory % or used / total is in every tier, and so is GPU memory for a
  host that has a GPU (P3).
- Memory % and GPU memory % use `levelColor`, so a full host is red at any tier.
- An offline host keeps its place and shows for how long (`✖ ghome offline 3h`), with the
  reason when its column has room. The hosts table always has the reason.
- **`h` opens the hosts table** (overlay): one row per machine with link state, CPU, load, cores,
  memory, GPU use and memory, sessions working / waiting, today's spend, and whether its usage
  is still being indexed. This is where sizes are read when the grid is at tier 4.

Data: nothing new on the wire. `RemoteHost` keeps a short `Series` of CPU, memory and GPU per
host (5 minutes of samples) for the tier 1 trends; today only this machine has them (`Store.hostCpu`).

### 5.4 Session table (O3)

No change to `columns`, `headerRow`, `sessionRow`, the scales or the selection and alert
backgrounds. Two additions around it:

- **Overflow.** Today the rows that do not fit are cut by `lines.slice`, and the selected one can
  be among them. The table gets a viewport that keeps the selection in view, with `▲ 3 more` /
  `▼ 2 more` in the header and last row.
- **Priority.** The table is sized before the dock (§5.1), so adding the dock can never take a
  session's row.

### 5.5 Inspector dock (O4)

The selected session's detail, where the eyes already are. It replaces `selectedSummary`.

- The rule, PLAN, NOW, BG, ERROR, 60m, PROMPT and NEXT lines are today's, unchanged.
- **SAID is one line**: the reply's first line and how many more there are. `s` still opens the
  whole reply full screen.
- Between them, the cards, in columns separated by `│`:

  | Card | Content | Source |
  |---|---|---|
  | ROADMAP | The tree around the current item: its parents, the siblings before and after, the next items, and every blocked item | `plan.viewer.entries` (§10) |
  | CONTEXT | Today's three lines, and a trend line: size over the last requests, growth per request, requests left before compaction | `contextLines`, `breakdown.history` |
  | USAGE | Tokens per minute, direct / tools / subagents, cache hit, total | `usageLines` (detail) |
  | CONSUMERS | Top processes with CPU and memory, then the session's jobs and subagents with their age | `consumerLines`, `backgroundLine` |
  | ACTIVITY | The latest tool runs, newest first, with status and duration | `bridge.tools` |

- Columns by width: three at 150 and more (as drawn), two from 100, one below. In one or two
  columns the cards stack in the table's order and the last ones are left out when rows run
  out. ACTIVITY and ROADMAP take the spare rows; the others have a fixed height.
- The dock is read-only on this page: keys keep driving the session list. `⏎` opens the detail
  page, where the same cards are larger and the tool list has the cursor.
- A session without a bridge, or one that has exited, shows the lines it has and no empty cards.

## 6. Detail page

The main page now answers "what is this session doing". The detail page becomes the place to
**inspect**: a summary band, then a workbench that fills the rest.

```
 6 GatticLang@gbig03   ⠹ ⚙ bash 2m04s                                             pid 1304445 · screen 1304443.pi-GatticLang-1ea5af33 · up 10h46m
   /home/rob/dev/GatticLang · anthropic/claude-opus-5-5 · xhigh · ctx ━━╸━━━━━━━━━ 29%
 PLAN    GatticLang remaining full-language implementation                                       ▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰▰▱▱▱ 17/20 · ⚠ 1 blocked
         ‹ 2 done    ▶ 3 Memory and resource safety    ○ 4 Native execution pipeline    3 more ›
         3 Memory and resource safety ▸ 3.1.2 Implement resource management, destruction and specified dynamic semantics
         next ○ 3.1.3 Dynamic semantics conformance          blocked ⚠ 4.2 Independent review
─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 CTX     ▓▓▓▓▓▒▒▒▒░░░░░ 76.0k / 262k 29%   compacts at 246k (170k headroom)
         est. ■ system 44%  ■ tools 7%  ■ assistant 24%  ■ tool results 23%  ■ summary 2%
         unattributed −21.6k (−23%) · 88 assistant · 88 tool results
─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 API tokens/min · 60m   275M total                                  │ TOP CONSUMERS                                        cpu     mem
 ▁▂▃▅▆▇▅▃▂▁▂▃▅▆▇▅▃▂▁▁▂▃▅                                            │ ▒ cc1plus -O2 src/mir/lower.cpp                      3.1c    6.1G
 direct     ████████████████████████████ 274M tok                   │ ▓ pi (self)                                          0.9c    1.1G
 tools      ▏ 0 tok                                                 │
 subagents  ▏ 504k tok                                              │ CPU 30m ▁▁▂▂▇█▅▂▁▁▂ 4.0c  peak 7.8c
 cache hit  ━━━━━━━━━━━━━━━━━╸━ 93%   total 275M tok                │ MEM 30m ▂▂▂▂▃▅▃▂▂▂▂ 7.2G  peak 9.4G           G charts
── TOOLS 20 · newest first · following ─────────────────────────────┬── bash · ✔ 41s · started 15:21:07 ────────────────────────────────
   ⠹ bash  cmake --build build -j8                           2m04s  │ ARGUMENTS
 ▌ ✔ bash  ctest --preset debug -R decimal                     41s  │ { "command": "cd /home/rob/dev/GatticLang && ctest --preset debug -R decimal",
   ✔ edit  src/mir/lower.cpp                                        │   "timeout": 600 }
   ✖ bash  ./build/debug/gattic t/rfz5.gat                      1s  │ RESULT
   ✔ read  docs/STATUS.md                                           │ Test project /home/rob/dev/GatticLang/build/debug
   ✔ bash  git diff --check                                         │ 100% tests passed, 0 tests failed out of 36
   …                                                                │ Total Test time (real) = 40.71 sec
 SAID    Shipped and pushed 1ab68af — BigDecimal text conversion.  · 41 more lines · s reads it                                  NEXT —
```

### 6.1 Plan focus (O5)

Four lines that hold for a roadmap of any size:

1. Title, lifecycle when it is not `active`, progress, and the blocked count when there is one.
2. The milestones **as a window around the active one**, with what is hidden counted on each
   side (`‹ 2 done`, `3 more ›`). The active milestone is always in view.
3. The active path, with its dotted numbers (today's line).
4. `next`: the first open item after the current one. `blocked`: the first blocked item, and
   `+N` when there are more.

Lines 2 and 4 come from `plan.viewer.entries`. Without them (an older roadmap publisher) line 2
windows `plan.milestones` and line 4 is left out. `o` opens the whole tree (§10).

### 6.2 Summary band (O7)

- The context block is today's `contextLines`, unchanged.
- API tokens and top consumers stay side by side, unchanged.
- The two 30-minute charts become two rows under the consumers: a sparkline, the current value
  and the peak. **`G` swaps them for today's stacked charts** and back.

### 6.3 Tools workbench (O6)

- Left, the tool runs with a cursor: status, name, argument summary, duration. All 20, scrolling.
- Right, the run under the cursor: status, duration, start time, its arguments as indented JSON,
  and the text it returned. Plain text, sanitized (P7). `⏎` or `→` puts the keys in this pane
  (`↑↓` `PgUp` `PgDn` scroll, `Esc` returns); `⏎` again opens it full screen in the `Reader`.
- The cursor **follows the newest run** until it is moved. `f` follows again. A running tool has
  no result yet and says so, with its elapsed time.
- Both texts are cut at 4,000 characters by the bridge. When a text ends at that limit the pane
  says `cut at 4,000 characters · v peeks at the screen`.
- Below 100 columns the list is above and the pane below.
- A bridge that does not send arguments and results (an old one) shows `needs /reload`, like the
  context block does today.

SAID no longer has a pane here: one line, and `s` for the reader. `PgUp` / `PgDn` now scroll the
tool pane.

## 7. Jobs page (O8)

Today the page answers "what is running". It should also answer "what just ended, how, and
what did it print".

```
 Background work   3 running · 1 failed · 12 finished in 24h                                  running  recent  failed  [all]
    SESSION            KIND      NAME              AGE / TOOK   CPU    MEM   PEAK / LIMIT          EXIT  WHAT
 ▌⠹ 2 mell@gbig03      job       translate-fr-de   3d0h         0.4c   1.1G  ━━╸━━━━ 2.1/6.0G            python tools/translate.py --pair fr-de --resume
  ⠹ 2 mell@gbig03      job       translate-es-it   3d0h         0.3c   0.9G  ━╸━━━━━ 1.4/6.0G            python tools/translate.py --pair es-it --resume
  ⠹ 6 GatticLang       subagent  coder             4m12s        0.9c   640M  3/8 calls · 21/64 tools     Implement the destructor ordering test
  ✖ 6 GatticLang       job       asan-suite        12m04s                    ━━━━━━╸ 5.8/6.0G      139   ctest --preset asan
  ✔ 1 HavenCity        job       hlod-bake         41m                       ━━━╸━━━ 3.2/6.0G        0   ./tools/bake.sh cells 0-128
── translate-fr-de · job-mx22pd4l-1828 · running 3d0h · 2 mell@gbig03 · /home/mell/dev/courses ────────────────────────────────────
 COMMAND  cd /home/mell/dev/courses && python tools/translate.py --pair fr-de --resume
 MEMORY   now 1.1G · peak 2.1G of the 6.0G limit ━━╸━━━━━━━          CPU 0.4c
 LOG      last lines · following                                                                              ⏎ full screen
          [14:02:11] batch 412/900 ok (38 s)
          [14:02:49] batch 413/900 ok (37 s)
```

### 7.1 Rows

- **Running** work comes from the process sampler, as today (`resources.background`): CPU and
  memory are live.
- **Finished** work comes from the records the harness leaves in the project of each session
  (§11.1): `job-*.json` (name, command, start), `.exit` (exit code), `.guard.json` (phase,
  finish time, peak memory, memory limit, why it was terminated), `.log`. Subagents:
  `records/<id>.json` (role, status, budget, model and tool calls, termination).
- Status: `⠹` running, `✔` exit 0 / succeeded, `✖` any other exit / failed / timed out, `⚠`
  stopped by the guard or by request (`terminationReason`). The exit code is shown as it is
  (139, 143, 124, …).
- PEAK / LIMIT is the job's peak memory against the guard's limit, as a gauge with `levelColor`.
  For a subagent the same column shows its use of its budget (`3/8 calls · 21/64 tools`).
- A finished job belongs to a **project**, not to a session: the record does not name the session
  that started it. It is listed under the open session of that project; with several, under each
  with a `shared` mark. (If the harness can add the session id to the record, the mark goes away.)
- Order: running first, oldest first (as today); then finished, newest first.

### 7.2 Using the page

- A cursor. The lower part of the page describes the job under it: the whole command, project,
  times, memory, and the **last lines of its log, following it** while it runs.
- `⏎` opens the log full screen in the `Reader` (plain, sanitized, `End` follows).
- `→` selects the owning session and opens its detail page.
- `f` cycles the filter: `running`, `recent` (running and the last hour), `failed`, `all` (24 hours).
- The title bar's `⚙ N jobs` (§4) counts what `running` lists, on every page.

### 7.3 Limits

- Finished work is kept for 24 hours and at most 50 records per project, newest first. This
  repository's `.pi/jobs` alone holds over 300 records; none of that is read at once.
- A log is read only for the job under the cursor, at most its last 64 KiB, once a second while
  the page is open. Nothing is read while another page is shown, except what the title bar's
  count needs, which is the live sample that already exists.
- The dashboard does not stop jobs (D4).

## 8. Usage page (O13)

No change to its layout, keys or numbers. It keeps the full quota list (`quotaLines`, one row per
window, with the accounts that have no quota data and the cooldown line), which the main page's
strip is the short form of. A test pins its output (§14.1).

## 9. Context page

```
 CONTEXT   open 9 · Σ 1.42M measured · weighted mean fill 41% · 2 at 80% or more · 1 unknown                        [open]  today  30d
           ▓▓▓▓▓▓▓▓▓▒▒▒▒▒▒░░░░░░░░ system 43% · tools 7% · assistant 26% · tool results 23% · summary 2%
── BY SESSION ──────────────────────────────────────────────────────────────────────────────────────────────┬── CUMULATIVE (open sessions) ──
   SESSION            CTX  │ compacts               TOKENS WINDOW FILL HEADROOM  LAST 32 REQUESTS   +/REQ  LEFT  │ system        ████████  43%  610k
 ▌ 3 GatPi-Harness    ▓▓▓▓▓▓▒▒▒▒▒▒░░░░│░             210k   262k  80%     36k   ▂▃▄▅▆▇█▂▃▄▅▆▇     +2.1k   ~17  │ tools         █▌         7%   99k
   7 LocalCI@gbig04   ▓▓▓▒▒▒▒▒▒▒░░░░░░│░             176k   262k  67%     70k   ▁▂▂▃▄▄▅▅▆▆▇▇▇     +0.9k   ~77  │ assistant     █████     26%  369k
   1 HavenCity        ▓▓▓▓▒▒▒▒░░░░░░░░│░             152k   262k  58%     94k   ▅▆▇█▁▂▃▃▄▅▅▆▆     +1.4k   ~67  │ tool results  ████▌     23%  327k
   …                                                                                                        │ BY HOST   robert ████ 612k · gbig03 ██ 299k
── 3 GatPi-Harness · claude-opus-5-5 · 210k / 262k 80% · compacts at 246k: 36k headroom, about 17 requests ──┴───────────────────────────────
 COMPOSITION est.        tokens  of parts  of window  items  avg │ TOOL RESULTS by tool    tokens    n   avg │ TOOL SCHEMAS  38 active
 system        ████████   92.4k     44%       35%               │ bash        ███████      21.3k   41   520 │ roadmap_update      1.9k
 tools         █▌         14.7k      7%        6%               │ read        ███▌         11.0k   17   647 │ media_runtime       1.6k
 assistant     █████      50.4k     24%       19%     88    573 │ code_context █            3.2k    4   800 │ code_context        1.2k
 tool results  ████▌      48.3k     23%       18%     88    549 │ other       ██           12.8k   26   492 │ 35 more             10.0k
 summary       ▏           4.2k      2%        2%               │ ASSISTANT  text 12.1k · thinking 29.0k · tool calls 9.3k
 unattributed            −21.6k (−23%)                          │ INJECTED   cognitive-automation 4.1k (12) · memory 1.3k (3)
 CONTEXT OVER THE LAST 32 REQUESTS                              │ LARGEST    tool result bash 6.2k, 14 turns ago
 246k ┤╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌ compacts                │            tool result read 4.8k, 3 turns ago
      │          ▂▄▆█                ▂▄▆                        │            assistant 3.9k, 1 turn ago
    0 ┴▂▄▆███████████▁▂▃▄▅▆▇████████████                        │ RECENCY    last 5 turns 31k · 6 to 20 58k · older 121k
```

### 9.1 From data the dashboard already has (O9)

- **A cursor** in the session list. On an open session it is also the selected session, so `⏎`
  and the session commands (`Z` compact) act on the row being read.
- **New columns**, all from `context` and `breakdown`:
  - the bar is drawn over the window with a `│` at the compaction threshold;
  - HEADROOM: tokens left before compaction;
  - LAST 32 REQUESTS: `breakdown.history` as a sparkline, where a compaction is a visible drop;
  - +/REQ: mean growth per request since the last drop; LEFT: headroom divided by it, marked
    `~` because it is a projection. Both are `—` with fewer than 3 requests since the last drop.
- **The lower part** describes the session under the cursor:
  - COMPOSITION: for each category, estimated tokens, share of the parts, share of the window,
    and where `counts` has them, the number of items and their mean size;
  - CONTEXT OVER THE LAST 32 REQUESTS: `history` as an area chart with the compaction threshold
    as a line.
- CUMULATIVE keeps its content. BY HOST and BY MODEL become bar rows instead of one cut line.
- An ended session (scopes `today`, `30d`) has no composition. Its lower part says
  `ended: fill only`, as the row does today.
- Below 100 columns: the list, then the composition of the row under the cursor; the cumulative
  summary keeps its three lines.

### 9.2 A second level, from the bridge (O10)

The right-hand panels need what only the session knows. `ContextBreakdown` gains one optional
field, `detail` (§11.2), holding **counts and names only**:

| Panel | Content |
|---|---|
| TOOL RESULTS by tool | For each tool name: estimated tokens, number of results, mean. Top 8, then `other` |
| TOOL SCHEMAS | The largest declared tools by estimated schema size, and how many are active. Top 8, then the rest as one row |
| ASSISTANT | Text, thinking, tool-call arguments |
| INJECTED | By the `customType` of the extension that injected it, with counts. Top 6, then `other` |
| LARGEST | The 5 largest single items: category, tool name when it is a tool result, estimated tokens, how many turns ago |
| RECENCY | Estimated tokens in the last 5 turns, in turns 6 to 20, and older |

- Everything is an estimate from pi's `estimateTokens`, like the parts, and is labelled `est.`.
  The panels sum to their category; a test holds that.
- No prompt, reply or tool output text is added, in keeping with PLAN-6 §1.2. Tool names and
  extension type names are identifiers the session state already carries.
- A session whose bridge does not send `detail` shows the panels' titles with `needs /reload`.

## 10. Roadmap page (O11)

```
 ROADMAP   6 GatticLang@gbig03 · live · updated 12s ago                                                          [all]  open  blocked
 GatticLang complete C++23/LLVM compiler and language implementation
 outcomes ▰▰▱▱▱▱ 2/6     workflow ▰▰▰▰▰▰▰▰▰▱ 543/570     ⚠ 1 blocked
 here     3 Memory and resource safety ▸ 3.1 Ownership and destruction ▸ 3.1.2 Implement resource management
──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
   ✔ 1    Authoritative specification and reproducible foundation ································ 212/212  ▸
   ✔ 2    Complete language front end ···························································· 188/188  ▸
   ▶ 3    Memory and resource safety ······························································ 96/118
   │ ▶ 3.1    Ownership and destruction ··························································· 21/24
   │ │ ✔ 3.1.1  Specify destruction order
 ▌ │ │ ▶ 3.1.2  Implement resource management, destruction and specified dynamic semantics
   │ │ │        ↳ ASan 16/16 after two contention timeouts rerun serially
   │ │ ○ 3.1.3  Dynamic semantics conformance
   │ │ ⚠ 3.1.4  Independent review                                                                 blocked
   │ ○ 3.2    Borrow checking ······································································ 0/31  ▸
   ○ 4    Native execution pipeline ································································ 0/21  ▸
```

- **A page**, not a text reader. It shows the roadmap of the selected session, so `1`–`9` and
  `Tab` flip through the sessions' roadmaps without leaving it.
- **Header**: title, lifecycle when it is not `active`, root outcomes and workflow as two
  separate bars (they must not be confused: `docs/API.md`), the blocked count, and whether the
  snapshot is live or the last known one, with its age. The `here` line is the active path and
  stays in place while the tree scrolls.
- **Colors and glyphs by status**, one table shared with the detail page and the dock:
  `✔` done (green, title dim), `✔` verified (green, bold glyph), `▶` active (blue, bold title),
  `⚠` blocked (red), `Ⅱ` paused (amber), `↷` skipped and `▣` shelved (dim), `○` pending (normal).
  Finished work recedes; what is open stands out.
- **Structure**: indent guides, dotted paths in a dim column, a nested roadmap (`kind: roadmap`)
  as a bold row. Every item with children shows `done/total`, counted from its children.
- **The active path** is bold and the current item has the selection background.
- **Notes** follow their item, dim and italic, after `↳`.
- **Folding**: the page opens with finished branches folded to one row, the active path
  unfolded and the current item in the middle of the screen. `←` `→` fold and unfold the branch
  under the cursor; `z` folds or unfolds everything finished.
- **Moving**: `.` returns to the current item, `b` goes to the next blocked item, `f` cycles
  `all` / `open` (finished items hidden) / `blocked` (blocked items and their parents).
- A snapshot that is cut by the publisher (`entries.length < totalEntries`) says so in the
  header, as today. A session without a roadmap, or with a publisher that sends no entries, gets
  the two messages `roadmapText` has today.
- All text is the publisher's and is sanitized as `roadmapText` does now (P7). `roadmapText`
  itself is removed with the overlay.

The tree model and its row renderer are one module (§12). The dock's ROADMAP card (§5.5) and the
detail page's plan focus (§6.1) are that module asked for a few rows around the current item.

## 11. Data and wire changes

Most of the plan needs none. Pages §5, §6, §9.1 and §10 draw data that is already in the
session state or the host samples. Two parts need more, and they are placed last (§13) so the
rest ships without redeploying hosts or reloading sessions.

| Need | Change | Who must update |
|---|---|---|
| Host trends (§5.3) | `RemoteHost` keeps three `Series` from the samples it already receives | nobody |
| Job and subagent records (§7) | New manager module; two relay requests; `RELAY_VERSION` 7 → 8 | every remote host: `pi-dash-host add HOST` |
| Context detail (§9.2) | Optional `ContextBreakdown.detail`, computed by the bridge | each session, to show it: `/reload` |

### 11.1 Work records (jobs and subagents)

`src/manager/jobs/records.ts`, used by the dashboard for this machine and by the relay for its
host:

```ts
export interface WorkRecord {
	kind: "job" | "subagent";
	id: string;                    // job-mx22pd4l-1828, sub_2f141f15bbc7
	cwd: string;
	name: string;                  // job name, subagent role
	detail?: string;               // command, task
	startedAt: number;
	finishedAt?: number;           // absent while running
	outcome: "running" | "succeeded" | "failed" | "stopped" | "unknown";
	exitCode?: number;             // jobs
	reason?: string;               // guard terminationReason, subagent termination code
	peakRss?: number;              // jobs
	rssLimit?: number;
	budget?: { modelCalls: [used: number, max: number]; toolCalls: [used: number, max: number] };  // subagents
}

/** The newest records of a project, bounded in age and count. */
export function workRecords(cwd: string, now: number): WorkRecord[];
/** The end of a job's log, at most `maxBytes`. */
export function workLog(cwd: string, id: string, maxBytes: number): string;
```

- **The record files belong to GatPi-Harness.** They are read defensively: a missing or
  unexpected field is unknown (`—`), a file that does not parse is skipped, and nothing is
  written. Fixtures copied from real records pin the reading: a running job, exit 0, exit 139,
  a job stopped by its guard, a record without its guard file, and each subagent status
  (`succeeded`, `failed`, `timed_out`, `cancelled`).
- The process sampler already reads `job-*.json` for a running job's name and command
  (`backgroundOf` in `collectors/procs.ts`); that reading moves here so there is one reader.
- Bounded: per project the newest 50 records of the last 24 hours, chosen by file time before
  any file is opened. A finished record is parsed once and cached by path, size and time.
- **`workLog` is confined.** The id must match the harness's id pattern, the path is
  `<cwd>/.pi/jobs/<id>.log`, its real path must lie inside that directory, and `cwd` must be the
  project of a session this process knows. A relay does not become a way to read files.
- Relay: `work: { cwds } → WorkRecord[]` and `workLog: { cwd, id, bytes } → string`. They are
  asked for only while the jobs page is open: records every 5 s, the log under the cursor every
  second.
- `safeText` (private to `procs.ts` today) moves to a shared module and is the one sanitizer for
  records, logs, tool text and roadmap text. The roadmap's own copy goes away with `roadmapText`.

### 11.2 Context detail

```ts
export interface ContextDetail {
	toolResults: { tool: string; tokens: number; count: number }[];   // largest first, ≤ 8, then "other"
	toolSchemas: { tool: string; tokens: number }[];                  // largest first, ≤ 8, then "other"
	activeTools: number;
	assistant: { text: number; thinking: number; toolCalls: number };
	injected: { source: string; tokens: number; count: number }[];    // by customType, ≤ 6, then "other"
	largest: { part: keyof ContextParts; tool?: string; tokens: number; turnsAgo: number }[];  // ≤ 5
	recency: { recent: number; middle: number; older: number };       // turns 1–5, 6–20, older
}

export interface ContextBreakdown {
	// … today's fields
	/** Second-level estimates; absent from older bridges. */
	detail?: ContextDetail;
}
```

- Computed in `computeContextBreakdown` (`src/bridge/context.ts`), in the pass over the messages
  it already makes, with the same `estimateTokens`. Each list sums to its category.
- Bounded to about 1.5 KiB per session. It travels with `context`, which is already resent when
  the context changes.
- **Additive and optional**, like `ToolRun.arguments` and `breakdown` itself were:
  `PROTOCOL_VERSION` stays 8, so no session is cut off. A session shows the new panels after
  its next `/reload`.
- The gateway does not send it: `breakdownProjection` (`src/server/sessions.ts`) lists its
  fields one by one. `/api/v1` and its fixtures do not change; a test holds that.

## 12. Code structure

The pages gain four interactive lists. Three small parts carry them; the rest is moving code that
exists.

```
src/dashboard/ui/
  app.ts            global keys, overlays, session commands; hands other keys to the page
  page.ts           interface Page { render; handleInput; handleMouse?; hints }
  list.ts           Cursor: a selection and its viewport, for every scrolling list
  layout.ts         flow (chips into rows), columns (side by side with │), card (title + body)
  roadmap-tree.ts   tree model from RoadmapEntry[] and its row renderer
  cards.ts          plan, context trend, usage, consumers, activity, reply line
  views/
    shared.ts       title bar, status cell, quota strip and quota list, host grid
    overview.ts     session table (as is) and the dock
    detail.ts       summary band and tools workbench
    jobs.ts  usage.ts  context.ts  roadmap.ts
src/manager/
  text.ts           safeText
  jobs/records.ts   §11.1
  remote/host.ts    host Series; work and workLog requests
```

- **`Page`.** Each view becomes an object that owns its state (cursor, scope, range, folds) and
  its keys. `App.handleInput` becomes: overlay, global keys, the page, then session commands.
  The per-view branches and fields leave `App`. Rendering stays what it is, a function from
  `(ctx, width, height)` and the page's state to lines, so the render tests keep their form.
- **`Cursor`** replaces `jobsOffset`, `contextOffset` and their two clamp functions, and serves
  the tool list, the roadmap tree and the session table's overflow.
- **`columns`** replaces the three copies of the two-column join.
- **`cards.ts`** is where `selectedSummary` and the detail page's blocks meet: one function per
  block, given a width and a height. The dock and the detail page both call them (P4).
- Nothing here is a framework: no layout engine, no widget tree. Lines in, lines out.

## 13. Milestones

Each ends with `npm run check`, `npm test` and its own gate green, and is usable on its own.
M1 – M6 need no update of hosts or sessions.

| # | Milestone | Outcomes | Gate |
|---|---|---|---|
| M0 | **Guardrails.** A fleet fixture (9 sessions on 10 machines, some with a GPU and one offline, 6 quota accounts, a 300-entry roadmap, 20 tool runs, jobs). Tests that pin the session table and the usage page. Cost baseline | O3, O13 | Pins pass on `main` unchanged; baseline recorded (§14.4) |
| M1 | **Parts.** `Page`, `Cursor`, `layout`, `safeText`; the five views and the roadmap moved onto them; six tabs, `[` `]` | O12 (part) | No visible change except the tab bar and the footer hints: frames of the fixture are identical to M0 between them |
| M2 | **Top of the main page.** Quota strip, host grid with GPU and trends, title bar figures, hosts table (`h`) | O1, O2 | §14.2 rows 1 – 2 |
| M3 | **Roadmap.** Tree module; roadmap page | O11 | §14.2 row 9 |
| M4 | **Dock.** Cards; the dock replaces the reply preview; session table overflow | O3, O4 | §14.2 rows 3 – 4 |
| M5 | **Detail.** Plan focus, summary band with the chart toggle, tools workbench | O5, O6, O7 | §14.2 rows 5 – 7 |
| M6 | **Context, first level.** Cursor, new columns, composition and history of the selected session | O9 | §14.2 row 8 |
| M7 | **Jobs.** Work records and logs on this machine; the page; then the relay requests and `RELAY_VERSION` 8 | O8 | §14.2 row 10; all 9 hosts updated and online |
| M8 | **Context, second level.** `ContextDetail` in the bridge; the panels | O10 | §14.2 row 11; `/api/v1` fixtures unchanged |
| M9 | **Finish.** Mouse, help overlay, README keys and page descriptions, new screenshots, PLAN.md §4 notes, cost check | O12 | §14.3, §14.4 |

Order: M3 comes before M4 and M5 because both draw the tree. M7 and M8 are last because they
are the two that need other machines or sessions to update; they can be rolled out together.

## 14. Verification

All render tests use the fleet fixture of M0 with a fixed clock and spinner frame, in
`test/render.test.ts`'s existing style (pure render functions, colors stripped for matching).

### 14.1 Pins (M0, before any change)

- **Session table**: the header and every session row of the fixture at 80, 100, 120, 140 and
  212 columns, stored as a fixture file generated from `main`. Compared with colors, so the
  selection and alert backgrounds are covered. It must pass unchanged at every milestone.
- **Usage page**: the whole frame at 100, 140 and 212 columns, for both metrics.

Existing tests whose subject moves keep their requirement and follow it: today's total stays
in view at 100 columns (now in the title bar), unknown quota and account cooldowns stay
separate, a stale reading stays labelled, and a window without a reset time shows no invented
one. `test/roadmap-view.test.ts` moves to the tree with the same cases.

### 14.2 Acceptance by outcome

| # | Outcome | Check |
|---|---|---|
| 1 | O1 | 6 accounts (2 without quota data, 1 stale, 1 in cooldown) and 12 accounts, at 80 / 100 / 140 / 212 columns: at most 2 rows; down to step 3 every account with data shows its tightest window and reset; a cooldown shows on its account; unknown cooldown state is stated |
| 2 | O2 | 10 and 20 machines at 100 / 140 / 212: every online host's cell holds a memory figure, every GPU host's a GPU memory figure; at most 3 rows; offline hosts are shown as offline. No width removes a memory figure |
| 3 | O3 | The pin of §14.1. 14 sessions in 24 rows with the last one selected: it is in the frame, and the markers count the hidden rows |
| 4 | O4 | At 212×50, 150×40, 100×30 and 80×24: the reply takes one line; the cards follow the width and height rules of §5; no card is drawn empty; a session without a bridge draws none. The table's rows are the same with and without a dock |
| 5 | O5 | 40 milestones with the 31st active, at 100 and 212 columns: the active milestone, both hidden counts, `next` and `blocked` are in the frame |
| 6 | O6 | Each of 20 runs shows its own arguments and result. A result holding cursor movement, an OSC title and a screen clear reaches the frame with no control character. A running tool shows no result. A 4,000-character result shows the cut notice. Follow holds, releases on a move and returns on `f` |
| 7 | O7 | The context block's lines equal today's. Consumers and API tokens are present. The charts are absent until `G` and equal today's after it |
| 8 | O9 | 140×40 with 3 open sessions ends with at most 3 blank rows. Headroom, growth and requests left are `—` where they are undefined. An ended session says `ended: fill only`. Unknown tokens never draw as 0 |
| 9 | O11 | A 300-entry roadmap opens with the current item in view and finished branches folded. Each status has its glyph and color. Fold, unfold, `.`, `b` and `f` do what §10 says. Every `done/total` equals its children's. A title holding control sequences is drawn without them. A cut snapshot says so |
| 10 | O8 | Each record fixture draws its status and exit code. A job that ends moves from running to finished and stays listed. The log pane shows the end of the log and follows it. `workLog` refuses `../`, an absolute path, a symlink out of the directory and a project that is no session's. A remote host's records arrive through an in-process relay |
| 11 | O10 | Each list of `detail` sums to its category. Its size stays in bounds for 2,000 messages and 200 tools. An old bridge draws `needs /reload`. `npm run api:generate` leaves `api/` unchanged |

### 14.3 Every page, every size (M9)

- The existing "views fit the terminal" test covers all six pages at 80×24, 100×30, 140×40 and
  212×50: no line wider than the terminal, no more lines than rows.
- One end-to-end test in tmux against a real pi, like `test/e2e/session-menu.test.ts`: walk the
  tabs, select a tool run and read its output, fold the roadmap, open the jobs page.
- New screenshots of the six pages at 212×50 replace `screenshots/linux-tui`; the README's key
  table and the help overlay are checked against them key by key.

### 14.4 Cost (M0 and M9)

- Memory: the measurement of `73152a7` (mean RSS over minutes 2 – 12 against the real fleet, main
  page at 160×50). After M9: under 150 MB and within 5 MB of the M0 figure.
- CPU: under 2 % of a core over the same run.
- Frame time: 1,000 renders of the fixture's main page; M9 within 20 % of M0. The roadmap tree is
  built when a session's `plan` object changes, not on every frame.

## 15. Risks

| Risk | Answer |
|---|---|
| The session table regresses | It is pinned first (§14.1), its code is not edited, and it is sized before the dock |
| The dock turns into noise | Fixed card order, three columns at most, nothing empty drawn. M4 is the point to judge it in daily use before M5 builds on the same cards |
| The harness changes its record files | Defensive reading, real-record fixtures, unknown shown as unknown. The cleaner long-term path is in §17 |
| Hosts are offline until they run relay 8 | M7 is one sitting: update pi-dash, then `pi-dash-host add` for the 9 hosts. The row of a host that is behind already says what to run |
| Process output reaches the terminal | One sanitizer (§11.1), plain text only, tests in rows 6, 9 and 10 |
| `j` `k` change meaning on the detail page | Stated in the help overlay and the footer; digits and `Tab` are unchanged (D2) |
| More cells per frame cost CPU | §14.4. Record files are read only while the jobs page is open |
| Many sizes, many layouts | Three width steps (100, 150) and the height table of §5.1, the same for every page; §14.3 runs them all |

## 16. Decisions to confirm

Each has a default; the work proceeds on the defaults unless changed.

| # | Decision | Default |
|---|---|---|
| D1 | The dock replaces the reply preview. One SAID line stays, and `s` reads the reply | Yes |
| D2 | On the detail page `↑↓` `j k` move the tool cursor and `⏎` opens the run under it; the session changes by digit or `Tab`, and `Esc` returns to the sessions page | Yes |
| D3 | The context page's scope key becomes `f` (it is `a`, which is attach everywhere else), the same filter key as jobs and roadmap | Change |
| D4 | The jobs page reads; it does not stop jobs. Stopping needs an agreed contract with the harness's supervisor (signal, grace period, record) | Leave out |
| D5 | The roadmap is a tab instead of an overlay | Yes |
| D6 | Job records for remote hosts raise `RELAY_VERSION` to 8, so all 9 hosts need `pi-dash-host add` once | Accept, at M7 |

## 17. Not in this plan

Candidates that came up and were left out, so the scope stays what was asked:

- **Quota pace**: when a window runs out at the current rate, against its reset time.
- **Remembered view settings** between runs (range, scope, chart toggle, folds).
- **A fleet mode for the dock**: every session waiting on you, with its last line.
- **Stopping or rerunning a job**, and **work records published by the harness** as an event
  (as it does for the roadmap) instead of read from its files.
- **Search** in the roadmap and in tool output.
- The same pages on Android.

## 18. Results

Implemented in the order of §13. `npm run check` is clean; `npm test` passes 319 tests (288
before) and `npm run test:e2e` 49 (44 before), on real pi sessions in tmux.

### 18.1 Outcomes

| Id | State | Evidence |
|---|---|---|
| O1 | done | `test/redesign.test.ts` "O1": 6 and 12 accounts at 80 / 100 / 140 / 212 columns |
| O2 | done | "O2": 10 and 20 machines; no width removes a memory figure |
| O3 | done | `test/pins.test.ts` against `test/fixtures/pins.json`, generated from `01e9e51` and not regenerated; "O3" for the overflow |
| O4 | done | "O4" at 212×50, 150×40, 100×30 and 80×24 |
| O5 | done | "O5": 40 milestones with the 31st active |
| O6 | done | "O6": 20 runs, control sequences, the cut notice, follow |
| O7 | done | "O7" |
| O8 | done | `test/work.test.ts` (records, bounds, log, monitor, page); `test/relay.test.ts` for `work` / `workLog` through an in-process relay and their refusals; the real hosts in §18.4 |
| O9 | done | "O9" |
| O10 | done; a session shows it after its `/reload` | "O10"; `test/context.test.ts` for sums and bounds; `npm run api:generate` leaves `api/` unchanged |
| O11 | done | `test/roadmap-view.test.ts`: the 300-entry roadmap, folds, jumps, filters, sanitizing |
| O12 | done | "every page fits every terminal size"; `test/e2e/pages.test.ts`; `test/app.test.ts` for tabs, `[` `]`, the mouse in every list, and the help; README and the six screenshots |
| O13 | done | `test/pins.test.ts`: the usage frame at 100, 140 and 212 columns, both metrics |

### 18.2 What differs from the design

- **Quota strip.** An account whose reading failed is named at every width, with the provider's
  reason while there is room (`anthropic#2 unknown · OAuth refresh required in Pi`): it is the one
  quota state the owner has to act on. Only accounts that will never report are counted as
  `+N no data`.
- **Host grid.** The tightest tier is `m93% g62% v80%`: memory, GPU use and GPU memory in use. The
  hosts table (`h`) drops load, cores and spend under 96 columns and puts an offline host's reason
  in its row.
- **Dock.** Three columns from 150 wide, two from 100, one below. The consumers card moves under
  the roadmap when the middle column has fewer than 18 rows; a column that is too short shows its
  first card cut rather than nothing.
- **Tools workbench.** Under 100 columns the output pane is below the list and takes up to two
  thirds of the height.
- **Jobs.** A finished job's record does not name the session that started it, so ended jobs are
  listed under the sessions of their project. The session column widens to 30 on a wide page.
- **Help.** It scrolls, because it is longer than a 40-row terminal; `g` (Git) was missing from it
  before and is listed now.

### 18.3 Cost (§14.4)

Measured with the dashboard of each revision side by side against the same live local sessions:
an empty configuration (no remote hosts, no logins), the main page at 160×50, mean over seconds
30–150 of three runs each.

| | M0 (`01e9e51`) | M9 | Budget |
|---|---|---|---|
| Memory (RSS) | 90.1 / 91.3 / 92.0 MB | 89.5 / 91.9 / 92.3 MB | under 150 MB, within 5 MB of M0: met |
| CPU | 4.54 / 2.88 / 2.30 % | 4.76 / 2.86 / 2.43 % | see below |
| Frame, fixture main page 212×50 (`scripts/bench-render.ts`) | 0.40–0.43 ms | 0.44–0.47 ms | within 20 % of M0: met |

- Without remote hosts, CPU is at parity with M0 (1.03×, 0.99–1.06 per run).
- **Against the real fleet the CPU budget of §14.4, under 2 % of a core, is not met, and M0 does
  not meet it either.** After the rollout of §18.4, with the owner's configuration and logins,
  ten machines online and eight sessions of which four were working, main page at 160×50:

  | | M0 (`01e9e51`) | M9 | Budget |
  |---|---|---|---|
  | Memory, mean of minutes 2–12 | 117.2 and 117.8 MB (`73152a7`) | 115.6 MB (118.4 at most) | under 150 MB, within 5 MB of M0: met |
  | Memory, side by side after 4 minutes | 115.6 MB | 116.2 MB | |
  | CPU, minutes 2–12 | not measured then | 8.4 % | under 2 %: **not met** |
  | CPU, side by side over the same 3 minutes | 8.6 % | 9.2 % (1.07×) | under 2 %: **not met by either** |

  M0 for the side-by-side runs is `01e9e51` with its relay version set to 8 in a scratch copy, so
  that it can talk to the hosts; nothing else differs.
- **What a frame costs on the live fleet.** Counted in both revisions side by side over the same
  90 seconds (seven sessions, three of them working), without changing their code:

  | | M0 (`01e9e51`) | M9 |
  |---|---|---|
  | Frames drawn | 6.8 a second, from 10.4 requests | 6.8 a second |
  | One frame | 7.8 ms, of which the page 5.2 ms | 9.2 ms, of which the page 6.2 ms |
  | Written to the terminal | 15.1 KiB a second | 19.8 KiB a second |
  | CPU | 8.5 % | 9.2 % (1.08×) |

  The frame budget of §14.4 is met as it is written, on the fixture (the first table). But the
  fixture stands still and the bench draws one frame of it a thousand times. A frame of the live
  fleet costs about fifteen times as much, and there M9 is 18 % above M0 for the whole frame and
  21 % for the page alone: at the edge of the 20 % that the plan allows, not inside it with room.
- Two costs were found and removed by the check. `Number.toLocaleString` in one constant loaded
  ICU's number formats, 4.5 MB of file-backed memory. Truncating a cell costs about 34 µs, and
  the dock truncates more cells than the reply preview did: CPU was 1.16× M0 until `fit` kept the
  last 256 truncations (`src/dashboard/ui/format.ts`).
- The dock's roadmap, context and tool rows are drawn when their object changes, not on every
  frame (`src/dashboard/ui/memo.ts`), and the host grid when a sample or a second does.

### 18.4 Rollout

1. **Relay 8 on the nine hosts (D6): done on 2026-11-30**, from the branch, with
   `pi-dash-host add HOST` one host at a time. Every host answers a relay 8 controller. On the
   three hosts that had bridged pi sessions, each session kept its process (the same pid and
   start time before and after) and its screen. `work` and `workLog` answer on every host and
   refuse a log outside their sessions' projects; on a host with a real project `work` returned
   50 records, and `workLog` the size of the log on disk for the six jobs compared.
2. **The controllers follow the hosts.** A controller and a relay of different versions do not
   talk, and a controller that was already running keeps a link only until it reconnects. So
   pi-dash on the owner's machine restarts from the merged `main`; the gateway, which runs on
   another machine from its own checkout, is updated there and restarted; and the install
   through which the gateway reaches the owner's machine is updated from the gateway's machine
   with `pi-dash-host add`.
3. A session publishes the second level of its context (O10) once it has loaded the new bridge:
   `/reload` in it, at the owner's choice. Until then its panel says `needs /reload`. Three
   remote sessions still run the bridge of protocol 7 from before this plan and show
   `bridge v7: /reload it`, as they did before the rollout.

### 18.5 Known gap: the CPU budget

PLAN.md §8 allows the dashboard 2 % of a core. It was met when it was set: 1.5 % at 130×34 with
seven sessions on one machine, before pi-dash had remote hosts (PLAN.md §12). On today's fleet
of ten machines it is not met by the code before this plan (8.5 %) or after it (9.2 %). It is
logged as a known gap and not fixed here, because no change to the pages can close it:

- A dashboard that draws nothing at all uses 1.8 – 1.9 % of a core on this fleet (two runs of
  90 seconds): 0.7 – 1.0 % to sample this machine's processes every two seconds, and the rest for
  the traffic of nine relays, the usage index and the GPU poll.
- That leaves 0.1 – 0.2 % for drawing, and the terminal library's own pass over a frame costs
  about 3 ms before the page costs anything. At four frames a second that alone is 1.2 %.

So the budget needs work in the manager (the sampler, and what the relays send and how often),
which is outside this plan, together with work on drawing. What was measured for it:

1. **How often a frame is drawn.** 6.8 times a second: a frame is requested whenever a session
   or a host reports, 10.4 times a second. With the frames of such background changes held to
   four a second, the pace of the spinner, the dashboard used 6.3 % against 8.3 % in the same
   90 seconds. This was an experiment from outside the code and is not shipped: it changes how
   often the figures move.
2. **What a frame costs.** 6.2 ms for a page that costs 0.42 ms when nothing on it changes.
   A profile puts 35 % of the dashboard's busy time in measuring the width of text
   (`visibleWidth` of the terminal library, which `fit` calls for every cell and the library for
   every line). Of the page's time, 41 % is the session table's rows, 24 % the dock, 16 % the
   host grid and 7 % the title bar.
3. **The floor** of the first list.

`scripts/bench-render.ts` is no measure of any of this: it draws a fleet that stands still.
