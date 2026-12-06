// BridgeHub against real unix sockets standing in for bridges of other protocol versions.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BridgeHub, UncertainCommandError } from "../src/manager/collectors/bridges.ts";
import { emptyUsage, encodeMessage, LineDecoder, PROTOCOL_VERSION, type QueryMessage, type SessionState, socketPath } from "../src/protocol/index.ts";
import { posixTest } from "./platform.ts";

const test = posixTest("bridges listen on unix sockets");

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A bridge that greets with `version` and sends a snapshot right after, as real bridges of every version do. */
function fakeBridge(path: string, version: number): Promise<Server> {
	const state: SessionState = { pid: process.pid, cwd: "/p", sessionId: "s", instanceId: "instance", phase: "idle", phaseSince: 0, lastEventAt: 0, usage: { direct: emptyUsage(), indirect: emptyUsage() }, usageMinutes: [], tools: [], timeline: [], models: [], asks: [], prompts: [], slashCommands: [] };
	const server = createServer((socket) => {
		socket.write(encodeMessage({ type: "hello", version, instanceId: "test" }));
		socket.write(encodeMessage({ type: "snapshot", state }));
		socket.on("error", () => {});
	});
	return new Promise((resolve) => server.listen(path, () => resolve(server)));
}

test("a session whose bridge was incompatible is picked up once /reload replaces the bridge", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-dash-hub-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	// The socket is named after a live pid, as real bridges are.
	const path = socketPath(process.pid, dir);
	const events: string[] = [];
	const hub = new BridgeHub(dir, {
		onState: () => events.push("state"),
		onBye: () => {},
		onDisconnect: () => {},
		onIncompatible: (_pid, version) => events.push(`incompatible v${version}`),
	});
	t.after(() => hub.close());

	const old = await fakeBridge(path, PROTOCOL_VERSION - 1);
	t.after(() => old.close());
	hub.scan();
	await sleep(200);
	hub.scan();
	await sleep(200);
	assert.deepEqual(events, [`incompatible v${PROTOCOL_VERSION - 1}`], "an incompatible bridge is reported once, not retried");

	// /reload: the old instance removes its socket and the new one listens at the same path.
	await new Promise((resolve) => old.close(resolve));
	try {
		unlinkSync(path);
	} catch {}
	const current = await fakeBridge(path, PROTOCOL_VERSION);
	t.after(() => current.close());
	hub.scan();
	await sleep(200);
	assert.deepEqual(events, [`incompatible v${PROTOCOL_VERSION - 1}`, "state"]);
	assert.ok(hub.isConnected(process.pid));
});

test("a query resolves to what the session answers; without an answer it failed, and nothing may have run", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-dash-hub-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const state: SessionState = { pid: process.pid, cwd: "/p", sessionId: "s", instanceId: "instance", phase: "idle", phaseSince: 0, lastEventAt: 0, usage: { direct: emptyUsage(), indirect: emptyUsage() }, usageMinutes: [], tools: [], timeline: [], models: [], asks: [], prompts: [], slashCommands: [] };
	const asked: QueryMessage[] = [];
	// Answers for the tree, refuses an entry, and hangs up on any other question.
	const bridge = createServer((socket) => {
		socket.write(encodeMessage({ type: "hello", version: PROTOCOL_VERSION, instanceId: "test" }));
		socket.write(encodeMessage({ type: "snapshot", state }));
		const decoder = new LineDecoder();
		socket.setEncoding("utf8");
		socket.on("data", (chunk: string) => {
			for (const message of decoder.push(chunk) as QueryMessage[]) {
				asked.push(message);
				if (message.query.kind === "tree") socket.write(encodeMessage({ type: "result", id: message.id, ok: true, value: { leafId: null, matched: 0, rows: [] } }));
				else if (message.query.kind === "entry" && message.query.id === "gone") socket.write(encodeMessage({ type: "result", id: message.id, ok: false, error: "entry no longer exists; refresh the tree" }));
				else socket.destroy();
			}
		});
		socket.on("error", () => {});
	});
	await new Promise<void>((resolve) => bridge.listen(socketPath(process.pid, dir), resolve));
	t.after(() => bridge.close());
	const hub = new BridgeHub(dir, { onState: () => {}, onBye: () => {}, onDisconnect: () => {}, onIncompatible: () => {} });
	t.after(() => hub.close());
	hub.scan();
	for (let waited = 0; !hub.isConnected(process.pid) && waited < 3000; waited += 20) await sleep(20);

	assert.deepEqual(await hub.query(state, { kind: "tree", filter: "user-only" }), { leafId: null, matched: 0, rows: [] });
	assert.deepEqual([asked[0].type, asked[0].query, asked[0].target], ["query", { kind: "tree", filter: "user-only" }, { pid: process.pid, sessionId: "s", instanceId: "instance" }]);
	await assert.rejects(hub.query(state, { kind: "entry", id: "gone" }), /entry no longer exists/);
	await assert.rejects(hub.query({ ...state, instanceId: "earlier" }, { kind: "tree", filter: "default" }), /session changed/);
	assert.equal(asked.length, 2, "a question for another incarnation is not sent");
	await assert.rejects(hub.query(state, { kind: "entry", id: "any" }), (error: Error) => /disconnected before it answered/.test(error.message) && !(error instanceof UncertainCommandError));
});
