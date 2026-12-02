// The jobs page: the sessions' background jobs and subagents, those that run and those that ended in
// the last day, with how they ended, their memory against its limit, and the log of the one under the cursor.
import { basename } from "node:path";
import { hostPath } from "../../../platform/index.ts";
import { Key, matchesKey, type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import type { LogTarget } from "../../../manager/jobs/monitor.ts";
import type { WorkRecord } from "../../../manager/jobs/records.ts";
import { rowCwd, rowLabel, type SessionRow } from "../../../manager/model/store.ts";
import { gauge } from "../charts.ts";
import { fit, fitRight, fmtBytes, fmtCores, fmtDuration } from "../format.ts";
import { Cursor, listClick } from "../list.ts";
import type { Page, PageHost } from "../page.ts";
import { theme } from "../theme.ts";
import { sizePair } from "./hosts.ts";
import { background, chips, FIELD_WIDTH, field, rule, titleBar, type ViewContext } from "./shared.ts";

export interface JobRow {
	/** The session it is listed under: its own while it runs; for work that ended, the project's first open session. */
	session?: SessionRow;
	/** Other open sessions of the project: a job's record does not name the one that started it. */
	shared: number;
	host?: string;
	cwd?: string;
	kind: WorkRecord["kind"];
	id?: string;
	name: string;
	detail?: string;
	startedAt: number;
	finishedAt?: number;
	outcome: WorkRecord["outcome"];
	exitCode?: number;
	reason?: string;
	/** Of a running one's processes, from the latest sample. */
	cpu?: number;
	rss?: number;
	peakRss?: number;
	rssLimit?: number;
	budget?: WorkRecord["budget"];
}

export const JOB_FILTERS = ["running", "recent", "failed", "all"] as const;
export type JobFilter = (typeof JOB_FILTERS)[number];

/** What `recent` lists beside the running work. */
const RECENT_MS = 3_600_000;
const INDENT = " ".repeat(FIELD_WIDTH);
/** Rows the work under the cursor needs: its rule, command, memory, the log's title and a few of its lines. */
const INSPECT_MIN_ROWS = 6;

function projectKey(host: string | undefined, cwd: string): string {
	return `${host ?? ""}\0${cwd}`;
}

/**
 * Every job and subagent known: those that run, in session order and oldest first within a session
 * (from the process samples, with their CPU and memory), then those that ended, newest first (from their records).
 */
export function jobRows(ctx: ViewContext): JobRow[] {
	const sessions = ctx.store.ordered().filter((row) => row.exitedAt === undefined);
	const running: JobRow[] = [];
	const listed = new Set<string>();
	const projects = new Map<string, SessionRow[]>();
	for (const session of sessions) {
		const cwd = rowCwd(session);
		const records = cwd ? ctx.work.recordsOf(session.host, cwd) : [];
		if (cwd) projects.set(projectKey(session.host, cwd), [...(projects.get(projectKey(session.host, cwd)) ?? []), session]);
		for (const work of session.resources?.background ?? []) {
			const record = work.id ? records.find((entry) => entry.id === work.id) : undefined;
			if (record && cwd) listed.add(`${projectKey(session.host, cwd)}\0${record.id}`);
			running.push({
				session, shared: 0, host: session.host, cwd, kind: work.kind, id: work.id, name: work.label, detail: record?.detail ?? work.detail, startedAt: work.startedAt,
				outcome: "running", reason: record?.outcome === "running" ? record.reason : undefined, cpu: work.cpu, rss: work.rss, peakRss: record?.peakRss, rssLimit: record?.rssLimit, budget: record?.budget,
			});
		}
	}
	const ended: JobRow[] = [];
	for (const [key, group] of projects) {
		const host = group[0].host;
		const cwd = rowCwd(group[0])!;
		for (const record of ctx.work.recordsOf(host, cwd)) {
			if (listed.has(`${key}\0${record.id}`)) continue;
			// A subagent names its session; that session may have ended. A job is listed under the project's first one.
			const owner = record.sessionId === undefined ? group[0] : group.find((session) => session.bridge?.sessionId === record.sessionId);
			ended.push({ ...record, session: owner, shared: record.sessionId === undefined ? group.length - 1 : 0, host, cpu: undefined });
		}
	}
	const when = (row: JobRow) => row.finishedAt ?? row.startedAt;
	return [...running, ...ended.filter((row) => row.outcome === "running"), ...ended.filter((row) => row.outcome !== "running").sort((a, b) => when(b) - when(a))];
}

function failed(row: JobRow): boolean {
	return row.outcome === "failed" || row.outcome === "stopped" || row.outcome === "unknown";
}

export function filterJobs(rows: readonly JobRow[], filter: JobFilter, now: number): JobRow[] {
	if (filter === "running") return rows.filter((row) => row.outcome === "running");
	if (filter === "recent") return rows.filter((row) => row.outcome === "running" || now - (row.finishedAt ?? row.startedAt) <= RECENT_MS);
	return filter === "failed" ? rows.filter(failed) : [...rows];
}

function plural(count: number, one: string, many: string): string {
	return `${count} ${count === 1 ? one : many}`;
}

function sessionCell(row: JobRow): string {
	const session = row.session;
	if (!session) return theme.dim(`${row.cwd ? (row.host === undefined ? basename(row.cwd) : hostPath.basename(row.cwd)) : "?"}${row.host === undefined ? "" : `@${row.host}`} (ended)`);
	return `${theme.text(`${session.slot !== undefined ? `${session.slot} ` : ""}${rowLabel(session)}`)}${row.shared ? theme.dim(` +${row.shared}`) : ""}`;
}

function statusGlyph(row: JobRow, spinner: string): string {
	switch (row.outcome) {
		case "running": return row.reason === "queued" ? theme.dim("…") : theme.working(spinner);
		case "succeeded": return theme.working("✔");
		case "failed": return theme.error("✖");
		case "stopped": return theme.waiting("⚠");
		case "unknown": return theme.waiting("?");
	}
}

/** How long it has run, or how long it took. */
function ageText(row: JobRow, now: number): string {
	if (row.outcome === "running") return fmtDuration(now - row.startedAt);
	return row.finishedAt === undefined ? "—" : fmtDuration(row.finishedAt - row.startedAt);
}

/** A job's peak memory against the limit its guard enforces; a subagent's calls against its budget. */
function limitCell(row: JobRow, width: number): string {
	if (row.budget) return fit(`${theme.text(`${row.budget.modelCalls[0]}/${row.budget.modelCalls[1]}`)} ${theme.dim("calls ·")} ${theme.text(`${row.budget.toolCalls[0]}/${row.budget.toolCalls[1]}`)} ${theme.dim("tools")}`, width);
	if (row.peakRss === undefined) return fit(theme.faint("—"), width);
	if (row.rssLimit === undefined) return fit(`${theme.text(fmtBytes(row.peakRss))} ${theme.dim("peak")}`, width);
	return fit(`${gauge(row.peakRss / row.rssLimit, 7)} ${sizePair(row.peakRss, row.rssLimit)}`, width);
}

function outcomeText(row: JobRow, now: number): string {
	const ago = row.finishedAt === undefined ? "" : ` ${fmtDuration(now - row.finishedAt)} ago`;
	const took = row.finishedAt === undefined ? "" : ` · took ${fmtDuration(row.finishedAt - row.startedAt)}`;
	switch (row.outcome) {
		case "running": return theme.working(`${row.reason === "queued" ? "queued" : "running"} ${fmtDuration(now - row.startedAt)}`);
		case "succeeded": return theme.working(`${row.exitCode === undefined ? "succeeded" : "exit 0"}${ago}${took}`);
		case "failed": return theme.error(`${row.exitCode === undefined ? "failed" : `exit ${row.exitCode}`}${row.reason ? ` (${row.reason})` : ""}${ago}${took}`);
		case "stopped": return theme.waiting(`stopped${row.reason && row.reason !== "stopped" ? `: ${row.reason}` : ""}${row.exitCode === undefined ? "" : ` · exit ${row.exitCode}`}${ago}${took}`);
		case "unknown": return theme.waiting(`ended, outcome unknown${row.reason ? `: ${row.reason}` : ""}`);
	}
}

/** The job whose log the page shows: one with a record in a known project. */
export function logTarget(row: JobRow | undefined): LogTarget | undefined {
	return row?.kind === "job" && row.id && row.cwd ? { host: row.host, cwd: row.cwd, id: row.id } : undefined;
}

/** The work under the cursor in `rows` lines: what it runs, how it ended, its memory or budget, and the end of its log. */
function inspector(row: JobRow, ctx: ViewContext, width: number, rows: number): string[] {
	const title = [theme.bold(theme.text(row.name)), row.id ? theme.dim(row.id) : "", outcomeText(row, ctx.now), sessionCell(row), row.cwd ? theme.dim(row.cwd) : ""].filter(Boolean).join(theme.dim(" · "));
	const lines = [rule(width, title), fit(`${field(row.kind === "job" ? "CMD" : "TASK")}${row.detail ? theme.text(row.detail) : theme.dim("—")}`, width)];
	if (row.budget) lines.push(fit(`${field("BUDGET")}${theme.text(`${row.budget.modelCalls[0]}/${row.budget.modelCalls[1]}`)} ${theme.dim("model calls ·")} ${theme.text(`${row.budget.toolCalls[0]}/${row.budget.toolCalls[1]}`)} ${theme.dim("tool calls")}`, width));
	if (row.kind === "job") {
		const memory = [
			row.rss === undefined ? "" : `${theme.dim("now")} ${theme.text(fmtBytes(row.rss))}`,
			row.peakRss === undefined ? "" : `${theme.dim("peak")} ${theme.text(fmtBytes(row.peakRss))}${row.rssLimit === undefined ? "" : `${theme.dim(` of the ${fmtBytes(row.rssLimit)} limit`)} ${gauge(row.peakRss / row.rssLimit, 10)}`}`,
			row.cpu === undefined ? "" : `${theme.dim("cpu")} ${theme.text(fmtCores(row.cpu))}`,
		].filter(Boolean);
		lines.push(fit(`${field("MEMORY")}${memory.length ? memory.join(theme.dim("   ")) : theme.dim("not recorded")}`, width));
	}
	const target = logTarget(row);
	if (!target) return [...lines, fit(`${field("LOG")}${theme.dim(row.kind === "subagent" ? "a subagent keeps no log file; its result is in its session" : "no record of this job in its project")}`, width)].slice(0, rows);
	const log = ctx.work.log(target);
	const room = rows - lines.length - 1;
	const all = (log.text ?? "").replace(/\n+$/, "").split("\n");
	const state = log.error ? theme.waiting(log.error) : log.text === undefined ? theme.dim("reading…") : !log.text.trim() ? theme.dim("empty") : theme.dim(`last ${Math.min(all.length, Math.max(0, room))} lines${row.outcome === "running" ? " · following" : ""}`);
	const hint = theme.dim("⏎ full screen");
	lines.push(`${fit(`${field("LOG")}${state}`, width - visibleWidth(hint) - 1)} ${hint}`);
	if (log.text?.trim() && room > 0) for (const line of all.slice(-room)) lines.push(fit(`${INDENT}${theme.text(line.replace(/\t/g, "    "))}`, width));
	return lines.slice(0, rows);
}

export interface JobsState {
	cursor: Cursor;
	filter: JobFilter;
}

export function jobsState(): JobsState {
	return { cursor: new Cursor(), filter: "all" };
}

/** The page's second line: what runs, what went wrong, what ended, and the filter. */
function summaryLine(all: readonly JobRow[], state: JobsState, width: number, position: string): string {
	const running = all.filter((row) => row.outcome === "running");
	const jobsCount = running.filter((row) => row.kind === "job").length;
	const summary = [
		jobsCount ? plural(jobsCount, "job", "jobs") : "",
		running.length - jobsCount ? plural(running.length - jobsCount, "subagent", "subagents") : "",
	].filter(Boolean).join(" · ");
	const sessions = new Set(running.map((row) => row.session?.key)).size;
	const ended = all.length - running.length;
	const troubled = all.filter(failed).length;
	const counts = [
		theme.text(summary ? `${summary} running` : "none running"),
		summary ? theme.dim(`across ${plural(sessions, "session", "sessions")}`) : "",
		troubled ? theme.error(`${troubled} failed or stopped`) : "",
		ended ? theme.muted(`${ended} ended in 24h`) : "",
	].filter(Boolean).join(theme.dim(" · "));
	const filter = chips(JOB_FILTERS, state.filter);
	return `${fit(` ${theme.bold(theme.text("Background work"))}  ${counts}${position ? theme.dim(`   ${position}`) : ""}`, width - visibleWidth(filter) - 1)} ${filter}`;
}

/** `state` carries the cursor and the filter across renders. */
export function renderJobs(ctx: ViewContext, width: number, height: number, state: JobsState = jobsState()): string[] {
	const all = jobRows(ctx);
	const jobs = filterJobs(all, state.filter, ctx.now);
	const lines = [titleBar(ctx, width, "jobs"), summaryLine(all, state, width, ""), ""];
	if (!jobs.length) {
		lines.push(fit(`  ${theme.text(all.length ? `No ${state.filter} work.` : "No background jobs or subagents.")}`, width));
		lines.push(fit(`  ${theme.dim(all.length ? "f shows another filter." : "They appear here while a session's bg_run job or subagent runs, and for a day after it ends.")}`, width));
		return lines.slice(0, Math.max(0, height - 1));
	}

	const wide = width >= 100;
	const widest = width >= 140;
	const kindWidth = 8;
	const ageWidth = 7;
	const cpuWidth = wide ? 6 : 0;
	const memWidth = wide ? 7 : 0;
	const limitWidth = widest ? 23 : 0;
	const exitWidth = 4;
	const gaps = 5 + (wide ? 2 : 0) + (widest ? 1 : 0);
	const longestName = Math.max(0, ...jobs.map((job) => visibleWidth(sessionCell(job))));
	const longestJob = Math.max(0, ...jobs.map((job) => visibleWidth(job.name)));
	// A remote session's label carries its host; a wide page has the room to show it whole.
	let nameWidth = Math.max(8, Math.min(widest ? 30 : 20, longestName));
	let jobWidth = Math.max(8, Math.min(24, longestJob));
	let whatWidth = width - 3 - gaps - kindWidth - ageWidth - cpuWidth - memWidth - limitWidth - exitWidth - nameWidth - jobWidth;
	// WHAT is the point of the list: take room from the names and labels before truncating it.
	if (whatWidth < 12) {
		const shrink = Math.min(12 - whatWidth, jobWidth - 8);
		jobWidth -= shrink;
		whatWidth += shrink;
	}
	if (whatWidth < 12) {
		const shrink = Math.min(12 - whatWidth, nameWidth - 8);
		nameWidth -= shrink;
		whatWidth += shrink;
	}
	whatWidth = Math.max(8, whatWidth);

	const header = [fit("SESSION", nameWidth), fit("KIND", kindWidth), fit("NAME", jobWidth), fitRight("AGE", ageWidth)];
	if (wide) header.push(fitRight("CPU", cpuWidth), fitRight("MEM", memWidth));
	if (widest) header.push(fit("PEAK / LIMIT", limitWidth));
	header.push(fitRight("EXIT", exitWidth), fit("WHAT", whatWidth));
	lines.push(fit(`   ${theme.dim(header.join(" "))}`, width));

	// The list takes the rows it needs, up to a good half of the page; the work under the cursor gets the rest, most of it for its log.
	const available = Math.max(1, height - 1 - lines.length);
	const listRows = available >= INSPECT_MIN_ROWS * 2 ? Math.min(jobs.length, Math.max(4, Math.floor(available * 0.55)), available - INSPECT_MIN_ROWS) : available;
	const inspect = available - listRows >= INSPECT_MIN_ROWS ? available - listRows : 0;
	const window = state.cursor.view(jobs.length, available - inspect, lines.length);
	if (jobs.length > window.end - window.start) lines[1] = summaryLine(all, state, width, `${window.start + 1}–${window.end} of ${jobs.length}`);
	for (let index = window.start; index < window.end; index++) {
		const job = jobs[index];
		const selected = index === state.cursor.index;
		const cells = [
			fit(sessionCell(job), nameWidth),
			fit(job.kind === "job" ? theme.working("job") : theme.indirect("subagent"), kindWidth),
			fit(theme.text(job.name), jobWidth),
			fitRight(theme.muted(ageText(job, ctx.now)), ageWidth),
		];
		if (wide) cells.push(fitRight(job.cpu === undefined ? "" : theme.text(fmtCores(job.cpu)), cpuWidth), fitRight(job.rss === undefined ? "" : theme.text(fmtBytes(job.rss)), memWidth));
		if (widest) cells.push(limitCell(job, limitWidth));
		cells.push(fitRight(job.exitCode === undefined ? "" : (job.exitCode === 0 ? theme.muted : theme.error)(String(job.exitCode)), exitWidth), fit(theme.muted(job.detail ?? "—"), whatWidth));
		const line = `${selected ? theme.accent("▌") : " "}${statusGlyph(job, ctx.spinner)} ${cells.join(" ")}`;
		lines.push(selected ? background(line, width, theme.selected) : fit(line, width));
	}
	const current = jobs[state.cursor.index];
	if (inspect && current) lines.push(...inspector(current, ctx, width, inspect));
	return lines.slice(0, Math.max(0, height - 1));
}

/** What identifies a row as the list changes around it. */
function rowId(row: JobRow): string {
	return `${projectKey(row.host, row.cwd ?? "")}\0${row.id ?? `${row.name}\0${row.startedAt}`}`;
}

export class JobsPage implements Page {
	readonly name = "jobs";
	readonly keys = [["Esc", "back"], ["↑↓", "job"], ["⏎", "log"], ["→", "its session"], ["f", "filter"], ["1-9", "session's work"], ["?", "help"]] as const;
	// The cursor is on a job, not on a session: the session commands do not apply here.
	readonly sessionCommands = false;
	readonly state = jobsState();
	private at?: string;

	private rows(ctx: ViewContext): JobRow[] {
		return filterJobs(jobRows(ctx), this.state.filter, ctx.now);
	}

	render(ctx: ViewContext, width: number, height: number): string[] {
		const index = this.rows(ctx).findIndex((row) => rowId(row) === this.at);
		if (index >= 0) this.state.cursor.to(index);
		return renderJobs(ctx, width, height, this.state);
	}

	private place(index: number, rows: readonly JobRow[]): void {
		const row = rows[Math.max(0, Math.min(rows.length - 1, index))];
		if (!row) return;
		this.state.cursor.to(rows.indexOf(row));
		this.at = rowId(row);
	}

	/** Records every few seconds and the log under the cursor every second, only while this page is shown. */
	tick(host: PageHost): void {
		const ctx = host.context();
		ctx.work.poll(Date.now(), logTarget(this.rows(ctx)[this.state.cursor.index]));
	}

	enter(host: PageHost): void {
		this.tick(host);
	}

	handleInput(data: string, host: PageHost): boolean {
		const state = this.state;
		const ctx = host.context();
		const rows = this.rows(ctx);
		const current = rows[state.cursor.index];
		const up = matchesKey(data, Key.up) || data === "k";
		if (up || matchesKey(data, Key.down) || data === "j") this.place(state.cursor.index + (up ? -1 : 1), rows);
		else if (matchesKey(data, Key.pageUp) || matchesKey(data, Key.pageDown)) this.place(state.cursor.index + (matchesKey(data, Key.pageUp) ? -1 : 1) * state.cursor.stride, rows);
		else if (data === "f") {
			state.filter = JOB_FILTERS[(JOB_FILTERS.indexOf(state.filter) + 1) % JOB_FILTERS.length];
		} else if (/^[1-9]$/.test(data)) {
			// A digit picks a session here as everywhere; the cursor goes to that session's first job.
			const session = ctx.store.bySlot(Number(data));
			if (session) {
				host.select(session);
				const first = rows.findIndex((row) => row.session === session);
				if (first >= 0) this.place(first, rows);
				else host.notify(`${rowLabel(session)} has no background work listed`);
			}
		} else if (matchesKey(data, Key.enter)) {
			const target = logTarget(current);
			if (!current || !target) host.notify(current?.kind === "subagent" ? "A subagent keeps no log file" : "No job under the cursor", true);
			else host.read(`log · ${current.name} · ${current.id}`, () => host.context().work.log(target).text ?? "reading…", true);
		} else if (matchesKey(data, Key.right)) {
			if (!current?.session) host.notify("Its session is no longer open", true);
			else {
				host.select(current.session);
				host.open("detail");
			}
		} else return false;
		this.tick(host);
		return true;
	}

	handleMouse(event: TuiMouseEvent, host: PageHost): boolean {
		const rows = this.rows(host.context());
		if (event.type === "wheel") {
			this.place(this.state.cursor.index + (event.wheelDelta ?? 0), rows);
			return true;
		}
		const hit = listClick(event, this.state.cursor);
		if (!hit) return false;
		if (hit.released) this.place(hit.row, rows);
		return true;
	}
}
