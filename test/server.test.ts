import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID, X509Certificate } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:https";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { dismissalName } from "../src/manager/dismissals.ts";
import { ManagerRuntime } from "../src/manager/runtime.ts";
import { usageReport } from "../src/server/usage.ts";
import { UncertainCommandError } from "../src/manager/collectors/bridges.ts";
import { resumeBlocked } from "../src/manager/actions/launch.ts";
import { sessionDirName } from "../src/manager/actions/sessions.ts";
import { sessionTree, treeEntryText } from "../src/bridge/tree.ts";
import { emptyUsage, encodeMessage, LineDecoder, PROTOCOL_VERSION, socketPath, type ClientMessage, type Command, type MemoryStoreChange, type QueryMessage, type SessionState } from "../src/protocol/index.ts";
import { DeviceStore } from "../src/server/auth.ts";
import { loadConfig } from "../src/server/config.ts";
import { type ApiError, CommandRequestSchema, DirectoriesRequestSchema, GitRequestSchema, launchRequest, LaunchRequestSchema, MemoriesRequestSchema, MemoryChangeRequestSchema, SubscriptionSchema } from "../src/server/contract.ts";
import { Gateway } from "../src/server/gateway.ts";
import { Receipts } from "../src/server/receipts.ts";
import { SessionGit } from "../src/server/git.ts";
import { clean, ref, sessionRef, Sessions, summary } from "../src/server/sessions.ts";
import { usageFixture } from "../scripts/usage-fixture.ts";
import { contextFixture } from "../scripts/context-fixture.ts";
import { roadmapFixture } from "../scripts/roadmap-fixture.ts";
import { memoriesFixture } from "../scripts/memories-fixture.ts";
import { TREE_LEAF, treeEntries, treeNodes } from "../scripts/tree-fixture.ts";
import { directoriesFixture } from "../scripts/directories-fixture.ts";
import { posixTest } from "./platform.ts";

const test = posixTest("bridges listen on unix sockets");

const RELAY = fileURLToPath(new URL("../src/relay/main.ts", import.meta.url));
const SERVER_MAIN = fileURLToPath(new URL("../src/server/main.ts", import.meta.url));
const LATE_ADDRESS = fileURLToPath(new URL("fixtures/late-address.ts", import.meta.url));
const DELAY_LISTEN = new URL("fixtures/delay-listen.ts", import.meta.url).href;

async function until<T>(check: () => T | false | undefined, timeout = 6000): Promise<T> {
	const end = Date.now() + timeout;
	while (Date.now() < end) { const result = check(); if (result) return result; await new Promise((resolve) => setTimeout(resolve, 10)); }
	throw new Error("test condition timed out");
}

