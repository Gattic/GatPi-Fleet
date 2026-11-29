// A session's roadmap as a tree: built once per published plan, then drawn in full on the roadmap
// page and as a few rows around the current item on the main and detail pages.
// Titles and notes are the publisher's text: sanitized here, and never rendered as Markdown.
import { visibleWidth } from "@earendil-works/pi-tui";
import { safeLine } from "../../manager/text.ts";
import type { PlanSnapshot, RoadmapEntry } from "../../protocol/index.ts";
import { fit } from "./format.ts";
import { type Paint, theme } from "./theme.ts";

export interface TreeNode {
	entry: RoadmapEntry;
	/** Position in the publisher's order. */
	index: number;
	depth: number;
	parent?: TreeNode;
	children: TreeNode[];
	/** Items without children under this node: those finished, and all of them. */
	done: number;
	total: number;
}

export interface RoadmapTree {
	/** The plan's own words, sanitized like the entries'. */
	title: string;
	lifecycle: string;
	activePath: { path: string; title: string }[];
	nodes: TreeNode[];
	roots: TreeNode[];
	/** The item being worked on, when the plan names one. */
	current?: TreeNode;
	blocked: TreeNode[];
}

const DONE = new Set(["done", "verified", "verified-unsubstantiated"]);
/** Nothing is left to do on these, done or not. */
const SETTLED = new Set([...DONE, "skipped", "shelved", "archived"]);

interface StatusStyle {
	glyph: string;
	mark: Paint;
	title: Paint;
	/** Statuses that are not told apart by their glyph alone say their name. */
	named?: boolean;
}

const italic: Paint = (text) => (text ? `\x1b[3m${text}\x1b[23m` : text);

const STATUS: Record<string, StatusStyle> = {
	done: { glyph: "✔", mark: theme.working, title: theme.dim },
	verified: { glyph: "✔", mark: (text) => theme.bold(theme.working(text)), title: theme.dim, named: true },
	"verified-unsubstantiated": { glyph: "✔", mark: theme.waiting, title: theme.dim, named: true },
	active: { glyph: "▶", mark: theme.accent, title: (text) => theme.bold(theme.text(text)) },
	blocked: { glyph: "⚠", mark: theme.error, title: theme.error, named: true },
	paused: { glyph: "Ⅱ", mark: theme.waiting, title: theme.muted, named: true },
	skipped: { glyph: "↷", mark: theme.dim, title: theme.dim, named: true },
	shelved: { glyph: "▣", mark: theme.dim, title: theme.dim, named: true },
	pending: { glyph: "○", mark: theme.muted, title: theme.text },
};
/** A status this dashboard does not know keeps the publisher's word. */
const OTHER: StatusStyle = { glyph: "○", mark: theme.waiting, title: theme.text, named: true };

function style(status: string): StatusStyle {
	return STATUS[status] ?? OTHER;
}

/** A status as its colored glyph. */
export function statusMark(status: string): string {
	const { glyph, mark } = style(status);
	return mark(glyph);
}

/** A title in its status's color: finished work recedes, what is open stands out. */
export function statusTitle(status: string, title: string): string {
	return style(status).title(title);
}

function settled(node: TreeNode): boolean {
	return node.children.length ? node.children.every(settled) : SETTLED.has(node.entry.status);
}

function clean(entry: RoadmapEntry): RoadmapEntry {
	return { kind: entry.kind, path: safeLine(entry.path), title: safeLine(entry.title), status: safeLine(entry.status), notes: entry.notes.map(safeLine).filter(Boolean) };
}

/** Without nested detail (an older publisher) the milestones are all there is. */
function entriesOf(plan: PlanSnapshot): RoadmapEntry[] {
	if (plan.viewer) return plan.viewer.entries.map(clean);
	return plan.milestones.map((step, index) => clean({ kind: "item", path: step.path ?? String(index + 1), title: step.title, status: step.status, notes: [] }));
}

