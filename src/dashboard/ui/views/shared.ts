import { visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { GpuMonitor } from "../../../manager/collectors/gpu.ts";
import type { MachineInfo } from "../../../manager/collectors/machine.ts";
import type { ContextWindows } from "../../../manager/context/windows.ts";
import type { WorkMonitor } from "../../../manager/jobs/monitor.ts";
import type { MemoryMonitor } from "../../../manager/memory/monitor.ts";
import type { QuotaMonitor } from "../../../manager/collectors/quota.ts";
import type { RemoteHost } from "../../../manager/remote/host.ts";
import { PROTOCOL_VERSION } from "../../../protocol/index.ts";
import { rowLabel, type SessionRow, type Store } from "../../../manager/model/store.ts";
import { safeText } from "../../../manager/text.ts";
import { startOfToday } from "../../../manager/usage/report.ts";
import type { UsageIndex } from "../../../manager/usage/usage-index.ts";
import { planBar } from "../charts.ts";
import { fit, fitRight, fmtCost, fmtDuration, fmtTokens, oneLine } from "../format.ts";
import { type Paint, theme } from "../theme.ts";

export interface ViewContext {
	store: Store;
	/** Remote hosts by hosts.json name. */
	remotes: ReadonlyMap<string, RemoteHost>;
	usage: UsageIndex;
	/** Context windows of sessions without a bridge; null until the read-only catalog loads. */
	windows: ContextWindows;
	quota: QuotaMonitor;
	gpu: GpuMonitor;
	/** Records of the sessions' background work, polled while the jobs page is open. */
	work: WorkMonitor;
	/** The memories of the selected session's project, polled while the memories page is open. */
	memories: MemoryMonitor;
	/** This machine's short name, for its cell among the hosts. */
	localName: string;
	/** What this machine is, for its details among the hosts. */
	localMachine: MachineInfo;
	now: number;
	/** Current spinner frame for working sessions. */
	spinner: string;
	selected?: SessionRow;
}

export const SPINNER = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";
/** Memory bars and charts never scale below this, so small sessions do not look full. */
export const MIN_MEM_SCALE = 4 * 1024 ** 3;
/** CPU charts never scale below one core. */
export const MIN_CPU_SCALE = 1;

export type ViewName = "overview" | "detail" | "jobs" | "usage" | "context" | "roadmap" | "swarm" | "memories";

/** The pages in tab order, each with its label and the key that opens it. */
export const TABS: readonly (readonly [view: ViewName, label: string, key: string])[] = [
	["overview", "sessions", ""],
	["detail", "detail", "⏎"],
	["jobs", "jobs", "J"],
	["usage", "usage", "u"],
	["context", "context", "K"],
	["roadmap", "roadmap", "o"],
	["swarm", "swarm", "w"],
	["memories", "memories", "y"],
];

/** Pad a styled line to `width` and paint a background across it. */
export function background(line: string, width: number, paint: Paint): string {
	return paint(fit(line, width));
}

/** API usage as pi's API-equivalent cost and as tokens (the only measure for models without a price). */
export interface Spend {
	cost: number;
	tokens: number;
}

export interface SessionUsage {
	direct: Spend;
	/** Nested LLM work done by tools. */
	indirect: Spend;
	subagents: Spend;
	total: Spend;
}

export function sessionUsage(row: SessionRow, usage: UsageIndex): SessionUsage {
	const bridge = row.bridge;
	const direct = { cost: bridge?.usage.direct.cost ?? 0, tokens: bridge?.usage.direct.tokens ?? 0 };
	const indirect = { cost: bridge?.usage.indirect.cost ?? 0, tokens: bridge?.usage.indirect.tokens ?? 0 };
	const sub = bridge ? usage.subagentUsage(row.host, bridge.sessionId) : undefined;
	const subagents = { cost: sub?.cost ?? 0, tokens: sub?.tokens ?? 0 };
	return { direct, indirect, subagents, total: { cost: direct.cost + indirect.cost + subagents.cost, tokens: direct.tokens + indirect.tokens + subagents.tokens } };
}

/** Columns taken by a row label such as PLAN or SAID, including its margins. */
export const FIELD_WIDTH = 8;

/** A dim row label; the content after it starts at column FIELD_WIDTH. */
export function field(label: string): string {
	return ` ${theme.dim(fit(label, FIELD_WIDTH - 2))} `;
}

/** Live background jobs and subagents across sessions. */
function runningWork(rows: readonly SessionRow[]): number {
	let count = 0;
	for (const row of rows) if (row.exitedAt === undefined) count += row.resources?.background.length ?? 0;
	return count;
}

interface TabBar {
	text: string;
	/** Columns of each tab, for the mouse. */
	spans: { view: ViewName; start: number; end: number }[];
}

/** `tight` sets the tabs one space apart instead of two. */
function tabBar(view: ViewName, keys: boolean, brand: boolean, tight: boolean): TabBar {
	let text = brand ? ` ${theme.bold(theme.indirect("pi-dash"))}  ` : " ";
	const spans: TabBar["spans"] = [];
	for (const [name, label, key] of TABS) {
		const hint = keys && key ? ` ${key}` : "";
		const start = visibleWidth(text);
		text += name === view ? theme.chip(theme.bold(theme.text(` ${label}${hint} `))) : `${theme.dim(` ${label}`)}${theme.muted(hint)}${tight ? "" : " "}`;
		spans.push({ view: name, start, end: visibleWidth(text) });
	}
	return { text, spans };
}

/**
 * The right of the title bar: sessions by state, running background work, today's spend and the clock.
 * `level` 0 spells everything out, 1 keeps the figures without their words, 2 drops the spend, 3 the work too.
 */
function titleStatus(ctx: ViewContext, level: number): string {
	const rows = ctx.store.ordered();
	const working = rows.filter((row) => row.status.kind === "working" || row.status.kind === "rate-limited" || row.status.kind === "stalled").length;
	const waiting = rows.filter((row) => row.status.kind === "needs-you").length;
	const errors = rows.filter((row) => row.status.kind === "error").length;
	const work = level < 3 ? runningWork(rows) : 0;
	const long = level === 0;
	const today = ctx.usage.total(startOfToday(ctx.now));
	const spend = level >= 2 ? "" : ctx.usage.scanned || ctx.usage.files.size ? `${theme.text(`$${fmtCost(today.cost)}`)}${long ? theme.muted(" today") : ""}` : long ? theme.dim("today …") : "";
	const parts = [
		working ? theme.working(`${ctx.spinner} ${working}${long ? " working" : ""}`) : "",
		waiting ? theme.waiting(`◆ ${waiting}${long ? " needs you" : ""}`) : "",
		errors ? theme.error(`✖ ${errors}${long ? " error" : ""}`) : "",
		work ? theme.indirect(`⚙ ${work}${long ? (work === 1 ? " job" : " jobs") : ""}`) : "",
		spend,
		theme.muted(new Date(ctx.now).toTimeString().slice(0, 5)),
	].filter(Boolean);
	// A narrow bar gives up the gaps between figures before it gives up the clock.
	return `${parts.join(long ? "   " : level >= 2 ? " " : "  ")} `;
}

/** Tab keys go first when the bar is too narrow, then the words, the name, the space between the tabs, the spend and the work count. */
const TITLE_STEPS: readonly (readonly [keys: boolean, level: number, brand: boolean, tight: boolean])[] = [[true, 0, true, false], [true, 1, true, false], [false, 1, true, false], [false, 1, false, false], [false, 1, false, true], [false, 2, false, true], [false, 3, false, true]];

function titleLayout(ctx: ViewContext, width: number, view: ViewName): { tabs: TabBar; status: string } {
	let layout = { tabs: tabBar(view, true, true, false), status: "" };
	for (const [keys, level, brand, tight] of TITLE_STEPS) {
		layout = { tabs: tabBar(view, keys, brand, tight), status: titleStatus(ctx, level) };
		if (visibleWidth(layout.tabs.text) + visibleWidth(layout.status) < width) break;
	}
	return layout;
}

export function titleBar(ctx: ViewContext, width: number, view: ViewName): string {
	const { tabs, status } = titleLayout(ctx, width, view);
	const gap = Math.max(1, width - visibleWidth(tabs.text) - visibleWidth(status));
	return background(tabs.text + " ".repeat(gap) + status, width, theme.bar);
}

/** The tab drawn at column `x` of the title bar. */
export function tabAt(ctx: ViewContext, width: number, view: ViewName, x: number): ViewName | undefined {
	return titleLayout(ctx, width, view).tabs.spans.find((span) => x >= span.start && x < span.end)?.view;
}

/** The options of a page setting side by side, the active one as a chip. */
export function chips<T extends string>(options: readonly T[], active: T, label: (option: T) => string = (option) => option): string {
	return options.map((option) => (option === active ? theme.chip(theme.bold(theme.text(` ${label(option)} `))) : theme.dim(` ${label(option)} `))).join("");
}

/** Text a process or a session wrote as lines of at most `width`: sanitized, tabs spread, long lines wrapped. Never rendered as Markdown. */
export function plainLines(text: string, width: number): string[] {
	return safeText(text).replace(/\t/g, "    ").split("\n").flatMap((line) => (visibleWidth(line) <= width ? [line] : wrapTextWithAnsi(line, width))).map((line) => theme.text(line));
}

/** Faint horizontal rule, optionally with a label after a short lead-in. */
export function rule(width: number, label = ""): string {
	if (!label) return theme.faint("─".repeat(width));
	const text = fit(` ${label} `, Math.min(width - 3, visibleWidth(label) + 2));
	return fit(theme.faint("──") + text + theme.faint("─".repeat(Math.max(0, width - 2 - visibleWidth(text)))), width);
}

const ACTIVITY_ICON: Record<string, string> = { tool: "⚙", thinking: "✎", writing: "✎", compacting: "⟳", summarizing: "⟳", continuing: "⟳", model: "…" };

export function statusCell(row: SessionRow, ctx: ViewContext): string {
	const status = row.status;
	const timer = status.since !== undefined ? theme.dim(` ${fmtDuration(ctx.now - status.since)}`) : "";
	if (row.incompatibleVersion !== undefined) {
		// An older bridge is updated by /reload in that session; a newer one needs a newer pi-dash.
		const fix = row.incompatibleVersion < PROTOCOL_VERSION ? "/reload it" : "update pi-dash";
		return theme.error(`✖ bridge v${row.incompatibleVersion}: ${fix}`);
	}
	switch (status.kind) {
		case "working": {
			const icon = ACTIVITY_ICON[row.bridge?.activity?.kind ?? "model"] ?? "…";
			return `${theme.working(ctx.spinner)} ${theme.working(icon)} ${theme.text(status.label)}${timer}`;
		}
		case "rate-limited":
			return `${theme.error("✖ 429")} ${theme.text("retrying")}${timer}`;
		case "stalled":
			return `${theme.waiting("◆?")} ${theme.waiting("stalled")}${timer}`;
		case "needs-you":
			return `${theme.waiting("◆ needs you")}${timer}`;
		case "ready":
			return theme.dim("○ ready");
		case "error":
			return theme.error(`✖ ${oneLine(status.label)}`);
		case "connecting":
			return theme.dim("… reconnecting");
		case "exited":
			return theme.dim(`◌ exited${status.since !== undefined ? ` ${fmtDuration(ctx.now - status.since)}` : ""}`);
		case "unbridged":
			return theme.dim("? no bridge");
	}
}

export function planCell(row: SessionRow, width: number): string {
	const plan = row.bridge?.plan;
	if (plan) {
		const done = plan.total > 0 && plan.complete >= plan.total;
		const leaf = done ? "done" : (plan.activePath.at(-1)?.title ?? plan.title);
		const drift = plan.focus?.drift ? `${theme.waiting("⚠")} ` : "";
		return fit(`${planBar(plan.complete, plan.total, 6)} ${theme.muted(`${plan.complete}/${plan.total}`)} ${drift}${done ? theme.working(leaf) : theme.text(leaf)}`, width);
	}
	if (row.bridge?.lastPrompt) return fit(theme.dim(`"${row.bridge.lastPrompt}"`), width);
	return fit(theme.dim("—"), width);
}

export function minuteSeries(row: SessionRow, minutes: number, now: number, metric: "tokens" | "cost" = "tokens"): number[] {
	const values = new Array<number>(minutes).fill(0);
	const current = Math.floor(now / 60_000);
	for (const bucket of row.bridge?.usageMinutes ?? []) {
		const index = minutes - 1 - (current - bucket.minute);
		if (index >= 0 && index < minutes) values[index] += bucket[metric];
	}
	return values;
}

export function cpuSeries(row: SessionRow, samples: number): number[] {
	const direct = row.cpuDirect.last(samples);
	const indirect = row.cpuIndirect.last(samples);
	return direct.map((value, index) => value + indirect[index]);
}

export function rowName(row: SessionRow, width: number, selected: boolean): string {
	const label = rowLabel(row);
	if (row.exitedAt !== undefined) return fit(theme.dim(label), width);
	return fit(selected ? theme.bold(theme.text(label)) : theme.text(label), width);
}

/** Dollars when the models have a price, otherwise tokens marked `t`. */
export function spendText(spend: Spend, width: number): string {
	if (spend.cost > 0) return fitRight(theme.text(fmtCost(spend.cost)), width);
	if (spend.tokens > 0) return fitRight(theme.muted(`${fmtTokens(spend.tokens)}t`), width);
	return fitRight(theme.dim("—"), width);
}

/** Compact count of a session's background work, e.g. `2j 1s` (jobs, subagents). */
export function backgroundBadge(row: SessionRow): string {
	const work = row.exitedAt === undefined ? (row.resources?.background ?? []) : [];
	const jobs = work.filter((item) => item.kind === "job").length;
	const subagents = work.length - jobs;
	const part = (count: number, letter: string) => (count ? `${theme.text(String(count))}${theme.dim(letter)}` : "");
	return [part(jobs, "j"), part(subagents, "s")].filter(Boolean).join(" ");
}

/** The session's live background jobs and subagents, each with its age. */
export function backgroundItems(row: SessionRow, now: number): string[] {
	const work = row.exitedAt === undefined ? (row.resources?.background ?? []) : [];
	return work.map((item) => `${theme.muted(item.kind)} ${theme.text(item.label)} ${theme.dim(fmtDuration(now - item.startedAt))}`);
}

/** The session's background jobs and subagents with their age, when it has any. */
export function backgroundLine(row: SessionRow, now: number, width: number): string | undefined {
	const items = backgroundItems(row, now);
	return items.length ? fit(`${field("BG")}${items.join(theme.faint("  ·  "))}`, width) : undefined;
}

export function laneLegend(): string {
	return `${theme.working("█")}${theme.dim(" working  ")}${theme.waiting("▒")}${theme.dim(" waiting on you  ")}${theme.dim("░ idle")}`;
}
