// Background work from the harness's record files (PLAN-7 §7, §11.1): reading them, the monitor that
// polls them, and the jobs page that lists them. The records below have the fields of real ones.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { fleet } from "../scripts/fleet-fixture.ts";
import { filterJobs, jobRows, jobsState, renderJobs } from "../src/dashboard/ui/views/jobs.ts";
import { WorkMonitor } from "../src/manager/jobs/monitor.ts";
import { WORK_LOG_MAX_BYTES, WORK_RECORDS_PER_PROJECT, createWorkReader, workIdentity, workLog, workRecords } from "../src/manager/jobs/records.ts";
import { posixTest } from "./platform.ts";

const test = posixTest("/proc identity and symlinks");

const strip = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "");
const HOUR = 3_600_000;
const GIB = 1024 ** 3;

/** This process as /proc identifies it: what a record's owner must match to count as running. */
function self(): { pid: number; startTime: string } {
	const stat = readFileSync("/proc/self/stat", "utf8");
	return { pid: process.pid, startTime: stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] };
}

function project(t: TestContext): string {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-work-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	mkdirSync(join(root, ".pi", "jobs"), { recursive: true });
	mkdirSync(join(root, ".pi", "subagents", "records"), { recursive: true });
	return root;
}

interface JobFiles {
	name?: string;
	command?: string;
	/** The supervisor that owns it; a dead one by default. */
	owner?: { pid: number; startTime: string };
	exit?: number;
	guard?: Record<string, unknown> | false;
	record?: Record<string, unknown>;
	log?: string;
}

/** A job as the harness leaves it: its record, and its guard, exit code and log when it has them. */
function job(root: string, id: string, startedAt: number, files: JobFiles = {}): void {
	const dir = join(root, ".pi", "jobs");
	const owner = files.owner ?? { pid: 2 ** 22 - 3, startTime: "1" };
	writeFileSync(join(dir, `${id}.json`), JSON.stringify({
		jobId: id, name: files.name ?? "suite", command: files.command ?? "ctest --preset debug", pid: owner.pid, supervisorPid: owner.pid,
		ownership: { kind: "managed-job-supervisor", pid: owner.pid, startTime: owner.startTime }, startedAt: new Date(startedAt).toISOString(),
		managedUsage: { schemaVersion: 2, eligible: true, starts: 1, statusCalls: 0, logCalls: 0, finalCategory: null },
		...files.record,
	}));
	if (files.guard !== false) {
		writeFileSync(join(dir, `${id}.guard.json`), JSON.stringify({
			schemaVersion: 1, supervisorPid: owner.pid, phase: files.exit === undefined ? "running" : "finished", rssLimitBytes: 6 * GIB, rssPollMs: 2000, termGraceMs: 5000,
			currentRssBytes: files.exit === undefined ? 1.5 * GIB : 0, peakRssBytes: 2 * GIB, processGroupMembers: 0, terminationReason: null, signals: [],
			startedAt: new Date(startedAt).toISOString(), ...(files.exit === undefined ? {} : { finishedAt: new Date(startedAt + 60_000).toISOString() }),
			...files.guard,
		}));
	}
	if (files.exit !== undefined) writeFileSync(join(dir, `${id}.exit`), `${files.exit}\n`);
	if (files.log !== undefined) writeFileSync(join(dir, `${id}.log`), files.log);
}

function subagent(root: string, id: string, status: string, at: number, extra: Record<string, unknown> = {}): void {
	writeFileSync(join(root, ".pi", "subagents", "records", `${id}.json`), JSON.stringify({
		id, parentSessionId: "session-1", schemaVersion: 3, role: "coder", status, depth: 1, attempt: 1,
		budget: { maxModelCalls: 8, maxToolCalls: 64, wallClockMs: 480_000 },
		diagnostics: { diagnosticsSchemaVersion: 2, modelCalls: 5, toolCalls: 21, toolFailures: 1 },
		createdAt: new Date(at - 120_000).toISOString(), startedAt: new Date(at - 110_000).toISOString(),
		...(status === "running" || status === "queued" ? {} : { finishedAt: new Date(at).toISOString(), termination: { code: status === "succeeded" ? "submitted" : status, message: "…" } }),
		...extra,
	}));
}

