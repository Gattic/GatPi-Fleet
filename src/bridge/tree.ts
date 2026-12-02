// A session's entries as pi's /tree lists them, for a viewer that cannot open pi's own selector.
import type { SessionEntry, SessionTreeNode } from "@earendil-works/pi-coding-agent";
import {
	type SessionTree,
	TREE_ENTRY_TEXT_LIMIT,
	TREE_ROWS_MAX,
	TREE_TEXT_LIMIT,
	type TreeEntryText,
	type TreeFilter,
	type TreeRow,
	type TreeRowKind,
} from "../protocol/index.ts";
import { clip, toolDetail, truncate } from "./text.ts";

/** The text blocks of message content, joined without a separator, as pi's tree and editor read them. */
function plain(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	let text = "";
	for (const block of content as { type?: unknown; text?: unknown }[]) {
		if (block?.type === "text" && typeof block.text === "string") text += block.text;
	}
	return text;
}

/** The tool calls of an assistant message, by id: a tool result is listed as the call it answers. */
function toolCalls(entry: SessionEntry): [string, string][] {
	if (entry.type !== "message" || entry.message.role !== "assistant") return [];
	return entry.message.content.flatMap((block): [string, string][] => {
		if (block.type !== "toolCall") return [];
		const detail = toolDetail(block.arguments);
		return [[block.id, detail ? `${block.name}: ${detail}` : block.name]];
	});
}

/** What an entry is and the line that stands for it; `calls` are the tool calls of the entries above it. */
function describe(entry: SessionEntry, calls: ReadonlyMap<string, string>): { kind: TreeRowKind; text: string } {
	switch (entry.type) {
		case "message": {
			const message = entry.message;
			switch (message.role) {
				case "user":
					return { kind: "user", text: plain(message.content) };
				case "assistant": {
					const text = plain(message.content);
					if (text.trim()) return { kind: "assistant", text };
					if (message.stopReason === "aborted") return { kind: "assistant", text: "(aborted)" };
					return { kind: "assistant", text: message.errorMessage || "(no content)" };
				}
				case "toolResult":
					return { kind: "tool", text: calls.get(message.toolCallId) ?? message.toolName };
				case "bashExecution":
					return { kind: "bash", text: message.command };
				default:
					return { kind: "other", text: message.role };
			}
		}
		case "custom_message":
			return { kind: "message", text: `${entry.customType}: ${plain(entry.content)}` };
		case "compaction":
			return { kind: "compaction", text: `${Math.round(entry.tokensBefore / 1000)}k tokens` };
		case "branch_summary":
			return { kind: "summary", text: entry.summary };
		case "model_change":
			return { kind: "other", text: `model: ${entry.modelId}` };
		case "thinking_level_change":
			return { kind: "other", text: `thinking: ${entry.thinkingLevel}` };
		case "custom":
			return { kind: "other", text: `custom: ${entry.customType}` };
		case "context_edit":
			return { kind: "other", text: `context ${entry.replacement === null ? "omit" : "replace"}: ${entry.targetId}` };
		case "label":
			return { kind: "other", text: `label: ${entry.label ?? "(cleared)"}` };
		case "session_info":
			return { kind: "other", text: `title: ${entry.name || "(empty)"}` };
		default:
			return { kind: "other", text: entry.type };
	}
}

const BOOKKEEPING: ReadonlySet<SessionEntry["type"]> = new Set(["label", "context_edit", "custom", "model_change", "thinking_level_change", "session_info"]);

/** An assistant message without text that ended normally: it only called tools, and their results stand for it. */
function silent(entry: SessionEntry): boolean {
	if (entry.type !== "message" || entry.message.role !== "assistant") return false;
	const { content, stopReason } = entry.message;
	return !plain(content).trim() && (!stopReason || stopReason === "stop" || stopReason === "toolUse");
}

