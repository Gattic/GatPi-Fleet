import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import type { Component, OverlayOptions, TUI, TuiMouseEvent } from "@earendil-works/pi-tui";
import { sessionDirName } from "../src/manager/actions/sessions.ts";
import type { GitOperationResult, GitService, GitSummary } from "../src/manager/actions/git.ts";
import { UncertainCommandError } from "../src/manager/collectors/bridges.ts";
import { GpuMonitor } from "../src/manager/collectors/gpu.ts";
import type { MachineInfo } from "../src/manager/collectors/machine.ts";
import { ContextWindows } from "../src/manager/context/windows.ts";
import { HermesAdvisor, type HermesAdvisorClient, type HermesFeedbackEvent, type HermesSnapshot } from "../src/dashboard/hermes/advisor.ts";
import { QuotaMonitor } from "../src/manager/collectors/quota.ts";
import { WorkMonitor } from "../src/manager/jobs/monitor.ts";
import { changeMemory } from "../src/manager/memory/change.ts";
import { MemoryMonitor } from "../src/manager/memory/monitor.ts";
import { ResponseIndex } from "../src/manager/memory/responses.ts";
import { SessionMemory } from "./fixtures/memory-service.ts";
import { Series } from "../src/manager/model/series.ts";
import { type SessionRow, Store } from "../src/manager/model/store.ts";
import type { Network } from "../src/manager/network.ts";
import { RemoteHost } from "../src/manager/remote/host.ts";
import type { RelayOp, RelayOps } from "../src/relay/protocol.ts";
import { ManagerRuntime } from "../src/manager/runtime.ts";
import type { InterruptedSession } from "../src/manager/recovery.ts";
import { Sessions } from "../src/server/sessions.ts";
import { App } from "../src/dashboard/ui/app.ts";
import { Help } from "../src/dashboard/ui/overlays.ts";
import { COMMIT_REVIEW_PROMPT } from "../src/manager/actions/git.ts";
import { roadmapFixture } from "../scripts/roadmap-fixture.ts";
import { swarmFixture, swarmRunFixture, swarmServiceFixture } from "../scripts/swarm-fixture.ts";
import { UsageIndex } from "../src/manager/usage/usage-index.ts";
import { type Command, emptyUsage, type SessionState } from "../src/protocol/index.ts";
import { posixTest } from "./platform.ts";

const test = posixTest("the fake hermes is a shell script run with chmod");

const strip = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "");

