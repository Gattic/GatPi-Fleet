import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { type FileMeta, scanBuffer, type UsageRecord } from "../src/manager/usage/extract.ts";
import { UsageIndexer } from "../src/manager/usage/indexer.ts";
import { logNoSessionUsage, noSessionDir } from "../src/manager/usage/no-session.ts";
import { ContextWindows } from "../src/manager/context/windows.ts";
import type { FileUsage, IndexUpdate } from "../src/manager/usage/types.ts";
import { UsageIndex } from "../src/manager/usage/usage-index.ts";

const T0 = Date.parse("2026-10-03T10:00:00.000Z");

function usage(input: number, output: number, cacheRead: number, cost: number) {
	return { input, output, cacheRead, cacheWrite: 0, totalTokens: input + output + cacheRead, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost } };
}

function sessionLines(id: string, cwd: string, start: number): string[] {
	return [
		{ type: "session", version: 3, id, timestamp: new Date(start).toISOString(), cwd },
		{ type: "message", id: "u1", parentId: null, timestamp: new Date(start + 1000).toISOString(), message: { role: "user", content: [{ type: "text", text: "Fix the  login\nbug" }], timestamp: start + 1000 } },
		{
			type: "message",
			id: "a1",
			parentId: "u1",
			timestamp: new Date(start + 2000).toISOString(),
			// Tool-call arguments containing "usage" and "model" keys must not confuse extraction.
			message: { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "write", arguments: { content: '{"usage":{"input":999},"model":"fake"}' } }], api: "anthropic-messages", provider: "anthropic", model: "claude-opus-5-5", usage: usage(100, 50, 1000, 0.5), stopReason: "toolUse", timestamp: start + 2000 },
		},
		{ type: "message", id: "t1", parentId: "a1", timestamp: new Date(start + 3000).toISOString(), message: { role: "toolResult", toolCallId: "c1", toolName: "write", content: [{ type: "text", text: "ok" }], details: { usage: { input: 1 } }, isError: false, timestamp: start + 3000 } },
		{ type: "message", id: "t2", parentId: "t1", timestamp: new Date(start + 3500).toISOString(), message: { role: "toolResult", toolCallId: "c2", toolName: "ask", content: [], usage: usage(10, 5, 0, 0.05), isError: false, timestamp: start + 3500 } },
		{ type: "compaction", id: "c1", parentId: "t2", timestamp: new Date(start + 4000).toISOString(), summary: "s", firstKeptEntryId: "a1", tokensBefore: 5, usage: usage(20, 10, 0, 0.1) },
		{ type: "session_info", id: "i1", parentId: "c1", timestamp: new Date(start + 5000).toISOString(), name: "login fix" },
	].map((entry) => JSON.stringify(entry));
}

test("scanBuffer extracts usage like pi's /session and ignores look-alike keys", () => {
	const meta: FileMeta = {};
	const records: UsageRecord[] = [];
	const data = Buffer.from(`${sessionLines("s1", "/proj", T0).join("\n")}\n{"type":"message","partial`);
	const consumed = scanBuffer(data, meta, records);
	assert.equal(data.subarray(consumed).toString(), '{"type":"message","partial', "incomplete trailing line is left for the next read");
	assert.deepEqual(
		records.map((record) => [record.model, record.tokens, record.cost]),
		[
			["anthropic/claude-opus-5-5", 1150, 0.5],
			["(tool)", 15, 0.05],
			["(summary)", 30, 0.1],
		],
	);
	assert.deepEqual(meta, { sessionId: "s1", cwd: "/proj", name: "login fix", firstPrompt: "Fix the login bug" });
});

test("scanBuffer keeps a provider's own occupancy beside its billing total", () => {
	const meta: FileMeta = {};
	const records: UsageRecord[] = [];
	const line = JSON.stringify({
		type: "message",
		id: "a1",
		parentId: null,
		timestamp: new Date(T0 + 2000).toISOString(),
		message: {
			role: "assistant",
			content: [{ type: "text", text: "ok" }],
			api: "antigravity-acp",
			provider: "google-antigravity-acp",
			model: "gemini-4-neon",
			usage: { input: 327_947, output: 4_000, cacheRead: 0, cacheWrite: 0, totalTokens: 331_947, contextTokens: 65_906, cost: { total: 0.4 } },
			stopReason: "stop",
			timestamp: T0 + 2000,
		},
	});
	scanBuffer(Buffer.from(`${line}\n`), meta, records);
	assert.equal(records.length, 1);
	assert.equal(records[0].context, 65_906, "the occupancy the provider reported for its request");
	assert.equal(records[0].tokens, 331_947, "the billing total is still recorded");

	records.length = 0;
	scanBuffer(Buffer.from(`${line.replace(",\"contextTokens\":65906", "")}\n`), meta, records);
	assert.equal(records[0].context, undefined, "a provider that reports no occupancy leaves it unknown");
});

