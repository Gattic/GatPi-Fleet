// A synthetic fleet for render tests, the render benchmark and the README screenshots: nine sessions
// on ten machines (some with a GPU, one offline), six quota accounts, a 300-entry roadmap, twenty
// tool runs and background work. Everything is relative to `now`, so a fixed clock gives fixed frames.
import { createHash } from "node:crypto";
import { GpuMonitor } from "../src/manager/collectors/gpu.ts";
import type { MachineInfo } from "../src/manager/collectors/machine.ts";
import { QuotaMonitor } from "../src/manager/collectors/quota.ts";
import type { Background, ResourceSample } from "../src/manager/collectors/procs.ts";
import { ContextWindows } from "../src/manager/context/windows.ts";
import { WorkMonitor } from "../src/manager/jobs/monitor.ts";
import type { WorkRecord } from "../src/manager/jobs/records.ts";
import { MemoryMonitor } from "../src/manager/memory/monitor.ts";
import { MEMORY_FACETS, type MemoryPage, type MemoryRow } from "../src/manager/memory/query.ts";
import { ResponseIndex } from "../src/manager/memory/responses.ts";
import { type SessionRow, Store } from "../src/manager/model/store.ts";
import { RemoteHost } from "../src/manager/remote/host.ts";
import type { FileUsage } from "../src/manager/usage/types.ts";
import { UsageIndex } from "../src/manager/usage/usage-index.ts";
import { memoriesState, memoryQuery } from "../src/dashboard/ui/views/memories.ts";
import { type ContextBreakdown, emptyUsage, type PlanSnapshot, type RoadmapEntry, type SessionState, type ToolRun } from "../src/protocol/index.ts";

/** The clock of the pinned frames: a Thursday afternoon, UTC. */
export const FLEET_NOW = Date.UTC(2026, 0, 15, 15, 23);

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
const MINUTE = 60_000;
const HOUR = 3_600_000;

export const FLEET_HOSTS = ["bigbox03", "bigbox00", "bigbox01", "bigbox02", "bigbox04", "home", "spark0", "spark1", "spark2"] as const;

/** Small deterministic generator, so series and usage look alive and never change. */
function random(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let value = Math.imul(state ^ (state >>> 15), 1 | state);
		value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
		return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
	};
}

/** Six milestones of fifty entries each: items, their nested roadmaps, and one more level under most goals. */
export function largeRoadmap(): PlanSnapshot {
	const titles = ["Authoritative specification and reproducible foundation", "Complete language front end", "Memory and resource safety", "Native execution pipeline", "Language ecosystem", "Conformance and delivery"];
	const current = "3.1.5.1.2";
	const entries: RoadmapEntry[] = [];
	const statusOf = (path: string, leaf: boolean): string => {
		const milestone = Number(path.split(".")[0]);
		if (milestone < 3) return path === "2.1.7.1.3" ? "verified" : "done";
		if (milestone > 3) return path === "4.1.2" ? "blocked" : path === "5.1.3" ? "skipped" : "pending";
		if (current === path || current.startsWith(`${path}.`)) return "active";
		const goal = Number(path.split(".")[2] ?? 0);
		if (goal < 5) return "done";
		if (goal === 5) return Number(path.split(".")[4]) < 2 ? "done" : "pending";
		return goal === 9 && leaf ? "paused" : "pending";
	};
	titles.forEach((title, index) => {
		const milestone = String(index + 1);
		entries.push({ kind: "item", path: milestone, title, status: statusOf(milestone, false), notes: [] });
		entries.push({ kind: "roadmap", path: `${milestone}.1`, title: `${title} goals`, status: statusOf(`${milestone}.1`, false), notes: [] });
		for (let goal = 1; goal <= 12; goal++) {
			const path = `${milestone}.1.${goal}`;
			const nested = goal <= 9;
			entries.push({ kind: "item", path, title: `Goal ${milestone}.${goal}: ${["specify", "implement", "verify", "document"][goal % 4]} ${title.toLowerCase()}`, status: statusOf(path, !nested), notes: path === "4.1.2" ? ["Waiting for an independent reviewer"] : [] });
			if (!nested) continue;
			entries.push({ kind: "roadmap", path: `${path}.1`, title: `Goal ${milestone}.${goal} steps`, status: statusOf(`${path}.1`, false), notes: [] });
			for (let step = 1; step <= 3; step++) {
				const stepPath = `${path}.1.${step}`;
				entries.push({ kind: "item", path: stepPath, title: `${["Inspect", "Change", "Verify"][step - 1]} step ${step} of goal ${milestone}.${goal}`, status: statusOf(stepPath, true), notes: stepPath === current ? ["ASan 16/16 after two contention timeouts rerun serially"] : [] });
			}
		}
	});
	const leaves = entries.filter((entry) => entry.kind === "item" && !entries.some((other) => other.path.startsWith(`${entry.path}.`)));
	const active = ["3", "3.1.5", current].map((path) => entries.find((entry) => entry.path === path)!);
	return {
		title: "GatticLang complete C++23/LLVM compiler and language implementation",
		lifecycle: "active",
		complete: leaves.filter((entry) => entry.status === "done" || entry.status === "verified").length,
		total: leaves.length,
		blocked: 1,
		milestones: titles.map((title, index) => ({ title, status: index < 2 ? "done" : index === 2 ? "active" : "pending", path: String(index + 1) })),
		activePath: active.map(({ title, status, path }) => ({ title, status, path })),
		viewer: { id: "roadmap-fleet", updatedAt: new Date(FLEET_NOW - 12_000).toISOString(), outcomes: { complete: 2, total: 6, blocked: 1 }, entries, totalEntries: entries.length },
	};
}