test("HTTPS gateway authenticates, streams private projections, and never replays commands", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-dash-server-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const cert = join(dir, "cert.pem"); const key = join(dir, "key.pem");
	execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-keyout", key, "-out", cert, "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1"], { stdio: "ignore" });
	const run = join(dir, "run"); const project = join(dir, "project");
	mkdirSync(run); mkdirSync(project);
	// A memory change looks for the project's sessions again, among this machine's processes: none of them are this test's.
	const procRoot = join(dir, "proc"); mkdirSync(procRoot);
	const runtime = new ManagerRuntime({ runtimeDir: run, agent: join(dir, "agent"), cacheDir: join(dir, "cache"), procRoot });
	t.after(() => runtime.close());
	const state: SessionState = { pid: process.pid, instanceId: randomUUID(), sessionId: "session", cwd: project, phase: "idle", phaseSince: 1, lastEventAt: Date.now(), usage: { direct: emptyUsage(), indirect: emptyUsage() }, usageMinutes: [], tools: [{ id: "tool", name: "bash", detail: "npm test", arguments: '{"command":"npm test"}', result: "all green", startedAt: 1, endedAt: 2 }], timeline: [], models: ["anthropic/claude-opus"], allModels: ["anthropic/claude-opus", "openai-codex/gpt-6"], asks: [], prompts: ["private earlier\nprompt", "x".repeat(32_001), "private prompt"], slashCommands: [], lastSaid: "private reply", lastPrompt: "private prompt" };
	state.plan = roadmapFixture();
	state.context = {
		tokens: 1000, window: 200_000, percent: 0.5,
		breakdown: {
			parts: { system: 100, tools: 200, injected: 0, user: 50, assistant: 100, toolResults: 50, summary: 0 },
			unattributed: 500, totalBasis: "measured", imageTokens: 0,
			counts: { user: 1, assistant: 1, toolResults: 1, injected: 0, imageBlocks: 0 },
			compactAt: 183_616, history: [1000], at: 2,
		},
	};
	let commands = 0;
	// What the session is told to change in its own copy of the project's memories.
	const memoryChanges: MemoryStoreChange[] = [];
	// What the session is told about its tree, and the entries it answers for.
	const treeCommands: Command[] = [];
	const entries = treeEntries();
	// The model the session's prompt suggestions use; undefined stands for a session without the publisher.
	let suggestionModel: string | null | undefined = "anthropic/\x1b[31mclaude-haiku";
	let bridgeSocket: Socket;
	const bridge = createServer((s) => {
		bridgeSocket = s;
		s.write(encodeMessage({ type: "hello", version: PROTOCOL_VERSION, instanceId: "test" }));
		s.write(encodeMessage({ type: "snapshot", state }));
		const decoder = new LineDecoder(); s.setEncoding("utf8");
		s.on("data", (chunk: string) => {
			for (const m of decoder.push(chunk)) {
				const { id, query } = m as QueryMessage;
				if ((m as QueryMessage).type === "query" && query.kind === "suggestionModel") {
					s.write(encodeMessage(suggestionModel === undefined
						? { type: "result", id, ok: false, error: "prompt suggestion model unavailable; update GatPi-Harness and reload this session" }
						: { type: "result", id, ok: true, value: { model: suggestionModel } }));
					continue;
				}
				if ((m as QueryMessage).type === "query") {
					const entry = query.kind === "entry" ? entries.find((candidate) => candidate.id === query.id) : undefined;
					if (query.kind === "tree") s.write(encodeMessage({ type: "result", id, ok: true, value: sessionTree(treeNodes(entries), entries, TREE_LEAF, query.filter) }));
					else if (entry) s.write(encodeMessage({ type: "result", id, ok: true, value: treeEntryText(entry) }));
					else s.write(encodeMessage({ type: "result", id, ok: false, error: "entry no longer exists; refresh the tree" }));
					continue;
				}
				const command = m as ClientMessage;
				assert.equal(command.target.instanceId, state.instanceId);
				if (command.command.kind === "memory") memoryChanges.push(command.command.change);
				else if (command.command.kind === "tree" || command.command.kind === "label") treeCommands.push(command.command);
				else if (command.command.kind === "suggestionModel") suggestionModel = `${command.command.provider}/${command.command.id}`;
				else commands++;
				s.write(encodeMessage({ type: "ack", id: command.id, ok: true }));
			}
		});
	});
	await new Promise<void>((resolve) => bridge.listen(socketPath(process.pid, run), resolve));
	t.after(() => { bridgeSocket?.destroy(); bridge.close(); });
	runtime.hub.scan();
	await until(() => runtime.store.rows.get(String(process.pid))?.connected);
	const devices = new DeviceStore(join(dir, "devices.json"));
	const paired = devices.pair("test phone");
	const gateway = new Gateway({ listen: ["127.0.0.1"], port: 7443, urls: ["https://127.0.0.1:7443"], label: "test host", cert, key, devices: devices.path, auditDir: join(dir, "audit") }, runtime);
	await gateway.listen(0);
	t.after(() => gateway.close());
	const port = gateway.port;
	const ca = readFileSync(cert);
	const auth = `Bearer ${paired.token}`;
	const get = (path: string, data?: unknown, authorization: string | undefined = auth, origin?: string) => new Promise<{ status: number; data: any }>((resolve, reject) => {
		const req = request({ hostname: "127.0.0.1", port, path, ca, method: data === undefined ? "GET" : "POST", headers: { ...(authorization ? { Authorization: authorization } : {}), ...(origin ? { Origin: origin } : {}), "Content-Type": "application/json" } }, (res) => {
			let text = ""; res.setEncoding("utf8"); res.on("data", (part) => { text += part; }); res.on("end", () => resolve({ status: res.statusCode!, data: JSON.parse(text) }));
		}); req.on("error", reject); req.end(data === undefined ? undefined : JSON.stringify(data));
	});
	assert.equal((await get("/api/v1/sessions", undefined, "")).status, 401);
	assert.equal((await get("/api/v1/sessions", undefined, auth, "https://evil.invalid")).status, 403);
	await assert.rejects(new Promise((resolve, reject) => { const req = request({ hostname: "127.0.0.1", port, path: "/api/v1/info" }, resolve); req.on("error", reject); req.end(); }), /self-signed/);
	const info = (await get("/api/v1/info")).data;
	assert.equal(info.version, 1);
	// Without an allowlist, project listing, history and launch keep the same device and native-client checks.
	// The launch body names an unlisted project, so even a regression here could not start pi.
	const unlisted = { requestId: randomUUID(), epoch: info.epoch, projectId: ref(tmpdir()) };
	const everyMemory = { mode: "find", text: "", filters: {}, sort: "newest", offset: 0, limit: 50 };
	for (const [path, data] of [["/api/v1/projects", undefined], [`/api/v1/projects/${ref(project)}/sessions`, undefined], ["/api/v1/sessions", unlisted], ["/api/v1/usage", undefined], ["/api/v1/context", undefined], [`/api/v1/projects/${ref(project)}/memories`, everyMemory], ["/api/v1/directories", { host: null, path: "/" }]] as const) {
		assert.equal((await get(path, data, "")).status, 401, path);
		assert.equal((await get(path, data, `Bearer ${"A".repeat(43)}`)).status, 401, path);
		assert.equal((await get(path, data, auth, "https://evil.invalid")).status, 403, path);
	}
	assert.deepEqual((await get("/api/v1/projects")).data.projects.map((p: { path: string }) => p.path), [project]);

	// A listed project's memories: found a page at a time, or recalled as a session would; they are read, never commanded.
	const memories = (data: unknown, id = ref(project)) => get(`/api/v1/projects/${id}/memories`, data);
	const overwriting = "project would overwrite the change: update its GatPi-Harness and /reload it, or close it";
	assert.deepEqual((await memories(everyMemory)).data, { savedAt: null, error: null, total: 0, skipped: 0, matched: 0, facets: { type: [], verification: [], source: [], tag: [] }, offset: 0, readOnly: overwriting, rows: [] }, "a project the harness keeps no memory in");
	const remembered = (id: string, type: string, title: string, content: string, source: string) => ({
		id, type, title, content, kind: "memory", tags: [type === "strategic" ? "objective" : "note"], symbols: [], paths: [], createdAt: Date.now() - 60_000, updatedAt: Date.now() - 60_000, lastAccessedAt: Date.now() - 60_000, expiresAt: null,
		confidence: 0.8, verification: "verified", provenance: { source }, usageFrequency: 0, architectureWeight: 0.5, speculative: false,
	});
	for (const directory of [project, dir]) {
		mkdirSync(join(directory, ".pi", "cognitive-automation"), { recursive: true });
		writeFileSync(join(directory, ".pi", "cognitive-automation", "cognitive-memory.json"), JSON.stringify({ version: 1, entries: [
			remembered("mem_goal", "strategic", "User objective", "Ship the \x1b[31mpairing\x1b[0m flow.", "pi-input"),
			remembered("mem_fact", "semantic", "Pairing tokens", "A device token is bound to one gateway.", "user"),
			remembered("mem_turn", "episodic", "Assistant turn", "Explained how pairing works.", "pi-message"),
		] }));
	}
	const everything = (await memories(everyMemory)).data;
	assert.deepEqual([everything.total, everything.matched, everything.offset, everything.rows.length, typeof everything.savedAt, everything.error], [3, 3, 0, 3, "number", null]);
	assert.deepEqual(everything.facets.type, [{ value: "episodic", count: 1 }, { value: "semantic", count: 1 }, { value: "strategic", count: 1 }]);
	const goal = everything.rows.find((row: { id: string }) => row.id === "mem_goal");
	assert.deepEqual([goal.content, goal.recalledAt, goal.expiresAt, goal.score, goal.factors], ["Ship the pairing flow.", null, null, null, null], "text without terminal controls; what is unknown is null");
	const found = (await memories({ mode: "find", text: "TOKEN", filters: { type: "semantic", tag: "note" }, sort: "title", offset: 0, limit: 1 })).data;
	assert.deepEqual([found.matched, found.rows.map((row: { title: string }) => row.title)], [1, ["Pairing tokens"]]);
	assert.deepEqual((await memories({ ...everyMemory, offset: 2, limit: 1 })).data.rows.length, 1, "a page");
	const turn = (await memories({ mode: "recall", text: "how does a device token pair with the gateway", scope: "turn" })).data;
	assert.deepEqual(turn.rows.map((row: { title: string }) => row.title), ["Pairing tokens", "User objective"], "what a turn would recall: not the session's own transcript");
	assert.ok(turn.rows[0].score > turn.rows[1].score && turn.rows[0].factors.semantic > 0);
	assert.equal((await memories({ mode: "recall", text: "how does a device token pair with the gateway", scope: "command" })).data.matched, 3);
	for (const invalid of [
		{}, { ...everyMemory, limit: 51 }, { ...everyMemory, limit: 0 }, { ...everyMemory, offset: -1 }, { ...everyMemory, sort: "random" }, { ...everyMemory, filters: { kind: "memory" } }, { ...everyMemory, filters: { type: "" } },
		{ ...everyMemory, path: "/etc" }, { ...everyMemory, text: "x".repeat(4001) }, { mode: "recall", text: "   ", scope: "turn" }, { mode: "recall", text: "x", scope: "session" }, { mode: "recall", text: "x", scope: "turn", limit: 100 },
	]) assert.deepEqual(await memories(invalid), { status: 400, data: { error: "Invalid memories request" } }, JSON.stringify(invalid).slice(0, 60));
	assert.deepEqual(await memories(everyMemory, ref(dir)), { status: 404, data: { error: "Project no longer exists; refresh" } }, "only a listed project's memory is read, never another directory's");
	assert.equal((await get(`/api/v1/projects/${ref(project)}/memories`)).status, 404, "a question is posted");
	assert.equal((await get("/api/v1/info")).data.capabilities.includes("memories"), true);

	// A memory is added, rewritten or removed with a receipt, like any other change the phone asks for.
	const memoryFile = join(project, ".pi", "cognitive-automation", "cognitive-memory.json");
	const saved = readFileSync(memoryFile, "utf8");
	const unlistedFile = join(dir, ".pi", "cognitive-automation", "cognitive-memory.json");
	const unlistedSaved = readFileSync(unlistedFile, "utf8");
	const changes = `/api/v1/projects/${ref(project)}/memories/changes`;
	const draft = { type: "procedural", title: "Release rule", content: "Tag only from main.", tags: ["workflow"], verification: "verified", confidence: 0.9 };
	const receiptOf = async (path: string, body: { requestId: string }) => {
		assert.equal((await get(path, body)).status, 202);
		for (let tries = 0; tries < 300; tries++) {
			const receipt = (await get(`/api/v1/commands/${body.requestId}`)).data;
			if (receipt.state !== "received") return receipt;
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		throw new Error("no receipt");
	};
	const change = (body: unknown) => ({ requestId: randomUUID(), epoch: info.epoch, change: body });
	for (const invalid of [
		{ ...change({ kind: "add", draft }), epoch: undefined }, change({ kind: "add", draft: { ...draft, type: "note" } }), change({ kind: "add", draft: { ...draft, confidence: 2 } }), change({ kind: "add", draft: { ...draft, content: "x".repeat(2001) } }),
		change({ kind: "add", draft: { ...draft, path: "/etc" } }), change({ kind: "add", draft: { ...draft, title: "  " } }), change({ kind: "update", id: "mem_fact", draft }), change({ kind: "remove", id: "mem_fact" }), change({ kind: "write", entry: {} }), change({ kind: "put", entry: remembered("mem_x", "semantic", "T", "C", "user") }),
	]) assert.deepEqual(await get(changes, invalid), { status: 400, data: { error: "Invalid memory change" } }, JSON.stringify(invalid).slice(0, 120));
	assert.deepEqual(await get(changes, { ...change({ kind: "add", draft }), epoch: randomUUID() }), { status: 409, data: { error: "Gateway restarted; refresh, do not replay old actions" } });
	assert.equal((await get(changes, change({ kind: "add", draft }), "")).status, 401);
	assert.equal((await get(changes, change({ kind: "add", draft }), auth, "https://evil.invalid")).status, 403);
	const elsewhereReceipt = await receiptOf(`/api/v1/projects/${ref(dir)}/memories/changes`, change({ kind: "add", draft }));
	assert.deepEqual([elsewhereReceipt.state, elsewhereReceipt.error], ["failed", "Project no longer exists; refresh"], "only a listed project's memory is changed");
	assert.equal(readFileSync(unlistedFile, "utf8"), unlistedSaved);
	// The session open in the project holds its own copy and would save it over the change: nothing is written.
	const refusedChange = await receiptOf(changes, change({ kind: "add", draft }));
	assert.deepEqual([refusedChange.state, refusedChange.error], ["failed", overwriting]);
	assert.equal((await memories(everyMemory)).data.readOnly, overwriting);
	// Once its harness takes changes, each goes to the session, which keeps it; a replay is not a second change.
	bridgeSocket!.write(encodeMessage({ type: "patch", changes: { memoryWriter: true } }));
	await until(() => runtime.store.rows.get(String(process.pid))?.bridge?.memoryWriter);
	assert.equal((await memories(everyMemory)).data.readOnly, null);
	const fact = (await memories(everyMemory)).data.rows.find((row: { id: string }) => row.id === "mem_fact");
	assert.equal(fact.clipped, false);
	const update = change({ kind: "update", id: "mem_fact", updatedAt: fact.updatedAt, draft: { type: "semantic", title: "Pairing tokens", content: "A device token is bound to one gateway\x1b[2J and one device.", tags: ["note", "security", "note"], verification: "corroborated", confidence: 0.7 } });
	await Promise.all([get(changes, update), get(changes, update)]);
	assert.equal((await receiptOf(changes, update)).state, "accepted");
	assert.equal((await get(changes, { ...update, change: { kind: "remove", id: "mem_fact", updatedAt: fact.updatedAt } })).status, 409, "a request id names one change");
	assert.equal(memoryChanges.length, 1);
	const put = memoryChanges[0] as Extract<MemoryStoreChange, { kind: "put" }>;
	assert.deepEqual([put.kind, put.entry.id, put.entry.content, put.entry.tags, put.entry.verification, put.entry.confidence, put.entry.provenance, put.entry.createdAt], ["put", "mem_fact", "A device token is bound to one gateway and one device.", ["note", "security"], "corroborated", 0.7, { source: "user" }, fact.createdAt]);
	assert.equal((await receiptOf(changes, change({ kind: "add", draft }))).state, "accepted");
	assert.equal((await receiptOf(changes, change({ kind: "remove", id: "mem_turn", updatedAt: everything.rows.find((row: { id: string }) => row.id === "mem_turn").updatedAt }))).state, "accepted");
	assert.deepEqual(memoryChanges.slice(1).map((sent) => sent.kind === "put" ? [sent.kind, sent.entry.title, /^mem_procedural_[0-9a-f]{8}$/.test(sent.entry.id as string)] : [sent.kind, sent.id]), [["put", "Release rule", true], ["remove", "mem_turn"]]);
	// What the project's store refuses is the receipt's error, and reaches no session.
	for (const [body, error] of [
		[{ kind: "update", id: "mem_fact", updatedAt: fact.updatedAt - 1, draft }, "This memory changed after the list was read; read it again first"],
		[{ kind: "remove", id: "mem_gone", updatedAt: 1 }, "This memory is no longer there: it was removed after the list was read"],
		[{ kind: "add", draft: { ...draft, tags: ["two words"] } }, "A tag is one word of at most 200 characters: two words"],
		[{ kind: "add", draft: { ...draft, type: "semantic", content: "a device token is  bound to one gateway." } }, 'The same text is already remembered as "Pairing tokens" (mem_fact)'],
	] as const) {
		const receipt = await receiptOf(changes, change(body));
		assert.deepEqual([receipt.state, receipt.error], ["failed", error]);
	}
	assert.equal(memoryChanges.length, 3);
	assert.equal(readFileSync(memoryFile, "utf8"), saved, "the session saves its copy; the gateway writes nothing beside it");
	assert.equal(commands, 0);
	assert.equal((await get("/api/v1/info")).data.capabilities.includes("memory-changes"), true);
	assert.deepEqual((await get("/api/v1/usage")).data.ranges.map((r: { range: string }) => r.range), ["today", "7d", "30d"]);
	const context = (await get("/api/v1/context")).data;
	assert.deepEqual(context.scopes.map((s: { scope: string }) => s.scope), ["open", "today", "30d"]);
	assert.equal(context.scopes[0].rows[0].breakdown.parts.tools, 200);
	assert.equal(context.scopes[0].rows[0].unbridged, false);
	const stream = (headers: Record<string, string>) => new Promise((resolve, reject) => {
		const socket = new WebSocket(`wss://127.0.0.1:${port}/api/v1/events`, { ca, headers });
		socket.on("open", () => { socket.terminate(); resolve("open"); }); socket.on("error", reject);
	});
	await assert.rejects(stream({}), /Unexpected server response: 401/);
	await assert.rejects(stream({ Authorization: `Bearer ${"A".repeat(43)}` }), /Unexpected server response: 401/);
	await assert.rejects(stream({ Authorization: auth, Origin: "https://evil.invalid" }), /Unexpected server response: 403/);
	const overview = (await get("/api/v1/sessions")).data.sessions;
	assert.equal(overview.length, 1);
	assert.ok(!JSON.stringify(overview).includes("private"));
	assert.ok(!JSON.stringify(overview).includes("all green"), "tool output stays out of overview broadcasts");
	const id = overview[0].id;
	const detail = (await get(`/api/v1/sessions/${id}`)).data;
	assert.equal(detail.lastSaid, "private reply");
	assert.deepEqual(detail.tools.map((tool: { name: string }) => tool.name), ["bash"]);
	assert.equal(detail.tools[0].arguments, '{"command":"npm test"}');
	assert.equal(detail.tools[0].result, "all green");
	assert.deepEqual(detail.roadmap.entries, state.plan.viewer!.entries);
	assert.deepEqual(detail.context.breakdown.parts, { system: 100, tools: 200, injected: 0, user: 50, assistant: 100, toolResults: 50, summary: 0 });
	assert.equal(detail.context.tokens, 1000);
	assert.equal(overview[0].roadmap, undefined, "nested notes stay out of overview broadcasts");
	assert.deepEqual(detail.prompts, ["private earlier\nprompt", "private prompt"], "only prompts short enough to send again");
	assert.deepEqual(detail.models, ["anthropic/claude-opus"], "the session's scoped models");
	assert.deepEqual(detail.allModels, ["anthropic/claude-opus", "openai-codex/gpt-6"], "the catalogue its scope hides");
	const frames: any[] = [];
	const ws = new WebSocket(`wss://127.0.0.1:${port}/api/v1/events`, { ca, headers: { Authorization: auth } });
	ws.on("message", (m) => frames.push(JSON.parse(m.toString())));
	t.after(() => ws.terminate());
	await until(() => frames.find((f) => f.type === "snapshot"));
	ws.send(JSON.stringify({ type: "subscribe", sessionId: id }));
	await until(() => frames.find((f) => f.type === "detail"));
	assert.ok(frames.every((f, i) => f.epoch === info.epoch && f.seq === i + 1));
	assert.equal(frames.find((f) => f.type === "detail").detail.roadmap.entries[3].status, "blocked");
	bridgeSocket!.write(encodeMessage({ type: "patch", changes: { plan: null } }));
	await until(() => frames.findLast((f) => f.type === "detail")?.detail.roadmap === null);
	assert.equal(commands, 0, "viewing and clearing roadmaps dispatch no session commands");
	const input = { requestId: randomUUID(), epoch: info.epoch, revision: overview[0].revision, command: { kind: "prompt", text: "hello" } };
	const route = `/api/v1/sessions/${id}/commands`;
	await Promise.all([get(route, input), get(route, input)]);
	await until(() => frames.find((f) => f.receipt?.state === "accepted"));
	assert.equal(commands, 1);
	assert.equal((await get(`/api/v1/commands/${input.requestId}`)).data.state, "accepted");
	assert.equal((await get(route, { ...input, command: { kind: "prompt", text: "other" } })).status, 409);
	assert.equal((await get(route, { ...input, requestId: randomUUID(), epoch: randomUUID() })).status, 409);
	assert.equal((await get(route, { ...input, requestId: randomUUID(), command: { kind: "shell", text: "bad" } })).status, 400);
	assert.equal((await get(route, { ...input, requestId: randomUUID(), extra: true })).status, 400);

	// The session's tree: its bridge answers each question, and what it says reaches the phone without terminal controls.
	const treeRoute = `/api/v1/sessions/${id}/tree`;
	for (const path of [`${treeRoute}/default`, `${treeRoute}/entries/t1`]) {
		assert.equal((await get(path, undefined, "")).status, 401, path);
		assert.equal((await get(path, undefined, auth, "https://evil.invalid")).status, 403, path);
	}
	assert.equal(info.capabilities.includes("tree"), true);
	const prompts = (await get(`${treeRoute}/user-only`)).data;
	assert.deepEqual([prompts.leafId, prompts.matched, prompts.rows.map((row: { id: string; parent: string | null; label: string | null; active: boolean }) => [row.id, row.parent, row.label, row.active])],
		[TREE_LEAF, 3, [["u1", null, null, true], ["u3", "u1", null, true], ["u2", "u1", "checkpoint", false]]]);
	assert.deepEqual((await get(`${treeRoute}/entries/t1`)).data, { text: "1 failing\nrelay.test.ts", clipped: false }, "an entry's text keeps its lines and loses its colours");
	assert.deepEqual(await get(`${treeRoute}/entries/gone`), { status: 409, data: { error: "entry no longer exists; refresh the tree" } });
	for (const path of [treeRoute, `${treeRoute}/newest`, `${treeRoute}/entries/a%20b`, `${treeRoute}/entries/u1/text`]) assert.equal((await get(path)).status, 404, path);
	// Moving in the tree and labelling an entry are commands, with a receipt like any other.
	const move = { ...input, requestId: randomUUID(), command: { kind: "tree", entryId: "u2", summarize: true, instructions: "Keep the test names" } };
	const label = { ...input, requestId: randomUUID(), command: { kind: "label", entryId: "u2", label: "" } };
	for (const accepted of [move, label]) {
		assert.equal((await get(route, accepted)).status, 202);
		await until(() => frames.find((f) => f.receipt?.requestId === accepted.requestId && f.receipt.state === "accepted"));
	}
	assert.deepEqual(treeCommands, [move.command, label.command]);
	for (const invalid of [{ kind: "tree", entryId: "u2" }, { kind: "tree", entryId: "../u2", summarize: false }, { kind: "tree", entryId: "u2", summarize: false, instructions: " " }, { kind: "label", entryId: "u2", label: "x".repeat(101) }, { kind: "label", entryId: "u2" }]) {
		assert.equal((await get(route, { ...input, requestId: randomUUID(), command: invalid })).status, 400, JSON.stringify(invalid));
	}
	assert.equal(treeCommands.length, 2);

	// The prompt suggestion model is asked of the session, and changed with a command like any other.
	const suggestionRoute = `/api/v1/sessions/${id}/suggestion-model`;
	assert.equal((await get(suggestionRoute, undefined, "")).status, 401);
	assert.equal((await get(suggestionRoute, undefined, auth, "https://evil.invalid")).status, 403);
	assert.equal(info.capabilities.includes("suggestion-model"), true);
	assert.deepEqual((await get(suggestionRoute)).data, { model: "anthropic/claude-haiku" }, "the model reaches the phone without terminal controls");
	assert.equal(overview[0].commands.suggestionModel, null);
	const choose = { ...input, requestId: randomUUID(), command: { kind: "suggestionModel", provider: "openai-codex", id: "gpt-6" } };
	assert.equal((await get(route, choose)).status, 202);
	await until(() => frames.find((f) => f.receipt?.requestId === choose.requestId && f.receipt.state === "accepted"));
	assert.deepEqual((await get(suggestionRoute)).data, { model: "openai-codex/gpt-6" });
	for (const invalid of [{ kind: "suggestionModel", provider: "openai-codex" }, { kind: "suggestionModel", provider: " ", id: "gpt-6" }, { kind: "suggestionModel", model: "openai-codex/gpt-6" }]) {
		assert.equal((await get(route, { ...input, requestId: randomUUID(), command: invalid })).status, 400, JSON.stringify(invalid));
	}
	suggestionModel = null;
	assert.deepEqual((await get(suggestionRoute)).data, { model: null }, "no configured model is no model");
	suggestionModel = undefined;
	assert.deepEqual(await get(suggestionRoute), { status: 409, data: { error: "prompt suggestion model unavailable; update GatPi-Harness and reload this session" } });
	const changed = { ...state, instanceId: randomUUID() };
	bridgeSocket!.write(encodeMessage({ type: "snapshot", state: changed }));
	await until(() => gateway.sessions.overview()[0].id !== id);
	await assert.rejects(runtime.hub.send(state, { kind: "abort" }), /session changed/);
	assert.equal((await get(`/api/v1/sessions/${id}`)).status, 404);
	const newId = gateway.sessions.overview()[0].id;
	const fresh = gateway.sessions.detail(newId);
	const stale = { ...input, requestId: randomUUID(), revision: fresh.revision };
	bridgeSocket!.write(encodeMessage({ type: "patch", changes: { phase: "working", phaseSince: 100 } }));
	await until(() => gateway.sessions.detail(newId).revision !== fresh.revision);
	assert.equal(gateway.sessions.overview()[0].commands.tree, "Move in the session tree only while idle");
	await get(`/api/v1/sessions/${newId}/commands`, stale);
	await until(() => frames.find((f) => f.receipt?.requestId === stale.requestId && f.receipt.state === "failed"));
	assert.equal(commands, 1);
	// Launch takes only a listed project's opaque ID and a session from that project's history.
	assert.equal((await get("/api/v1/sessions", { ...unlisted, cwd: "/" })).status, 400);
	assert.equal((await get("/api/v1/sessions", { ...unlisted, projectId: tmpdir() })).status, 400);
	const rejected = [{ ...unlisted, error: "Project no longer exists; refresh" }, { ...unlisted, requestId: randomUUID(), projectId: ref(project), sessionRef: ref("/etc/passwd"), error: "Historical session no longer exists" }];
	for (const { error, ...launch } of rejected) {
		assert.equal((await get("/api/v1/sessions", launch)).status, 202);
		assert.equal((await until(() => frames.find((f) => f.receipt?.requestId === launch.requestId && f.receipt.state === "failed"))).receipt.error, error);
	}
	// A new session screen refuses (a setgid screen run with NoNewPrivileges) tells the phone screen's reason.
	const bin = join(dir, "bin"); mkdirSync(bin);
	writeFileSync(join(bin, "screen"), "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo 'Screen version 4.09.01 (GNU)'; exit 0; fi\necho \"Directory '/run/screen' must have mode 777.\"\nexit 1\n", { mode: 0o700 });
	const path = process.env.PATH;
	const config = process.env.XDG_CONFIG_HOME;
	// Only the stub, so a regression here cannot start a real screen and pi.
	process.env.PATH = bin;
	process.env.XDG_CONFIG_HOME = join(dir, "config");
	try {
		const refused = { requestId: randomUUID(), epoch: info.epoch, projectId: ref(project), trustFolder: true };
		assert.equal((await get("/api/v1/sessions", refused)).status, 202);
		const receipt = (await until(() => frames.find((f) => f.receipt?.requestId === refused.requestId && f.receipt.state !== "received"))).receipt;
		assert.deepEqual([receipt.state, receipt.error], ["failed", "screen could not start pi: Directory '/run/screen' must have mode 777."]);

		// A new project: the phone lists a host's folders, and pi starts in the one it names or in a new folder made there.
		const places = join(realpathSync(dir), "places");
		for (const name of ["alpha", ".hidden"]) mkdirSync(join(places, name), { recursive: true });
		writeFileSync(join(places, "notes.txt"), "not a folder");
		const folders = (data: unknown) => get("/api/v1/directories", data);
		assert.deepEqual(await folders({ host: null, path: places }), { status: 200, data: {
			host: null, path: places, parent: dirname(places), truncated: false,
			directories: [{ name: "alpha", path: join(places, "alpha") }, { name: ".hidden", path: join(places, ".hidden") }],
		} }, "folders only, hidden ones last, each with the path that asks about it next");
		assert.deepEqual(await folders({ host: null, path: join(places, "absent") }), { status: 409, data: { error: `${join(places, "absent")} does not exist` } });
		assert.deepEqual(await folders({ host: null, path: "places" }), { status: 409, data: { error: "places is not an absolute path" } });
		assert.deepEqual(await folders({ host: "elsewhere", path: "/" }), { status: 404, data: { error: "Host is not configured here; refresh" } });
		for (const invalid of [{}, { host: null }, { path: places }, { host: null, path: "" }, { host: 1, path: places }, { host: null, path: places, files: true }]) {
			assert.deepEqual(await folders(invalid), { status: 400, data: { error: "Invalid directories request" } }, JSON.stringify(invalid));
		}
		assert.equal((await get("/api/v1/directories")).status, 404, "a question is posted");
		assert.equal((await get("/api/v1/info")).data.capabilities.includes("new-project"), true);
		// Run the launch shell, but record the cwd and any approval instead of starting pi.
		const record = join(dir, "started");
		writeFileSync(join(bin, "screen"), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 'Screen version 4.09.01 (GNU)'; exit 0; fi\nshift 7; exec /bin/sh "$@"\n`, { mode: 0o700 });
		writeFileSync(join(bin, "pi"), `#!/bin/sh\nprintf '%s:%s\\n' "$PWD" "$PI_DASH_TRUST_FOLDER" >> '${record}'\n`, { mode: 0o700 });
		const start = async (directory: unknown, trustFolder?: true) => {
			const input = { requestId: randomUUID(), epoch: info.epoch, directory, trustFolder };
			assert.equal((await get("/api/v1/sessions", input)).status, 202);
			return (await until(() => frames.find((f) => f.receipt?.requestId === input.requestId && f.receipt.state !== "received"))).receipt;
		};
		const opened = await start({ host: null, path: join(places, "alpha") });
		assert.deepEqual([opened.state, /^pi-alpha-\w+$/.test(opened.result.screen)], ["accepted", true]);
		const made = await start({ host: null, path: places, folder: " beta " }, true);
		assert.deepEqual([made.state, /^pi-beta-\w+$/.test(made.result.screen), statSync(join(places, "beta")).isDirectory()], ["accepted", true, true]);
		assert.deepEqual(readFileSync(record, "utf8").trim().split("\n"), [`${join(places, "alpha")}:`, `${join(places, "beta")}:${join(places, "beta")}`]);
		for (const [directory, error] of [
			[{ host: null, path: places, folder: "beta" }, `${join(places, "beta")} already exists; open it instead`],
			[{ host: null, path: places, folder: "../escape" }, "A folder name cannot contain / or \\"],
			[{ host: null, path: join(places, "absent"), folder: "gamma" }, `${join(places, "absent")} does not exist`],
			[{ host: null, path: join(places, "notes.txt") }, `${join(places, "notes.txt")} is not a directory`],
			[{ host: null, path: "alpha" }, "alpha is not an absolute path"],
			[{ host: "elsewhere", path: "/" }, "Host is not configured here; refresh"],
		] as const) {
			const refusal = await start(directory);
			assert.deepEqual([refusal.state, refusal.error], ["failed", error]);
		}
		assert.equal(existsSync(join(dir, "escape")), false);
		assert.equal(readFileSync(record, "utf8").trim().split("\n").length, 2, "nothing else started");
		// One request names a listed project or a directory, never both, and a folder has a name.
		for (const invalid of [{ directory: { host: null, path: places }, projectId: ref(project) }, { directory: { host: null } }, { directory: { host: null, path: places, folder: "" } }, { directory: places }]) {
			assert.deepEqual(await get("/api/v1/sessions", { requestId: randomUUID(), epoch: info.epoch, ...invalid }), { status: 400, data: { error: "Invalid launch request" } }, JSON.stringify(invalid));
		}
	} finally {
		process.env.PATH = path;
		if (config === undefined) delete process.env.XDG_CONFIG_HOME;
		else process.env.XDG_CONFIG_HOME = config;
	}
	// Like the dashboard's new-session picker: any open session's project, with no allowlist.
	const elsewhere = join(dir, "elsewhere"); mkdirSync(elsewhere);
	runtime.store.setState(12345, { ...state, pid: 12345, cwd: elsewhere });
	assert.deepEqual((await gateway.sessions.projects()).projects.map((p) => p.path).sort(), [elsewhere, project].sort());
	runtime.store.bye(12345, "quit");
	assert.deepEqual(await gateway.sessions.projects(), { projects: [{ id: ref(project), host: null, label: "project", path: project }], unreachable: [], hosts: [] });
	// The phone dismisses an exited session; the dashboard, another process with its own store, lets it go too.
	const dashboard = new ManagerRuntime({ runtimeDir: run, agent: join(dir, "agent"), cacheDir: join(dir, "dashboard-cache") });
	t.after(() => dashboard.close());
	dashboard.store.setState(12345, { ...state, pid: 12345, cwd: elsewhere });
	dashboard.store.bye(12345, "quit");
	const listed = (await get("/api/v1/sessions")).data.sessions;
	const exited = listed.find((s: { project: string }) => s.project === elsewhere);
	assert.equal(exited.commands.prompt, "Session exited");
	assert.equal(exited.commands.dismiss, null);
	assert.equal(listed.find((s: { project: string }) => s.project === project).commands.dismiss, "Only exited sessions can be dismissed");
	const dismiss = { requestId: randomUUID(), epoch: info.epoch, revision: exited.revision, command: { kind: "dismiss" } };
	assert.equal((await get(`/api/v1/sessions/${exited.id}/commands`, dismiss)).status, 202);
	await until(() => frames.find((f) => f.receipt?.requestId === dismiss.requestId && f.receipt.state === "accepted"));
	await until(() => frames.findLast((f) => f.type === "snapshot").sessions.length === 1);
	assert.equal(commands, 1, "dismissing does not reach any bridge");
	dashboard.releaseDismissed();
	assert.equal(dashboard.store.rows.has("12345"), false);
	const live = { ...dismiss, requestId: randomUUID(), revision: gateway.sessions.overview()[0].revision };
	await get(`/api/v1/sessions/${newId}/commands`, live);
	assert.equal((await until(() => frames.find((f) => f.receipt?.requestId === live.requestId && f.receipt.state === "failed"))).receipt.error, "Only exited sessions can be dismissed");
	const row = runtime.store.rows.get(String(process.pid))!;
	assert.ok(resumeBlocked([{ ...row, bridge: undefined, proc: { pid: row.pid, cwd: project, startedAt: 1 } }], project, "/file"));
	let closed = false; ws.on("close", () => { closed = true; });
	devices.revoke(paired.device.id);
	assert.equal((await get("/api/v1/info")).status, 401);
	assert.equal((await get("/api/v1/projects")).status, 401);
	await assert.rejects(stream({ Authorization: auth }), /Unexpected server response: 401/);
	await until(() => closed);
	assert.ok(!readFileSync(devices.path, "utf8").includes(paired.token));
});

test("folder trust is an explicit opt-in for fresh launches, never a resume or a separate path", () => {
	const fresh = { requestId: randomUUID(), epoch: randomUUID(), projectId: ref("project"), trustFolder: true };
	assert.ok(launchRequest.Check(fresh));
	assert.ok(!launchRequest.Check({ ...fresh, sessionRef: ref("history") }));
	for (const trustFolder of ["yes", "/another", 1, false, null]) assert.ok(!launchRequest.Check({ ...fresh, trustFolder }));
});

test("the gateway lists, drives and dismisses the sessions of remote hosts", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-dash-server-hosts-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	// "box" runs the real relay as a local child process in place of ssh, with its own runtime and agent directories.
	const boxRun = join(dir, "box-run"); const boxAgent = join(dir, "box-agent"); const project = join(dir, "remote-project");
	mkdirSync(join(boxRun, "pi-dash"), { recursive: true, mode: 0o700 }); mkdirSync(project);
	const sessionDir = join(boxAgent, "sessions", sessionDirName(project));
	mkdirSync(sessionDir, { recursive: true });
	const file = join(sessionDir, "a.jsonl");
	const spent = { input: 100, output: 50, cacheRead: 1000, cacheWrite: 0, totalTokens: 1150, cost: { total: 0.5 } };
	writeFileSync(file, [
		{ type: "session", version: 3, id: "a", timestamp: new Date().toISOString(), cwd: project },
		{ type: "message", id: "m1", parentId: null, timestamp: new Date().toISOString(), message: { role: "assistant", content: [], provider: "anthropic", model: "opus", usage: spent, stopReason: "stop", timestamp: Date.now() } },
	].map((entry) => `${JSON.stringify(entry)}\n`).join(""));
	const state: SessionState = { pid: process.pid, instanceId: randomUUID(), sessionId: "a", sessionFile: file, cwd: project, phase: "idle", phaseSince: 1, lastEventAt: Date.now(), usage: { direct: emptyUsage(), indirect: emptyUsage() }, usageMinutes: [], tools: [], timeline: [], models: [], asks: [], prompts: [], slashCommands: [] };
	const received: ClientMessage[] = [];
	let bridgeSocket: Socket;
	const bridge = createServer((s) => {
		bridgeSocket = s;
		s.write(encodeMessage({ type: "hello", version: PROTOCOL_VERSION, instanceId: "test" }));
		s.write(encodeMessage({ type: "snapshot", state }));
		const decoder = new LineDecoder(); s.setEncoding("utf8");
		s.on("data", (chunk: string) => {
			for (const command of decoder.push(chunk) as ClientMessage[]) { received.push(command); s.write(encodeMessage({ type: "ack", id: command.id, ok: true })); }
		});
		s.on("error", () => {});
	});
	await new Promise<void>((resolve) => bridge.listen(socketPath(process.pid, join(boxRun, "pi-dash")), resolve));
	t.after(() => { bridgeSocket?.destroy(); bridge.close(); });
	// Its screen is a stub that starts nothing: a session launched on box must not start a real pi.
	const boxBin = join(dir, "box-bin"); mkdirSync(boxBin);
	writeFileSync(join(boxBin, "screen"), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "Screen version 4.09.01 (GNU)"; fi\nexit 0\n', { mode: 0o700 });
	const relay = (host: string) => host === "box" ? ["env", `PATH=${boxBin}:${process.env.PATH}`, `XDG_RUNTIME_DIR=${boxRun}`, `XDG_CONFIG_HOME=${join(dir, "box-config")}`, `XDG_CACHE_HOME=${join(dir, "box-cache")}`, `PI_CODING_AGENT_DIR=${boxAgent}`, process.execPath, RELAY] : [process.execPath, "-e", "process.exit(3)"];
	const runtime = new ManagerRuntime({ runtimeDir: join(dir, "run"), agent: join(dir, "agent"), cacheDir: join(dir, "cache"), hosts: ["box", "gone"], relay });
	t.after(() => runtime.close());
	for (const remote of runtime.network.remotes.values()) remote.start();
	const key = `box:${process.pid}`;
	await until(() => runtime.store.rows.get(key)?.connected);
	const sessions = new Sessions(runtime);
	const [remote] = sessions.overview();
	assert.equal(remote.label, "remote-project@box");

	// The host's relay indexes its own session files, and the gateway counts them as that host's, under its open session.
	await until(() => runtime.usage.hostScanned("box"));
	const [today] = usageReport(runtime).ranges;
	assert.deepEqual(today.cost.hosts, [{ host: null, value: 0 }, { host: "box", value: 0.5 }, { host: "gone", value: 0 }]);
	assert.deepEqual(today.cost.sessions, [{ label: "remote-project@box", open: true, value: 0.5 }]);
	assert.equal(usageReport(runtime).hosts.find((host) => host.host === "box")?.indexing, false);
	assert.notEqual(remote.id, ref(`${process.pid}:a:${state.instanceId}`), "the same pid on this machine would be another session");

	// Git follows the same remote session, not a directory on the gateway's own host.
	execFileSync("git", ["-C", project, "init", "-b", "remote-main"], { stdio: "ignore" });
	const git = new SessionGit(sessions);
	assert.equal((await git.menu(remote.id)).head, "remote-main");
	assert.equal((await git.menu(remote.id)).location, `box:${project}`);
	assert.match((await git.status(remote.id)).text!, /On branch remote-main/);
	assert.deepEqual(await git.branches(remote.id), { branches: [] });

	// Commands reach the bridge through the host's relay.
	const epoch = randomUUID();
	await sessions.command(remote.id, { requestId: randomUUID(), epoch, revision: remote.revision, command: { kind: "prompt", text: "hi" } });
	assert.deepEqual(received.map((m) => m.command), [{ kind: "prompt", text: "hi" }]);

	// Projects of every host that answers, and which hosts did not.
	const { projects, unreachable, hosts } = await sessions.projects();
	assert.deepEqual(projects, [{ id: ref(`box:${project}`), host: "box", label: "remote-project", path: project }]);
	assert.deepEqual(unreachable.map((u) => u.host), ["gone"]);
	assert.deepEqual(hosts, ["box", "gone"], "every host a new project can be asked of, answering or not");
	// A new project on a host: its relay lists the folders, makes the new one and starts the session there.
	const top = realpathSync(dir);
	const boxFolders = await sessions.directories({ host: "box", path: dir });
	assert.deepEqual([boxFolders.host, boxFolders.path, boxFolders.parent, boxFolders.directories.find((entry) => entry.name === "remote-project")], ["box", top, dirname(top), { name: "remote-project", path: join(top, "remote-project") }]);
	await assert.rejects(sessions.directories({ host: "box", path: join(dir, "absent") }), (error: ApiError) => error.status === 409 && error.message === `box: ${join(dir, "absent")} does not exist`);
	await assert.rejects(sessions.directories({ host: "gone", path: "~" }), (error: ApiError) => error.status === 409 && /^gone: gone is /.test(error.message));
	await assert.rejects(sessions.directories({ host: "nowhere", path: "~" }), (error: ApiError) => error.status === 404);
	assert.match((await sessions.launch({ requestId: randomUUID(), epoch, directory: { host: "box", path: dir, folder: "fresh" } })).screen, /^pi-fresh-\w+$/);
	assert.ok(statSync(join(dir, "fresh")).isDirectory());
	await assert.rejects(sessions.launch({ requestId: randomUUID(), epoch, directory: { host: "box", path: dir, folder: "fresh" } }), /fresh already exists; open it instead/);
	await assert.rejects(sessions.launch({ requestId: randomUUID(), epoch, directory: { host: "box", path: join(dir, "absent") } }), /ENOENT/);
	// A remote project's memories are read by its host's relay.
	mkdirSync(join(project, ".pi", "cognitive-automation"), { recursive: true });
	writeFileSync(join(project, ".pi", "cognitive-automation", "cognitive-memory.json"), JSON.stringify({ version: 1, entries: [{
		id: "mem_remote", type: "semantic", title: "Remote fact", content: "Kept on box.", kind: "memory", tags: [], symbols: [], paths: [], createdAt: 1, updatedAt: 1, lastAccessedAt: 1, expiresAt: null,
		confidence: 0.9, verification: "verified", provenance: { source: "user" }, usageFrequency: 2, architectureWeight: 0.5, speculative: false,
	}] }));
	const remoteMemories = await sessions.memories(projects[0].id, { mode: "find", text: "", filters: {}, sort: "newest", offset: 0, limit: 50 });
	assert.deepEqual(remoteMemories.rows.map((row) => [row.id, row.content, row.recalls, row.recalledAt, row.score]), [["mem_remote", "Kept on box.", 2, 1, null]]);
	// The listing the phone chose from says which project it asks about: no host's projects are listed again for it.
	const listing = sessions.projects.bind(sessions);
	let listings = 0;
	sessions.projects = () => { listings++; return listing(); };
	await sessions.memories(projects[0].id, { mode: "find", text: "kept", filters: {}, sort: "used", offset: 0, limit: 1 });
	assert.equal(listings, 0);
	assert.equal((await sessions.memories(projects[0].id, { mode: "recall", text: "what is kept on box", scope: "turn" })).rows[0].score! > 0, true);
	await assert.rejects(sessions.memories(ref("gone:/somewhere"), { mode: "find", text: "", filters: {}, sort: "newest", offset: 0, limit: 50 }), /Project no longer exists/);
	assert.equal(listings, 1, "a project that was not listed is looked for once more");
	// A remote project's memories are changed on its host, in the copy its session holds: refused while that session cannot take it.
	assert.equal(remoteMemories.readOnly, "remote-project@box would overwrite the change: update its GatPi-Harness and /reload it, or close it");
	await assert.rejects(sessions.changeMemory(projects[0].id, { kind: "remove", id: "mem_remote", updatedAt: 1 }), (error: ApiError) => error.status === 409 && error.message === "remote-project would overwrite the change: update its GatPi-Harness and /reload it, or close it");
	bridgeSocket!.write(encodeMessage({ type: "patch", changes: { memoryWriter: true } }));
	await until(() => runtime.store.rows.get(key)?.bridge?.memoryWriter);
	assert.equal((await sessions.memories(projects[0].id, { mode: "find", text: "", filters: {}, sort: "newest", offset: 0, limit: 50 })).readOnly, null);
	await sessions.changeMemory(projects[0].id, { kind: "remove", id: "mem_remote", updatedAt: 1 });
	assert.deepEqual(received.splice(1).map((m) => m.command), [{ kind: "memory", change: { kind: "remove", id: "mem_remote", updatedAt: 1 } }]);
	await assert.rejects(sessions.changeMemory(projects[0].id, { kind: "remove", id: "mem_remote", updatedAt: 2 }), (error: ApiError) => error.status === 409 && /changed after the list was read/.test(error.message));
	await assert.rejects(sessions.changeMemory(ref("gone:/somewhere"), { kind: "remove", id: "mem_remote", updatedAt: 1 }), /Project no longer exists/);
	// Resuming is checked against the sessions open on that host.
	const [history] = await sessions.history(projects[0].id);
	assert.equal(history.blocked, "That session is already open; select its running session instead");
	await assert.rejects(sessions.launch({ requestId: randomUUID(), epoch, projectId: projects[0].id, sessionRef: history.id }), /already open/);

	bridgeSocket!.write(encodeMessage({ type: "bye", reason: "quit" }));
	await until(() => runtime.store.rows.get(key)?.exitedAt);
	const exited = sessions.overview()[0];
	await sessions.command(exited.id, { requestId: randomUUID(), epoch, revision: exited.revision, command: { kind: "dismiss" } });
	assert.deepEqual(sessions.overview(), []);
	assert.equal(received.length, 1);
	// The gateway records the dismissal on the run's own host, so the host's dashboard releases it too.
	assert.equal(existsSync(join(boxRun, "pi-dash", "dismissed", dismissalName(`${process.pid}:a:${state.instanceId}`))), true);
});

test("the gateway listens only on its configured addresses, and waits for one not on any interface yet", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-dash-server-addresses-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const cert = join(dir, "cert.pem"); const key = join(dir, "key.pem");
	execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-keyout", key, "-out", cert, "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1,IP:127.0.0.2,IP:127.0.0.3"], { stdio: "ignore" });
	const runtime = new ManagerRuntime({ runtimeDir: join(dir, "run"), agent: join(dir, "agent"), cacheDir: join(dir, "cache") });
	t.after(() => runtime.close());
	const devices = new DeviceStore(join(dir, "devices.json"));
	const { token } = devices.pair("test phone");
	// Like the LAN and VPN addresses of the same machine, and a VPN that is not connected yet (192.0.2.1 is on no interface).
	const gateway = new Gateway({ listen: ["127.0.0.1", "127.0.0.2", "192.0.2.1"], port: 7443, urls: ["https://127.0.0.1:7443", "https://127.0.0.2:7443"], label: "test host", cert, key, devices: devices.path, auditDir: join(dir, "audit") }, runtime);
	await gateway.listen(0);
	t.after(() => gateway.close());
	const info = (hostname: string) => new Promise<number>((resolve, reject) => {
		const req = request({ hostname, port: gateway.port, path: "/api/v1/info", ca: readFileSync(cert), headers: { Authorization: `Bearer ${token}` } }, (res) => { res.resume(); resolve(res.statusCode!); });
		req.on("error", reject); req.end();
	});
	assert.equal(await info("127.0.0.1"), 200);
	assert.equal(await info("127.0.0.2"), 200);
	assert.deepEqual(gateway.waitingFor(), ["192.0.2.1"]);
	// Any other address of the machine refuses the connection itself: nothing listens there to accept it.
	await assert.rejects(info("127.0.0.3"), { code: "ECONNREFUSED" });
});