test("UsageIndexer indexes incrementally, handles rewrites, and enforces retention", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-usage-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const sessions = join(root, "sessions");
	const dir = join(sessions, "--proj--");
	mkdirSync(dir, { recursive: true });
	const file = join(dir, "s1.jsonl");
	const lines = sessionLines("s1", "/proj", T0);
	// Retention compares file mtimes with the scan's `now`, so each write is dated on this test's clock.
	const writtenAt = (at: number) => utimesSync(file, new Date(at), new Date(at));
	writeFileSync(file, `${lines.slice(0, 3).join("\n")}\n`);
	writtenAt(T0 + 2000);
	const cache = join(root, "cache.json");
	const request = { sessionRoot: sessions, subagentCwds: [], retentionMs: 30 * 86_400_000 };
	const now = T0 + 10_000;

	const indexer = new UsageIndexer(cache);
	assert.equal(indexer.scan(request, now).changed.length, 1);
	const tokens = () => Object.values(indexer.files.get(file)?.hours ?? {}).flatMap((models) => Object.values(models)).reduce((sum, bucket) => sum + bucket.tokens, 0);
	assert.equal(tokens(), 1150);

	appendFileSync(file, `${lines.slice(3).join("\n")}\n`);
	writtenAt(T0 + 5000);
	indexer.scan(request, now);
	assert.equal(tokens(), 1195, "appended lines are added without re-reading");
	assert.equal(indexer.scan(request, now).changed.length, 0, "unchanged files are skipped");
	indexer.save();

	const reloaded = new UsageIndexer(cache);
	reloaded.load();
	assert.equal(reloaded.scan(request, now).changed.length, 0, "cache survives restarts");

	// pi may rewrite a file (e.g. migrating its format); offsets no longer line up.
	writeFileSync(file, `${lines.slice(0, 1).join("\n")}\n${lines.slice(2, 3).join("\n").replace('"input":100', '"input":200')}\n${"x".repeat(5)}\n`);
	writtenAt(T0 + 6000);
	reloaded.scan(request, now);
	const reindexed = Object.values(reloaded.files.get(file)?.hours ?? {}).flatMap((models) => Object.values(models)).reduce((sum, bucket) => sum + bucket.tokens, 0);
	assert.equal(reindexed, 1250, "a rewritten file is re-indexed from the start");

	const later = T0 + 31 * 86_400_000;
	const expired = reloaded.scan(request, later);
	assert.deepEqual(expired.removed, [file], "files older than the retention window are dropped");
});

