import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ManagerRuntime } from "../src/manager/runtime.ts";
import type { SessionRow } from "../src/manager/model/store.ts";
import type { Command, PendingQuestion } from "../src/protocol/index.ts";
import { commandRequest } from "../src/server/contract.ts";
import { Sessions, summary } from "../src/server/sessions.ts";
import { questionsFixture, questionsSessionState } from "../scripts/questions-fixture.ts";

function fixture(questions?: PendingQuestion[]) {
	const runtime = new ManagerRuntime();
	runtime.store.setState(11, questionsSessionState(questions));
	return { runtime, row: runtime.store.rows.get("11")!, sessions: new Sessions(runtime) };
}

const ID = "question-5d0c7f4e-2a61-4b9e-9f13-0c8e2d1a7b34";

test("answers are typed commands naming the question by its id and the option by its index", async (t) => {
	const { runtime, row, sessions } = fixture(questionsFixture());
	const request = (command: unknown) => ({ requestId: randomUUID(), epoch: randomUUID(), revision: summary(row).revision, command });
	for (const option of [0, 2, 19, null]) assert.equal(commandRequest.Check(request({ kind: "question", id: ID, option })), true);
	for (const command of [
		{ kind: "question", id: ID, option: -1 },
		{ kind: "question", id: ID, option: 20 },
		{ kind: "question", id: ID, option: 1.5 },
		{ kind: "question", id: ID, option: "1" },
		{ kind: "question", id: ID },
		{ kind: "question", id: "", option: 0 },
		{ kind: "question", id: "q".repeat(81), option: 0 },
		{ kind: "question", id: ID, option: 0, label: "1. npm" },
	]) assert.equal(commandRequest.Check(request(command)), false, JSON.stringify(command));

	const sent: Command[] = [];
	t.mock.method(runtime.network, "send", async (_row: SessionRow, command: Command) => { sent.push(command); });
	await sessions.command(summary(row).id, request({ kind: "question", id: ID, option: 1 }) as Parameters<Sessions["command"]>[1]);
	await sessions.command(summary(row).id, request({ kind: "question", id: ID, option: null }) as Parameters<Sessions["command"]>[1]);
	assert.deepEqual(sent, [{ kind: "question", id: ID, option: 1 }, { kind: "question", id: ID, option: null }]);
});

test("the answer command is available only while a question is pending, and only on a live bridge", () => {
	const { row } = fixture();
	assert.equal(summary(row).commands.question, "No question is pending");
	row.bridge!.questions = questionsFixture();
	assert.equal(summary(row).commands.question, null);
	row.connected = false;
	assert.match(summary(row).commands.question!, /disconnected/);
	row.connected = true;
	row.exitedAt = Date.now();
	assert.equal(summary(row).commands.question, "Session exited");
});

test("the questions projection matches Android's fixture, stays out of overview and is sanitized", () => {
	const { row, sessions } = fixture(questionsFixture());
	const overview = sessions.overview()[0];
	assert.deepEqual([overview.status.kind, overview.status.label], ["needs-you", "needs you"], "the overview says the session needs you, not the tool that asked");
	assert(!("questions" in overview));
	assert(!JSON.stringify(overview).includes("versionCode"));
	assert.deepEqual(sessions.detail(overview.id), JSON.parse(readFileSync(new URL("../api/fixtures/questions.json", import.meta.url), "utf8")));

	const id = `question-${"f".repeat(71)}`;
	row.bridge!.questions = [{ id, text: `\x1b[31mred\x1b[0m\x00 line one\nline two ${"t".repeat(5000)}`, options: [`\x07${"o".repeat(400)}`, "2. no"], since: 1 }];
	const [question] = sessions.detail(overview.id).questions;
	assert.equal(question.id, id, "an answer is matched by the exact id, so it is never shortened");
	assert.equal(question.text!.length, 4000);
	assert.match(question.text!, /^red line one\nline two t+$/);
	assert.deepEqual(question.options, ["o".repeat(300), "2. no"], "every option is kept, so an index names the option the person saw");
	row.bridge!.questions = undefined;
	assert.deepEqual(sessions.detail(overview.id).questions, [], "no pending question is an empty list");
});
