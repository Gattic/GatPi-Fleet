// The swarm page: the selected session's read-only swarm projection. The owning Harness session
// publishes bounded, body-free snapshots; Fleet never schedules, settles or writes a swarm journal.
import { Key, matchesKey } from "@earendil-works/pi-tui";
import { rowLabel, type SessionRow } from "../../../manager/model/store.ts";
import type { SwarmRunView, SwarmSnapshot } from "../../../protocol/index.ts";
import { fit } from "../format.ts";
import { Cursor } from "../list.ts";
import type { Page, PageHost } from "../page.ts";
import { theme } from "../theme.ts";
import { background, rule, titleBar, type ViewContext } from "./shared.ts";

/** A snapshot older than this keeps its last-known values and is labelled stale. */
export const SWARM_STALE_MS = 90_000;

export interface SwarmState {
	cursor: Cursor;
	/** The run whose detail is shown, so it stays selected as new runs arrive. */
	runId?: string;
	/** The session and snapshot this state belongs to; another one starts at its newest run. */
	owner?: string;
}

export function swarmState(): SwarmState {
	return { cursor: new Cursor() };
}

function ageLabel(updatedAt: string, now: number): string {
	const at = Date.parse(updatedAt);
	if (!Number.isFinite(at)) return "unknown age";
	const seconds = Math.max(0, Math.round((now - at) / 1000));
	if (seconds < 60) return `${seconds}s ago`;
	const minutes = Math.round(seconds / 60);
	if (minutes < 60) return `${minutes}m ago`;
	return `${Math.round(minutes / 60)}h ago`;
}

function stale(snapshot: SwarmSnapshot, now: number): boolean {
	const at = Date.parse(snapshot.updatedAt);
	return Number.isFinite(at) && now - at > SWARM_STALE_MS;
}

function selectedRun(snapshot: SwarmSnapshot, state: SwarmState): SwarmRunView | undefined {
	return snapshot.runs.find((run) => run.runId === state.runId) ?? snapshot.runs[0];
}

function adopt(state: SwarmState, row: SessionRow, snapshot: SwarmSnapshot): void {
	const owner = `${row.pid}:${snapshot.updatedAt}:${snapshot.runs.map((run) => run.runId).join(",")}`;
	if (state.owner === owner) return;
	state.owner = owner;
	state.cursor.to(0);
	state.runId = snapshot.runs[0]?.runId;
}

function runLine(run: SwarmRunView, selected: boolean, width: number): string {
	const marker = selected ? theme.accent("▌") : " ";
	const state = run.terminal ? theme.dim(run.state) : theme.working(run.state);
	const counts = `${run.counts.tasks} tasks · ${run.counts.activeAttempts} active · ${run.counts.posts} posts`;
	return `${marker} ${fit(`${state} ${run.runId} ${theme.text(run.title)} ${theme.dim(counts)}`, width - 2)}`;
}

function detailLines(run: SwarmRunView, width: number): string[] {
	const lines: string[] = [];
	lines.push(`  ${theme.bold(run.title)}`);
	lines.push(`  ${theme.dim(`task: ${run.task}`)}`);
	lines.push(`  ${theme.dim(`state=${run.state} terminal=${run.terminal} reason=${run.terminalReason ?? "none"} mutation=${run.mutation}`)}`);
	const budget = run.budgets;
	lines.push(`  ${theme.dim(`activations ${budget.activationsUsed}/${budget.maxActivations ?? "∞"} · posts ${budget.postsUsed}/${budget.maxPosts ?? "∞"} · wall ${budget.wallClockRemainingMs == null ? "?" : `${Math.round(budget.wallClockRemainingMs / 1000)}s`} left`)}`);
	lines.push(`  ${theme.dim(`owner ${run.ownership.live ? "live" : run.ownership.present ? "stale" : "absent"}${run.ownership.reason ? ` (${run.ownership.reason})` : ""} · artifacts ${run.counts.artifacts} · verifications ${run.counts.verifications}`)}`);
	lines.push(`  ${theme.dim("members")}`);
	for (const member of run.members) lines.push(fit(`    @${member.handle} ${member.roleId} ${member.status}${member.statusReason ? ` (${member.statusReason})` : ""} attempts=${member.attemptCount}`, width));
	lines.push(`  ${theme.dim("tasks")}`);
	for (const task of run.tasks) lines.push(fit(`    ${task.taskId} r${task.revision} ${task.status} owner=@${task.ownerHandle}${task.dependencies.length ? ` deps=${task.dependencies.join(",")}` : ""}${task.verificationOutcome ? ` verify=${task.verificationOutcome}` : ""}`, width));
	if (run.alerts.length) {
		lines.push(`  ${theme.dim("alerts")}`);
		for (const alert of run.alerts) lines.push(fit(`    ${theme.waiting("⚠")} ${alert.code} ${alert.reason}${alert.memberHandle ? ` @${alert.memberHandle}` : ""}`, width));
	}
	lines.push(`  ${theme.dim("board (bodies withheld)")}`);
	for (const post of run.posts) lines.push(fit(`    #${post.seq} @${post.authorHandle} → ${post.recipientHandles.map((handle) => `@${handle}`).join(",")} [${post.kind}]${post.taskId ? ` ${post.taskId}` : ""} ${post.bodyChars} chars`, width));
	if (!run.posts.length) lines.push(`    ${theme.dim("no posts")}`);
	if (run.postsHasMore) lines.push(`    ${theme.dim("older posts withheld")}`);
	return lines;
}

