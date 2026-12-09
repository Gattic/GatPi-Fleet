// The swarm page: the selected session's read-only swarm projection. The owning Harness session
// publishes bounded, body-free snapshots; Fleet never schedules, settles or writes a swarm journal.
import { randomUUID } from "node:crypto";
import { Key, matchesKey } from "@earendil-works/pi-tui";
import { rowLabel, type SessionRow } from "../../../manager/model/store.ts";
import type { SwarmControlCommand, SwarmControlOperation, SwarmRunView, SwarmSnapshot, SwarmTaskView } from "../../../protocol/index.ts";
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
	// A settled run with no evidence on the board is worth surfacing even when the
	// runtime accepted it: the operator sees the gap without opening the detail.
	const noEvidence = run.terminal && run.state === "succeeded" && run.counts.artifacts === 0;
	const evidence = noEvidence ? ` ${theme.waiting("⚠ no evidence")}` : "";
	// A blocked run admits no work until an operator acts, so the cause is shown in the list.
	const blocked = run.blockedReason ? ` ${theme.waiting(`⚠ ${run.blockedReason}`)}` : "";
	const apply = applyPending(run) ? ` ${theme.waiting("apply pending")}` : "";
	return `${marker} ${fit(`${state} ${run.runId} ${theme.text(run.title)} ${theme.dim(counts)}${evidence}${blocked}${apply}`, width - 2)}`;
}

/** A succeeded editing run whose verified candidate has not reached the parent tree yet. */
function applyPending(run: SwarmRunView): boolean {
	const candidate = run.candidate;
	return run.mutation === "isolated" && run.state === "succeeded" && run.applied === false && Boolean(candidate?.verified && !candidate.invalidated);
}

/**
 * Where an editing run's change stands. The parent tree changes only through `/swarm apply` with
 * the candidate digest, so a candidate ready to apply is shown with that exact command. A publisher
 * that does not report the candidate shows nothing rather than a guess.
 */
function candidateLine(run: SwarmRunView, width: number): string | undefined {
	const candidate = run.candidate;
	if (run.mutation !== "isolated" || candidate === undefined) return undefined;
	if (!candidate) return fit(`  ${theme.dim("candidate: none")}`, width);
	const paths = `${candidate.changedPathCount} path${candidate.changedPathCount === 1 ? "" : "s"}`;
	if (run.applied) return fit(`  ${theme.dim(`candidate applied · ${paths} · ${candidate.digest}`)}`, width);
	if (candidate.invalidated) return fit(`  ${theme.waiting(`⚠ candidate invalidated · ${paths} · ${candidate.digest}`)}`, width);
	if (applyPending(run)) return fit(`  ${theme.working(`candidate verified · ${paths} · /swarm apply ${run.runId} ${candidate.digest}`)}`, width);
	return fit(`  ${theme.dim(`candidate ${candidate.verified ? "verified" : "unverified"} · ${paths} · ${candidate.digest}`)}`, width);
}

/**
 * What the latest attempt of a dependent task received from its prerequisites. A dependent that
 * ran without any prerequisite evidence worked blind, so that case is flagged; a publisher that
 * does not report inputs shows nothing rather than a guess.
 */
function inputLabel(run: SwarmRunView, task: SwarmTaskView): string {
	if (!task.dependencies.length) return "";
	const inputs = run.attempts.filter((attempt) => attempt.taskId === task.taskId).at(-1)?.inputArtifactIds;
	if (!inputs) return "";
	return inputs.length ? ` inputs=${inputs.length}` : ` ${theme.waiting("⚠ no prerequisite evidence")}`;
}