function smallPlan(title: string, leaf: string, complete: number, total: number): PlanSnapshot {
	return { title, lifecycle: "active", complete, total, blocked: 0, milestones: [{ title: "Build", status: "done" }, { title: leaf, status: "active" }], activePath: [{ title: leaf, status: "active", path: "2" }] };
}

/** Twenty runs, oldest first: one cut at the bridge's limit, one that failed, one printing terminal controls, the newest still running. */
export function toolRuns(now: number): ToolRun[] {
	const commands = ["git status --short", "ctest --preset debug -R decimal", "sed -n '2160,2200p' src/mir/lower.cpp", "./build/debug/gattic t/rfz5.gat", "cmake --build build -j8"];
	return Array.from({ length: 20 }, (_, index): ToolRun => {
		const startedAt = now - (20 - index) * 90_000;
		const name = index % 5 === 2 ? "read" : index % 7 === 3 ? "edit" : "bash";
		const detail = name === "bash" ? `cd /home/rob/dev/GatticLang && ${commands[index % commands.length]}` : name === "read" ? "docs/STATUS.md" : "src/mir/lower.cpp";
		const args = name === "bash" ? { command: detail, timeout: 600 } : { path: detail };
		const run: ToolRun = { id: `call-${index}`, name, detail, arguments: JSON.stringify(args), startedAt };
		if (index === 19) return run;
		const result = index === 4
			? `${"x".repeat(3999)}…`
			: index === 9
				? "\x1b[2J\x1b[H\x1b]0;stolen title\x07\x1b[31mred\x1b[0m line\nsecond line"
				: index === 16
					? "error: t/rfz5.gat:12:4: destructor order violates E_MOVE_REQUIRED"
					: `Test project /home/rob/dev/GatticLang/build/debug\n100% tests passed, 0 tests failed out of ${30 + index}\nTotal Test time (real) = ${(index * 2.3).toFixed(2)} sec`;
		return { ...run, endedAt: startedAt + (index % 4 === 1 ? 41_000 : 400), isError: index === 16, result };
	});
}

function breakdown(now: number, tokens: number, window: number, history: number[]): ContextBreakdown {
	const parts = { system: Math.round(tokens * 0.4), tools: Math.round(tokens * 0.07), injected: Math.round(tokens * 0.03), user: Math.round(tokens * 0.02), assistant: Math.round(tokens * 0.24), toolResults: Math.round(tokens * 0.22), summary: Math.round(tokens * 0.02) };
	const sum = Object.values(parts).reduce((total, value) => total + value, 0);
	return { parts, unattributed: tokens - sum, totalBasis: "measured", imageTokens: 1200, counts: { user: 6, assistant: 88, toolResults: 88, injected: 12, imageBlocks: 1 }, compactAt: window - 16_384, history, at: now };
}