test("a gateway whose port is taken fails to start, and one stopped while it starts listens nowhere", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-dash-server-start-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const cert = join(dir, "cert.pem"); const key = join(dir, "key.pem");
	execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-keyout", key, "-out", cert, "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1"], { stdio: "ignore" });
	const runtime = new ManagerRuntime({ runtimeDir: join(dir, "run"), agent: join(dir, "agent"), cacheDir: join(dir, "cache") });
	t.after(() => runtime.close());
	const gateway = () => new Gateway({ listen: ["127.0.0.1"], port: 7443, urls: ["https://127.0.0.1:7443"], label: "test host", cert, key, devices: join(dir, "devices.json"), auditDir: join(dir, "audit") }, runtime);
	// Another program has the port.
	const other = createServer();
	await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
	t.after(() => other.close());
	const taken = gateway();
	await assert.rejects(taken.listen((other.address() as AddressInfo).port), { code: "EADDRINUSE" });
	await taken.close();
	// Stopped (SIGTERM) during start-up: the address it was listening on as it stopped is closed too.
	const stopped = gateway();
	const starting = stopped.listen(0);
	await stopped.close();
	await starting;
	assert.notEqual(stopped.port, 0, "it was listening when it stopped");
	await assert.rejects(new Promise<void>((resolve, reject) => {
		const socket = connect(stopped.port, "127.0.0.1");
		socket.once("connect", () => { socket.destroy(); resolve(); }).once("error", reject);
	}), { code: "ECONNREFUSED" });
});

