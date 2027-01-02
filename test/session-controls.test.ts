import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ManagerRuntime } from "../src/manager/runtime.ts";
import type { SessionRow } from "../src/manager/model/store.ts";
import { emptyUsage, MAX_SUGGESTION_DIRECTION, type Command } from "../src/protocol/index.ts";
import { commandRequest } from "../src/server/contract.ts";
import { Sessions, summary } from "../src/server/sessions.ts";
import { posixTest } from "./platform.ts";

const posix = posixTest("the fake screen is a shell script");

function fixture() {
	const runtime = new ManagerRuntime({ hosts: ["box"] });
	runtime.store.setState(11, { pid: 11, instanceId: "instance", sessionId: "session", sessionFile: "/sessions/saved.jsonl", cwd: "/project", phase: "idle", phaseSince: 1, lastEventAt: 1, usage: { direct: emptyUsage(), indirect: emptyUsage() }, usageMinutes: [], tools: [], timeline: [], models: [], asks: [], prompts: [], slashCommands: [] });
	return { runtime, row: runtime.store.rows.get("11")!, sessions: new Sessions(runtime) };
}

test("reload, new session and restart are typed, idle-only actions; restart needs a saved conversation", () => {
	const { row } = fixture();
	for (const kind of ["reload", "new", "restart"] as const) {
		assert.equal(commandRequest.Check({ requestId: randomUUID(), epoch: randomUUID(), revision: summary(row).revision, command: { kind } }), true);
		assert.equal(summary(row).commands[kind], null);
		row.bridge!.phase = "working";
		assert.match(summary(row).commands[kind]!, /idle/);
		row.bridge!.phase = "idle";
		row.bridge!.asks = [{ id: 1, question: "why", answer: "", askedAt: 1, status: "answering" }];
		assert.match(summary(row).commands[kind]!, /side question/);
		row.bridge!.asks = [];
	}
	row.bridge!.sessionFile = undefined;
	assert.match(summary(row).commands.restart!, /saved/);
	assert.equal(summary(row).commands.reload, null);
	assert.equal(summary(row).commands.new, null, "a new session does not need a saved conversation");
	row.connected = false;
	assert.match(summary(row).commands.reload!, /disconnected/);
	assert.match(summary(row).commands.new!, /disconnected/);
	assert.match(summary(row).commands.restart!, /disconnected/);
});

test("suggestion requests are typed idle-only actions with the same revision guards", async (t) => {
	const { runtime, row, sessions } = fixture();
	const input = { requestId: randomUUID(), epoch: randomUUID(), revision: summary(row).revision, command: { kind: "suggest" as const } };
	assert.equal(commandRequest.Check(input), true);
	assert.equal(summary(row).commands.suggest, null);
	const shaped = { ...input, command: { kind: "suggest" as const, direction: "focus on the failing tests" } };
	assert.equal(commandRequest.Check(shaped), true, "a bounded direction is part of the typed suggestion command");
	assert.equal(commandRequest.Check({ ...input, command: { kind: "suggest" as const, direction: "" } }), false, "an empty direction is rejected instead of silently ignored");
	assert.equal(commandRequest.Check({ ...input, command: { kind: "suggest" as const, direction: "x".repeat(MAX_SUGGESTION_DIRECTION + 1) } }), false, "an overlong direction is rejected");
	const sent: Command[] = [];
	t.mock.method(runtime.network, "send", async (_row: SessionRow, command: Command) => { sent.push(command); });
	await assert.rejects(sessions.command(summary(row).id, { ...input, revision: "0".repeat(32) }), /state changed/);
	await sessions.command(summary(row).id, input);
	assert.deepEqual(sent, [{ kind: "suggest" }]);
	await sessions.command(summary(row).id, shaped);
	assert.deepEqual(sent.at(-1), { kind: "suggest", direction: "focus on the failing tests" }, "the gateway forwards the direction unchanged");
	row.bridge!.phase = "working";
	assert.match(summary(row).commands.suggest!, /idle/);
	await assert.rejects(sessions.command(summary(row).id, { ...input, revision: summary(row).revision }), /idle/);
	row.bridge!.phase = "idle";
	row.connected = false;
	assert.match(summary(row).commands.suggest!, /disconnected/);
	row.exitedAt = Date.now();
	assert.equal(summary(row).commands.suggest, "Session exited");
});

test("resume is a typed exited-only action for a saved conversation", async (t) => {
	const { runtime, row, sessions } = fixture();
	assert.equal(commandRequest.Check({ requestId: randomUUID(), epoch: randomUUID(), revision: summary(row).revision, command: { kind: "resume" } }), true);
	assert.match(summary(row).commands.resume!, /Only exited sessions/);
	row.exitedAt = Date.now();
	assert.equal(summary(row).commands.resume, null);
	row.bridge!.sessionFile = undefined;
	assert.match(summary(row).commands.resume!, /saved/);
	row.bridge!.sessionFile = "/sessions/saved.jsonl";
	const resumed = t.mock.method(runtime, "resume", async (target: SessionRow) => { assert.equal(target, row); });
	const current = summary(row);
	const input = { requestId: randomUUID(), epoch: randomUUID(), revision: current.revision, command: { kind: "resume" as const } };
	await assert.rejects(sessions.command(current.id, { ...input, revision: "0".repeat(32) }), /state changed/);
	await sessions.command(current.id, input);
	assert.equal(resumed.mock.callCount(), 1);
});

