# Plan 11: keep long sessions on the overarching plan

**Status: merged to `main`, pushed and rolled out to OrangeLightning, ghome, RedMachine and nine further machines. Rollout completed 19 December 2026; open: the two-week comparison, due 2 January 2027 (Section 8).** Long sessions drift into side investigations and paperwork while the plan they started from sits untouched. This plan gives every long session a persistent plan anchor, bounds supporting work, points prompt suggestions back at the plan, and shows drift before I have to ask. Most changes are in GatPi-Harness; one display change is in GatPi-Fleet; the instructions change in `~/.pi/agent/AGENTS.md`.

## 1. What goes wrong

Sample: every session file of 3 MB or more on OrangeLightning (347), ghome (79) and RedMachine (5): 431 sessions, 9,770 prompts. Counts marked "≈" come from keyword matching and are approximate.

- **I had to ask whether we were still on plan 38 times in 14 sessions** (September 4, October 14, November 2, December 18), on all three machines.
- **Paperwork loops.** ≈106 December prompts asked to draft, audit or revise a packet, checklist, template, matrix or decision record. ≈69 of those were answered without a single tool call.
- **Tangents several layers deep.** 56 of the 369 sessions that used a roadmap nested four or more levels; the deepest reached 13.

| Session | Plan | What happened instead |
|---|---|---|
| OrangeLightning, GatPi-Fleet, Dec 16 | PLAN-10 cross-project workspaces | Five of six milestones were recorded complete in the first 50 minutes. The next 58 prompts (11 hours, 54 without tools) produced a provisioning draft, then audit → revision 2 → 3 → 3.1 → 3.2 → 3.2-01 … 3.2-05, with the regression list growing 22 → 42 → 54 → 70 cases, then seven "source recovery" passes over the agent's own drafts, then intake templates. It recurred on Dec 18 (owner decision packet → fill rules → Stage 1 gate → decision record template). |
| ghome, HavenModels, Dec 11–17 | Game-ready GLB plan, Phases 1–5 | Phases 3–4 ran on plan. "Keep Phase 5 paused" then rode along for days while work went LOD fixes → LOD policy → decal atlas → 4K trim pilot → runtime delivery spike → cold-load profiling in the SDK repository. On Dec 17, 14 prompts in three hours: approval packet, review, v1.1, pre-authorization checklist, evidence tracker, go/no-go template, readiness review, decision packet, sign-off checklist, review agenda, meeting record template, with seven "sign-offs" by "owners" in a one-person project. |
| RedMachine, Play2Train, Dec 16 | LOAD-01, 10× faster load | Ten prompts in 40 minutes: qualification protocol → owner evidence checklist → intake matrix → readiness decision procedure → synthetic decision test matrix → audit → revision 1.1 → a second matrix "covering all 219 existing and 82 proposed cases". |
| OrangeLightning, Play2Train, Oct 14–22 | Vulkan support | I asked the same drift question 13 times in nine days. A GLX black-frame investigation absorbed the session although the plan's own ledger said it did not block other work. |

The agents diagnosed it accurately once asked: "we have effectively started developing a separate infrastructure assurance system to test the product we originally set out to build"; "T1 being blocked does not mean every other authorized engineering activity must stop"; "'3/5 complete' describes the current M3 roadmap—not 60% of all Vulkan support." My replies were consistent too: "Run the approval yourself. Make your decisions evidence based." "Do the review yourself." "Lets just run the trial."

## 2. Why it happens

