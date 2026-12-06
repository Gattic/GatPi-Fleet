import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { release, tmpdir, type } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseGpuQuery } from "../src/manager/collectors/gpu.ts";
import { machineInfo, osReleaseName } from "../src/manager/collectors/machine.ts";
import { dismissalName } from "../src/manager/dismissals.ts";
import { Series } from "../src/manager/model/series.ts";
import { deriveStatus, STALL_MS } from "../src/manager/model/status.ts";
import type { ResourceSample } from "../src/manager/collectors/procs.ts";
import { rowLabel, SAMPLE_MS, Store } from "../src/manager/model/store.ts";
import { LANE } from "../src/manager/model/status.ts";
import { ManagerRuntime } from "../src/manager/runtime.ts";
import { emptyUsage, type SessionState } from "../src/protocol/index.ts";

const NOW = 1_800_000_000_000;

function bridge(overrides: Partial<SessionState> = {}): SessionState {
	return {
		pid: 1,
		cwd: "/p",
		sessionId: "s",
		instanceId: "instance",
		phase: "idle",
		phaseSince: NOW - 1000,
		lastEventAt: NOW - 1000,
		usage: { direct: emptyUsage(), indirect: emptyUsage() },
		usageMinutes: [],
		tools: [],
		timeline: [],
		models: [],
		asks: [],
		prompts: [],
		slashCommands: [],
		...overrides,
	};
}

test("deriveStatus distinguishes the states the board shows", () => {
	const status = (state: Partial<SessionState>, extra: { cpu?: number; connected?: boolean; exitedAt?: number; childProcesses?: number } = {}) =>
		deriveStatus({ bridge: bridge(state), connected: extra.connected ?? true, cpu: extra.cpu ?? 0, childProcesses: extra.childProcesses ?? 0, exitedAt: extra.exitedAt }, NOW).kind;
	assert.equal(status({}), "ready", "fresh session that never ran");
	assert.equal(status({ lastSettledAt: NOW - 5000 }), "needs-you");
	assert.deepEqual(deriveStatus({ bridge: bridge({ phase: "working", approvals: [{ id: "a", title: "Policy approval required", since: NOW - 4000, expiresAt: NOW + 60_000 }] }), connected: true, cpu: 0, childProcesses: 0 }, NOW), { kind: "needs-you", label: "approval", since: NOW - 4000 }, "a blocked tool call points at the session that waits for a decision");
	assert.equal(status({ phase: "working", approvals: [{ id: "a", title: "x", since: NOW, expiresAt: NOW + 1 }, { id: "b", title: "y", since: NOW + 1, expiresAt: NOW + 2 }] }), "needs-you");
	// The tool that asked the person a question is running, but the session waits on them, however long it has been quiet.
	const asked = { phase: "working" as const, activity: { kind: "tool" as const, tool: "acp_tool", since: NOW - STALL_MS - 1 }, lastEventAt: NOW - STALL_MS - 1 };
	const question = (id: string, since: number) => ({ id, text: "Which package manager?", options: ["1. npm", "2. pnpm"], since });
	assert.deepEqual(deriveStatus({ bridge: bridge({ ...asked, questions: [question("q1", NOW - 3000)] }), connected: true, cpu: 0, childProcesses: 0 }, NOW), { kind: "needs-you", label: "needs you", since: NOW - 3000 }, "a question points at the session that waits for the person, not at the tool that asked");
	assert.deepEqual(deriveStatus({ bridge: bridge({ ...asked, questions: [question("q1", NOW - 3000), question("q2", NOW - 2000)] }), connected: true, cpu: 0, childProcesses: 0 }, NOW), { kind: "needs-you", label: "needs you", since: NOW - 3000 }, "a batch waits since its first question");
	assert.deepEqual(deriveStatus({ bridge: bridge({ ...asked, questions: undefined }), connected: true, cpu: 1, childProcesses: 0 }, NOW).label, "acp_tool", "once answered, the tool is working again");
	assert.equal(status({ phase: "working", activity: { kind: "tool", tool: "bash", since: NOW } }), "working");
	assert.equal(status({ phase: "working", lastEventAt: NOW - STALL_MS - 1, activity: { kind: "tool", tool: "bash", since: NOW - STALL_MS - 1 } }), "stalled", "a quiet tool with no CPU may need attention");
	assert.equal(status({ phase: "working", lastEventAt: NOW - STALL_MS - 1, activity: { kind: "tool", tool: "bash", since: NOW - STALL_MS - 1 } }, { cpu: 2 }), "working", "long tool runs that use CPU are not stalls");
	assert.equal(status({ phase: "working", lastEventAt: NOW - STALL_MS - 1, activity: { kind: "tool", tool: "bash", detail: "sleep 300", since: NOW - STALL_MS - 1 } }, { childProcesses: 1 }), "working", "a quiet command such as sleep keeps a child process alive");
	assert.equal(status({ phase: "working", rateLimited: { at: NOW - 1000 } }), "rate-limited");
	assert.equal(status({ lastSettledAt: NOW, lastError: { message: "overloaded", at: NOW } }), "error");
	assert.equal(status({}, { connected: false }), "connecting");
	assert.equal(status({}, { exitedAt: NOW }), "exited");
	assert.equal(deriveStatus({ connected: false, cpu: 0, childProcesses: 0 }, NOW).kind, "unbridged");
	const working = deriveStatus({ bridge: bridge({ phase: "working", activity: { kind: "tool", tool: "build_project", since: NOW - 4000 } }), connected: true, cpu: 1, childProcesses: 0 }, NOW);
	assert.deepEqual(working, { kind: "working", label: "build_project", since: NOW - 4000 });
});

