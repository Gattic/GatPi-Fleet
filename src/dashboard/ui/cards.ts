// The blocks that describe one session, each written once and drawn in two sizes: in a column of
// the main page's dock and across the detail page.
import { visibleWidth } from "@earendil-works/pi-tui";
import type { SessionRow } from "../../manager/model/store.ts";
import { safeLine } from "../../manager/text.ts";
import type { PlanSnapshot, ToolRun } from "../../protocol/index.ts";
import { gauge, hbar, sparkline } from "./charts.ts";
import { firstLine, fit, fitRight, fmtBytes, fmtCores, fmtCost, fmtDuration, fmtTokens } from "./format.ts";
import { Memo } from "./memo.ts";
import { focusLine, focusNodes, pathColumn, roadmapTree } from "./roadmap-tree.ts";
import { theme } from "./theme.ts";
import { backgroundItems, field, minuteSeries, type Spend, sessionUsage, type ViewContext } from "./views/shared.ts";

/** API usage of the session: tokens per minute, direct, tool and subagent spend, and the cache hit rate. */
export function usageLines(row: SessionRow, ctx: ViewContext, width: number): string[] {
	const bridge = row.bridge;
	if (!bridge) return [theme.dim("API usage unavailable without the bridge")];
	const spend = sessionUsage(row, ctx.usage);
	// Models without a price report no cost; their tokens are the only measure.
	const metric: keyof Spend = spend.total.cost > 0 ? "cost" : "tokens";
	const amount = (part: Spend) => (metric === "cost" ? `$${fmtCost(part.cost)}` : `${fmtTokens(part.tokens)} tok`);
	const max = Math.max(spend.direct[metric], spend.indirect[metric], spend.subagents[metric], 1e-9);
	const barWidth = Math.max(4, width - 30);
	const tokensPerMinute = minuteSeries(row, 60, ctx.now);
	const direct = bridge.usage.direct;
	const prompt = direct.input + direct.cacheRead + direct.cacheWrite;
	const cacheHit = prompt > 0 ? direct.cacheRead / prompt : 0;
	const label = (text: string) => theme.muted(text.padEnd(10));
	const bar = (name: string, part: Spend, paint: typeof theme.direct) => `${label(name)}${hbar(part[metric], max, barWidth, paint)} ${theme.text(amount(part))}`;
	return [
		`${theme.muted("API tokens/min · 60m")}   ${theme.dim(`${fmtTokens(spend.total.tokens)} total`)}`,
		sparkline(tokensPerMinute, Math.max(4, width), undefined, theme.indirect),
		bar("direct", spend.direct, theme.direct),
		bar("tools", spend.indirect, theme.indirect),
		bar("subagents", spend.subagents, theme.indirect),
		// Narrower than the bars, so the total fits after it.
		`${label("cache hit")}${gauge(cacheHit, Math.max(4, barWidth - 10), theme.working)} ${theme.text(`${Math.round(cacheHit * 100)}%`)}   ${theme.dim("total")} ${theme.bold(theme.text(amount(spend.total)))}`,
	];
}

/** The processes that use the most CPU and memory for the session, at most `limit` of them. */
export function consumerLines(row: SessionRow, width: number, limit = 5): string[] {
	const lines = [`${fit(theme.muted("TOP CONSUMERS"), width - 14)}${theme.dim(fitRight("cpu", 6))}${theme.dim(fitRight("mem", 8))}`];
	const consumers = row.resources?.consumers ?? [];
	if (!consumers.length) lines.push(theme.dim("no live processes"));
	for (const consumer of consumers.slice(0, limit)) {
		const glyph = consumer.kind === "self" ? theme.direct("▓") : theme.indirect("▒");
		lines.push(`${fit(`${glyph} ${theme.text(consumer.label)}`, width - 14)}${theme.text(fitRight(fmtCores(consumer.cpu), 6))}${theme.text(fitRight(fmtBytes(consumer.rss), 8))}`);
	}
	const resources = row.resources;
	if (resources && (resources.directGpuMem || resources.indirectGpuMem)) lines.push(theme.dim(`gpu mem  pi ${fmtBytes(resources.directGpuMem)} · indirect ${fmtBytes(resources.indirectGpuMem)}`));
	return lines;
}

/** The consumers with the session's running jobs and subagents under them. */
export function consumersCard(row: SessionRow, now: number, width: number, limit: number): string[] {
	const work = backgroundItems(row, now);
	return [...consumerLines(row, width, limit), ...(work.length ? [fit(work.join(theme.faint(" · ")), width)] : [])];
}

/** 30 minutes of 2-second samples. */
const TREND_SAMPLES = 900;