async function eventually(assertion: () => void, timeoutMs = 1000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	let last: unknown;
	while (Date.now() < deadline) {
		try {
			assertion();
			return;
		} catch (error) {
			last = error;
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
	}
	if (last) throw last;
}

function readLedger(path: string): HermesFeedbackEvent[] {
	return readFileSync(path, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as HermesFeedbackEvent);
}

/** App with a terminal-free TUI stand-in: keys go to the top overlay, like pi-tui's overlay focus. */
function cleanGitSummary(overrides: Partial<GitSummary> = {}): GitSummary {
	return { cwd: "/home/user/dev/proj", root: "/home/user/dev/proj", branch: "main", upstream: "origin/main", ahead: 0, behind: 0, staged: 0, unstaged: 0, untracked: 0, conflicted: 0, remotes: ["origin"], ...overrides };
}

function gitStub(summary: GitSummary = cleanGitSummary()) {
	const calls: string[] = [];
	const ok = async (): Promise<GitOperationResult> => ({ stdout: "", stderr: "" });
	const service: GitService = {
		getSummary: async () => summary,
		listBranches: async () => [
			{ name: "main", current: summary.branch === "main", upstream: "origin/main" },
			{ name: "feature", current: summary.branch === "feature", upstream: "origin/feature" },
		],
		status: async () => "On branch main\nChanges not staged for commit:\n\tmodified:   README.md\n",
		pull: async () => {
			calls.push("pull");
			return ok();
		},
		push: async () => {
			calls.push("push");
			return ok();
		},
		pushSetUpstream: async (_cwd, remote) => {
			calls.push(`push-upstream:${remote}`);
			return ok();
		},
		switchBranch: async (_cwd, branch) => {
			calls.push(`switch:${branch}`);
			return ok();
		},
	};
	return { service, calls };
}

const LOCAL_MACHINE: MachineInfo = { os: "Fedora Linux 44 (Workstation Edition)", kernel: "Linux 7.3.6-200.fc44.x86_64", arch: "x86_64", cpu: "Intel(R) Core(TM) i7-10510U CPU @ 1.80GHz", bootedAt: Date.now() - 37 * 3_600_000 };

function harness(sessionRoot: string, advisor?: HermesAdvisorClient, git: GitService = gitStub().service, remotes = new Map<string, RemoteHost>(), runtimeDir = "/nonexistent") {
	const overlays: Component[] = [];
	const placed = new Map<Component, OverlayOptions>();
	const tui = {
		terminal: { rows: 40, columns: 120 },
		showOverlay: (component: Component, options: OverlayOptions) => {
			overlays.push(component);
			placed.set(component, options);
			return {
				hide: () => {
					const index = overlays.indexOf(component);
					if (index >= 0) overlays.splice(index, 1);
				},
			};
		},
		setFocus: () => {},
		requestRender: () => {},
	} as unknown as TUI;
	const sent: Command[] = [];
	let sendError: Error | undefined;
	const network = { remotes, remote: (host: string) => remotes.get(host), isConnected: () => true, send: async (_row: SessionRow, command: Command) => {
		if (sendError) throw sendError;
		sent.push(command);
	} } as unknown as Network;
	const store = new Store(() => {});
	const feedback: HermesFeedbackEvent[] = [];
	const advisorService = advisor ?? {
		review: async (snapshot: HermesSnapshot) => ({ generatedAt: Date.now(), snapshotAt: snapshot.generatedAt, source: "local" as const, cards: [], feedbackSummary: [] }),
		recordFeedback: async (event: HermesFeedbackEvent) => void feedback.push(event),
	};
	let quits = 0;
	const interrupted: InterruptedSession[] = [];
	const resumed: InterruptedSession[] = [];
	const dismissed: InterruptedSession[] = [];
	const restarted: SessionRow[] = [];
	let recoveryError: Error | undefined;
	let restartError: Error | undefined;
	const app = new App({
		tui,
		store,
		network,
		usage: new UsageIndex({ sessionRoot, cachePath: "", retentionMs: 0, onUpdate: () => {} }),
		windows: new ContextWindows(),
		quota: new QuotaMonitor("/nonexistent", "/nonexistent"),
		gpu: new GpuMonitor(),
		machine: LOCAL_MACHINE,
		work: new WorkMonitor({ store, remotes }),
		memories: new MemoryMonitor(remotes, new ResponseIndex({ sessionRoot })),
		// As the runtime changes them: through the memory service of each session open in the project, for which a harness stand-in answers.
		changeMemory: (target, change) => changeMemory(target.cwd, change, Date.now(), store.ordered(), async (_row, command) => {
			if (command.kind !== "memory") throw new Error(`unexpected ${command.kind}`);
			new SessionMemory(target.cwd).apply(command.change);
		}),
		advisor: advisorService,
		git,
		dismiss: async (row) => { store.dismiss(row.key); },
		restart: async (row) => {
			if (restartError) throw restartError;
			restarted.push(row);
		},
		interruptedSessions: () => interrupted,
		resumeInterrupted: async (entry) => {
			if (recoveryError) throw recoveryError;
			resumed.push(entry);
			return "pi-recovered";
		},
		dismissInterrupted: async (entry) => {
			dismissed.push(entry);
			interrupted.splice(interrupted.indexOf(entry), 1);
		},
		sessionRoot,
		runtimeDir,
		quit: () => quits++,
	});
	return {
		app,
		store,
		interrupted, resumed, dismissed,
		failRecovery: (error: Error) => { recoveryError = error; },
		restarted,
		failRestart: (error: Error) => { restartError = error; },
		failSend: (error: Error | undefined) => { sendError = error; },
		sent,
		quits: () => quits,
		feedback,
		press: (...keys: string[]) => {
			for (const key of keys) {
				const target = overlays.at(-1) ?? app;
				assert.ok(target.handleInput, "focused component takes input");
				target.handleInput(key);
			}
		},
		dialog: () => (overlays.length ? strip(overlays.at(-1)!.render(80).join("\n")) : undefined),
		/** Where and how wide the app asked for the top overlay. */
		placed: () => placed.get(overlays.at(-1)!),
	};
}

const interruptedSession: InterruptedSession = {
	version: 1, pid: 42, instanceId: "crashed-run", processIdentity: "boot:123", sessionId: "saved-id",
	sessionFile: "/custom/saved.jsonl", cwd: "/projects/work", name: "Recover this work", startedAt: 100,
};

test("interrupted sessions are suggested even with no live rows; resume is explicit and failure keeps the suggestion", async () => {
	const ui = harness("/nonexistent");
	ui.interrupted.push({ ...interruptedSession });
	assert.match(strip(ui.app.render(120).join("\n")), /1 interrupted session.*e to review/);
	ui.press("e");
	assert.match(ui.dialog() ?? "", /Recover this work.*saved-id/);
	ui.press("\r", "\r");
	assert.match(ui.dialog() ?? "", /pi --session \/custom\/saved.jsonl/);
	assert.deepEqual(ui.resumed, [], "opening the suggestion does not launch");
	ui.press("n");
	assert.deepEqual(ui.resumed, []);
	ui.failRecovery(new Error("saved file missing"));
	ui.press("e", "\r", "\r", "y");
	await eventually(() => assert.match(strip(ui.app.render(120).join("\n")), /recovery failed: saved file missing/));
	assert.equal(ui.interrupted.length, 1);
});

test("interrupted resume targets its exact record and replaces the exited slot after confirmation", async () => {
	const ui = harness("/nonexistent");
	const entry = { ...interruptedSession, host: "box" };
	ui.interrupted.push(entry);
	const state: SessionState = { ...entry, phase: "idle", phaseSince: 1, lastEventAt: 1, usage: { direct: emptyUsage(), indirect: emptyUsage() }, usageMinutes: [], tools: [], timeline: [], models: [], asks: [], prompts: [], slashCommands: [] };
	ui.store.setState(entry.pid, state, "box");
	ui.store.disconnect(entry.pid, false, "box");
	ui.press("r");
	assert.match(ui.dialog() ?? "", /box:\/projects\/work/);
	ui.press("y");
	await eventually(() => assert.deepEqual(ui.resumed, [entry]));
	await new Promise((resolve) => setImmediate(resolve));
	ui.store.setState(43, { ...state, pid: 43, instanceId: "new-run", sty: "100.pi-recovered" }, "box");
	assert.equal(ui.store.bySlot(1)?.pid, 43);
	assert.equal(ui.store.rows.has("box:42"), false);
});

test("recovery actions reject newly live ownership and dismissal leaves saved conversations alone", async () => {
	const ui = harness("/nonexistent");
	ui.interrupted.push({ ...interruptedSession });
	ui.press("e", "\r", "\r");
	ui.store.setState(43, { ...interruptedSession, pid: 43, instanceId: "new-run", phase: "idle", phaseSince: 1, lastEventAt: 1, usage: { direct: emptyUsage(), indirect: emptyUsage() }, usageMinutes: [], tools: [], timeline: [], models: [], asks: [], prompts: [], slashCommands: [] });
	ui.press("y");
	assert.deepEqual(ui.resumed, []);
	assert.match(strip(ui.app.render(120).join("\n")), /already open/);
	ui.press("e", "\r", "\x1b[B", "\r", "y");
	await eventually(() => assert.equal(ui.dismissed.length, 1));
	assert.equal(ui.interrupted.length, 0);
});

test("quit asks first while a close-and-restart is waiting for its session to exit", () => {
	const ui = harness("/nonexistent");
	const now = Date.now();
	ui.store.setState(101, { pid: 101, cwd: "/home/user/dev/proj", sessionId: "s", instanceId: "instance", phase: "working", phaseSince: now, lastEventAt: now, usage: { direct: emptyUsage(), indirect: emptyUsage() }, usageMinutes: [], tools: [], timeline: [], models: [], asks: [], prompts: [], slashCommands: [] });

	ui.press("C");
	assert.match(ui.dialog() ?? "", /Close and start a fresh session/);
	ui.press("y");
	assert.deepEqual(ui.sent, [{ kind: "shutdown" }]);

	ui.press("q");
	assert.match(ui.dialog() ?? "", /Close-and-restart is still pending for proj.*Quit anyway\?/s);
	ui.press("n");
	assert.equal(ui.dialog(), undefined);
	assert.equal(ui.quits(), 0);

	ui.press("\x03", "y"); // Ctrl-c takes the same path as q
	assert.equal(ui.quits(), 1);
});

test("the roadmap page shows the selected remote session's tree, follows updates and labels a disconnect", () => {
	const ui = harness("/nonexistent");
	const state: SessionState = { pid: 101, cwd: "/work", sessionId: "s", instanceId: "instance", phase: "idle", phaseSince: 1, lastEventAt: 1, usage: { direct: emptyUsage(), indirect: emptyUsage() }, usageMinutes: [], tools: [], timeline: [], models: [], asks: [], prompts: [], slashCommands: [], plan: roadmapFixture() };
	ui.store.setState(101, state, "box");
	const page = () => strip(ui.app.render(120).join("\n"));
	ui.press("o");
	assert.equal(ui.dialog(), undefined, "the roadmap is a page, not a dialog");
	assert.match(page(), /ROADMAP +1 work@box · live/);
	assert.match(page(), /⚠ 1\.1\.2 +Phone viewer blocked/);
	assert.match(page(), /↳ Waiting for dependency/);
	ui.store.setState(101, { ...state, plan: { ...state.plan!, lifecycle: "shelved" } }, "box");
	assert.match(page(), /lifecycle: shelved/);
	ui.store.disconnect(101, true, "box");
	assert.match(page(), /ROADMAP +1 work@box · last known · session disconnected or exited/, "freshness stays in the page's first line");
	// The page shows the session selected: a reloaded one is that session, with its roadmap from its current item.
	ui.store.setState(101, { ...state, instanceId: "replacement" }, "box");
	assert.match(page(), /ROADMAP +1 work@box · live/);
	ui.press("\x1b");
	assert.match(page(), /^ *pi-dash +sessions/);
	assert.doesNotMatch(page(), /ROADMAP +1 work@box/);
	assert.deepEqual(ui.sent, [], "viewing sends no commands or model prompts");
	ui.press("\r", "o");
	assert.match(page(), /Phone viewer/, "the roadmap is reachable from detail as well as from the sessions");
	ui.press("o");
	assert.doesNotMatch(page(), /ROADMAP +1 work@box/, "its key leaves it again");
});

test("the roadmap page folds, filters and jumps, and follows the selected session", () => {
	const ui = harness("/nonexistent");
	const state: SessionState = { pid: 101, cwd: "/work", sessionId: "s", instanceId: "instance", phase: "idle", phaseSince: 1, lastEventAt: 1, usage: { direct: emptyUsage(), indirect: emptyUsage() }, usageMinutes: [], tools: [], timeline: [], models: [], asks: [], prompts: [], slashCommands: [], plan: roadmapFixture() };
	ui.store.setState(101, state);
	ui.store.setState(102, { ...state, pid: 102, cwd: "/other", sessionId: "t", plan: undefined });
	const page = () => strip(ui.app.render(120).join("\n"));
	ui.press("o");
	assert.match(page(), /^▌ ▶ 1 +Build/m, "the cursor starts on the current item");
	ui.press("\x1b[D");
	assert.match(page(), /^▌ ▶ 1 +Build ·+ 1\/2 ▸$/m, "← folds the branch under the cursor");
	assert.doesNotMatch(page(), /Phone viewer/);
	ui.press("b");
	assert.match(page(), /^▌ │ │ ⚠ 1\.1\.2 +Phone viewer blocked/m, "b goes to the blocked item and unfolds the way to it");
	ui.press("f");
	assert.match(page(), /Phone viewer/);
	assert.doesNotMatch(page(), /Terminal viewer/, "the open filter hides what is finished");
	ui.press("f");
	assert.doesNotMatch(page(), /2 +Release/, "the blocked filter keeps blocked items and the way to them");
	ui.press("f", ".");
	assert.match(page(), /^▌ ▶ 1 +Build/m, ". returns to the current item");
	assert.match(page(), /Terminal viewer/);
	ui.press("2");
	assert.match(page(), /No roadmap published for other/, "a digit shows another session's roadmap");
	ui.press("1");
	assert.match(page(), /ROADMAP +1 work · live/);
	assert.deepEqual(ui.sent, []);
});

test("the roadmap page handles no selection, unpublished plans and plan clearing", () => {
	const ui = harness("/nonexistent");
	const page = () => strip(ui.app.render(120).join("\n"));
	ui.press("o");
	assert.match(page(), /No session selected/);
	const state: SessionState = { pid: 101, cwd: "/work", sessionId: "s", instanceId: "instance", phase: "idle", phaseSince: 1, lastEventAt: 1, usage: { direct: emptyUsage(), indirect: emptyUsage() }, usageMinutes: [], tools: [], timeline: [], models: [], asks: [], prompts: [], slashCommands: [] };
	ui.store.setState(101, state);
	assert.match(page(), /No roadmap published for work/);
	ui.store.setState(101, { ...state, plan: roadmapFixture() });
	assert.match(page(), /Phone viewer/);
	ui.store.setState(101, state);
	assert.match(page(), /No roadmap published/);
	ui.press("\x1b");
	assert.match(page(), /No pi sessions running|SESSION +STATE/);
	assert.equal(ui.dialog(), undefined);
	assert.deepEqual(ui.sent, []);
});

test("the swarm page shows the projection, moves between runs, labels stale/disabled states and sends confirmed control", async () => {
	const ui = harness("/nonexistent");
	const base: SessionState = { pid: 101, cwd: "/work", sessionId: "s", instanceId: "instance", phase: "idle", phaseSince: 1, lastEventAt: 1, usage: { direct: emptyUsage(), indirect: emptyUsage() }, usageMinutes: [], tools: [], timeline: [], models: [], asks: [], prompts: [], slashCommands: [] };
	const page = () => strip(ui.app.render(120).join("\n"));
	ui.press("w");
	assert.match(page(), /No session selected/);
	ui.store.setState(101, base);
	assert.match(page(), /No swarm runs published for work/, "a bridge without a swarm publisher publishes no runs");
	const live = swarmFixture({ updatedAt: new Date().toISOString(), runs: [swarmRunFixture({ runId: "swarm_a" }), swarmRunFixture({ runId: "swarm_b", title: "Second swarm run", updatedAt: new Date().toISOString() })] });
	const sessions = ui.store.ordered().length;
	ui.store.setState(101, { ...base, swarm: live });
	assert.equal(ui.store.ordered().length, sessions, "swarm runs and attempts are not sessions");
	assert.match(page(), /SWARM +1 work 0s ago/, "the header names the session and snapshot age");
	assert.match(page(), /live · 2 runs · operator control/, "the page is live while snapshots arrive");
	assert.match(page(), /swarm_a/);
	assert.match(page(), /@lead researcher active attempts=1/);
	assert.match(page(), /task_plan r1 settled owner=@lead artifact=artifact_plan verify=passed/, "a settled task shows its registered artifact and verification");
	assert.match(page(), /board \(bodies withheld\)/);
	assert.match(page(), /#40 @lead → @worker \[progress_summary\] task_plan 120 chars/);
	ui.press("j");
	assert.match(page(), /Second swarm run/, "↓ shows the next run's detail");
	ui.press("x");
	assert.match(ui.dialog() ?? "", /Cancel swarm run\?[\s\S]*swarm_b/, "cancel confirms the exact run");
	ui.press("y");
	await eventually(() => assert.equal(ui.sent.at(-1)?.kind, "swarm"));
	assert.deepEqual(ui.sent.at(-1), { kind: "swarm", commandId: (ui.sent.at(-1) as { commandId: string }).commandId, operation: "cancel", runId: "swarm_b", expectedSeq: 42, expectedState: "running", confirmation: "swarm_b" });
	ui.press("m");
	ui.press("\r");
	ui.press("focus on the review");
	ui.press("\r");
	await eventually(() => assert.equal(ui.sent.at(-1)?.kind, "swarm"));
	assert.equal((ui.sent.at(-1) as { operation: string }).operation, "message");
	assert.equal((ui.sent.at(-1) as { recipient: string }).recipient, "lead");
	ui.store.setState(101, { ...base, swarm: swarmFixture({ updatedAt: "2026-10-22T12:00:00.000Z" }) });
	assert.match(page(), /last known · .* ago/, "an old snapshot keeps its values but is labelled stale");
	ui.store.setState(101, { ...base, swarm: swarmFixture({ service: { ...swarmServiceFixture(), enabled: false } }) });
	assert.match(page(), /Swarm runtime is disabled in this session/);
	ui.store.setState(101, { ...base, swarm: swarmFixture({ runs: [] }) });
	assert.match(page(), /No swarm runs yet/);
	ui.store.setState(101, base);
	assert.match(page(), /No swarm runs published for work/);
	ui.press("\x1b");
	assert.match(page(), /No pi sessions running|SESSION +STATE/);
	assert.deepEqual(ui.sent.filter((command) => command.kind !== "swarm"), [], "viewing the swarm page sends no commands or model prompts");
});

test("J opens the jobs page from sessions, its cursor moves through background work and Esc returns", () => {
	const ui = harness("/nonexistent");
	ui.store.setState(101, session({ phase: "working" }));
	const row = ui.store.rows.get("101");
	assert.ok(row);
	const now = Date.now();
	row.resources = {
		directCpu: 0, indirectCpu: 0, directMem: 0, indirectMem: 0, directGpuMem: 0, indirectGpuMem: 0,
		consumers: [], childProcesses: 0,
		background: Array.from({ length: 40 }, (_, index) => ({ kind: "job" as const, label: `job-${index}`, detail: `run ${index}`, startedAt: now - index * 60_000, cpu: 0, rss: 1e6 })),
	};
	const page = () => strip(ui.app.render(120).join("\n"));
	ui.press("J");
	assert.match(page(), /Background work +40 jobs running/);
	assert.match(page(), /1–19 of 40/);
	assert.match(page(), /^▌⠋ 1 proj +job +job-0 .* run 0/m);
	ui.press("j");
	assert.match(page(), /^▌⠋ 1 proj +job +job-1 /m, "j moves the cursor");
	assert.match(page(), /── job-1 · running 1m00s/, "and the lower part describes the job under it");
	ui.press("\x1b[6~");
	assert.match(page(), /2–20 of 40/, "PgDn moves it a page, and the list follows");
	assert.match(page(), /^▌⠋ 1 proj +job +job-19 /m);
	ui.press("k");
	assert.match(page(), /^▌⠋ 1 proj +job +job-18 /m);
	ui.press("f");
	assert.match(page(), /^▌⠋ 1 proj +job +job-18 /m, "running work is in every filter but the failed one");
	ui.press("f", "f");
	assert.match(page(), /No failed work/);
	ui.press("\x1b");
	assert.doesNotMatch(page(), /Background work/);
	assert.match(strip(ui.app.render(120)[0]), /sessions/);
});

test("on the jobs page a digit picks a session and its first job, and session commands do not apply", () => {
	const ui = harness("/nonexistent");
	ui.store.setState(101, session({ cwd: "/home/user/dev/alpha", phase: "working" }));
	ui.store.setState(102, session({ pid: 102, cwd: "/home/user/dev/bravo", phase: "working" }));
	const work = (label: string) => ({
		directCpu: 0, indirectCpu: 0, directMem: 0, indirectMem: 0, directGpuMem: 0, indirectGpuMem: 0,
		consumers: [], childProcesses: 0,
		background: [{ kind: "job" as const, label, detail: "npm test", startedAt: Date.now(), cpu: 0.2, rss: 1e7 }],
	});
	ui.store.rows.get("101")!.resources = work("alpha-build");
	ui.store.rows.get("102")!.resources = work("bravo-build");
	const page = () => strip(ui.app.render(120).join("\n"));
	ui.press("J");
	assert.match(page(), /^▌⠋ 1 alpha +job +alpha-build/m);
	ui.press("2");
	assert.match(page(), /^▌⠋ 2 bravo +job +bravo-build/m, "the cursor goes to the picked session's work");
	ui.press("x", "c", "p");
	assert.equal(ui.dialog(), undefined, "abort, close and prompt belong to the pages that show a session");
	ui.press("\x1b[C");
	assert.match(page(), /^ 2 bravo +⠋/m, "→ opens the detail of the session the job belongs to");
	ui.press("\x1b");
	const lines = page().split("\n");
	assert.match(lines.find((line) => line.includes(" bravo ")) ?? "", /^▌2 bravo/, "and that session stays selected");
});

test("the context view opens with K, cycles scope with f, opens detail and returns", () => {
	const ui = harness("/nonexistent");
	ui.store.setState(101, session({ phase: "idle", context: { tokens: 166_000, window: 200_000, percent: 83, breakdown: {
		parts: { system: 12_000, tools: 14_000, injected: 30_000, user: 6_000, assistant: 16_000, toolResults: 68_000, summary: 2_000 },
		unattributed: 18_000,
		totalBasis: "measured",
		imageTokens: 0,
		counts: { user: 1, assistant: 2, toolResults: 3, injected: 0, imageBlocks: 0 },
		compactAt: 183_616,
		history: [166_000],
		at: Date.now(),
	} } }));
	ui.press("K");
	assert.match(strip(ui.app.render(120).join("\n")), /CONTEXT +open 1/);
	assert.match(strip(ui.app.render(120).join("\n")), /CUMULATIVE/);
	assert.match(strip(ui.app.render(120).join("\n")), /^▌ proj .* 166k +200k +83%/m, "the cursor is on the selected session");
	assert.match(strip(ui.app.render(120).join("\n")), /COMPOSITION est\./, "and the lower part looks closer at it");
	ui.press("f");
	assert.match(strip(ui.app.render(120).join("\n")), /open 1 \+ ended today 0/);
	ui.press("f");
	assert.match(strip(ui.app.render(120).join("\n")), /retained 30 days/);
	ui.press("f");
	assert.match(strip(ui.app.render(120).join("\n")), /CONTEXT +open 1/);
	ui.press("a");
	assert.match(strip(ui.app.render(120).at(-1) ?? ""), /proj is not running inside screen/, "a is attach here, as on every page that shows a session");
	ui.press("\r");
	assert.match(strip(ui.app.render(120).join("\n")), /SAID/);
	ui.press("\x1b");
	assert.match(strip(ui.app.render(120)[0]), /sessions/);
	ui.press("K");
	assert.match(strip(ui.app.render(120).join("\n")), /CONTEXT/);
	ui.press("\x1b");
	assert.match(strip(ui.app.render(120)[0]), /sessions/);
});

test("quit without pending work does not ask", () => {
	const ui = harness("/nonexistent");
	ui.press("q");
	assert.equal(ui.dialog(), undefined);
	assert.equal(ui.quits(), 1);
});

test("resume refuses unknown session-file ownership without an unsafe override", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-app-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const cwd = join(root, "proj");
	mkdirSync(cwd);
	const sessionDir = join(root, "sessions", sessionDirName(cwd));
	mkdirSync(sessionDir, { recursive: true });
	writeFileSync(join(sessionDir, "a.jsonl"), `${JSON.stringify({ type: "session", version: 3, id: "a", timestamp: new Date().toISOString(), cwd })}\n`);
	// A regression would try to launch screen; keep it off PATH so the test never starts pi.
	const path = process.env.PATH;
	process.env.PATH = "";
	t.after(() => {
		process.env.PATH = path;
	});

	const ui = harness(join(root, "sessions"));
	ui.store.applySample({ resources: new Map(), piProcesses: [{ pid: 202, startedAt: Date.now(), cwd }], host: { cpu: 0, cores: 1, memUsed: 0, memTotal: 1, load1: 0 } }, undefined, Date.now());

	ui.press("r");
	assert.match(ui.dialog() ?? "", /Resume in/);
	ui.press("\r");
	assert.equal(ui.dialog(), undefined);
	assert.match(strip(ui.app.render(120).at(-1) ?? ""), /session file ownership is unknown/);
	assert.doesNotMatch(strip(ui.app.render(120).at(-1) ?? ""), /started|launch failed/);
});

test("the phone's project list is the n picker's: open projects first, then most recently active", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-projects-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const agent = join(root, "agent");
	const path = (name: string) => join(root, name);
	const history = (name: string, minutesAgo: number) => {
		const dir = join(agent, "sessions", sessionDirName(path(name)));
		const file = join(dir, "a.jsonl");
		mkdirSync(path(name), { recursive: true });
		mkdirSync(dir, { recursive: true });
		writeFileSync(file, `${JSON.stringify({ type: "session", version: 3, id: name, timestamp: new Date().toISOString(), cwd: path(name) })}\n`);
		const at = (Date.now() - minutesAgo * 60_000) / 1000;
		utimesSync(file, at, at);
	};
	history("open-1", 60);
	history("open-2", 180);
	history("closed-1", 30);
	history("exited", 240);
	history("closed-2", 300);
	mkdirSync(path("open-new"));
	// The dashboard and the gateway are separate processes whose stores see sessions in different orders.
	const live = [[201, "open-2"], [202, "open-new"], [203, "open-1"], [204, "exited"]] as const;
	const ui = harness(join(agent, "sessions"));
	const runtime = new ManagerRuntime({ agent, runtimeDir: join(root, "run"), cacheDir: join(root, "cache") });
	t.after(() => runtime.close());
	for (const [store, order] of [[ui.store, live], [runtime.store, [...live].reverse()]] as const) {
		for (const [pid, name] of order) store.setState(pid, session({ pid, cwd: path(name), instanceId: `i${pid}` }));
		store.bye(204, "quit");
	}

	const lists = async (expected: string[]) => {
		ui.press("n");
		const picker = (ui.dialog() ?? "").split("\n").flatMap((line) => expected.filter((p) => line.includes(p)));
		ui.press("\x1b");
		assert.deepEqual(picker, expected, "dashboard n picker");
		assert.deepEqual((await new Sessions(runtime).projects()).projects.map((p) => p.path), expected, "gateway /api/v1/projects");
	};

	await lists(["open-1", "open-2", "open-new", "closed-1", "exited", "closed-2"].map(path));
	history("open-2", 10); // new activity in the other open project moves it ahead
	await lists(["open-2", "open-1", "open-new", "closed-1", "exited", "closed-2"].map(path));
});