function resources(next: () => number, cpu: number, mem: number, background: Background[] = []): ResourceSample {
	const indirect = cpu * next();
	return {
		directCpu: cpu - indirect, indirectCpu: indirect, directMem: mem * 0.6, indirectMem: mem * 0.4, directGpuMem: 0, indirectGpuMem: 0, childProcesses: indirect > 0.2 ? 2 : 0, background,
		consumers: [
			{ kind: "process", label: "cc1plus -O2 src/mir/lower.cpp", cpu: indirect, rss: mem * 0.35 },
			{ kind: "self", label: "pi (self)", cpu: cpu - indirect, rss: mem * 0.6 },
			{ kind: "unit", label: "run-p360222.scope ctest", cpu: 0.02, rss: mem * 0.05 },
		],
	};
}

/** What the two busy projects left in their records: the running work with its guard's figures, and what ended today. */
function workRecords(now: number): WorkRecord[] {
	const lang = "/home/rob/dev/GatticLang";
	const mell = "/home/rob/dev/mell";
	const limit = 6 * GIB;
	return [
		{ kind: "job", id: "job-asansuite-0a1b", cwd: lang, name: "asan-suite", detail: "ctest --preset asan", startedAt: now - 12 * MINUTE, outcome: "running", rss: 1.1 * GIB, peakRss: 5.8 * GIB, rssLimit: limit },
		{ kind: "subagent", id: "sub_coder", cwd: lang, name: "coder", detail: "Implement the destructor ordering test", sessionId: "session-301", startedAt: now - 252_000, outcome: "running", budget: { modelCalls: [3, 8], toolCalls: [21, 64] } },
		{ kind: "job", id: "job-debugsuite-0a1b", cwd: lang, name: "debug-suite", detail: "ctest --preset debug", startedAt: now - 50 * MINUTE, finishedAt: now - 44 * MINUTE, outcome: "failed", exitCode: 139, peakRss: 2.2 * GIB, rssLimit: limit },
		{ kind: "job", id: "job-fuzz-0a1b", cwd: lang, name: "fuzz-parser", detail: "./tools/fuzz.sh parser 3600", startedAt: now - 5 * HOUR, finishedAt: now - 4 * HOUR, outcome: "stopped", exitCode: 143, reason: "memory limit", peakRss: limit, rssLimit: limit },
		{ kind: "subagent", id: "sub_reviewer", cwd: lang, name: "reviewer", detail: "Review the decimal conversion for overflow", sessionId: "session-301", startedAt: now - 3 * HOUR, finishedAt: now - 3 * HOUR + 4 * MINUTE, outcome: "failed", reason: "timed_out", budget: { modelCalls: [8, 8], toolCalls: [40, 64] } },
		{ kind: "job", id: "job-translatefrde-0a1b", cwd: mell, name: "translate-fr-de", detail: "python tools/translate.py --pair fr-de --resume", startedAt: now - 3 * 24 * HOUR, outcome: "running", rss: 1.1 * GIB, peakRss: 2.1 * GIB, rssLimit: limit },
		{ kind: "job", id: "job-translateesit-0a1b", cwd: mell, name: "translate-es-it", detail: "python tools/translate.py --pair es-it --resume", startedAt: now - 3 * 24 * HOUR, outcome: "running", rss: 0.9 * GIB, peakRss: 1.4 * GIB, rssLimit: limit },
		{ kind: "job", id: "job-glossary-0a1b", cwd: mell, name: "glossary", detail: "python tools/glossary.py --check", startedAt: now - 9 * HOUR, finishedAt: now - 9 * HOUR + 90_000, outcome: "succeeded", exitCode: 0, peakRss: 300 * MIB, rssLimit: limit },
	];
}

export interface Fleet {
	store: Store;
	remotes: Map<string, RemoteHost>;
	usage: UsageIndex;
	windows: ContextWindows;
	quota: QuotaMonitor;
	gpu: GpuMonitor;
	work: WorkMonitor;
	memories: MemoryMonitor;
	localName: string;
	localMachine: MachineInfo;
	now: number;
	spinner: string;
	selected: SessionRow;
}