function detailLines(run: SwarmRunView, width: number): string[] {
	const lines: string[] = [];
	lines.push(`  ${theme.bold(run.title)}`);
	lines.push(`  ${theme.dim(`task: ${run.task}`)}`);
	lines.push(`  ${theme.dim(`state=${run.state} terminal=${run.terminal} reason=${run.terminalReason ?? "none"} mutation=${run.mutation}`)}`);
	if (run.blockedReason) lines.push(fit(`  ${theme.waiting(`⚠ blocked: ${run.blockedReason}`)}`, width));
	const candidate = candidateLine(run, width);
	if (candidate) lines.push(candidate);
	const budget = run.budgets;
	lines.push(`  ${theme.dim(`activations ${budget.activationsUsed}/${budget.maxActivations ?? "∞"} · posts ${budget.postsUsed}/${budget.maxPosts ?? "∞"} · wall ${budget.wallClockRemainingMs == null ? "?" : `${Math.round(budget.wallClockRemainingMs / 1000)}s`} left`)}`);
	lines.push(`  ${theme.dim(`owner ${run.ownership.live ? "live" : run.ownership.present ? "stale" : "absent"}${run.ownership.reason ? ` (${run.ownership.reason})` : ""} · artifacts ${run.counts.artifacts} · verifications ${run.counts.verifications}`)}`);
	lines.push(`  ${theme.dim("members")}`);
	for (const member of run.members) lines.push(fit(`    @${member.handle} ${member.roleId} ${member.status}${member.statusReason ? ` (${member.statusReason})` : ""} attempts=${member.attemptCount}`, width));
	lines.push(`  ${theme.dim("tasks")}`);
	for (const task of run.tasks) lines.push(fit(`    ${task.taskId} r${task.revision} ${task.status} owner=@${task.ownerHandle}${task.dependencies.length ? ` deps=${task.dependencies.join(",")}` : ""}${task.expectedArtifacts.length ? ` expected=${task.expectedArtifacts.join(",")}` : ""}${inputLabel(run, task)}${task.artifactId ? ` artifact=${task.artifactId}` : ""}${task.verificationOutcome ? ` verify=${task.verificationOutcome}` : ""}`, width));
	if (run.unverified?.length) {
		lines.push(`  ${theme.dim("unverified")}`);
		for (const entry of run.unverified) lines.push(fit(`    ${theme.waiting("⚠")} ${entry.taskId || "run"} ${entry.reason}`, width));
	}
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
	const control = snapshot.service?.capabilities?.control;
	const controlLabel = control === "operator-confirmed" || control === true ? "operator control" : "read-only projection";
	lines.push(fit(` ${theme.working(freshness)} · ${theme.text(`${snapshot.runs.length} run${snapshot.runs.length === 1 ? "" : "s"}`)}${disabled ? theme.waiting(" · runtime disabled") : ""} · ${theme.dim(controlLabel)}`, width));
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

function controlCommand(operation: SwarmControlOperation, run: SwarmRunView): SwarmControlCommand {
	return {
		kind: "swarm",
		commandId: randomUUID(),
		operation,
		runId: run.runId,
		expectedSeq: run.seq,
		expectedState: run.state,
		...(operation === "message" ? {} : { confirmation: run.runId }),
	};
}

export class SwarmPage implements Page {
	readonly name = "swarm";
	readonly keys = [["Esc", "back"], ["1-9", "session"], ["↑↓", "run"], ["p", "pause"], ["u", "resume"], ["x", "cancel"], ["m", "message"], ["?", "help"]] as const;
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
		else {
			const run = snapshot.runs[this.state.cursor.index];
			if (!run) return false;
			const control = snapshot.service?.capabilities?.control;
			if (control !== "operator-confirmed" && control !== true) return false;
			if (data === "p" || data === "u" || data === "x") {
				const operation: SwarmControlOperation = data === "p" ? "pause" : data === "u" ? "resume" : "cancel";
				host.confirm(`${operation[0].toUpperCase()}${operation.slice(1)} swarm run?`, `Run ${run.runId}\nState ${run.state} · seq ${run.seq}\nThis ${operation === "cancel" ? "cancels the run and interrupts owned attempts" : operation === "pause" ? "stops new admissions until resumed" : "allows admissions again"}.`, () => {
					host.send(controlCommand(operation, run), `${operation} requested for ${run.runId}`).catch(() => {});
				});
				return true;
			}
			if (data === "m") {
				host.pick("Message swarm member", run.members.map((member) => ({ label: `@${member.handle} ${member.roleId} ${member.status}`, value: member.handle })), (item) => {
					host.prompt("Message swarm member", "", "send", (text) => {
						const command = { ...controlCommand("message", run), recipient: String(item.value), text };
						host.send(command, `message queued for ${run.runId}`).catch(() => {});
					});
				});
				return true;
			}
			return false;
		}
		this.state.runId = snapshot.runs[this.state.cursor.index]?.runId;
		return true;
	}
}