function trendLine(label: string, direct: number[], indirect: number[], width: number, format: (value: number) => string): string {
	const values = direct.map((value, index) => (Number.isNaN(value) ? 0 : value) + (Number.isNaN(indirect[index]) ? 0 : indirect[index]));
	const tail = `${theme.text(fitRight(values.length ? format(values.at(-1)!) : "—", 5))}  ${theme.dim(`peak ${values.length ? format(Math.max(...values)) : "—"}`)}`;
	return `${theme.muted(label)} ${sparkline(values, Math.max(4, width - visibleWidth(label) - 1 - visibleWidth(tail) - 1), undefined, theme.indirect)} ${tail}`;
}

/** CPU and memory over the last 30 minutes as one row each: a trend, the value now and the peak. */
export function resourceTrends(row: SessionRow, width: number): string[] {
	return [
		trendLine("CPU 30m", row.cpuDirect.last(TREND_SAMPLES), row.cpuIndirect.last(TREND_SAMPLES), width, fmtCores),
		trendLine("MEM 30m", row.memDirect.last(TREND_SAMPLES), row.memIndirect.last(TREND_SAMPLES), width, fmtBytes),
	];
}

const roadmapCards = new Memo<PlanSnapshot, string[]>();

/** The roadmap around the current item, in at most `rows` lines with their title. */
export function roadmapCard(plan: PlanSnapshot, width: number, rows: number): string[] {
	const tree = roadmapTree(plan);
	if (!tree.nodes.length || rows < 2) return [];
	return roadmapCards.get(plan, `${width} ${rows}`, () => {
		const nodes = focusNodes(tree, rows - 1);
		const pathWidth = pathColumn(nodes);
		const title = `${theme.muted("ROADMAP")} ${theme.text(`${plan.complete}/${plan.total}`)}${plan.blocked ? theme.error(` · ⚠ ${plan.blocked} blocked`) : ""}`;
		return [fit(title, width), ...nodes.map((node) => focusLine(tree, node, width, pathWidth))];
	});
}

const TOOL_TIME_WIDTH = 6;

/** The width of the name column for `runs`. */
export function toolNameWidth(runs: readonly ToolRun[]): number {
	return Math.min(16, Math.max(4, ...runs.map((run) => visibleWidth(run.name))));
}

/** A run's name and argument summary at a width: cut once, not on every frame. */
const toolCells = new Memo<ToolRun, string>();

/** One tool run: status, name, argument summary, and how long it ran when that is worth a second. */
export function toolRow(run: ToolRun, ctx: ViewContext, width: number, nameWidth: number): string {
	const glyph = run.endedAt === undefined ? theme.working(ctx.spinner) : run.isError ? theme.error("✖") : theme.working("✔");
	const elapsed = (run.endedAt ?? ctx.now) - run.startedAt;
	const time = run.endedAt === undefined || elapsed >= 1000 ? fmtDuration(elapsed) : "";
	const detailWidth = Math.max(1, width - 2 - nameWidth - 1 - TOOL_TIME_WIDTH - 1);
	const cells = toolCells.get(run, `${nameWidth} ${detailWidth}`, () => `${fit(theme.text(run.name), nameWidth)} ${fit(theme.muted(safeLine(run.detail)), detailWidth)}`);
	return `${glyph} ${cells} ${theme.dim(fitRight(time, TOOL_TIME_WIDTH))}`;
}

/** The session's tool runs, newest first. */
export function newestRuns(row: SessionRow): ToolRun[] {
	return [...(row.bridge?.tools ?? [])].reverse();
}

/** The latest tool runs, newest first, in at most `rows` lines with their title. */
export function activityCard(row: SessionRow, ctx: ViewContext, width: number, rows: number): string[] {
	const runs = newestRuns(row).slice(0, Math.max(0, rows - 1));
	if (!runs.length) return [];
	const nameWidth = toolNameWidth(runs);
	return [theme.muted("ACTIVITY"), ...runs.map((run) => toolRow(run, ctx, width, nameWidth))];
}

/** A Markdown line as plain words: enough for a one-line preview. */
function plain(line: string): string {
	return line.replace(/^#+\s*/, "").replace(/\*\*|__|`/g, "");
}

/** The latest reply in one line: how it starts and how much more there is. `s` reads the whole of it. */
export function replyLine(row: SessionRow, width: number): string {
	const said = row.bridge?.lastSaid;
	if (!said) return fit(`${field("SAID")}${theme.dim("—")}`, width);
	const more = said.trim().split("\n").filter((line) => line.trim()).length - 1;
	const tail = more > 0 ? theme.dim(`  · ${more} more line${more === 1 ? "" : "s"} · s reads it`) : "";
	return `${fit(`${field("SAID")}${theme.text(plain(safeLine(firstLine(said))))}`, width - visibleWidth(tail))}${tail}`;
}