test("remote model work is not stalled merely because events and local CPU are quiet", () => {
	for (const kind of [undefined, "model", "thinking", "writing", "compacting", "summarizing", "continuing"] as const) {
		const since = NOW - STALL_MS * 10;
		const state = bridge({ phase: "working", phaseSince: since, lastEventAt: since, activity: kind ? { kind, since } : undefined });
		assert.equal(deriveStatus({ bridge: state, connected: true, cpu: 0, childProcesses: 0 }, NOW).kind, "working", `${kind ?? "unknown"} can wait on remote work`);
	}
});

test("a quiet tool with a live child process is working, not stalled", () => {
	const store = new Store(() => {});
	const now = Date.now();
	const quiet = bridge({ pid: 10, phase: "working", lastEventAt: now - STALL_MS - 1000, activity: { kind: "tool", tool: "bash", detail: "sleep 300", since: now - STALL_MS - 1000 } });
	const host = { cpu: 0, cores: 1, memUsed: 0, memTotal: 1, load1: 0 };
	const sample = (childProcesses: number): ResourceSample => ({ directCpu: 0, indirectCpu: 0, directMem: 1, indirectMem: 1, directGpuMem: 0, indirectGpuMem: 0, consumers: [], childProcesses, background: [] });
	store.setState(10, quiet);
	store.applySample({ resources: new Map([["10", sample(1)]]), piProcesses: [{ pid: 10, startedAt: 1 }], host }, undefined, now);
	assert.equal(store.rows.get("10")?.status.kind, "working", "sleep's child process is still running");
	store.applySample({ resources: new Map([["10", sample(0)]]), piProcesses: [{ pid: 10, startedAt: 1 }], host }, undefined, now);
	assert.equal(store.rows.get("10")?.status.kind, "stalled", "no child process left: the tool may be blocked");
});