/** A job id as the harness makes them: the start time in base 36, then four hex digits. */
const id = (startedAt: number, suffix = "0a1b") => `job-${startedAt.toString(36)}-${suffix}`;

test("a long-running subagent stays ahead of recent completions and expires only after it ends", (t) => {
	const root = project(t);
	const now = Date.now();
	const old = now - 72 * HOUR;
	const file = join(root, ".pi", "subagents", "records", "sub_long.json");
	subagent(root, "sub_long", "running", old, { owner: self(), budget: null });
	utimesSync(file, new Date(old), new Date(old));
	assert.equal(workRecords(root, old)[0]?.outcome, "running");
	for (let i = 0; i < WORK_RECORDS_PER_PROJECT; i++) subagent(root, `sub_finished_${i}`, "succeeded", now - 1000 - i);
	assert.equal(workRecords(root, now)[0]?.id, "sub_long");
	subagent(root, "sub_long", "succeeded", now);
	const [completed] = workRecords(root, now);
	assert.equal(completed.id, "sub_long");
	assert.equal(completed.outcome, "succeeded");
	assert.equal(workRecords(root, now + 23 * HOUR)[0]?.id, "sub_long");
	assert.deepEqual(workRecords(root, now + 25 * HOUR), []);
});

test("confirmed live work survives a full page of newer orphans, including jobs without exits", (t) => {
	const root = project(t);
	const now = Date.now();
	subagent(root, "sub_quiet", "running", now - 72 * HOUR, { owner: self() });
	assert.equal(workRecords(root, now)[0]?.id, "sub_quiet");
	const staleOwner = { pid: process.pid, startTime: "previous-process" };
	for (let i = 0; i < WORK_RECORDS_PER_PROJECT; i++) {
		subagent(root, `sub_orphan_${i}`, "running", now - 1000 - i, { owner: staleOwner });
	}
	assert.equal(workRecords(root, now)[0]?.id, "sub_quiet");
	for (let i = 0; i < WORK_RECORDS_PER_PROJECT; i++) job(root, id(now - i), now - i, { owner: staleOwner });
	const rows = workRecords(root, now);
	assert.equal(rows.length, WORK_RECORDS_PER_PROJECT);
	assert.equal(rows[0].id, "sub_quiet");
	assert.ok(rows.slice(1).every(row => row.outcome === "unknown"));
});

test("a full watch list still discovers new writes immediately and scans the quiet archive", (t) => {
	const root = project(t);
	const now = Date.now();
	const owner = self();
	function live(id: string, started: number, modified: number) {
		subagent(root, id, "running", started, { owner });
		const at = new Date(modified);
		utimesSync(join(root, ".pi", "subagents", "records", `${id}.json`), at, at);
	}
	for (let i = 0; i < WORK_RECORDS_PER_PROJECT * 4; i++) live(`sub_watch_${i}`, now - 10000 - i, now - 10000 - i);
	live("sub_cold", now - 10, now - 72 * HOUR);
	assert.equal(workRecords(root, now).length, WORK_RECORDS_PER_PROJECT);
	live("sub_new", now, now);
	assert.equal(workRecords(root, now)[0].id, "sub_new");
	for (let i = 0; i < 8; i++) workRecords(root, now);
	assert.deepEqual(workRecords(root, now).slice(0, 2).map(row => row.id), ["sub_new", "sub_cold"]);
});

test("a simulated future poll cannot expire a child that just finished for the live reader", (t) => {
	const root = project(t);
	const now = Date.now();
	const future = createWorkReader();
	subagent(root, "sub_flip", "running", now, { owner: self() });
	assert.equal(workRecords(root, now)[0]?.outcome, "running");
	subagent(root, "sub_flip", "succeeded", now);
	assert.deepEqual(future(root, now + 72 * HOUR), []);
	assert.equal(workRecords(root, now)[0]?.outcome, "succeeded");
	assert.equal(workRecords(root, now + 24 * HOUR)[0]?.id, "sub_flip");
	assert.deepEqual(workRecords(root, now + 24 * HOUR + 1), []);
});