const networkNamespaces = spawnSync("unshare", ["-rn", "ip", "link", "set", "lo", "up"]).status === 0;
test("addresses that appear after the gateway starts are served without a restart, unless it was stopped or the port is taken there", { skip: !networkNamespaces && "needs unprivileged network namespaces (unshare -rn) and ip" }, () => {
	const run = spawnSync("unshare", ["-rn", process.execPath, LATE_ADDRESS], { encoding: "utf8", timeout: 30_000 });
	assert.equal(run.status, 0, `fixture failed or did not exit: ${run.stderr}`);
	const output = run.stdout.trim().split("\n");
	const result = JSON.parse(output.at(-1)!);
	assert.deepEqual(result.waitingAtStart, ["10.8.0.2"]);
	assert.equal(result.lan, 200);
	assert.ok(result.listenedAfterMs < 4000, `listened on after ${result.listenedAfterMs} ms`);
	assert.equal(result.vpn, 200);
	assert.equal(result.vpnBack, 200);
	assert.ok(output.includes("pi-dash gateway listening on 10.8.0.2 port 7443"), "the journal says when it starts listening there");
	// Stopped while it started: neither its first address nor the one that appeared later is served.
	assert.equal(result.closedLan, "ECONNREFUSED");
	assert.equal(result.closedAddress, "ECONNREFUSED");
	assert.ok(!output.some((line) => line.includes("10.8.0.3")), "a stopped gateway does not start listening later");
	// Another program has the port at the address that appeared: reported once, then not tried again.
	assert.deepEqual(result.takenWaitingFor, []);
	assert.equal(run.stderr.split("\n").filter((line) => line.includes("pi-dash gateway cannot listen on 10.8.0.4 port 7445: listen EADDRINUSE")).length, 1, run.stderr);
	// Closed while its retry was under way, just after the first of two addresses: it does not go on to the second.
	assert.equal(result.stoppedDuringRetry, true);
	assert.ok(!output.some((line) => line.includes("10.8.0.6")), "a gateway closed during a retry does not listen on further addresses");
	assert.equal(result.stoppedFirst, "ECONNREFUSED");
	assert.equal(result.stoppedSecond, "ECONNREFUSED");
});