for (const kind of ["job", "subagent"] as const) {
	for (const remote of [undefined, "remote"]) {
		test(`an idle session stays working while a ${kind} runs ${remote ? "remotely" : "locally"}`, () => {
			const store = new Store(() => {});
			const now = Date.now();
			const key = remote ? `${remote}:10` : "10";
			const first = { kind, label: "first", startedAt: now - 10_000, cpu: 0, rss: 1 };
			const second = { kind, label: "second", startedAt: now - 5000, cpu: 0, rss: 1 };
			const resources: ResourceSample = { directCpu: 0, indirectCpu: 0, directMem: 1, indirectMem: 1, directGpuMem: 0, indirectGpuMem: 0, consumers: [], childProcesses: 0, background: [first, second] };
			const apply = (background: ResourceSample["background"]) => {
				const sample = { resources: new Map([["10", { ...resources, background }]]), piProcesses: [{ pid: 10, startedAt: 1 }], host: { cpu: 0, cores: 1, memUsed: 0, memTotal: 1, load1: 0 } };
				if (remote) store.applyRemoteSample(remote, sample, store.targets(remote), now);
				else store.applySample(sample, undefined, now);
			};
			store.setState(10, bridge({ pid: 10, phase: "working" }), remote);
			apply(resources.background);
			store.setState(10, bridge({ pid: 10, lastSettledAt: now }), remote);
			const row = store.rows.get(key)!;
			assert.equal(row.status.kind, "working", "settling the main agent does not mean its background work is done");
			assert.equal(row.status.since, first.startedAt);
			assert.equal(row.alertUntil, undefined, "no needs-you alert while background work is running");
			store.tick(now + STALL_MS * 2);
			assert.equal(row.status.kind, "working", "quiet detached work does not need CPU or a direct child process");
			apply([second]);
			assert.equal(row.status.kind, "working", "one background task finishing is not enough");
			assert.equal(row.lane.latest(), LANE.working);
			apply([]);
			assert.equal(row.status.kind, "needs-you", "only the final background task finishing needs attention");
			assert.ok((row.alertUntil ?? 0) > now);
			assert.equal(row.lane.latest(), LANE.waiting);
		});
	}
}

test("Series keeps the most recent samples in order", () => {
	const series = new Series(3);
	for (const value of [1, 2, 3, 4]) series.push(value);
	assert.deepEqual(series.last(), [2, 3, 4]);
	assert.deepEqual(series.last(2), [3, 4]);
	assert.equal(series.latest(), 4);
});

test("Store keeps stable slots and gives a recycled session its predecessor's slot", () => {
	const store = new Store(() => {});
	store.setState(10, bridge({ pid: 10, sty: "1.a" }));
	store.setState(20, bridge({ pid: 20, sty: "2.b" }));
	store.setState(30, bridge({ pid: 30, sty: "3.c" }));
	assert.deepEqual(store.ordered().map((row) => row.slot), [1, 2, 3]);
	store.bye(20, "quit");
	store.expectLaunch("pi-b", 2, "20");
	store.setState(40, bridge({ pid: 40, sty: "4.pi-b" }));
	assert.equal(store.rows.has("20"), false, "the exited row is replaced");
	assert.equal(store.rows.get("40")?.slot, 2);
	store.setState(50, bridge({ pid: 50, sty: "5.e" }));
	assert.equal(store.rows.get("50")?.slot, 4);
});

test("Store raises an alert when a session starts needing the user", () => {
	const store = new Store(() => {});
	store.setState(10, bridge({ pid: 10, phase: "working" }));
	assert.equal(store.rows.get("10")?.alertUntil, undefined);
	store.setState(10, bridge({ pid: 10, phase: "idle", lastSettledAt: Date.now() }));
	assert.ok((store.rows.get("10")?.alertUntil ?? 0) > Date.now());
	store.acknowledge("10");
	assert.equal(store.rows.get("10")?.alertUntil, undefined);
});

test("Store does not alert when connecting reveals a state, only when a session enters one", () => {
	const store = new Store(() => {});
	store.setState(10, bridge({ pid: 10, phase: "idle", lastSettledAt: Date.now() }));
	assert.equal(store.rows.get("10")?.status.kind, "needs-you");
	assert.equal(store.rows.get("10")?.alertUntil, undefined, "first contact");
	store.bye(10, "reload");
	assert.equal(store.rows.get("10")?.status.kind, "connecting");
	store.setState(10, bridge({ pid: 10, phase: "idle", lastSettledAt: Date.now() }));
	assert.equal(store.rows.get("10")?.alertUntil, undefined, "reconnect after /reload");
});