test("job records are read as the harness left them: running, exit 0, exit 139, stopped by the guard, without a guard, and orphaned", (t) => {
	const root = project(t);
	const now = Date.now();
	job(root, id(now - 600_000, "0001"), now - 600_000, { name: "running-build", owner: self() });
	job(root, id(now - 500_000, "0002"), now - 500_000, { name: "passed", exit: 0 });
	job(root, id(now - 400_000, "0003"), now - 400_000, { name: "crashed", exit: 139 });
	job(root, id(now - 300_000, "0004"), now - 300_000, { name: "too-big", exit: 137, guard: { terminationReason: "rss-limit", peakRssBytes: 6 * GIB } });
	job(root, id(now - 200_000, "0005"), now - 200_000, { name: "stopped", exit: 143, record: { killedAt: new Date(now - 190_000).toISOString() }, guard: { terminationReason: "explicit-stop" } });
	job(root, id(now - 100_000, "0006"), now - 100_000, { name: "no-guard", exit: 1, guard: false });
	job(root, id(now - 50_000, "0007"), now - 50_000, { name: "orphan" });
	job(root, id(now - 40_000, "0008"), now - 40_000, { name: "never-started", record: { spawnError: "spawn EAGAIN" } });
	job(root, id(now - 30_000, "0009"), now - 30_000, { name: "tidy", exit: 0, guard: { terminationReason: "descendant-cleanup" } });
	writeFileSync(join(root, ".pi", "jobs", `${id(now - 20_000, "000a")}.json`), "{ not json");

	const records = new Map(workRecords(root, now).map((record) => [record.name, record]));
	assert.equal(records.size, 9, "a record that does not parse is skipped");
	const running = records.get("running-build")!;
	assert.deepEqual([running.outcome, running.rss, running.peakRss, running.rssLimit, running.finishedAt, running.exitCode], ["running", 1.5 * GIB, 2 * GIB, 6 * GIB, undefined, undefined]);
	assert.equal(running.startedAt, new Date(now - 600_000).getTime());
	assert.equal(running.detail, "ctest --preset debug");
	const passed = records.get("passed")!;
	assert.deepEqual([passed.outcome, passed.exitCode, passed.finishedAt, passed.rss], ["succeeded", 0, now - 500_000 + 60_000, undefined]);
	assert.deepEqual([records.get("crashed")!.outcome, records.get("crashed")!.exitCode], ["failed", 139]);
	assert.deepEqual([records.get("too-big")!.outcome, records.get("too-big")!.reason, records.get("too-big")!.exitCode], ["stopped", "memory limit", 137]);
	assert.deepEqual([records.get("stopped")!.outcome, records.get("stopped")!.reason], ["stopped", "stopped"]);
	const bare = records.get("no-guard")!;
	assert.deepEqual([bare.outcome, bare.exitCode, bare.peakRss, bare.rssLimit], ["failed", 1, undefined, undefined], "what the guard would say is unknown, not zero");
	assert.ok(bare.finishedAt !== undefined && Math.abs(bare.finishedAt - now) < 60_000, "without a guard the exit file's time is when it ended");
	assert.deepEqual([records.get("orphan")!.outcome, records.get("orphan")!.reason], ["unknown", "supervisor gone, no exit code"]);
	assert.deepEqual([records.get("never-started")!.outcome, records.get("never-started")!.reason], ["failed", "spawn EAGAIN"]);
	assert.deepEqual([records.get("tidy")!.outcome, records.get("tidy")!.reason], ["succeeded", undefined], "cleaning up a finished command's children is not a stop");
});

