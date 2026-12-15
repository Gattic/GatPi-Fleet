// Run Harness's real RPC editing fixture and read its live projects with this Fleet checkout.
// Usage: node scripts/delegation-smoke.ts <GatPi-Harness checkout>
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { createWorkReader, workRecords } from "../src/manager/jobs/records.ts";

const HOUR = 3_600_000;
const RECOVERY = "recover an interrupted verifier in a new session";
const HAPPY = "happy path";
const COMMAND = "node --test test/version.test.js";

interface Observation {
	running: Set<string>;
	longRunning: boolean;
}

// Keep the child running the original fixture, including its assertions and teardown.
// The scenario completion lines are emitted after journal closure, before process exit
// removes the projects. Only inspect settled evidence at that boundary.
function checkProject(repo: string, scenario: string, seen: Observation): void {
	const dir = join(repo, ".pi", "subagents");
	const rows = workRecords(repo, Date.now());
	assert.deepEqual(rows.map(row => row.name).sort(), ["coder", "patch-reviewer", "researcher"], `${scenario}: expected all three roles in Fleet`);
	assert.ok(seen.longRunning, `${scenario}: missing live child at simulated +72h`);
	const records = rows.map(row => JSON.parse(readFileSync(join(dir, "records", `${row.id}.json`), "utf8")));
	const verifier = records.find(record => record.role === "patch-reviewer");
	assert.ok(verifier, "missing durable verifier record");
	const runId = verifier.metadata.swarmRunId;
	const digest = verifier.metadata.swarmCandidateDigest;
	assert.ok(digest, "verifier must be bound to a candidate");
	const journal = join(repo, ".pi", "swarm", "runs", runId, "events.jsonl");
	const events = readFileSync(journal, "utf8").trim().split("\n").map(line => JSON.parse(line));
	const entries = (type: string) => events.filter(event => event.type === type).map(event => event.payload);
	assert.equal(entries("run.recovered").length, scenario === RECOVERY ? 1 : 0, `${scenario}: unexpected recovery count`);
	const settlements = entries("attempt.settled");
	assert.equal(settlements.length, 3, "each child must settle exactly once");
	const receipts = new Set<string>();
	for (const [i, row] of rows.entries()) {
		const record = records[i];
		const result = JSON.parse(readFileSync(join(dir, "results", `${row.id}.json`), "utf8"));
		assert.ok(seen.running.has(row.id), `Fleet never observed ${row.name} running`);
		assert.equal(row.outcome, "succeeded");
		assert.equal(row.sessionId, record.parentSessionId);
		assert.equal(row.finishedAt, Date.parse(record.finishedAt));
		assert.ok(Number.isFinite(Date.parse(record.processClosedAt)), `${row.name}: missing process closure`);
		assert.equal(record.metadata.swarmRunId, runId);
		assert.equal(record.status, row.outcome);
		assert.equal(result.status, row.outcome);
		assert.equal(result.subagentId, row.id);
		assert.ok(record.receiptId && record.receiptId === result.receiptId, `${row.name}: result receipt mismatch`);
		const matching = settlements.filter(item => item.subagentId === row.id && item.attemptId === record.metadata.swarmAttemptId);
		assert.equal(matching.length, 1, `${row.name}: missing or duplicate settlement`);
		assert.equal(matching[0].receiptId, record.receiptId);
		assert.equal(matching[0].resultStatus, row.outcome);
		receipts.add(record.receiptId);
		if (record === verifier) assert.deepEqual(result.submitted_result.verification.testCommands, [COMMAND]);
	}
	assert.equal(receipts.size, 3, "receipt reused across children");

	const verdicts = entries("verification.recorded").filter(item => item.candidateDigest === digest);
	assert.equal(verdicts.length, 1, "expected one verdict for the seeded candidate");
	const [verdict] = verdicts;
	assert.equal(verdict.verifierAttemptId, verifier.metadata.swarmAttemptId);
	assert.equal(verdict.outcome, "passed");
	assert.ok(verdict.checks.length > 0);
	assert.deepEqual(verdict.testCommands, [COMMAND]);
	const artifacts = entries("artifact.registered");
	assert.ok(artifacts.some(item => item.type === "evidence_packet"));
	const patch = artifacts.find(item => item.type === "proposed_patch");
	assert.equal(patch?.changedPaths.length, 2, "missing two-file proposal");
	const receipt = artifacts.find(item => item.type === "verification_receipt" && item.artifactId === verdict.artifactId);
	assert.equal(receipt?.artifact.candidateDigest, digest);
	assert.deepEqual(receipt.artifact.testCommands, verdict.testCommands);

	// Move the reader clock, never the machine clock or Harness's files. Check each
	// record against its own completion, not the start of the project or the run.
	const retention = createWorkReader();
	const times = rows.flatMap(row => [row.finishedAt! + 24 * HOUR, row.finishedAt! + 24 * HOUR + 1]);
	for (const now of new Set(times.sort((a, b) => a - b))) {
		const expected = rows.filter(row => now - row.finishedAt! <= 24 * HOUR).map(row => row.id);
		assert.deepEqual(retention(repo, now).map(row => row.id), expected, "retention must start at each child's finish time");
	}
	console.log(`PASS ${scenario} (${runId}): 3 live → settled, 3 receipts, verified patch and commands, +72h live and 24h retention`);
}