/** What the harness remembers about GatticLang: its objectives and architecture, verification runs, file changes and the session's turns. */
export function memoryPage(now: number): MemoryPage {
	const rows: MemoryRow[] = [];
	const add = (type: MemoryRow["type"], title: string, content: string, minutes: number, extra: Partial<MemoryRow> = {}) =>
		rows.push({
			id: `mem_${type}_${(0x1ab68af + rows.length * 0x9e3779).toString(16).slice(0, 8)}`, type, title, content, tags: [], paths: [], symbols: [],
			createdAt: now - minutes * MINUTE, updatedAt: now - minutes * MINUTE, recalls: 0, confidence: 0.45, verification: "inferred", source: "pi-message", architectureWeight: 0.25, speculative: false, ...extra,
		});
	const objective = (content: string, minutes: number, recalls: number) => add("strategic", "User objective", content, minutes, { tags: ["objective"], source: "pi-input", confidence: 0.58, architectureWeight: 0.37, recalls, recalledAt: now - Math.max(1, minutes - 2) * MINUTE });
	objective("Continue with the implementation in full. Do not stop per increment, that is just a way to organize yourself.", 21, 4);
	objective("Make BigDecimal text conversion round-trip exactly, and keep the ASan suite green while you do.", 3 * 60, 9);
	objective("Move semantics for fields: a moved-from field must not be destroyed twice. Add the regression tests first.", 26 * 60, 14);
	add("semantic", "Reasoning runtime architecture", "Model-side reasoning via src/reasoning-runtime.js is canonical. Obsolete internal role-orchestration error records should not be used as context.", 40 * 24 * 60, { tags: ["architecture", "reasoning-runtime"], source: "reasoning-cleanup", confidence: 0.95, verification: "verified", architectureWeight: 0.93, recalls: 318, recalledAt: now - 21 * MINUTE });
	add("semantic", "Ownership invariant", "Every value has exactly one owner. A move transfers ownership and leaves the source unusable; the destructor runs once, when the owner's scope ends. Borrows must not outlive the owner.", 12 * 24 * 60, { tags: ["architecture", "invariant"], source: "user", confidence: 0.9, verification: "verified", architectureWeight: 0.9, recalls: 57, recalledAt: now - 3 * 60 * MINUTE });
	add("procedural", "Automatic verification completed", "cmake --build build -j8 && ctest --preset asan: 212/212 passed in 6m12s after the BigDecimal change. No leaks, no use-after-move reports.", 34, { tags: ["verification"], source: "verification-adapter", confidence: 0.8, verification: "verified", recalls: 2, recalledAt: now - 30 * MINUTE });
	add("procedural", "Automatic verification failed", "ctest --preset debug: 211/212 passed. dtor.early_return failed with exit 139 (SIGSEGV) in Scope::unwind after a moved-from field was destroyed twice.", 27 * 60, { tags: ["verification"], source: "verification-adapter", confidence: 0.7, verification: "corroborated", recalls: 6, recalledAt: now - 25 * 60 * MINUTE });
	add("procedural", "Release checklist", "Tag only from main. Run the conformance suite on all three targets, regenerate the specification PDF, then publish the tarball and its checksums.", 9 * 24 * 60, { tags: ["workflow"], source: "user", confidence: 0.85, verification: "corroborated", recalls: 11, recalledAt: now - 2 * 24 * 60 * MINUTE });
	add("semantic", "Planned: incremental compilation", "Module interfaces may be cached by content hash so unchanged modules are not re-checked. Not designed yet.", 6 * 24 * 60, { tags: ["architecture"], source: "pi-input", confidence: 0.4, verification: "speculative", speculative: true, architectureWeight: 0.75 });
	const files = ["src/runtime/bigdecimal.cpp", "src/sema/moves.cpp", "tests/runtime/decimal_text.cpp", "src/runtime/scope.cpp", "docs/spec/ownership.md", "src/codegen/dtor.cpp"];
	const replies = [
		"BigDecimal now formats through one routine, and parsing its output gives back the same value, trailing zeros included. Next: the ASan run.",
		"The double destroy is in Scope::unwind: it still visits a field after a move. Sema now marks moved-from fields, and unwind skips them.",
		"Added dtor.early_return and dtor.moved_field as regression tests first; both fail on main with exit 139, as the report says.",
		"ctest --preset asan passes 212 of 212. No leaks and no use-after-move reports; the decimal round-trip cases are among them.",
		"Updated docs/spec/ownership.md: a moved-from value is unusable and is not destroyed again. The examples compile as written.",
	];
	for (let index = 0; index < 55; index++) {
		const minutes = 36 + index * 47;
		if (index % 3 === 0) {
			const file = files[(index / 3) % files.length];
			add("episodic", `File changed: ${file}`, `${file} changed: +${12 + (index % 7) * 9} -${3 + (index % 5) * 4} lines. Anchors re-resolved; the edit applied cleanly.`, minutes, { tags: ["file-change"], paths: [file], source: "anchoring-adapter", confidence: 0.6, verification: "corroborated" });
		} else {
			// The harness keeps a turn's hash; its text comes from the session log, except for the oldest turns, whose log is gone.
			const text = replies[index % replies.length];
			const kept = `Assistant response metadata; sha256=${createHash("sha256").update(text).digest("hex")}; chars=${text.length}; lines=1; bytes=${Buffer.byteLength(text)}`;
			add("episodic", "Assistant turn", kept, minutes, { tags: ["assistant-turn"], recalls: index % 4 === 1 ? 1 : 0, recalledAt: index % 4 === 1 ? now - (minutes - 1) * MINUTE : undefined, response: { chars: text.length, lines: 1, ...(index < 50 ? { text } : {}) } });
		}
	}
	rows.sort((a, b) => b.updatedAt - a.updatedAt);
	const facets: MemoryPage["facets"] = { type: [], verification: [], source: [], tag: [] };
	for (const facet of MEMORY_FACETS) {
		const counts = new Map<string, number>();
		for (const row of rows) for (const value of facet === "tag" ? row.tags : [row[facet]]) counts.set(value, (counts.get(value) ?? 0) + 1);
		facets[facet] = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([value, count]) => ({ value, count }));
	}
	return { savedAt: now - 21 * MINUTE, total: rows.length, skipped: 0, matched: rows.length, facets, offset: 0, rows };
}

