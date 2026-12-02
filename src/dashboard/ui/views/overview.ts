// The sessions page: quotas and hosts in a few rows, the session table, and under it the dock that
// inspects the selected session.
import { Key, matchesKey, type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import { rowCwd, rowLabel, rowSty, type SessionRow } from "../../../manager/model/store.ts";
import { activityCard, consumersCard, replyLine, roadmapCard, usageLines } from "../cards.ts";
import { activityLane, downsample, gauge, planBar, sparkline, splitBar } from "../charts.ts";
import { fit, fitRight, fmtBytes, fmtCores, fmtDuration, oneLine, shortPath } from "../format.ts";
import { columns as sideBySide, columnWidths } from "../layout.ts";
import { Cursor, listClick } from "../list.ts";
import type { Page, PageHost } from "../page.ts";
import { roadmapTree } from "../roadmap-tree.ts";
import { levelColor, theme } from "../theme.ts";
import { contextCard } from "./context-parts.ts";
import { hostGrid, hostSpotAt } from "./hosts.ts";
import { quotaStrip } from "./quota.ts";
import {
	background,
	backgroundBadge,
	backgroundLine,
	cpuSeries,
	field,
	laneLegend,
	MIN_CPU_SCALE,
	MIN_MEM_SCALE,
	minuteSeries,
	planCell,
	rowName,
	rule,
	sessionUsage,
	spendText,
	statusCell,
	titleBar,
	type ViewContext,
} from "./shared.ts";

/** Samples behind the per-row CPU sparkline (2 minutes at 2 s). */
const CPU_SPARK_SAMPLES = 60;
const CPU_SPARK_WIDTH = 5;
const API_SPARK_MINUTES = 12;
const API_SPARK_WIDTH = 6;

/** One scale per column across all rows, so rows can be compared. */
interface Scales {
	cpu: number;
	mem: number;
	api: number;
}

function cpuColumns(row: SessionRow): number[] {
	return downsample(cpuSeries(row, CPU_SPARK_SAMPLES), CPU_SPARK_WIDTH);
}

function apiColumns(row: SessionRow, now: number): number[] {
	return downsample(minuteSeries(row, API_SPARK_MINUTES, now), API_SPARK_WIDTH);
}

function peak(values: readonly number[]): number {
	return Math.max(0, ...values.filter((value) => !Number.isNaN(value)));
}

function scales(rows: readonly SessionRow[], now: number): Scales {
	const live = rows.filter((row) => row.exitedAt === undefined);
	return {
		cpu: Math.max(MIN_CPU_SCALE, ...live.map((row) => peak(cpuColumns(row)))),
		mem: Math.max(MIN_MEM_SCALE, ...live.map((row) => (row.resources ? row.resources.directMem + row.resources.indirectMem : 0))),
		api: Math.max(0, ...rows.filter((row) => row.bridge).map((row) => peak(apiColumns(row, now)))),
	};
}

interface Columns {
	name: number;
	state: number;
	plan: number;
	ctx: number;
	cpu: number;
	mem: number;
	api: number;
	bg: number;
	cost: number;
}

function columns(width: number, rows: readonly SessionRow[]): Columns {
	const full = width >= 100;
	const wide = width >= 120;
	// Background work is also listed under the table, so its column only shows when PLAN keeps its room.
	const widest = width >= 140;
	// Names get the room they need, up to a cap; the plan column takes the rest.
	const longest = Math.max(0, ...rows.map((row) => visibleWidth(rowLabel(row))));
	const name = Math.max(10, Math.min(wide ? 20 : full ? 14 : 12, longest));
	const fixed = { name, state: wide ? 24 : full ? 22 : 18, ctx: 4, cpu: 11, mem: full ? 13 : 0, api: full ? 7 : 0, bg: widest ? 5 : 0, cost: 6 };
	const separators = widest ? 10 : full ? 9 : 7;
	const plan = Math.max(8, width - 2 - separators - fixed.name - fixed.state - fixed.ctx - fixed.cpu - fixed.mem - fixed.api - fixed.bg - fixed.cost);
	return { ...fixed, plan };
}

function headerRow(cols: Columns, width: number): string {
	const parts = ["  ", fit("SESSION", cols.name), fit("STATE", cols.state), fit("PLAN", cols.plan), fitRight("CTX", cols.ctx), fit("CPU", cols.cpu)];
	if (cols.mem) parts.push(fit(`MEM ${theme.direct("▓")}${theme.indirect("▒")}`, cols.mem));
	if (cols.api) parts.push(fit("API/m", cols.api));
	if (cols.bg) parts.push(fit("BG", cols.bg));
	parts.push(fitRight("$", cols.cost));
	return fit(theme.dim(parts.join(" ")), width);
}

function sessionRow(row: SessionRow, ctx: ViewContext, cols: Columns, width: number, scale: Scales): string {
	const selected = ctx.selected === row;
	const marker = selected ? theme.accent("▌") : " ";
	const slot = row.slot !== undefined ? (selected ? theme.bold(theme.accent(String(row.slot))) : theme.muted(String(row.slot))) : theme.dim("·");
	const live = row.exitedAt === undefined;
	const resources = row.resources;
	const cpuText = live && resources ? `${sparkline(cpuColumns(row), CPU_SPARK_WIDTH, scale.cpu, theme.working)} ${theme.text(fitRight(fmtCores(resources.directCpu + resources.indirectCpu), 5))}` : "";
	const percent = live ? row.bridge?.context?.percent : undefined;
	const ctxText = percent != null ? levelColor(percent / 100)(`${Math.round(percent)}%`) : "";
	const parts = [marker + slot, rowName(row, cols.name, selected), fit(statusCell(row, ctx), cols.state), planCell(row, cols.plan), fitRight(ctxText, cols.ctx), fit(cpuText, cols.cpu)];
	if (cols.mem) {
		const memText = live && resources ? `${splitBar(resources.directMem, resources.indirectMem, scale.mem, 7)} ${theme.text(fitRight(fmtBytes(resources.directMem + resources.indirectMem), 5))}` : "";
		parts.push(fit(memText, cols.mem));
	}
	if (cols.api) parts.push(fit(row.bridge ? sparkline(apiColumns(row, ctx.now), API_SPARK_WIDTH, scale.api, theme.indirect) : "", cols.api));
	if (cols.bg) parts.push(fit(backgroundBadge(row), cols.bg));
	parts.push(row.bridge ? spendText(sessionUsage(row, ctx.usage).total, cols.cost) : fitRight(theme.dim("—"), cols.cost));
	const line = parts.join(" ");
	if (row.alertUntil !== undefined) return background(line, width, theme.alert);
	return selected ? background(line, width, theme.selected) : fit(line, width);
}

/** Rows under the table that the dock needs to show anything. */
const DOCK_MIN_ROWS = 4;
/** Rows from which the dock has room for its cards. */
const DOCK_CARD_ROWS = 10;
/** Consumers listed in the dock's card. */
const DOCK_CONSUMERS = 4;
/** Rows the context, usage and consumers cards take together, at their tallest. */
const DOCK_MIDDLE_ROWS = 18;

/** A block of the dock: a fixed card has its own height; a flexible one takes the rows its column has left. */
interface Card {
	flex?: { min: number };
	lines: (width: number, rows: number) => string[];
}

/** `cards` under one another in `rows` lines. Cards that do not fit are left out from the end; the flexible ones share the spare rows. */
function stack(cards: readonly Card[], width: number, rows: number): string[] {
	const fixed = cards.map((card) => (card.flex ? undefined : card.lines(width, rows)));
	const heights = cards.map((card, index) => card.flex?.min ?? fixed[index]!.length);
	let count = cards.length;
	let used = heights.reduce((sum, height) => sum + height, 0);
	while (count > 0 && used > rows) used -= heights[--count];
	// Not even the first card fits: it is cut to the rows there are, so the column is not left empty.
	if (count === 0) return (fixed[0] ?? cards[0]?.lines(width, rows) ?? []).slice(0, rows);
	let spare = rows - used;
	let flexible = cards.slice(0, count).filter((card) => card.flex).length;
	const lines: string[] = [];
	for (let index = 0; index < count; index++) {
		const card = cards[index];
		if (!card.flex) {
			lines.push(...fixed[index]!);
			continue;
		}
		const share = Math.ceil(spare / flexible--);
		const drawn = card.lines(width, heights[index] + share);
		// What a short card does not use goes to the next flexible one.
		spare -= drawn.length - heights[index];
		lines.push(...drawn);
	}
	return lines;
}

/** The selected session's cards in the columns the width allows: roadmap, context, usage, consumers, activity. */
function dockCards(row: SessionRow, ctx: ViewContext, width: number, rows: number): string[] {
	const bridge = row.bridge;
	// Without a bridge there is nothing but processes to describe, and no empty card is drawn.
	if (!bridge) return [];
	const live = row.exitedAt === undefined;
	const plan = bridge.plan;
	const roadmap: Card | undefined = plan && roadmapTree(plan).nodes.length ? { flex: { min: 3 }, lines: (cardWidth, cardRows) => roadmapCard(plan, cardWidth, cardRows) } : undefined;
	const context: Card | undefined = live && bridge.context ? { lines: (cardWidth) => contextCard(row, cardWidth) } : undefined;
	const usage: Card = { lines: (cardWidth) => usageLines(row, ctx, cardWidth) };
	const consumers: Card | undefined = live && row.resources ? { lines: (cardWidth) => consumersCard(row, ctx.now, cardWidth, DOCK_CONSUMERS) } : undefined;
	const activity: Card | undefined = bridge.tools.length ? { flex: { min: 3 }, lines: (cardWidth, cardRows) => activityCard(row, ctx, cardWidth, cardRows) } : undefined;
	// Three columns: the two lists that grow take one each. The consumers go under the context and usage
	// when that column has the rows for all three, and under the roadmap, which gives up rows for them, when not.
	const wide = rows >= DOCK_MIDDLE_ROWS ? [[roadmap], [context, usage, consumers], [activity]] : [[roadmap, consumers], [context, usage], [activity]];
	const groups = width >= 150 ? wide : width >= 100 ? [[roadmap, consumers], [context, usage, activity]] : [[roadmap, context, usage, consumers, activity]];
	const present = groups.map((group) => group.filter((card) => card !== undefined)).filter((group) => group.length);
	const widths = columnWidths(width - 1, present.length);
	return sideBySide(present.map((group, index) => ({ lines: stack(group, widths[index], rows), width: widths[index] }))).map((line) => ` ${line}`);
}

/**
 * The dock: the selected session in the rows the table leaves. Its identity, plan and current activity,
 * the last hour, its cards when there is room, then the last prompt, how the latest reply starts and the suggested next prompt.
 */
function dock(row: SessionRow, ctx: ViewContext, width: number, rows: number): string[] {
	const bridge = row.bridge;
	const cwd = rowCwd(row);
	const sty = rowSty(row);
	const identity = [
		theme.bold(theme.text(`${row.slot ?? "·"} ${rowLabel(row)}`)),
		cwd ? theme.muted(shortPath(cwd)) : "",
		bridge?.model ? theme.muted(`${bridge.model.split("/").pop()}${bridge.thinking ? ` · ${bridge.thinking}` : ""}`) : "",
		bridge?.context?.percent != null ? `${theme.muted("ctx")} ${gauge(bridge.context.percent / 100, 10)} ${theme.muted(`${Math.round(bridge.context.percent)}%`)}` : "",
		sty ? theme.dim(`screen ${sty}`) : "",
	].filter(Boolean);
	const head = [rule(width, identity.join(theme.dim(" · ")))];

	if (bridge?.plan) {
		const plan = bridge.plan;
		const tree = roadmapTree(plan);
		const path = tree.activePath.map((step) => theme.text(step.title)).join(theme.dim(" ▸ "));
		const right = ` ${planBar(plan.complete, plan.total, 10)} ${theme.muted(`${plan.complete}/${plan.total}`)}`;
		const rightWidth = visibleWidth(right);
		head.push(fit(`${field("PLAN")}${theme.text(tree.title)}${path ? theme.dim(" ▸ ") + path : ""}`, width - rightWidth) + right);
	} else {
		head.push(fit(`${field("GOAL")}${bridge?.lastPrompt ? theme.text(`"${bridge.lastPrompt}"`) : theme.dim("no roadmap")}`, width));
	}

	const activity = bridge?.activity;
	let now = theme.dim(row.status.label);
	if (row.status.kind === "working" && activity?.kind === "tool") {
		now = `${theme.working("⚙")} ${theme.text(activity.tool ?? "")} ${theme.muted(activity.detail ?? "")} ${theme.dim(fmtDuration(ctx.now - activity.since))}`;
	} else if (row.status.kind === "working") {
		now = `${theme.working("✎")} ${theme.text(row.status.label)}`;
	}
	const unit = row.resources?.consumers.find((consumer) => consumer.kind !== "self" && consumer.cpu >= 0.1);
	const unitText = unit ? theme.dim(`   ↳ ${unit.label.slice(0, 40)} `) + theme.muted(`${fmtCores(unit.cpu)} ${fmtBytes(unit.rss)}`) : "";
	head.push(fit(`${field("NOW")}${now}${unitText}`, width));
	if (row.status.kind === "error" && bridge?.lastError) head.push(fit(`${field("ERROR")}${theme.error(bridge.lastError.message)}`, width));

	const lane = fit(`${field("60m")}${activityLane(row.lane.last(), Math.max(10, width - 8 - 40))}  ${laneLegend()}`, width);
	// Without a roadmap the GOAL line already shows the last prompt.
	const prompt = bridge?.plan && bridge.lastPrompt ? [fit(`${field("PROMPT")}${theme.text(`"${bridge.lastPrompt}"`)}`, width)] : [];
	const said = replyLine(row, width);
	const next = bridge ? [fit(`${field("NEXT")}${bridge.suggestion ? theme.text(`"${oneLine(bridge.suggestion)}"`) : theme.dim("—")}`, width)] : [];

	const cardRows = rows - head.length - 1 - prompt.length - 1 - next.length;
	const cards = rows >= DOCK_CARD_ROWS && cardRows >= 3 ? dockCards(row, ctx, width, cardRows) : [];
	if (cards.length) return [...head, lane, ...cards, ...prompt, said, ...next];
	// Fewer rows: what the summary under the table always said, with the reply as one line. The cards' place is the detail page.
	const work = backgroundLine(row, ctx.now, width);
	return [...head, ...(work ? [work] : []), lane, said, ...prompt, ...next].slice(0, rows);
}

export interface OverviewState {
	/** The session table's window when the sessions outnumber its rows; the selection is the session selected. */
	table: Cursor;
	/** The frame line the host grid starts on, for the mouse. */
	hostsLine: number;
}

export function overviewState(): OverviewState {
	return { table: new Cursor(), hostsLine: 0 };
}

/**
 * The table is laid out first and takes the rows it needs, so nothing below it can take a session's row.
 * `state` keeps the table's scroll position across renders, and where the frame put the host grid.
 */
export function renderOverview(ctx: ViewContext, width: number, height: number, state: OverviewState = overviewState()): string[] {
	const lines = [titleBar(ctx, width, "overview")];
	lines.push(...quotaStrip(ctx, width));
	state.hostsLine = lines.length;
	lines.push(...hostGrid(ctx, width), "");
	const rows = ctx.store.ordered();
	const cols = columns(width, rows);
	lines.push(headerRow(cols, width));
	const scale = scales(rows, ctx.now);
	const room = Math.max(1, height - 1 - lines.length);
	// More sessions than rows: one row says how many are out of view on each side.
	const overflow = rows.length > room;
	if (ctx.selected) state.table.to(Math.max(0, rows.indexOf(ctx.selected)));
	const window = state.table.view(rows.length, overflow ? Math.max(1, room - 1) : room, lines.length);
	for (const row of rows.slice(window.start, window.end)) lines.push(sessionRow(row, ctx, cols, width, scale));
	if (overflow) {
		const hidden = [window.start ? `▲ ${window.start} more` : "", rows.length - window.end ? `▼ ${rows.length - window.end} more` : ""].filter(Boolean).join("   ");
		lines.push(fit(`  ${theme.dim(hidden)}`, width));
	}
	if (!rows.length) {
		lines.push("", fit(`  ${theme.text("No pi sessions running.")}`, width), fit(`  ${theme.dim("Press")} ${theme.bold(theme.accent("n"))} ${theme.dim("to start one.")}`, width));
	}
	const dockRows = height - 1 - lines.length - 1;
	if (ctx.selected && dockRows >= DOCK_MIN_ROWS) lines.push("", ...dock(ctx.selected, ctx, width, dockRows));
	return lines.slice(0, height - 1);
}

export class OverviewPage implements Page {
	readonly name = "overview";
	readonly keys = [["1-9", "select"], ["Tab", "next ◆"], ["⏎", "detail"], ["p", "prompt"], ["i", "ask"], ["H", "Hermes"], ["g", "git"], ["m", "menu"], ["v", "peek"], ["a", "attach"], ["n", "new"], ["e", "interrupted"], ["c", "close"], ["h", "hosts"], ["?", "help"], ["q", "quit"]] as const;
	readonly sessionCommands = true;
	readonly state = overviewState();

	render(ctx: ViewContext, width: number, height: number): string[] {
		return renderOverview(ctx, width, height, this.state);
	}

	private step(delta: number, host: PageHost): void {
		const ctx = host.context();
		const rows = ctx.store.ordered();
		const row = rows[Math.max(0, Math.min(rows.length - 1, rows.findIndex((entry) => entry.key === ctx.selected?.key) + delta))];
		if (row) host.select(row);
	}

	handleInput(data: string, host: PageHost): boolean {
		const up = matchesKey(data, Key.up) || data === "k";
		if (!up && !matchesKey(data, Key.down) && data !== "j") return false;
		this.step(up ? -1 : 1, host);
		return true;
	}

	handleMouse(event: TuiMouseEvent, host: PageHost): boolean {
		if (event.type === "wheel") {
			this.step(event.wheelDelta ?? 0, host);
			return true;
		}
		const hit = listClick(event, this.state.table);
		if (hit) {
			const row = host.context().store.ordered()[hit.row];
			if (hit.released && row) host.select(row);
			return true;
		}
		// A click on a machine among the hosts opens its details under it. Like a row's, the press is claimed for its release to arrive as a click.
		if (event.button !== "left" || (event.type !== "press" && event.type !== "click")) return false;
		const spot = hostSpotAt(host.context(), event.width, event.x, event.y - this.state.hostsLine);
		if (!spot) return false;
		if (event.type === "click") host.machine(spot.host, { row: event.screenY + 1, col: event.screenX - event.x + spot.start });
		return true;
	}
}