async function run(harness: string, root: string): Promise<void> {
	const future = createWorkReader();
	const projects = new Map<string, Observation>();
	const checked = new Set<string>();
	const pending = new Set([RECOVERY, HAPPY]);
	function observe() {
		for (const name of readdirSync(root)) {
			if (!name.startsWith("pi-swarm-e2e-repo-")) continue;
			const repo = join(root, name);
			if (checked.has(repo)) continue;
			const seen = projects.get(repo) ?? { running: new Set<string>(), longRunning: false };
			projects.set(repo, seen);
			const now = Date.now();
			const rows = workRecords(repo, now);
			for (const row of rows) {
				if (row.outcome !== "running" || row.reason) continue;
				seen.running.add(row.id);
				// A child can settle between reads. The future clock cannot expire
				// the live reader's rows, and another child can still prove liveness.
				if (!seen.longRunning) {
					seen.longRunning = future(repo, now + 72 * HOUR).some(item => item.id === row.id && item.outcome === "running");
				}
			}
		}
	}

	const child = spawn(process.execPath, ["tests/swarm-e2e-real-rpc.test.js"], {
		cwd: harness, stdio: ["ignore", "pipe", "inherit"], timeout: 300_000,
		env: {
			PATH: process.env.PATH, HOME: root, TMPDIR: root, LC_ALL: "C.UTF-8",
			PI_OFFLINE: "1", PI_TELEMETRY: "0", PI_SUBAGENT_RPC_COMMAND: process.env.PI_SUBAGENT_RPC_COMMAND,
		},
	});
	const stop = () => child.kill("SIGTERM");
	process.on("SIGINT", stop);
	process.on("SIGTERM", stop);
	let failure: unknown;
	let passed = false;
	// On a Fleet assertion failure let Harness finish closing its detached children
	// and worktrees before the outer cleanup removes the private temp root.
	function inspect(scenario?: string) {
		if (failure || !pending.size) return;
		try {
			observe();
			if (!scenario || !pending.has(scenario)) return;
			const ready = [...projects].filter(([, seen]) => seen.running.size > 0);
			assert.equal(ready.length, 1, `${scenario}: expected one observed project`);
			const [[repo, seen]] = ready;
			checkProject(repo, scenario, seen);
			projects.delete(repo);
			checked.add(repo);
			pending.delete(scenario);
		} catch (error) { failure = error; }
	}
	const timer = setInterval(inspect, 40);
	try {
		createInterface({ input: child.stdout }).on("line", line => {
			console.log(line);
			if (line === "swarm-e2e-real-rpc tests passed") passed = true;
			inspect(line.split(":", 1)[0]);
		});
		const [code, signal] = await once(child, "close");
		assert.equal(code, 0, `Harness RPC fixture failed (${signal ?? code})`);
		assert.ok(passed, "Harness RPC fixture did not run to completion; check pi and the POSIX shell");
		if (failure) throw failure;
		assert.equal(pending.size, 0, `Missing scenarios: ${[...pending].join(", ")}`);
	} finally {
		clearInterval(timer);
		process.off("SIGINT", stop);
		process.off("SIGTERM", stop);
	}
}

const [checkout] = process.argv.slice(2);
if (!checkout || process.argv.length !== 3) throw new Error("usage: node scripts/delegation-smoke.ts <GatPi-Harness checkout>");
const harness = resolve(checkout);
const fixture = join(harness, "tests", "swarm-e2e-real-rpc.test.js");
assert.ok(statSync(fixture, { throwIfNoEntry: false })?.isFile(), `Missing Harness fixture: ${fixture}`);
const root = mkdtempSync(join(resolve(tmpdir()), "pi-dash-delegation-"));
try {
	await run(harness, root);
} finally {
	rmSync(root, { recursive: true, force: true });
	assert.ok(!existsSync(root), `Smoke fixtures remain at ${root}`);
	console.log(`Removed smoke fixtures: ${root}`);
}