/** What a machine of the fleet is: the big boxes are x86 servers, the sparks ARM machines with one GPU. */
function machine(now: number, arm: boolean, days: number): MachineInfo {
	return arm
		? { os: "Ubuntu 24.04.3 LTS", kernel: "Linux 6.11.0-1016-nvidia", arch: "aarch64", cpu: "", bootedAt: now - days * 24 * HOUR }
		: { os: "Debian GNU/Linux 13 (trixie)", kernel: "Linux 6.12.48+deb13-amd64", arch: "x86_64", cpu: "AMD EPYC 7543P 32-Core Processor", bootedAt: now - days * 24 * HOUR };
}

function hosts(now: number): Map<string, RemoteHost> {
	const idle = { onState() {}, onBye() {}, onDisconnect() {}, onIncompatible() {}, onUsage() {}, onLost() {} };
	const remotes = new Map(FLEET_HOSTS.map((name) => [name as string, new RemoteHost(name, idle, ["true"])]));
	const vitals: Record<string, [cpu: number, used: number, total: number, gpu?: [use: number, used: number, total: number]]> = {
		bigbox03: [0.25, 8.0, 63], bigbox00: [0.0, 2.9, 55], bigbox01: [0.01, 9.3, 77], bigbox02: [0.25, 2.6, 55], bigbox04: [0.01, 12, 94],
		home: [0.08, 3.9, 63], spark0: [0.14, 115, 123, [0.62, 98, 123]], spark1: [0.14, 114, 123, [0.03, 96, 123]],
	};
	for (const [name, remote] of remotes) {
		const host = vitals[name];
		if (!host) {
			remote.status = { kind: "offline", since: now - 3 * HOUR, error: "ssh: connect to host spark2 port 22: Connection timed out" };
			continue;
		}
		remote.status = { kind: "online", since: now - HOUR, hostname: name };
		const [cpu, used, total, gpu] = host;
		remote.machine = machine(now, gpu !== undefined, 12);
		remote.vitals = { host: { cpu, cores: 32, memUsed: used * GIB, memTotal: total * GIB, load1: cpu * 32 }, gpu: gpu && { utilization: gpu[0], memUsed: gpu[1] * GIB, memTotal: gpu[2] * GIB, names: ["NVIDIA GB10"] } };
	}
	return remotes;
}