/** Whether pi's /tree lists the entry under `filter`. The session's position is listed even when it says nothing. */
function listed(node: SessionTreeNode, leafId: string | null, filter: TreeFilter): boolean {
	const entry = node.entry;
	if (entry.type === "usage" || (silent(entry) && entry.id !== leafId)) return false;
	const message = entry.type === "message" ? entry.message : undefined;
	switch (filter) {
		case "user-only":
			return message?.role === "user";
		case "no-tools":
			return !BOOKKEEPING.has(entry.type) && message?.role !== "toolResult";
		case "labeled-only":
			return node.label !== undefined;
		case "all":
			return true;
		default:
			return !BOOKKEEPING.has(entry.type);
	}
}

/**
 * The tree under `filter`, in pi's order: every entry before what follows it, and of an entry's continuations the
 * one the session is on first. An entry that is not listed passes what follows it to the nearest listed entry above.
 * `order` is the session's entries as they were written; of more than TREE_ROWS_MAX listed entries the newest are kept.
 */
export function sessionTree(roots: readonly SessionTreeNode[], order: readonly SessionEntry[], leafId: string | null, filter: TreeFilter): SessionTree {
	const parents = new Map(order.map((entry) => [entry.id, entry.parentId]));
	const active = new Set<string>();
	for (let id = leafId; id !== null && !active.has(id); id = parents.get(id) ?? null) active.add(id);
	const activeFirst = (nodes: readonly SessionTreeNode[]) => [...nodes.filter((node) => active.has(node.entry.id)), ...nodes.filter((node) => !active.has(node.entry.id))];

	const calls = new Map<string, string>();
	const rows: TreeRow[] = [];
	// Sessions are deep (each entry follows the one before), so the tree is walked with a stack, not by recursion.
	const stack: [node: SessionTreeNode, above: string | null][] = activeFirst(roots).reverse().map((node) => [node, null]);
	for (let item = stack.pop(); item; item = stack.pop()) {
		const [node, above] = item;
		const entry = node.entry;
		for (const [id, line] of toolCalls(entry)) calls.set(id, line);
		const shown = listed(node, leafId, filter);
		if (shown) {
			const { kind, text } = describe(entry, calls);
			rows.push({ id: entry.id, parent: above, kind, text: clip(text, TREE_TEXT_LIMIT), ...(node.label !== undefined ? { label: node.label } : {}), ...(active.has(entry.id) ? { active: true } : {}) });
		}
		for (const child of activeFirst(node.children).reverse()) stack.push([child, shown ? entry.id : above]);
	}
	if (rows.length <= TREE_ROWS_MAX) return { leafId, matched: rows.length, rows };

	const written = new Map(order.map((entry, index) => [entry.id, index]));
	const oldestKept = rows.map((row) => written.get(row.id) ?? -1).sort((a, b) => b - a)[TREE_ROWS_MAX - 1];
	// The nearest kept row at or above each row; rows come after their parents, so a parent's is known first.
	const kept = new Map<string, string | null>();
	const newest: TreeRow[] = [];
	for (const row of rows) {
		const above = row.parent === null ? null : (kept.get(row.parent) ?? null);
		const keep = (written.get(row.id) ?? -1) >= oldestKept;
		kept.set(row.id, keep ? row.id : above);
		if (keep) newest.push({ ...row, parent: above });
	}
	return { leafId, matched: rows.length, rows: newest };
}

/** The whole text of an entry, as far as a viewer may be sent it. */
export function treeEntryText(entry: SessionEntry): TreeEntryText {
	const text = entryText(entry);
	return { text: truncate(text, TREE_ENTRY_TEXT_LIMIT), clipped: text.length > TREE_ENTRY_TEXT_LIMIT };
}

function entryText(entry: SessionEntry): string {
	switch (entry.type) {
		case "message": {
			const message = entry.message;
			if (message.role === "bashExecution") return message.command;
			const text = "content" in message ? plain(message.content) : "";
			return text || (message.role === "assistant" ? (message.errorMessage ?? "") : "");
		}
		case "custom_message":
			return plain(entry.content);
		case "compaction":
		case "branch_summary":
			return entry.summary;
		default:
			return describe(entry, new Map()).text;
	}
}