function build(plan: PlanSnapshot): RoadmapTree {
	const nodes: TreeNode[] = [];
	const byPath = new Map<string, TreeNode>();
	const roots: TreeNode[] = [];
	for (const entry of entriesOf(plan)) {
		// The nearest listed ancestor: a snapshot cut by the publisher may lack the direct parent.
		let parent: TreeNode | undefined;
		for (let path = entry.path; !parent && path.includes("."); ) {
			path = path.slice(0, path.lastIndexOf("."));
			parent = byPath.get(path);
		}
		const node: TreeNode = { entry, index: nodes.length, depth: parent ? parent.depth + 1 : 0, parent, children: [], done: 0, total: 0 };
		(parent ? parent.children : roots).push(node);
		nodes.push(node);
		byPath.set(entry.path, node);
	}
	// Children follow their parent, so one pass from the end counts every subtree.
	for (let index = nodes.length - 1; index >= 0; index--) {
		const node = nodes[index];
		if (!node.children.length) {
			node.total = 1;
			node.done = DONE.has(node.entry.status) ? 1 : 0;
		}
		if (node.parent) {
			node.parent.total += node.total;
			node.parent.done += node.done;
		}
	}
	const named = plan.activePath.map((step) => (step.path === undefined ? undefined : byPath.get(safeLine(step.path)))).filter((node) => node !== undefined);
	// Otherwise the deepest active entry: the active path ends there.
	const current = named.at(-1) ?? nodes.filter((node) => node.entry.status === "active").sort((a, b) => b.depth - a.depth || a.index - b.index)[0];
	return {
		title: safeLine(plan.title),
		lifecycle: safeLine(plan.lifecycle),
		activePath: plan.activePath.map((step) => ({ path: safeLine(step.path ?? ""), title: safeLine(step.title) })),
		nodes,
		roots,
		current,
		blocked: nodes.filter((node) => node.entry.status === "blocked"),
	};
}

const trees = new WeakMap<PlanSnapshot, RoadmapTree>();

/** The tree of `plan`; a plan object is never changed in place, so each is built once. */
export function roadmapTree(plan: PlanSnapshot): RoadmapTree {
	let tree = trees.get(plan);
	if (!tree) {
		tree = build(plan);
		trees.set(plan, tree);
	}
	return tree;
}

function ancestors(node: TreeNode | undefined): TreeNode[] {
	const chain: TreeNode[] = [];
	for (let parent = node?.parent; parent; parent = parent.parent) chain.push(parent);
	return chain;
}

/** What comes after `node`: its unfinished later siblings, then its parent's, and so on outward. */
export function nextNodes(tree: RoadmapTree, node: TreeNode | undefined): TreeNode[] {
	if (!node) return tree.roots.filter((root) => !settled(root));
	const result: TreeNode[] = [];
	for (let at: TreeNode | undefined = node; at; at = at.parent) {
		const siblings: TreeNode[] = at.parent ? at.parent.children : tree.roots;
		result.push(...siblings.slice(siblings.indexOf(at) + 1).filter((sibling) => !settled(sibling)));
	}
	return result;
}

export type TreeFilter = "all" | "open" | "blocked";
export const TREE_FILTERS: readonly TreeFilter[] = ["all", "open", "blocked"];

/** What of the tree is unfolded: the user's choices over the defaults. */
export interface TreeFolds {
	/** Paths the user folded (true) or unfolded (false). */
	chosen: Map<string, boolean>;
	/** Whether finished branches start unfolded. */
	finishedOpen: boolean;
}

export interface TreeRow {
	node: TreeNode;
	/** The node has children that are not shown. */
	folded: boolean;
}

/** A branch starts unfolded when it is active or on the way to the current item; the rest starts as one row each. */
export function isFolded(tree: RoadmapTree, node: TreeNode, folds: TreeFolds): boolean {
	if (!node.children.length) return false;
	const chosen = folds.chosen.get(node.entry.path);
	if (chosen !== undefined) return chosen;
	if (settled(node)) return !folds.finishedOpen;
	if (node.entry.status === "active") return false;
	if (!tree.current) return node.depth > 0;
	return node !== tree.current && !ancestors(tree.current).includes(node);
}

