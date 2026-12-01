// The memories pages in api/fixtures/memories.json: Android tests decode them, host tests check they are current.
// They are what the gateway answers about the memory GatPi-Harness saved in test/fixtures/memory-recall.json:
// a page of what a text and a filter find, and what a session would recall for a prompt.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { queryMemories } from "../src/manager/memory/query.ts";
import { memoriesProjection } from "../src/server/sessions.ts";

export function memoriesFixture() {
	const saved = JSON.parse(readFileSync(new URL("../test/fixtures/memory-recall.json", import.meta.url), "utf8")) as { now: number; memory: unknown; cases: { query: string }[] };
	const project = mkdtempSync(join(tmpdir(), "pi-dash-memories-fixture-"));
	try {
		const file = join(project, ".pi", "cognitive-automation", "cognitive-memory.json");
		mkdirSync(join(project, ".pi", "cognitive-automation"), { recursive: true });
		writeFileSync(file, JSON.stringify(saved.memory));
		const savedAt = (saved.now - 21 * 60_000) / 1000;
		utimesSync(file, savedAt, savedAt);
		return {
			find: memoriesProjection(queryMemories(project, { mode: "find", text: "relay", filters: { type: "semantic" }, sort: "used", offset: 0, limit: 50 }, saved.now), null),
			recall: memoriesProjection(queryMemories(project, { mode: "recall", text: saved.cases[1].query, scope: "turn" }, saved.now), null),
		};
	} finally {
		rmSync(project, { recursive: true, force: true });
	}
}