function quotas(now: number): QuotaMonitor {
	const quota = new QuotaMonitor("/nonexistent", "/nonexistent");
	quota.providers = ["openai-codex", "anthropic", "xai", "openai-codex-account-2", "openai", "github-copilot"];
	quota.readings.set("openai-codex", { fetchedAt: now, windows: [{ label: "5h", usedPercent: 83, resetAt: now + 134 * MINUTE }, { label: "7d", usedPercent: 96, resetAt: now + 67 * HOUR }] });
	quota.readings.set("anthropic", { fetchedAt: now, windows: [{ label: "5h", usedPercent: 12, resetAt: null }, { label: "7d", usedPercent: 40, resetAt: now + 87 * HOUR }] });
	quota.readings.set("xai", { fetchedAt: now, windows: [{ label: "7d", usedPercent: 1, resetAt: now + 124 * HOUR }] });
	quota.readings.set("openai-codex-account-2", { fetchedAt: now - 9 * HOUR, windows: [{ label: "7d", usedPercent: 55, resetAt: now + 30 * HOUR }] });
	quota.cooldowns = [{ provider: "xai", until: now + 12 * MINUTE }];
	return quota;
}

function usageIndex(now: number, next: () => number): UsageIndex {
	const usage = new UsageIndex({ sessionRoot: "", cachePath: "", retentionMs: 0, onUpdate: () => {} });
	const hours = (cost: number, model: string, spread: number): FileUsage["hours"] => {
		const result: FileUsage["hours"] = {};
		for (let index = 0; index < spread; index++) {
			const amount = cost * (0.3 + next());
			result[String(Math.floor((now - index * 5 * HOUR) / HOUR))] = { [model]: { tokens: amount * 2.4e6, cost: model.startsWith("local/") ? 0 : amount, cacheRead: amount * 2.1e6, prompt: amount * 2.3e6 } };
		}
		return result;
	};
	const file = (sessionId: string, cwd: string, cost: number, model: string, spread: number, firstPrompt?: string): FileUsage => ({ path: `/sessions/${sessionId}.jsonl`, kind: "session", sessionId, cwd, firstPrompt, size: 1, mtimeMs: now - spread * HOUR, offset: 1, hours: hours(cost, model, spread) });
	const opus = "anthropic/claude-opus-5-5";
	usage.apply({ scanned: true, durationMs: 0, removed: [], changed: [
		file("session-101", "/home/rob/dev/HavenCity", 9, opus, 20),
		file("session-102", "/home/rob/dev/GatPi-Fleet", 2, "openai-codex/gpt-6-astra", 12),
		file("session-103", "/home/rob/dev/GatPi-Harness", 4, opus, 30),
		file("ended-1", "/home/rob/dev/ShredRun", 6, opus, 9, "I just pulled the latest changes. Rebuild and run the suite"),
		file("ended-2", "/home/rob/dev/gattic-web", 1.2, "xai/grok-4.7", 6, "We want to add an articles/ endpoint"),
		{ ...file("sub-1", "/home/rob/dev/HavenCity", 0.4, opus, 3), kind: "subagent", sessionId: undefined, parentSessionId: "session-101" },
	] });
	usage.applyRemote("home", { reset: true, scanned: true, removed: [], changed: [file("session-201", "/home/rob/dev/Play2Train", 11, opus, 28), file("ended-3", "/home/rob/dev/PloppyPals", 3, opus, 14, "The colors of the game are off")] });
	usage.applyRemote("bigbox03", { reset: true, scanned: true, removed: [], changed: [file("session-301", "/home/rob/dev/GatticLang", 21, opus, 33), file("session-302", "/home/rob/dev/mell", 3, "local/DeepSeek-V4.1-Flash-1017", 30)] });
	usage.applyRemote("bigbox04", { reset: true, scanned: true, removed: [], changed: [file("session-401", "/home/rob/dev/LocalCI", 0.9, "openai-codex/gpt-6-astra", 5)] });
	usage.applyRemote("spark0", { reset: true, scanned: false, removed: [], changed: [file("session-501", "/home/rob/dev/train", 0.2, opus, 2)] });
	for (const name of ["bigbox00", "bigbox01", "bigbox02", "spark1"]) usage.applyRemote(name, { reset: true, scanned: true, removed: [], changed: [] });
	return usage;
}