| Cause | Evidence | Where |
|---|---|---|
| **Prompt suggestions extend the last reply, not the plan.** The suggestion model gets the last eight messages (6,000 characters) and is asked for "the best next step". It never sees the plan, the roadmap or AGENTS.md. | In GatPi-Fleet 347 of 749 model suggestions shown were accepted (46%). The loop prompts share the suggestion model's ~240-character shape. At least 20 of the 58 PLAN-10 loop prompts were Tab-accepted in the TUI; acceptance from pi-dash is not logged, so the true share is unknown. | `extensions/prompt-suggestions/index.ts` (`publicSessionExcerpt`, `promptSuggestionPacket`), `src/prompt-suggestion-model.js` (`SYSTEM_PROMPT`) |
| **Suggestions copy and tighten restrictions.** "Don't install anything or connect to remote hosts yet" became "Review only; do not run commands, inspect either machine or modify files", then "No tools or host access". A turn without tools can only produce another document, which the next suggestion asks to audit. | ≈361 of 2,095 December prompts carry a hold or no-execution clause. When I asked to return to PLAN-10, the agent asked me to paste the plan in, citing "the existing no-tools restriction". | same |
| **The roadmap does not hold the plan.** A finished roadmap is cleared on the next prompt and the next prompt starts a new root, so each prompt reports "3/3 outcomes complete" against itself. Where a root does persist, side work is added beside planned goals with the same standing, to any depth. | HavenModels: 92 `start` calls in 191 prompts. PLAN-10: M6 grew from 4 goals to 14 and a seventh root item appeared ("two-owner approval checklist"). | `.pi/extensions/roadmap/roadmap-state.js` (`startRoadmap`, `shouldClearCompletedRoadmapOnInput`, `addItem`, `addSubtaskRoadmap`) |
| **The roadmap text the agent sees is the active leaf and its notes**, not the outcomes still open. | PLAN-10's injected page shows one count line, then item 6.1.13 and three notes about it. With nothing active it lists the finished M1–M2 items instead. | `.pi/extensions/roadmap/index.ts` (`before_agent_start`) |
| **Automatic continuation anchors on an old prompt.** "Continue…" resolves to the last implementation prompt, even after I redirected. | 103 continuation prompts in the sample. After I wrote "Circle back to our overarching plan", the harness sent "Continue the authorized implementation of: Draft the complete corrected G1A-INSPECTION-3.2-05 candidate". | `src/task-modality.js` (`taskObjectiveFromSession`), `src/completion-enforcement.js` (`buildContinuationPrompt`) |
| **AGENTS.md tells the agent what to avoid on its own initiative, not what to do when a prompt asks for it.** | "Avoid repeated release-readiness reviews, custody audits, approval matrices, and sign-off templates" was in the system prompt from 14:01 UTC on Dec 16. The loop ran until 18:50 and returned on Dec 18, because each step arrived as an explicit prompt. | `~/.pi/agent/AGENTS.md` (identical on all three machines) |
| **The agent models a multi-party organization.** It invents owners, sign-off roles, sealed evidence and approval stages for one operator, and treats one blocked item as a hold on everything. | "All 35 owner decisions remain OPEN" (ghome, Dec 17). | instructions; nothing states that there is one operator |

## 3. Outcomes

| ID | In a long session I should be able to… | What good looks like |
|---|---|---|
| O1 | See the overarching plan the whole time. | One root roadmap per plan, bound to the plan file and kept until its outcomes are done. Each prompt's work sits under the outcome it serves. The outcome list changes only when I say so. Automatic continuation names the plan's next open outcome. |
| O2 | Trust that side work stays small. | Supporting work names the outcome it unblocks and goes at most two levels below it. Anything else is parked in one line and listed at closeout. |
| O3 | Accept a suggested prompt without being led away. | Suggestions advance an open outcome. They never propose a document the plan does not list, and never add or tighten a restriction. After drift, the suggestion is the way back. |
| O4 | Stop asking "are we still on plan?" | Pi and the pi-dash session row show drift within a few prompts, and the agent says so itself. |
| O5 | Work with one engineer, not a committee. | No invented owners, sign-offs or approval stages. The agent decides from evidence or asks one question. A blocked outcome does not stop the others. |

## 4. Changes

### 4.1 AGENTS.md: add "Staying on the plan"

Add this section after "Completing authorized plans". Remove what it supersedes: the "Map each blocker…" and "Classify review findings…" bullets there, and the "Avoid repeated release-readiness reviews…" bullet under "Engineering discipline".