function session(overrides: Partial<SessionState>): SessionState {
	const now = Date.now();
	return { pid: 101, cwd: "/home/user/dev/proj", sessionId: "s", instanceId: "instance", phase: "idle", phaseSince: now, lastEventAt: now, usage: { direct: emptyUsage(), indirect: emptyUsage() }, usageMinutes: [], tools: [], timeline: [], models: [], asks: [], prompts: [], slashCommands: [], ...overrides };
}

test("Hermes advisor shows action cards and confirms an ask action", async () => {
	const feedback: HermesFeedbackEvent[] = [];
	const advisor: HermesAdvisorClient = {
		review: async (snapshot) => ({
			generatedAt: Date.now(),
			snapshotAt: snapshot.generatedAt,
			source: "hermes",
			feedbackSummary: [],
			cards: [
				{
					id: "hermes_stalled",
					severity: "warning",
					title: "Ask about the blocker",
					body: "Hermes thinks the selected session should explain its blocker.",
					evidence: ["Session is waiting on the operator."],
					source: "hermes",
					targetSession: "101",
					targetLabel: "proj",
					action: { kind: "ask", session: "101", question: "What is blocking you?" },
				},
			],
		}),
		recordFeedback: async (event) => void feedback.push(event),
	};
	const ui = harness("/nonexistent", advisor);
	ui.store.setState(101, session({ lastSettledAt: Date.now() - 10_000 }));

	ui.press("H");
	await new Promise((resolve) => setImmediate(resolve));
	assert.match(ui.dialog() ?? "", /Hermes advisor[\s\S]*Ask about the blocker[\s\S]*ask session/);
	ui.press("\r");
	assert.match(ui.dialog() ?? "", /Ask proj: "What is blocking you\?"\?/);
	ui.press("y");
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(ui.sent, [{ kind: "ask", question: "What is blocking you?" }]);
	assert.deepEqual(feedback.map((event) => event.kind), ["shown", "accepted", "executed"]);
});

test("Hermes advisor TUI smoke covers refresh, dismiss, confirmed notify, ledger, and fallback", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-hermes-smoke-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const fakeHermes = join(root, "fake-hermes");
	writeFileSync(
		fakeHermes,
		`#!/usr/bin/env node
console.log(JSON.stringify({cards:[
  {id:"dismiss-me",severity:"info",title:"Dismiss this card",body:"A scripted card used by the smoke test.",evidence:["fake hermes"],action:{kind:"memory_proposal",text:"Ignore this scripted smoke card."}},
  {id:"notify",severity:"suggestion",title:"Smoke notify",body:"Confirming this card should only show a dashboard notification.",evidence:["fake hermes"],action:{kind:"notify",message:"Hermes smoke notification"}}
]}));
`,
	);
	chmodSync(fakeHermes, 0o755);

	const ledgerPath = join(root, "events.jsonl");
	const ui = harness("/nonexistent", new HermesAdvisor({ ledgerPath, command: fakeHermes, timeoutMs: 1000 }));
	ui.store.setState(101, session({ lastSettledAt: Date.now() - 10_000, suggestion: "Run the smoke check" }));

	ui.press("H");
	await eventually(() => assert.match(ui.dialog() ?? "", /Hermes advisor[\s\S]*Dismiss this card[\s\S]*Smoke notify/));
	ui.press("r");
	await eventually(() => assert.match(ui.dialog() ?? "", /Hermes[\s\S]*Dismiss this card[\s\S]*Smoke notify/));
	ui.press("d");
	assert.doesNotMatch(ui.dialog() ?? "", /Dismiss this card/);
	assert.match(ui.dialog() ?? "", /Smoke notify/);
	ui.press("\r");
	assert.match(ui.dialog() ?? "", /Show notification: "Hermes smoke notification"\?/);
	ui.press("y");
	await eventually(() => {
		const events = readLedger(ledgerPath);
		assert.equal(events.filter((event) => event.kind === "shown").length, 4);
		assert.ok(events.some((event) => event.kind === "dismissed" && event.cardTitle === "Dismiss this card"));
		assert.ok(events.some((event) => event.kind === "accepted" && event.actionKind === "notify"));
		assert.ok(events.some((event) => event.kind === "executed" && event.actionKind === "notify"));
	});
	assert.match(strip(ui.app.render(120).join("\n")), /Hermes smoke notification/);

	const fallbackLedger = join(root, "fallback-events.jsonl");
	const fallback = harness("/nonexistent", new HermesAdvisor({ ledgerPath: fallbackLedger, command: join(root, "missing-hermes"), timeoutMs: 1000 }));
	fallback.store.setState(101, session({ lastSettledAt: Date.now() - 10_000, suggestion: "Use the local fallback card" }));
	fallback.press("H");
	await eventually(() => {
		const dialog = fallback.dialog() ?? "";
		assert.match(dialog, /local rules/);
		assert.match(dialog, /has a next prompt ready/);
		assert.match(dialog, /ENOENT/);
	});
	await eventually(() => {
		const events = readLedger(fallbackLedger);
		assert.ok(events.some((event) => event.kind === "shown" && event.source === "local" && event.actionKind === "prompt"));
	});
});

test("Git menu confirms update/pull and send/push actions", async () => {
	const git = gitStub(cleanGitSummary({ ahead: 1 }));
	const ui = harness("/nonexistent", undefined, git.service);
	ui.store.setState(101, session({}));

	ui.press("g");
	await eventually(() => assert.match(ui.dialog() ?? "", /Git · proj[\s\S]*main → origin\/main[\s\S]*ahead 1[\s\S]*u update \(pull --ff-only\)[\s\S]*s send \(push\)/));
	ui.press("u");
	assert.match(ui.dialog() ?? "", /Run git pull --ff-only/);
	assert.deepEqual(git.calls, []);
	ui.press("y");
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(git.calls, ["pull"]);

	ui.press("g");
	await eventually(() => assert.match(ui.dialog() ?? "", /Git · proj/));
	ui.press("s");
	assert.match(ui.dialog() ?? "", /Run git push and publish main \(1 ahead\) to origin\/main\?/);
	ui.press("y");
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(git.calls, ["pull", "push"]);
});

test("Git push offers upstream creation when one remote is available", async () => {
	const git = gitStub(cleanGitSummary({ upstream: undefined }));
	const ui = harness("/nonexistent", undefined, git.service);
	ui.store.setState(101, session({}));

	ui.press("g");
	await eventually(() => assert.match(ui.dialog() ?? "", /push will offer to create upstream origin\/main/));
	ui.press("s");
	assert.match(ui.dialog() ?? "", /git push -u origin HEAD/);
	ui.press("y");
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(git.calls, ["push-upstream:origin"]);
});

test("Git blocks pull and push from detached HEAD", async () => {
	const git = gitStub(cleanGitSummary({ branch: undefined, headOid: "abcdef1234567890", upstream: undefined }));
	const ui = harness("/nonexistent", undefined, git.service);
	ui.store.setState(101, session({}));

	ui.press("g");
	await eventually(() => assert.match(ui.dialog() ?? "", /detached abcdef123456/));
	ui.press("u");
	assert.match(strip(ui.app.render(120).join("\n")), /Cannot pull from detached HEAD/);
	ui.press("s");
	assert.match(strip(ui.app.render(120).join("\n")), /Cannot push from detached HEAD/);
	assert.deepEqual(git.calls, []);
});

test("Git blocks pull and push when no upstream or remote is configured", async () => {
	const git = gitStub(cleanGitSummary({ upstream: undefined, remotes: [] }));
	const ui = harness("/nonexistent", undefined, git.service);
	ui.store.setState(101, session({}));

	ui.press("g");
	await eventually(() => assert.match(ui.dialog() ?? "", /main · no upstream/));
	ui.press("u");
	assert.match(strip(ui.app.render(120).join("\n")), /No upstream is configured; set one in git first/);
	ui.press("s");
	assert.match(strip(ui.app.render(120).join("\n")), /No upstream is configured; set one in git first/);
	assert.deepEqual(git.calls, []);
});

test("Git branch switching requires a clean tree and confirms the target branch", async () => {
	const dirty = gitStub(cleanGitSummary({ unstaged: 1 }));
	const blocked = harness("/nonexistent", undefined, dirty.service);
	blocked.store.setState(101, session({}));
	blocked.press("g");
	await eventually(() => assert.match(blocked.dialog() ?? "", /tree 1 changed/));
	blocked.press("b");
	assert.match(strip(blocked.app.render(120).join("\n")), /Working tree has changes; ask the agent to review, commit, or stash first/);
	assert.deepEqual(dirty.calls, []);

	const clean = gitStub(cleanGitSummary());
	const ui = harness("/nonexistent", undefined, clean.service);
	ui.store.setState(101, session({}));
	ui.press("g");
	await eventually(() => assert.match(ui.dialog() ?? "", /Git · proj/));
	ui.press("b");
	await eventually(() => assert.match(ui.dialog() ?? "", /Switch branch in/));
	ui.press("\x1b[B", "\r");
	assert.match(ui.dialog() ?? "", /Switch proj from main to feature\?/);
	ui.press("y");
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(clean.calls, ["switch:feature"]);
});

test("Git status and command failures are reported", async () => {
	const statusFailure = gitStub();
	statusFailure.service.getSummary = async () => {
		throw new Error("not a git repository");
	};
	const broken = harness("/nonexistent", undefined, statusFailure.service);
	broken.store.setState(101, session({}));
	broken.press("g");
	await eventually(() => assert.match(broken.dialog() ?? "", /not a git repository/));
	broken.press("c");
	assert.match(strip(broken.app.render(120).join("\n")), /Git status has not loaded yet/);
	assert.deepEqual(broken.sent, []);

	const commandFailure = gitStub();
	commandFailure.service.pull = async () => {
		commandFailure.calls.push("pull");
		throw new Error("network failed");
	};
	const ui = harness("/nonexistent", undefined, commandFailure.service);
	ui.store.setState(101, session({}));
	ui.press("g");
	await eventually(() => assert.match(ui.dialog() ?? "", /Git · proj/));
	ui.press("u");
	assert.match(ui.dialog() ?? "", /Run git pull --ff-only/);
	ui.press("y");
	await eventually(() => assert.match(strip(ui.app.render(120).join("\n")), /network failed/));
	assert.deepEqual(commandFailure.calls, ["pull"]);
});

