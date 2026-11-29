// Provider quotas: the main page's strip (at most two rows, whatever the number of accounts) and the
// usage page's full list (one row per window, with the accounts that report nothing).
import { visibleWidth } from "@earendil-works/pi-tui";
import type { AccountCooldown, QuotaAccount, QuotaReading } from "../../../manager/collectors/quota.ts";
import { providerLabel } from "../../../manager/collectors/quota.ts";
import type { QuotaWindow } from "../../../manager/collectors/provider-usage.ts";
import { gauge } from "../charts.ts";
import { fit, fmtDuration } from "../format.ts";
import { flow } from "../layout.ts";
import { levelColor, theme } from "../theme.ts";
import { FIELD_WIDTH, field, type ViewContext } from "./shared.ts";

const INDENT = " ".repeat(FIELD_WIDTH);
/** Rows the strip may take. */
const STRIP_ROWS = 2;
/** In the strip's last step an account with at least this much left is only counted. */
const AMPLE_PERCENT = 25;

export function quotaLines(ctx: ViewContext, width: number): string[] {
	const accounts = ctx.quota.snapshot(ctx.now);
	if (!accounts?.length) return [fit(`${field("QUOTA")}${theme.dim(accounts === null ? "unknown · logins unavailable" : "no logins")}`, width)];
	return accounts.flatMap((account) => {
		const provider = theme.text(providerLabel(account.provider));
		if (!account.windows.length) return [fit(`${field("QUOTA")}${provider} ${theme.muted(account.status)} · ${theme.dim(account.message ?? "")}`, width)];
		return account.windows.map((window) => {
			const fresh = account.status === "fresh";
			const left = Math.round(100 - window.usedPercent);
			const paint = fresh ? levelColor(window.usedPercent / 100) : theme.dim;
			const reset = window.resetAt === null ? "reset time not reported" : window.resetAt > ctx.now ? `↻ ${fmtDuration(window.resetAt - ctx.now)}` : "reset due";
			return fit(`${field("QUOTA")}${provider} ${theme.muted(window.label)} ${gauge(left / 100, width >= 100 ? 10 : 6, paint)} ${paint(`${left}% left`)} ${theme.dim(reset)}${fresh ? "" : theme.waiting(" · stale")}`, width);
		});
	});
}

export function cooldownLine(ctx: ViewContext, width: number): string {
	const cooldowns = ctx.quota.activeCooldowns(ctx.now);
	const text = cooldowns === null ? theme.muted("unknown (state unavailable)") : cooldowns.length
		? cooldowns.map(({ provider, until }) => `${theme.text(providerLabel(provider))} ${theme.waiting(fmtDuration(until - ctx.now))}`).join("   ")
		: theme.dim("none recorded");
	return fit(`${theme.dim(" COOLDOWN ")}${text}`, width);
}

/**
 * How much a strip chip says. Every step keeps each window's share left and its reset:
 * 1 adds a gauge, 2 is the figures alone, 3 only the account's tightest window, 4 only accounts running low.
 */
type Step = 1 | 2 | 3 | 4;

function left(window: QuotaWindow): number {
	return Math.round(100 - window.usedPercent);
}

/** A window without a reported reset shows none: nothing is invented. */
function resetText(window: QuotaWindow, now: number): string {
	if (window.resetAt === null) return "";
	return theme.dim(window.resetAt > now ? ` ↻${fmtDuration(window.resetAt - now)}` : " ↻due");
}

function windowText(window: QuotaWindow, fresh: boolean, now: number, step: Step): string {
	const paint = fresh ? levelColor(window.usedPercent / 100) : theme.dim;
	const share = left(window);
	if (step === 1) return `${theme.muted(window.label)} ${gauge(share / 100, 6, paint)} ${paint(`${share}% left`)}${resetText(window, now)}`;
	return `${step === 2 ? `${theme.muted(window.label)} ` : ""}${paint(`${share}%`)}${resetText(window, now)}`;
}

/** One chip per account, in the accounts' order; what has no figure is counted at the end. */
function chips(accounts: readonly QuotaAccount[], readings: ReadonlyMap<string, QuotaReading>, cooldowns: readonly AccountCooldown[] | null, now: number, step: Step): string[] {
	const result: string[] = [];
	let ample = 0;
	let silent = 0;
	for (const account of accounts) {
		const name = theme.text(providerLabel(account.provider));
		const cooldown = cooldowns?.find((entry) => entry.provider === account.provider);
		const wait = cooldown ? theme.waiting(` cooldown ${fmtDuration(cooldown.until - now)}`) : "";
		if (!account.windows.length) {
			// An account that will never report is only counted. One whose reading failed is always named, with
			// the provider's reason while there is room (it may be something to act on); one that is awaited, while there is room.
			const error = account.status === "unsupported" ? undefined : readings.get(account.provider)?.error;
			const status = account.status !== "unsupported" && (error || step <= 2) ? ` ${theme.muted(account.status)}` : "";
			const reason = error && step <= 2 ? theme.dim(` · ${error}`) : "";
			if (status || wait) result.push(`${name}${status}${reason}${wait}`);
			else silent++;
			continue;
		}
		const fresh = account.status === "fresh";
		const tightest = account.windows.reduce((least, window) => (left(window) < left(least) ? window : least));
		if (step === 4 && fresh && !wait && left(tightest) >= AMPLE_PERCENT) {
			ample++;
			continue;
		}
		const windows = step >= 3 ? [tightest] : account.windows;
		result.push(`${name} ${windows.map((window) => windowText(window, fresh, now, step)).join(theme.faint(" · "))}${fresh ? "" : theme.waiting(" stale")}${wait}`);
	}
	if (ample) result.push(theme.dim(`+${ample} ok`));
	if (silent) result.push(theme.dim(`+${silent} no data`));
	// Unknown is not none: without the state file nothing says which account is cooling down.
	if (cooldowns === null) result.push(theme.dim("cooldowns unknown"));
	return result;
}

/** The main page's quotas in at most two rows: every account's windows while they fit, less of each as they do not. */
export function quotaStrip(ctx: ViewContext, width: number): string[] {
	const accounts = ctx.quota.snapshot(ctx.now);
	if (!accounts?.length) return [fit(`${field("QUOTA")}${theme.dim(accounts === null ? "unknown · logins unavailable" : "no logins")}`, width)];
	const cooldowns = ctx.quota.activeCooldowns(ctx.now);
	const room = Math.max(1, width - FIELD_WIDTH);
	let rows: string[] = [];
	for (const step of [1, 2, 3, 4] as const) {
		rows = flow(chips(accounts, ctx.quota.readings, cooldowns, ctx.now, step), room, step === 1 ? 4 : 3);
		// A chip wider than the terminal would be cut: that step says more than there is room for.
		if (rows.length <= STRIP_ROWS && rows.every((row) => visibleWidth(row) <= room)) break;
	}
	// More accounts running low than two rows hold: the last row ends by counting the rest.
	if (rows.length > STRIP_ROWS) {
		const all = chips(accounts, ctx.quota.readings, cooldowns, ctx.now, 4);
		for (let shown = all.length - 1; shown > 0 && rows.length > STRIP_ROWS; shown--) rows = flow([...all.slice(0, shown), theme.dim(`+${all.length - shown} more`)], room, 3);
	}
	return rows.slice(0, STRIP_ROWS).map((row, index) => fit(`${index === 0 ? field("QUOTA") : INDENT}${row}`, width));
}