test("usage of runs without a session is logged per day and project, indexed, and kept apart from contexts", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-no-session-"));
	const previousAgent = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = root;
	t.after(() => {
		if (previousAgent === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgent;
		rmSync(root, { recursive: true, force: true });
	});
	const now = new Date();
	const assistant = (input: number) => ({ type: "message" as const, message: { role: "assistant" as const, provider: "openai", model: "gpt-6.3-astra", usage: usage(input, 10, 0, 0.25) } });
	const dir = noSessionDir();
	mkdirSync(dir, { recursive: true });
	const expired = join(dir, "no-session-old.jsonl");
	writeFileSync(expired, "");
	utimesSync(expired, new Date(0), new Date(0));

	logNoSessionUsage("/work/mell", assistant(100), now);
	logNoSessionUsage("/work/mell", { type: "compaction", usage: usage(5, 5, 0, 0.5) }, now);
	logNoSessionUsage("/other/mell", assistant(1), now);
	assert.equal(existsSync(expired), false, "logs past the retention window are dropped");
	assert.equal(readdirSync(dir).length, 2, "projects of the same name keep their own logs");
	// The lines the MELL translation pipeline appends for its own calls (its token-log.ts).
	writeFileSync(join(dir, "language-pipeline-mell.jsonl"), [
		{ type: "session", id: "language-pipeline-mell", timestamp: now.toISOString(), cwd: "/work/mell" },
		{ type: "message", timestamp: now.toISOString(), call: "run-1/rwa_1-reviewer-1", message: { role: "assistant", provider: "openai", model: "gpt-6.3-astra", stopReason: "stop", usage: usage(1000, 0, 0, 1) } },
	].map((line) => `${JSON.stringify(line)}\n`).join(""));

	const indexer = new UsageIndexer();
	const { changed } = indexer.scan({ sessionRoot: join(root, "sessions"), noSessionDir: dir, subagentCwds: [], retentionMs: 30 * 86_400_000 }, now.getTime());
	assert.equal(changed.length, 3);
	assert.ok(changed.every((file) => file.kind === "session" && file.noSession && file.context === undefined));
	const index = new UsageIndex({ sessionRoot: "", cachePath: "", retentionMs: 0, onUpdate: () => {} });
	index.apply({ changed, removed: [], scanned: true, durationMs: 0 });
	const models = index.byModel(now.getTime() - 3_600_000);
	assert.equal(models.get("openai/gpt-6.3-astra")?.tokens, 1121);
	assert.equal(models.get("openai/gpt-6.3-astra")?.cost, 1.5);
	assert.equal(models.get("(summary)")?.tokens, 10);
	assert.equal(index.byOwner(0).size, 3);
});

test("the indexer keeps the latest assistant context, peak, model and request count", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-context-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const sessions = join(root, "sessions");
	const dir = join(sessions, "--proj--");
	mkdirSync(dir, { recursive: true });
	const file = join(dir, "s1.jsonl");
	const message = (id: string, role: string, at: number, extra: object) => JSON.stringify({ type: "message", id, parentId: null, timestamp: new Date(at).toISOString(), message: { role, timestamp: at, ...extra } });
	const assistant = (id: string, at: number, tokens: number, model: string) => message(id, "assistant", at, {
		content: [{ type: "text", text: "ok" }], api: "anthropic-messages", provider: model.split("/")[0], model: model.split("/")[1],
		usage: { ...usage(tokens, 0, 0, 0), totalTokens: tokens }, stopReason: "stop",
	});
	const lines = [
		JSON.stringify({ type: "session", version: 3, id: "s1", timestamp: new Date(T0).toISOString(), cwd: "/proj" }),
		message("u1", "user", T0 + 1000, { content: "go" }),
		assistant("a1", T0 + 2000, 1000, "anthropic/opus"),
		message("t1", "toolResult", T0 + 2500, { toolCallId: "c1", toolName: "bash", content: [], usage: { ...usage(50, 0, 0, 0), totalTokens: 50 }, isError: false }),
		assistant("a2", T0 + 3000, 3000, "anthropic/opus"),
		assistant("a3", T0 + 4000, 2000, "openai/gpt"),
	];
	writeFileSync(file, `${lines.join("\n")}\n`);
	const request = { sessionRoot: sessions, subagentCwds: [], retentionMs: 30 * 86_400_000 };
	const indexer = new UsageIndexer();
	indexer.scan(request, T0 + 10_000);
	assert.deepEqual(indexer.files.get(file)?.context, { tokens: 2000, at: T0 + 4000, model: "openai/gpt", peak: 3000, requests: 3 }, "tool usage is not a request");

	appendFileSync(file, `${assistant("a4", T0 + 5000, 2500, "openai/gpt")}\n`);
	indexer.scan(request, T0 + 10_000);
	assert.deepEqual(indexer.files.get(file)?.context, { tokens: 2500, at: T0 + 5000, model: "openai/gpt", peak: 3000, requests: 4 });

	// A rewrite invalidates the offset and the old latest context with it.
	writeFileSync(file, `${lines.slice(0, 1).join("\n")}\n${assistant("a5", T0 + 6000, 500, "anthropic/opus")}\n`);
	indexer.scan(request, T0 + 10_000);
	assert.deepEqual(indexer.files.get(file)?.context, { tokens: 500, at: T0 + 6000, model: "anthropic/opus", peak: 500, requests: 1 });
});

