// A session's context composition: the block of the detail page and the card of the main page.
// The total is pi's measurement; every part is an estimate, so the UI labels estimates and never invents a zero.
import { sliceByColumn } from "@earendil-works/pi-tui";
import { contextTrend, partsTotal as sumParts } from "../../../manager/context/report.ts";
import type { SessionRow } from "../../../manager/model/store.ts";
import type { ContextBreakdown, ContextParts } from "../../../protocol/index.ts";
import { gauge, sparkline, stackedBar } from "../charts.ts";
import { fit, fmtTokens } from "../format.ts";
import { Memo } from "../memo.ts";
import { type Paint, theme } from "../theme.ts";
import { FIELD_WIDTH, field } from "./shared.ts";

export interface PartSpec {
	key: keyof ContextParts;
	label: string;
	paint: Paint;
}

/** Fixed category order and colors, shared by every bar, legend and table. */
export const CONTEXT_PARTS: readonly PartSpec[] = [
	{ key: "system", label: "system", paint: theme.dim },
	{ key: "tools", label: "tools", paint: theme.accent },
	{ key: "injected", label: "injected", paint: theme.waiting },
	{ key: "user", label: "user", paint: theme.working },
	{ key: "assistant", label: "assistant", paint: theme.direct },
	{ key: "toolResults", label: "tool results", paint: theme.indirect },
	{ key: "summary", label: "summary", paint: theme.muted },
];

const INDENT = " ".repeat(FIELD_WIDTH);

/** Stacked bar over the window; a positive residual is drawn after the estimated parts. */
function contextBar(breakdown: ContextBreakdown, window: number, width: number): string {
	const segments = CONTEXT_PARTS.map((part) => ({ value: breakdown.parts[part.key], paint: part.paint }));
	if (breakdown.unattributed !== null && breakdown.unattributed > 0) segments.push({ value: breakdown.unattributed, paint: theme.border });
	return stackedBar(segments, window > 0 ? window : sumParts(breakdown.parts), width);
}

/** The bar over the window with a mark where compaction starts, when that is known. */
export function contextBarMarked(breakdown: ContextBreakdown, window: number, width: number): string {
	const bar = contextBar(breakdown, window, width);
	if (breakdown.compactAt === null || window <= 0 || width < 4) return bar;
	const column = Math.min(width - 1, Math.round((breakdown.compactAt / window) * width));
	return `${sliceByColumn(bar, 0, column)}\x1b[39m${theme.text("│")}${sliceByColumn(bar, column + 1, width - column - 1)}\x1b[39m`;
}

/** Percentages are shares of the estimated parts, so they sum to 100. */
function legendText(breakdown: ContextBreakdown, swatches: boolean): string {
	const total = sumParts(breakdown.parts);
	const parts = CONTEXT_PARTS.filter((part) => breakdown.parts[part.key] > 0);
	// A provider that owns the request builds the prompt itself, so the parts are the content it
	// carries, not the whole request.
	const basis = theme.dim(breakdown.providerOwned ? "content est." : "est.");
	if (!parts.length) return `${basis} ${theme.dim("no projected parts")}`;
	const share = (part: PartSpec) => `${Math.round((breakdown.parts[part.key] / total) * 100)}%`;
	const text = swatches
		? parts.map((part) => `${part.paint("■")} ${theme.muted(part.label)} ${theme.text(share(part))}`).join("  ")
		: parts.map((part) => `${theme.muted(part.label)} ${theme.text(share(part))}`).join("  ");
	return `${basis} ${text}`;
}

export function residual(breakdown: ContextBreakdown): string {
	if (breakdown.unattributed === null) return theme.dim("unattributed unknown");
	const value = breakdown.unattributed;
	const sign = value < 0 ? "−" : "+";
	const amount = `${sign}${fmtTokens(Math.abs(value))}`;
	const percent = breakdown.totalBasis === "measured" ? Math.round((value / Math.max(1, sumParts(breakdown.parts) + value)) * 100) : null;
	// The residual of a provider-owned request is mostly the provider's own prompt and tool schemas:
	// nothing Pi could attribute, so it is named for what it is rather than as a measurement gap.
	const label = breakdown.providerOwned ? "provider-owned" : "unattributed";
	const paint = breakdown.providerOwned && percent !== null && percent >= 50 ? theme.waiting : theme.muted;
	return `${paint(label)} ${theme.text(amount)}${percent === null ? "" : theme.dim(` (${percent}%)`)}`;
}

function countsLine(breakdown: ContextBreakdown, width: number): string {
	const counts = breakdown.counts;
	const items = [
		`${counts.user} user`,
		`${counts.assistant} assistant`,
		`${counts.toolResults} tool results`,
		`${counts.injected} injected`,
		`${counts.imageBlocks} image${counts.imageBlocks === 1 ? "" : "s"}`,
	].filter((item) => !item.startsWith("0 "));
	return fit(`${INDENT}${residual(breakdown)}${items.length ? theme.dim(" · ") : ""}${theme.dim(items.join(" · "))}`, width);
}

type Context = NonNullable<NonNullable<SessionRow["bridge"]>["context"]>;