test("Git status shortcut shows git's own status output; a failure is reported", async () => {
	const ui = harness("/nonexistent");
	ui.store.setState(101, session({}));
	ui.press("g");
	await eventually(() => assert.match(ui.dialog() ?? "", /v view status/));
	ui.press("v");
	await eventually(() => assert.match(ui.dialog() ?? "", /git status · proj[\s\S]*On branch main[\s\S]*Changes not staged for commit:[\s\S]* {3}modified: {3}README\.md/));
	assert.doesNotMatch(ui.dialog() ?? "", /\t/, "tabs are expanded");
	ui.press("\x1b");
	assert.equal(ui.dialog(), undefined);

	const failing = gitStub();
	failing.service.status = async () => {
		throw new Error("not a git repository");
	};
	const broken = harness("/nonexistent", undefined, failing.service);
	broken.store.setState(101, session({}));
	broken.press("g");
	await eventually(() => assert.match(broken.dialog() ?? "", /Git · proj/));
	broken.press("v");
	await eventually(() => assert.match(strip(broken.app.render(120).join("\n")), /not a git repository/));
	assert.match(broken.dialog() ?? "", /Git · proj/, "the Git menu stays open");
});

test("a slow git status or branch list does not replace what the user moved on to", async () => {
	for (const key of ["v", "b"]) {
		let finish: () => void = () => assert.fail(`${key} did not run git`);
		const slow = gitStub();
		slow.service.status = () =>
			new Promise((resolve) => {
				finish = () => resolve("On branch main\n");
			});
		slow.service.listBranches = () =>
			new Promise((resolve) => {
				finish = () => resolve([{ name: "feature", current: false }]);
			});
		const ui = harness("/nonexistent", undefined, slow.service);
		ui.store.setState(101, session({}));
		ui.press("g");
		// Branch switching needs the loaded summary (a clean tree) before it lists branches.
		await eventually(() => assert.match(ui.dialog() ?? "", /tree clean/));
		ui.press(key, "\x1b", "p", ..."half-typed");
		assert.match(ui.dialog() ?? "", /Prompt → 1 proj[\s\S]*half-typed/);

		finish();
		await new Promise((resolve) => setImmediate(resolve));
		assert.match(ui.dialog() ?? "", /Prompt → 1 proj[\s\S]*half-typed/, `${key}: the composer keeps the focus and its text`);
	}
});

test("Git commit shortcut opens the standard AI review prompt", async () => {
	const ui = harness("/nonexistent");
	ui.store.setState(101, session({}));

	ui.press("g");
	await eventually(() => assert.match(ui.dialog() ?? "", /Git · proj/));
	ui.press("c");
	assert.match(ui.dialog() ?? "", /Prompt → 1 proj[\s\S]*Review the current git changes/);
	ui.press("\r");
	assert.deepEqual(ui.sent.at(-1), { kind: "prompt", text: COMMIT_REVIEW_PROMPT, deliverAs: undefined });

	ui.store.setState(101, session({ phase: "working" }));
	ui.press("g");
	await eventually(() => assert.match(ui.dialog() ?? "", /Git · proj/));
	ui.press("c");
	assert.match(ui.dialog() ?? "", /delivers as follow-up/);
	ui.press("\r");
	assert.deepEqual(ui.sent.at(-1), { kind: "prompt", text: COMMIT_REVIEW_PROMPT, deliverAs: "followUp" });
});

test("the composer offers the suggested next prompt while idle; Tab takes it", () => {
	const ui = harness("/nonexistent");
	ui.store.setState(101, session({ suggestion: "Run the tests\nand report" }));
	ui.press("p");
	assert.match(ui.dialog() ?? "", /↳ Run the tests\s+│\n│ {4}and report/);
	assert.match(ui.dialog() ?? "", /Tab accept suggestion/);
	ui.press("\t");
	assert.doesNotMatch(ui.dialog() ?? "", /↳/, "the editor holds the suggestion now");
	ui.press("\r");
	assert.deepEqual(ui.sent, [{ kind: "prompt", text: "Run the tests\nand report", deliverAs: undefined }]);

	// While working, Tab keeps switching steer / follow-up.
	ui.store.setState(101, session({ phase: "working", suggestion: "Run the tests" }));
	ui.press("p");
	assert.doesNotMatch(ui.dialog() ?? "", /↳/);
	ui.press("\t");
	assert.match(ui.dialog() ?? "", /delivers as follow-up/);
});

test("the latest reply opens full screen with s or a click on SAID", () => {
	const ui = harness("/nonexistent");
	const said = `# Done\n\nAll **tests** pass.\n\n${Array.from({ length: 60 }, (_, index) => `- step ${index + 1}`).join("\n")}`;
	ui.store.setState(101, session({ lastSaid: said }));

	ui.press("s");
	assert.match(ui.dialog() ?? "", /said · proj[\s\S]*Done[\s\S]*All tests pass\./);
	assert.match(ui.dialog() ?? "", /1–38\/64/, "full height, with the position");
	ui.press("\x1b[6~");
	assert.match(ui.dialog() ?? "", /27–64\/64/, "PgDn pages, up to the end");
	ui.press("\x1b");
	assert.equal(ui.dialog(), undefined);

	ui.press("\r");
	const lines = ui.app.render(120).map(strip);
	const row = lines.findIndex((line) => /^ SAID /.test(line));
	assert.match(lines[row], /^ SAID +Done +· 61 more lines · s reads it$/, "the detail page has the reply's first line, without its Markdown");
	const mouse = (type: TuiMouseEvent["type"], y: number): TuiMouseEvent => ({ type, button: "left", x: 20, y, screenX: 20, screenY: y, width: 120, height: 40, shift: false, alt: false, ctrl: false });
	assert.equal(ui.app.handleMouse(mouse("click", 2)), undefined, "clicks elsewhere are not ours");
	assert.ok(ui.app.handleMouse(mouse("press", row))?.handled);
	ui.app.handleMouse(mouse("click", row));
	assert.match(ui.dialog() ?? "", /said · proj/);
});

test("the detail page's tools are a list: the cursor follows the newest run until it is moved, and a run shows its arguments and output", () => {
	const ui = harness("/nonexistent");
	const now = Date.now();
	const run = (index: number, result: string | undefined) => ({ id: `call-${index}`, name: "bash", detail: `step ${index}`, arguments: JSON.stringify({ command: `step ${index}` }), startedAt: now - (10 - index) * 1000, endedAt: result === undefined ? undefined : now - (10 - index) * 1000 + 500, result });
	const runs = [run(1, "first output"), run(2, Array.from({ length: 80 }, (_, line) => `line ${line + 1} of the second`).join("\n")), run(3, undefined)];
	ui.store.setState(101, session({ phase: "working", tools: runs }));
	const page = () => strip(ui.app.render(140).join("\n"));
	ui.press("\r");
	assert.match(page(), /TOOLS 3 · newest first · following/);
	assert.match(page(), /^▌ ⠋ bash step 3 /m, "the cursor is on the newest run");
	assert.match(page(), /"command": "step 3"[\s\S]*running for \d+s · no result yet/, "a running tool has its arguments and no result");

	ui.press("j");
	assert.match(page(), /^▌ ✔ bash step 2 /m, "j moves to an older run");
	assert.doesNotMatch(page(), /following/);
	assert.match(page(), /"command": "step 2"[\s\S]*RESULT[\s\S]*line 1 of the second/);
	ui.store.setState(101, session({ phase: "working", tools: [...runs.slice(0, 2), { ...runs[2], endedAt: now, result: "third output" }, run(4, undefined)] }));
	assert.match(page(), /^▌ ✔ bash step 2 /m, "a new run does not take the cursor from a run that was chosen");
	assert.match(page(), /TOOLS 4 /);

	ui.press("\x1b[6~");
	assert.doesNotMatch(page(), /line 1 of the second/, "PgDn scrolls the output");
	ui.press("\r");
	assert.match(page(), /· scrolling/, "⏎ gives the keys to the output pane");
	ui.press("\x1b[H");
	assert.match(page(), /line 1 of the second/, "Home returns to its top");
	ui.press("\r");
	assert.match(ui.dialog() ?? "", /bash · proj[\s\S]*ARGUMENTS[\s\S]*"command": "step 2"[\s\S]*RESULT[\s\S]*line 1 of the second/, "⏎ again opens the whole of it full screen");
	ui.press("\x1b");
	assert.equal(ui.dialog(), undefined);
	ui.press("\x1b");
	assert.doesNotMatch(page(), /· scrolling/, "Esc returns the keys to the list");
	assert.match(page(), /TOOLS 4 /, "and stays on the detail page");

	ui.press("f");
	assert.match(page(), /^▌ ⠋ bash step 4 /m, "f follows the newest run again");
	ui.press("G");
	assert.match(page(), /CPU cores · 30m/, "G swaps the trends for the charts");
	ui.press("G");
	assert.doesNotMatch(page(), /CPU cores · 30m/);
	assert.match(page(), /CPU 30m/);
	ui.press("\x1b");
	assert.match(strip(ui.app.render(140)[0]), /sessions/);
	assert.deepEqual(ui.sent, [], "inspecting sends nothing to the session");
});

test("a click on a tab opens it, a click on a session row selects it, and [ ] walk the tabs", () => {
	const ui = harness("/nonexistent");
	ui.store.setState(101, session({ cwd: "/home/user/dev/alpha" }));
	ui.store.setState(102, session({ pid: 102, cwd: "/home/user/dev/bravo" }));
	const title = () => strip(ui.app.render(140)[0]);
	const mouse = (type: TuiMouseEvent["type"], x: number, y: number): TuiMouseEvent => ({ type, button: "left", x, y, screenX: x, screenY: y, width: 140, height: 40, shift: false, alt: false, ctrl: false });
	const click = (x: number, y: number) => {
		assert.ok(ui.app.handleMouse(mouse("press", x, y))?.handled, "the press is claimed");
		ui.app.handleMouse(mouse("click", x, y));
	};
	click(title().indexOf("usage"), 0);
	assert.match(strip(ui.app.render(140).join("\n")), /COST BY SESSION/);
	click(title().indexOf("sessions"), 0);
	const lines = ui.app.render(140).map(strip);
	const bravo = lines.findIndex((line) => / 2 bravo /.test(line));
	assert.match(lines[bravo - 1], /^▌1 alpha/);
	click(10, bravo);
	assert.match(ui.app.render(140).map(strip)[bravo], /^▌2 bravo/, "a click on a row selects its session");
	assert.equal(ui.app.handleMouse(mouse("click", 139, 0)), undefined, "the clock is no tab");

	const active = () => ["sessions", "detail", "jobs", "usage", "context", "roadmap", "swarm", "memories"].find((tab) => new RegExp(`\\x1b\\[1m(\\x1b\\[[0-9;]*m)* ${tab}`).test(ui.app.render(140)[0]));
	const walked = [];
	for (let step = 0; step < 8; step++) {
		ui.press("]");
		walked.push(active());
	}
	assert.deepEqual(walked, ["detail", "jobs", "usage", "context", "roadmap", "swarm", "memories", "sessions"], "] goes to the next tab and wraps");
	ui.press("[");
	assert.equal(active(), "memories", "[ goes back");
});

test("the mouse works in every page's list: the wheel moves the cursor and a click takes it", () => {
	const ui = harness("/nonexistent");
	const now = Date.now();
	const tools = Array.from({ length: 6 }, (_, index) => ({ id: `t${index}`, name: "bash", detail: `step ${index}`, arguments: `{"command":"step ${index}"}`, result: `output ${index}`, startedAt: now - 60_000 + index * 1000, endedAt: now - 59_500 + index * 1000 }));
	ui.store.setState(101, session({ cwd: "/home/user/dev/alpha", tools, plan: roadmapFixture() }));
	ui.store.setState(102, session({ pid: 102, cwd: "/home/user/dev/bravo" }));
	const lines = () => ui.app.render(140).map(strip);
	const event = (type: TuiMouseEvent["type"], x: number, y: number, wheelDelta?: number): TuiMouseEvent => ({ type, button: type === "wheel" ? "none" : "left", x, y, screenX: x, screenY: y, width: 140, height: 40, shift: false, alt: false, ctrl: false, wheelDelta } as TuiMouseEvent);
	const wheel = (y: number, delta: number) => assert.ok(ui.app.handleMouse(event("wheel", 10, y, delta))?.handled, "the wheel is the page's");
	const click = (y: number) => {
		assert.ok(ui.app.handleMouse(event("press", 10, y))?.handled, "the press is claimed");
		ui.app.handleMouse(event("click", 10, y));
	};
	const cursor = () => lines().find((line) => line.startsWith("▌")) ?? "";
	const rowOf = (pattern: RegExp) => {
		const index = lines().findIndex((line) => pattern.test(line));
		assert.ok(index > 0, `${pattern} is on the page`);
		return index;
	};

	// Sessions: the wheel walks the table.
	assert.match(cursor(), /^▌1 alpha/);
	wheel(rowOf(/^▌1 alpha/), 1);
	assert.match(cursor(), /^▌2 bravo/);
	wheel(rowOf(/^▌2 bravo/), -1);
	assert.match(cursor(), /^▌1 alpha/);

	// Detail: the newest run is under the cursor; the wheel and a click move it, and its output follows.
	ui.press("\r");
	assert.match(cursor(), /^▌ ✔ bash +step 5/);
	wheel(rowOf(/^▌ ✔ bash +step 5/), 2);
	assert.match(cursor(), /^▌ ✔ bash +step 3/);
	click(rowOf(/^ {2}✔ bash +step 1/));
	assert.match(cursor(), /^▌ ✔ bash +step 1/);
	assert.match(lines().join("\n"), /│ output 1/);

	// Roadmap: the wheel moves the cursor, a click takes it, and a click on the row under it folds the branch.
	ui.press("o");
	const first = cursor();
	wheel(rowOf(/^▌/), 1);
	assert.notEqual(cursor(), first);
	click(rowOf(/^▌/) - 1);
	assert.equal(cursor(), first, "a click takes the cursor");
	assert.match(first, /^▌ ▶ 1 +Build/);
	assert.match(lines().join("\n"), /Phone viewer/);
	click(rowOf(/^▌/));
	assert.match(cursor(), /^▌ ▶ 1 +Build .* ▸/, "a click on the row under the cursor folds it");
	assert.doesNotMatch(lines().join("\n"), /Phone viewer/);

	// Context: one row per session.
	ui.press("K");
	assert.match(cursor(), /^▌ alpha/);
	wheel(rowOf(/^▌ alpha/), 1);
	assert.match(cursor(), /^▌ bravo/);
	click(rowOf(/^ {2}alpha/));
	assert.match(cursor(), /^▌ alpha/);
});