posix("local resume launches the exited session's saved conversation", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-resume-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const cwd = join(root, "project"); mkdirSync(cwd);
	const file = join(root, "saved.jsonl"); writeFileSync(file, "saved conversation");
	const bin = join(root, "bin"); mkdirSync(bin);
	const record = join(root, "arguments");
	writeFileSync(join(bin, "screen"), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "Screen version 4.09.01 (GNU)"; exit 0; fi\nif [ "$1" = "-ls" ]; then exit 0; fi\nprintf "%s\\n" "$@" > "' + record + '"\n', { mode: 0o700 });
	const path = process.env.PATH; process.env.PATH = `${bin}:${path}`;
	t.after(() => { process.env.PATH = path; });
	const config = process.env.XDG_CONFIG_HOME; process.env.XDG_CONFIG_HOME = join(root, "config");
	t.after(() => { if (config === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = config; });
	const runtime = new ManagerRuntime({ runtimeDir: join(root, "run"), agent: join(root, "agent"), cacheDir: join(root, "cache") });
	runtime.store.setState(11, { pid: 11, instanceId: "instance", sessionId: "session", sessionFile: file, cwd, phase: "idle", phaseSince: 1, lastEventAt: 1, usage: { direct: emptyUsage(), indirect: emptyUsage() }, usageMinutes: [], tools: [], timeline: [], models: [], asks: [], prompts: [], slashCommands: [] });
	runtime.store.bye(11, "quit");
	const row = runtime.store.rows.get("11")!;
	let launched: unknown[] | undefined;
	t.mock.method(runtime.store, "expectLaunch", (...args: unknown[]) => { launched = args; });
	await runtime.resume(row);
	assert.equal(readFileSync(record, "utf8").split("\n").at(-2), file);
	assert.match(String(launched?.[0]), /^pi-project-/);
	assert.deepEqual(launched?.slice(1), [row.slot, "11", undefined]);
	assert.equal(readFileSync(file, "utf8"), "saved conversation");
});

test("remote resume launches the saved conversation on the session host", async (t) => {
	const { runtime, row } = fixture();
	runtime.store.setState(row.pid, row.bridge!, "box");
	runtime.store.bye(row.pid, "quit", "box");
	const exited = runtime.store.rows.get("box:11")!;
	const remote = runtime.network.remote("box");
	const request = t.mock.method(remote, "request", async (op: string, params: unknown) => {
		assert.equal(op, "launch");
		assert.deepEqual(params, { cwd: "/project", label: "project", sessionFile: "/sessions/saved.jsonl" });
		return "pi-project-replacement";
	});
	let launched: unknown[] | undefined;
	t.mock.method(runtime.store, "expectLaunch", (...args: unknown[]) => { launched = args; });
	await runtime.resume(exited);
	assert.equal(request.mock.callCount(), 1);
	assert.deepEqual(launched, ["pi-project-replacement", exited.slot, "box:11", "box"]);
});

test("remote restart runs on the session host with only its exact identity", async (t) => {
	const { runtime, row } = fixture();
	runtime.store.setState(row.pid, row.bridge!, "box");
	const remote = runtime.network.remote("box");
	const request = t.mock.method(remote, "request", async (op: string, params: unknown, timeout: number) => {
		assert.equal(op, "restart");
		assert.deepEqual(params, { target: { pid: row.pid, sessionId: "session", instanceId: "instance" } });
		assert.equal(timeout, 25_000);
		return "pi-saved-replacement";
	});
	await runtime.restart(runtime.store.rows.get("box:11")!);
	assert.equal(request.mock.callCount(), 1);
});

test("lifecycle actions preserve revision guards and route restart to the host lifecycle, not a prompt", async (t) => {
	const { runtime, row, sessions } = fixture();
	const sent: unknown[] = [];
	t.mock.method(runtime.network, "send", async (_row: SessionRow, command: Command) => { sent.push(command); });
	const restart = t.mock.method(runtime, "restart", async (target: SessionRow) => { assert.equal(target, row); });
	for (const kind of ["reload", "new", "restart"] as const) {
		const current = summary(row);
		const input = { requestId: randomUUID(), epoch: randomUUID(), revision: current.revision, command: { kind } };
		await assert.rejects(sessions.command(current.id, { ...input, revision: "0".repeat(32) }), /state changed/);
		await sessions.command(current.id, input);
	}
	assert.deepEqual(sent, [{ kind: "reload" }, { kind: "new" }]);
	assert.equal(restart.mock.callCount(), 1);
});

test("slash prompts are ordinary prompt commands and reach the bridge unchanged", async (t) => {
	const { runtime, row, sessions } = fixture();
	row.bridge!.slashCommands = [
		{ name: "model", description: "Switch the session's model", argumentHint: "<provider/modelId>", source: "builtin" },
		{ name: "skill:commit", description: "Commit work", source: "skill" },
	];
	assert.deepEqual(sessions.detail(summary(row).id).slashCommands.map((command) => command.name), ["model", "skill:commit"]);
	const sent: Command[] = [];
	t.mock.method(runtime.network, "send", async (_row: SessionRow, command: Command) => { sent.push(command); });
	const input = { requestId: randomUUID(), epoch: randomUUID(), revision: summary(row).revision, command: { kind: "prompt" as const, text: "/skill:commit now" } };
	assert.equal(commandRequest.Check(input), true);
	await sessions.command(summary(row).id, input);
	assert.deepEqual(sent, [{ kind: "prompt", text: "/skill:commit now" }], "the gateway no longer refuses a slash prompt");
	row.bridge!.phase = "working";
	await assert.rejects(sessions.command(summary(row).id, { ...input, revision: summary(row).revision }), /steer or follow-up/);
});