/** The rows to list, in order. `open` leaves out what is finished; `blocked` keeps blocked items and the way to them. */
export function treeRows(tree: RoadmapTree, folds: TreeFolds, filter: TreeFilter): TreeRow[] {
	const kept = filter === "blocked" ? new Set(tree.blocked.flatMap((node) => [node, ...ancestors(node)])) : undefined;
	const rows: TreeRow[] = [];
	const visit = (node: TreeNode): void => {
		if (kept ? !kept.has(node) : filter === "open" && settled(node)) return;
		const folded = !kept && isFolded(tree, node, folds);
		rows.push({ node, folded });
		if (!folded) node.children.forEach(visit);
	};
	tree.roots.forEach(visit);
	return rows;
}

function statusWord(node: TreeNode): string {
	return style(node.entry.status).named ? node.entry.status : "";
}

/** One row of the tree: indent guides, status, dotted path, title, and for a branch its progress and fold mark. */
export function treeLine(row: TreeRow, width: number, pathWidth: number): string {
	const { node } = row;
	const { title } = style(node.entry.status);
	const guides = theme.faint("│ ".repeat(node.depth));
	const head = `${guides}${statusMark(node.entry.status)} ${theme.dim(fit(node.entry.path, pathWidth))} `;
	const word = statusWord(node);
	const branch = node.children.length > 0;
	const tail = [word ? theme.dim(word) : "", branch ? theme.muted(`${node.done}/${node.total}`) : "", branch ? theme.dim(row.folded ? "▸" : "▾") : ""].filter(Boolean).join(" ");
	const room = Math.max(4, width - visibleWidth(head) - (tail ? visibleWidth(tail) + 1 : 0));
	const text = node.entry.kind === "roadmap" ? theme.bold(title(node.entry.title)) : title(node.entry.title);
	const shown = fit(text, Math.min(room, visibleWidth(node.entry.title)));
	const leader = branch ? theme.faint(` ${"·".repeat(Math.max(0, room - visibleWidth(shown) - 1))}`) : "";
	return fit(`${head}${shown}${leader}${tail ? ` ${tail}` : ""}`, width);
}

/** A note under its item, set off from the titles. */
export function noteLine(node: TreeNode, note: string, width: number, pathWidth: number): string {
	return fit(`${theme.faint("│ ".repeat(node.depth + 1))}${" ".repeat(pathWidth)}${theme.dim(`↳ ${italic(note)}`)}`, width);
}

/**
 * At most `rows` nodes around the current item, in tree order: the item, what is next, its parent,
 * what is blocked, the sibling before it, then more of each. For the main page's card.
 */
export function focusNodes(tree: RoadmapTree, rows: number): TreeNode[] {
	const current = tree.current;
	const next = nextNodes(tree, current);
	const up = ancestors(current);
	const siblings = current ? (current.parent ? current.parent.children : tree.roots) : [];
	const before = siblings.slice(0, Math.max(0, siblings.indexOf(current!))).reverse();
	const order = [current, next[0], up[0], tree.blocked[0], before[0], next[1], next[2], ...up.slice(1), ...tree.blocked.slice(1), ...next.slice(3), ...before.slice(1)];
	const chosen = new Set<TreeNode>();
	for (const node of order) {
		if (chosen.size >= rows) break;
		if (node) chosen.add(node);
	}
	return [...chosen].sort((a, b) => a.index - b.index);
}

/** A node on one line without guides, for lists that mix depths. The current item is marked. */
export function focusLine(tree: RoadmapTree, node: TreeNode, width: number, pathWidth: number): string {
	const marker = node === tree.current ? theme.accent("▌") : " ";
	const word = statusWord(node);
	const count = node.children.length ? ` ${theme.muted(`${node.done}/${node.total}`)}` : word ? ` ${theme.dim(word)}` : "";
	const head = `${marker}${statusMark(node.entry.status)} ${theme.dim(fit(node.entry.path, pathWidth))} `;
	return `${head}${fit(statusTitle(node.entry.status, node.entry.title), Math.max(4, width - visibleWidth(head) - visibleWidth(count)))}${count}`;
}

/** The width of the path column for `nodes`. */
export function pathColumn(nodes: readonly TreeNode[]): number {
	return Math.min(14, Math.max(1, ...nodes.map((node) => visibleWidth(node.entry.path))));
}
