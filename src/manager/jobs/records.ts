// What GatPi-Harness leaves in a project about its background work: a `bg_run` job's record, exit
// code, memory guard and log under `.pi/jobs`, and a subagent's record under `.pi/subagents/records`.
// The files are the harness's: they are only read, a missing or unexpected field is unknown, and a
// file that does not parse is skipped. The one reader, for this machine's dashboard and for a relay.
import { closeSync, fstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { processIdentity } from "../recovery.ts";
import { safeLine, safeText } from "../text.ts";

export interface WorkRecord {
	kind: "job" | "subagent";
	/** `job-mx22pd4l-1828` or `sub_2f141f15bbc7`. */
	id: string;
	/** The project the record was found in. */
	cwd: string;
	/** The job's name, or the subagent's role. */
	name: string;
	/** The job's command, or the subagent's task. */
	detail?: string;
	/** For a subagent, the session that started it. A job's record does not name its session. */
	sessionId?: string;
	/** Epoch ms. */
	startedAt: number;
	/** Absent while it runs, and when the harness did not record an end. */
	finishedAt?: number;
	outcome: "running" | "succeeded" | "failed" | "stopped" | "unknown";
	/** Jobs that exited. */
	exitCode?: number;
	/** Why it was stopped or failed, in the harness's words. */
	reason?: string;
	/** Jobs: memory of the job's processes now and at their peak, and the limit their guard enforces. */
	rss?: number;
	peakRss?: number;
	rssLimit?: number;
	/** Subagents: model and tool calls used of those allowed. */
	budget?: { modelCalls: [used: number, max: number]; toolCalls: [used: number, max: number] };
}

/** Finished work is listed for this long. */
export const WORK_RETENTION_MS = 24 * 3_600_000;
/** Records listed per project, newest first. */
export const WORK_RECORDS_PER_PROJECT = 50;
/** The end of a log that is read. */
export const WORK_LOG_MAX_BYTES = 64 * 1024;

const NAME_LIMIT = 120;
const DETAIL_LIMIT = 2000;
/** The harness's job ids: `job-<start time in base 36>-<four hex digits>`. */
const JOB_ID = /^job-([0-9a-z]+)-[0-9a-f]{4}$/;
const SUBAGENT_ID = /^sub_[0-9a-zA-Z_-]+$/;

type Json = Record<string, unknown>;

function readJson(path: string): Json | undefined {
	try {
		const value: unknown = JSON.parse(readFileSync(path, "utf8"));
		return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : undefined;
	} catch {
		return undefined;
	}
}

function object(value: unknown): Json {
	return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {};
}

function text(value: unknown, limit: number): string | undefined {
	if (typeof value !== "string" || !value) return undefined;
	const line = safeLine(value);
	return line ? (line.length > limit ? `${line.slice(0, limit - 1)}…` : line) : undefined;
}

function count(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function time(value: unknown): number | undefined {
	const at = typeof value === "string" ? Date.parse(value) : Number.NaN;
	return Number.isFinite(at) ? at : undefined;
}

function mtime(path: string): number | undefined {
	try {
		return statSync(path).mtimeMs;
	} catch {
		return undefined;
	}
}

/** Whether `pid` still is the process that started at `startTime` (clock ticks since boot, as /proc reports it). */
function sameProcess(pid: unknown, startTime: unknown): boolean {
	if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return false;
	const identity = processIdentity(pid);
	if (identity === undefined || identity === null) return false;
	if (startTime === undefined || startTime === null) return true;
	// A Windows identity is the creation time; a record written on Linux names start ticks instead,
	// so on Windows only liveness is provable for it.
	if (identity.startsWith("win32:")) return true;
	return identity.endsWith(`:${startTime}`);
}

/** A job's name and command, or a subagent's role and task, from its record file: what a running one is labelled with. */
export function workIdentity(kind: WorkRecord["kind"], recordFile: string, limits: { name: number; detail: number } = { name: NAME_LIMIT, detail: DETAIL_LIMIT }): { name?: string; detail?: string } {
	const record = readJson(recordFile) ?? {};
	return kind === "job" ? { name: text(record.name, limits.name), detail: text(record.command, limits.detail) } : { name: text(record.role, limits.name), detail: text(record.task, limits.detail) };
}

function jobRecord(dir: string, cwd: string, id: string, hasExit: boolean): WorkRecord | undefined {
	const record = readJson(join(dir, `${id}.json`));
	if (!record) return undefined;
	const guard = readJson(join(dir, `${id}.guard.json`)) ?? {};
	const started = time(record.startedAt) ?? Number.parseInt(JOB_ID.exec(id)![1], 36);
	const base: WorkRecord = {
		kind: "job", id, cwd,
		name: text(record.name, NAME_LIMIT) ?? id,
		detail: text(record.command, DETAIL_LIMIT),
		startedAt: started,
		outcome: "unknown",
		rss: count(guard.currentRssBytes),
		peakRss: count(guard.peakRssBytes),
		rssLimit: count(guard.rssLimitBytes) || undefined,
	};
	if (!hasExit) {
		const spawnError = text(record.spawnError, NAME_LIMIT);
		if (spawnError) return { ...base, outcome: "failed", reason: spawnError };
		const ownership = object(record.ownership);
		if (sameProcess(record.pid, ownership.startTime)) return { ...base, outcome: "running", reason: guard.phase === "queued" || guard.phase === "starting" ? "queued" : undefined };
		// Its supervisor is gone and left no exit code: how it ended is not known.
		return { ...base, rss: undefined, reason: record.killedAt ? "stopped" : "supervisor gone, no exit code" };
	}
	let exitCode: number | undefined;
	try {
		const code = Number(readFileSync(join(dir, `${id}.exit`), "utf8").trim());
		exitCode = Number.isInteger(code) ? code : undefined;
	} catch {}
	const finishedAt = time(guard.finishedAt) ?? mtime(join(dir, `${id}.exit`));
	const termination = text(guard.terminationReason, NAME_LIMIT);
	const stopped = termination === "rss-limit" ? "memory limit" : termination === "explicit-stop" || record.killedAt ? "stopped" : undefined;
	return { ...base, rss: undefined, finishedAt, exitCode, outcome: stopped ? "stopped" : exitCode === 0 ? "succeeded" : exitCode === undefined ? "unknown" : "failed", reason: stopped };
}

const SUBAGENT_OUTCOME: Record<string, WorkRecord["outcome"]> = { created: "running", queued: "running", running: "running", succeeded: "succeeded", failed: "failed", timed_out: "failed", cancelled: "stopped" };

function subagentCandidate(file: string, cwd: string, now: number): Candidate | undefined {
	const record = readJson(file);
	const id = typeof record?.id === "string" && SUBAGENT_ID.test(record.id) ? record.id : undefined;
	if (!record || !id) return undefined;
	const status = typeof record.status === "string" ? record.status : "";
	let outcome = SUBAGENT_OUTCOME[status] ?? "unknown";
	const owner = object(record.owner);
	// A record still marked running whose owner is gone was never settled.
	const orphaned = outcome === "running" && owner.pid !== undefined && !sameProcess(owner.pid, owner.startTime);
	if (orphaned) outcome = "unknown";
	const startedAt = time(record.startedAt) ?? time(record.createdAt) ?? mtime(file) ?? 0;
	const live = outcome === "running" && owner.pid !== undefined && status !== "created";
	if (outcome === "running" && !live && now - startedAt > WORK_RETENTION_MS) return undefined;
	const budget = object(record.budget);
	const used = object(record.diagnostics);
	const [maxModel, maxTools] = [count(budget.maxModelCalls), count(budget.maxToolCalls)];
	const termination = object(record.termination);
	const work: WorkRecord = {
		kind: "subagent", id, cwd,
		name: text(record.role, NAME_LIMIT) ?? id,
		detail: text(record.task, DETAIL_LIMIT),
		sessionId: typeof record.parentSessionId === "string" ? record.parentSessionId : undefined,
		startedAt,
		finishedAt: outcome === "running" ? undefined : time(record.finishedAt),
		outcome,
		reason: orphaned ? "owner gone, not settled" : outcome === "running" ? (status === "running" ? undefined : status) : outcome === "succeeded" ? undefined : text(termination.code, NAME_LIMIT) ?? (status || undefined),
		budget: maxModel !== undefined && maxTools !== undefined ? { modelCalls: [count(used.modelCalls) ?? 0, maxModel], toolCalls: [count(used.toolCalls) ?? 0, maxTools] } : undefined,
	};
	return { id, at: work.finishedAt ?? startedAt, live, settled: work.finishedAt !== undefined, record: work };
}

interface Candidate {
	id: string;
	/** When it ended, or while it may still run, when it started. */
	at: number;
	live: boolean;
	settled: boolean;
	record?: WorkRecord;
}

function names(dir: string): string[] {
	try {
		return readdirSync(dir);
	} catch {
		return [];
	}
}

interface ProjectScan {
	expired: Set<string>;
	settledRecords: Map<string, WorkRecord>;
	running: Set<string>;
	offset: number;
}

/** Expiry is irreversible within a reader. Independent clocks need independent readers. */
export function createWorkReader() {
	const projects = new Map<string, ProjectScan>();
	return (cwd: string, now: number): WorkRecord[] => {
		let scan = projects.get(cwd);
		if (!scan) {
			scan = { expired: new Set(), settledRecords: new Map(), running: new Set(), offset: 0 };
			projects.set(cwd, scan);
		}
		return readWorkRecords(cwd, now, scan);
	};
}

export const workRecords = createWorkReader();

/**
 * The newest records of project `cwd`: what runs, and what ended in the last 24 hours, at most
 * WORK_RECORDS_PER_PROJECT. A job's exit file signals completion; a subagent's
 * state lives inside its record, so classify it before applying the cap.
 */
function readWorkRecords(cwd: string, now: number, scan: ProjectScan): WorkRecord[] {
	const jobs = join(cwd, ".pi", "jobs");
	const subagents = join(cwd, ".pi", "subagents", "records");
	const { expired, settledRecords } = scan;
	function forget(id: string) {
		expired.add(id);
		settledRecords.delete(id);
	}
	const page = WORK_RECORDS_PER_PROJECT;
	const openJobs: { id: string; at: number }[] = [];
	const candidates: Candidate[] = [];
	const jobFiles = new Set(names(jobs));
	for (const name of jobFiles) {
		const id = name.endsWith(".json") ? name.slice(0, -5) : "";
		const match = JOB_ID.exec(id);
		if (!match || expired.has(id)) continue;
		const settled = jobFiles.has(`${id}.exit`);
		// An ended job by when it ended; one without an exit code by its guard's last word, or by its start (in its id).
		const at = settled ? mtime(join(jobs, `${id}.exit`)) : Math.max(mtime(join(jobs, `${id}.guard.json`)) ?? 0, Number.parseInt(match[1], 36));
		if (at === undefined || now - at > WORK_RETENTION_MS) forget(id);
		else if (settled) candidates.push({ id, at, settled, live: false });
		else openJobs.push({ id, at });
	}
	// No exit file is not proof of liveness. Check at most one page of jobs.
	for (const { id, at } of openJobs.sort((a, b) => b.at - a.at).slice(0, page)) {
		const record = jobRecord(jobs, cwd, id, false);
		if (record) candidates.push({ id, at, settled: false, live: record.outcome === "running", record });
	}
	const tracked: string[] = [];
	const unread: { id: string; at: number }[] = [];
	for (const name of names(subagents)) {
		const id = name.endsWith(".json") ? name.slice(0, -5) : "";
		if (!SUBAGENT_ID.test(id) || expired.has(id)) continue;
		const record = settledRecords.get(id);
		if (record?.finishedAt !== undefined) {
			if (now - record.finishedAt > WORK_RETENTION_MS) forget(id);
			else candidates.push({ id, at: record.finishedAt, settled: true, live: false, record });
		} else if (scan.running.has(id)) tracked.push(id);
		else unread.push({ id, at: mtime(join(subagents, name)) ?? 0 });
	}
	// Keep the two-page read budget. Even with a full tracked page, reserve
	// half the remaining reads for new writes and half for the quiet archive.
	unread.sort((a, b) => b.at - a.at);
	const remaining = 2 * page - tracked.length;
	const fresh = Math.ceil(remaining / 2);
	const start = fresh + scan.offset < unread.length ? fresh + scan.offset : fresh;
	const end = start + remaining - fresh;
	const selected = unread.slice(0, fresh).concat(unread.slice(start, end));
	scan.offset = end < unread.length ? end - fresh : 0;
	for (const id of tracked.concat(selected.map(item => item.id))) {
		const candidate = subagentCandidate(join(subagents, `${id}.json`), cwd, now);
		if (!candidate?.record || candidate.id !== id) continue;
		if (!candidate.live && now - candidate.at > WORK_RETENTION_MS) {
			// An orphan can still be reconciled. Only terminal records are immutable.
			if (candidate.settled) forget(id);
			continue;
		}
		if (candidate.settled) settledRecords.set(id, candidate.record);
		candidates.push(candidate);
	}
	const records: WorkRecord[] = [];
	scan.running.clear();
	candidates.sort((a, b) => Number(b.live) - Number(a.live) || Number(a.settled) - Number(b.settled) || b.at - a.at);
	for (const candidate of candidates.slice(0, page)) {
		const record = candidate.record ?? settledRecords.get(candidate.id) ?? jobRecord(jobs, cwd, candidate.id, true);
		if (!record) continue;
		if (record.kind === "job" && record.finishedAt !== undefined) settledRecords.set(candidate.id, record);
		if (record.kind === "subagent" && candidate.live) scan.running.add(record.id);
		records.push(record);
	}
	return records;
}

/**
 * The end of a job's log, at most `maxBytes` of it, without terminal control sequences.
 * Confined to `<cwd>/.pi/jobs/<id>.log`: the id is a job id, and the file's real path lies in that directory.
 */
export function workLog(cwd: string, id: string, maxBytes: number): string {
	if (!JOB_ID.test(id)) throw new Error("not a job id");
	const dir = realpathSync(join(cwd, ".pi", "jobs"));
	const file = realpathSync(join(dir, `${id}.log`));
	if (dirname(file) !== dir || basename(file) !== `${id}.log` || !file.startsWith(`${dir}${sep}`)) throw new Error("the log is not in the project's jobs directory");
	const limit = Math.max(0, Math.min(maxBytes, WORK_LOG_MAX_BYTES));
	const descriptor = openSync(file, "r");
	try {
		const size = fstatSync(descriptor).size;
		const start = Math.max(0, size - limit);
		const buffer = Buffer.alloc(size - start);
		const read = readSync(descriptor, buffer, 0, buffer.length, start);
		const tail = buffer.subarray(0, read).toString("utf8");
		// A cut log starts inside a line (and maybe inside a character): begin at the next whole line.
		return safeText(start > 0 ? tail.slice(tail.indexOf("\n") + 1) : tail);
	} finally {
		closeSync(descriptor);
	}
}