test("Store keeps each host's sessions apart: same pids, own samples, and a lost link", () => {
	const store = new Store(() => {});
	const host = { cpu: 0, cores: 1, memUsed: 0, memTotal: 1, load1: 0 };
	const busy: ResourceSample = { directCpu: 0.5, indirectCpu: 0, directMem: 1, indirectMem: 0, directGpuMem: 0, indirectGpuMem: 0, consumers: [], childProcesses: 0, background: [] };
	store.setState(10, bridge({ pid: 10, cwd: "/here" }));
	store.setState(10, bridge({ pid: 10, cwd: "/there" }), "box03");
	assert.deepEqual(store.ordered().map((row) => [row.key, rowLabel(row)]), [["10", "here"], ["box03:10", "there@box03"]]);
	assert.deepEqual(store.targets("box03"), [{ key: "10", pid: 10, sessionId: "s" }]);

	store.applyRemoteSample("box03", { resources: new Map([["10", busy]]), piProcesses: [{ pid: 10, startedAt: 1 }, { pid: 20, startedAt: 1, cwd: "/there/b" }], host }, store.targets("box03"), NOW);
	assert.equal(store.rows.get("box03:20")?.status.kind, "unbridged", "a remote pi without a bridge");
	assert.equal(store.rows.get("box03:10")?.resources?.directCpu, 0.5);
	assert.equal(store.rows.get("10")?.resources, undefined, "another host's sample leaves this machine's rows alone");

	store.hostLost("box03");
	assert.equal(store.rows.has("box03:20"), false, "unbridged rows are only known from samples");
	assert.equal(store.rows.get("box03:10")?.status.kind, "connecting");
	assert.equal(store.rows.get("10")?.status.kind, "ready");
	// Back online: the session ended meanwhile, and the first sample shows it.
	store.applyRemoteSample("box03", { resources: new Map(), piProcesses: [], host }, store.targets("box03"), NOW);
	assert.equal(store.rows.get("box03:10")?.status.kind, "exited");

	// A remote sample answers for the rows it was asked about: a session that appeared and
	// reloaded while it was in flight is not taken for exited.
	const asked = store.targets("box03");
	store.setState(40, bridge({ pid: 40 }), "box03");
	store.disconnect(40, true, "box03");
	store.applyRemoteSample("box03", { resources: new Map(), piProcesses: [], host }, asked, NOW);
	assert.equal(store.rows.get("box03:40")?.status.kind, "connecting");

	store.setState(30, bridge({ pid: 30 }), "box03");
	store.disconnect(30, true, "box03");
	assert.equal(store.rows.get("box03:30")?.status.kind, "connecting", "a live pi reconnects after /reload");
	store.disconnect(30, false, "box03");
	assert.equal(store.rows.get("box03:30")?.status.kind, "exited");
});

test("a launch is claimed only by a session on the host it was launched on", () => {
	const store = new Store(() => {});
	store.setState(10, bridge({ pid: 10, sty: "1.a" }), "box03");
	store.bye(10, "quit", "box03");
	store.expectLaunch("pi-proj-1234abcd", 1, "box03:10", "box03");
	// The same screen name elsewhere (here, or on another host) is someone else's session.
	store.setState(20, bridge({ pid: 20, sty: "2.pi-proj-1234abcd" }));
	store.setState(20, bridge({ pid: 20, sty: "2.pi-proj-1234abcd" }), "box01");
	assert.ok(store.rows.has("box03:10"), "the exited row stays until its replacement arrives");
	assert.notEqual(store.rows.get("20")?.slot, 1);
	store.setState(30, bridge({ pid: 30, sty: "3.pi-proj-1234abcd" }), "box03");
	assert.equal(store.rows.has("box03:10"), false);
	assert.equal(store.rows.get("box03:30")?.slot, 1);
});

