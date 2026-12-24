// pi-dash-relay and RemoteHost end to end, with the relay as a local child process in place of ssh.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sessionDirName } from "../src/manager/actions/sessions.ts";
import { dismissalName } from "../src/manager/dismissals.ts";
import { WorkMonitor } from "../src/manager/jobs/monitor.ts";
import type { MemoryDraft } from "../src/manager/memory/change.ts";
import { MemoryMonitor } from "../src/manager/memory/monitor.ts";
import { ResponseIndex } from "../src/manager/memory/responses.ts";
import { Store } from "../src/manager/model/store.ts";
import { UncertainCommandError } from "../src/manager/collectors/bridges.ts";
import { machineInfo } from "../src/manager/collectors/machine.ts";
import { type HostStatus, RemoteHost, type RemoteEvents } from "../src/manager/remote/host.ts";
import { loadHosts, saveHosts, shellQuote, sshCommand } from "../src/manager/remote/hosts.ts";
import type { UsageDelta } from "../src/manager/usage/types.ts";
import { UsageIndex } from "../src/manager/usage/usage-index.ts";
import { type ClientMessage, emptyUsage, encodeMessage, LineDecoder, PROTOCOL_VERSION, type QueryMessage, type SessionState, socketPath } from "../src/protocol/index.ts";
import { chunkUsage, type GitMethod, RELAY_VERSION } from "../src/relay/protocol.ts";
import { RecoveryJournal } from "../src/manager/recovery.ts";
import { ManagerRuntime } from "../src/manager/runtime.ts";
import { posixTest } from "./platform.ts";

const test = posixTest("bridges listen on unix sockets");

const RELAY = fileURLToPath(new URL("../src/relay/main.ts", import.meta.url));