test("subagent records give every status its outcome, with the budget used and the session that started it", (t) => {
	const root = project(t);
	const now = Date.now();
	subagent(root, "sub_ok", "succeeded", now - 1000);
	subagent(root, "sub_failed", "failed", now - 2000, { termination: { code: "tool_failure", message: "…" } });
	subagent(root, "sub_slow", "timed_out", now - 3000);
	subagent(root, "sub_cancelled", "cancelled", now - 4000);
	subagent(root, "sub_live", "running", now, { owner: self(), task: "Review\t the\nparser\x1b[2J" });
	subagent(root, "sub_waiting", "queued", now, { owner: self() });
	subagent(root, "sub_lost", "running", now, { owner: { pid: 2 ** 22 - 3, startTime: "1" } });
	subagent(root, "sub_future", "paused-for-review", now);
	const records = new Map(workRecords(root, now).map((record) => [record.id, record]));
	assert.deepEqual([...records.values()].map((record) => record.kind), Array(8).fill("subagent"));
	const outcome = (name: string) => [records.get(name)!.outcome, records.get(name)!.reason];
	assert.deepEqual(outcome("sub_ok"), ["succeeded", undefined]);
	assert.deepEqual(outcome("sub_failed"), ["failed", "tool_failure"]);
	assert.deepEqual(outcome("sub_slow"), ["failed", "timed_out"]);
	assert.deepEqual(outcome("sub_cancelled"), ["stopped", "cancelled"]);
	assert.deepEqual(outcome("sub_live"), ["running", undefined]);
	assert.deepEqual(outcome("sub_waiting"), ["running", "queued"]);
	assert.deepEqual(outcome("sub_lost"), ["unknown", "owner gone, not settled"]);
	assert.deepEqual(outcome("sub_future"), ["unknown", "paused-for-review"], "a status this version does not know is unknown, in the harness's word");
	const live = records.get("sub_live")!;
	assert.equal(live.detail, "Review the parser", "a task is one line without control sequences");
	assert.deepEqual(live.budget, { modelCalls: [5, 8], toolCalls: [21, 64] });
	assert.equal(live.sessionId, "session-1");
	assert.equal(live.name, "coder");
	assert.equal(live.finishedAt, undefined);
	assert.equal(records.get("sub_ok")!.finishedAt, now - 1000);
});

test("a cold scan discovers old live work in bounded pages without permanently ignoring an orphan", (t) => {
	const root = project(t);
	const now = Date.now();
	const old = now - 48 * HOUR;
	const dir = join(root, ".pi", "subagents", "records");
	for (let i = 0; i < WORK_RECORDS_PER_PROJECT * 3; i++) {
		subagent(root, `sub_done_${i}`, "succeeded", old);
		utimesSync(join(dir, `sub_done_${i}.json`), new Date(old), new Date(old));
	}
	for (const [id, owner] of [["sub_active", self()], ["sub_orphan", { pid: 2 ** 22 - 3 }], ["sub_unowned", undefined]] as const) {
		subagent(root, id, "running", old - HOUR, { owner });
		utimesSync(join(dir, `${id}.json`), new Date(old - HOUR), new Date(old - HOUR));
	}
	assert.deepEqual(workRecords(root, now), [], "a cold poll does not open the entire archive");
	for (let i = 0; i < 3; i++) workRecords(root, now);
	assert.deepEqual(workRecords(root, now).map(record => record.id), ["sub_active"]);
	subagent(root, "sub_orphan", "failed", now);
	assert.deepEqual(workRecords(root, now).map(record => record.outcome), ["running", "failed"]);
});