test("pi's side requests are counted under their model without sizing the context", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-side-usage-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const sessions = join(root, "sessions");
	const dir = join(sessions, "--proj--");
	mkdirSync(dir, { recursive: true });
	const file = join(dir, "s1.jsonl");
	const [header, prompt, reply] = sessionLines("s1", "/proj", T0);
	// While a tool runs, pi re-reads the cached prompt with one output token to keep the cache alive.
	const warm = JSON.stringify({ type: "usage", id: "w1", parentId: "a1", timestamp: new Date(T0 + 2500).toISOString(), kind: "cache_warm", provider: "anthropic", model: "claude-opus-5-5", usage: usage(2, 1, 1150, 0.02) });
	writeFileSync(file, `${[header, prompt, reply, warm].join("\n")}\n`);

	const records: UsageRecord[] = [];
	scanBuffer(readFileSync(file), {}, records);
	assert.deepEqual(
		records.map((record) => [record.model, record.tokens, record.cacheRead, record.cost, record.conversation]),
		[
			["anthropic/claude-opus-5-5", 1150, 1000, 0.5, true],
			["anthropic/claude-opus-5-5", 1153, 1150, 0.02, false],
		],
	);

	const indexer = new UsageIndexer();
	indexer.scan({ sessionRoot: sessions, subagentCwds: [], retentionMs: 30 * 86_400_000 }, T0 + 10_000);
	const indexed = indexer.files.get(file)!;
	assert.equal(tokensOf(indexed), 1150 + 1153, "the warming request is part of what the session spent");
	assert.deepEqual(indexed.context, { tokens: 1150, at: T0 + 2000, model: "anthropic/claude-opus-5-5", peak: 1150, requests: 1 }, "a warming request is not a turn of the conversation");
});

test("a provider's own occupancy sizes the context, its billing total does not", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-acp-usage-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const sessions = join(root, "sessions");
	const dir = join(sessions, "--proj--");
	mkdirSync(dir, { recursive: true });
	const file = join(dir, "s1.jsonl");
	const message = (id: string, role: string, at: number, extra: object) => JSON.stringify({ type: "message", id, parentId: null, timestamp: new Date(at).toISOString(), message: { role, timestamp: at, ...extra } });
	// An ACP server reports the occupancy of its own loop beside the sum of its internal calls.
	const assistant = (id: string, at: number, occupancy: number, billing: number) => message(id, "assistant", at, {
		content: [{ type: "text", text: "ok" }], api: "antigravity-acp", provider: "google-antigravity-acp", model: "gemini-4-neon",
		usage: { input: billing - 4_000, output: 4_000, cacheRead: 0, cacheWrite: 0, totalTokens: billing, contextTokens: occupancy, cost: { total: 0.5 } }, stopReason: "stop",
	});
	const lines = [
		JSON.stringify({ type: "session", version: 3, id: "s1", timestamp: new Date(T0).toISOString(), cwd: "/proj" }),
		message("u1", "user", T0 + 1000, { content: "go" }),
		assistant("a1", T0 + 2000, 67_000, 331_947),
		assistant("a2", T0 + 3000, 66_298, 367_149),
	];
	writeFileSync(file, `${lines.join("\n")}\n`);
	const indexer = new UsageIndexer();
	indexer.scan({ sessionRoot: sessions, subagentCwds: [], retentionMs: 30 * 86_400_000 }, T0 + 10_000);
	const indexed = indexer.files.get(file)!;
	assert.deepEqual(indexed.context, { tokens: 66_298, at: T0 + 3000, model: "google-antigravity-acp/gemini-4-neon", peak: 67_000, requests: 2 }, "the request's occupancy, not the sum of the server's calls");
	const buckets = Object.values(indexed.hours).flatMap((hour) => Object.values(hour));
	assert.equal(buckets.reduce((sum, bucket) => sum + bucket.tokens, 0), 331_947 + 367_149, "the billing total is still what the session spent");
});

test("a version 1 usage cache is discarded rather than read without context", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-cache-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const cache = join(root, "cache.json");
	writeFileSync(cache, JSON.stringify({ version: 1, files: [{ path: "/old.jsonl", kind: "session", size: 1, mtimeMs: 1, offset: 1, hours: {} }] }));
	const indexer = new UsageIndexer(cache);
	assert.deepEqual(indexer.load(), []);
});

