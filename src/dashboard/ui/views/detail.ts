// The detail page: where one session is inspected. A summary band (identity, plan focus, context,
// usage and consumers), then the tools workbench: the runs in a list, and beside it the arguments
// and the output of the run under the cursor.
import { Key, matchesKey, type TuiMouseEvent, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { rowCwd, rowIncarnation, rowLabel, rowSty, type SessionRow } from "../../../manager/model/store.ts";
import { safeText } from "../../../manager/text.ts";
import { type PlanSnapshot, TOOL_TEXT_LIMIT, type ToolRun } from "../../../protocol/index.ts";
import { consumersCard, newestRuns, replyLine, resourceTrends, toolNameWidth, toolRow, usageLines } from "../cards.ts";
import { activityLane, gauge, planBar, stackedArea } from "../charts.ts";
import { fit, fitRight, fmtBytes, fmtCores, fmtDuration, oneLine, shortPath } from "../format.ts";
import { columns, columnWidths } from "../layout.ts";
import { Cursor, listClick, Scroll } from "../list.ts";
import type { Page, PageHost } from "../page.ts";
import { nextNodes, roadmapTree, statusMark, statusTitle } from "../roadmap-tree.ts";
import { theme } from "../theme.ts";
import { contextLines } from "./context-parts.ts";
import { background, FIELD_WIDTH, field, laneLegend, MIN_CPU_SCALE, MIN_MEM_SCALE, rule, statusCell, titleBar, type ViewContext } from "./shared.ts";

/** 30 minutes of 2-second samples. */
const CHART_SAMPLES = 900;
const CHART_ROWS = { min: 1, max: 5 };
/** Rows of the tool list that every terminal keeps. */
const TOOL_ROWS_MIN = 2;
/** Consumers listed beside the usage block: with the two trend rows the column is as tall as that block. */
const CONSUMERS = 3;
/** Continuation lines line up with the text after a field label. */
const INDENT = " ".repeat(FIELD_WIDTH);

export interface DetailState {
	tools: Cursor;
	/** The cursor stays on the newest run until it is moved. */
	follow: boolean;
	/** The run under the cursor once it was moved. */
	runId?: string;
	/** The output pane's position, and the run it belongs to. */
	pane: Scroll;
	paneRun?: string;
	/** Keys scroll the output pane instead of moving the cursor. */
	paneFocus: boolean;
	/** The 30-minute charts instead of their one-row trends. */
	charts: boolean;
	/** The session run this state belongs to. */
	owner?: string;
	/** Where the frame put the reply line and the output pane, for the mouse. */
	saidLine?: number;
	paneColumn?: number;
	paneTop?: number;
}

export function detailState(): DetailState {
	return { tools: new Cursor(), follow: true, pane: new Scroll(), paneFocus: false, charts: false };
}

function chart(title: string, direct: number[], indirect: number[], width: number, height: number, floor: number, format: (value: number) => string): string[] {
	const axis = 6;
	const max = Math.max(floor, ...direct.map((value, index) => (Number.isNaN(value) ? 0 : value) + (Number.isNaN(indirect[index]) ? 0 : indirect[index])));
	const rows = stackedArea(direct, indirect, Math.max(4, width - axis - 1), height, max);
	const lines = [`${theme.muted(title)}   ${theme.direct("▓")} ${theme.dim("pi")}  ${theme.indirect("▒")} ${theme.dim("indirect")}`];
	rows.forEach((row, index) => {
		const label = index === 0 ? format(max) : index === rows.length - 1 ? "0" : "";
		lines.push(`${theme.dim(fitRight(label, axis))}${theme.faint(label ? "┤" : "│")}${row}`);
	});
	return lines;
}

function headerLines(row: SessionRow, ctx: ViewContext, width: number): string[] {
	const bridge = row.bridge;
	const cwd = rowCwd(row);
	const sty = rowSty(row);
	const startedAt = row.proc?.startedAt;
	const name = ` ${theme.bold(theme.text(`${row.slot ?? "·"} ${rowLabel(row)}`))}   ${statusCell(row, ctx)}`;
	// Ids that do not fit beside the name and status are left out whole rather than cut.
	const idParts = [`pid ${row.pid}`, sty ? `screen ${sty}` : "", startedAt && row.exitedAt === undefined ? `up ${fmtDuration(ctx.now - startedAt)}` : ""].filter(Boolean);
	while (idParts.length && visibleWidth(idParts.join(" · ")) > width - visibleWidth(name) - 4) idParts.pop();
	const ids = theme.dim(idParts.join(" · "));
	const meta = [
		cwd ? theme.muted(shortPath(cwd)) : "",
		bridge?.model ? theme.text(`${bridge.model}${bridge.thinking ? theme.muted(` · ${bridge.thinking}`) : ""}`) : "",
		bridge?.context?.percent != null ? `${theme.muted("ctx")} ${gauge(bridge.context.percent / 100, 12)} ${theme.muted(`${Math.round(bridge.context.percent)}%`)}` : "",
	].filter(Boolean);
	return [fit(name, width - visibleWidth(ids) - 1) + ids + " ", fit(`   ${meta.join(theme.dim(" · "))}`, width)];
}

interface Milestone {
	title: string;
	status: string;
	path: string;
}

/** The milestones as a window around the active one, with what is out of view counted on each side. */
function milestoneWindow(milestones: readonly Milestone[], width: number): string {
	if (!milestones.length) return "";
	const active = Math.max(0, milestones.findIndex((step) => step.status === "active"));
	const cell = (step: Milestone) => `${statusMark(step.status)} ${theme.dim(step.path)} ${statusTitle(step.status, step.title)}`;
	const gap = 4;
	const side = (count: number, done: boolean, left: boolean) => (count ? theme.dim(left ? `‹ ${count} ${done ? "done" : "more"}` : `${count} more ›`) : "");
	let first = active;
	let last = active;
	const text = (): string => {
		const before = side(first, milestones.slice(0, first).every((step) => step.status === "done" || step.status === "verified"), true);
		const after = side(milestones.length - 1 - last, false, false);
		return [before, ...milestones.slice(first, last + 1).map(cell), after].filter(Boolean).join(" ".repeat(gap));
	};
	// Grow outward, later milestones first, while the line fits.
	for (let grew = true; grew; ) {
		grew = false;
		for (const direction of [1, -1]) {
			const [nextFirst, nextLast] = direction === 1 ? [first, last + 1] : [first - 1, last];
			if (nextFirst < 0 || nextLast >= milestones.length) continue;
			const [oldFirst, oldLast] = [first, last];
			[first, last] = [nextFirst, nextLast];
			if (visibleWidth(text()) <= width) grew = true;
			else [first, last] = [oldFirst, oldLast];
		}
	}
	return fit(text(), width);
}

/**
 * The plan in lines that hold for a roadmap of any size: its title and progress, the milestones around
 * the active one, the active path, and what is next and what is blocked. `extras` is how many of the
 * second and fourth of them the page has rows for.
 */
function planFocus(plan: PlanSnapshot | undefined, width: number, extras: number): string[] {
	if (!plan) return [fit(`${field("PLAN")}${theme.dim("no roadmap published")}`, width)];
	const right = `${planBar(plan.complete, plan.total, 20)} ${theme.muted(`${plan.complete}/${plan.total}`)}${plan.blocked ? theme.error(` · ⚠ ${plan.blocked} blocked`) : ""}`;
	const tree = roadmapTree(plan);
	const lines = [fit(`${field("PLAN")}${theme.bold(theme.text(tree.title))}${tree.lifecycle !== "active" ? theme.dim(` (${tree.lifecycle})`) : ""}`, width - visibleWidth(right) - 1) + ` ${right}`];
	// Without nested detail the tree's roots are the plan's milestones.
	const milestones: Milestone[] = tree.roots.map((node) => ({ title: node.entry.title, status: node.entry.status, path: node.entry.path }));
	if (extras >= 1 && milestones.length) lines.push(`${INDENT}${milestoneWindow(milestones, width - FIELD_WIDTH)}`);
	if (tree.activePath.length) lines.push(fit(`${INDENT}${tree.activePath.map((step) => `${theme.dim(`${step.path} `)}${theme.text(step.title)}`).join(theme.dim(" ▸ "))}`, width));
	// What is next and what is blocked need the nested entries; milestones alone do not say.
	if (extras >= 2 && plan.viewer) {
		const next = nextNodes(tree, tree.current)[0];
		const blocked = tree.blocked[0];
		const parts = [
			next ? `${theme.muted("next")} ${statusMark(next.entry.status)} ${theme.dim(next.entry.path)} ${theme.text(next.entry.title)}` : "",
			blocked ? `${theme.muted("blocked")} ${statusMark("blocked")} ${theme.dim(blocked.entry.path)} ${theme.error(blocked.entry.title)}${tree.blocked.length > 1 ? theme.dim(` +${tree.blocked.length - 1}`) : ""}` : "",
		].filter(Boolean);
		if (parts.length) lines.push(fit(`${INDENT}${parts.join("        ")}`, width));
	}
	return lines;
}

/** How many of the plan's optional lines there are to show. */
function planExtras(plan: PlanSnapshot | undefined): number {
	if (!plan) return 0;
	const tree = roadmapTree(plan);
	return plan.viewer && (tree.blocked.length || nextNodes(tree, tree.current).length) ? 2 : 1;
}

/** A tool's text as lines of at most `width`: sanitized, tabs spread, long lines wrapped. Never rendered as Markdown. */
function plainLines(text: string, width: number): string[] {
	return safeText(text).replace(/\t/g, "    ").split("\n").flatMap((line) => (visibleWidth(line) <= width ? [line] : wrapTextWithAnsi(line, width))).map((line) => theme.text(line));
}

/** The call's arguments indented when they are whole JSON; as the bridge sent them when they were cut. */
function prettyArguments(raw: string): string {
	try {
		return JSON.stringify(JSON.parse(raw), null, 2);
	} catch {
		return raw;
	}
}

/** The bridge cuts a text at its limit and ends it with an ellipsis. */
function wasCut(text: string): boolean {
	return text.length >= TOOL_TEXT_LIMIT && text.endsWith("…");
}

// Grouped by hand: toLocaleString would load ICU's number formats, about 5 MB of the dashboard's memory.
const CUT_NOTICE = `cut at ${String(TOOL_TEXT_LIMIT).replace(/\B(?=(\d{3})+$)/g, ",")} characters · v peeks at the screen`;

/** The whole of a run as text, for the full-screen reader. */
export function toolText(run: ToolRun, now: number): string {
	if (run.arguments === undefined) return "This session's bridge does not send tool arguments and output: /reload the session.";
	const result = run.endedAt === undefined ? `(running for ${fmtDuration(now - run.startedAt)}; no result yet)` : run.result || "(empty)";
	return `ARGUMENTS\n${prettyArguments(run.arguments)}${wasCut(run.arguments) ? `\n[${CUT_NOTICE}]` : ""}\n\nRESULT${run.isError ? " · error" : ""}\n${result}${wasCut(run.result ?? "") ? `\n[${CUT_NOTICE}]` : ""}`;
}

/** The run under the cursor: its arguments and what it returned, as the lines of the output pane. */
function paneLines(run: ToolRun, now: number, width: number): string[] {
	if (run.arguments === undefined) return [theme.dim("arguments and output need /reload: this session's bridge does not send them")];
	const lines = [theme.muted("ARGUMENTS"), ...plainLines(prettyArguments(run.arguments), width)];
	if (wasCut(run.arguments)) lines.push(theme.waiting(CUT_NOTICE));
	lines.push(run.isError ? theme.error("RESULT · error") : theme.muted("RESULT"));
	if (run.endedAt === undefined) lines.push(theme.dim(`running for ${fmtDuration(now - run.startedAt)} · no result yet`));
	else if (!run.result) lines.push(theme.dim("(empty)"));
	else lines.push(...plainLines(run.result, width));
	if (wasCut(run.result ?? "")) lines.push(theme.waiting(CUT_NOTICE));
	return lines;
}

/** The runs newest first and the one under the cursor: the newest while following, else the one the cursor was moved to. */
function selectRun(row: SessionRow, state: DetailState): { runs: ToolRun[]; index: number } {
	const runs = newestRuns(row);
	const found = state.follow ? 0 : runs.findIndex((run) => run.id === state.runId);
	// A run that left the session's list of recent ones: the cursor stays on the oldest.
	const index = Math.max(0, found < 0 ? runs.length - 1 : found);
	state.runId = runs[index]?.id;
	return { runs, index };
}

function clock(at: number): string {
	return new Date(at).toTimeString().slice(0, 8);
}

/** The tools workbench in `rows` lines, the first of them its two titles. `top` is its first line in the frame. */
function workbench(row: SessionRow, ctx: ViewContext, state: DetailState, width: number, rows: number, top: number): string[] {
	const { runs, index } = selectRun(row, state);
	if (!runs.length) return [rule(width, theme.muted("TOOLS")), fit(`${INDENT}${theme.dim("none yet")}`, width), ...Array.from({ length: Math.max(0, rows - 2) }, () => "")].slice(0, rows);
	const run = runs[index];
	if (state.paneRun !== run.id) {
		state.paneRun = run.id;
		state.pane.to("top");
	}
	state.tools.to(index);
	const sideways = width >= 100;
	const listWidth = sideways ? Math.max(36, Math.floor((width - 3) * 0.42)) : width;
	const outputWidth = sideways ? width - 3 - listWidth : width;
	const body = rows - 1;
	const all = paneLines(run, ctx.now, Math.max(8, outputWidth));
	// Side by side both take the whole height. Stacked, the output has up to two thirds under its own rule, and the list the rest.
	const listRows = sideways ? body : Math.max(TOOL_ROWS_MIN, Math.min(runs.length, body - 1 - Math.min(all.length, Math.max(3, Math.floor((body * 2) / 3)))));
	const paneRows = sideways ? body : Math.max(0, body - listRows - 1);

	const nameWidth = toolNameWidth(runs);
	const window = state.tools.view(runs.length, listRows, top + 1);
	const list = runs.slice(window.start, window.end).map((entry, offset) => {
		const selected = window.start + offset === index;
		const line = `${selected ? theme.accent("▌") : " "} ${toolRow(entry, ctx, listWidth - 2, nameWidth)}`;
		return selected ? background(line, listWidth, state.paneFocus ? theme.chip : theme.selected) : line;
	});
	const view = state.pane.view(all.length, Math.max(1, paneRows));
	const output = paneRows > 0 ? all.slice(view.start, view.end) : [];
	const position = all.length > output.length ? ` · ${view.start + 1}–${view.end}/${all.length}` : "";
	const status = run.endedAt === undefined ? `${ctx.spinner} running ${fmtDuration(ctx.now - run.startedAt)}` : `${run.isError ? "✖" : "✔"} ${fmtDuration(run.endedAt - run.startedAt)}`;
	const listTitle = `${theme.muted("TOOLS")} ${theme.text(String(runs.length))} ${theme.dim(`· newest first${state.follow ? " · following" : ""}`)}`;
	const paneTitle = `${theme.text(run.name)} ${theme.dim(`· ${status} · started ${clock(run.startedAt)}${position}`)}${state.paneFocus ? theme.accent(" · scrolling") : ""}`;
	if (!sideways) {
		state.paneColumn = 0;
		state.paneTop = top + 1 + list.length + 1;
		const stacked = [rule(width, listTitle), ...list, ...(paneRows > 0 ? [rule(width, paneTitle), ...output] : [])].slice(0, rows);
		// The workbench keeps its height, so what follows it stays at the foot of the page.
		return [...stacked, ...Array.from({ length: rows - stacked.length }, () => "")];
	}
	state.paneColumn = listWidth + 3;
	state.paneTop = top + 1;
	// The list is as tall as the workbench, so the rule between the two reaches its last row.
	const tall = [...list, ...Array.from({ length: Math.max(0, body - list.length) }, () => "")];
	return [`${rule(listWidth + 1, listTitle)}${theme.faint("┬")}${rule(outputWidth + 1, paneTitle)}`, ...columns([{ lines: tall, width: listWidth }, { lines: output, width: outputWidth }], body)];
}

/** `state` carries the tool cursor, the output pane and the chart toggle across renders; the frame's places for the mouse are recorded in it. */
export function renderDetail(ctx: ViewContext, width: number, height: number, state: DetailState = detailState()): string[] {
	const row = ctx.selected;
	const lines = [titleBar(ctx, width, "detail")];
	if (!row) return [...lines, "", fit(`  ${theme.dim("No session selected.")}`, width)];
	// Another session, or another run of this one, starts on its newest tool run.
	const owner = rowIncarnation(row);
	if (state.owner !== owner) {
		if (state.owner !== undefined) Object.assign(state, { follow: true, runId: undefined, paneFocus: false });
		state.owner = owner;
	}
	const bridge = row.bridge;
	const plan = bridge?.plan;
	const [half, otherHalf] = columnWidths(width, 2);
	const head = headerLines(row, ctx, width);
	const context = contextLines(row, width);
	// The trends take the two rows the charts would otherwise fill above; with the charts shown, the list has its full length.
	const consumers = state.charts ? consumersCard(row, ctx.now, otherHalf, 5) : [...consumersCard(row, ctx.now, otherHalf, CONSUMERS), ...resourceTrends(row, otherHalf)];
	const band = columns([{ lines: usageLines(row, ctx, half), width: half }, { lines: consumers, width: otherHalf }]);
	const bottom: string[] = [];
	if (row.status.kind === "error" && bridge?.lastError) bottom.push(fit(`${field("ERROR")}${theme.error(bridge.lastError.message)}`, width));
	const said = replyLine(row, width);
	const tail = [
		fit(`${field("NEXT")}${bridge?.suggestion ? theme.text(`"${oneLine(bridge.suggestion)}"`) : theme.dim("—")}`, width),
		fit(`${field("60m")}${activityLane(row.lane.last(), Math.max(10, width - 48))}  ${laneLegend()}`, width),
	];

	// Rows left after the fixed parts go to the plan's optional lines, the last prompt and the charts; the workbench takes the rest.
	const chartsFixed = state.charts ? 1 + CHART_ROWS.min : 0;
	// A rule closes the plan; another closes the context block when the session has one.
	const contextRows = context.length ? context.length + 1 : 0;
	const fixed = lines.length + head.length + planFocus(plan, width, 0).length + 1 + contextRows + chartsFixed + band.length + 1 + TOOL_ROWS_MIN + bottom.length + 1 + tail.length;
	let spare = height - 1 - fixed;
	const grow = (limit: number) => {
		const rows = Math.max(0, Math.min(limit, spare));
		spare -= rows;
		return rows;
	};
	// A terminal too short for all of it gives up rows of the usage and consumers band, never the reply, the next prompt or the lane.
	const bandRows = Math.max(3, band.length + Math.min(0, spare));
	const extras = grow(planExtras(plan));
	const promptRows = grow(1);
	const chartRows = state.charts ? CHART_ROWS.min + grow(CHART_ROWS.max - CHART_ROWS.min) : 0;
	const toolRows = 1 + TOOL_ROWS_MIN + Math.max(0, spare);

	lines.push(...head, ...planFocus(plan, width, extras), rule(width), ...context);
	if (state.charts) {
		lines.push(...columns([
			{ lines: chart("CPU cores · 30m", row.cpuDirect.last(CHART_SAMPLES), row.cpuIndirect.last(CHART_SAMPLES), half, chartRows, MIN_CPU_SCALE, fmtCores), width: half },
			{ lines: chart("MEMORY · 30m", row.memDirect.last(CHART_SAMPLES), row.memIndirect.last(CHART_SAMPLES), otherHalf, chartRows, MIN_MEM_SCALE, fmtBytes), width: otherHalf },
		]));
	}
	if (context.length) lines.push(rule(width));
	lines.push(...band.slice(0, bandRows));
	lines.push(...workbench(row, ctx, state, width, toolRows, lines.length));
	if (promptRows) lines.push(fit(`${field("PROMPT")}${bridge?.lastPrompt ? theme.text(`"${bridge.lastPrompt}"`) : theme.dim("—")}`, width));
	lines.push(...bottom);
	state.saidLine = lines.length;
	lines.push(said, ...tail);
	return lines.slice(0, height - 1);
}

export class DetailPage implements Page {
	readonly name = "detail";
	readonly keys = [["Esc", "back"], ["Tab", "next ◆"], ["↑↓", "tool"], ["⏎", "output"], ["f", "follow"], ["G", "charts"], ["p", "prompt"], ["i", "ask"], ["g", "git"], ["m", "menu"], ["x", "abort"], ["s", "read said"], ["v", "peek"], ["a", "attach"], ["M", "model"], ["T", "thinking"], ["Z", "compact"], ["c", "close"], ["R", "rename"], ["S", "restart"], ["?", "help"]] as const;
	readonly sessionCommands = true;
	readonly state = detailState();

	render(ctx: ViewContext, width: number, height: number): string[] {
		return renderDetail(ctx, width, height, this.state);
	}

	/** Move the cursor by `delta` runs; it stops following the newest one. */
	private move(row: SessionRow, delta: number): void {
		const { runs, index } = selectRun(row, this.state);
		this.state.follow = false;
		this.state.runId = runs[Math.max(0, Math.min(runs.length - 1, index + delta))]?.id;
	}

	/** The run under the cursor full screen; it keeps showing that run as its result arrives. */
	private read(row: SessionRow, host: PageHost): void {
		const { runs, index } = selectRun(row, this.state);
		const run = runs[index];
		if (!run) return;
		let last = run;
		host.read(`${run.name} · ${rowLabel(row)}`, () => {
			last = host.context().store.rows.get(row.key)?.bridge?.tools.find((entry) => entry.id === run.id) ?? last;
			return toolText(last, Date.now());
		});
	}

	handleInput(data: string, host: PageHost): boolean {
		const state = this.state;
		if (data === "G") {
			state.charts = !state.charts;
			return true;
		}
		const row = host.context().selected;
		if (!row) return matchesKey(data, Key.enter);
		const up = matchesKey(data, Key.up) || data === "k";
		const down = matchesKey(data, Key.down) || data === "j";
		const page = matchesKey(data, Key.pageUp) ? -1 : matchesKey(data, Key.pageDown) ? 1 : 0;
		if (page) state.pane.page(page);
		else if (data === "f") Object.assign(state, { follow: true, paneFocus: false });
		else if (state.paneFocus) {
			if (up || down) state.pane.by(up ? -1 : 1);
			else if (matchesKey(data, Key.home)) state.pane.to("top");
			else if (matchesKey(data, Key.end)) state.pane.to("end");
			else if (matchesKey(data, Key.escape) || matchesKey(data, Key.left)) state.paneFocus = false;
			else if (matchesKey(data, Key.enter)) this.read(row, host);
			else return false;
		} else if (up || down) this.move(row, up ? -1 : 1);
		else if (matchesKey(data, Key.enter) || matchesKey(data, Key.right)) state.paneFocus = (row.bridge?.tools.length ?? 0) > 0;
		else return false;
		return true;
	}

	handleMouse(event: TuiMouseEvent, host: PageHost): boolean {
		const state = this.state;
		const row = host.context().selected;
		if (!row) return false;
		const overPane = state.paneTop !== undefined && event.y >= state.paneTop && event.x >= (state.paneColumn ?? 0) && event.y < (state.saidLine ?? 0);
		const listRow = overPane ? undefined : state.tools.rowAt(event.y);
		if (event.type === "wheel") {
			if (overPane) state.pane.by(event.wheelDelta ?? 0);
			else if (listRow !== undefined) this.move(row, event.wheelDelta ?? 0);
			else return false;
			return true;
		}
		if (event.button !== "left" || (event.type !== "press" && event.type !== "click")) return false;
		const released = event.type === "click";
		// The reply line opens the whole reply, the output pane the whole output; a tool row takes the cursor.
		if (event.y === state.saidLine) {
			if (released) host.command("s");
		} else if (overPane) {
			if (released) this.read(row, host);
		} else {
			const hit = listClick(event, state.tools);
			if (!hit) return false;
			if (released) this.move(row, hit.row - state.tools.index);
		}
		return true;
	}
}