test("serve stopped while its gateway starts neither starts the manager nor reports listening", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-dash-stop-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	// Its own home, agent, runtime and cache directories, and no remote hosts.
	const env = { ...process.env, HOME: dir, XDG_CONFIG_HOME: join(dir, "config"), XDG_RUNTIME_DIR: join(dir, "run"), XDG_CACHE_HOME: join(dir, "cache"), PI_CODING_AGENT_DIR: join(dir, "agent") };
	mkdirSync(join(dir, "run"), { mode: 0o700 });
	const probe = createServer();
	await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
	const port = (probe.address() as AddressInfo).port;
	await new Promise((resolve) => probe.close(resolve));
	execFileSync(process.execPath, ["src/server/main.ts", "init", "--dir", join(dir, "gateway"), "--url", `https://127.0.0.1:${port}`], { env, stdio: "ignore" });
	const serve = spawn(process.execPath, ["--import", DELAY_LISTEN, "src/server/main.ts", "serve", "--dir", join(dir, "gateway")], { env });
	let stdout = "", stderr = "";
	serve.stdout.setEncoding("utf8").on("data", (data: string) => { stdout += data; });
	const exited = new Promise<number | null>((resolve) => serve.once("exit", resolve));
	// The fixture holds every listen for 1.5 s: SIGTERM arrives while the gateway is still starting.
	await new Promise<void>((resolve, reject) => {
		serve.stderr.setEncoding("utf8").on("data", (data: string) => { stderr += data; if (stderr.includes("DELAYING listen")) resolve(); });
		void exited.then(() => reject(new Error(`serve exited before listening: ${stderr}`)));
	});
	serve.kill("SIGTERM");
	assert.equal(await exited, 0, stderr);
	assert.equal(stdout, "", "no listening report");
	assert.equal(existsSync(join(dir, "run", "pi-dash")), false, "the manager runtime was not started");
});