export function renderSwarm(ctx: ViewContext, width: number, height: number, state: SwarmState): string[] {
	const lines: string[] = [titleBar(ctx, width, "swarm")];
	const row = ctx.selected;
	if (!row) return [...lines, "", fit(`  ${theme.dim("No session selected.")}`, width)];
	const snapshot = row.bridge?.swarm;
	const source = `${theme.text(`${row.slot ?? "·"} ${rowLabel(row)}`)} ${theme.dim(ageLabel(snapshot?.updatedAt ?? new Date().toISOString(), ctx.now))}`;
	lines.push(fit(` ${theme.bold(theme.text("SWARM"))}   ${source}`, width));
	if (!snapshot) {
		const message = !row.bridge ? `No swarm publisher in ${rowLabel(row)} (unsupported).` : `No swarm runs published for ${rowLabel(row)}.`;
		return [...lines, rule(width), "", fit(`  ${theme.dim(message)}`, width)];
	}
	const freshness = stale(snapshot, ctx.now) ? `last known · ${ageLabel(snapshot.updatedAt, ctx.now)}` : "live";
	const disabled = snapshot.service?.enabled === false;
	lines.push(fit(` ${theme.working(freshness)} · ${theme.text(`${snapshot.runs.length} run${snapshot.runs.length === 1 ? "" : "s"}`)}${disabled ? theme.waiting(" · runtime disabled") : ""} · ${theme.dim("read-only projection")}`, width));
	lines.push(rule(width));
	if (disabled) {
		lines.push(fit(`  ${theme.waiting("Swarm runtime is disabled in this session.")}`, width));
		return lines;
	}
	if (!snapshot.runs.length) {
		lines.push("", fit(`  ${theme.dim("No swarm runs yet.")}`, width));
		return lines;
	}
	adopt(state, row, snapshot);
	const visible = Math.max(1, Math.min(5, snapshot.runs.length));
	state.cursor.view(snapshot.runs.length, visible, lines.length);
	const start = Math.max(0, Math.min(state.cursor.index - visible + 1, snapshot.runs.length - visible));
	for (let index = start; index < Math.min(snapshot.runs.length, start + visible); index++) {
		const run = snapshot.runs[index];
		const selected = index === state.cursor.index;
		const line = runLine(run, selected, width);
		lines.push(selected ? background(line, width, theme.selected) : line);
	}
	const run = selectedRun(snapshot, state);
	if (!run) return lines;
	state.runId = run.runId;
	lines.push(rule(width));
	const detail = detailLines(run, width);
	const room = Math.max(1, height - 1 - lines.length);
	return [...lines, ...detail.slice(0, room)];
}

export class SwarmPage implements Page {
	readonly name = "swarm";
	readonly keys = [["Esc", "back"], ["1-9", "session"], ["↑↓", "run"], ["?", "help"]] as const;
	readonly sessionCommands = true;
	readonly state = swarmState();

	render(ctx: ViewContext, width: number, height: number): string[] {
		return renderSwarm(ctx, width, height, this.state);
	}

	handleInput(data: string, host: PageHost): boolean {
		const snapshot = host.context().selected?.bridge?.swarm;
		if (!snapshot?.runs.length) return false;
		if (matchesKey(data, Key.up) || data === "k") this.state.cursor.move(-1, snapshot.runs.length);
		else if (matchesKey(data, Key.down) || data === "j") this.state.cursor.move(1, snapshot.runs.length);
		else if (matchesKey(data, Key.pageUp)) this.state.cursor.page(-1, snapshot.runs.length);
		else if (matchesKey(data, Key.pageDown)) this.state.cursor.page(1, snapshot.runs.length);
		else if (matchesKey(data, Key.home)) this.state.cursor.to(0);
		else if (matchesKey(data, Key.end)) this.state.cursor.to(snapshot.runs.length - 1);
		else return false;
		this.state.runId = snapshot.runs[this.state.cursor.index]?.runId;
		return true;
	}
}