test("h opens the hosts table: every machine with its link, memory, GPU and sessions", () => {
	const idle = { onState() {}, onBye() {}, onDisconnect() {}, onIncompatible() {}, onUsage() {}, onLost() {} };
	const gib = 1024 ** 3;
	const gpu = new RemoteHost("gpubox", idle, ["true"]);
	gpu.status = { kind: "online", since: 1, hostname: "gpubox" };
	gpu.vitals = { host: { cpu: 0.14, cores: 32, memUsed: 115 * gib, memTotal: 123 * gib, load1: 4.5 }, gpu: { utilization: 0.62, memUsed: 98 * gib, memTotal: 123 * gib, names: ["NVIDIA GB10"] } };
	const down = new RemoteHost("downbox", idle, ["true"]);
	down.status = { kind: "offline", since: Date.now() - 3 * 3_600_000, error: "ssh: connect timed out" };
	const ui = harness("/nonexistent", undefined, undefined, new Map([["gpubox", gpu], ["downbox", down]]));
	ui.store.setState(101, session({ phase: "working", cwd: "/home/user/dev/train" }), "gpubox");
	ui.press("h");
	const table = ui.dialog() ?? "";
	assert.match(table, /Hosts/);
	assert.match(table, /HOST +LINK +CPU +MEMORY +GPU +SESSIONS/);
	assert.match(table, /● gpubox +online +14% +115\/123G +62% 98\/123G +⠿ 1 ◆ 0/);
	assert.match(table, /✖ downbox +offline 3h00m +ssh: connect timed out/, "an offline host says why");
	assert.match(table, /this machine/);
	ui.press("h");
	assert.equal(ui.dialog(), undefined, "h closes it again");
});

test("a click on a machine among the hosts opens its details under it; Esc or a click beside them closes them", () => {
	const idle = { onState() {}, onBye() {}, onDisconnect() {}, onIncompatible() {}, onUsage() {}, onLost() {} };
	const gib = 1024 ** 3;
	const hour = 3_600_000;
	const gpu = new RemoteHost("gpubox", idle, ["true"]);
	gpu.status = { kind: "online", since: Date.now() - 2 * hour, hostname: "gpubox.lan" };
	gpu.machine = { os: "Ubuntu 24.04.3 LTS", kernel: "Linux 6.11.0-1016-nvidia", arch: "aarch64", cpu: "", bootedAt: Date.now() - 12 * 24 * hour };
	gpu.vitals = { host: { cpu: 0.14, cores: 20, memUsed: 115 * gib, memTotal: 123 * gib, load1: 4.5 }, gpu: { utilization: 0.62, memUsed: 98 * gib, memTotal: 123 * gib, names: ["NVIDIA GB10"] } };
	const down = new RemoteHost("downbox", idle, ["true"]);
	down.status = { kind: "offline", since: Date.now() - 3 * hour, error: "ssh: connect to host downbox port 22: Connection timed out" };
	const ui = harness("/nonexistent", undefined, undefined, new Map([["gpubox", gpu], ["downbox", down]]));
	ui.store.host = { cpu: 0.34, cores: 8, memUsed: 8.3 * gib, memTotal: 15 * gib, load1: 2.7 };
	ui.store.setState(101, session({ phase: "working", cwd: "/home/user/dev/train" }), "gpubox");
	const local = hostname().split(".")[0];
	const mouse = (type: TuiMouseEvent["type"], x: number, y: number): TuiMouseEvent => ({ type, button: "left", x, y, screenX: x, screenY: y, width: 140, height: 40, shift: false, alt: false, ctrl: false });
	const click = (x: number, y: number) => {
		assert.ok(ui.app.handleMouse(mouse("press", x, y))?.handled, "the press is claimed");
		return ui.app.handleMouse(mouse("click", x, y));
	};
	/** Where a machine's cell starts among the hosts: its column and its line. */
	const cell = (name: string): [x: number, y: number] => {
		const drawn = new RegExp(`[●✖…] ${name}\\b`);
		const lines = ui.app.render(140).map(strip);
		const y = lines.findIndex((line) => drawn.test(line));
		return [lines[y].search(drawn), y];
	};

	const [x, y] = cell("gpubox");
	click(x + 4, y);
	const shown = ui.dialog() ?? "";
	assert.match(shown, /Host · gpubox/);
	assert.match(shown, /LINK +● online 2h00m · gpubox\.lan/);
	assert.match(shown, /OS +Ubuntu 24\.04\.3 LTS/);
	assert.match(shown, /KERNEL +Linux 6\.11\.0-1016-nvidia · aarch64/);
	assert.match(shown, /UPTIME +12d0h/);
	assert.match(shown, /CPU +14% of 20 cores · load 4\.5/);
	assert.match(shown, /MEMORY +[━╸]+ +115\/123G · 93%/);
	assert.match(shown, /GPU +NVIDIA GB10/);
	assert.match(shown, /VRAM +[━╸]+ +98\/123G · 80%/);
	assert.match(shown, /SESSIONS +1 open · ⠿ 1 working/);
	const { width, row, col } = ui.placed() ?? {};
	assert.deepEqual({ width, row, col }, { width: 64, row: y + 1, col: x }, "a small popup, its corner under the cell's");
	gpu.vitals = { ...gpu.vitals, host: { ...gpu.vitals.host, cpu: 0.9 } };
	assert.match(ui.dialog() ?? "", /CPU +90% of 20 cores/, "it follows the machine");
	ui.press("x");
	assert.match(ui.dialog() ?? "", /Host · gpubox/, "other keys are not the view's while it is open");
	ui.press("\x1b");
	assert.equal(ui.dialog(), undefined, "Esc closes it");

	// A click on another machine moves the popup there: this machine, then one that is offline.
	click(...cell(local));
	assert.match(ui.dialog() ?? "", new RegExp(`Host · ${local}[\\s\\S]*LINK +● this machine[\\s\\S]*OS +Fedora Linux 44 \\(Workstation Edition\\)[\\s\\S]*CPU +Intel\\(R\\) Core\\(TM\\) i7-10510U CPU @ 1\\.80GHz`));
	click(...cell("downbox"));
	assert.match(ui.dialog() ?? "", /Host · downbox[\s\S]*LINK +✖ offline 3h00m[\s\S]*ssh: connect to host downbox port 22: Connection timed out/);
	assert.equal(ui.placed()?.col, cell("downbox")[0]);

	// A click beside the popup closes it, and is then the view's own: on nothing, or on a tab.
	assert.equal(ui.app.handleMouse(mouse("press", 139, y)), undefined, "nothing is there to press");
	assert.ok(ui.app.handleMouse(mouse("click", 139, y))?.handled);
	assert.equal(ui.dialog(), undefined);
	click(...cell("gpubox"));
	click(strip(ui.app.render(140)[0]).indexOf("usage"), 0);
	assert.equal(ui.dialog(), undefined);
	assert.match(strip(ui.app.render(140).join("\n")), /COST BY SESSION/, "the tab that was clicked is open");
	assert.equal(ui.app.handleMouse(mouse("click", x, y)), undefined, "the hosts are on the sessions page only");
	ui.press("\x1b");

	// The line of the interrupted sessions moves the hosts down, and the popup with them.
	ui.interrupted.push(interruptedSession);
	const [, moved] = cell("gpubox");
	assert.equal(moved, y + 1);
	click(x, moved);
	assert.match(ui.dialog() ?? "", /Host · gpubox/);
	assert.equal(ui.placed()?.row, moved + 1);
	ui.press("q");
	assert.equal(ui.dialog(), undefined, "q closes it too, and quits nothing");
	assert.equal(ui.quits(), 0);

	// A dialog keeps the mouse to itself.
	ui.press("h");
	assert.equal(ui.app.handleMouse(mouse("click", x, moved)), undefined);
	assert.match(ui.dialog() ?? "", /Hosts/);
});

test("Tab walks the sessions that need attention, longest waiting first", () => {
	const ui = harness("/nonexistent");
	const now = Date.now();
	ui.store.setState(101, session({ pid: 101, cwd: "/p/one", lastSettledAt: now - 60_000 }));
	ui.store.setState(102, session({ pid: 102, cwd: "/p/two", lastSettledAt: now - 10_000, lastError: { message: "overloaded", at: now - 10_000 } }));
	ui.store.setState(103, session({ pid: 103, cwd: "/p/three", phase: "working" }));
	ui.store.setState(104, session({ pid: 104, cwd: "/p/four", lastSettledAt: now - 120_000 }));
	const selected = () => /^▌\d (\S+)/.exec(ui.app.render(120).map(strip).find((line) => line.startsWith("▌")) ?? "")?.[1];
	ui.press("3"); // the working session: Tab starts at the longest waiting one
	const walk = Array.from({ length: 4 }, () => {
		ui.press("\t");
		return selected();
	});
	assert.deepEqual(walk, ["four", "one", "two", "four"]);

	ui.store.setState(101, session({ pid: 101, cwd: "/p/one", phase: "working" }));
	ui.store.setState(102, session({ pid: 102, cwd: "/p/two", phase: "working" }));
	ui.store.setState(104, session({ pid: 104, cwd: "/p/four", phase: "working" }));
	ui.press("\t");
	assert.match(strip(ui.app.render(120).at(-1) ?? ""), /No session needs you/);
});

test("M and T switch the model and thinking level; Z compacts after asking, only when idle", () => {
	const ui = harness("/nonexistent");
	ui.store.setState(101, session({ model: "anthropic/opus", thinking: "high", models: ["anthropic/opus", "openai-codex/gpt-6"], context: { tokens: 160_000, window: 200_000, percent: 80 } }));

	ui.press("M");
	assert.match(ui.dialog() ?? "", /Model for proj[\s\S]*opus +anthropic · current[\s\S]*gpt-6 +openai-codex/);
	ui.press("\x1b[B", "\r");
	assert.deepEqual(ui.sent.at(-1), { kind: "model", provider: "openai-codex", id: "gpt-6" });

	ui.press("T");
	assert.match(ui.dialog() ?? "", /high +current/);
	ui.press("\x1b[B", "\x1b[B", "\r");
	assert.deepEqual(ui.sent.at(-1), { kind: "thinking", level: "low" });

	ui.press("Z");
	assert.match(ui.dialog() ?? "", /Compact proj now\? Its context is 80% full\./);
	ui.press("y");
	assert.deepEqual(ui.sent.at(-1), { kind: "compact" });

	ui.store.setState(101, session({ phase: "working" }));
	const sent = ui.sent.length;
	ui.press("Z");
	assert.equal(ui.dialog(), undefined, "no dialog while working");
	assert.match(strip(ui.app.render(120).at(-1) ?? ""), /proj is working; compact it when it is idle/);
	assert.equal(ui.sent.length, sent);
});

test("a failed session command reports the error without an unhandled rejection", async () => {
	const ui = harness("/nonexistent");
	ui.store.setState(101, session({}));
	ui.failSend(new UncertainCommandError("No acknowledgement; execution outcome is unknown"));
	const unhandled: unknown[] = [];
	const onUnhandled = (reason: unknown) => void unhandled.push(reason);
	process.on("unhandledRejection", onUnhandled);
	try {
		ui.press("L", "y");
		await eventually(() => assert.match(strip(ui.app.render(120).at(-1) ?? ""), /proj: No acknowledgement; execution outcome is unknown/));
		await new Promise((resolve) => setImmediate(resolve));
		assert.deepEqual(unhandled, [], "the reported failure must not escape as an unhandled rejection");
		assert.deepEqual(ui.sent, []);
	} finally {
		process.off("unhandledRejection", onUnhandled);
	}
});

test("S restarts the same saved conversation after confirmation, only when idle with no answering ask and a saved file", async () => {
	const ui = harness("/nonexistent");
	ui.store.setState(101, session({ sessionFile: "/sessions/proj.jsonl" }));

	ui.press("S");
	const restartDialog = ui.dialog() ?? "";
	assert.match(restartDialog, /Restart session/);
	assert.match(restartDialog, /Restart proj\? Close pi gracefully/);
	assert.match(restartDialog, /resume this same saved[\s\S]*conversation in a new pi process on the same host/);
	assert.match(restartDialog, /Only available while[\s\S]*idle/);
	ui.press("y");
	await eventually(() => assert.equal(ui.restarted.length, 1));
	assert.equal(ui.restarted[0]?.pid, 101);
	assert.match(strip(ui.app.render(120).at(-1) ?? ""), /restarting proj/);

	ui.store.setState(101, session({ phase: "working", sessionFile: "/sessions/proj.jsonl" }));
	ui.press("S");
	assert.equal(ui.dialog(), undefined, "no dialog while working");
	assert.match(strip(ui.app.render(120).at(-1) ?? ""), /proj must be idle to restart/);

	ui.store.setState(101, session({ sessionFile: "/sessions/proj.jsonl", asks: [{ id: 1, question: "Why?", askedAt: Date.now(), status: "answering", answer: "" }] }));
	ui.press("S");
	assert.equal(ui.dialog(), undefined, "no dialog while a side question answers");
	assert.match(strip(ui.app.render(120).at(-1) ?? ""), /A side question is still answering/);

	ui.store.setState(101, session({}));
	ui.press("S");
	assert.equal(ui.dialog(), undefined, "no dialog without a saved conversation");
	assert.match(strip(ui.app.render(120).at(-1) ?? ""), /proj has no saved conversation to restart/);

	ui.store.setState(101, session({ sessionFile: "/sessions/proj.jsonl" }));
	ui.failRestart(new Error("host unreachable"));
	ui.press("S", "y");
	await eventually(() => assert.match(strip(ui.app.render(120).at(-1) ?? ""), /restart failed: host unreachable/));
	assert.equal(ui.restarted.length, 1, "a failed restart is not recorded as restarted");
});