/** Build the fleet at `now`. With a mocked clock (`Date.now() === now`) every frame of it is reproducible. */
export function fleet(now: number = FLEET_NOW): Fleet {
	const next = random(7);
	const store = new Store(() => {});
	store.host = { cpu: 0.34, cores: 8, memUsed: 8.3 * GIB, memTotal: 15 * GIB, load1: 2.7 };
	store.gpu = { utilization: 0, memUsed: 3 * MIB, memTotal: 4 * GIB, names: ["NVIDIA GeForce GTX 1050"], processes: new Map() };
	for (let index = 0; index < 180; index++) {
		store.hostCpu.push(0.2 + next() * 0.3);
		store.hostMem.push(0.55);
		store.gpuUtil.push(0);
	}

	const base = (pid: number, name: string, overrides: Partial<SessionState>): SessionState => ({
		pid, sty: `${pid - 2}.pi-${name}-1ea5af33`, window: "0", cwd: `/home/rob/dev/${name}`, sessionId: `session-${pid}`, instanceId: `instance-${pid}`,
		model: "anthropic/claude-opus-5-5", thinking: "xhigh", phase: "idle", phaseSince: now - 20 * MINUTE, lastEventAt: now - 2000,
		usage: { direct: { ...emptyUsage(), tokens: pid * 90_000, cost: pid / 7, input: pid * 5000, cacheRead: pid * 80_000 }, indirect: emptyUsage() },
		usageMinutes: Array.from({ length: 12 }, (_, index) => ({ minute: Math.floor(now / MINUTE) - index, tokens: Math.round(next() * 40_000), cost: next() * 0.4 })),
		tools: [], timeline: [{ at: now - 50 * MINUTE, state: "working" }, { at: now - 31 * MINUTE, state: "waiting" }, { at: now - 20 * MINUTE, state: "working" }],
		models: [], asks: [], prompts: [], slashCommands: [], memoryWriter: true,
		lastPrompt: "Continue with the implementation in full. Do not stop per increment, that is just a way to organize yourself.",
		...overrides,
	});
	const context = (percent: number, window = 262_144) => {
		const tokens = Math.round((window * percent) / 100);
		const history = Array.from({ length: 24 }, (_, index) => Math.round(index < 9 ? tokens * 0.5 + index * 9000 : tokens * 0.45 + ((index - 9) * (tokens * 0.55)) / 14));
		return { tokens, window, percent, breakdown: breakdown(now, tokens, window, history) };
	};
	const working = (activity: SessionState["activity"]): Partial<SessionState> => ({ phase: "working", phaseSince: now - 5 * MINUTE, activity });
	const job = (label: string, detail: string, minutes: number): Background => ({ kind: "job", id: `job-${label.replace(/[^a-z]/g, "")}-0a1b`, label, detail, startedAt: now - minutes * MINUTE, cpu: 0.4, rss: 1.1 * GIB });

	const sessions: [pid: number, host: string | undefined, name: string, state: Partial<SessionState>, cpu: number, mem: number, background?: Background[]][] = [
		[101, undefined, "HavenCity", { ...working({ kind: "model", since: now - 282_000 }), plan: smallPlan("HavenCity streaming", "Implement Plan 2 — per-cell HLOD proxies", 14, 31), context: context(58) }, 1.5, 749 * MIB],
		[102, undefined, "GatPi-Fleet", { ...working({ kind: "thinking", since: now - 25_000 }), plan: smallPlan("Provider quotas", "Implement the chosen provider in the worktree with tests", 10, 14), context: context(43), model: "openai-codex/gpt-6-astra" }, 0.6, 465 * MIB],
		[103, undefined, "GatPi-Harness", { lastSettledAt: now - 68_000, plan: smallPlan("Telemetry rollout", "Passive telemetry memory rollout gates (M0-M5)", 25, 27), context: context(80), lastSaid: "Rollout gates **M0-M5** pass.\n\n- memory within budget\n- no dropped events", suggestion: "Proceed to M6" }, 0.4, 488 * MIB],
		[201, "home", "Play2Train", { ...working({ kind: "thinking", since: now - 28_000 }), plan: smallPlan("Vulkan parity", "M4 — complete Vulkan/OpenGL FullScene parity", 197, 209), context: context(28) }, 1.8, 1.2 * GIB],
		[301, "bigbox03", "GatticLang", { ...working({ kind: "tool", tool: "bash", detail: "cmake --build build -j8", since: now - 124_000 }), plan: largeRoadmap(), context: context(29), tools: toolRuns(now), lastSaid: `Shipped and pushed 1ab68af — BigDecimal text conversion.\n\n${Array.from({ length: 40 }, (_, index) => `- detail ${index + 1}`).join("\n")}` }, 2.3, 2.5 * GIB, [job("asan-suite", "ctest --preset asan", 12), { kind: "subagent", id: "sub_coder", label: "coder", detail: "Implement the destructor ordering test", startedAt: now - 252_000, cpu: 0.9, rss: 640 * MIB }]],
		[401, "bigbox04", "LocalCI", { lastSettledAt: now - (4 * 24 + 16) * HOUR, plan: smallPlan("Self-hosted CI", "Self-hosted Forgejo Git+CI platform", 48, 50), context: context(67) }, 0, 335 * MIB],
		[302, "bigbox03", "mell", { plan: smallPlan("Course translation", "Translate all base pairs for six courses", 18, 34), context: context(40), model: "local/DeepSeek-V4.1-Flash-1017" }, 1.1, 700 * MIB, [job("translate-fr-de", "python tools/translate.py --pair fr-de --resume", 3 * 24 * 60), job("translate-es-it", "python tools/translate.py --pair es-it --resume", 3 * 24 * 60)]],
		[501, "spark0", "train", { lastSettledAt: now - 9 * MINUTE, lastError: { message: "529 overloaded", at: now - 9 * MINUTE }, context: context(14), lastPrompt: "Install the meshy mcp for use with pi in this directory" }, 0, 264 * MIB],
		[104, undefined, "old-task", { lastSettledAt: now - 40 * MINUTE }, 0, 0],
	];
	for (const [pid, host, name, state, cpu, mem, background] of sessions) {
		store.setState(pid, base(pid, name, state), host);
		const row = store.rows.get(host === undefined ? String(pid) : `${host}:${pid}`)!;
		if (mem > 0) row.resources = resources(next, cpu, mem, background);
		for (let index = 0; index < 120; index++) {
			const load = cpu * (0.4 + next() * 0.6);
			row.cpuDirect.push(load * 0.6);
			row.cpuIndirect.push(load * 0.4);
			row.memDirect.push(mem * 0.6);
			row.memIndirect.push(mem * 0.4 * next());
		}
	}
	store.bye(104, "quit");
	store.tick(now);
	store.rows.get("103")!.alertUntil = now + 10_000;

	const gpu = new GpuMonitor();
	gpu.latest = store.gpu;
	const remotes = hosts(now);
	const work = new WorkMonitor({ store, remotes });
	work.apply("bigbox03", ["/home/rob/dev/GatticLang", "/home/rob/dev/mell"], workRecords(now));
	work.apply(undefined, ["/home/rob/dev/HavenCity"], [{ kind: "job", id: "job-hlodbake-0a1b", cwd: "/home/rob/dev/HavenCity", name: "hlod-bake", detail: "./tools/bake.sh cells 0-128", startedAt: now - 95 * MINUTE, finishedAt: now - 54 * MINUTE, outcome: "succeeded", exitCode: 0, peakRss: 3.2 * GIB, rssLimit: 6 * GIB }]);
	// This machine has no session logs to read assistant turns from: the memories shown are a remote host's.
	const memories = new MemoryMonitor(remotes, new ResponseIndex({ sessionRoot: "/nonexistent/pi-dash-fixture/sessions" }));
	memories.apply({ host: "bigbox03", cwd: "/home/rob/dev/GatticLang" }, memoryQuery(memoriesState()), memoryPage(now));
	return { store, remotes, usage: usageIndex(now, next), windows: new ContextWindows(), quota: quotas(now), gpu, work, memories, localName: "desk", localMachine: { os: "Fedora Linux 43 (Workstation Edition)", kernel: "Linux 6.17.9-300.fc43.x86_64", arch: "x86_64", cpu: "Intel(R) Core(TM) i7-10510U CPU @ 1.80GHz", bootedAt: now - 37 * HOUR }, now, spinner: "⠹", selected: store.rows.get("bigbox03:301")! };
}