```markdown
## Staying on the plan

- The plan's outcomes are the work. Before starting anything that is not itself a plan outcome, name the outcome it unblocks and why that outcome cannot proceed without it. If you cannot, park it in one line (what, where, why it may matter) and continue the plan.
- Supporting work goes one level below the outcome it serves, and a helper one level below that. Never deeper. If a helper needs its own investigation, stop, report what you found, and park it or ask.
- Size the detour against the goal. A problem that is small next to the plan gets a small fix or a parked note, not its own workstream, framework or multi-round investigation.
- One blocked outcome does not stop the others. Record the blocker and what would clear it, then continue every outcome that does not depend on it.
- This is a single-operator project. The user is the owner, approver and reviewer. Do not invent other owners, sign-off roles, approval stages, decision records, meeting templates, custody or attestation steps. When a decision belongs to the user, ask one direct question with your recommendation. When the user says to decide, decide from the evidence and proceed.
- A document is a deliverable only when the plan lists it. Do not draft packets, checklists, templates, matrices or runbooks as preparation for work you could do, or ask about, directly. Revise a draft at most once after review; do not re-audit your own revision.
- A limit stated for one step applies to that step. Standing safety boundaries (what must never be touched) persist. Do not restate, widen or accumulate limits across turns. When unsure whether a limit still applies, ask in one line.
- If a prompt asks for work that does not advance an open outcome, do it when it is small and say in one line that it is off-plan. When it would displace an open outcome for more than one turn, ask first in one line: what it displaces and whether to proceed. If several turns pass without a planned item being completed, say so and propose the shortest path back.
- End a reply with the next step that advances an open outcome. Do not offer another document, review or audit as the next step unless the plan lists it.
```

### 4.2 Roadmap as the plan anchor (Harness)

| Change | Detail |
|---|---|
| Bind the root to the plan | `start` accepts `planPath`, and the root keeps it. A root with open outcomes is never cleared or replaced by a new prompt; `close`, `shelve` and `replace` stay as the explicit ways to change plans. A later `start` nests under the item named by `parentId`, or under the active item when none is given, and is recorded as added work. |
| Create the anchor from the whole plan | When no anchor exists, the injected roadmap text says so and gives one rule: if the prompt names a plan file or a phase of one, start the root from the whole plan, with finished phases marked done, then nest this prompt's work. This is what was missing in HavenModels, where each phase prompt became its own root. |
| Separate planned from added | Items created by the plan's `start`, or by an explicit `replace`, are `planned`. Items added later are `added`. Only planned items count in the outcome totals and as progress. Adding a planned item needs `scopeChange: true` with my instruction quoted in the note; the `promote` action turns added items into planned ones on the same condition. |
| Bound depth | Below a planned item: one supporting level and one helper level. A deeper `add_subtask`, or a `start` that would nest deeper, is refused with `ROADMAP_DEPTH_EXCEEDED` and the advice to park it or ask. `force` remains the explicit override, and my own `/roadmap-*` commands are not bounded. |
| Park | New `park` action: one line of at most 300 characters plus the outcome it relates to, stored in a flat list outside the totals. The list is shown with the plan and when the roadmap is closed, shelved, archived or cleared. |
| Show open outcomes | Replace the injected active-leaf page with a focus block of at most 600 characters: plan title and path, up to six open planned outcomes with their blockers, the active path, the parked count, the prompts since a planned item was last completed, and the drift line when a signal is true. |
| Publish it | `roadmapSnapshot` gains a `focus` object with the same fields. The snapshot already travels on `roadmap:changed`, which pi-dash consumes. |

```text
Plan: PLAN-10 cross-project workspaces (PLAN-10-cross-project-workspaces.md) · outcomes 5/6
Open: M6 Integration and acceptance (blocked: second machine)
Now:  M6 Integration and acceptance › offline two-host simulation
Parked: 3 · last planned item completed 14 prompts ago
⚠ 14 prompts since a planned item was completed · open: M6 Integration and acceptance
```

### 4.3 Prompt suggestions (Harness)

