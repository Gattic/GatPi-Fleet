// The roadmap page: the selected session's roadmap as a colored, foldable tree that opens at the
// current item. Read-only; the text is the publisher's and is drawn as plain text.
import { Key, matchesKey, type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import { rowIncarnation, rowLabel, type SessionRow } from "../../../manager/model/store.ts";
import { safeLine } from "../../../manager/text.ts";
import type { PlanSnapshot } from "../../../protocol/index.ts";
import { planBar } from "../charts.ts";
import { fit, fmtDuration } from "../format.ts";
import { Cursor, listClick } from "../list.ts";
import type { Page, PageHost } from "../page.ts";
import { isFolded, noteLine, pathColumn, roadmapTree, type RoadmapTree, TREE_FILTERS, type TreeFilter, type TreeFolds, treeLine, type TreeNode, type TreeRow, treeRows } from "../roadmap-tree.ts";
import { theme } from "../theme.ts";
import { background, chips, FIELD_WIDTH, rule, titleBar, type ViewContext } from "./shared.ts";

/** A line of the list: a node's row, or one of its notes (which the cursor passes over). */
interface Entry {
	row: TreeRow;
	note?: string;
}

export interface RoadmapState {
	cursor: Cursor;
	folds: TreeFolds;
	filter: TreeFilter;
	/** Path of the node under the cursor, so it stays there as branches fold and the roadmap changes. */
	path?: string;
	/** The session run and roadmap this state belongs to; another one starts at its own current item. */
	owner?: string;
}

export function roadmapState(): RoadmapState {
	return { cursor: new Cursor(), folds: { chosen: new Map(), finishedOpen: false }, filter: "all" };
}

function entriesOf(tree: RoadmapTree, state: RoadmapState): Entry[] {
	return treeRows(tree, state.folds, state.filter).flatMap((row): Entry[] => [{ row }, ...row.node.entry.notes.map((note) => ({ row, note }))]);
}

/** Start at the current item when the page shows another session's roadmap, or another roadmap of the session. */
function adopt(state: RoadmapState, row: SessionRow, plan: PlanSnapshot, tree: RoadmapTree): void {
	const owner = `${rowIncarnation(row)}:${plan.viewer?.id ?? ""}`;
	if (state.owner === owner) return;
	state.owner = owner;
	state.folds = { chosen: new Map(), finishedOpen: false };
	state.path = tree.current?.entry.path;
	state.cursor.to(0, true);
}

/** The cursor's line among `entries`: its node's row, else the row of the nearest listed ancestor. */
function cursorIndex(entries: readonly Entry[], tree: RoadmapTree, path: string | undefined): number {
	let node = tree.nodes.find((candidate) => candidate.entry.path === path);
	for (; node; node = node.parent) {
		const index = entries.findIndex((entry) => entry.row.node === node && entry.note === undefined);
		if (index >= 0) return index;
	}
	return 0;
}

function age(updatedAt: string, now: number): string {
	const at = Date.parse(updatedAt);
	return Number.isFinite(at) ? `updated ${fmtDuration(Math.max(0, now - at))} ago` : `updated ${updatedAt}`;
}

function header(ctx: ViewContext, row: SessionRow, plan: PlanSnapshot, tree: RoadmapTree, state: RoadmapState, width: number): string[] {
	const stale = !row.connected || row.exitedAt !== undefined;
	const viewer = plan.viewer;
	const source = [
		theme.text(`${row.slot ?? "·"} ${rowLabel(row)}`),
		stale ? theme.waiting("last known · session disconnected or exited") : theme.working("live"),
		viewer ? theme.dim(age(safeLine(viewer.updatedAt), ctx.now)) : "",
	].filter(Boolean).join(theme.dim(" · "));
	const filter = chips(TREE_FILTERS, state.filter);
	const lines = [`${fit(` ${theme.bold(theme.text("ROADMAP"))}   ${source}`, width - visibleWidth(filter) - 1)} ${filter}`];
	lines.push(fit(` ${theme.bold(theme.text(tree.title))}${tree.lifecycle !== "active" ? theme.waiting(`  lifecycle: ${tree.lifecycle}`) : ""}`, width));
	// Root outcomes and the recursive workflow are different counts and are never merged.
	const outcomes = viewer ? `${theme.muted("outcomes")} ${planBar(viewer.outcomes.complete, viewer.outcomes.total, 6)} ${theme.text(`${viewer.outcomes.complete}/${viewer.outcomes.total}`)}${viewer.outcomes.blocked ? theme.error(` · ${viewer.outcomes.blocked} blocked`) : ""}     ` : "";
	const workflow = `${theme.muted("workflow")} ${planBar(plan.complete, plan.total, 10)} ${theme.text(`${plan.complete}/${plan.total}`)}${plan.blocked ? `     ${theme.error(`⚠ ${plan.blocked} blocked`)}` : ""}`;
	lines.push(fit(` ${outcomes}${workflow}`, width));
	const here = tree.activePath.map((step) => `${theme.dim(`${step.path} `)}${theme.text(step.title)}`).join(theme.dim(" ▸ "));
	lines.push(fit(` ${theme.muted(fit("here", FIELD_WIDTH - 2))} ${here || theme.dim("no active item")}`, width));
	if (!viewer) lines.push(fit(` ${theme.waiting("Nested roadmap detail unavailable: milestones only. Update GatPi-Harness and /reload the session.")}`, width));
	else if (viewer.entries.length < viewer.totalEntries) lines.push(fit(` ${theme.waiting(`showing first ${viewer.entries.length} of ${viewer.totalEntries} entries (snapshot limit)`)}`, width));
	lines.push(rule(width));
	return lines;
}

/** `state` carries the cursor and the folds across renders; the page records in it where the list was drawn. */
export function renderRoadmap(ctx: ViewContext, width: number, height: number, state: RoadmapState): string[] {
	const lines = [titleBar(ctx, width, "roadmap")];
	const row = ctx.selected;
	const plan = row?.bridge?.plan;
	if (!row || !plan) {
		const message = !row ? "No session selected." : `No roadmap published for ${rowLabel(row)}.`;
		return [...lines, "", fit(`  ${theme.dim(message)}`, width)];
	}
	const tree = roadmapTree(plan);
	adopt(state, row, plan, tree);
	lines.push(...header(ctx, row, plan, tree, state, width));
	const entries = entriesOf(tree, state);
	if (!entries.length) {
		lines.push(fit(`  ${theme.dim(tree.nodes.length ? `No ${state.filter} items.` : "No roadmap items yet.")}`, width));
		return lines.slice(0, Math.max(0, height - 1));
	}
	const pathWidth = pathColumn(tree.nodes);
	state.cursor.to(cursorIndex(entries, tree, state.path));
	const window = state.cursor.view(entries.length, Math.max(1, height - 1 - lines.length), lines.length);
	for (let index = window.start; index < window.end; index++) {
		const { row: treeRow, note } = entries[index];
		if (note !== undefined) {
			lines.push(`  ${noteLine(treeRow.node, note, width - 2, pathWidth)}`);
			continue;
		}
		const selected = index === state.cursor.index;
		const line = `${selected ? theme.accent("▌") : " "} ${treeLine(treeRow, width - 2, pathWidth)}`;
		lines.push(selected ? background(line, width, theme.selected) : line);
	}
	return lines.slice(0, Math.max(0, height - 1));
}

export class RoadmapPage implements Page {
	readonly name = "roadmap";
	readonly keys = [["Esc", "back"], ["1-9", "session"], ["↑↓", "move"], ["←→", "fold"], ["z", "fold done"], [".", "current"], ["b", "next blocked"], ["f", "filter"], ["p", "prompt"], ["?", "help"]] as const;
	readonly sessionCommands = true;
	readonly state = roadmapState();

	render(ctx: ViewContext, width: number, height: number): string[] {
		return renderRoadmap(ctx, width, height, this.state);
	}

	private model(host: PageHost): { tree: RoadmapTree; entries: Entry[]; index: number } | undefined {
		const plan = host.context().selected?.bridge?.plan;
		if (!plan) return undefined;
		const tree = roadmapTree(plan);
		const entries = entriesOf(tree, this.state);
		return { tree, entries, index: cursorIndex(entries, tree, this.state.path) };
	}

	/** Put the cursor on `node`, unfolding the way to it and leaving a filter that hides it. */
	private reveal(tree: RoadmapTree, node: TreeNode): void {
		const state = this.state;
		for (let parent = node.parent; parent; parent = parent.parent) if (isFolded(tree, parent, state.folds)) state.folds.chosen.set(parent.entry.path, false);
		state.path = node.entry.path;
		if (!treeRows(tree, state.folds, state.filter).some((row) => row.node === node)) state.filter = "all";
		state.cursor.to(0, true);
	}

	/** Move the cursor by `delta` lines, landing on a node's row in that direction. */
	private move(entries: readonly Entry[], from: number, delta: number): void {
		const step = delta < 0 ? -1 : 1;
		let index = Math.max(0, Math.min(entries.length - 1, from + delta));
		while (entries[index]?.note !== undefined && index + step >= 0 && index + step < entries.length) index += step;
		// A note at the very end has no row after it: its own item is the last one.
		while (index > 0 && entries[index]?.note !== undefined) index--;
		this.state.path = entries[index]?.row.node.entry.path;
	}

	private fold(tree: RoadmapTree, node: TreeNode, folded: boolean): void {
		const chosen = this.state.folds.chosen;
		// Only a choice that differs from the default is kept, so `z` keeps its meaning for the rest.
		chosen.delete(node.entry.path);
		if (isFolded(tree, node, this.state.folds) !== folded) chosen.set(node.entry.path, folded);
	}

	handleInput(data: string, host: PageHost): boolean {
		const state = this.state;
		const model = this.model(host);
		if (data === "f") {
			state.filter = TREE_FILTERS[(TREE_FILTERS.indexOf(state.filter) + 1) % TREE_FILTERS.length];
			return true;
		}
		if (!model) return false;
		const { tree, entries, index } = model;
		const row = entries[index]?.row;
		const up = matchesKey(data, Key.up) || data === "k";
		if (up || matchesKey(data, Key.down) || data === "j") this.move(entries, index, up ? -1 : 1);
		else if (matchesKey(data, Key.pageUp) || matchesKey(data, Key.pageDown)) this.move(entries, index, (matchesKey(data, Key.pageUp) ? -1 : 1) * state.cursor.stride);
		else if (matchesKey(data, Key.home)) this.move(entries, 0, 0);
		else if (matchesKey(data, Key.end)) this.move(entries, entries.length - 1, 0);
		else if (data === "z") {
			state.folds.finishedOpen = !state.folds.finishedOpen;
			state.folds.chosen.clear();
		} else if (data === ".") {
			if (tree.current) this.reveal(tree, tree.current);
			else host.notify("This roadmap names no current item", true);
		} else if (data === "b") {
			if (!tree.blocked.length) host.notify("Nothing is blocked");
			else this.reveal(tree, tree.blocked.find((node) => node.index > (row?.node.index ?? -1)) ?? tree.blocked[0]);
		} else if (!row) return false;
		else if (matchesKey(data, Key.left)) {
			if (row.node.children.length && !row.folded) this.fold(tree, row.node, true);
			else if (row.node.parent) state.path = row.node.parent.entry.path;
		} else if (matchesKey(data, Key.right)) {
			if (row.folded) this.fold(tree, row.node, false);
			else if (row.node.children.length) this.move(entries, index, 1);
		} else if (matchesKey(data, Key.enter)) {
			if (row.node.children.length) this.fold(tree, row.node, !row.folded);
		} else return false;
		return true;
	}

	handleMouse(event: TuiMouseEvent, host: PageHost): boolean {
		const model = this.model(host);
		if (!model) return false;
		if (event.type === "wheel") {
			this.move(model.entries, model.index, event.wheelDelta ?? 0);
			return true;
		}
		const hit = listClick(event, this.state.cursor);
		if (!hit) return false;
		const entry = model.entries[hit.row];
		if (!hit.released) return true;
		// A click on the row under the cursor folds or unfolds it, like Enter.
		if (hit.row === model.index && entry.row.node.children.length) this.fold(model.tree, entry.row.node, !entry.row.folded);
		else this.state.path = entry.row.node.entry.path;
		return true;
	}
}