test("a configuration listens on specific addresses and lists each origin once", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-dash-config-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const path = join(dir, "config.json");
	const config = { listen: ["192.168.1.20", "10.8.0.2"], port: 17443, urls: ["https://192.168.1.20:17443", "https://10.8.0.2:17443"], label: "host",
		cert: join(dir, "server.crt"), key: join(dir, "server.key"), devices: join(dir, "devices.json"), auditDir: join(dir, "audit") };
	const load = (change: object) => { writeFileSync(path, JSON.stringify({ ...config, ...change })); return loadConfig(path); };
	assert.deepEqual(load({}), config);
	// Each of these would listen on every interface.
	for (const address of ["0.0.0.0", "::", "0:0:0:0:0:0:0:0", "::ffff:0.0.0.0"]) assert.throws(() => load({ listen: [address] }), /specific IP addresses/, address);
	// The same address twice, however written: it would fail to start with EADDRINUSE.
	for (const pair of [["10.8.0.2", "10.8.0.2"], ["::1", "0:0:0:0:0:0:0:1"], ["fe80::1%lo", "FE80::1%lo"], ["127.0.0.1", "::ffff:127.0.0.1"]]) assert.throws(() => load({ listen: pair }), /different/, pair.join(" "));
	assert.deepEqual(load({ listen: ["::1", "127.0.0.1", "fe80::1%lo", "fe80::1%wlo1"] }).listen, ["::1", "127.0.0.1", "fe80::1%lo", "fe80::1%wlo1"], "different addresses stay as written");
	// The phone refuses a pairing that lists one origin twice, however it is written.
	assert.throws(() => load({ urls: ["https://192.168.1.20", "https://192.168.1.20:443/"] }), /different origin/);
	// The phone reads an IPv4-mapped IPv6 host as its IPv4 address (OkHttp), so these are one origin too.
	assert.throws(() => load({ urls: ["https://127.0.0.1:7443", "https://[::ffff:127.0.0.1]:7443"] }), /different origin/);
	assert.throws(() => load({ urls: ["https://[0:0:0:0:0:FFFF:7F00:1]:7443", "https://127.0.0.1:7443"] }), /different origin/);
	// A configuration from before several addresses fails loudly (docs/ANDROID.md describes the upgrade).
	assert.throws(() => load({ listen: "192.168.1.20", urls: undefined, url: "https://192.168.1.20:17443" }), /Invalid gateway configuration/);
});