- **Packet:** add `planFocus`, the focus block taken from `roadmap:changed`. Without a roadmap the field is absent and behaviour is unchanged.
- **Instructions:** rewrite `SYSTEM_PROMPT` so that the model (a) suggests the prompt that most directly advances an open outcome in `planFocus`; (b) does not suggest drafting, auditing or revising approval, sign-off, readiness, intake or decision documents unless the plan lists that document or my last typed prompt asked for it; (c) does not add a restriction I did not type and does not tighten one; (d) when `planFocus` reports drift, suggests returning to the named open outcome with one concrete step.
- **Local fallback:** with a plan anchor, "Continue with the best next step" becomes "Continue with <next open outcome>".
- **Acceptance logging:** record `accepted` when a suggestion is taken from pi-dash, as the TUI already does, so the share of prompts written by the suggestion model can be measured.

### 4.4 Continuation prompts (Harness)

`buildContinuationPrompt` names the plan and its next open outcome when a plan anchor exists. Without one it uses the latest typed prompt and never an older one: any prompt other than "continue" replaces the tracked objective, whatever its modality.

### 4.5 Drift notice (Harness, then Fleet)

Two mechanical signals, computed in one small module from roadmap state and the session, with no model call:

1. No planned item has been completed in 8 prompts while outcomes are open. The count restarts only when a planned item reaches a final status (done, verified, skipped or archived), not when one is started, blocked or paused.
2. Three consecutive prompts were answered without a tool call and match the paperwork vocabulary.

When either is true, the roadmap widget shows one line ("⚠ 9 prompts since a planned item was completed · open: M6"), the focus block tells the agent, and `planFocus` carries it to the suggestion model. Nothing is blocked and no turn is started. pi-dash shows the same marker on the session row and the focus line in the session detail, both read from `focus` in the roadmap snapshot.

## 5. Order of work

Each step is usable on its own and has one check. There is no separate readiness review.

| Step | Work | Check |
|---|---|---|
| 1 | AGENTS.md section (4.1) on all three machines. Suggestion instructions (b) and (c) from 4.3, which need no plan anchor. | Unit tests for the prompt. Replay six recorded moments from the three December loops through the configured suggestion model: no suggestion proposes a new document or adds a restriction. |
| 2 | Plan anchor, planned/added, depth bound, park and focus block (4.2). | `tests/roadmap-state.test.js` cases for each rule. Replay the PLAN-10 roadmap call sequence: outcomes stay at 6, and the ten added M6 goals and the seventh root item are recorded as added and do not count as progress. |
| 3 | `planFocus` in suggestions and the local fallback (4.3). Continuation anchoring (4.4). | Unit tests. The six replays now return to the open outcome. The "Circle back" sequence produces a continuation that names PLAN-10. |
| 4 | Drift signals and widget line (4.5). pi-dash row marker, detail line and acceptance logging. | Unit tests run both signals over the recorded PLAN-10, HavenModels and LOAD-01 prompt sequences: each fires before my first drift question. Fleet UI tests for the row marker. |
| 5 | Update ghome and RedMachine with the existing fleet-update procedure. Add the Section 1 counters to `scripts/audit-pi-sessions.py`. | After two weeks of normal use, rerun the counters and compare with December: drift questions (18 in 2,095 prompts), paperwork prompts (≈106), longest run of paperwork prompts (9), deepest nesting (13). |

## 6. Not in this plan

- Blocking or rewriting my prompts. I can still ask for anything; the agent flags off-plan work in one line and proceeds as told.
- A model that judges relevance. The signals are counters and keyword matches.
- New review, approval or evidence machinery, including for this plan.
- Changes to Pi core, to safety boundaries I state, or to existing sessions and their roadmaps.
- Relabeling old sessions. The December counts are the baseline as measured.

## 7. Decisions

All four were delegated to the implementation and decided as recommended.