test("a version 3 usage cache is discarded, as it never counted pi's side requests", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-cache-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const cache = join(root, "cache.json");
	writeFileSync(cache, JSON.stringify({ version: 3, files: [{ path: "/old.jsonl", kind: "session", size: 1, mtimeMs: 1, offset: 1, hours: {} }] }));
	assert.deepEqual(new UsageIndexer(cache).load(), []);
});

/** A session file of `turns` assistant replies of 1150 tokens each, dated at `start`; returns one reply line. */
function writeSession(file: string, turns: number, start: number): string {
	const [header, , reply] = sessionLines("s1", "/proj", start);
	writeFileSync(file, `${header}\n${`${reply}\n`.repeat(turns)}`);
	return reply;
}

function tokensOf(file: FileUsage | undefined): number {
	return Object.values(file?.hours ?? {}).flatMap((models) => Object.values(models)).reduce((sum, bucket) => sum + bucket.tokens, 0);
}

test("a scan can pause inside a file and resume without counting anything twice", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-steps-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const sessions = join(root, "sessions");
	mkdirSync(join(sessions, "--proj--"), { recursive: true });
	const file = join(sessions, "--proj--", "s1.jsonl");
	// Several of the indexer's reads long.
	const turns = 2000;
	writeSession(file, turns, T0);
	utimesSync(file, new Date(T0 + 2000), new Date(T0 + 2000));
	const request = { sessionRoot: sessions, subagentCwds: [], retentionMs: 30 * 86_400_000 };
	const now = T0 + 10_000;

	const whole = new UsageIndexer();
	whole.scan(request, now);
	assert.equal(tokensOf(whole.files.get(file)), 1150 * turns);

	const paused = new UsageIndexer();
	const steps = paused.steps(request, now);
	while (!paused.files.get(file)?.offset) assert.equal(steps.next().done, false, "the scan pauses before it has read the file");
	const entry = paused.files.get(file)!;
	const read = readFileSync(file).subarray(0, entry.offset).toString();
	assert.ok(read.endsWith("\n") && entry.offset < readFileSync(file).length, "it paused at a line inside the file");
	assert.equal(tokensOf(entry), 1150 * (read.split("\n").length - 2), "the entry counts exactly the replies before its offset");

	// Its owner closing ends a scan where it paused; the next one continues from the entry.
	steps.return({ changed: [], removed: [] });
	paused.scan(request, now);
	assert.deepEqual(paused.files.get(file), whole.files.get(file));
});

test("UsageIndex scans in slices of its own thread, reports each scan and keeps a cache", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-index-"));
	const sessions = join(root, "sessions");
	mkdirSync(join(sessions, "--proj--"), { recursive: true });
	const file = join(sessions, "--proj--", "s1.jsonl");
	// Tens of milliseconds of indexing: many slices.
	const turns = 20_000;
	const reply = writeSession(file, turns, Date.now() - 60_000);

	const updates: IndexUpdate[] = [];
	let onScan: (update: IndexUpdate) => void = () => {};
	const nextScan = () => new Promise<IndexUpdate>((resolve) => { onScan = resolve; });
	const options = { sessionRoot: sessions, cachePath: join(root, "cache.json"), retentionMs: 30 * 86_400_000 };
	const index = new UsageIndex({ ...options, onUpdate: (update) => { updates.push(update); if (update.scanned) onScan(update); } });
	// A scan still running would write its cache into the directory again.
	t.after(() => {
		index.close();
		rmSync(root, { recursive: true, force: true });
	});
	index.start();
	assert.deepEqual(updates, [{ changed: [], removed: [], scanned: false, durationMs: 0 }], "nothing is cached yet");

	// Whatever else the thread has to do gets its turn while a scan runs.
	let otherWork = 0;
	let counting = true;
	const work = () => { otherWork++; if (counting) setImmediate(work); };
	const first = nextScan();
	index.scan([]);
	setImmediate(work);
	assert.deepEqual([index.scanning, index.scanned, index.files.size], [true, false, 0], "scan() returns before a file is read");
	const update = await first;
	counting = false;
	assert.ok(otherWork >= 2, `other work ran during the scan (${otherWork} times)`);
	assert.deepEqual([index.scanning, index.scanned, update.changed.map((changed) => changed.path)], [false, true, [file]]);
	assert.equal(index.total(0).tokens, 1150 * turns);

	appendFileSync(file, `${reply}\n`);
	const second = nextScan();
	index.scan([]);
	await second;
	assert.equal(index.total(0).tokens, 1150 * (turns + 1), "the next scan adds what was appended");

	const restarted = new UsageIndex({ ...options, onUpdate: () => {} });
	restarted.start();
	assert.equal(restarted.total(0).tokens, 1150 * (turns + 1), "a new index starts from the cache, before any scan");
	restarted.close();

	// One more reply is a single slice of work, due on the next turn of the event loop.
	appendFileSync(file, `${reply}\n`);
	index.scan([]);
	index.close();
	const reported = updates.length;
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.equal(updates.length, reported, "closing ends a scan that has started: nothing more is reported");
});