test("an exited session dismissed in the dashboard or the gateway leaves both, and nothing else does", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-dismiss-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	// Separate processes with their own stores, sharing this user's runtime directory.
	const [dashboard, gateway] = ["dashboard", "gateway"].map((name) => new ManagerRuntime({ agent: join(root, "agent"), runtimeDir: join(root, "run"), cacheDir: join(root, name), hosts: ["box03"] }));
	t.after(() => Promise.all([dashboard.close(), gateway.close()]));
	for (const { store } of [dashboard, gateway]) {
		store.setState(10, bridge({ pid: 10, instanceId: "a" }));
		store.setState(20, bridge({ pid: 20, instanceId: "b" }));
		store.setState(10, bridge({ pid: 10, instanceId: "a" }), "box03");
		store.bye(10, "quit");
		store.bye(10, "quit", "box03");
	}
	const keys = (runtime: ManagerRuntime) => [...runtime.store.rows.keys()].sort();

	await assert.rejects(dashboard.dismiss(dashboard.store.rows.get("20")!), /still running/);
	await dashboard.dismiss(dashboard.store.rows.get("10")!);
	assert.deepEqual(keys(dashboard), ["20", "box03:10"]);
	gateway.releaseDismissed();
	assert.deepEqual(keys(gateway), ["20", "box03:10"], "the same pid on another host is another session");

	await gateway.dismiss(gateway.store.rows.get("box03:10")!);
	dashboard.releaseDismissed();
	assert.deepEqual(keys(dashboard), ["20"]);

	// A later pi with the same pid is a new incarnation: the old dismissal does not hide it.
	dashboard.store.setState(10, bridge({ pid: 10, instanceId: "c" }));
	dashboard.store.bye(10, "quit");
	dashboard.releaseDismissed();
	assert.deepEqual(keys(dashboard), ["10", "20"]);
});

test("a dismissal releases a disconnected row whose host went offline before its bye arrived", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-dismiss-offline-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const [dashboard, gateway] = ["dashboard", "gateway"].map((name) => new ManagerRuntime({ agent: join(root, "agent"), runtimeDir: join(root, "run"), cacheDir: join(root, name), hosts: ["box03"] }));
	t.after(() => Promise.all([dashboard.close(), gateway.close()]));
	// The dashboard saw the remote session exit gracefully; the gateway's own relay dropped before the bye.
	for (const { store } of [dashboard, gateway]) store.setState(30, bridge({ pid: 30, sessionId: "s30", instanceId: "i30" }), "box03");
	dashboard.store.bye(30, "quit", "box03");
	gateway.store.hostLost("box03");
	assert.equal(gateway.store.rows.get("box03:30")?.exitedAt, undefined, "the gateway only knows the session is disconnected");

	await dashboard.dismiss(dashboard.store.rows.get("box03:30")!);
	gateway.releaseDismissed();
	assert.equal(gateway.store.rows.has("box03:30"), false, "the dismissal names that run, so the phone drops it too");

	// The same run reconnecting is running: its dismissal must not keep hiding it.
	gateway.store.setState(30, bridge({ pid: 30, sessionId: "s30", instanceId: "i30" }), "box03");
	gateway.releaseDismissed();
	assert.ok(gateway.store.rows.get("box03:30")?.connected);
});

test("dismissing an interrupted suggestion records that run for processes still holding its row", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-dismiss-recovery-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const [dashboard, gateway] = ["dashboard", "gateway"].map((name) => new ManagerRuntime({ agent: join(root, "agent"), runtimeDir: join(root, "run"), cacheDir: join(root, name) }));
	t.after(() => Promise.all([dashboard.close(), gateway.close()]));
	// This dashboard started after the crash and has no row; the gateway saw the session run and exit.
	gateway.store.setState(40, bridge({ pid: 40, sessionId: "s40", instanceId: "i40" }));
	gateway.store.bye(40, "quit");
	assert.equal(dashboard.store.rows.has("40"), false);

	await dashboard.dismissInterrupted({ version: 1, pid: 40, instanceId: "i40", processIdentity: "dead", sessionId: "s40", sessionFile: "/sessions/x.jsonl", cwd: "/p", startedAt: NOW });
	gateway.releaseDismissed();
	assert.equal(gateway.store.rows.has("40"), false, "the phone drops the exited row the suggestion stood for");
});