| # | Question | Decision |
|---|---|---|
| D1 | Depth bound: refuse, or warn? | Refuse beyond outcome → supporting → helper (`ROADMAP_DEPTH_EXCEEDED`), with `park` as the alternative and `force` as my override. My own `/roadmap-*` commands are not bounded. |
| D2 | Drift thresholds. | 8 prompts without a planned item being completed; 3 consecutive document prompts without tools. Chosen from 704 recorded sessions: with a live plan the gap was 3 prompts at P90 and 10 at P95, and 16 of 22 drift questions came at 8 or more; outside the three loops no session had more than one tool-less document prompt in a row. |
| D3 | May the suggestion model propose documents at all? | Only when the plan lists the document, my last typed prompt asked for one, or I gave a direction. An accepted suggestion does not count as typed. |
| D4 | Should the agent push back on an off-plan prompt before doing it? | One line, then comply, when the work is small. Ask first only when it would displace an open outcome for more than one turn. |

## 8. Implementation record (18 December 2026)

| Step | State | Check result |
|---|---|---|
| 1 | Done. `~/.pi/agent/AGENTS.md` carries "Staying on the plan" on all three machines; the previous file is in `~/.pi/agent/backups/agents-plan-focus-*` on each. | Six recorded moments, two samples each, through the configured suggestion model: before, 5 of 6 proposed a document and every one carried a restriction; after, 0 of 12 propose a document. The keyword check still flags 2 of 12; neither adds a hold or a prohibition (one says "restricted live-mechanism configuration" and "offline test suite", the other begins "Approve the blocked outcome and run the matched gameplay comparison"). |
| 2 | Done. | PLAN-10 call-sequence replay: outcomes stay at 6 and end 5 complete, 1 blocked; the seventh root item and 11 M6 goals are recorded as added (this plan said ten; the recording has 11). Planned progress 17 of 19. |
| 3 | Done. | With the plan focus, all four PLAN-10 and LOAD-01 replays name the open outcome. HavenModels had closed its roadmap, so its suggestions have no plan to return to; they propose work instead of documents. After "Circle back", the continuation names PLAN-10 and M6. |
| 4 | Done. | A signal shows 33 prompts before my first drift question in PLAN-10, 13 before in HavenModels and 13 before in LOAD-01. HavenModels shows the document signal only, in the agent's turn context: with no roadmap there is nothing to count prompts against and no pi-dash marker. A real Pi with the Fleet bridge and the Harness roadmap counted eight prompts sent through the bridge and showed `⚠` in the dashboard row. |
| 5 | Counters and rollout done 19 December 2026 (11/11 hosts PASS; RedMachine updated in place). Two-week comparison started 19 December 2026 20:40 UTC; due 2 January 2027 20:40 UTC. Interim comparison verified 20 December 2026. | `scripts/audit-pi-sessions.py` reproduces Section 1 on all three machines: 431 sessions, 38 drift questions in 14 sessions, 18 in December. `scripts/compare-plan-adherence.py` is on Harness main; the 20 December 09:54 UTC interim snapshot against the stored baseline shows prompts 2821→2841 (+20; RedMachine +7, gbig03 +8, ghome +5) and no change in the other counters. |

Gates: Harness `npm run check` (394 test files), lint and typecheck pass. Fleet `tsc`, 421 unit tests and 56 end-to-end tests pass.

Where the work is:

- Harness: merged to `main` as `ba3922f`. Branch `feat/plan-focus`, commits `390bbff`, `350d891` and `c59cbc4` on `a6b7305`, worktree `GatPi-Fleet/.worktrees/focus-harness`. Reference: `docs/plan-focus.md`.
- Fleet: merged to `main` as `e70590a`. Branch `feat/plan-focus`, commit `38523c7` on `d61d926`, worktree `GatPi-Fleet/.worktrees/focus-fleet`.

December baseline as the audit script counts it (to the 18th, all three machines): 18 drift questions in 2,118 prompts; 110 paperwork prompts, 66 of them without a tool call; longest paperwork run 8; deepest roadmap nesting 7. Section 5 quoted 9 for the longest run, which was read by hand, and 13 for nesting, which is the all-time maximum and was reached in October.