test("local CLI provisions a private certificate/device and revokes without exposing tokens in list", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-dash-provision-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const cli = (...args: string[]) => execFileSync(process.execPath, ["src/server/main.ts", ...args, "--dir", dir], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
	assert.throws(() => cli("init", "--url", "https://127.0.0.1:7443", "--url", "https://10.8.0.2:7444"), /same port/);
	// init checks the configuration it would write with the same rules, before writing anything.
	assert.throws(() => cli("init", "--url", "https://127.0.0.1:7443", "--listen", "0.0.0.0"), /specific IP addresses/);
	assert.throws(() => cli("init", "--url", "https://127.0.0.1:7443", "--url", "https://127.0.0.1:7443"), /different origin/);
	assert.equal(existsSync(join(dir, "config.json")) || existsSync(join(dir, "server.key")), false);
	cli("init", "--url", "https://127.0.0.1:7443", "--url", "https://10.8.0.2:7443", "--listen", "127.0.0.1", "--listen", "10.8.0.2");
	// A leftover allowlist must fail loudly, not be silently ignored as if it still restricted the phone.
	const configPath = join(dir, "config.json");
	const config = JSON.parse(readFileSync(configPath, "utf8"));
	assert.equal("projectRoots" in config, false);
	writeFileSync(configPath, JSON.stringify({ ...config, projectRoots: [dir] }));
	assert.throws(() => cli("list"), /Invalid gateway configuration/);
	writeFileSync(configPath, JSON.stringify(config));
	const pairing = JSON.parse(cli("pair", "--name", "phone"));
	assert.equal(pairing.version, 2);
	// The phone gets every address, in order, and the certificate is valid for each.
	assert.deepEqual(pairing.urls, ["https://127.0.0.1:7443", "https://10.8.0.2:7443"]);
	assert.deepEqual(config.listen, ["127.0.0.1", "10.8.0.2"]);
	assert.equal(new X509Certificate(pairing.caCertificate).subjectAltName, "IP Address:127.0.0.1, IP Address:10.8.0.2");
	assert.equal(pairing.token.length, 43);
	assert.equal(statSync(join(dir, "server.key")).mode & 0o777, 0o600);
	assert.equal(statSync(join(dir, "devices.json")).mode & 0o777, 0o600);
	assert.ok(!cli("list").includes(pairing.token));
	cli("revoke", "--id", pairing.deviceId);
	assert.equal(JSON.parse(cli("list")).length, 0);
	assert.throws(() => cli("init", "--url", "https://127.0.0.1:7443"));
});

test("receipts preserve uncertainty, reject reused content IDs, and do not rerun work", async () => {
	const done: string[] = [];
	const receipts = new Receipts((_device, r) => done.push(r.state));
	let calls = 0;
	const first = receipts.submit("device", "id", { a: 1, b: 2 }, async () => { calls++; throw new UncertainCommandError("lost ack"); });
	assert.equal(receipts.submit("device", "id", { b: 2, a: 1 }, async () => { calls++; }), first);
	await until(() => done.length === 1);
	assert.equal(first.state, "unknown"); assert.equal(calls, 1);
	assert.throws(() => receipts.submit("device", "id", { a: 2 }, async () => {}), /different content/);
	assert.equal(new Receipts(() => {}).get("device", "id"), undefined);
	const typed = new Receipts(() => {}).submit("device", "typed", { command: "swarm" }, async () => ({ schemaVersion: 1, accepted: true, seq: 43 }));
	await until(() => typed.state === "accepted");
	assert.deepEqual(typed.result, { schemaVersion: 1, accepted: true, seq: 43 }, "a typed bridge receipt survives the gateway receipt");
});

test("mobile contract fixtures and projections keep missing metrics missing and strip terminal controls", () => {
	assert.equal(clean("\x1b[31mred\x1b[0m\u0000"), "red");
	const runtime = new ManagerRuntime();
	runtime.store.setState(11, { pid: 11, instanceId: "incarnation", sessionId: "session", cwd: "/project", phase: "idle", phaseSince: 1, lastEventAt: 1, usage: { direct: emptyUsage(), indirect: emptyUsage() }, usageMinutes: [], tools: [], timeline: [], models: [], asks: [], prompts: [], slashCommands: [
		{ name: "model", description: "Switch the session's model", argumentHint: "<provider/modelId>", source: "builtin" },
		{ name: "skill:commit", description: "Commit work", source: "skill" },
	] });
	const row = runtime.store.rows.get("11")!;
	assert.equal(summary(row).resources, null);
	assert.deepEqual(new Sessions(runtime).detail(sessionRef(row)).slashCommands.map((command) => command.name), ["model", "skill:commit"], "the phone sees the prompt's slash commands in selected detail");
	assert.notEqual(sessionRef(row), sessionRef({ ...row, bridge: { ...row.bridge!, instanceId: "new" } }));
	const fixture = JSON.parse(readFileSync(new URL("../api/fixtures/snapshot.json", import.meta.url), "utf8"));
	assert.equal(fixture.version, 1);
	assert.deepEqual(fixture.sessions[0], summary(row));
	const schemas = JSON.parse(readFileSync(new URL("../api/requests.schema.json", import.meta.url), "utf8"));
	assert.deepEqual(schemas, JSON.parse(JSON.stringify({ command: CommandRequestSchema, directories: DirectoriesRequestSchema, git: GitRequestSchema, launch: LaunchRequestSchema, memories: MemoriesRequestSchema, memoryChange: MemoryChangeRequestSchema, subscribe: SubscriptionSchema })));
	assert.deepEqual(JSON.parse(readFileSync(new URL("../api/fixtures/directories.json", import.meta.url), "utf8")), directoriesFixture(), "regenerate with npm run api:generate");
});

test("a session that summarizes the branch it leaves says so, and takes no prompt and no other move meanwhile", () => {
	const runtime = new ManagerRuntime();
	runtime.store.setState(11, { pid: 11, instanceId: "incarnation", sessionId: "session", cwd: "/project", phase: "working", phaseSince: 1, lastEventAt: 1, activity: { kind: "summarizing", since: 1 }, usage: { direct: emptyUsage(), indirect: emptyUsage() }, usageMinutes: [], tools: [], timeline: [], models: [], asks: [], prompts: [], slashCommands: [] });
	const overview = summary(runtime.store.rows.get("11")!);
	assert.deepEqual([overview.status.kind, overview.status.label], ["working", "summarizing"]);
	assert.deepEqual([overview.commands.prompt, overview.commands.tree, overview.commands.label], ["The session is moving in its tree; prompt when it has moved", "Move in the session tree only while idle", null]);
});

test("the phone gets a project's memories as the dashboard finds and recalls them", () => {
	const pages = memoriesFixture();
	const fixture = JSON.parse(readFileSync(new URL("../api/fixtures/memories.json", import.meta.url), "utf8"));
	assert.deepEqual(fixture, JSON.parse(JSON.stringify(pages)), "regenerate with npm run api:generate");
	assert.deepEqual([pages.find.total, pages.find.matched, pages.find.rows.map((row) => [row.title, row.recalls, row.score])], [34, 2, [["Relay protocol", 57, null], ["Temporary: release freeze", 0, null]]]);
	assert.deepEqual(Object.keys(pages.find.facets), ["type", "verification", "source", "tag"]);
	assert.deepEqual([pages.recall.matched, pages.recall.rows.length, pages.recall.rows[0].title], [14, 12, "Performance budget"]);
	assert.ok(pages.recall.rows.every((row) => typeof row.score === "number" && row.factors !== null));
	assert.ok(JSON.stringify(pages).length < 100_000, "a page stays far below what the phone accepts");
});