test("context windows stay unknown without a catalog and for unknown models", async () => {
	const windows = new ContextWindows();
	assert.equal(windows.window("anthropic/claude-opus-5-5"), null, "unloaded catalog is not a guess");
	assert.equal(windows.window("no-slash"), null);
	await windows.load();
	assert.equal(windows.window("nope/does-not-exist"), null);
});

test("context windows are the ones pi's own catalog gives each model", async () => {
	const windows = new ContextWindows();
	await windows.load();
	const runtime = await ModelRuntime.create({ refreshOnCreate: false, allowModelNetwork: false });
	const models = runtime.getModels();
	assert.ok(models.length > 0, "pi ships a model catalog");
	for (const model of models) {
		assert.equal(windows.window(`${model.provider}/${model.id}`), runtime.getModel(model.provider, model.id)?.contextWindow, `${model.provider}/${model.id}`);
	}
});

test("context windows include the models an extension published, which a fresh catalog lacks", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-catalog-"));
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = root;
	t.after(() => {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		rmSync(root, { recursive: true, force: true });
	});
	writeFileSync(join(root, "models-store.json"), JSON.stringify({
		"google-antigravity-acp": {
			models: [
				{ id: "gemini-4-neon", provider: "google-antigravity-acp", contextWindow: 1_048_576 },
				{ id: "gemini-4-neon", provider: "google-antigravity-acp", contextWindow: 1 },
				{ id: "no-window" },
			],
		},
		broken: "not a provider",
	}));
	const runtime = await ModelRuntime.create({ refreshOnCreate: false, allowModelNetwork: false });
	assert.equal(runtime.getModel("google-antigravity-acp", "gemini-4-neon"), undefined, "a fresh runtime has no extension provider");
	const windows = new ContextWindows();
	await windows.load();
	assert.equal(windows.window("google-antigravity-acp/gemini-4-neon"), 1_048_576, "the window the extension published, first entry wins");
	assert.equal(windows.window("google-antigravity-acp/no-window"), null, "a model without a window stays unknown");
});

test("UsageIndex folds subagent usage into the parent session", () => {
	const index = new UsageIndex({ sessionRoot: "", cachePath: "", retentionMs: 0, onUpdate: () => {} });
	const hour = String(Math.floor(T0 / 3_600_000));
	const bucket = (cost: number) => ({ tokens: cost * 1000, cost, cacheRead: 0, prompt: 0 });
	index.apply({
		scanned: true,
		durationMs: 0,
		removed: [],
		changed: [
			{ path: "/a.jsonl", kind: "session", sessionId: "parent", cwd: "/p", size: 1, mtimeMs: 1, offset: 1, hours: { [hour]: { "anthropic/opus": bucket(2) } } },
			{ path: "/sub.jsonl", kind: "subagent", sessionId: "child", parentSessionId: "parent", size: 1, mtimeMs: 1, offset: 1, hours: { [hour]: { "anthropic/opus": bucket(1), "openai-codex/gpt": bucket(0.5) } } },
		],
	});
	const owners = index.byOwner(T0 - 1);
	assert.equal(owners.size, 1);
	assert.equal(owners.get("parent")?.usage.cost, 3.5);
	assert.equal(index.byOwner(T0 - 1, "anthropic").get("parent")?.usage.cost, 3, "provider filter keeps only that provider's models");
	assert.equal(index.subagentUsage(undefined, "parent").cost, 1.5);
	assert.deepEqual(index.series(T0, T0 + 3_600_000, 1, "cost"), [3.5, 0]);
});

