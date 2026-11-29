// The context page: every session's measured context in a list, the cumulative composition beside
// it, and below them a deeper look at the session under the cursor.
import { Key, matchesKey, sliceByColumn, type TuiMouseEvent, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { contextRows as contextRowsOf, CONTEXT_SCOPES, contextTrend, cumulativeContext, partsTotal as sumParts, type ContextScope, type ContextSessionRow, type CumulativeContext } from "../../../manager/context/report.ts";
import { safeLine } from "../../../manager/text.ts";
import { CONTEXT_DETAIL_OTHER, type ContextBreakdown, type ContextDetail } from "../../../protocol/index.ts";
import { hbar, sparkline, stackedArea, stackedBar, stretch } from "../charts.ts";
import { ELLIPSIS, fit, fitRight, fmtTokens } from "../format.ts";
import { columns, columnWidths } from "../layout.ts";
import { Cursor, listClick } from "../list.ts";
import type { Page, PageHost } from "../page.ts";
import { theme } from "../theme.ts";
import { CONTEXT_PARTS, contextBarMarked, residual, trendText } from "./context-parts.ts";
import { background, chips, FIELD_WIDTH, rule, titleBar, type ViewContext } from "./shared.ts";

export { CONTEXT_SCOPES, type ContextScope } from "../../../manager/context/report.ts";

const INDENT = " ".repeat(FIELD_WIDTH);
/** Rows the look at one session needs to be worth drawing. */
const DEEP_MIN_ROWS = 7;
/** Rows the list leaves it when the page has them: its rule, the composition table and a few rows of history. */
const DEEP_COMFORT_ROWS = 16;
/** Rows its history chart takes at most. */
const DEEP_ROWS = 16;
/** From this width the closer look has two columns. */
const DEEP_SPLIT_WIDTH = 96;

export interface ContextState {
	scope: ContextScope;
	cursor: Cursor;
}

export function contextState(): ContextState {
	return { scope: "open", cursor: new Cursor() };
}

/** Every session in scope: open rows from the store, ended rows from the usage index (fill only). */
export function contextRows(ctx: ViewContext, scope: ContextScope): ContextSessionRow[] {
	return contextRowsOf({ store: ctx.store, usage: ctx.usage, windows: ctx.windows, hostOrder: [...ctx.remotes.keys()], now: ctx.now }, scope);
}

function scopeLabel(scope: ContextScope, rows: readonly ContextSessionRow[]): string {
	const live = rows.filter((row) => row.live && !row.unbridged).length;
	const ended = rows.filter((row) => !row.live).length;
	if (scope === "open") return `open ${live}`;
	if (scope === "today") return `open ${live} + ended today ${ended}`;
	return `retained 30 days · ${live} open + ${ended} ended`;
}

function hostName(ctx: ViewContext, host: string | undefined): string {
	if (host === undefined) return theme.text("this machine");
	const name = truncateToWidth(host, 15, ELLIPSIS);
	const remote = ctx.remotes.get(host);
	if (!remote) return theme.muted(name);
	switch (remote.status.kind) {
		case "online": return `${theme.text(name)}${ctx.usage.hostScanned(host) ? "" : theme.waiting(" …")}`;
		case "offline": return `${theme.muted(name)}${theme.error(" ✖")}`;
		case "connecting": return `${theme.muted(name)}${theme.dim(" …")}`;
	}
}

function percentOf(value: number, total: number): number | null {
	return total > 0 ? Math.round((value / total) * 100) : null;
}

function signed(value: number): string {
	return `${value < 0 ? "−" : "+"}${fmtTokens(Math.abs(value))}`;
}

/** A column of the session list after the name; the optional ones show while the name keeps its room. */
interface ListColumn {
	title: string;
	width: number;
	optional?: boolean;
	cell: (row: ContextSessionRow) => string;
}

const HISTORY_WIDTH = 10;
/** A session's label and its mark (`· no breakdown`) keep this much before a column is given up. */
const NAME_MIN = 24;

function fillPaint(percent: number | null) {
	return percent !== null && percent > 100 ? theme.error : percent !== null && percent >= 80 ? theme.waiting : theme.text;
}

function listColumns(width: number): ListColumn[] {
	const barWidth = Math.max(6, Math.min(14, Math.floor(width * 0.12)));
	const dash = theme.dim("—");
	const all: ListColumn[] = [
		{ title: "CTX", width: barWidth, cell: (row) => (row.breakdown ? contextBarMarked(row.breakdown, row.window ?? 0, barWidth) : theme.faint("░".repeat(barWidth))) },
		{ title: "TOKENS", width: 6, cell: (row) => fitRight(row.tokens === null ? dash : theme.text(fmtTokens(row.tokens)), 6) },
		{ title: "WINDOW", width: 6, optional: true, cell: (row) => fitRight(row.window === null ? dash : theme.dim(fmtTokens(row.window)), 6) },
		{ title: "FILL", width: 4, cell: (row) => fitRight(fillPaint(row.percent)(row.percent === null ? "—" : `${Math.round(row.percent)}%`), 4) },
		{ title: "HEADROOM", width: 8, cell: (row) => fitRight(row.compactAt === null || row.tokens === null ? dash : row.compactAt >= row.tokens ? theme.muted(fmtTokens(row.compactAt - row.tokens)) : theme.error("over"), 8) },
		{ title: "REQUESTS", width: HISTORY_WIDTH, optional: true, cell: (row) => (row.breakdown?.history.length ? sparkline(row.breakdown.history, HISTORY_WIDTH, undefined, theme.direct) : " ".repeat(HISTORY_WIDTH)) },
		{ title: "+/REQ", width: 6, optional: true, cell: (row) => {
			const growth = row.breakdown ? contextTrend(row.breakdown, row.tokens).growth : null;
			return fitRight(growth === null ? dash : theme.muted(signed(growth)), 6);
		} },
		{ title: "LEFT", width: 5, optional: true, cell: (row) => {
			const left = row.breakdown ? contextTrend(row.breakdown, row.tokens).requestsLeft : null;
			return fitRight(left === null ? dash : (left <= 5 ? theme.waiting : theme.muted)(`~${left}`), 5);
		} },
	];
	let shown = all;
	const used = (list: readonly ListColumn[]) => list.reduce((sum, column) => sum + column.width + 1, 0);
	// The projections go first, then the history, then the window.
	for (const title of ["LEFT", "+/REQ", "REQUESTS", "WINDOW"]) {
		if (width - 2 - used(shown) >= NAME_MIN) break;
		shown = shown.filter((column) => column.title !== title);
	}
	return shown;
}

/** The session list with its cursor. `line` is the screen line of its header. */
function sessionList(rows: readonly ContextSessionRow[], width: number, visible: number, cursor: Cursor, line: number): string[] {
	const shown = listColumns(width);
	const nameWidth = Math.max(8, width - 2 - shown.reduce((sum, column) => sum + column.width + 1, 0));
	const window = cursor.view(rows.length, visible, line + 1);
	const position = rows.length > visible ? theme.dim(` ${window.start + 1}-${window.end}/${rows.length}`) : "";
	const lines = [fit(`  ${fit(`${theme.muted("BY SESSION")}${position}`, nameWidth)} ${shown.map((column) => (column.title === "CTX" || column.title === "REQUESTS" ? fit(theme.dim(column.title), column.width) : fitRight(theme.dim(column.title), column.width))).join(" ")}`, width)];
	if (!rows.length) lines.push(fit(`  ${theme.dim("no sessions")}`, width));
	for (let index = window.start; index < window.end; index++) {
		const row = rows[index];
		const mark = row.unbridged
			? theme.waiting(" · no bridge")
			: row.tokens === null
				? theme.dim(" · unknown")
				: row.breakdown ? "" : theme.dim(row.live ? " · no breakdown" : " · ended");
		const label = `${truncateToWidth(row.label, Math.max(8, nameWidth - visibleWidth(mark)), ELLIPSIS)}${mark}`;
		const selected = index === cursor.index;
		const text = `${selected ? theme.accent("▌") : " "} ${fit(selected ? theme.bold(theme.text(label)) : label, nameWidth)} ${shown.map((column) => column.cell(row)).join(" ")}`;
		lines.push(selected ? background(text, width, theme.selected) : fit(text, width));
	}
	return lines;
}

function cumulativeColumn(ctx: ViewContext, scope: ContextScope, total: CumulativeContext, width: number): string[] {
	const partsTotal = sumParts(total.parts);
	const lines = [fit(`${theme.muted("CUMULATIVE")} ${theme.dim(scope === "open" ? "(open sessions)" : scope === "today" ? "(open + ended today)" : "(retained 30 days)")}`, width)];
	for (const part of CONTEXT_PARTS) {
		const value = total.parts[part.key];
		if (value <= 0) continue;
		const percent = percentOf(value, partsTotal);
		lines.push(`${fit(theme.muted(part.label), 13)} ${hbar(partsTotal > 0 ? value / partsTotal : 0, 1, 10, part.paint)} ${fitRight(theme.text(`${percent ?? 0}%`), 4)} ${fitRight(theme.dim(fmtTokens(value)), 7)}`);
	}
	if (partsTotal <= 0) lines.push(fit(theme.dim("no live breakdowns in scope"), width));
	const residualPercent = total.unattributed === null ? null : percentOf(total.unattributed, total.compositionTokens);
	lines.push(fit(`${fit(theme.muted("unattributed"), 13)} ${total.unattributed === null ? theme.dim("—") : `${theme.text(signed(total.unattributed))}${residualPercent === null ? "" : theme.dim(` (${residualPercent}%)`)}`}`, width));
	const fillPercent = total.fillWindows > 0 ? Math.round((total.fillTokens / total.fillWindows) * 100) : null;
	lines.push(fit(`Σ ${fmtTokens(total.compositionTokens)} measured${fillPercent === null ? "" : theme.dim(` · weighted mean fill ${fillPercent}%`)}`, width));
	if (total.fillWindows > 0) lines.push(fit(theme.dim(`  across ${fmtTokens(total.fillWindows)} window tokens`), width));
	lines.push(fit(`${theme.text(String(total.near))} ≥ 80% · ${theme.text(String(total.unknown))} unknown · ${theme.text(String(total.unbridged))} unbridged`, width));
	if (scope !== "open") lines.push(fit(`ended (fill only) ${fmtTokens(total.endedTokens)} over ${total.endedSessions}`, width));
	if (total.imageBlocks > 0) {
		const percent = percentOf(total.imageTokens, partsTotal);
		lines.push(fit(`${total.imageBlocks} image block${total.imageBlocks === 1 ? "" : "s"}${percent === null ? "" : ` (${percent}%)`} inside the categories`, width));
	}
	const shareRows = (title: string, entries: readonly { name: string; tokens: number; note?: string }[]) => {
		if (!entries.length) return;
		const most = Math.max(...entries.map((entry) => entry.tokens));
		lines.push(theme.muted(title));
		for (const entry of entries) lines.push(fit(`${fit(entry.name, 17)} ${hbar(entry.tokens, most, Math.max(4, width - 31))} ${fitRight(theme.text(fmtTokens(entry.tokens)), 6)}${entry.note ? theme.dim(` ${entry.note}`) : ""}`, width));
	};
	shareRows("BY HOST", total.hosts.map(({ host, tokens }) => ({ name: hostName(ctx, host), tokens })));
	shareRows("BY MODEL", total.models.slice(0, 4).map(({ model, tokens, sessions }) => ({ name: theme.text(model), tokens, note: `(${sessions})` })));
	return lines;
}

function narrowSummary(scope: ContextScope, total: CumulativeContext): string[] {
	const partsTotal = sumParts(total.parts);
	const top = CONTEXT_PARTS
		.map((part) => ({ part, value: total.parts[part.key] }))
		.filter(({ value }) => value > 0)
		.sort((a, b) => b.value - a.value)
		.slice(0, 3)
		.map(({ part, value }) => `${part.label} ${percentOf(value, partsTotal) ?? 0}%`);
	const fillPercent = total.fillWindows > 0 ? Math.round((total.fillTokens / total.fillWindows) * 100) : null;
	const residualPercent = total.unattributed === null ? null : percentOf(total.unattributed, total.compositionTokens);
	return [
		`Σ ${fmtTokens(total.compositionTokens)} measured${fillPercent === null ? "" : ` · fill ${fillPercent}%`} · ${total.near} ≥ 80% · ${total.unknown} unknown · ${total.unbridged} unbridged`,
		`est. ${top.length ? top.join(" · ") : "no live breakdowns"}`,
		`unattributed ${total.unattributed === null ? "—" : `${signed(total.unattributed)}${residualPercent === null ? "" : ` (${residualPercent}%)`}`}${total.imageBlocks ? ` · ${total.imageBlocks} images` : ""}${scope === "open" ? "" : ` · ended ${fmtTokens(total.endedTokens)}`}`,
	];
}

/** Categories whose items the bridge counts. */
const ITEM_COUNTS: Partial<Record<(typeof CONTEXT_PARTS)[number]["key"], keyof ContextBreakdown["counts"]>> = { user: "user", assistant: "assistant", toolResults: "toolResults", injected: "injected" };

/** One session's parts as a table: tokens, share of the parts, share of the window, and items with their mean size where they are counted. */
function compositionTable(breakdown: ContextBreakdown, window: number | null, width: number): string[] {
	const total = sumParts(breakdown.parts);
	const most = Math.max(1, ...CONTEXT_PARTS.map((part) => breakdown.parts[part.key]));
	const withWindow = width >= 50 && window !== null && window > 0;
	const withItems = width >= 64;
	const barWidth = Math.max(4, Math.min(16, width - 13 - 1 - 8 - 7 - (withWindow ? 8 : 0) - (withItems ? 13 : 0) - 1));
	const cells = (label: string, bar: string, tokens: string, parts: string, ofWindow: string, items: string, mean: string) =>
		fit(`${fit(label, 13)} ${bar} ${fitRight(tokens, 7)} ${fitRight(parts, 6)}${withWindow ? ` ${fitRight(ofWindow, 7)}` : ""}${withItems ? ` ${fitRight(items, 6)} ${fitRight(mean, 6)}` : ""}`, width);
	const header = cells("", " ".repeat(barWidth), theme.dim("tokens"), theme.dim("parts"), theme.dim("window"), theme.dim("items"), theme.dim("mean"));
	const title = `${theme.muted("COMPOSITION")} ${theme.dim("est.")}`;
	const lines = [`${title}${sliceByColumn(header, visibleWidth(title), width - visibleWidth(title))}`];
	for (const part of CONTEXT_PARTS) {
		const value = breakdown.parts[part.key];
		if (value <= 0) continue;
		const counted = ITEM_COUNTS[part.key];
		const items = counted ? breakdown.counts[counted] : 0;
		lines.push(cells(
			theme.muted(part.label),
			hbar(value, most, barWidth, part.paint),
			theme.text(fmtTokens(value)),
			theme.text(`${percentOf(value, total) ?? 0}%`),
			withWindow ? theme.dim(`${percentOf(value, window ?? 0) ?? 0}%`) : "",
			items ? theme.muted(String(items)) : "",
			items ? theme.dim(fmtTokens(value / items)) : "",
		));
	}
	if (total <= 0) lines.push(fit(theme.dim("no projected parts"), width));
	lines.push(fit(residual(breakdown), width));
	if (breakdown.counts.imageBlocks > 0) lines.push(fit(theme.dim(`${breakdown.counts.imageBlocks} image block${breakdown.counts.imageBlocks === 1 ? "" : "s"} (${fmtTokens(breakdown.imageTokens)}) inside the categories`), width));
	return lines;
}

const AXIS_WIDTH = 7;

/** The context size of the latest requests; a compaction shows as a drop. Scaled to the compaction threshold while the context is under it. */
function historyChart(breakdown: ContextBreakdown, width: number, rows: number): string[] {
	const history = breakdown.history;
	const title = theme.muted(`CONTEXT, LAST ${history.length} REQUEST${history.length === 1 ? "" : "S"}`);
	if (history.length < 2 || rows < 3) return [fit(`${title}${history.length < 2 ? theme.dim("   not enough requests yet") : ""}`, width)];
	const peak = Math.max(...history);
	const toThreshold = breakdown.compactAt !== null && breakdown.compactAt >= peak;
	const scale = toThreshold ? breakdown.compactAt! : peak;
	const chartWidth = Math.max(4, width - AXIS_WIDTH - 1);
	const series = stretch(history, chartWidth);
	const lines = [fit(`${title}${toThreshold ? theme.dim("   top = compaction") : ""}`, width)];
	const chartRows = rows - 1;
	stackedArea(series, series.map(() => 0), chartWidth, chartRows, scale).forEach((line, index) => {
		const label = index === 0 ? fmtTokens(scale) : index === chartRows - 1 ? "0" : "";
		lines.push(`${theme.dim(fitRight(label, AXIS_WIDTH))}${theme.faint(label ? "┤" : "│")}${line}`);
	});
	return lines;
}

const PART_LABEL: Record<string, string> = Object.fromEntries(CONTEXT_PARTS.map((part) => [part.key, part.label]));

function turnsAgo(turns: number): string {
	return turns <= 0 ? "this turn" : `${turns} turn${turns === 1 ? "" : "s"} ago`;
}

/** The bridge's second level: tool results by tool, tool schemas by size, the assistant's and the injected shares, the largest items and how recent the context is. */
function detailPanels(detail: ContextDetail, width: number): string[] {
	// Tool and extension names are the session's words: sanitized like any other text of its.
	const named = (name: string) => (name === CONTEXT_DETAIL_OTHER ? theme.dim(name) : theme.text(safeLine(name)));
	const results: string[] = [fit(`${fit(`${theme.muted("TOOL RESULTS")} ${theme.dim("est. by tool")}`, 26)} ${fitRight(theme.dim("tokens"), 7)} ${fitRight(theme.dim("n"), 4)} ${fitRight(theme.dim("mean"), 6)}`, 46)];
	const mostResults = Math.max(1, ...detail.toolResults.map((entry) => entry.tokens));
	for (const entry of detail.toolResults) results.push(`${fit(named(entry.tool), 15)} ${hbar(entry.tokens, mostResults, 10, theme.indirect)} ${fitRight(theme.text(fmtTokens(entry.tokens)), 7)} ${fitRight(theme.muted(String(entry.count)), 4)} ${fitRight(theme.dim(fmtTokens(entry.count ? entry.tokens / entry.count : 0)), 6)}`);
	if (!detail.toolResults.length) results.push(theme.dim("no tool results in the context"));
	const schemas: string[] = [`${fit(`${theme.muted("TOOL SCHEMAS")} ${theme.dim(`est. · ${detail.activeTools} active`)}`, 30)} ${fitRight(theme.dim("tokens"), 7)}`];
	const mostSchemas = Math.max(1, ...detail.toolSchemas.map((entry) => entry.tokens));
	for (const entry of detail.toolSchemas) schemas.push(`${fit(named(entry.tool), 21)} ${hbar(entry.tokens, mostSchemas, 8, theme.accent)} ${fitRight(theme.text(fmtTokens(entry.tokens)), 7)}`);
	if (!detail.toolSchemas.length) schemas.push(theme.dim("no tools declared"));
	const lines = width >= 46 + 3 + 38 ? columns([{ lines: results, width: 46 }, { lines: schemas, width: width - 49 }]) : [...results.map((line) => fit(line, width)), ...schemas.map((line) => fit(line, width))];

	const label = (text: string) => theme.muted(fit(text, 10));
	const assistant = detail.assistant;
	lines.push(fit(`${label("ASSISTANT")} ${theme.dim("text")} ${theme.text(fmtTokens(assistant.text))} ${theme.dim("· thinking")} ${theme.text(fmtTokens(assistant.thinking))} ${theme.dim("· tool calls")} ${theme.text(fmtTokens(assistant.toolCalls))}`, width));
	if (detail.injected.length) lines.push(fit(`${label("INJECTED")} ${detail.injected.map((entry) => `${named(entry.source)} ${theme.text(fmtTokens(entry.tokens))} ${theme.dim(`(${entry.count})`)}`).join(theme.dim(" · "))}`, width));
	detail.largest.forEach((item, index) => {
		const what = item.part === "toolResults" && item.tool ? `tool result ${safeLine(item.tool)}` : PART_LABEL[item.part] ?? item.part;
		lines.push(fit(`${label(index === 0 ? "LARGEST" : "")} ${theme.text(what)} ${theme.text(fmtTokens(item.tokens))}${theme.dim(`, ${turnsAgo(item.turnsAgo)}`)}`, width));
	});
	const recency = detail.recency;
	lines.push(fit(`${label("RECENCY")} ${theme.dim("last 5 turns")} ${theme.text(fmtTokens(recency.recent))} ${theme.dim("· turns 6 to 20")} ${theme.text(fmtTokens(recency.middle))} ${theme.dim("· older")} ${theme.text(fmtTokens(recency.older))}`, width));
	return lines;
}

/** What the page can say about a row that has no composition, and why. */
function withoutBreakdown(row: ContextSessionRow): string {
	if (!row.live) return "ended: fill only. Composition is known only while a session is open.";
	if (row.unbridged) return "no bridge: nothing is measured for this session.";
	return "no breakdown: this session's bridge predates it and needs /reload.";
}

/** A closer look at one session, in `rows` lines: its rule, then composition and history, then the bridge's second level. */
function deepLines(row: ContextSessionRow, width: number, rows: number): string[] {
	const breakdown = row.breakdown;
	const fill = row.tokens === null ? "context unknown until the next response" : `${fmtTokens(row.tokens)}${row.window === null ? "" : ` / ${fmtTokens(row.window)}`}${row.percent === null ? "" : ` ${Math.round(row.percent)}%`}`;
	const compaction = !breakdown || breakdown.compactAt === null || row.tokens === null
		? ""
		: breakdown.compactAt >= row.tokens
			? `compacts at ${fmtTokens(breakdown.compactAt)}: ${fmtTokens(breakdown.compactAt - row.tokens)} headroom`
			: `over its compaction threshold by ${fmtTokens(row.tokens - breakdown.compactAt)}`;
	const title = [theme.bold(theme.text(row.label)), row.model ? theme.muted(row.model.split("/").pop() ?? row.model) : "", theme.text(fill), compaction ? theme.muted(compaction) : "", breakdown ? trendText(breakdown, row.tokens) : ""].filter(Boolean).join(theme.dim(" · "));
	const lines = [rule(width, title)];
	const body = rows - 1;
	if (!breakdown) return [...lines, fit(`${INDENT}${theme.dim(withoutBreakdown(row))}`, width)].slice(0, rows);
	const detail = breakdown.detail;
	const reload = theme.dim("by tool, by source, largest: needs /reload");
	if (width < DEEP_SPLIT_WIDTH) {
		// One column: the table, then the history in the rows the second level leaves it, then the second level.
		const table = compositionTable(breakdown, row.window, width);
		const more = detail ? detailPanels(detail, width) : [reload];
		const chartRows = Math.min(DEEP_ROWS, body - table.length - more.length);
		return [...lines, ...table, ...(chartRows >= 3 ? historyChart(breakdown, width, chartRows) : []), ...more].slice(0, rows);
	}
	const [leftWidth, rightWidth] = columnWidths(width, 2);
	const table = compositionTable(breakdown, row.window, leftWidth);
	// With the second level beside it, the history goes under the table; without, it takes the other column.
	const left = detail ? [...table, ...historyChart(breakdown, leftWidth, Math.min(DEEP_ROWS, body - table.length))] : table;
	const right = detail ? detailPanels(detail, rightWidth) : [...historyChart(breakdown, rightWidth, Math.min(DEEP_ROWS, body - 1)), reload];
	return [...lines, ...columns([{ lines: left, width: leftWidth }, { lines: right, width: rightWidth }], body)];
}

/** Where the cursor is, as something that survives the list reordering: an open session's row, or an ended one's name. */
function rowId(row: ContextSessionRow): string {
	return row.key ?? `ended:${row.host ?? ""}:${row.label}`;
}

/** `state` carries the scope and the cursor across renders. */
export function renderContext(ctx: ViewContext, width: number, height: number, state: ContextState): string[] {
	const rows = contextRows(ctx, state.scope);
	const total = cumulativeContext(rows, [...ctx.remotes.keys()]);
	const partsTotal = sumParts(total.parts);
	const barWidth = Math.max(4, Math.min(24, Math.floor(width * 0.2)));
	const legend = CONTEXT_PARTS.filter((part) => total.parts[part.key] > 0)
		.map((part) => `${theme.muted(part.label)} ${theme.text(`${percentOf(total.parts[part.key], partsTotal) ?? 0}%`)}`)
		.join(" · ");
	const fillPercent = total.fillWindows > 0 ? Math.round((total.fillTokens / total.fillWindows) * 100) : null;
	const head = `CONTEXT   ${theme.muted(scopeLabel(state.scope, rows))} · Σ ${theme.text(fmtTokens(total.compositionTokens))} measured${fillPercent === null ? "" : theme.dim(` · weighted mean fill ${fillPercent}%`)}${total.near ? theme.waiting(` · ${total.near} at 80% or more`) : ""}${total.unknown ? theme.dim(` · ${total.unknown} unknown`) : ""}`;
	const bar = `${INDENT}${stackedBar(CONTEXT_PARTS.map((part) => ({ value: total.parts[part.key], paint: part.paint })), partsTotal, barWidth)} ${legend}`;
	const lines = [titleBar(ctx, width, "context"), fit(head, width), fit(bar, width), rule(width, chips(CONTEXT_SCOPES, state.scope))];
	const available = Math.max(1, height - 1 - lines.length);
	const current = rows[Math.min(state.cursor.index, rows.length - 1)];

	if (width < 100) {
		// The list, the parts of the session under the cursor, and the cumulative summary in three lines.
		const summary = narrowSummary(state.scope, total);
		const deep = current?.breakdown && available >= 16 ? Math.min(9, available - 9) : 0;
		const visible = Math.max(1, available - 1 - (deep ? deep : 0) - 1 - summary.length);
		lines.push(...sessionList(rows, width, visible, state.cursor, lines.length));
		if (deep && current) lines.push(...deepLines(current, width, deep));
		lines.push(rule(width), ...summary.map((line) => fit(line, width)));
	} else {
		// The cumulative column runs the height of the page; the list and the closer look share the other one.
		const rightWidth = Math.max(40, Math.min(56, Math.floor(width * 0.3)));
		const leftWidth = width - 3 - rightWidth;
		const cumulative = cumulativeColumn(ctx, state.scope, total, rightWidth);
		const listRows = 1 + Math.max(1, rows.length);
		const deepFits = current !== undefined && available - Math.min(listRows, 4) > DEEP_MIN_ROWS;
		// The list has the rows it needs while that leaves the closer look its chart; beyond that it scrolls.
		const top = deepFits ? Math.min(listRows, Math.max(4, available - DEEP_COMFORT_ROWS)) : available;
		const list = sessionList(rows, leftWidth, Math.max(1, top - 1), state.cursor, lines.length);
		const left = deepFits && current ? [...list, ...deepLines(current, leftWidth, available - list.length)] : list;
		lines.push(...columns([{ lines: left, width: leftWidth }, { lines: cumulative, width: rightWidth }], available));
	}
	return lines.slice(0, Math.max(0, height - 1));
}

export class ContextPage implements Page {
	readonly name = "context";
	readonly keys = [["Esc", "back"], ["f", "scope"], ["↑↓", "session"], ["PgUp/PgDn", "page"], ["⏎", "detail"], ["Z", "compact"], ["p", "prompt"], ["?", "help"]] as const;
	readonly sessionCommands = true;
	readonly state = contextState();
	/** The row under the cursor and the selection last seen, to follow each other. */
	private at?: string;
	private selectedKey?: string;

	render(ctx: ViewContext, width: number, height: number): string[] {
		const rows = contextRows(ctx, this.state.scope);
		// A session picked elsewhere (a digit, Tab, another page) brings the cursor to its row.
		if (ctx.selected?.key !== this.selectedKey) {
			this.selectedKey = ctx.selected?.key;
			this.at = this.selectedKey ?? this.at;
		}
		const index = rows.findIndex((row) => rowId(row) === this.at);
		if (index >= 0) this.state.cursor.to(index);
		return renderContext(ctx, width, height, this.state);
	}

	/** The cursor is on `index`: an open session there becomes the selected one. */
	private place(index: number, host: PageHost): void {
		const ctx = host.context();
		const rows = contextRows(ctx, this.state.scope);
		const row = rows[Math.max(0, Math.min(rows.length - 1, index))];
		if (!row) return;
		this.state.cursor.to(rows.indexOf(row));
		this.at = rowId(row);
		const session = row.key === undefined ? undefined : ctx.store.rows.get(row.key);
		if (session) {
			this.selectedKey = session.key;
			host.select(session);
		}
	}

	handleInput(data: string, host: PageHost): boolean {
		const state = this.state;
		const up = matchesKey(data, Key.up) || data === "k";
		if (up || matchesKey(data, Key.down) || data === "j") this.place(state.cursor.index + (up ? -1 : 1), host);
		else if (matchesKey(data, Key.pageUp) || matchesKey(data, Key.pageDown)) this.place(state.cursor.index + (matchesKey(data, Key.pageUp) ? -1 : 1) * state.cursor.stride, host);
		else if (data === "f") {
			state.scope = CONTEXT_SCOPES[(CONTEXT_SCOPES.indexOf(state.scope) + 1) % CONTEXT_SCOPES.length];
		} else if (matchesKey(data, Key.enter)) {
			const row = contextRows(host.context(), state.scope)[state.cursor.index];
			if (row && row.key === undefined) host.notify("An ended session has no detail: its context is known as fill only", true);
			else host.open("detail");
		} else return false;
		return true;
	}

	handleMouse(event: TuiMouseEvent, host: PageHost): boolean {
		if (event.type === "wheel") {
			this.place(this.state.cursor.index + (event.wheelDelta ?? 0), host);
			return true;
		}
		const hit = listClick(event, this.state.cursor);
		if (!hit) return false;
		if (hit.released) this.place(hit.row, host);
		return true;
	}
}