test("mobile projections keep live background work working without attention and drop it for an exited session", () => {
	const runtime = new ManagerRuntime();
	runtime.store.setState(11, { pid: 11, instanceId: "incarnation", sessionId: "session", cwd: "/project", phase: "idle", phaseSince: 1, lastEventAt: 1, usage: { direct: emptyUsage(), indirect: emptyUsage() }, usageMinutes: [], tools: [], timeline: [], models: [], asks: [], prompts: [], slashCommands: [] });
	const row = runtime.store.rows.get("11")!;
	row.bridge!.lastSettledAt = 5;
	row.resources = {
		directCpu: 0.5, indirectCpu: 0.2, directMem: 1e8, indirectMem: 2e8, directGpuMem: 0, indirectGpuMem: 0,
		consumers: [], childProcesses: 1,
		background: [
			{ kind: "job", label: "nightly-\x1b[31mbuild", detail: "npm run test\x1b[31m\u0000", startedAt: 10, cpu: 0.3, rss: 1e8 },
			{ kind: "subagent", label: "coder", detail: "Review the parser", startedAt: 20, cpu: 0.1, rss: 5e7 },
		],
	};
	runtime.store.tick(30);
	const sessions = new Sessions(runtime);
	for (const session of [sessions.overview()[0], sessions.detail(sessionRef(row))]) {
		assert.equal(session.status.kind, "working", "the phone uses the same background-aware status as the dashboard");
		assert.equal(session.attentionKey, null, "no needs-you notification for background work");
	}
	assert.deepEqual(summary(row).resources?.background, [
		{ kind: "job", label: "nightly-build", detail: "npm run test", startedAt: 10, cpu: 0.3, memory: 1e8 },
		{ kind: "subagent", label: "coder", detail: "Review the parser", startedAt: 20, cpu: 0.1, memory: 5e7 },
	]);
	const background = row.resources.background;
	row.resources.background = [];
	runtime.store.tick(31);
	assert.equal(summary(row).status.kind, "needs-you");
	assert.ok(summary(row).attentionKey);
	row.resources.background = background;
	row.exitedAt = 32;
	runtime.store.tick(32);
	assert.equal(summary(row).status.kind, "exited");
	assert.deepEqual(summary(row).resources?.background, [], "an exited session has no live background work");
});

test("usage is still indexing until this machine and every connected host have scanned; a host that is not connected is not waited for", () => {
	const runtime = new ManagerRuntime({ hosts: ["up", "down"] });
	runtime.network.remote("up").status = { kind: "online", since: 1, hostname: "up" };
	runtime.network.remote("down").status = { kind: "offline", since: 1, error: "unreachable" };
	const report = () => usageReport(runtime, Date.UTC(2026, 0, 15, 12));
	runtime.usage.apply({ scanned: true, durationMs: 0, removed: [], changed: [] });
	assert.deepEqual([report().indexing, report().hosts.map((host) => host.indexing)], [true, [true, false]]);
	runtime.usage.applyRemote("up", { reset: true, changed: [], removed: [], scanned: true });
	assert.deepEqual([report().indexing, report().hosts.map((host) => host.indexing)], [false, [false, false]]);
});

test("the usage tab gets the dashboard's usage view as data", (t) => {
	const tz = process.env.TZ;
	process.env.TZ = "UTC";
	t.after(() => {
		if (tz === undefined) delete process.env.TZ;
		else process.env.TZ = tz;
	});
	const report = usageFixture();
	const fixture = JSON.parse(readFileSync(new URL("../api/fixtures/usage.json", import.meta.url), "utf8"));
	assert.deepEqual(fixture, JSON.parse(JSON.stringify(report)), "regenerate with npm run api:generate");
	const [today, week] = report.ranges;
	// An open session is named as in the session list, and its subagents count toward it. Remote hosts' sessions
	// are counted too, named with their host as in the session list.
	assert.deepEqual(today.cost.sessions, [{ label: "pi-dash", open: true, value: 3.25 }, { label: "train@box00", open: true, value: 1.5 }]);
	assert.equal(today.cost.series.at(-1), 4.5);
	// An ended session is named by project and first prompt (or name). Without a price it has tokens, not cost.
	assert.deepEqual(week.tokens.sessions.map((s) => s.label), ["site \u203a Fix the header", "pi-dash", "train@box00 \u203a Evaluate the run", "train@box00", "notes@boxhome \u203a Release notes"]);
	assert.deepEqual(week.cost.sessions.map((s) => s.label), ["pi-dash", "train@box00", "notes@boxhome \u203a Release notes"]);
	assert.deepEqual(week.tokens.models, [{ name: "gpt-6", value: 8e6 }, { name: "claude-opus", value: 3.6e6 }], "one model through two accounts, or two hosts, is one model");
	// 7 and 30 days are whole 6-hour and daily buckets; the last holds the latest 6 or 24 hours, not the current hour alone.
	assert.equal(week.cost.series.length, 28);
	assert.equal(week.cost.series.at(-1), 4.75);
	assert.equal(report.ranges[2].tokens.series.length, 30);
	assert.deepEqual(report.ranges[2].tokens.series.slice(-2), [8e6, 3.1e6]);
	// Each machine's share: this one (null), then the remote hosts in hosts.json order, with or without usage.
	assert.deepEqual(today.cost.hosts, [{ host: null, value: 3.25 }, { host: "box00", value: 1.5 }, { host: "boxhome", value: 0 }]);
	assert.deepEqual(week.tokens.hosts, [{ host: null, value: 8.1e6 }, { host: "box00", value: 3e6 }, { host: "boxhome", value: 5e5 }]);
	assert.deepEqual(report.hosts, [{ host: "box00", status: "online", indexing: false }, { host: "boxhome", status: "offline", indexing: false }]);
	assert.deepEqual(report.quota?.map(({ provider, status }) => ({ provider, status })), [{ provider: "anthropic", status: "fresh" }, { provider: "codex", status: "stale" }]);
	assert.deepEqual(report.quota![0].windows.map((w) => w.usedPercent), [0, 57]);
	assert.deepEqual(report.quota![0].windows[0], { label: "5h", usedPercent: 0, resetAt: null });
	assert.deepEqual(report.quota![1].windows.map((w) => w.label), ["7d"]);
	assert.equal(report.quota![1].message, "Usage endpoint HTTP 429");
	assert.deepEqual(report.cooldowns, [{ provider: "anthropic", until: report.at + 3_600_000 }], "expired cooldowns are omitted, not converted to quota balances");
});

test("the context tab gets measured totals, estimated parts and cumulative scopes as data", () => {
	const report = contextFixture();
	const fixture = JSON.parse(readFileSync(new URL("../api/fixtures/context.json", import.meta.url), "utf8"));
	assert.deepEqual(fixture, JSON.parse(JSON.stringify(report)), "regenerate with npm run api:generate");
	const [open, today, all] = report.scopes;
	assert.deepEqual(report.scopes.map((scope) => scope.scope), ["open", "today", "30d"]);
	assert.deepEqual(open.rows.map((row) => [row.label, row.tokens, row.window, row.percent]), [
		["pi-dash", 166_000, 200_000, 83],
		["legacy", 40_000, 200_000, 20],
		["Site redesign", null, 200_000, null],
	]);
	assert.equal(open.rows[0].breakdown?.unattributed, 18_000);
	assert.equal(open.rows[1].breakdown, null, "an older bridge keeps its measured total without a composition");
	assert.equal(open.rows[2].breakdown?.totalBasis, "estimate");
	assert.equal(open.rows[2].breakdown?.unattributed, null, "an unknown total stays unknown");
	assert.deepEqual(open.cumulative.parts, { system: 14_000, tools: 17_000, injected: 30_000, user: 7_000, assistant: 18_000, toolResults: 70_000, summary: 2_000 });
	assert.equal(open.cumulative.compositionTokens, 166_000);
	assert.equal(open.cumulative.fillTokens, 206_000);
	assert.equal(open.cumulative.fillWindows, 400_000);
	assert.deepEqual([open.cumulative.near, open.cumulative.unknown, open.cumulative.unbridged], [1, 1, 0]);
	assert.equal(open.cumulative.endedTokens, 0);
	assert.equal(today.rows.length, 4);
	assert.deepEqual(today.rows[1].label, "site \u203a Fix the header");
	assert.equal(today.rows[1].window, null, "an ended session's window is unknown until the catalog supplies it");
	assert.equal(today.cumulative.endedTokens, 90_000);
	assert.equal(today.cumulative.endedSessions, 1);
	assert.equal(today.cumulative.unknown, 1);
	assert.equal(today.cumulative.fillTokens, 206_000);
	assert.equal(today.cumulative.fillWindows, 400_000);
	assert.equal(all.rows.length, 5);
	assert.equal(all.cumulative.endedTokens, 90_000);
	assert.equal(all.cumulative.unknown, 2);
	assert.deepEqual(open.cumulative.hosts, [{ host: null, tokens: 206_000 }]);
	assert.deepEqual(today.cumulative.models, [{ model: "claude-opus-5-5", tokens: 90_000, sessions: 1 }], "only the ended fixture row carries a model");
});

test("pi-dash-server list reports a missing configuration directory without failing", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-dash-server-missing-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const missing = join(dir, "not-there");
	const list = spawnSync(process.execPath, [SERVER_MAIN, "list", "--dir", missing], { encoding: "utf8", timeout: 30_000 });
	assert.equal(list.status, 0, list.stderr);
	assert.equal(list.stderr, "");
	assert.match(list.stdout, /^No gateway configuration at .*not-there\/config\.json\. Create one with pi-dash-server init/m);
	assert.equal(existsSync(missing), false, "listing creates nothing");
	// Only list degrades; commands that need the configuration still fail on it.
	const pair = spawnSync(process.execPath, [SERVER_MAIN, "pair", "--dir", missing], { encoding: "utf8", timeout: 30_000 });
	assert.equal(pair.status, 1);
	assert.match(pair.stderr, /ENOENT/);
});
