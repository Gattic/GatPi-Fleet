import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { commandRequest } from "../src/server/contract.ts";
import { Sessions, summary } from "../src/server/sessions.ts";
import { ManagerRuntime } from "../src/manager/runtime.ts";
import type { SessionRow } from "../src/manager/model/store.ts";
import { emptyUsage, type Command } from "../src/protocol/index.ts";
import { swarmFixture, swarmRunFixture } from "../scripts/swarm-fixture.ts";

function fixture(runOverrides = {}) {
	const runtime = new ManagerRuntime({ hosts: [] });
	const run = swarmRunFixture({ runId: "swarm_control", ...runOverrides });
	runtime.store.setState(11, {
		pid: 11, instanceId: "instance", sessionId: "session", cwd: "/project", phase: "idle", phaseSince: 1,
		lastEventAt: 1, usage: { direct: emptyUsage(), indirect: emptyUsage() }, usageMinutes: [], tools: [], timeline: [],
		models: [], asks: [], prompts: [], slashCommands: [], swarm: swarmFixture({ runs: [run] }),
	});
	const row = runtime.store.rows.get("11")!;
	return { runtime, row, run, sessions: new Sessions(runtime) };
}

const request = (row: SessionRow, command: Command): any => ({
	requestId: randomUUID(), epoch: randomUUID(), revision: summary(row).revision, command,
});

test("swarm control is a typed, confirmed, stale-target-checked command", async (t) => {
	const { runtime, row, run, sessions } = fixture();
	const pause = request(row, { kind: "swarm", commandId: randomUUID(), operation: "pause", runId: run.runId, expectedSeq: run.seq, expectedState: run.state, confirmation: run.runId });
	assert.equal(commandRequest.Check(pause), true);
	assert.equal(summary(row).commands.swarm, null);
	for (const invalid of [
		{ ...pause, command: { ...pause.command, confirmation: undefined } },
		{ ...pause, command: { ...pause.command, expectedSeq: -1 } },
		{ ...pause, command: { ...pause.command, operation: "explode" } },
		{ ...pause, command: { kind: "swarm", commandId: randomUUID(), operation: "message", runId: run.runId, expectedSeq: run.seq, recipient: "lead" } },
	]) assert.equal(commandRequest.Check(invalid), false, JSON.stringify(invalid).slice(0, 100));
	const message = request(row, { kind: "swarm", commandId: randomUUID(), operation: "message", runId: run.runId, expectedSeq: run.seq, recipient: "lead", text: "focus on the failing test" });
	assert.equal(commandRequest.Check(message), true);

	const sent: Command[] = [];
	t.mock.method(runtime.network, "send", async (_row: SessionRow, command: Command) => {
		sent.push(command);
		return { schemaVersion: 1, commandId: (command as any).commandId, operation: (command as any).operation, runId: run.runId, accepted: true, state: "paused", seq: run.seq + 1, at: new Date().toISOString() };
	});
	await assert.rejects(sessions.command(summary(row).id, { ...pause, revision: "0".repeat(32) }), /state changed/);
	await assert.rejects(sessions.command(summary(row).id, { ...pause, command: { ...pause.command, expectedSeq: run.seq + 1 } }), /changed since it was reviewed/);
	await assert.rejects(sessions.command(summary(row).id, { ...pause, command: { ...pause.command, expectedState: "paused" } }), /not paused/);
	await assert.rejects(sessions.command(summary(row).id, { ...pause, command: { ...pause.command, confirmation: "swarm_other" } }), /Confirm the exact run/);
	const receipt = await sessions.command(summary(row).id, pause) as { at: string } & Record<string, unknown>;
	assert.deepEqual(receipt, { schemaVersion: 1, commandId: (pause.command as any).commandId, operation: "pause", runId: run.runId, accepted: true, state: "paused", seq: run.seq + 1, at: receipt.at });
	assert.equal(sent.length, 1);

	// A terminal run cannot be paused, and a Harness without control cannot be asked to.
	row.bridge!.swarm!.runs[0] = swarmRunFixture({ runId: run.runId, state: "succeeded", terminal: true });
	await assert.rejects(sessions.command(summary(row).id, { ...pause, revision: summary(row).revision, command: { ...pause.command, expectedState: "succeeded" } }), /terminal run/);
	row.bridge!.swarm!.runs[0] = swarmRunFixture({ runId: run.runId });
	row.bridge!.swarm!.service!.capabilities.control = false;
	await assert.rejects(sessions.command(summary(row).id, { ...pause, revision: summary(row).revision }), /control unavailable/);
	assert.equal(sent.length, 1, "a refused command never reaches the bridge");
	runtime.close();
});

test("a missing swarm publisher or a missing run is a refusal, never an empty success", async (t) => {
	const { runtime, row, sessions } = fixture();
	const input = request(row, { kind: "swarm", commandId: randomUUID(), operation: "cancel", runId: "swarm_control", expectedSeq: 42, expectedState: "running", confirmation: "swarm_control" });
	const sent: Command[] = [];
	t.mock.method(runtime.network, "send", async (_row: SessionRow, command: Command) => { sent.push(command); });
	row.bridge!.swarm = undefined;
	await assert.rejects(sessions.command(summary(row).id, input), /No swarm publisher/);
	assert.match(summary(row).commands.swarm!, /No swarm publisher/);
	assert.equal(sent.length, 0);
	runtime.close();
});