test("L reloads and N starts a new conversation after confirmation, only when idle with no answering ask", () => {
	const ui = harness("/nonexistent");
	ui.store.setState(101, session({}));

	ui.press("L");
	assert.match(ui.dialog() ?? "", /Reload session[\s\S]*Reload proj\? pi reloads its extensions[\s\S]*without closing or clearing/);
	assert.deepEqual(ui.sent, [], "nothing is sent before the answer");
	ui.press("y");
	assert.deepEqual(ui.sent, [{ kind: "reload" }]);

	ui.press("N");
	assert.match(ui.dialog() ?? "", /New conversation[\s\S]*Start a new conversation in proj\? Like pi's \/new/);
	ui.press("n");
	assert.deepEqual(ui.sent, [{ kind: "reload" }], "declining sends nothing");
	ui.press("N", "y");
	assert.deepEqual(ui.sent, [{ kind: "reload" }, { kind: "new" }], "no saved conversation is needed");

	ui.store.setState(101, session({ phase: "working" }));
	ui.press("L");
	assert.equal(ui.dialog(), undefined, "no dialog while working");
	assert.match(strip(ui.app.render(120).at(-1) ?? ""), /proj must be idle to reload/);
	ui.press("N");
	assert.equal(ui.dialog(), undefined, "no dialog while working");
	assert.match(strip(ui.app.render(120).at(-1) ?? ""), /proj must be idle to start a new conversation/);

	ui.store.setState(101, session({ asks: [{ id: 1, question: "Why?", askedAt: Date.now(), status: "answering", answer: "" }] }));
	for (const key of ["L", "N"]) {
		ui.press(key);
		assert.equal(ui.dialog(), undefined, "no dialog while a side question answers");
		assert.match(strip(ui.app.render(120).at(-1) ?? ""), /A side question is still answering/);
	}
	assert.equal(ui.sent.length, 2);
});

test("m opens the session menu: it follows the session's state and its keys run the session's commands", async () => {
	const ui = harness("/nonexistent");
	const saved = { sessionFile: "/sessions/proj.jsonl", model: "anthropic/opus", thinking: "high" as const, context: { tokens: 160_000, window: 200_000, percent: 80 } };
	ui.store.setState(101, session(saved));

	ui.press("m");
	const menu = ui.dialog() ?? "";
	assert.match(menu, /Session · proj[\s\S]*○ ready · anthropic\/opus · high · ctx 80%/);
	for (const command of [/x +abort/, /s +said/, /Z +compact/, /M +model/, /T +thinking/, /R +rename/, /a +attach/, /L +reload/, /N +new conversation/, /S +restart/, /c +close/, /C +recycle/, /r +resume/, /d +dismiss/]) assert.match(menu, command);
	ui.press("p");
	assert.match(ui.dialog() ?? "", /Session · proj/, "a key that is not a session command leaves the menu open");

	ui.press("S");
	assert.match(ui.dialog() ?? "", /Restart proj\? Close pi gracefully/, "the command's own confirmation replaces the menu");
	ui.press("y");
	await eventually(() => assert.equal(ui.restarted.length, 1));
	assert.equal(ui.dialog(), undefined);

	ui.press("m", "L", "y");
	assert.deepEqual(ui.sent, [{ kind: "reload" }]);
	ui.press("m", "Z", "y");
	assert.deepEqual(ui.sent.at(-1), { kind: "compact" });

	for (const close of ["\x1b", "m", "q"]) {
		ui.press("m");
		assert.match(ui.dialog() ?? "", /Session · proj/);
		ui.press(close);
		assert.equal(ui.dialog(), undefined);
	}
	assert.equal(ui.quits(), 0, "q closes only the menu");

	ui.press("m");
	const state = () => ui.dialog()?.split("\n")[1] ?? "";
	assert.match(state(), /○ ready · anthropic\/opus/);
	ui.store.setState(101, session({ ...saved, phase: "working" }));
	assert.match(state(), /… model \d+s · anthropic\/opus/, "the open menu shows the session's current state");
	ui.press("S");
	assert.equal(ui.dialog(), undefined, "a command that cannot run now closes the menu");
	assert.match(strip(ui.app.render(120).at(-1) ?? ""), /proj must be idle to restart/, "and says why");
	assert.equal(ui.restarted.length, 1);
});

test("abort, said, resume and restart are offered by the session menu, not by the overview's key bar", () => {
	const ui = harness("/nonexistent");
	ui.store.setState(101, session({ lastSaid: "All tests pass." }));

	const bar = strip(ui.app.render(400).at(-1) ?? "");
	assert.match(bar, /1-9 select  Tab next ◆  ⏎ detail  p prompt  i ask  H Hermes  g git  m menu  v peek  a attach  n new  e interrupted  c close  h hosts  \? help  q quit/);
	for (const tab of [/o roadmap/, /u usage/, /K context/, /J jobs/]) assert.doesNotMatch(bar, tab, "the tab bar names its tabs' keys");
	assert.match(strip(ui.app.render(400)[0]), /detail ⏎ +jobs J +usage u +context K +roadmap o +swarm w +memories y/);
	for (const moved of [/x abort/, /s said/, /r resume/, /S restart/]) assert.doesNotMatch(bar, moved);

	ui.press("m", "s");
	assert.match(ui.dialog() ?? "", /said · proj[\s\S]*All tests pass\./, "s in the menu opens the latest reply");
	ui.press("\x1b");
	assert.equal(ui.dialog(), undefined);

	ui.store.setState(101, session({}));
	ui.press("m", "s");
	assert.equal(ui.dialog(), undefined);
	assert.match(strip(ui.app.render(120).at(-1) ?? ""), /proj has not replied yet/);

	// Off the key bar, not off the keyboard. The reply, resume and restart tests press s, r and S directly too.
	ui.store.setState(101, session({ phase: "working" }));
	ui.press("x");
	assert.match(ui.dialog() ?? "", /Abort the current run of proj\?/, "x still aborts from the overview");
	ui.press("y");
	assert.deepEqual(ui.sent, [{ kind: "abort" }]);
});

test("the session menu never acts on a session that replaced the one it was opened for", () => {
	const ui = harness("/nonexistent");
	ui.store.setState(101, session({}));

	ui.press("m");
	ui.store.setState(101, session({ instanceId: "replacement" }));
	assert.match(ui.dialog() ?? "", /session ended or was replaced/);
	ui.press("c");
	assert.equal(ui.dialog(), undefined, "no close confirmation for the replacement");
	assert.match(strip(ui.app.render(120).at(-1) ?? ""), /proj ended or was replaced; select its current instance/);
	assert.deepEqual(ui.sent, []);

	ui.press("m", "c");
	assert.match(ui.dialog() ?? "", /Close proj\?/, "a menu opened for the replacement acts on it");
});

test("m without a selected session says so", () => {
	const ui = harness("/nonexistent");
	ui.press("m");
	assert.equal(ui.dialog(), undefined);
	assert.match(strip(ui.app.render(120).at(-1) ?? ""), /No session selected/);
});

test("i asks the selected session a side question; one at a time; an answer that lands unseen is announced", async () => {
	const ui = harness("/nonexistent");
	const asked = Date.now();
	const answering = { id: 7, question: "What are you doing?", askedAt: asked, status: "answering" as const, answer: "Running the" };
	ui.store.setState(101, session({ phase: "working" }));

	ui.press("i");
	assert.match(ui.dialog() ?? "", /ask · 1 proj[\s\S]*Ask this session about its work/);
	ui.press(..."What are you doing?", "\r");
	assert.deepEqual(ui.sent, [{ kind: "ask", question: "What are you doing?" }]);
	// The bridge publishes the new ask before it acknowledges the command.
	ui.store.setState(101, session({ phase: "working", asks: [answering] }));
	await new Promise((resolve) => setImmediate(resolve));
	assert.match(ui.dialog() ?? "", /What are you doing\?[\s\S]*Running the[\s\S]*answering…/);

	ui.press(..."And then?", "\r");
	assert.equal(ui.sent.length, 1, "a second question waits for the answer");
	assert.match(ui.dialog() ?? "", /And then\?[\s\S]*✖ still answering the previous question|✖ still answering the previous question[\s\S]*And then\?/);

	ui.press("\x1b");
	assert.equal(ui.dialog(), undefined);
	const usage = { ...emptyUsage(), input: 4, cacheRead: 76_600, cacheWrite: 396, output: 300, tokens: 77_300, cost: 0.0231 };
	ui.store.setState(101, session({ phase: "working", asks: [{ ...answering, status: "answered", answer: "Running the tests.", usage }] }));
	ui.app.onTick();
	assert.match(strip(ui.app.render(120).at(-1) ?? ""), /proj answered your question \(i to read it\)/);

	ui.press("i");
	assert.match(ui.dialog() ?? "", /Running the tests\.[\s\S]*ago · 77\.3k tokens, 99% from cache · \$0\.02/);
});

test("an answer that lands while its ask view is open is not announced; a failure shows its reason", async () => {
	const ui = harness("/nonexistent");
	ui.store.setState(101, session({}));
	ui.press("i", ..."Why?", "\r");
	ui.store.setState(101, session({ asks: [{ id: 1, question: "Why?", askedAt: Date.now(), status: "answering", answer: "" }] }));
	await new Promise((resolve) => setImmediate(resolve));
	ui.store.setState(101, session({ asks: [{ id: 1, question: "Why?", askedAt: Date.now(), status: "failed", answer: "", error: "prompt is too long" }] }));
	ui.app.onTick();
	assert.doesNotMatch(strip(ui.app.render(120).at(-1) ?? ""), /could not answer/);
	assert.match(ui.dialog() ?? "", /Why\?[\s\S]*✖ prompt is too long/);
});

test("a remote session's resume, new sessions and Git run on its host", async () => {
	const requests: [RelayOp, unknown][] = [];
	const answers: { [K in RelayOp]?: RelayOps[K]["result"] } = {
		sessions: [{ path: "/home/user/.pi/agent/sessions/p/a.jsonl", sessionId: "a", title: "earlier work", lastActive: Date.now() - 60_000 }],
		projects: [{ cwd: "/home/user/proj", lastActive: Date.now(), sessions: 1 }],
		launch: "pi-proj-1234abcd",
		git: cleanGitSummary({ cwd: "/home/user/proj", root: "/home/user/proj" }),
	};
	const remote = {
		name: "box03",
		status: { kind: "online", since: Date.now(), hostname: "eeprocsvr2" },
		cpu: new Series(1),
		gpu: new Series(1),
		request: async (op: RelayOp, params: unknown) => {
			requests.push([op, params]);
			return answers[op];
		},
	} as unknown as RemoteHost;
	const local = gitStub();
	const ui = harness("/nonexistent", undefined, local.service, new Map([["box03", remote]]));
	ui.store.setState(101, session({}));
	// The same pid on the remote host is its own row.
	ui.store.setState(101, session({ cwd: "/home/user/proj", lastSettledAt: Date.now() - 1000 }), "box03");
	ui.press("2");
	assert.match(strip(ui.app.render(120).join("\n")), /proj@box03/);

	ui.press("r");
	await eventually(() => assert.match(ui.dialog() ?? "", /Resume in box03:\/home\/user\/proj[\s\S]*earlier work/));
	ui.press("\r");
	await eventually(() => assert.match(strip(ui.app.render(120).at(-1) ?? ""), /started pi-proj-1234abcd .*box03:\/home\/user\/proj/));
	assert.deepEqual(requests.slice(0, 2), [
		["sessions", { cwd: "/home/user/proj" }],
		["launch", { cwd: "/home/user/proj", label: "proj", sessionFile: "/home/user/.pi/agent/sessions/p/a.jsonl" }],
	]);

	ui.press("n");
	assert.match(ui.dialog() ?? "", /this machine[\s\S]*box03 +online · eeprocsvr2/);
	ui.press("\x1b[B", "\r");
	await eventually(() => assert.match(ui.dialog() ?? "", /New session on box03 in/));
	assert.deepEqual(requests[2], ["projects", { live: ["/home/user/proj"] }], "the host's open projects only");
	ui.press(..."~/new", "\r");
	await eventually(() => assert.deepEqual(requests[3], ["launch", { cwd: "~/new", label: "new" }]));

	ui.press("g");
	await eventually(() => assert.deepEqual(requests[4], ["git", { method: "getSummary", args: ["/home/user/proj"] }]));
	assert.deepEqual(local.calls, [], "nothing ran in this machine's repositories");
});

test("n offers a new project: pi opens in a folder it has not run in, or in a new folder made for it", (t) => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-dash-new-project-")));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const home = join(root, "home");
	for (const name of ["code/alpha", "code/beta", ".config"]) mkdirSync(join(home, name), { recursive: true });
	writeFileSync(join(home, "notes.txt"), "");
	const known = join(root, "known");
	const sessionDir = join(root, "sessions", sessionDirName(known));
	mkdirSync(known);
	mkdirSync(sessionDir, { recursive: true });
	writeFileSync(join(sessionDir, "a.jsonl"), `${JSON.stringify({ type: "session", version: 3, id: "a", timestamp: new Date().toISOString(), cwd: known })}\n`);
	// Only the stub is on PATH, so nothing here can start a real screen and pi. It records the directory pi would start in.
	const bin = join(root, "bin"); mkdirSync(bin);
	const record = join(root, "started");
	writeFileSync(join(bin, "screen"), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "Screen version 4.09.01 (GNU)"; exit 0; fi\nprintf "%s\\n" "\${11}" >> '${record}'\n`, { mode: 0o700 });
	const previous = { PATH: process.env.PATH, HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
	Object.assign(process.env, { PATH: bin, HOME: home, XDG_CONFIG_HOME: join(root, "config") });
	t.after(() => {
		for (const [name, value] of Object.entries(previous)) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
	});
	const ui = harness(join(root, "sessions"));
	const footer = () => strip(ui.app.render(120).at(-1) ?? "");
	const started = () => readFileSync(record, "utf8").trim().split("\n");

	// The option is listed first; the cursor stays on the project used last, so n ⏎ starts there as it always did.
	ui.press("n");
	assert.match(ui.dialog() ?? "", /New session in…[\s\S]*\n│ +New project… +any folder, or a new one *│\n│ +→ .*known +1 session/);
	ui.press("\r");
	assert.deepEqual(started(), [known]);
	// Typing finds projects only: the option is a way out of the list, not one of its matches.
	ui.press("n", ..."new");
	assert.doesNotMatch(ui.dialog() ?? "", /New project…/);
	ui.press("\x1b");

	// The home directory: what can be done here, then its folders with the hidden ones last, and no file.
	ui.press("n", "\x1b[A", "\r");
	assert.match(ui.dialog() ?? "", /New project in ~ [\s\S]*→ Open pi here +~ [\s\S]*New folder… +create it and open pi[\s\S]*\.\. +.*pi-dash-new-project-\w+ [\s\S]*code\/[\s\S]*\.config\//);
	assert.doesNotMatch(ui.dialog() ?? "", /notes\.txt/);
	// A folder is entered, and pi opens in the one chosen.
	ui.press(..."code", "\r");
	assert.match(ui.dialog() ?? "", /New project in ~\/code [\s\S]*alpha\/[\s\S]*beta\//);
	ui.press(..."alp", "\r", "\r");
	assert.equal(ui.dialog(), undefined);
	assert.match(footer(), /started pi-alpha-\w+ in a detached screen \(~\/code\/alpha\)/);
	assert.deepEqual(started(), [known, join(home, "code", "alpha")]);

	// A new folder is made where its session starts. Esc in its name returns to the folder.
	ui.press("n", "\x1b[A", "\r", ..."code", "\r", "\x1b[B", "\r");
	assert.match(ui.dialog() ?? "", /New folder in ~\/code [\s\S]*create and open/);
	ui.press("\x1b");
	assert.match(ui.dialog() ?? "", /New project in ~\/code /);
	ui.press("\x1b[B", "\r", ..." gamma ", "\r");
	assert.match(footer(), /started pi-gamma-\w+ in a detached screen \(~\/code\/gamma\)/);
	assert.deepEqual(started(), [known, join(home, "code", "alpha"), join(home, "code", "gamma")]);
	assert.ok(statSync(join(home, "code", "gamma")).isDirectory());

	// What cannot be done is said where it was asked, and the folder stays open.
	ui.press("n", "\x1b[A", "\r", "\x1b[B", "\r", ..."code/delta", "\r");
	assert.match(ui.dialog() ?? "", /New project in ~ [\s\S]*✖ A folder name cannot contain \/ or \\/);
	ui.press(...join(root, "absent"), "\r");
	assert.match(ui.dialog() ?? "", /New project in ~ [\s\S]*✖ .*absent does not exist/);
	// A typed path goes straight there, and .. to the folder above.
	ui.press(..."~/code/beta", "\r");
	assert.match(ui.dialog() ?? "", /New project in ~\/code\/beta /);
	ui.press("\x1b[B", "\x1b[B", "\r");
	assert.match(ui.dialog() ?? "", /New project in ~\/code [\s\S]*gamma\//);
	// The name of a folder that exists is not taken over.
	ui.press("\x1b[B", "\r", ..."alpha", "\r");
	assert.match(footer(), /launch failed: .*code\/alpha already exists; open it instead/);
	assert.equal(started().length, 3);
});

test("n's project list opens a project's history, and → resumes one of its saved conversations", (t) => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-dash-history-")));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const home = join(root, "home");
	const agent = join(root, "agent");
	const code = join(home, "code");
	const alpha = join(code, "alpha");
	const beta = join(code, "beta");
	const gamma = join(code, "gamma");
	const delta = join(code, "delta");
	for (const path of [alpha, beta, gamma, delta]) mkdirSync(path, { recursive: true });
	const save = (cwd: string, id: string, name: string, minutesAgo: number) => {
		const dir = join(agent, "sessions", sessionDirName(cwd));
		mkdirSync(dir, { recursive: true });
		const file = join(dir, `${id}.jsonl`);
		writeFileSync(file, [
			JSON.stringify({ type: "session", version: 3, id, timestamp: new Date().toISOString(), cwd }),
			JSON.stringify({ type: "session_info", name }),
			JSON.stringify({ type: "message", message: { role: "user", content: [{ type: "text", text: `first prompt of ${name}` }] } }),
		].join("\n") + "\n");
		const at = (Date.now() - minutesAgo * 60_000) / 1000;
		utimesSync(file, at, at);
		return file;
	};
	save(alpha, "a1", "alpha planning", 40);
	const newest = save(alpha, "a2", "alpha review", 5);
	save(beta, "b1", "beta spike", 90);
	const notes = save(delta, "d1", "delta notes", 200);
	// Only the stub is on PATH, so nothing here can start a real screen and pi. It records where pi would start and the session it resumes.
	const bin = join(root, "bin");
	mkdirSync(bin);
	const record = join(root, "started");
	writeFileSync(join(bin, "screen"), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "Screen version 4.09.01 (GNU)"; exit 0; fi\nif [ "$3" = "-dmS" ]; then printf "%s|%s\\n" "\${11}" "\${14}" >> '${record}'; fi\n`, { mode: 0o700 });
	const previous = { PATH: process.env.PATH, HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
	Object.assign(process.env, { PATH: bin, HOME: home, XDG_CONFIG_HOME: join(root, "config") });
	t.after(() => {
		for (const [name, value] of Object.entries(previous)) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
	});
	const ui = harness(join(agent, "sessions"), undefined, undefined, new Map(), join(root, "run"));
	const footer = () => strip(ui.app.render(120).at(-1) ?? "");
	const started = () => readFileSync(record, "utf8").trim().split("\n");

	// The project used last is under the cursor; → opens its history instead of starting a new session in it.
	ui.press("n");
	assert.match(ui.dialog() ?? "", /→ history/, "the list says what → does");
	assert.match(ui.dialog() ?? "", /alpha +2 sessions[\s\S]*beta +1 session/);
	ui.press("\x1b[C");
	assert.match(ui.dialog() ?? "", /Resume in ~\/code\/alpha[\s\S]*alpha review[\s\S]*alpha planning/);
	ui.press("\r");
	assert.equal(ui.dialog(), undefined);
	assert.match(footer(), /started pi-alpha-\w+ in a detached screen \(~\/code\/alpha\)/);
	assert.deepEqual(started(), [`${alpha}|${newest}`], "the newest saved conversation, by its own file");

	// The other project's history, and its saved conversation.
	ui.press("n", "\x1b[B", "\x1b[C");
	assert.match(ui.dialog() ?? "", /Resume in ~\/code\/beta[\s\S]*beta spike/);
	ui.press("\r");
	assert.match(footer(), /started pi-beta-\w+/);
	assert.deepEqual(started()[1], `${beta}|${join(agent, "sessions", sessionDirName(beta), "b1.jsonl")}`);

	// Only a project has a history: → on the way out of the list leaves it as it is.
	ui.press("n", "\x1b[A", "\x1b[C");
	assert.match(ui.dialog() ?? "", /New session in…[\s\S]*New project…/);
	assert.doesNotMatch(ui.dialog() ?? "", /Resume in/);
	ui.press("\x1b");

	// A project pi runs in but has never written a session for says so instead of opening an empty list.
	ui.store.setState(101, session({ cwd: gamma, name: "gamma" }));
	ui.press("n");
	assert.match(ui.dialog() ?? "", /gamma +0 sessions · open now/);
	ui.press("\x1b[C");
	assert.match(footer(), /No saved conversations in ~\/code\/gamma/);
	assert.match(ui.dialog() ?? "", /New session in…/, "the project list stays open");
	assert.deepEqual(started().length, 2, "nothing was launched");
	ui.press("\x1b");

	// A conversation whose row already exited gives way to the pi resuming it, in that row's slot.
	ui.store.setState(301, session({ pid: 301, cwd: delta, name: "delta", sessionFile: notes }));
	ui.store.bye(301, "quit");
	ui.store.bye(101, "quit");
	ui.store.dismiss("101");
	assert.equal(ui.store.bySlot(2)?.pid, 301);
	ui.press("n", "\x1b[B", "\x1b[B", "\x1b[C");
	assert.match(ui.dialog() ?? "", /Resume in ~\/code\/delta[\s\S]*delta notes/);
	ui.press("\r");
	assert.match(footer(), /started pi-delta-\w+/);
	const name = /started (\S+) in a detached screen/.exec(footer())?.[1];
	assert.ok(name, footer());
	ui.store.setState(302, session({ pid: 302, cwd: delta, name: "delta", sty: `999.${name}` }));
	assert.equal(ui.store.bySlot(2)?.pid, 302, "the resumed pi takes the exited row's slot");
	assert.deepEqual([...ui.store.rows.keys()], ["302"], "the exited row gave way");
});

test("a remote project's history is read from its host, and resumes there", async () => {
	const requests: [RelayOp, unknown][] = [];
	const remote = {
		name: "box03",
		status: { kind: "online", since: Date.now(), hostname: "eeprocsvr2" },
		cpu: new Series(1),
		gpu: new Series(1),
		request: async (op: RelayOp, params: unknown) => {
			requests.push([op, params]);
			if (op === "projects") return [{ cwd: "/home/user/proj", lastActive: Date.now(), sessions: 2 }];
			if (op === "sessions") return [{ path: "/home/user/.pi/agent/sessions/p/a.jsonl", sessionId: "a", title: "earlier work", lastActive: Date.now() - 60_000 }];
			if (op === "launch") return "pi-proj-1234abcd";
			return undefined;
		},
	} as unknown as RemoteHost;
	const ui = harness("/nonexistent", undefined, undefined, new Map([["box03", remote]]));
	ui.press("n", "\x1b[B", "\r");
	await eventually(() => assert.match(ui.dialog() ?? "", /New session on box03 in/));
	ui.press("\x1b[C");
	await eventually(() => assert.match(ui.dialog() ?? "", /Resume in box03:\/home\/user\/proj[\s\S]*earlier work/));
	ui.press("\r");
	await eventually(() => assert.match(strip(ui.app.render(120).at(-1) ?? ""), /started pi-proj-1234abcd .*box03:\/home\/user\/proj/));
	assert.deepEqual(requests, [
		["projects", { live: [] }],
		["sessions", { cwd: "/home/user/proj" }],
		["launch", { cwd: "/home/user/proj", label: "proj", sessionFile: "/home/user/.pi/agent/sessions/p/a.jsonl" }],
	]);
});

test("a new project on a remote host is chosen among that host's folders and made there", async () => {
	const requests: [RelayOp, unknown][] = [];
	const listings: Record<string, RelayOps["directories"]["result"]> = {
		"~": { path: "/home/user", parent: "/home", directories: ["code"], truncated: false },
		"/home/user/code": { path: "/home/user/code", parent: "/home/user", directories: ["alpha"], truncated: false },
	};
	const remote = {
		name: "box03",
		status: { kind: "online", since: Date.now(), hostname: "eeprocsvr2" },
		cpu: new Series(1),
		gpu: new Series(1),
		request: async (op: RelayOp, params: { path: string }) => {
			requests.push([op, params]);
			if (op === "projects") return [{ cwd: "/home/user/proj", lastActive: Date.now(), sessions: 1 }];
			if (op === "launch") return "pi-fresh-1234abcd";
			if (!listings[params.path]) throw new Error(`${params.path} does not exist`);
			return listings[params.path];
		},
	} as unknown as RemoteHost;
	const ui = harness("/nonexistent", undefined, undefined, new Map([["box03", remote]]));
	ui.press("n", "\x1b[B", "\r");
	await eventually(() => assert.match(ui.dialog() ?? "", /New session on box03 in/));
	ui.press("\x1b[A", "\r");
	await eventually(() => assert.match(ui.dialog() ?? "", /New project in box03:\/home\/user [\s\S]*Open pi here +box03:\/home\/user [\s\S]*\.\. +box03:\/home[\s\S]*code\//));
	ui.press(..."/srv/none", "\r");
	await eventually(() => assert.match(ui.dialog() ?? "", /New project in box03:\/home\/user [\s\S]*✖ \/srv\/none does not exist/));
	ui.press(..."code", "\r");
	await eventually(() => assert.match(ui.dialog() ?? "", /New project in box03:\/home\/user\/code /));
	ui.press("\x1b[B", "\r", ..."fresh", "\r");
	await eventually(() => assert.match(strip(ui.app.render(120).at(-1) ?? ""), /started pi-fresh-1234abcd in a detached screen \(box03:\/home\/user\/code\/fresh\)/));
	assert.deepEqual(requests, [
		["projects", { live: [] }],
		["directories", { path: "~" }],
		["directories", { path: "/srv/none" }],
		["directories", { path: "/home/user/code" }],
		["launch", { cwd: "/home/user/code/fresh", label: "fresh", create: true }],
	]);
});

test("? lists every page's keys and the legends, and scrolls when the terminal is short", () => {
	const ui = harness("/nonexistent");
	ui.press("?");
	assert.match(ui.dialog() ?? "", /pi-dash help/);
	// 40 rows leave the dialog 34: the help is longer, says so, and scrolls.
	assert.match(ui.dialog() ?? "", /1–32\/\d+ · ↑↓ scroll · any other key closes/);
	ui.press("j");
	assert.match(ui.dialog() ?? "", /2–33\/\d+ · ↑↓ scroll/);
	ui.press("x");
	assert.equal(ui.dialog(), undefined, "any other key closes it");

	let closed = false;
	const help = new Help(() => { closed = true; }, () => 34);
	const shown = () => strip(help.render(140).join("\n"));
	assert.match(shown(), /NAVIGATE +1-9 +select a session, on every page/);
	assert.match(shown(), /⏎ J u K o y +open a tab: detail, jobs, usage, context, roadmap, memories/);
	assert.match(shown(), /\[ \] +previous \/ next tab/);
	for (const page of [/PAGES +detail +↑↓ tool run · ⏎ or → read its output/, /jobs +↑↓ job · ⏎ its log full screen · → its session · f filter/, /usage +t \/ w \/ m/, /context +↑↓ session · ⏎ its detail · f scope/, /roadmap +↑↓ item · ← → fold · z everything finished · \. current item · b next blocked · f filter/, /memories +↑↓ memory of the session's project · ⏎ read it · \/ find text · f filter: type, verification, source, tag/, /t sort · l recall: what a pi session would recall for a prompt/]) assert.match(shown(), page);
	assert.doesNotMatch(shown(), /JOBS +⠹ running/, "the legends are below");
	help.handleInput("\x1b[6~");
	help.handleInput("\x1b[6~");
	assert.match(shown(), /HOSTS .*● online/);
	assert.match(shown(), /m memory in use, g GPU use, v GPU memory in use/);
	assert.match(shown(), /click a machine for its details: its system, uptime and models, every figure, and why it is offline/);
	assert.match(shown(), /ROADMAP +✔ done +▶ active +⚠ blocked/);
	assert.match(shown(), /JOBS +⠹ running +✔ exit 0 +✖ failed +⚠ stopped/);
	assert.equal(closed, false, "scrolling does not close it");
	assert.match(strip(new Help(() => {}, () => 80).render(140).join("\n")), /any key closes/, "a tall terminal shows it whole");
});

test("y opens the memories of the selected session's project, with dialogs to find, filter and recall", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-app-memory-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const now = Date.now();
	const remembered = (id: string, type: string, title: string, content: string, source: string) => ({
		id, type, title, content, kind: "memory", tags: [type === "strategic" ? "objective" : "note"], symbols: [], paths: [], createdAt: now - 60_000, updatedAt: now - 60_000, lastAccessedAt: now - 60_000, expiresAt: null,
		confidence: 0.8, verification: "verified", provenance: { source }, usageFrequency: 0, architectureWeight: 0.5, speculative: false,
	});
	mkdirSync(join(root, ".pi", "cognitive-automation"), { recursive: true });
	writeFileSync(join(root, ".pi", "cognitive-automation", "cognitive-memory.json"), JSON.stringify({ version: 1, entries: [
		remembered("mem_goal", "strategic", "User objective", "Ship the gateway pairing flow.", "pi-input"),
		remembered("mem_fact", "semantic", "Pairing tokens", "A device token is bound to one gateway.", "user"),
		remembered("mem_turn", "episodic", "Assistant turn", "Explained how pairing works.", "pi-message"),
	] }));
	const ui = harness("/nonexistent");
	ui.store.setState(101, session({ cwd: root }));
	const page = () => strip(ui.app.render(140).join("\n"));
	const listed = () => page().split("\n").filter((line) => /^[▌ ] +(\d+ +\d\.\d+ +)?(episodic|semantic|strategic) /.test(line)).map((line) => line.replace(/^[▌ ] +(\d+ +\d\.\d+ +)?\w+ +/, "").split(/ {2,}/)[0]);

	ui.press("y");
	assert.match(page(), /^ Memories +1 \S+ · \S+ +3 memories · saved \d+s ago /m);
	assert.deepEqual(listed().sort(), ["Assistant turn", "Pairing tokens", "User objective"]);
	assert.match(strip(ui.app.render(400).at(-1) ?? ""), /Esc back {2}↑↓ memory {2}⏎ read {2}\/ find {2}f filter {2}t sort {2}l recall {2}A add {2}E edit {2}D remove {2}1-9 session's project {2}\? help/);

	ui.press("/");
	assert.match(ui.dialog() ?? "", /Find in the memories[\s\S]*⏎ find {2}Esc cancel/);
	ui.press(..."token", "\r");
	assert.equal(ui.dialog(), undefined);
	assert.deepEqual(listed(), ["Pairing tokens"]);
	assert.match(page(), /^ FIND +token *$/m);
	ui.press("/", "\x1b");
	assert.deepEqual(listed(), ["Pairing tokens"], "Esc leaves the text as it was");
	// Ctrl+U and Ctrl+K empty the field wherever its cursor starts: pi-tui put it before the text up to 1.5 and puts it after since.
	ui.press("/", "\x15", "\x0b", "\r");
	assert.equal(listed().length, 3, "an empty text lists every memory");

	ui.press("f");
	assert.match(ui.dialog() ?? "", /Filter the memories[\s\S]*type: episodic +1[\s\S]*source: pi-input +1[\s\S]*tag: note +2/);
	ui.press(..."strategic", "\r");
	assert.deepEqual(listed(), ["User objective"]);
	assert.match(page(), /^ FILTER +type: strategic *$/m);
	ui.press("f", "\r");
	assert.equal(listed().length, 3, "the first choice clears the filters");

	ui.press("l");
	assert.match(ui.dialog() ?? "", /Recall as a pi session would: a prompt[\s\S]*⏎ recall {2}Esc cancel/);
	ui.press(..."how does a device token pair with the gateway", "\r");
	assert.match(page(), /^ RECALL how does a device token pair with the gateway /m);
	assert.deepEqual(listed(), ["Pairing tokens", "User objective"], "a turn does not recall the session's own transcript");
	ui.press("f");
	assert.deepEqual(listed().sort(), ["Assistant turn", "Pairing tokens", "User objective"], "/cognitive-memory does");
	ui.press("\r");
	assert.match(ui.dialog() ?? "", /memory · Pairing tokens · mem_fact[\s\S]*recall score +0\.\d{3}[\s\S]*A device token is bound to one gateway\./);
	ui.press("\x1b");
	assert.equal(ui.dialog(), undefined);
	ui.press("p");
	assert.equal(ui.dialog(), undefined, "the cursor is on a memory: p does not prompt the session");
	ui.press("\x1b");
	assert.equal(listed().length, 3, "Esc leaves the recall");
	ui.press("\x1b");
	assert.doesNotMatch(page(), /^ Memories /m, "and then the page");
	ui.press("y", "y");
	assert.doesNotMatch(page(), /^ Memories /m, "the tab's key returns to the sessions");
});

test("A, E and D add, rewrite and remove a memory through the project's sessions, or say why they cannot", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-app-memory-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const now = Date.now();
	const file = join(root, ".pi", "cognitive-automation", "cognitive-memory.json");
	mkdirSync(join(root, ".pi", "cognitive-automation"), { recursive: true });
	writeFileSync(file, JSON.stringify({ version: 1, entries: [{
		id: "mem_fact", type: "semantic", title: "Pairing tokens", content: "A device token is bound to one gateway.", kind: "memory", tags: ["security"], symbols: [], paths: [], createdAt: now - 60_000, updatedAt: now - 60_000,
		lastAccessedAt: now - 60_000, expiresAt: null, confidence: 0.8, verification: "inferred", provenance: { source: "pi-input" }, usageFrequency: 4, architectureWeight: 0.93, speculative: false,
	}] }));
	const stored = () => (JSON.parse(readFileSync(file, "utf8")) as { entries: Record<string, unknown>[] }).entries;
	const ui = harness("/nonexistent");
	ui.store.setState(101, session({ cwd: root, name: "proj" }));
	const page = () => strip(ui.app.render(140).join("\n"));
	const footer = () => strip(ui.app.render(140).at(-1) ?? "");
	// A field being written marks where its cursor is; that is not part of what the dialog says.
	const form = () => (ui.dialog() ?? "").replace(/\x1b_[^\x07]*\x07/g, "");
	const titles = () => page().split("\n").filter((line) => /^[▌ ] +(episodic|semantic|procedural|strategic) /.test(line)).map((line) => line.replace(/^[▌ ] +\w+ +/, "").split(/ {2,}/)[0]);
	ui.press("y");
	assert.deepEqual(titles(), ["Pairing tokens"]);

	// A session whose harness cannot take the change would write its own copy over it: the page says so and changes nothing.
	assert.match(page(), /^ Memories .* 1 memory · saved \d+s ago · read-only /m);
	for (const key of ["A", "E", "D"]) {
		ui.press(key);
		assert.equal(ui.dialog(), undefined, key);
		assert.match(footer(), /✖ proj would overwrite the change: update its GatPi-Harness and \/reload it, or close it *$/);
	}
	ui.store.setState(101, session({ cwd: root, name: "proj", memoryWriter: true }));
	assert.doesNotMatch(page(), /read-only/);

	// Add: the form starts at the title; Tab walks its fields, arrows choose, Enter is a new line of the text.
	ui.press("A");
	assert.match(form(), /Add a memory · proj[\s\S]*KIND +episodic +semantic +procedural +strategic[\s\S]*TITLE[\s\S]*TEXT[\s\S]*TAGS[\s\S]*FOUNDED +verified +corroborated +inferred +speculative +stale[\s\S]*CONFIDENCE +› 0\.90[\s\S]*Tab next field {2}⏎ next field {2}Ctrl\+S save {2}Esc cancel/);
	ui.press("\x13");
	await eventually(() => assert.match(form(), /✖ Give the memory a title/), 2000);
	ui.press(..."Release rule", "\t", ..."Tag only from main.", "\r", ..."Push the tag last.", "\t", ..."workflow, release", "\t", "\x1b[C", "\t", "\x15", "\x0b", ..."0.75");
	assert.match(form(), /TITLE +› Release rule[\s\S]*Tag only from main\.[\s\S]*Push the tag last\.[\s\S]*TAGS +› workflow, release[\s\S]*CONFIDENCE +› 0\.75/);
	ui.press("\x1b[Z", "\x1b[Z", "\x1b[Z", "\x1b[Z", "\x1b[Z", "\x1b[C", "\x1b[C");
	assert.match(form(), /←→ choose/, "back on the kind, which the arrows change");
	ui.press("\x13");
	await eventually(() => assert.equal(ui.dialog(), undefined, "the form closes once the memory is kept"), 2000);
	assert.match(footer(), /✓ memory added to proj/);
	assert.deepEqual(titles(), ["Release rule", "Pairing tokens"]);
	assert.match(page(), /^▌ strategic +Release rule /m, "the cursor is on the memory that was added");
	const added = stored().find((entry) => entry.title === "Release rule")!;
	assert.deepEqual([added.type, added.content, added.tags, added.verification, added.confidence, added.provenance], ["strategic", "Tag only from main.\nPush the tag last.", ["workflow", "release"], "corroborated", 0.75, { source: "user" }]);
	assert.match(String(added.id), /^mem_strategic_[0-9a-f]{8}$/);

	// Edit: the memory under the cursor, at its text. What the store refuses stays in the form.
	ui.press("j", "E");
	assert.match(form(), /Edit memory · mem_fact[\s\S]*TITLE +› Pairing tokens[\s\S]*A device token is bound to one gateway\.[\s\S]*TAGS +› security[\s\S]*FOUNDED +verified +corroborated +inferred[\s\S]*CONFIDENCE +› 0\.80[\s\S]*⏎ new line/);
	ui.press("\x13");
	await eventually(() => assert.match(form(), /✖ Nothing was changed/), 2000);
	ui.press(..." It is revoked with pi-dash-server revoke.", "\t", "\t", "\x1b[D", "\x1b[D", "\x13");
	await eventually(() => assert.equal(ui.dialog(), undefined), 2000);
	assert.match(footer(), /✓ memory saved in proj/);
	const edited = stored().find((entry) => entry.id === "mem_fact")!;
	assert.deepEqual([edited.content, edited.verification, edited.provenance, edited.usageFrequency, edited.createdAt], ["A device token is bound to one gateway. It is revoked with pi-dash-server revoke.", "verified", { source: "user" }, 4, now - 60_000]);
	assert.ok((edited.updatedAt as number) >= now);
	assert.match(page(), /^▌ semantic +Pairing tokens .* verified +A device token is bound[\s\S]*^ FROM +user · confidence 0\.80 /m, "the list shows it as saved, under the cursor");
	ui.press("E", "\x1b");
	assert.equal(ui.dialog(), undefined, "Esc leaves the form and the memory as they were");

	// Remove asks first.
	ui.press("D");
	assert.match(form(), /Remove memory[\s\S]*Remove "Pairing tokens" \(mem_fact\) from what GatPi-Harness remembers about[\s│]+proj\? It is not kept anywhere else\./);
	ui.press("n");
	assert.equal(stored().length, 2);
	ui.press("D", "y");
	await eventually(() => assert.match(footer(), /✓ memory removed from proj/), 2000);
	assert.deepEqual(stored().map((entry) => entry.title), ["Release rule"]);
	assert.deepEqual(titles(), ["Release rule"]);
});