/** Measured tokens over the window with the fill, or that the total is unknown. */
function fillText(context: Context): string {
	if (context.tokens === null) return `${theme.dim("unknown until the next response")} ${theme.dim("· estimate")}`;
	const percent = context.percent;
	const paint = percent !== null && percent > 100 ? theme.error : percent !== null && percent >= 80 ? theme.waiting : theme.muted;
	return `${theme.text(`${fmtTokens(context.tokens)} / ${fmtTokens(context.window)}`)} ${paint(percent === null ? "—" : `${Math.round(percent)}%`)}`;
}

/** A bridge without a breakdown has only the measurement. */
function plainFill(context: Context): string {
	const fraction = context.percent === null ? 0 : context.percent / 100;
	const fill = context.tokens === null
		? theme.dim("unknown")
		: `${theme.text(`${fmtTokens(context.tokens)} / ${fmtTokens(context.window)}`)} ${theme.muted(context.percent === null ? "—" : `${Math.round(context.percent)}%`)}`;
	return `${gauge(fraction, 12)} ${fill} ${theme.dim("· breakdown needs /reload")}`;
}

/**
 * The detail view's context block: ≤ 4 rows, one summary row when the bridge has no breakdown.
 * The bar is drawn over the window, so the empty track is the headroom, not a share of the parts.
 */
export function contextLines(row: SessionRow, width: number): string[] {
	const context = row.bridge?.context;
	if (!context) return [];
	const breakdown = context.breakdown;
	if (!breakdown) return [fit(`${field("CTX")}${plainFill(context)}`, width)];

	const barWidth = width >= 120 ? 14 : width >= 100 ? 10 : 6;
	const bar = contextBar(breakdown, context.window, barWidth);
	const threshold = breakdown.compactAt === null
		? theme.dim("compaction off")
		: context.tokens === null
			? theme.dim(`compacts at ${fmtTokens(breakdown.compactAt)}`)
			: breakdown.compactAt >= context.tokens
				? `${theme.muted(`compacts at ${fmtTokens(breakdown.compactAt)}`)} ${theme.dim(`(${fmtTokens(breakdown.compactAt - context.tokens)} headroom)`)}`
				: theme.error(`over compact threshold by ${fmtTokens(context.tokens - breakdown.compactAt)}`);
	return [
		fit(`${field("CTX")}${bar} ${fillText(context)}   ${threshold}`, width),
		fit(`${INDENT}${legendText(breakdown, width >= 100)}`, width),
		countsLine(breakdown, width),
		// The prompt and the tool schemas are the provider's, so Pi cannot split them out: say so.
		...(breakdown.providerOwned ? [fit(`${INDENT}${theme.dim("prompt and tool schemas are built by the provider")}`, width)] : []),
	];
}

/** `+2.1k per request · ~80 left`: growth since the last compaction and the requests it leaves; a projection, so marked. */
export function trendText(breakdown: ContextBreakdown, tokens: number | null): string {
	const trend = contextTrend(breakdown, tokens);
	if (trend.growth === null) return theme.dim("trend needs three requests");
	const growth = `${trend.growth < 0 ? "−" : "+"}${fmtTokens(Math.abs(trend.growth))} per request`;
	return `${theme.text(growth)}${trend.requestsLeft === null ? "" : theme.dim(` · ~${trend.requestsLeft} left`)}`;
}

const cards = new Memo<Context, string[]>();

/** The main page's context card: the same figures as the detail block in a narrow column, and the trend. */
export function contextCard(row: SessionRow, width: number): string[] {
	const context = row.bridge?.context;
	return context ? cards.get(context, String(width), () => drawCard(context, width)) : [];
}

function drawCard(context: Context, width: number): string[] {
	const title = theme.muted("CONTEXT");
	const breakdown = context.breakdown;
	if (!breakdown) return [title, fit(plainFill(context), width)];
	const barWidth = Math.max(8, Math.min(20, Math.floor(width / 3)));
	const threshold = breakdown.compactAt === null
		? theme.dim("compaction off")
		: context.tokens === null
			? theme.dim(`compacts at ${fmtTokens(breakdown.compactAt)}`)
			: breakdown.compactAt >= context.tokens
				? `${theme.muted(`compacts at ${fmtTokens(breakdown.compactAt)}`)} ${theme.dim(`· ${fmtTokens(breakdown.compactAt - context.tokens)} headroom`)}`
				: theme.error(`over compact threshold by ${fmtTokens(context.tokens - breakdown.compactAt)}`);
	const history = breakdown.history;
	return [
		title,
		fit(`${contextBarMarked(breakdown, context.window, barWidth)} ${fillText(context)}`, width),
		fit(legendText(breakdown, true), width),
		fit(threshold, width),
		fit(`${theme.muted("trend")} ${sparkline(history, Math.min(12, Math.max(1, history.length)), undefined, theme.direct)} ${trendText(breakdown, context.tokens)}`, width),
		// The bar's largest segment is the provider's own share: show it by name, not just as a color.
		...(breakdown.providerOwned ? [fit(residual(breakdown), width)] : []),
	];
}