Rollout (18 December 2026). Targets: Harness `ba3922f`, Fleet `e70590a`, Pi runtime `dc005b0`, AGENTS.md `69c0e035`.

| Machine | Harness | pi-dash bridge | State |
|---|---|---|---|
| OrangeLightning | `main`, loaded from `~/GatPi-Harness` | loaded from `~/GatPi-Fleet` | Live for new sessions. |
| ghome | `scripts/update-fleet.sh`, 40 checks pass | `pi-dash-host update`, relay online | Done. Running sessions were not restarted. |
| gbig00–gbig04, sparky1, sparky2 | `scripts/update-fleet.sh`, 40 checks pass on each | `pi-dash-host update`, relay online | Done. The two sessions running on gbig03 are still running. |
| doofusrick | `scripts/update-fleet.sh`, 40 checks pass, run after the others had passed | `pi-dash-host update`, relay online | Done. |
| RedMachine | Detached checkout fast-forwarded by hand `ba3922f` → `9c794d5`. | Updated in place | The Fleet payload was updated to `fc693c0` on 19 December while preserving the active Play2Train screen socket. |
| sparky0 | Its `main` carried one unpushed commit (`c7bf506`, a changelog entry of 13 December), so it could not be fast-forwarded. That commit was merged into `main` (`2aa5cc3`) and pushed; `scripts/update-fleet.sh --hosts sparky0` then passed its 40 checks. | `pi-dash-host update`, relay online | Done. sparky0 and OrangeLightning are at `2aa5cc3`, which differs from `ba3922f` only by that changelog entry; the other machines take it with their next update. |
| gbig05, gbrain | Skipped | Skipped | Unreachable on 18 December (no route to host; connection refused). Left out by decision; it is not known whether either carries a fleet install. |

The script also updated the Pi runtime from `823b7be` to `dc005b0` and replaced `~/.pi/agent/AGENTS.md` on every machine it updated, with its usual backup. The `~/GatPi-Fleet` checkout was fast-forwarded to `e70590a` on each machine that has one (RedMachine has none); sessions do not load the bridge from it but from the copy `pi-dash-host` installs in `~/.local/share/pi-dash`. Not touched: `mattLinuxNew`, which is another person's account. `shmeaServers` is ghome.

Rollout completion (19 December 2026). The follow-up fleet run `rollout-5-1-3-20261220` finished at `2026-12-19T20:23:26Z` with 11/11 hosts PASS and 40 checks each: Harness `9c794d5`, Fleet `fc693c0`, AGENTS.md `69c0e035` (evidence `/home/robert/GatPi-Harness/.pi/fleet-update-rollout-5-1-3-20261220`). RedMachine's Harness was fast-forwarded to `9c794d5` and its installed Fleet payload was updated to `fc693c0` in place, preserving the running Play2Train session and screen socket. The two-week measurement clock starts at `2026-12-19T20:40:00Z`; the December baseline was captured at `2026-12-19T20:50:13Z` in `/home/robert/GatPi-Harness/.pi/session-audit/plan-focus-baseline-2026-12.json`.

Interim measurement (20 December 2026, `2026-12-20T09:54:41Z`–`2026-12-20T09:55:49Z`). `scripts/compare-plan-adherence.py --baseline .pi/session-audit/plan-focus-baseline-2026-12.json --month 2026-12` ran on Harness `main` across all 13 baseline hosts and completed cleanly, verifying the measurement pipeline ahead of the due date. Combined December counters: prompts 2821→2841 (+20; RedMachine +7, gbig03 +8, ghome +5); drift questions 19→19; drift question sessions 5→5; paperwork prompts 126→126 (68 without tools); longest paperwork run 8→8; roadmap sessions 62→62 (nested≥4 3→3); deepest roadmap nesting 7→7. This is an interim snapshot only; the comparison remains open until `2027-01-02T20:40:00Z`.

Remaining:

1. After `2027-01-02T20:40:00Z`, rerun `scripts/compare-plan-adherence.py` against the stored December baseline and compare `planAdherence.byMonth` with Section 1.