test("UsageIndex answers from a file's applied hours, within the asked range", () => {
	const index = new UsageIndex({ sessionRoot: "", cachePath: "", retentionMs: 0, onUpdate: () => {} });
	const HOUR = 3_600_000;
	const hour = Math.floor(T0 / HOUR);
	const bucket = (cost: number) => ({ tokens: cost * 1000, cost, cacheRead: 0, prompt: 0 });
	const file: FileUsage = { path: "/a.jsonl", kind: "session", sessionId: "a", size: 1, mtimeMs: 1, offset: 1, hours: { [hour - 30]: { "p/m": bucket(1) }, [hour]: { "p/m": bucket(2), "p/n": bucket(4) } } };
	const apply = () => index.apply({ scanned: true, durationMs: 0, removed: [], changed: [file] });
	apply();
	assert.equal(index.total(0).cost, 7);
	assert.equal(index.total(hour * HOUR).cost, 6, "hours before the range are left out");
	assert.deepEqual(index.series((hour - 31) * HOUR, (hour - 30) * HOUR, 1, "cost"), [0, 1], "and so are hours after it");
	assert.equal(index.total((hour + 1) * HOUR).cost, 0, "a file wholly outside the range adds nothing");

	// An indexer in this process extends its file objects in place and reports them again.
	file.hours[hour + 1] = { "p/m": bucket(8) };
	apply();
	assert.equal(index.total((hour + 1) * HOUR).cost, 8);
	assert.deepEqual([...index.byModel(hour * HOUR)].map(([model, usage]) => [model, usage.cost]), [["p/m", 10], ["p/n", 4]]);
});

test("UsageIndex counts remote hosts' files beside this machine's without mixing them up", () => {
	const index = new UsageIndex({ sessionRoot: "", cachePath: "", retentionMs: 0, onUpdate: () => {} });
	const hour = String(Math.floor(T0 / 3_600_000));
	const bucket = (cost: number) => ({ tokens: cost * 1000, cost, cacheRead: 0, prompt: 0 });
	const file = (cost: number, kind: "session" | "subagent" = "session") => ({ path: "/home/u/.pi/agent/sessions/s.jsonl", kind, sessionId: "same", parentSessionId: "same", cwd: "/home/u/p", size: 1, mtimeMs: 1, offset: 1, hours: { [hour]: { "anthropic/opus": bucket(cost) } } });
	index.apply({ scanned: true, durationMs: 0, removed: [], changed: [file(1)] });
	// The same path and session id on two hosts are three different files and sessions.
	index.applyRemote("box00", { reset: true, changed: [file(2), { ...file(4, "subagent"), path: "/sub.jsonl" }], removed: [], scanned: false });
	index.applyRemote("boxhome", { reset: true, changed: [file(8)], removed: [], scanned: true });

	assert.equal(index.files.size, 4);
	assert.deepEqual([...index.byHost(T0 - 1)].map(([host, usage]) => [host, usage.cost]), [[undefined, 1], ["box00", 6], ["boxhome", 8]]);
	assert.equal(index.total(T0 - 1).cost, 15);
	assert.deepEqual([...index.byOwner(T0 - 1)].map(([owner, entry]) => [owner, entry.usage.cost]).sort(), [["box00:same", 6], ["boxhome:same", 8], ["same", 1]]);
	assert.equal(index.subagentUsage("box00", "same").cost, 4);
	assert.equal(index.subagentUsage(undefined, "same").cost, 0);
	assert.deepEqual(index.cwds(), ["/home/u/p"], "only this machine's directories exist here to look for subagents in");
	assert.deepEqual([index.hostScanned("box00"), index.hostScanned("boxhome")], [false, true]);

	// Deltas change the host's files only; a new relay's first message replaces them all.
	index.applyRemote("box00", { reset: false, changed: [file(3)], removed: ["/sub.jsonl"], scanned: true });
	assert.equal(index.byHost(T0 - 1).get("box00")?.cost, 3);
	assert.equal(index.hostScanned("box00"), true);
	index.applyRemote("box00", { reset: true, changed: [], removed: [], scanned: false });
	assert.equal(index.byHost(T0 - 1).get("box00"), undefined);
	assert.equal(index.hostScanned("box00"), false);
	assert.deepEqual([...index.byHost(T0 - 1)].map(([host, usage]) => [host, usage.cost]), [[undefined, 1], ["boxhome", 8]]);
});