test("a project's jobs are bounded: a day of them, the newest fifty, chosen before any is opened", (t) => {
	const root = project(t);
	const now = Date.now();
	const dir = join(root, ".pi", "jobs");
	for (let index = 0; index < 60; index++) {
		const started = now - (index + 1) * 60_000;
		job(root, id(started, index.toString(16).padStart(4, "0")), started, { name: `job-${index}`, exit: 0 });
		utimesSync(join(dir, `${id(started, index.toString(16).padStart(4, "0"))}.exit`), new Date(started), new Date(started));
	}
	const old = now - 30 * HOUR;
	job(root, id(old, "ffff"), old, { name: "yesterday", exit: 0 });
	utimesSync(join(dir, `${id(old, "ffff")}.exit`), new Date(old), new Date(old));
	// A job that started days ago and still runs is listed: its age is not when it ended.
	job(root, id(now - 72 * HOUR, "eeee"), now - 72 * HOUR, { name: "long-runner", owner: self() });
	writeFileSync(join(dir, "notes.json"), "{}");
	writeFileSync(join(dir, `${id(now, "dddd")}.launch.json`), "{}");

	const records = workRecords(root, now);
	assert.equal(records.length, WORK_RECORDS_PER_PROJECT);
	assert.equal(records[0].name, "long-runner", "what may still run comes before what ended");
	assert.deepEqual(records.slice(1, 4).map((record) => record.name), ["job-0", "job-1", "job-2"], "then the newest");
	assert.ok(!records.some((record) => record.name === "yesterday" || record.name === "job-55"));
	// What was too old stays out without being looked at again; what ended is read once.
	writeFileSync(join(dir, `${id(old, "ffff")}.exit`), "0\n");
	writeFileSync(join(dir, `${id(now - 60_000, "0000")}.json`), "{ rewritten badly");
	const again = workRecords(root, now);
	assert.ok(!again.some((record) => record.name === "yesterday"));
	assert.equal(again[1].name, "job-0", "a record that ended is not opened a second time");
});

