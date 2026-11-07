import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ManagerRuntime } from "../src/manager/runtime.ts";
import type { SessionRow } from "../src/manager/model/store.ts";
import type { Command, PendingApproval } from "../src/protocol/index.ts";
import { commandRequest } from "../src/server/contract.ts";
import { Sessions, summary } from "../src/server/sessions.ts";
import { approvalsFixture, approvalsSessionState } from "../scripts/approvals-fixture.ts";

function fixture(approvals?: PendingApproval[]) {
	const runtime = new ManagerRuntime();
	runtime.store.setState(11, approvalsSessionState(approvals));
	return { runtime, row: runtime.store.rows.get("11")!, sessions: new Sessions(runtime) };
}

test("approval decisions are typed commands answered by the id the bridge published", async (t) => {
	const { runtime, row, sessions } = fixture(approvalsFixture());
	const id = summary(row).id;
	for (const decision of ["accept", "deny"] as const) {
		assert.equal(commandRequest.Check({ requestId: randomUUID(), epoch: randomUUID(), revision: summary(row).revision, command: { kind: "approval", id: "approval-3f1c9a", decision } }), true);
	}
	for (const command of [
		{ kind: "approval", id: "approval-3f1c9a", decision: "maybe" },
		{ kind: "approval", id: "", decision: "accept" },
		{ kind: "approval", id: "a".repeat(81), decision: "accept" },
		{ kind: "approval", decision: "accept" },
	]) assert.equal(commandRequest.Check({ requestId: randomUUID(), epoch: randomUUID(), revision: summary(row).revision, command }), false);

	const sent: Command[] = [];
	t.mock.method(runtime.network, "send", async (_row: SessionRow, command: Command) => { sent.push(command); });
	await assert.rejects(sessions.command(id, { requestId: randomUUID(), epoch: randomUUID(), revision: "0".repeat(32), command: { kind: "approval", id: "approval-3f1c9a", decision: "accept" } }), /state changed/);
	await sessions.command(id, { requestId: randomUUID(), epoch: randomUUID(), revision: summary(row).revision, command: { kind: "approval", id: "approval-3f1c9a", decision: "accept" } });
	assert.deepEqual(sent, [{ kind: "approval", id: "approval-3f1c9a", decision: "accept" }]);
});

test("an approval command is available only while one is pending, and only on a live bridge", () => {
	const { row } = fixture();
	assert.equal(summary(row).commands.approval, "No approval is pending");
	row.bridge!.approvals = approvalsFixture();
	assert.equal(summary(row).commands.approval, null);
	row.connected = false;
	assert.match(summary(row).commands.approval!, /disconnected/);
	row.connected = true;
	row.exitedAt = Date.now();
	assert.equal(summary(row).commands.approval, "Session exited");
});

test("the approvals projection matches Android's fixture, stays out of overview and is sanitized", () => {
	const { row, sessions } = fixture(approvalsFixture());
	const overview = sessions.overview()[0];
	assert(!("approvals" in overview));
	assert(!JSON.stringify(overview).includes("Policy approval required"));
	assert.deepEqual(sessions.detail(overview.id), JSON.parse(readFileSync(new URL("../api/fixtures/approvals.json", import.meta.url), "utf8")));

	const id = `approval_${"f".repeat(72)}`;
	row.bridge!.approvals = [{
		id, title: `\x1b[31mred\x1b[0m\x00${"t".repeat(300)}`, detail: `line one\n\x07line two ${"d".repeat(400)}`,
		since: 1, expiresAt: 2,
	}];
	const [approval] = sessions.detail(overview.id).approvals;
	assert.equal(approval.id, id, "an answer is matched by the exact id, so it is never shortened");
	assert.equal(approval.title, `red${"t".repeat(197)}`);
	assert.equal(approval.detail!.length, 300);
	assert.match(approval.detail!, /^line one\nline two d+$/);
	assert.deepEqual([approval.since, approval.expiresAt], [1, 2]);
	row.bridge!.approvals = undefined;
	assert.deepEqual(sessions.detail(overview.id).approvals, [], "no pending approvals is an empty list, not an invented one");
});
