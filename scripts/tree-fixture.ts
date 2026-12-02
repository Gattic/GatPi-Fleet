// A session that branched once, shared by host tests and Android wire fixtures: the entries pi holds of it, the tree
// pi builds of them, and what the gateway answers about them (api/fixtures/tree.json).
import type { SessionEntry, SessionTreeNode } from "@earendil-works/pi-coding-agent";
import { sessionTree, treeEntryText } from "../src/bridge/tree.ts";
import { treeEntryProjection, treeProjection } from "../src/server/sessions.ts";

/** Where the session is: its second branch, after the reply to the prompt sent instead of `u2`. */
export const TREE_LEAF = "a5";

/**
 * The entries in the order pi wrote them. `u1` was answered with a tool call; `u2` was then sent and answered, and
 * labelled; the session went back to before `u2` with a summary and went on from there.
 */
export function treeEntries(): SessionEntry[] {
	let parent: string | null = null;
	const entry = (id: string, fields: object, under: string | null = parent) => {
		parent = id;
		return { id, parentId: under, timestamp: "2026-11-05T12:00:00.000Z", ...fields };
	};
	const text = (value: string) => [{ type: "text", text: value }];
	const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: { total: 0.001 } };
	const assistant = (content: unknown[], stopReason = "stop") => ({ type: "message", message: { role: "assistant", content, stopReason, usage } });
	return [
		entry("u1", { type: "message", message: { role: "user", content: text("Fix the relay test") } }),
		entry("a1", assistant([{ type: "toolCall", id: "call-1", name: "bash", arguments: { command: "npm test" } }], "toolUse")),
		entry("t1", { type: "message", message: { role: "toolResult", toolCallId: "call-1", toolName: "bash", content: text("1 failing\n\x1b[31mrelay.test.ts\x1b[0m") } }),
		entry("a2", assistant(text("The clock is read twice."))),
		entry("u2", { type: "message", message: { role: "user", content: text("Use one reading\nof the clock 界") } }),
		entry("a3", assistant(text("Done: one reading."))),
		entry("l1", { type: "label", targetId: "u2", label: "checkpoint" }),
		entry("s1", { type: "branch_summary", fromId: "l1", summary: "Tried one reading of the clock." }, "a2"),
		entry("u3", { type: "message", message: { role: "user", content: "Mock the clock instead" } }),
		entry("m1", { type: "model_change", provider: "anthropic", modelId: "claude-opus" }),
		entry("a4", assistant([], "aborted")),
		entry("b1", { type: "message", message: { role: "bashExecution", command: "git status" } }),
		entry("x1", { type: "custom_message", customType: "note", content: "Remember the review", display: true }),
		entry("c1", { type: "compaction", summary: "Earlier work on the relay test.", firstKeptEntryId: "u3", tokensBefore: 12_345 }),
		entry(TREE_LEAF, assistant(text("Mocked."))),
	] as unknown as SessionEntry[];
}

/** The tree of `entries` as pi's session manager builds it: each entry under its parent, with the label last given to it. */
export function treeNodes(entries: readonly SessionEntry[]): SessionTreeNode[] {
	const labels = new Map<string, string | undefined>();
	for (const entry of entries) if (entry.type === "label") labels.set(entry.targetId, entry.label);
	const nodes = new Map(entries.map((entry) => [entry.id, { entry, children: [], label: labels.get(entry.id) } as SessionTreeNode]));
	const roots: SessionTreeNode[] = [];
	for (const node of nodes.values()) {
		const parent = node.entry.parentId === null ? undefined : nodes.get(node.entry.parentId);
		if (parent) parent.children.push(node);
		else roots.push(node);
	}
	return roots;
}

/** What the gateway answers about the session: every entry of its tree, and the text of the prompt it went back to. */
export function treeFixture() {
	const entries = treeEntries();
	return {
		tree: treeProjection(sessionTree(treeNodes(entries), entries, TREE_LEAF, "all")),
		entry: treeEntryProjection(treeEntryText(entries.find((entry) => entry.id === "u2")!)),
	};
}