test("a host's relay report releases a remote row it dismissed", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-remote-dismiss-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const runtime = new ManagerRuntime({ agent: join(root, "agent"), runtimeDir: join(root, "run"), cacheDir: join(root, "cache"), hosts: ["box"], relay: () => ["true"] });
	t.after(() => runtime.close());
	const remote = runtime.network.remotes.get("box")!;
	runtime.store.setState(10, bridge({ pid: 10, instanceId: "a" }), "box");
	runtime.store.bye(10, "quit", "box");
	// The host names its runs without the host prefix; its relay reports the dismissal's file name.
	remote.dismissed = new Set([dismissalName("10:s:a")]);
	runtime.releaseDismissed();
	assert.equal(runtime.store.rows.has("box:10"), false);

	// The same pid and run on this machine is another session: that host's dismissal does not hide it.
	runtime.store.setState(10, bridge({ pid: 10, instanceId: "a" }));
	runtime.store.bye(10, "quit");
	runtime.releaseDismissed();
	assert.equal(runtime.store.rows.has("10"), true);

	// A connected session is running; a stale dismissal never hides it.
	runtime.store.setState(20, bridge({ pid: 20, instanceId: "b" }), "box");
	remote.dismissed.add(dismissalName("20:s:b"));
	runtime.releaseDismissed();
	assert.equal(runtime.store.rows.has("box:20"), true);
});

test("Store fills a new row's activity lane from the bridge's timeline", () => {
	const store = new Store(() => {});
	const now = Date.now();
	const minute = 60_000;
	store.setState(10, bridge({ pid: 10, timeline: [{ at: now - 30 * minute, state: "idle" }, { at: now - 20 * minute, state: "working" }, { at: now - 5 * minute, state: "waiting" }] }));
	const lane = store.rows.get("10")?.lane.last() ?? [];
	const count = (state: number) => lane.filter((value) => value === state).length;
	const samples = (minutes: number) => (minutes * minute) / SAMPLE_MS;
	assert.ok(Math.abs(lane.length - samples(30)) <= 1, `30 minutes of samples (${lane.length})`);
	assert.equal(count(LANE.idle), samples(10));
	assert.equal(count(LANE.working), samples(15));
	assert.ok(Math.abs(count(LANE.waiting) - samples(5)) <= 1);

	const before = lane.length;
	store.setState(10, bridge({ pid: 10, timeline: [{ at: now - 50 * minute, state: "working" }] }));
	assert.equal(store.rows.get("10")?.lane.length, before, "later states do not rebuild the lane");
});

test("parseGpuQuery sums devices and per-process VRAM, and names each device's model", () => {
	const sample = parseGpuQuery("37, 1024, 4096, NVIDIA GeForce GTX 1050 with Max-Q Design\n", "1234, 512\n1234, 128\n99, 64\n");
	assert.equal(sample.utilization, 0.37);
	assert.equal(sample.memUsed, 1024 * 1024 * 1024);
	assert.equal(sample.processes.get(1234), 640 * 1024 * 1024);
	assert.deepEqual(sample.names, ["NVIDIA GeForce GTX 1050 with Max-Q Design"]);
	// A device that does not report a figure counts as none of it, and a comma in a model moves no figure.
	const two = parseGpuQuery("10, 100, 200, NVIDIA RTX A6000\n30, [N/A], 200, Vendor, Inc. Model X\n", "");
	assert.deepEqual(two.names, ["NVIDIA RTX A6000", "Vendor, Inc. Model X"]);
	assert.equal(two.utilization, 0.2);
	assert.equal(two.memUsed, 100 * 1024 * 1024);
	assert.equal(two.memTotal, 400 * 1024 * 1024);
});

test("a machine says what it is: its system, kernel, architecture, processor and when it started", () => {
	assert.equal(osReleaseName('NAME="Fedora Linux"\nPRETTY_NAME="Fedora Linux 44 (Workstation Edition)"\nID=fedora\n'), "Fedora Linux 44 (Workstation Edition)");
	assert.equal(osReleaseName("ID=alpine\nPRETTY_NAME=Alpine\n"), "Alpine", "a value needs no quotes");
	assert.equal(osReleaseName("NAME=Linux\n"), undefined, "a system that gives itself no name has none");
	const now = Date.now();
	const info = machineInfo(now);
	assert.ok(info.os, "the system has a name");
	assert.equal(info.kernel, `${type()} ${release()}`);
	assert.match(info.arch, /^[a-z0-9_]+$/);
	assert.notEqual(info.cpu, "unknown", "a processor without a model has none, not a placeholder");
	assert.ok(info.bootedAt < now, "it started before it was asked");
});