async function until<T>(check: () => T | false | undefined, timeout = 8000): Promise<T> {
	const end = Date.now() + timeout;
	while (Date.now() < end) {
		const result = check();
		if (result) return result;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	throw new Error("test condition timed out");
}

function recorder() {
	const states: SessionState[] = [];
	const log: string[] = [];
	const usage: UsageDelta[] = [];
	const events: RemoteEvents = {
		onState: (_pid, state) => states.push(state),
		onBye: (pid, reason) => log.push(`bye ${pid} ${reason}`),
		onDisconnect: (pid, alive) => log.push(`disconnect ${pid} ${alive ? "alive" : "dead"}`),
		onIncompatible: (pid, version) => log.push(`incompatible ${pid} v${version}`),
		onUsage: (delta) => usage.push(delta),
		onLost: () => log.push("lost"),
	};
	return { states, log, usage, events };
}

test("a remote host's bridges, samples, listings and commands go through the relay", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-relay-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const runtime = join(root, "run");
	const agent = join(root, "agent");
	const project = join(root, "project");
	mkdirSync(join(runtime, "pi-dash"), { recursive: true, mode: 0o700 });
	mkdirSync(project);
	const sessionDir = join(agent, "sessions", sessionDirName(project));
	mkdirSync(sessionDir, { recursive: true });
	writeFileSync(join(sessionDir, "a.jsonl"), `${JSON.stringify({ type: "session", version: 3, id: "a", timestamp: new Date().toISOString(), cwd: project })}\n`);

	// A bridge of this (live) process on the "remote" host.
	const state: SessionState = { pid: process.pid, cwd: project, sessionFile: join(sessionDir, "a.jsonl"), sessionId: "session", instanceId: "one", phase: "idle", phaseSince: 1, lastEventAt: 1, usage: { direct: emptyUsage(), indirect: emptyUsage() }, usageMinutes: [], tools: [], timeline: [], models: ["p/m"], asks: [], prompts: [], slashCommands: [], lastSaid: "hello" };
	const received: ClientMessage[] = [];
	let bridgeSocket: Socket | undefined;
	const bridge: Server = createServer((socket) => {
		bridgeSocket = socket;
		socket.write(encodeMessage({ type: "hello", version: PROTOCOL_VERSION, instanceId: "test" }));
		socket.write(encodeMessage({ type: "snapshot", state }));
		const decoder = new LineDecoder();
		socket.setEncoding("utf8");
		socket.on("data", (chunk: string) => {
			for (const message of decoder.push(chunk) as (ClientMessage | QueryMessage)[]) {
				if (message.type === "query") {
					socket.write(encodeMessage({ type: "result", id: message.id, ok: true, value: { leafId: "a1", matched: 1, rows: [{ id: "a1", parent: null, kind: "user", text: `${message.query.kind} \x1b[31mhi` }] } }));
					continue;
				}
				received.push(message);
				const failed = message.command.kind === "abort";
				socket.write(encodeMessage({ type: "ack", id: message.id, ok: !failed, error: failed ? "nothing to abort" : undefined }));
			}
		});
		socket.on("error", () => {});
	});
	await new Promise<void>((resolve) => bridge.listen(socketPath(process.pid, join(runtime, "pi-dash")), resolve));
	t.after(() => bridge.close());

	const { states, log, events } = recorder();
	const bin = join(root, "bin"); mkdirSync(bin);
	writeFileSync(join(bin, "screen"), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "Screen version 4.09.01 (GNU)"; exit 0; fi\nif [ "$1" = "-c" ]; then shift 6; exec "$@"; fi\n', { mode: 0o700 });
	const launchRecord = join(root, "started");
	writeFileSync(join(bin, "pi"), `#!/bin/sh\nprintf '%s\\n' "$PI_DASH_TRUST_FOLDER" >> '${launchRecord}'\n`, { mode: 0o700 });
	const remote = new RemoteHost("box", events, ["env", `PATH=${bin}:${process.env.PATH}`, `XDG_RUNTIME_DIR=${runtime}`, `XDG_CONFIG_HOME=${join(root, "config")}`, `XDG_CACHE_HOME=${join(root, "cache")}`, `PI_CODING_AGENT_DIR=${agent}`, process.execPath, RELAY]);
	t.after(() => remote.close());
	remote.start();
	await until(() => remote.status.kind === "online" && states.length);
	assert.equal(states[0].lastSaid, "hello");
	assert.ok(remote.isConnected(process.pid));
	// The relay says what its host is when it greets: here, this machine.
	const local = machineInfo();
	assert.deepEqual({ ...remote.machine, bootedAt: local.bootedAt }, local);
	assert.ok(Math.abs(remote.machine!.bootedAt - local.bootedAt) < 60_000, "and it started when this machine did");

	// Later states travel as patches against the last one.
	bridgeSocket!.write(encodeMessage({ type: "patch", changes: { phase: "working", lastSaid: null } }));
	await until(() => states.length === 2);
	assert.equal(states[1].phase, "working");
	assert.equal(states[1].lastSaid, undefined);
	assert.deepEqual(states[1].models, ["p/m"], "unchanged fields stay");

	await remote.send(states[1], { kind: "prompt", text: "hi", deliverAs: "steer" });
	assert.deepEqual(received.at(-1)?.command, { kind: "prompt", text: "hi", deliverAs: "steer" });
	assert.equal(received.at(-1)?.target.instanceId, "one");
	await assert.rejects(remote.send(states[1], { kind: "abort" }), (error: Error) => error.message === "nothing to abort" && !(error instanceof UncertainCommandError));
	await assert.rejects(remote.send({ ...states[1], instanceId: "old" }, { kind: "abort" }), /session changed/);

	// A question to a session is answered by its bridge, through the relay; its text is drawn here, so without controls.
	assert.deepEqual(await remote.query(states[1], { kind: "tree", filter: "default" }), { leafId: "a1", matched: 1, rows: [{ id: "a1", parent: null, kind: "user", text: "tree hi" }] });
	await assert.rejects(remote.query({ ...states[1], instanceId: "old" }, { kind: "tree", filter: "default" }), /session changed/);

	const sample = await remote.sample([{ key: String(process.pid), pid: process.pid, sessionId: "session" }]);
	assert.ok(sample.resources.get(String(process.pid)), "a live target has resources");
	assert.ok(sample.host.memTotal > 0);
	assert.ok(remote.vitals);

	// The host's background work: records and a job's log, of its open sessions' projects and nothing else.
	const jobs = join(project, ".pi", "jobs");
	mkdirSync(jobs, { recursive: true });
	const jobId = `job-${Date.now().toString(36)}-0a1b`;
	writeFileSync(join(jobs, `${jobId}.json`), JSON.stringify({ jobId, name: "remote-build", command: "make\x1b[2J all", pid: 1, startedAt: new Date().toISOString() }));
	writeFileSync(join(jobs, `${jobId}.exit`), "2\n");
	writeFileSync(join(jobs, `${jobId}.log`), "compiling\nerror: boom\n");
	writeFileSync(join(root, "secret.log"), "not a job's log");
	const records = await remote.request("work", { cwds: [project, root, "/"] });
	assert.deepEqual(records.map((record) => [record.cwd, record.name, record.detail, record.outcome, record.exitCode]), [[project, "remote-build", "make all", "failed", 2]]);
	assert.equal(await remote.request("workLog", { cwd: project, id: jobId, bytes: 1000 }), "compiling\nerror: boom\n");
	await assert.rejects(remote.request("workLog", { cwd: root, id: jobId, bytes: 1000 }), /no open session in this project/, "a relay is not a way to read other directories");
	await assert.rejects(remote.request("workLog", { cwd: project, id: "../../secret", bytes: 1000 }), /not a job id/);
	// The dashboard's monitor asks the relay like it reads this machine's files.
	const store = new Store(() => {});
	store.setState(process.pid, state, "box");
	const monitor = new WorkMonitor({ store, remotes: new Map([["box", remote]]) });
	const target = { host: "box", cwd: project, id: jobId };
	monitor.poll(Date.now(), target);
	await until(() => monitor.recordsOf("box", project).length === 1 && monitor.log(target).text);
	assert.deepEqual(monitor.recordsOf("box", project).map((record) => [record.name, record.exitCode]), [["remote-build", 2]]);
	assert.equal(monitor.log(target).text, "compiling\nerror: boom\n");

	// The host's memories of a project: found and recalled there like this machine's, and of no directory pi has not run in.
	const remembered = (id: string, type: string, title: string, content: string) => ({
		id, type, title, content, kind: "memory", tags: [], symbols: [], paths: [], createdAt: Date.now() - 60_000, updatedAt: Date.now() - 60_000, lastAccessedAt: Date.now() - 60_000, expiresAt: null,
		confidence: 0.8, verification: "verified", provenance: { source: "user" }, usageFrequency: 0, architectureWeight: 0.5, speculative: false,
	});
	const memoryFile = { version: 1, entries: [remembered("mem_1", "semantic", "Relay protocol", "A change to the relay\x1b[2J messages bumps its version."), remembered("mem_2", "episodic", "Debugging attempt", "The gateway refused an old device token.")] };
	for (const directory of [project, root]) {
		mkdirSync(join(directory, ".pi", "cognitive-automation"), { recursive: true });
		writeFileSync(join(directory, ".pi", "cognitive-automation", "cognitive-memory.json"), JSON.stringify(memoryFile));
	}
	const finding = { mode: "find", text: "relay", filters: {}, sort: "newest", offset: 0, limit: 10 } as const;
	const found = await remote.request("memories", { cwd: project, query: finding });
	assert.deepEqual([found.total, found.matched, found.rows.map((row) => [row.title, row.content])], [2, 1, [["Relay protocol", "A change to the relay messages bumps its version."]]]);
	assert.deepEqual(found.facets.type, [{ value: "semantic", count: 1 }]);
	const recalled = await remote.request("memories", { cwd: project, query: { mode: "recall", text: "why did the gateway refuse the token", scope: "command" } });
	assert.deepEqual(recalled.rows.map((row) => [row.title, row.factors!.semantic > 0]), [["Relay protocol", false], ["Debugging attempt", true]], "scored by the host as its sessions score them: a verified note outranks a turn that shares the prompt's words");
	assert.ok(recalled.rows[0].score! > recalled.rows[1].score! && recalled.rows[1].score! > 0);
	await assert.rejects(remote.request("memories", { cwd: root, query: finding }), /pi has not run in this project on this host/, "a relay is not a way to read other directories");
	await assert.rejects(remote.request("memories", { cwd: "project", query: finding }), /pi has not run in this project on this host/);
	const memories = new MemoryMonitor(new Map([["box", remote]]), new ResponseIndex({ sessionRoot: join(agent, "sessions") }));
	const remoteProject = { host: "box", cwd: project };
	memories.poll(Date.now(), remoteProject, finding);
	assert.deepEqual(memories.view(remoteProject), { page: undefined, pending: true, error: undefined }, "the answer is on its way");
	assert.deepEqual((await until(() => memories.view(remoteProject).page)).rows.map((row) => row.id), ["mem_1"]);
	assert.equal(memories.view(remoteProject).pending, false);
	// Another list keeps the rows in view until the host answers; a recall does not pass a list off as recalled.
	memories.poll(Date.now(), remoteProject, { ...finding, text: "gateway" });
	assert.deepEqual([memories.view(remoteProject).page?.rows.map((row) => row.id), memories.view(remoteProject).pending], [["mem_1"], true]);
	memories.poll(Date.now(), remoteProject, { mode: "recall", text: "relay", scope: "command" });
	assert.deepEqual(memories.view(remoteProject), { page: undefined, pending: true, error: undefined });
	assert.deepEqual((await until(() => memories.view(remoteProject).page)).rows.map((row) => typeof row.score), ["number", "number"]);

	// Changing them: the host's open session of the project takes the change in its own copy, when its harness can.
	const note: MemoryDraft = { type: "semantic", title: "Remote note", content: "Written from the dashboard.", tags: ["note"], verification: "verified", confidence: 0.9 };
	await assert.rejects(remote.request("changeMemory", { cwd: project, change: { kind: "add", draft: note } }), /would overwrite the change: update its GatPi-Harness and \/reload it, or close it/);
	const commandsBefore = received.length;
	bridgeSocket!.write(encodeMessage({ type: "patch", changes: { memoryWriter: true } }));
	await until(() => states.at(-1)?.memoryWriter);
	const noted = (await remote.request("changeMemory", { cwd: project, change: { kind: "add", draft: note } }))!;
	assert.deepEqual([noted.title, noted.source, noted.tags], ["Remote note", "user", ["note"]]);
	const asked = received.slice(commandsBefore).map((message) => message.command);
	assert.deepEqual(asked.map((command) => command.kind), ["memory"], "the session is asked once, and nothing before it could take the change");
	assert.deepEqual(asked[0].kind === "memory" && asked[0].change.kind === "put" && [asked[0].change.entry.id, asked[0].change.entry.content], [noted.id, "Written from the dashboard."]);
	assert.equal(JSON.parse(readFileSync(join(project, ".pi", "cognitive-automation", "cognitive-memory.json"), "utf8")).entries.length, 2, "the session saves its copy; the relay leaves the file to it");
	await assert.rejects(remote.request("changeMemory", { cwd: project, change: { kind: "remove", id: "mem_1", updatedAt: 1 } }), /changed after the list was read/);
	// A project of the host without an open session has its file changed there; a directory pi has not run in is refused.
	const idle = join(root, "idle-project");
	mkdirSync(join(idle, ".pi", "cognitive-automation"), { recursive: true });
	mkdirSync(join(agent, "sessions", sessionDirName(idle)));
	writeFileSync(join(idle, ".pi", "cognitive-automation", "cognitive-memory.json"), JSON.stringify(memoryFile));
	// A change is checked against its own memory as it was listed, and the two were not stamped by one reading of the clock.
	const writtenAt = new Map((await remote.request("memories", { cwd: idle, query: { ...finding, text: "" } })).rows.map((row) => [row.id, row.updatedAt]));
	const rewritten = (await remote.request("changeMemory", { cwd: idle, change: { kind: "update", id: "mem_2", updatedAt: writtenAt.get("mem_2")!, draft: { ...note, type: "episodic", title: "Debugging attempt", content: "The gateway refused a revoked device token." } } }))!;
	assert.deepEqual([rewritten.id, rewritten.content, rewritten.source], ["mem_2", "The gateway refused a revoked device token.", "user"]);
	assert.equal(await remote.request("changeMemory", { cwd: idle, change: { kind: "remove", id: "mem_1", updatedAt: writtenAt.get("mem_1")! } }), null);
	assert.deepEqual((await remote.request("memories", { cwd: idle, query: { ...finding, text: "" } })).rows.map((row) => [row.id, row.content]), [["mem_2", "The gateway refused a revoked device token."]]);
	// An assistant turn the harness keeps as a hash is found and shown by its text, read from whichever of the host's
	// session logs has it: here one of the project's old path, which lists no project.
	const reply = "Paired the phone again after its device token was revoked.";
	mkdirSync(join(agent, "sessions", "--old-path--"));
	writeFileSync(join(agent, "sessions", "--old-path--", "turns.jsonl"), `${JSON.stringify({ type: "message", id: "m1", parentId: null, timestamp: new Date().toISOString(), message: { role: "assistant", content: [{ type: "text", text: reply }] } })}\n`);
	const kept = `Assistant response metadata; sha256=${createHash("sha256").update(reply).digest("hex")}; chars=${reply.length}; lines=1; bytes=${reply.length}`;
	writeFileSync(join(idle, ".pi", "cognitive-automation", "cognitive-memory.json"), JSON.stringify({ version: 1, entries: [remembered("mem_turn", "episodic", "Assistant turn", kept)] }));
	const turnFound = async () => (await remote.request("memories", { cwd: idle, query: { ...finding, text: "phone revoked" } })).rows[0];
	let turn = await turnFound();
	for (const deadline = Date.now() + 8000; !turn && Date.now() < deadline; turn = await turnFound()) await new Promise((resolve) => setTimeout(resolve, 10));
	assert.deepEqual([turn?.id, turn?.content, turn?.response], ["mem_turn", kept, { chars: reply.length, lines: 1, text: reply }]);
	await assert.rejects(remote.request("changeMemory", { cwd: root, change: { kind: "add", draft: note } }), /pi has not run in this project on this host/);
	assert.equal(received.length, commandsBefore + 1);

	const journal = new RecoveryJournal(agent, () => "old-boot:1");
	journal.track({ ...state, instanceId: "crashed-before-update" });
	await assert.rejects(remote.request("recover", { instanceId: "crashed-before-update" }), /already open/, "host must reject a live bridge even if it predates recovery tracking");
	await assert.rejects(remote.request("launch", { cwd: project, label: "duplicate", sessionFile: state.sessionFile }), /already open/);

	assert.deepEqual((await remote.request("projects", { live: [] })).map((entry) => entry.cwd), [project]);
	assert.deepEqual((await remote.request("sessions", { cwd: project })).map((entry) => entry.sessionId), ["a"]);
	await assert.rejects(remote.request("git", { method: "status", args: [root] }), /not a git repository/, "git runs on the relay's host");
	await assert.rejects(remote.request("git", { method: "constructor" as GitMethod, args: [] }), /unknown git operation/);
	await assert.rejects(remote.request("launch", { cwd: join(root, "missing"), label: "x" }), /ENOENT/);
	// A new project: the host's folders are listed to choose one, and a new one is made where its session starts.
	const here = realpathSync(root);
	const listing = await remote.request("directories", { path: root });
	assert.deepEqual([listing.path, listing.parent, listing.truncated], [here, dirname(here), false]);
	assert.ok(listing.directories.includes("project") && !listing.directories.includes("fresh"));
	await assert.rejects(remote.request("directories", { path: "project" }), /project is not an absolute path/);
	await assert.rejects(remote.request("directories", { path: join(root, "missing") }), /missing does not exist/);
	assert.match(await remote.request("launch", { cwd: join(here, "fresh"), label: "fresh", create: true, trustFolder: true }), /^pi-fresh-/);
	await remote.request("launch", { cwd: here, label: "ordinary" });
	assert.equal(readFileSync(launchRecord, "utf8"), `${join(here, "fresh")}\n\n`, "only the new folder was approved on the launch host");
	assert.ok((await remote.request("directories", { path: root })).directories.includes("fresh"));
	await assert.rejects(remote.request("launch", { cwd: join(root, "fresh"), label: "fresh", create: true }), /fresh already exists; open it instead/);
	await assert.rejects(remote.request("launch", { cwd: "fresh", label: "fresh" }), /fresh is not an absolute path/);
	await assert.rejects(remote.request("peek", { pid: "../../escape" as unknown as number, sty: "x" }), /invalid pid/, "a peek names only its own capture file");

	bridgeSocket!.destroy();
	await until(() => log.includes(`disconnect ${process.pid} alive`));
	assert.equal(remote.isConnected(process.pid), false);
	const otherFile = join(sessionDir, "other.jsonl");
	writeFileSync(otherFile, "saved transcript");
	journal.track({ ...state, sessionFile: otherFile, instanceId: "other-crash" });
	await assert.rejects(remote.request("recover", { instanceId: "other-crash" }), /no current bridge/, "a disconnected live owner makes project ownership unknown");
});

test("remote recovery discovers persisted records at relay startup and revalidates resume/dismiss requests", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-remote-recovery-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const agent = join(root, "agent");
	const file = join(root, "session.jsonl");
	writeFileSync(file, "saved transcript");
	const journal = new RecoveryJournal(agent, () => "previous-boot:1");
	journal.track({ pid: process.pid, instanceId: "killed", sessionId: "saved", sessionFile: file, cwd: root });
	const bin = join(root, "bin"); mkdirSync(bin);
	const capture = join(root, "arguments");
	writeFileSync(join(bin, "screen"), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "Screen version 4.09.01 (GNU)"; exit 0; fi\nif [ "$1" = "-ls" ]; then exit 0; fi\nprintf '%s\\n' "$@" > '${capture}'\n`, { mode: 0o700 });
	const remote = new RemoteHost("box", recorder().events, ["env", `PATH=${bin}:${process.env.PATH}`, `XDG_RUNTIME_DIR=${join(root, "run")}`, `XDG_CONFIG_HOME=${join(root, "config")}`, `XDG_CACHE_HOME=${join(root, "cache")}`, `PI_CODING_AGENT_DIR=${agent}`, process.execPath, RELAY]);
	t.after(() => remote.close());
	remote.start();
	await until(() => remote.status.kind === "online");
	await remote.sample([]);
	assert.equal(remote.interrupted[0].sessionId, "saved");
	await remote.request("recover", { instanceId: "killed" });
	assert.deepEqual(readFileSync(capture, "utf8").trim().split("\n").slice(-2), ["--session", file]);
	await assert.rejects(remote.request("recover", { instanceId: "killed" }), /launch is reserved/);
	await remote.request("dismissRecovery", { instanceId: "killed" });
	await remote.sample([]);
	assert.deepEqual(remote.interrupted, []);
	assert.equal(readFileSync(file, "utf8"), "saved transcript");
	await assert.rejects(remote.request("recover", { instanceId: "killed" }), /recovery changed/);
});

test("a host's relay reports its dismissals and records a controller's dismissal", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-relay-dismiss-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const run = join(root, "run");
	mkdirSync(join(run, "pi-dash"), { recursive: true, mode: 0o700 });
	const remote = new RemoteHost("box", recorder().events, ["env", `XDG_RUNTIME_DIR=${run}`, `XDG_CONFIG_HOME=${join(root, "config")}`, `XDG_CACHE_HOME=${join(root, "cache")}`, `PI_CODING_AGENT_DIR=${join(root, "agent")}`, process.execPath, RELAY]);
	t.after(() => remote.close());
	const dismissed = join(run, "pi-dash", "dismissed");
	// A dismissal requested before the link is up is queued, then recorded on connect.
	const queued = `${process.pid}:session:queued`;
	await remote.dismiss(queued);
	remote.start();
	await until(() => remote.status.kind === "online");
	await until(() => existsSync(join(dismissed, dismissalName(queued))));
	await remote.sample([]);
	assert.deepEqual([...remote.dismissed], [dismissalName(queued)]);

	// This host's dashboard dismissed a run: its relay reports the file name to controllers elsewhere.
	const incarnation = `${process.pid}:session:one`;
	writeFileSync(join(dismissed, dismissalName(incarnation)), "");
	await remote.sample([]);
	assert.deepEqual([...remote.dismissed].sort(), [dismissalName(incarnation), dismissalName(queued)].sort());

	// A controller elsewhere dismisses another run: the relay records it on this host.
	await remote.dismiss(`${process.pid}:session:two`);
	assert.equal(existsSync(join(dismissed, dismissalName(`${process.pid}:session:two`))), true);
});

test("a dismissal crosses machines through the run's host runtime directory", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-dismiss-cross-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	// The host's runtime directory is the shared record: both controllers run their own relay against
	// it, as a dashboard and a gateway on different machines would.
	const hostRun = join(root, "host-run");
	const dismissed = join(hostRun, "pi-dash", "dismissed");
	const command = ["env", `XDG_RUNTIME_DIR=${hostRun}`, `XDG_CONFIG_HOME=${join(root, "config")}`, `XDG_CACHE_HOME=${join(root, "cache")}`, `PI_CODING_AGENT_DIR=${join(root, "agent")}`, process.execPath, RELAY];
	const controllers = ["dashboard", "gateway"].map((name) => new ManagerRuntime({
		agent: join(root, "agent"), runtimeDir: join(root, name, "run"), cacheDir: join(root, name, "cache"),
		hosts: ["box"], relay: () => command,
	}));
	t.after(() => Promise.all(controllers.map((runtime) => runtime.close())));
	const [dashboard, gateway] = controllers;
	const exited = (pid: number, sessionId: string, instanceId: string): SessionState => ({
		pid, cwd: root, sessionId, instanceId, phase: "idle", phaseSince: 1, lastEventAt: 1,
		usage: { direct: emptyUsage(), indirect: emptyUsage() }, usageMinutes: [], tools: [], timeline: [], models: [], asks: [], prompts: [], slashCommands: [],
	});
	// Each controller holds the same exited remote row, with separate runtime directories of its own.
	for (const { store } of controllers) {
		store.setState(50, exited(50, "s50", "i50"), "box");
		store.bye(50, "quit", "box");
	}
	for (const runtime of controllers) runtime.network.remotes.get("box")!.start();
	await until(() => controllers.every((runtime) => runtime.network.remotes.get("box")!.status.kind === "online"));

	// The dashboard records the dismissal on the run's host, not only in its own runtime directory.
	await dashboard.dismiss(dashboard.store.rows.get("box:50")!);
	assert.equal(dashboard.store.rows.has("box:50"), false);
	assert.equal(existsSync(join(dismissed, dismissalName("50:s50:i50"))), true);

	// The gateway learns it from the host's relay report and releases its row too.
	const remote = gateway.network.remotes.get("box")!;
	await remote.sample([]);
	assert.deepEqual([...remote.dismissed], [dismissalName("50:s50:i50")]);
	gateway.releaseDismissed();
	assert.equal(gateway.store.rows.has("box:50"), false);

	// A run dismissed on the host itself (its local TUI) reaches a controller holding the row.
	gateway.store.setState(60, exited(60, "s60", "i60"), "box");
	gateway.store.bye(60, "quit", "box");
	writeFileSync(join(dismissed, dismissalName("60:s60:i60")), "");
	await remote.sample([]);
	gateway.releaseDismissed();
	assert.equal(gateway.store.rows.has("box:60"), false);
});

test("a remote host's relay indexes its session files and pushes their usage", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-relay-usage-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const agent = join(root, "agent");
	const project = join(root, "project");
	mkdirSync(project);
	const dir = join(agent, "sessions", sessionDirName(project));
	mkdirSync(dir, { recursive: true });
	const now = Date.now();
	const session = (id: string, cost: number) => [
		{ type: "session", version: 3, id, timestamp: new Date(now).toISOString(), cwd: project },
		{ type: "message", id: "a1", parentId: null, timestamp: new Date(now).toISOString(), message: { role: "assistant", content: [], provider: "anthropic", model: "opus", usage: { input: 100, output: 50, cacheRead: 1000, cacheWrite: 0, totalTokens: 1150, cost: { total: cost } }, stopReason: "stop", timestamp: now } },
	].map((entry) => `${JSON.stringify(entry)}\n`).join("");
	writeFileSync(join(dir, "a.jsonl"), session("remote-session", 0.5));
	const link = (cache: string) => {
		const { usage, events } = recorder();
		const remote = new RemoteHost("box", events, ["env", `XDG_RUNTIME_DIR=${join(root, "run")}`, `XDG_CONFIG_HOME=${join(root, "config")}`, `XDG_CACHE_HOME=${join(root, cache)}`, `PI_CODING_AGENT_DIR=${agent}`, process.execPath, RELAY]);
		t.after(() => remote.close());
		remote.start();
		return { remote, deltas: usage };
	};

	const first = link("cache");
	await until(() => first.deltas.some((delta) => delta.scanned));
	assert.equal(first.deltas[0].reset, true, "the first message replaces what an earlier relay delivered");
	assert.deepEqual(first.deltas.slice(1).map((delta) => delta.reset), first.deltas.slice(1).map(() => false));
	// Its session listing shows those totals beside each session, as on this machine.
	assert.deepEqual((await first.remote.request("sessions", { cwd: project })).map((entry) => [entry.sessionId, entry.tokens, entry.cost]), [["remote-session", 1150, 0.5]]);

	// Applied as pi-dash does, the host's usage is counted under its name.
	const index = new UsageIndex({ sessionRoot: "", cachePath: "", retentionMs: 0, onUpdate: () => {} });
	for (const delta of first.deltas) index.applyRemote("box", delta);
	assert.equal(index.hostScanned("box"), true);
	const [file] = [...index.files.values()];
	assert.deepEqual([index.files.size, file.host, file.sessionId, file.cwd], [1, "box", "remote-session", project]);
	assert.deepEqual([...index.byHost(0)].map(([host, total]) => [host, total.cost, total.tokens]), [["box", 0.5, 1150]]);
	assert.deepEqual([...index.byModel(0).keys()], ["anthropic/opus"]);

	// A new link (a reconnect, or a relay that lost its cache) replaces the host's usage: nothing is counted twice,
	// and a file that is gone does not linger as spend nobody will ever remove.
	first.remote.close();
	rmSync(join(dir, "a.jsonl"));
	writeFileSync(join(dir, "b.jsonl"), session("other-session", 0.25));
	const second = link("fresh-cache");
	await until(() => second.deltas.some((delta) => delta.scanned));
	assert.equal(second.deltas[0].reset, true);
	for (const delta of second.deltas) index.applyRemote("box", delta);
	assert.deepEqual([...index.files.values()].map((entry) => entry.sessionId), ["other-session"]);
	assert.deepEqual([...index.byHost(0)].map(([host, total]) => [host, total.cost]), [["box", 0.25]]);
});

test("a relay whose usage cache cannot be written still reports what it indexed", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-relay-nocache-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const agent = join(root, "agent");
	const project = join(root, "project");
	mkdirSync(project);
	const dir = join(agent, "sessions", sessionDirName(project));
	mkdirSync(dir, { recursive: true });
	const now = Date.now();
	writeFileSync(join(dir, "a.jsonl"), [
		{ type: "session", version: 3, id: "s", timestamp: new Date(now).toISOString(), cwd: project },
		{ type: "message", id: "a1", parentId: null, timestamp: new Date(now).toISOString(), message: { role: "assistant", content: [], provider: "anthropic", model: "opus", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { total: 0.25 } }, stopReason: "stop", timestamp: now } },
	].map((entry) => `${JSON.stringify(entry)}\n`).join(""));
	// A cache directory that cannot be created (its parent is a file), as on a read-only home or a full disk.
	writeFileSync(join(root, "not-a-directory"), "");
	const { usage, events } = recorder();
	const remote = new RemoteHost("box", events, ["env", `XDG_RUNTIME_DIR=${join(root, "run")}`, `XDG_CONFIG_HOME=${join(root, "config")}`, `XDG_CACHE_HOME=${join(root, "not-a-directory")}`, `PI_CODING_AGENT_DIR=${agent}`, process.execPath, RELAY]);
	t.after(() => remote.close());
	remote.start();
	// Without a cache the host would otherwise stay "indexing" for good, with no usage.
	await until(() => usage.some((delta) => delta.scanned), 6000);
	const index = new UsageIndex({ sessionRoot: "", cachePath: "", retentionMs: 0, onUpdate: () => {} });
	for (const delta of usage) index.applyRemote("box", delta);
	assert.equal(index.byHost(0).get("box")?.cost, 0.25);
});

test("usage goes out in messages that stay under the receiver's line limit", () => {
	const file = (path: string, size: number) => ({ path, kind: "session" as const, size: 1, mtimeMs: 1, offset: 1, hours: { 1: { [`m/${"x".repeat(size)}`]: { tokens: 1, cost: 1, cacheRead: 0, prompt: 0 } } } });
	const files = [file("a", 100), file("b", 100), file("c", 100), file("d", 600), file("e", 100)];
	const limit = 2.5 * JSON.stringify(files[0]).length;
	const messages = chunkUsage(files, limit);
	assert.deepEqual(messages.map((group) => group.map((entry) => entry.path)), [["a", "b"], ["c"], ["d"], ["e"]], "a file larger than the limit goes alone");
	assert.deepEqual(chunkUsage([], limit), [[]], "even nothing is one message: its flags still matter");
});

const HELLO = { type: "hello", version: RELAY_VERSION, bridge: PROTOCOL_VERSION, hostname: "box", machine: { os: "Debian GNU/Linux 13 (trixie)", kernel: "Linux 6.12.48+deb13-amd64", arch: "x86_64", cpu: "AMD EPYC 7543P 32-Core Processor", bootedAt: 1 } };

/** A stand-in relay: prints `lines` (as JSON, or raw text) and stays up for `lifeMs`. */
function fakeRelay(lines: unknown[], lifeMs: number): string[] {
	const output = lines.map((line) => `${typeof line === "string" ? line : JSON.stringify(line)}\n`).join("");
	return [process.execPath, "-e", `process.stdout.write(${JSON.stringify(output)}); setTimeout(() => {}, ${lifeMs})`];
}

function offlineError(remote: RemoteHost): string | false {
	return remote.status.kind === "offline" && remote.status.error;
}

test("a host whose relay goes away is reported lost and offline, with the reason", async (t) => {
	const { log, events } = recorder();
	const remote = new RemoteHost("box", events, fakeRelay([HELLO], 300));
	t.after(() => remote.close());
	remote.start();
	await until(() => remote.status.kind === "online");
	assert.deepEqual(remote.machine, HELLO.machine);
	const pending = assert.rejects(remote.request("projects", { live: [] }), /lost the connection to box/, "open requests fail with the link");
	const status = await until(() => remote.status.kind === "offline" && remote.status);
	assert.match((status as Extract<HostStatus, { kind: "offline" }>).error, /exited/);
	assert.equal(remote.machine, undefined, "what the machine is is not known while its link is down");
	assert.deepEqual(log, ["lost"]);
	await pending;
});

test("a relay of another version is not used and says how to update it", async (t) => {
	// A relay from before v11 does not say what its machine is; its greeting is still read for its version.
	const older = { type: "hello", version: RELAY_VERSION - 1, bridge: PROTOCOL_VERSION, hostname: "box" };
	for (const hello of [{ ...HELLO, version: RELAY_VERSION + 1 }, older]) {
		const { log, events } = recorder();
		const remote = new RemoteHost("box", events, fakeRelay([hello], 5000));
		t.after(() => remote.close());
		remote.start();
		const status = await until(() => remote.status.kind === "offline" && remote.status);
		assert.match((status as Extract<HostStatus, { kind: "offline" }>).error, new RegExp(`box runs relay v${hello.version} .* run pi-dash-host add box`));
		assert.deepEqual(log, [], "it was never online");
	}
});

test("a relay that sends something malformed, or speaks before greeting, loses its link instead of crashing pi-dash", async (t) => {
	const state = { pid: 7, cwd: "/p", sessionId: "s", instanceId: "i", phase: "idle", phaseSince: 1, lastEventAt: 1, usage: { direct: emptyUsage(), indirect: emptyUsage() }, usageMinutes: [], tools: [], timeline: [], models: [], asks: [], prompts: [], slashCommands: [] };
	const cases: [string, unknown[], boolean][] = [
		["a JSON null", [HELLO, "null"], true],
		["a snapshot for another pid", [HELLO, { type: "snapshot", pid: 8, state }], true],
		["a result without an id", [HELLO, { type: "result", ok: true, value: 1 }], true],
		["a snapshot before hello", [{ type: "snapshot", pid: 7, state }, HELLO], false],
		["a greeting that does not say what the machine is", [{ ...HELLO, machine: { ...HELLO.machine, bootedAt: "yesterday" } }], false],
		["usage that is not a number", [HELLO, { type: "usage", reset: true, scanned: true, removed: [], changed: [{ path: "/a", kind: "session", hours: { 1: { "p/m": { tokens: "many", cost: 0, cacheRead: 0, prompt: 0 } } } }] }], true],
		["usage without hours", [HELLO, { type: "usage", reset: true, scanned: true, removed: [], changed: [{ path: "/a", kind: "session" }] }], true],
		["usage in an hour that is not a number", [HELLO, { type: "usage", reset: true, scanned: true, removed: [], changed: [{ path: "/a", kind: "session", hours: { soon: { "p/m": { tokens: 1, cost: 1, cacheRead: 0, prompt: 0 } } } }] }], true],
		["usage of an unknown kind of file", [HELLO, { type: "usage", reset: true, scanned: true, removed: [], changed: [{ path: "/a", kind: "other", hours: {} }] }], true],
	];
	for (const [name, lines, wasOnline] of cases) {
		const { states, log, events } = recorder();
		const remote = new RemoteHost("box", events, fakeRelay(lines, 5000));
		t.after(() => remote.close());
		remote.start();
		assert.match(await until(() => offlineError(remote)), /box sent an invalid message/, name);
		assert.deepEqual(states, [], `${name}: nothing reached the store`);
		assert.deepEqual(log, wasOnline ? ["lost"] : [], name);
	}
});

test("text from a remote host reaches this terminal without control sequences", async (t) => {
	const state = { pid: 7, cwd: "/p", sessionId: "s", instanceId: "i", name: "\x1b]52;c;aGk=\x07\x1b[31mred\x1b[0m\r", lastSaid: "line one\n\tline two\x07", phase: "idle", phaseSince: 1, lastEventAt: 1, usage: { direct: emptyUsage(), indirect: emptyUsage() }, usageMinutes: [], tools: [], timeline: [], models: [], asks: [], prompts: [], slashCommands: [] };
	const { states, events } = recorder();
	const remote = new RemoteHost("box", events, fakeRelay([{ ...HELLO, hostname: "box\x1b[2J", machine: { ...HELLO.machine, os: "Debian\x1b[2J GNU/Linux\x07" } }, { type: "snapshot", pid: 7, state }], 5000));
	t.after(() => remote.close());
	remote.start();
	await until(() => states.length);
	assert.equal(states[0].name, "red");
	assert.equal(states[0].lastSaid, "line one\n\tline two", "newlines and tabs stay");
	assert.equal(remote.status.kind === "online" && remote.status.hostname, "box");
	assert.equal(remote.machine?.os, "Debian GNU/Linux");
});

test("usage text from a remote host reaches this terminal without control sequences", async (t) => {
	const file = { path: "/a\x1b[2J", kind: "session", cwd: "/p\x07", firstPrompt: "\x1b]52;c;aGk=\x07fix", size: 1, mtimeMs: 1, offset: 1, hours: { 1: { "anthropic/opus\x1b[31m": { tokens: 1, cost: 1, cacheRead: 0, prompt: 0 } } } };
	const { usage, events } = recorder();
	const remote = new RemoteHost("box", events, fakeRelay([HELLO, { type: "usage", reset: true, scanned: true, removed: ["/b\x1b[2J"], changed: [file] }], 5000));
	t.after(() => remote.close());
	remote.start();
	await until(() => usage.length);
	assert.equal(usage[0].changed[0].path, "/a");
	assert.equal(usage[0].changed[0].cwd, "/p");
	assert.equal(usage[0].changed[0].firstPrompt, "fix");
	assert.deepEqual(Object.keys(usage[0].changed[0].hours[1]), ["anthropic/opus"], "model names are keys, and are cleaned too");
	assert.deepEqual(usage[0].removed, ["/b"]);
});

test("a relay that stops answering loses its link", async (t) => {
	const { log, events } = recorder();
	const hung = new RemoteHost("box", events, fakeRelay([HELLO], 5000));
	t.after(() => hung.close());
	hung.start();
	await until(() => hung.status.kind === "online");
	await assert.rejects(hung.request("projects", { live: [] }, 100), /box did not answer \(projects\)/);
	assert.match(offlineError(hung) || "", /box stopped answering \(projects took over 0s\)/);
	assert.deepEqual(log, ["lost"]);
});

test("lost or timed-out git mutation replies are unknown, while git reads are failures", async (t) => {
	for (const timeout of [false, true]) {
		const remote = new RemoteHost("box", recorder().events, fakeRelay([HELLO], timeout ? 5000 : 300));
		t.after(() => remote.close()); remote.start();
		await until(() => remote.status.kind === "online");
		const mutations = ["pull", "push", "pushSetUpstream", "switchBranch"] as const;
		await Promise.all([
			...mutations.map((method) => assert.rejects(remote.request("git", { method, args: ["/project"] }, timeout ? 100 : 5000), UncertainCommandError)),
			assert.rejects(remote.request("git", { method: "status", args: ["/project"] }, 5000), (e: Error) => !(e instanceof UncertainCommandError)),
		]);
	}
});

test("a relay that never greets is dropped and tried again", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const silent = new RemoteHost("box", recorder().events, fakeRelay([], 60_000));
	silent.start();
	t.mock.timers.tick(29_999);
	assert.equal(silent.status.kind, "connecting");
	t.mock.timers.tick(1);
	assert.match(offlineError(silent) || "", /no answer from pi-dash-relay on box within 30s/);
	t.mock.timers.tick(5000);
	assert.equal(silent.status.kind, "connecting", "and it tries again");
	// While setTimeout is still mocked, so its retry timer is the one cleared.
	silent.close();
});

test("hosts.json round-trips and rejects names ssh would take as options", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-hosts-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const path = join(root, "pi-dash", "hosts.json");
	assert.deepEqual(loadHosts(path), [], "no file, no hosts");
	saveHosts(["box00", "rob@boxhome"], path);
	assert.deepEqual(loadHosts(path), ["box00", "rob@boxhome"]);
	writeFileSync(path, JSON.stringify({ hosts: ["-oProxyCommand=x"] }));
	assert.throws(() => loadHosts(path), /ssh host names/);
	assert.equal(shellQuote("it's here"), `'it'\\''s here'`);
	assert.deepEqual(sshCommand("box00", ["screen", "-rx", "1.a b"]).slice(-4), ["box00", "screen", "-rx", "'1.a b'"]);
});
