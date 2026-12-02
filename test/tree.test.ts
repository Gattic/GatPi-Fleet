// The session tree a bridge answers with: pi's /tree view of a session's entries, bounded for a viewer.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { sessionTree, treeEntryText } from "../src/bridge/tree.ts";
import { TREE_ENTRY_TEXT_LIMIT, TREE_FILTERS, TREE_ROWS_MAX, TREE_TEXT_LIMIT, type TreeFilter } from "../src/protocol/index.ts";
import { TREE_LEAF, treeEntries, treeFixture, treeNodes } from "../scripts/tree-fixture.ts";

function tree(filter: TreeFilter, entries = treeEntries(), leaf: string | null = TREE_LEAF) {
	return sessionTree(treeNodes(entries), entries, leaf, filter);
}

/** Each row as `parent>id`, in the order listed. */
function shape(filter: TreeFilter, entries = treeEntries(), leaf: string | null = TREE_LEAF): string[] {
	return tree(filter, entries, leaf).rows.map((row) => `${row.parent ?? ""}>${row.id}`);
}

test("the tree lists a session as pi's /tree does: the session's own branch first, each entry under the nearest listed one", () => {
	const listed = tree("default");
	assert.equal(listed.leafId, TREE_LEAF);
	// a1 only called a tool, so its result stands for it; the branch the session is on comes before the one it left.
	assert.deepEqual(shape("default"), [">u1", "u1>t1", "t1>a2", "a2>s1", "s1>u3", "u3>a4", "a4>b1", "b1>x1", "x1>c1", "c1>a5", "a2>u2", "u2>a3"]);
	assert.equal(listed.matched, listed.rows.length);
	const rows = new Map(listed.rows.map((row) => [row.id, row]));
	assert.deepEqual([...rows.values()].filter((row) => row.active).map((row) => row.id), ["u1", "t1", "a2", "s1", "u3", "a4", "b1", "x1", "c1", "a5"], "the path to the session's position");
	assert.deepEqual([rows.get("u2")!.label, rows.get("u1")!.label], ["checkpoint", undefined], "an entry carries the label last given to it");
	assert.deepEqual(
		["u1", "t1", "a2", "s1", "a4", "b1", "x1", "c1", "u2"].map((id) => [rows.get(id)!.kind, rows.get(id)!.text]),
		[
			["user", "Fix the relay test"], ["tool", "bash: npm test"], ["assistant", "The clock is read twice."], ["summary", "Tried one reading of the clock."],
			["assistant", "(aborted)"], ["bash", "git status"], ["message", "note: Remember the review"], ["compaction", "12k tokens"], ["user", "Use one reading of the clock 界"],
		],
		"each entry in one line: a tool result as the call it answers, an aborted reply as such",
	);
});

test("each of pi's filters lists what it lists in /tree", () => {
	assert.deepEqual(shape("no-tools"), [">u1", "u1>a2", "a2>s1", "s1>u3", "u3>a4", "a4>b1", "b1>x1", "x1>c1", "c1>a5", "a2>u2", "u2>a3"], "tool results are left out; what followed them moves up");
	assert.deepEqual(shape("user-only"), [">u1", "u1>u3", "u1>u2"], "the prompts, each under the prompt before it");
	assert.deepEqual(shape("labeled-only"), [">u2"]);
	const all = tree("all");
	assert.deepEqual(all.rows.filter((row) => row.kind === "other").map((row) => [row.id, row.text]), [["m1", "model: claude-opus"], ["l1", "label: checkpoint"]], "bookkeeping is listed only when everything is");
	assert.equal(all.rows.some((row) => row.id === "a1"), false, "an assistant message that only called a tool is never listed");
	assert.deepEqual(TREE_FILTERS.map((filter) => tree(filter).matched), [12, 11, 3, 1, 14]);
});

test("the session's position is listed even when it says nothing, and an empty session has no tree", () => {
	assert.deepEqual(shape("default", treeEntries(), "a1").slice(0, 3), [">u1", "u1>a1", "a1>t1"], "pi shows where the session is");
	const there = tree("default", treeEntries(), "a1").rows.find((row) => row.id === "a1")!;
	assert.deepEqual([there.kind, there.text, there.active], ["assistant", "(no content)", true]);
	assert.deepEqual(tree("default", treeEntries(), "a3").rows.slice(3, 5).map((row) => row.id), ["u2", "a3"], "the branch the session is on is listed first, wherever it is");
	assert.deepEqual(tree("default", [], null), { leafId: null, matched: 0, rows: [] });
});

test("a long session lists its newest entries, each under the nearest of them above it", () => {
	const text = (value: string) => [{ type: "text", text: value }];
	// One prompt, then far more replies than a tree lists, with a branch off the first reply written last.
	const entries = [
		{ id: "u", parentId: null, type: "message", message: { role: "user", content: text("start") } },
		...Array.from({ length: TREE_ROWS_MAX + 5 }, (_, index) => ({ id: `a${index}`, parentId: index === 0 ? "u" : `a${index - 1}`, type: "message", message: { role: "assistant", content: text(`reply ${index}`), stopReason: "stop" } })),
		{ id: "late", parentId: "a0", type: "message", message: { role: "user", content: text("x".repeat(TREE_TEXT_LIMIT + 50)) } },
	].map((entry) => ({ ...entry, timestamp: "2026-11-05T12:00:00.000Z" })) as unknown as SessionEntry[];
	const listed = tree("default", entries, `a${TREE_ROWS_MAX + 4}`);
	assert.deepEqual([listed.matched, listed.rows.length], [TREE_ROWS_MAX + 7, TREE_ROWS_MAX]);
	assert.deepEqual(listed.rows.slice(0, 2).map((row) => [row.id, row.parent]), [["a6", null], ["a7", "a6"]], "the oldest are left out, and the oldest kept has nothing above it");
	const late = listed.rows.at(-1)!;
	assert.deepEqual([late.id, late.parent, late.text.length, late.text.endsWith("…")], ["late", null, TREE_TEXT_LIMIT, true], "a branch off an entry that is left out stands on its own; a long line is cut");
});

test("an entry's text is what it says in full, as far as a phone can send it back", () => {
	const entries = new Map(treeEntries().map((entry) => [entry.id, entry]));
	const text = (id: string) => treeEntryText(entries.get(id)!);
	assert.deepEqual(text("u2"), { text: "Use one reading\nof the clock 界", clipped: false }, "a prompt keeps its line breaks");
	assert.deepEqual(["t1", "b1", "x1", "c1", "s1", "m1", "a4"].map((id) => text(id).text), ["1 failing\n\x1b[31mrelay.test.ts\x1b[0m", "git status", "Remember the review", "Earlier work on the relay test.", "Tried one reading of the clock.", "model: claude-opus", ""]);
	const long = treeEntryText({ ...entries.get("u1")!, message: { role: "user", content: "p".repeat(TREE_ENTRY_TEXT_LIMIT + 1) } } as unknown as SessionEntry);
	assert.deepEqual([long.text.length, long.clipped], [TREE_ENTRY_TEXT_LIMIT, true]);
});

test("the tree fixture the Android tests decode is what the gateway answers", () => {
	const fixture = JSON.parse(readFileSync(new URL("../api/fixtures/tree.json", import.meta.url), "utf8"));
	assert.deepEqual(fixture, JSON.parse(JSON.stringify(treeFixture())), "regenerate with npm run api:generate");
	assert.deepEqual([fixture.tree.matched, fixture.tree.rows.length, fixture.tree.rows.find((row: { id: string }) => row.id === "t1").text], [14, 14, "bash: npm test"]);
});