test("a job's log is read from its end, sanitized, and only from the project's jobs directory", (t) => {
	const root = project(t);
	const now = Date.now();
	const first = id(now - 1000, "0001");
	job(root, first, now - 1000, { exit: 0, log: `${Array.from({ length: 5000 }, (_, index) => `line ${index + 1}`).join("\n")}\n\x1b[2J\x1b]0;stolen\x07last \x1b[31mred\x1b[0m line\n` });
	const whole = workLog(root, first, WORK_LOG_MAX_BYTES);
	assert.ok(!/[\x00-\x08\x0b-\x1f\x7f]/.test(whole), "no control character reaches a terminal");
	assert.match(whole, /line 5000\nlast red line\n$/);
	const tail = workLog(root, first, 100);
	assert.ok(tail.length <= 100 && /^line \d+\n/.test(tail), "a cut log starts at a whole line");
	assert.ok(workLog(root, first, 10 * 1024 * 1024).length <= WORK_LOG_MAX_BYTES, "never more than the limit, whatever is asked");

	const outside = join(root, "secret.txt");
	writeFileSync(outside, "do not read me");
	const linked = id(now - 2000, "0002");
	job(root, linked, now - 2000, { exit: 0 });
	symlinkSync(outside, join(root, ".pi", "jobs", `${linked}.log`));
	assert.throws(() => workLog(root, linked, 1000), /not in the project's jobs directory/, "a symlink out of the directory is refused");
	for (const bad of ["../secret", "/etc/passwd", `${first}/../../secret`, "secret.txt", "job-../x-0001", ""]) assert.throws(() => workLog(root, bad, 1000), /not a job id/, `refuses ${JSON.stringify(bad)}`);
	assert.throws(() => workLog(root, id(now, "9999"), 1000), /ENOENT/);
	assert.throws(() => workLog(join(root, "missing"), first, 1000), /ENOENT/);

	assert.deepEqual(workIdentity("job", join(root, ".pi", "jobs", `${first}.json`)), { name: "suite", detail: "ctest --preset debug" });
	assert.deepEqual(workIdentity("job", join(root, "nothing.json")), { name: undefined, detail: undefined });
});

test("the monitor reads records and the log only when polled, at their own pace, and only for open sessions' projects", (t) => {
	const root = project(t);
	const other = project(t);
	const now = Date.now();
	const done = id(now - 5000, "0001");
	job(root, done, now - 5000, { name: "finished", exit: 0, log: "first line\n" });
	job(other, id(now - 5000, "0002"), now - 5000, { name: "elsewhere", exit: 0, log: "elsewhere\n" });
	const ctx = fleet(now);
	const session = ctx.store.rows.get("101")!;
	ctx.store.setState(101, { ...session.bridge!, cwd: root });
	const monitor = new WorkMonitor({ store: ctx.store, remotes: ctx.remotes });
	assert.deepEqual(monitor.recordsOf(undefined, root), [], "nothing is read before a viewer polls");
	const target = { cwd: root, id: done };
	monitor.poll(now, target);
	assert.deepEqual(monitor.recordsOf(undefined, root).map((record) => record.name), ["finished"]);
	assert.deepEqual(monitor.recordsOf(undefined, other), [], "a project without an open session is not read");
	assert.equal(monitor.log(target).text, "first line\n");

	job(root, id(now - 1000, "0003"), now - 1000, { name: "later", exit: 1 });
	writeFileSync(join(root, ".pi", "jobs", `${done}.log`), "first line\nsecond line\n");
	monitor.poll(now + 500, target);
	assert.equal(monitor.log(target).text, "first line\n", "the log is read once a second");
	monitor.poll(now + 1000, target);
	assert.equal(monitor.log(target).text, "first line\nsecond line\n");
	assert.equal(monitor.recordsOf(undefined, root).length, 1, "records every five seconds");
	monitor.poll(now + 5000, target);
	assert.deepEqual(monitor.recordsOf(undefined, root).map((record) => record.name), ["later", "finished"]);

	assert.deepEqual(monitor.log({ cwd: other, id: done }), {}, "another job's log is not this one's");
	monitor.poll(now + 6000, { cwd: other, id: id(now - 5000, "0002") });
	assert.deepEqual(monitor.log({ cwd: other, id: id(now - 5000, "0002") }), { text: undefined, error: "no open session in this project" });
	monitor.poll(now + 7000, { cwd: root, id: id(now, "9999") });
	assert.equal(monitor.log({ cwd: root, id: id(now, "9999") }).error, "no log file");
	// The session leaves: its project is no longer listed.
	ctx.store.bye(101, "quit");
	monitor.poll(now + 20_000);
	assert.deepEqual(monitor.recordsOf(undefined, root), []);
});

test("the jobs page lists running and ended work with its status, exit code, memory against its limit and budget", () => {
	const ctx = fleet();
	const all = jobRows(ctx);
	assert.deepEqual(all.map((row) => [row.outcome, row.name]), [
		["running", "asan-suite"], ["running", "coder"], ["running", "translate-fr-de"], ["running", "translate-es-it"],
		["failed", "debug-suite"], ["succeeded", "hlod-bake"], ["failed", "reviewer"], ["stopped", "fuzz-parser"], ["succeeded", "glossary"],
	], "running work in session order, then what ended, newest first; a record of running work is not listed twice");
	assert.deepEqual(filterJobs(all, "running", ctx.now).length, 4);
	assert.deepEqual(filterJobs(all, "recent", ctx.now).map((row) => row.name), ["asan-suite", "coder", "translate-fr-de", "translate-es-it", "debug-suite", "hlod-bake"], "running and the last hour");
	assert.deepEqual(filterJobs(all, "failed", ctx.now).map((row) => row.name), ["debug-suite", "reviewer", "fuzz-parser"]);

	for (const [width, height] of [[80, 24], [100, 30], [140, 40], [212, 50]]) {
		const lines = renderJobs(ctx, width, height, jobsState());
		assert.ok(lines.length <= height - 1);
		for (const line of lines) assert.ok(visibleWidth(line) <= width, `${width}×${height}: ${strip(line)}`);
	}
	const page = strip(renderJobs(ctx, 212, 50, jobsState()).join("\n"));
	assert.match(page, /Background work +3 jobs · 1 subagent running · across 2 sessions · 3 failed or stopped · 5 ended in 24h/);
	assert.match(page, /^▌⠹ 5 GatticLang@bigbox03 +job +asan-suite +12m +0\.4c +1\.1G +━+╸?━* 5\.8\/6\.0G +ctest --preset asan/m, "a running job: live CPU and memory, and its peak against the guard's limit");
	assert.match(page, /^ ⠹ 5 GatticLang@bigbox03 +subagent +coder +4m12s +0\.9c +640M +3\/8 calls · 21\/64 tools /m, "a subagent: its budget");
	assert.match(page, /^ ✖ 5 GatticLang@bigbox03 +job +debug-suite +6m00s +━+╸?━* 2\.2\/6\.0G +139 ctest --preset debug/m, "a failed job keeps its exit code");
	assert.match(page, /^ ✔ 1 HavenCity +job +hlod-bake +41m +━+╸?━* 3\.2\/6\.0G +0 /m);
	assert.match(page, /^ ⚠ 5 GatticLang@bigbox03 +job +fuzz-parser +1h00m +━+ 6\.0\/6\.0G +143 /m, "one stopped by its guard");
	assert.match(page, /^ ✖ 5 GatticLang@bigbox03 +subagent +reviewer +4m00s +8\/8 calls · 40\/64 tools /m);
	assert.match(page, /── asan-suite · job-asansuite-0a1b · running 12m · 5 GatticLang@bigbox03 · \/home\/rob\/dev\/GatticLang/);
	assert.match(page, /^ CMD +ctest --preset asan/m);
	assert.match(page, /^ MEMORY +now 1\.1G +peak 5\.8G of the 6\.0G limit .* cpu 0\.4c/m);

	// A job that ends leaves the samples; its record keeps it listed, with how it ended.
	const session = ctx.store.rows.get("bigbox03:301")!;
	session.resources = { ...session.resources!, background: session.resources!.background.filter((work) => work.label !== "asan-suite") };
	const records = ctx.work.recordsOf("bigbox03", "/home/rob/dev/GatticLang").map((record) => (record.name === "asan-suite" ? { ...record, outcome: "failed" as const, exitCode: 1, finishedAt: ctx.now - 1000, rss: undefined } : record));
	ctx.work.apply("bigbox03", ["/home/rob/dev/GatticLang"], records);
	const after = jobRows(ctx);
	assert.deepEqual(after.filter((row) => row.name === "asan-suite").map((row) => [row.outcome, row.exitCode, row.cpu]), [["failed", 1, undefined]]);
	assert.equal(after.findIndex((row) => row.name === "asan-suite"), 3, "first among what ended");
	assert.match(strip(renderJobs(ctx, 212, 50, jobsState()).join("\n")), /^ ✖ 5 GatticLang@bigbox03 +job +asan-suite +11m +━+╸?━* 5\.8\/6\.0G +1 ctest --preset asan/m);
});

test("the jobs page shows the end of the log of the job under its cursor, and follows it", () => {
	const ctx = fleet();
	const target = { host: "bigbox03", cwd: "/home/rob/dev/GatticLang", id: "job-asansuite-0a1b" };
	const reading = strip(renderJobs(ctx, 150, 40, jobsState()).join("\n"));
	assert.match(reading, /^ LOG +reading… +⏎ full screen$/m, "until the log was read it is not shown as empty");
	const log = Array.from({ length: 200 }, (_, index) => `[15:${String(index % 60).padStart(2, "0")}] test ${index + 1}/200 ok`).join("\n");
	ctx.work.applyLog(target, `${log}\n`);
	const lines = renderJobs(ctx, 150, 40, jobsState()).map(strip);
	const title = lines.findIndex((line) => /^ LOG +last \d+ lines · following +⏎ full screen$/.test(line));
	assert.ok(title > 0);
	assert.match(lines.at(-1) ?? "", /test 200\/200 ok/, "the last line of the log is the last line of the page");
	assert.equal(lines.length, 39, "the log fills the page");
	const shown = lines.length - 1 - title;
	assert.match(lines[title], new RegExp(`last ${shown} lines`));
	assert.match(lines[title + 1], new RegExp(`test ${200 - shown + 1}/200 ok`));
	ctx.work.applyLog(target, `${log}\n[16:00] done\n`);
	assert.match(renderJobs(ctx, 150, 40, jobsState()).map(strip).at(-1) ?? "", /\[16:00\] done/, "a line the job printed since is the new last line");

	// A subagent keeps no log.
	const onSubagent = jobsState();
	onSubagent.cursor.to(1);
	assert.match(strip(renderJobs(ctx, 150, 40, onSubagent).join("\n")), /^ BUDGET +3\/8 model calls · 21\/64 tool calls *\n LOG +a subagent keeps no log file/m);
});
