// A project's memories from the harness's file: reading it, finding, filtering and sorting its entries,
// recalling them as a pi session does, the monitor that polls for a viewer, and the memories page.
// fixtures/memory-recall.json is a memory GatPi-Harness saved and what it recalls from it
// (scripts/memory-recall-fixture.ts regenerates it).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, mock, test, type TestContext } from "node:test";
import { type SelectItem, visibleWidth } from "@earendil-works/pi-tui";
import { fleet, memoryPage } from "../scripts/fleet-fixture.ts";
import type { PageHost } from "../src/dashboard/ui/page.ts";
import { MemoriesPage, memoriesState, memoryQuery, renderMemories } from "../src/dashboard/ui/views/memories.ts";
import { UncertainCommandError } from "../src/manager/collectors/bridges.ts";
import { changeMemory, type MemoryChange, type MemoryDraft, memoryChangeBlocked, NEW_MEMORY, planChange } from "../src/manager/memory/change.ts";
import { readMemory } from "../src/manager/memory/entries.ts";
import { MemoryMonitor } from "../src/manager/memory/monitor.ts";
import { MEMORY_CONTENT_LIMIT, MEMORY_WINDOW_MAX, type MemoryQuery, queryMemories } from "../src/manager/memory/query.ts";
import { recall, type RecallScope } from "../src/manager/memory/recall.ts";
import { ResponseIndex, responseMetadata } from "../src/manager/memory/responses.ts";
import { rowLabel, type SessionRow, Store } from "../src/manager/model/store.ts";
import type { Command } from "../src/protocol/index.ts";
import { SessionMemory } from "./fixtures/memory-service.ts";
import { WINDOWS } from "./platform.ts";

const strip = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "");
/** The page's title row names the project's directory, which lies under the temp directory; a longer one (Windows, macOS) needs that much more width. */
const room = (width: number) => width + Math.max(0, tmpdir().length - "/tmp".length);
const MINUTE = 60_000;

interface RecallCase {
	scope: RecallScope;
	query: string;
	candidates: number;
	recalled: { id: string; score: number; factors: Record<string, number> }[];
}

const FIXTURE = JSON.parse(readFileSync(new URL("./fixtures/memory-recall.json", import.meta.url), "utf8")) as { harness: string; now: number; memory: { entries: Record<string, unknown>[] }; cases: RecallCase[] };
const NOW = FIXTURE.now;

/** A project directory with `memory` as the harness's file, last saved `savedAt`. */
function project(t: TestContext, memory?: unknown, savedAt = NOW - 21 * MINUTE): string {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-memory-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	if (memory !== undefined) save(root, memory, savedAt);
	return root;
}

function save(root: string, memory: unknown, savedAt: number): void {
	const directory = join(root, ".pi", "cognitive-automation");
	mkdirSync(directory, { recursive: true });
	const file = join(directory, "cognitive-memory.json");
	writeFileSync(file, typeof memory === "string" ? memory : JSON.stringify(memory));
	utimesSync(file, savedAt / 1000, savedAt / 1000);
}

/** An entry with every field the harness writes. */
function entry(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		id, type: "episodic", title: "Assistant turn", content: `content of ${id}`, kind: "memory", tags: ["assistant-turn"], symbols: [], paths: [],
		createdAt: NOW - 60 * MINUTE, updatedAt: NOW - 60 * MINUTE, lastAccessedAt: NOW - 60 * MINUTE, expiresAt: null, confidence: 0.45, verification: "inferred",
		provenance: { source: "pi-message" }, usageFrequency: 0, architectureWeight: 0.25, links: { episodic: [], semantic: [], procedural: [], strategic: [] }, supersedes: [], contradicts: [], speculative: false, metadata: {},
		...overrides,
	};
}

const find = (overrides: Partial<Extract<MemoryQuery, { mode: "find" }>> = {}): MemoryQuery => ({ mode: "find", text: "", filters: {}, sort: "newest", offset: 0, limit: MEMORY_WINDOW_MAX, ...overrides });

test("a project's memory is read as the harness saved it, and only as far as it is understood", (t) => {
	const root = project(t, {
		version: 1,
		entries: [
			entry("mem_a", { title: "An earlier copy" }),
			entry("mem_untitled", { title: "", kind: "note", provenance: {}, confidence: 7 }),
			{ id: "mem_sparse", type: "episodic", title: "No timestamps", content: "hand-written" },
			entry("mem_alien", { type: "dream" }),
			"not an entry",
			entry("mem_a", { type: "semantic", title: "Relay protocol", tags: ["api", "api", ""], paths: ["src/relay/protocol.ts"], confidence: 0.92, verification: "verified", provenance: { source: "user" }, usageFrequency: 57, lastAccessedAt: NOW - MINUTE, architectureWeight: 0.93, expiresAt: NOW + 1000 }),
		],
		audit: [{ action: "remember" }],
	});
	const memory = readMemory(root)!;
	assert.equal(memory.savedAt, NOW - 21 * MINUTE);
	assert.deepEqual(memory.entries.map((item) => item.id), ["mem_a", "mem_untitled"], "of two entries with one id a session holds the later, where the first was");
	assert.equal(memory.skipped, 3, "an entry without the fields the harness writes, of a type it does not have, or that is no object");
	assert.deepEqual(memory.entries[0], {
		id: "mem_a", type: "semantic", title: "Relay protocol", content: "content of mem_a", tags: ["api"], symbols: [], paths: ["src/relay/protocol.ts"], verification: "verified", source: "user",
		createdAt: NOW - 60 * MINUTE, updatedAt: NOW - 60 * MINUTE, lastAccessedAt: NOW - MINUTE, expiresAt: NOW + 1000, confidence: 0.92, usageFrequency: 57, architectureWeight: 0.93, speculative: false,
	});
	const untitled = memory.entries[1];
	assert.deepEqual([untitled.title, untitled.source, untitled.confidence, untitled.expiresAt], ["note", "unknown", 1, undefined], "as a session loads it: titled by its kind, of unknown source, confidence within 0–1, never expiring");

	assert.equal(readMemory(root), memory, "an unchanged file is not read again");
	save(root, { version: 1, entries: [entry("mem_b")] }, NOW);
	assert.deepEqual(readMemory(root)!.entries.map((item) => item.id), ["mem_b"], "a file the harness rewrote is");

	assert.equal(readMemory(project(t)), undefined, "a project the harness keeps no memory in");
	assert.throws(() => readMemory(project(t, "{ not json")), /not valid JSON/);
	assert.throws(() => readMemory(project(t, { version: 1, memories: [] })), /not in the harness's format/);
	assert.throws(() => readMemory(project(t, [])), /not in the harness's format/);
});

test("recall ranks memories exactly as GatPi-Harness does, when a turn starts and for /cognitive-memory", (t) => {
	const memory = readMemory(project(t, FIXTURE.memory))!;
	assert.equal(memory.skipped, 0, "every entry the harness saved is understood");
	assert.equal(memory.entries.length, FIXTURE.memory.entries.length);
	assert.equal(FIXTURE.cases.length, 12);
	for (const expected of FIXTURE.cases) {
		const { recalled, candidates } = recall(memory.entries, expected.query, expected.scope, NOW);
		const label = `${expected.scope}: ${expected.query}`;
		assert.equal(candidates, expected.candidates, label);
		assert.deepEqual(recalled.map((item) => item.entry.id), expected.recalled.map((item) => item.id), `${label}: the same memories in the same order`);
		assert.deepEqual(recalled.map((item) => item.score), expected.recalled.map((item) => item.score), `${label}: with the same scores, to the last digit`);
		assert.deepEqual(recalled.map((item) => ({ ...item.factors })), expected.recalled.map((item) => item.factors), `${label}: from the same factors`);
	}

	const turn = recall(memory.entries, FIXTURE.cases[0].query, "turn", NOW);
	assert.ok(turn.recalled.every((item) => item.entry.type !== "episodic" && !["pi-message", "verification-adapter", "anchoring-adapter"].includes(item.entry.source)), "a turn leaves out the transcript and the automatic records");
	const command = recall(memory.entries, FIXTURE.cases[0].query, "command", NOW);
	assert.equal(command.candidates, memory.entries.length, "the command scores every memory");
	assert.equal(command.recalled.length, 12, "and a session recalls twelve at once");
	// Nothing is written: a session's recall counts as a use, a look from the dashboard does not.
	assert.deepEqual(readMemory(project(t, FIXTURE.memory))!.entries.map((item) => item.usageFrequency), memory.entries.map((item) => item.usageFrequency));
});

test("find lists the memories a text and filters match, in the order asked for, a window at a time", (t) => {
	const root = project(t, FIXTURE.memory);
	const titles = (query: MemoryQuery) => queryMemories(root, query, NOW).rows.map((row) => row.title);
	const all = queryMemories(root, find(), NOW);
	assert.deepEqual([all.savedAt, all.total, all.skipped, all.matched, all.offset, all.rows.length], [NOW - 21 * MINUTE, 34, 0, 34, 0, 34]);
	assert.deepEqual(all.rows.slice(0, 3).map((row) => row.title), ["Assistant turn", "Assistant turn", "User objective"], "newest first");
	assert.deepEqual(all.facets.type, [{ value: "episodic", count: 18 }, { value: "semantic", count: 8 }, { value: "procedural", count: 4 }, { value: "strategic", count: 4 }], "each facet's values, most frequent first");
	assert.deepEqual(all.facets.verification.map((facet) => `${facet.value} ${facet.count}`), ["inferred 19", "corroborated 6", "verified 6", "reviewed 1", "speculative 1", "stale 1"]);
	assert.deepEqual(all.facets.source.map((facet) => `${facet.value} ${facet.count}`), ["pi-message 14", "user 11", "pi-input 4", "anchoring-adapter 2", "verification-adapter 2", "reasoning-cleanup 1"]);
	assert.deepEqual(all.facets.tag.slice(0, 3).map((facet) => `${facet.value} ${facet.count}`), ["assistant-turn 14", "architecture 3", "objective 3"]);

	// Text: every word, in any case, anywhere in the entry (title, content, tags, paths, symbols, id, source).
	assert.deepEqual(titles(find({ text: "RELAY version" })), ["File changed: src/relay/protocol.ts", "Temporary: release freeze", "Automatic verification failed", "Relay protocol"]);
	assert.deepEqual(titles(find({ text: "test/pins.test.ts" })), ["Session table layout"], "a path");
	assert.deepEqual(titles(find({ text: "relay_version" })), ["File changed: src/relay/protocol.ts", "Relay protocol"], "a symbol, or the word in the text");
	assert.deepEqual(titles(find({ text: "reasoning-cleanup" })), ["Reasoning runtime architecture"], "its source");
	assert.deepEqual(titles(find({ text: all.rows[2].id })), ["User objective"], "its id");
	assert.deepEqual(titles(find({ text: "relay unicorn" })), [], "a word that occurs nowhere");

	// Filters: one value per facet, and an entry has to match each.
	assert.deepEqual(titles(find({ filters: { type: "procedural" } })), ["Android install", "Automatic verification completed", "Automatic verification failed", "Release checklist"]);
	assert.deepEqual(titles(find({ filters: { verification: "speculative" } })), ["Planned: memory search index"]);
	assert.deepEqual(titles(find({ filters: { source: "verification-adapter" } })), ["Automatic verification completed", "Automatic verification failed"]);
	assert.deepEqual(titles(find({ filters: { tag: "objective" } })), ["User objective", "User objective", "User objective"]);
	assert.deepEqual(titles(find({ filters: { type: "semantic", verification: "verified", tag: "architecture" } })), ["Relay protocol", "Reasoning runtime architecture"]);
	assert.deepEqual(titles(find({ text: "gateway", filters: { type: "semantic", tag: "security" } })), ["Gateway security invariant"]);
	assert.deepEqual(titles(find({ filters: { type: "dream" } })), []);

	// A facet counts what another of its values would list: the entries matching the text and the other filters.
	const narrowed = queryMemories(root, find({ text: "relay", filters: { type: "semantic" } }), NOW);
	assert.equal(narrowed.matched, 2);
	assert.deepEqual(narrowed.facets.type.map((facet) => `${facet.value} ${facet.count}`), ["episodic 2", "semantic 2", "procedural 1", "strategic 1"], "the type filter does not narrow its own facet");
	assert.deepEqual(narrowed.facets.verification.map((facet) => `${facet.value} ${facet.count}`), ["corroborated 1", "verified 1"], "and narrows the others");

	// Orders.
	assert.deepEqual(titles(find({ sort: "oldest" })).slice(0, 2), ["Session table layout", "Reasoning runtime architecture"]);
	assert.deepEqual(queryMemories(root, find({ sort: "used" }), NOW).rows.slice(0, 4).map((row) => [row.title, row.recalls]), [["Reasoning runtime architecture", 572], ["Relay protocol", 57], ["Performance budget", 41], ["Gateway security invariant", 22]]);
	const recalled = queryMemories(root, find({ sort: "recalled" }), NOW).rows;
	assert.deepEqual(recalled.slice(0, 2).map((row) => [row.title, NOW - row.recalledAt!]), [["Assistant turn", 6 * MINUTE], ["User objective", 19 * MINUTE]], "the one a session recalled last");
	const never = recalled.findIndex((row) => row.recalledAt === undefined);
	assert.ok(never > 0 && recalled.slice(never).every((row) => row.recalledAt === undefined && row.recalls === 0), "those never recalled come last");
	assert.deepEqual(queryMemories(root, find({ sort: "confidence" }), NOW).rows.slice(0, 3).map((row) => row.confidence), [0.95, 0.95, 0.92]);
	assert.deepEqual(titles(find({ sort: "title", filters: { type: "semantic" } })).slice(0, 3), ["Gateway security invariant", "Planned: memory search index", "Reasoning runtime architecture"]);

	// Windows.
	const window = queryMemories(root, find({ offset: 30, limit: 10 }), NOW);
	assert.deepEqual([window.matched, window.offset, window.rows.length], [34, 30, 4]);
	assert.deepEqual(window.rows.map((row) => row.id), all.rows.slice(30).map((row) => row.id));
	assert.equal(queryMemories(root, find({ offset: 2, limit: 1 }), NOW).rows[0].id, all.rows[2].id);
	assert.equal(queryMemories(root, find({ offset: 99 }), NOW).rows.length, 0);
	assert.equal(queryMemories(root, find({ offset: -5, limit: 1e9 }), NOW).rows.length, 34, "a window is clamped to what one answer may hold");

	// What a session would recall, in the same shape.
	const turn = FIXTURE.cases[1];
	const answer = queryMemories(root, { mode: "recall", text: turn.query, scope: "turn" }, NOW);
	assert.deepEqual([answer.total, answer.matched, answer.offset], [34, turn.candidates, 0]);
	assert.deepEqual(answer.rows.map((row) => [row.id, row.score]), turn.recalled.map((item) => [item.id, item.score]));
	assert.deepEqual({ ...answer.rows[0].factors }, turn.recalled[0].factors);

	// A project without memories, and one whose file is damaged.
	assert.deepEqual(queryMemories(project(t), find(), NOW), { total: 0, skipped: 0, matched: 0, facets: { type: [], verification: [], source: [], tag: [] }, offset: 0, rows: [] });
	const damaged = queryMemories(project(t, "{"), find(), NOW);
	assert.deepEqual([damaged.error, damaged.savedAt, damaged.rows.length], ["the project's memory file is not valid JSON", undefined, 0]);
});

test("rows are bounded and safe to draw, whatever a session wrote", (t) => {
	const root = project(t, {
		version: 1,
		entries: [entry("mem_\x1b[31mred", {
			title: "Title\x1b]0;window title\x07 with\n\ta newline", content: `first \x1b[2Jline\nsecond\tline\n${"x".repeat(5000)}`,
			tags: Array.from({ length: 40 }, (_, index) => `tag-${index}\x07`), paths: ["src/\x1b[1mbold.ts"], verification: "\x1b[32mverified\x1b[0m", provenance: { source: "pi-\x1b[0minput" },
		}), entry("mem_recalled", { usageFrequency: 3, lastAccessedAt: NOW - MINUTE })],
	});
	const [row, recalledRow] = queryMemories(root, find({ sort: "title" }), NOW).rows.reverse();
	assert.equal(row.id, "mem_red");
	assert.equal(row.title, "Title with a newline", "one line, without the sequence that would retitle the terminal");
	assert.ok(row.content.startsWith("first line\nsecond\tline\nxxx"), "the text keeps its lines and tabs and loses its control sequences");
	assert.equal(row.content.length, MEMORY_CONTENT_LIMIT);
	assert.ok(row.content.endsWith("…"), "a cut text says so");
	assert.equal(row.tags.length, 20);
	assert.deepEqual([row.tags[0], row.paths[0], row.verification, row.source], ["tag-0", "src/bold.ts", "verified", "pi-input"]);
	assert.deepEqual([row.recalledAt, row.recalls], [undefined, 0], "never recalled is not recalled when it was written");
	assert.deepEqual([recalledRow.recalledAt, recalledRow.recalls], [NOW - MINUTE, 3]);
	assert.doesNotMatch(JSON.stringify(queryMemories(root, find(), NOW)), /\\u001b|\\u0007/);
});

test("the monitor asks when the question changes and every five seconds, and only about the project being viewed", (t) => {
	const root = project(t, { version: 1, entries: [entry("mem_1"), entry("mem_2", { type: "strategic", title: "User objective" })] });
	const other = project(t, { version: 1, entries: [entry("mem_other")] });
	const monitor = new MemoryMonitor(new Map(), new ResponseIndex({ sessionRoot: join(root, "no-sessions") }));
	const target = { cwd: root };
	assert.deepEqual(monitor.view(target), { pending: false }, "nothing is read before a viewer polls");
	monitor.poll(NOW, target, find());
	assert.deepEqual(monitor.view(target).page?.rows.map((row) => row.id), ["mem_1", "mem_2"]);
	assert.equal(monitor.view(target).pending, false);
	assert.deepEqual(monitor.view({ cwd: other }), { pending: false }, "another project is not this one");

	save(root, { version: 1, entries: [entry("mem_1"), entry("mem_2"), entry("mem_3")] }, NOW);
	monitor.poll(NOW + 4000, target, find());
	assert.equal(monitor.view(target).page?.total, 2, "the same question is asked again after five seconds");
	monitor.poll(NOW + 5000, target, find());
	assert.equal(monitor.view(target).page?.total, 3);
	monitor.poll(NOW + 5001, target, find({ filters: { type: "strategic" } }));
	assert.equal(monitor.view(target).page?.matched, 0, "another question is asked at once");

	monitor.poll(NOW + 5002, { cwd: other }, find());
	assert.deepEqual(monitor.view({ cwd: other }).page?.rows.map((row) => row.id), ["mem_other"]);
	assert.deepEqual(monitor.view(target), { pending: false }, "the project viewed before is forgotten");

	// A project on a host that is not connected: said, and asked again later.
	const offline = { host: "elsewhere", cwd: root };
	monitor.poll(NOW + 6000, offline, find());
	assert.deepEqual(monitor.view(offline), { page: undefined, pending: false, error: "elsewhere is not a configured host" });
});

/** A page host that records what the page asks of the app. */
function pageHost(ctx: ReturnType<typeof fleet>) {
	const prompts: { title: string; initial: string; action: string; submit: (text: string) => void }[] = [];
	const picks: { title: string; items: SelectItem[]; select: (item: SelectItem) => void }[] = [];
	const reads: { title: string; text: string }[] = [];
	const notes: string[] = [];
	const confirms: { title: string; message: string; yes: () => void }[] = [];
	const forms: { title: string; draft: MemoryDraft; save: (draft: MemoryDraft) => Promise<void> }[] = [];
	const host: PageHost = {
		context: () => ctx,
		size: () => ({ width: 160, height: 40 }),
		select: (row) => {
			ctx.selected = row;
		},
		open: () => {},
		machine: () => {},
		read: (title, text) => void reads.push({ title, text: text() }),
		prompt: (title, initial, action, submit) => void prompts.push({ title, initial, action, submit }),
		pick: (title, items, select) => void picks.push({ title, items, select }),
		confirm: (title, message, onYes) => void confirms.push({ title, message, yes: onYes }),
		editMemory: (title, draft, save) => void forms.push({ title, draft, save }),
		// Each session open in the project makes the change through its memory service, as its harness does.
		changeMemory: (target, change) => changeMemory(target.cwd, change, Date.now(), ctx.store.ordered(), async (_row, command) => {
			if (command.kind !== "memory") assert.fail(`unexpected ${command.kind}`);
			new SessionMemory(target.cwd).apply(command.change);
		}),
		command: () => {},
		send: async () => undefined,
		notify: (text) => void notes.push(text),
	};
	return { host, prompts, picks, reads, notes, confirms, forms };
}

/** The fleet with its first session working in `root`, and that session selected. */
function viewing(root: string) {
	const ctx = fleet(NOW);
	ctx.store.setState(101, { ...ctx.store.rows.get("101")!.bridge!, cwd: root });
	ctx.selected = ctx.store.rows.get("101")!;
	return ctx;
}

test("the memories page lists a project's memories, with the one under the cursor in full, at every size", () => {
	const ctx = fleet();
	for (const [width, height] of [[80, 24], [100, 30], [140, 40], [212, 50]]) {
		const lines = renderMemories(ctx, width, height, memoriesState());
		assert.ok(lines.length <= height - 1, `${lines.length} lines at ${width}×${height}`);
		for (const line of lines) assert.ok(visibleWidth(line) <= width, `${width}×${height}: ${strip(line)}`);
	}
	const page = strip(renderMemories(ctx, 212, 50, memoriesState()).join("\n"));
	assert.match(page, /^ Memories +5 GatticLang@bigbox03 · \/home\/rob\/dev\/GatticLang +64 memories · saved 21m ago +1–\d+ of 64 +newest +oldest +last recalled +most recalled +confidence +title *$/m, "whose memories, how many, how fresh, and the orders");
	assert.match(page, /^ +TYPE +TITLE +UPDATED +CONF +RECALLED +VERIFICATION +SOURCE +TEXT *$/m);
	assert.match(page, /^▌ strategic +User objective +21m 0\.58 +4× inferred +pi-input +Continue with the implementation in full\./m, "a memory: its type, title, age, confidence, recalls, verification, source and text");
	assert.match(page, /^  procedural +Automatic verification completed +34m 0\.80 +2× verified +verification-adapter +cmake --build build -j8/m);
	assert.match(page, /^  episodic +File changed: src\/runtime\/bigdecim\S+ +36m 0\.60 +— corroborated +anchoring-adapter /m, "one never recalled");
	assert.match(page, /── User objective · mem_strategic_\w+ · strategic · inferred ─/);
	assert.match(page, /^ WHEN +updated 21m ago · recalled 4×, last 19m ago *$/m);
	assert.match(page, /^ FROM +pi-input · confidence 0\.58 · architecture 0\.37 *$/m);
	assert.match(page, /^ TAGS +objective *$/m);
	assert.match(page, /^ TEXT +Continue with the implementation in full\. Do not stop per increment, that is just a way to organize yourself\. *$/m);
	// A recall keeps to narrow terminals too: the hint of its keys goes before the prompt does.
	const recalling = { ...memoriesState(), recall: { text: "why does the destructor run twice", scope: "turn" as const } };
	for (const width of [100, 80, 60, 48]) for (const line of renderMemories(ctx, width, 16, recalling)) assert.ok(visibleWidth(line) <= width, `${width}: ${strip(line)}`);
	assert.match(strip(renderMemories(ctx, 100, 16, recalling)[2]), /^ RECALL why does the destructor run twice +f whose recall · l another prompt · Esc the list$/);
	assert.match(strip(renderMemories(ctx, 60, 16, recalling)[2]), /^ RECALL why does the destructor run twice *$/);
	const narrow = strip(renderMemories(ctx, 80, 24, memoriesState()).join("\n"));
	assert.match(narrow, /^▌ strategic +User objective +21m 0\.58 +4× Continue with/m, "a narrow page keeps the type, title, age, confidence, recalls and text");
	assert.match(narrow, / newest *$/m, "and names its order only");

	// The inspector is as tall as the longest memory read needs, so the list does not move with the cursor.
	const lines = renderMemories(ctx, 140, 40, memoriesState()).map(strip);
	const moved = memoriesState();
	moved.cursor.to(3);
	assert.equal(renderMemories(ctx, 140, 40, moved).map(strip).findIndex((line) => line.startsWith("──")), lines.findIndex((line) => line.startsWith("──")));
});

test("the memories page finds, filters, sorts and recalls with its keys", (t) => {
	mock.timers.enable({ apis: ["Date"], now: NOW });
	t.after(() => mock.timers.reset());
	const ctx = viewing(project(t, FIXTURE.memory));
	const page = new MemoriesPage();
	const ui = pageHost(ctx);
	assert.equal(page.sessionCommands, false, "the cursor is on a memory: session commands do not act here");
	assert.match(strip(page.render(ctx, room(160), 40).join("\n")), /Reading…/, "nothing is read before the page is entered");
	page.enter(ui.host);
	const frame = () => strip(page.render(ctx, room(160), 40).join("\n"));
	const listed = () => frame().split("\n").filter((line) => /^[▌ ] +(\d+ +\d\.\d+ +)?(episodic|semantic|procedural|strategic) /.test(line));
	const press = (key: string) => page.handleInput(key, ui.host);

	// The harness keeps the turns' hashes; this machine's session logs, read for their text from the first poll on, have none of them.
	assert.match(frame(), /^ Memories +1 \S+ · \S+ +34 memories · saved 21m ago · reading session logs… +1–\d+ of 34 /m);
	assert.match(listed()[0], /^▌ episodic +Assistant turn +7m00s 0\.45 +1× inferred +pi-message +78 chars · 1 line · reading session logs…/);
	assert.ok(press("j"));
	assert.match(listed()[1], /^▌ episodic +Assistant turn +14m 0\.45 +— inferred/);
	assert.match(frame(), /^── Assistant turn · mem_episodic_\w+ · episodic · inferred ─+\n WHEN +updated 14m ago · never recalled *\n FROM +pi-message · confidence 0\.45 · architecture 0\.25 *\n TAGS +assistant-turn *\n TEXT +78 chars · 1 line · reading session logs… *$/m, "the memory under the cursor is shown in full");
	assert.ok(press("k"));
	assert.match(listed()[0], /^▌/);

	// Find.
	assert.ok(press("/"));
	assert.deepEqual([ui.prompts[0].title, ui.prompts[0].initial, ui.prompts[0].action], ["Find in the memories: every word has to occur (empty lists them all)", "", "find"]);
	ui.prompts[0].submit("  relay version ");
	assert.match(frame(), /^ Memories .* 34 memories · 4 match · saved 21m ago/m);
	assert.match(frame(), /^ FIND +relay version *$/m);
	assert.deepEqual(listed().map((line) => line.replace(/^[▌ ] +\w+ +/, "").split(/ {2,}/)[0]), ["File changed: src/relay/protocol.ts", "Temporary: release freeze", "Automatic verification failed", "Relay protocol"]);

	// Filter: every facet's values with what they would list; the one in force clears itself.
	assert.ok(press("f"));
	assert.equal(ui.picks[0].title, "Filter the memories");
	assert.deepEqual(ui.picks[0].items.map((item) => `${item.label} (${item.description})`), [
		"type: semantic (2)", "type: episodic (1)", "type: procedural (1)", "verification: corroborated (3)", "verification: verified (1)",
		"source: user (2)", "source: anchoring-adapter (1)", "source: verification-adapter (1)",
		"tag: contract (2)", "tag: api (1)", "tag: architecture (1)", "tag: file-change (1)", "tag: verification (1)",
	]);
	ui.picks[0].select(ui.picks[0].items[0]);
	assert.match(frame(), /^ FIND +relay version +FILTER +type: semantic *$/m);
	assert.match(frame(), / 34 memories · 2 match /);
	press("f");
	ui.picks[1].select(ui.picks[1].items.find((item) => item.label === "verification: verified")!);
	assert.match(frame(), /FILTER +type: semantic · verification: verified *$/m);
	assert.deepEqual(listed().length, 1);
	press("f");
	assert.deepEqual(ui.picks[2].items.slice(0, 2).map((item) => `${item.label} (${item.description})`), ["clear the filters (list every memory the text finds)", "type: semantic (1 · in force, choose to clear)"]);
	ui.picks[2].select(ui.picks[2].items[1]);
	assert.match(frame(), /FILTER +verification: verified *$/m, "choosing the value in force clears that filter");
	press("f");
	ui.picks[3].select(ui.picks[3].items[0]);
	assert.doesNotMatch(frame(), /FILTER/);
	press("/");
	assert.equal(ui.prompts[1].initial, "relay version", "the text can be edited");
	ui.prompts[1].submit("");
	assert.doesNotMatch(frame(), /FIND/);
	assert.match(frame(), /^ Memories .* 34 memories · saved 21m ago/m);

	// Sort: t goes through the orders.
	assert.ok(press("t"));
	assert.match(listed()[0], /^▌ semantic +Session table layout +200d0h 0\.70 +2× stale/, "oldest");
	press("t");
	assert.match(listed()[0], /Assistant turn +7m00s 0\.45 +1×/, "last recalled");
	press("t");
	assert.match(listed()[0], /Reasoning runtime architecture +60d0h 0\.95 +572× verified/, "most recalled");
	press("t");
	assert.match(listed()[0], /Gateway security invariant +45d0h 0\.95/, "confidence");
	press("t");
	assert.match(listed()[0], /Android install/, "title");
	press("t");
	assert.match(listed()[0], /Assistant turn +7m00s/, "and newest again");

	// Recall: the memories a session would bring back for a prompt, as it ranks them.
	const title = (id: string) => (FIXTURE.memory.entries.find((item) => item.id === id)!.title as string);
	const ranked = (expected: RecallCase) => expected.recalled.map((item, index) => `${index + 1} ${item.score.toFixed(3)} ${title(item.id)}`);
	const ranking = () => listed().map((line) => line.replace(/^[▌ ] +(\d+) +(\d\.\d+) +\w+ +(.*?) {2,}.*$/, "$1 $2 $3"));
	const [turn, command] = [FIXTURE.cases[1], FIXTURE.cases[7]];
	assert.equal(command.query, turn.query);
	assert.ok(press("l"));
	assert.deepEqual([ui.prompts[2].title, ui.prompts[2].action], ["Recall as a pi session would: a prompt", "recall"]);
	ui.prompts[2].submit(turn.query);
	assert.match(frame(), /^ Memories .* 12 recalled of the 14 scored · 34 memories · saved 21m ago/m);
	assert.match(frame(), /^ RECALL Why is a host refused after a relay protocol change\? Check RELAY_VERSION in src\/relay\/protocol\.ts +f whose recall · l another prompt · Esc the list$/m);
	assert.match(frame(), /^ +# SCORE TYPE +TITLE /m);
	assert.deepEqual(ranking(), ranked(turn), "when a turn starts");
	assert.match(frame(), /^ SCORE +0\.744 +semantic 0\.\d\d · symbolic 0\.25 · recency \d\.\d\d · recalled \d\.\d\d · confidence 0\.90 · verification 1\.00 · usage 1\.00 · architecture 0\.\d\d *$/m, "what the score of the memory under the cursor weighed");
	assert.ok(press("f"), "f changes whose recall it is");
	assert.match(frame(), / 12 recalled of the 34 scored /);
	assert.deepEqual(ranking(), ranked(command), "and for /cognitive-memory");
	press("t");
	assert.deepEqual(ui.notes, ["A recall is in the order of the session's score"]);
	press("j");
	assert.ok(press("\r"));
	const read = ui.reads[0];
	assert.equal(read.title, `memory · Relay protocol · ${command.recalled[1].id}`);
	assert.match(read.text, /^Relay protocol\nmem_semantic_\w+ · semantic · verified\n\nupdated +12d0h ago \(2026-01-03T15:23:00\.000Z\)\ncreated +12d0h ago .*\nrecalled +57× · last 3h00m ago .*\nsource +user\nconfidence +0\.92\narchitecture +0\.93\ntags +architecture  api  contract\npaths +src\/relay\/protocol\.ts  src\/relay\/main\.ts\nsymbols +RELAY_VERSION\nrecall score +0\.715 +\(semantic 0\.\d\d · .*\)\n\nThe dashboard talks to a remote host through pi-dash-relay over ssh stdio\./);
	assert.ok(press("\x1b"), "Esc leaves the recall");
	assert.doesNotMatch(frame(), /^ RECALL /m);
	assert.equal(listed().length > 12, true);
	assert.equal(press("\x1b"), false, "and then is the app's, which goes back to the sessions");
	for (const key of ["p", "x", "1", "\t", "q"]) assert.equal(press(key), false, `${JSON.stringify(key)} is not the page's`);
});

test("a long list is read a window at a time around the cursor, which stays on its memory as others arrive", (t) => {
	mock.timers.enable({ apis: ["Date"], now: NOW });
	t.after(() => mock.timers.reset());
	// mem_000 is the newest.
	const entries = Array.from({ length: 450 }, (_, index) => entry(`mem_${String(index).padStart(3, "0")}`, { updatedAt: NOW - (index + 1) * MINUTE, createdAt: NOW - (index + 1) * MINUTE }));
	const root = project(t, { version: 1, entries });
	const ctx = viewing(root);
	const page = new MemoriesPage();
	const ui = pageHost(ctx);
	page.enter(ui.host);
	const frame = () => strip(page.render(ctx, room(120), 40).join("\n"));
	const wheel = (delta: number) => page.handleMouse({ type: "wheel", button: "none", x: 10, y: 10, screenX: 10, screenY: 10, width: 120, height: 40, shift: false, alt: false, ctrl: false, wheelDelta: delta }, ui.host);
	assert.match(frame(), / 450 memories · saved 21m ago +1–\d+ of 450 /);
	assert.deepEqual(memoryQuery(page.state), find());
	assert.equal(ctx.memories.view({ cwd: root }).page?.rows.length, MEMORY_WINDOW_MAX, "the first window");

	assert.ok(wheel(250));
	assert.deepEqual(memoryQuery(page.state), find({ offset: 100 }), "the window follows the cursor");
	assert.match(frame(), /^▌ episodic +Assistant turn +4h11m 0\.45 +— inferred +(?:pi-message +)?content of mem_250 *$/m);
	assert.match(frame(), /── Assistant turn · mem_250 · episodic · inferred ─/);
	assert.doesNotMatch(frame(), /^[▌ ] …/m, "every row in view is among those read");
	wheel(1000);
	assert.match(frame(), /^▌ episodic +Assistant turn +7h30m 0\.45 +— inferred +(?:pi-message +)?content of mem_449 *$/m, "the cursor stops at the last memory");
	assert.match(frame(), /–450 of 450 /);
	assert.deepEqual(memoryQuery(page.state), find({ offset: 300 }));
	assert.ok(page.handleInput("k", ui.host));
	assert.match(frame(), /^▌ .* content of mem_448 *$/m);

	// A session records three more: they are listed first, and the cursor is still on mem_448.
	save(root, { version: 1, entries: [...["a", "b", "c"].map((name) => entry(`mem_new_${name}`, { updatedAt: NOW, createdAt: NOW })), ...entries] }, NOW);
	mock.timers.tick(5000);
	page.tick(ui.host);
	assert.match(frame(), / 453 memories /);
	assert.match(frame(), /^▌ .* content of mem_448 *$/m);
	assert.match(frame(), /── Assistant turn · mem_448 · /);
	// The list gets shorter than where the cursor is: it goes to the new end.
	save(root, { version: 1, entries: entries.slice(0, 40) }, NOW + 1);
	mock.timers.tick(5000);
	page.tick(ui.host);
	page.render(ctx, 120, 40);
	page.tick(ui.host);
	assert.match(frame(), /^▌ .* content of mem_039 *$/m);
	assert.match(frame(), /–40 of 40 /);

	// A click takes the cursor to a row.
	const lines = frame().split("\n");
	const y = lines.findIndex((line) => /content of mem_030 *$/.test(line));
	const click = (type: "press" | "click") => page.handleMouse({ type, button: "left", x: 10, y, screenX: 10, screenY: y, width: 120, height: 40, shift: false, alt: false, ctrl: false }, ui.host);
	assert.ok(click("press") && click("click"));
	assert.match(frame(), /^▌ .* content of mem_030 *$/m);
});

test("the memories page adds, rewrites and removes the memory under the cursor, and says when it cannot", async (t) => {
	mock.timers.enable({ apis: ["Date"], now: NOW });
	t.after(() => mock.timers.reset());
	const root = project(t, { version: 1, entries: [
		entry("mem_long", { title: "Long turn", content: "x".repeat(MEMORY_CONTENT_LIMIT + 100), updatedAt: NOW - MINUTE }),
		entry("mem_fact", { type: "semantic", title: "Pairing tokens", content: "A device token is bound to one gateway.", tags: ["security"], verification: "contradicted", confidence: 0.8, updatedAt: NOW - 2 * MINUTE }),
	] });
	const stored = () => readMemory(root)!.entries.map((memory) => memory.title);
	const ctx = viewing(root);
	const label = rowLabel(ctx.selected);
	const page = new MemoriesPage();
	const ui = pageHost(ctx);
	page.enter(ui.host);
	const frame = () => strip(page.render(ctx, 160, 40).join("\n"));
	const press = (key: string) => page.handleInput(key, ui.host);
	assert.doesNotMatch(frame(), /read-only/);

	// Add: an empty form; what the store refuses is the form's to show, and nothing is noted as done.
	assert.ok(press("A"));
	assert.deepEqual([ui.forms[0].title, ui.forms[0].draft], [`Add a memory · ${label}`, NEW_MEMORY]);
	await assert.rejects(ui.forms[0].save({ ...NEW_MEMORY, title: " ", content: "Tag only from main." }), { message: "Give the memory a title" });
	assert.deepEqual(ui.notes, []);
	await ui.forms[0].save({ ...NEW_MEMORY, type: "procedural", title: "Release rule", content: "Tag only from main." });
	assert.deepEqual(ui.notes, [`memory added to ${label}`]);
	assert.deepEqual(stored(), ["Long turn", "Pairing tokens", "Release rule"]);
	assert.match(frame(), /^▌ procedural +Release rule .*\n {2}episodic +Long turn .*\n {2}semantic +Pairing tokens /m, "read again at once, with the cursor on the new memory");

	// Edit: the memory under the cursor as it is, even where it says what a person cannot choose.
	mock.timers.tick(1000);
	assert.ok(press("j") && press("j") && press("E"));
	assert.deepEqual([ui.forms[1].title, ui.forms[1].draft], ["Edit memory · mem_fact", { type: "semantic", title: "Pairing tokens", content: "A device token is bound to one gateway.", tags: ["security"], verification: "contradicted", confidence: 0.8 }]);
	await assert.rejects(ui.forms[1].save(ui.forms[1].draft), { message: "Nothing was changed" });
	await ui.forms[1].save({ ...ui.forms[1].draft, content: "A device token is bound to one gateway and one device." });
	assert.equal(ui.notes.at(-1), `memory saved in ${label}`);
	assert.match(frame(), /^▌ semantic +Pairing tokens +0s 0\.80 +— contradicted +user +A device token is bound to one gateway and one device\./m);
	// The form was opened on the memory as listed: saving it once more would write over what was just saved.
	await assert.rejects(ui.forms[1].save({ ...ui.forms[1].draft, title: "Tokens" }), { message: "This memory changed after the list was read; read it again first" });

	// A memory longer than a row shows would be cut by saving it: it can only be removed, after a yes.
	assert.ok(press("j") && press("j") && press("E"));
	assert.equal(ui.forms.length, 2);
	assert.equal(ui.notes.at(-1), "Part of this memory is longer than pi-dash shows, so it cannot be edited from here; it can be removed");
	assert.ok(press("D"));
	assert.deepEqual([ui.confirms[0].title, ui.confirms[0].message], ["Remove memory", `Remove "Long turn" (mem_long) from what GatPi-Harness remembers about ${label}? It is not kept anywhere else.`]);
	assert.deepEqual(stored(), ["Long turn", "Pairing tokens", "Release rule"], "nothing goes before the answer");
	ui.confirms[0].yes();
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(ui.notes.at(-1), `memory removed from ${label}`);
	assert.deepEqual(stored(), ["Pairing tokens", "Release rule"]);

	// A session that cannot take a change would write its copy over it: the page is read-only and the keys say why.
	ctx.store.setState(101, { ...ctx.store.rows.get("101")!.bridge!, memoryWriter: undefined });
	assert.match(frame(), /^ Memories .* 2 memories · saved [^·]+ · read-only /m);
	for (const key of ["A", "E", "D"]) {
		assert.ok(press(key));
		assert.equal(ui.notes.at(-1), `${label} would overwrite the change: update its GatPi-Harness and /reload it, or close it`, key);
	}
	assert.deepEqual([ui.forms.length, ui.confirms.length], [2, 1]);

	// Nothing under the cursor, and no project at all.
	const empty = viewing(project(t, { version: 1, entries: [] }));
	const blank = new MemoriesPage();
	const none = pageHost(empty);
	blank.enter(none.host);
	assert.ok(blank.handleInput("E", none.host) && blank.handleInput("D", none.host));
	assert.deepEqual(none.notes, ["No memory under the cursor", "No memory under the cursor"]);
	assert.ok(blank.handleInput("A", none.host));
	assert.equal(none.forms.length, 1, "a first memory can be added");
	empty.selected = undefined as never;
	assert.ok(blank.handleInput("A", none.host));
	assert.equal(none.notes.at(-1), "No project to change the memories of");
});

test("the memories page says why it lists nothing", (t) => {
	mock.timers.enable({ apis: ["Date"], now: NOW });
	t.after(() => mock.timers.reset());
	const shown = (root: string | undefined, prepare: (page: MemoriesPage) => void = () => {}) => {
		const ctx = viewing(root ?? "/nonexistent");
		if (root === undefined) ctx.selected = undefined as never;
		const page = new MemoriesPage();
		prepare(page);
		page.enter(pageHost(ctx).host);
		const lines = page.render(ctx, 200, 30).map(strip);
		assert.ok(lines.length <= 29);
		return lines.slice(1).join("\n");
	};
	assert.match(shown(undefined), /^ Memories +newest +oldest .* title *\n\n  No session selected\. *\n  The page lists the memories of the selected session's project\. *$/);
	assert.match(shown(project(t)), /\n  No memories recorded in this project\. *\n  GatPi-Harness writes them as pi sessions work in it\. *$/);
	assert.match(shown(project(t, "{")), /\n  The memories of this project cannot be shown: the project's memory file is not valid JSON\. *\n  \.pi\/cognitive-automation\/cognitive-memory\.json in the project is GatPi-Harness's file\. *$/);
	assert.match(shown(project(t, { version: 1, entries: [] })), / 0 memories · saved 21m ago .*\n\n  The project's memory is empty\. *$/);
	const one = { version: 1, entries: [entry("mem_1"), { nonsense: true }] };
	assert.match(shown(project(t, one), (page) => void (page.state.text = "unicorn")), / 2 memories · 0 match · 1 not in the harness's format · saved 21m ago .*\n FIND +unicorn *\n\n  No memory matches\. *\n  \/ changes the text, f the filters\. *$/);
	assert.match(shown(project(t, one), (page) => void (page.state.recall = { text: "anything", scope: "turn" })), / 0 recalled of the 0 scored · 2 memories .*\n RECALL anything .*\n\n  A session would recall nothing for this prompt when a turn starts\. *\n  A turn recalls semantic, procedural and strategic memories only; f lists what \/cognitive-memory recalls for it\. *$/);
	assert.match(shown(project(t, one), (page) => void (page.state.recall = { text: "anything", scope: "command" })), / 1 recalled of the 1 scored · 2 memories /);

	// A session of a host that cannot be asked: said, and what was read before stays listed.
	const ctx = fleet(NOW);
	ctx.store.setState(601, { ...ctx.store.rows.get("101")!.bridge!, pid: 601, cwd: "/home/rob/dev/elsewhere" }, "spark2");
	ctx.selected = ctx.store.rows.get("spark2:601")!;
	const page = new MemoriesPage();
	const host = pageHost(ctx).host;
	page.enter(host);
	assert.match(strip(page.render(ctx, 140, 30).join("\n")), /\n  The memories of this project cannot be asked for: spark2 is offline\. *$/);
	ctx.memories.apply({ host: "spark2", cwd: "/home/rob/dev/elsewhere" }, memoryQuery(page.state), memoryPage(NOW));
	mock.timers.tick(5000);
	page.tick(host);
	assert.match(strip(page.render(ctx, 140, 30).join("\n")), / 64 memories · saved 21m ago · spark2 is offline /);
});

/** A store as the harness keeps one above 8 MiB: numbered parts and a manifest that names them. */
function saveInParts(root: string, memory: unknown, partBytes: number, damage: (manifest: Record<string, unknown>) => void = () => {}): void {
	const chunks = join(root, ".pi", "cognitive-automation", "!chunks");
	mkdirSync(join(chunks, "cognitive-memory"), { recursive: true });
	const whole = Buffer.from(`${JSON.stringify(memory, null, 2)}\n`);
	const names: string[] = [];
	for (let offset = 0; offset < whole.length; offset += partBytes) {
		names.push(`${String(names.length + 1).padStart(4, "0")}.part`);
		writeFileSync(join(chunks, "cognitive-memory", names.at(-1)!), whole.subarray(offset, offset + partBytes));
	}
	const manifest = { schemaVersion: 1, key: "cognitive-memory", bytes: whole.length, sha256: createHash("sha256").update(whole).digest("hex"), chunks: names, createdAt: new Date(NOW).toISOString() };
	damage(manifest);
	writeFileSync(join(chunks, "cognitive-memory.json"), JSON.stringify(manifest));
}

test("a memory the harness keeps in parts is read whole, and a damaged one is said to be", (t) => {
	const root = project(t);
	saveInParts(root, FIXTURE.memory, 4096);
	const memory = readMemory(root)!;
	assert.equal(memory.entries.length, 34);
	assert.equal(readdirSync(join(root, ".pi", "cognitive-automation", "!chunks", "cognitive-memory")).length > 5, true, "it took several parts");
	assert.deepEqual(queryMemories(root, find({ text: "relay_version" }), NOW).rows.map((row) => row.title), ["File changed: src/relay/protocol.ts", "Relay protocol"]);
	// A session reads the parts while their manifest is there, whatever an older whole file says.
	save(root, { version: 1, entries: [entry("mem_stale")] }, NOW);
	assert.equal(readMemory(root)!.entries.length, 34);

	const broken = (damage: Parameters<typeof saveInParts>[3]) => {
		const directory = project(t);
		saveInParts(directory, FIXTURE.memory, 4096, damage);
		return queryMemories(directory, find(), NOW).error;
	};
	assert.equal(broken((manifest) => void (manifest.sha256 = "0".repeat(64))), "the project's memory is stored in parts that are damaged (they do not add up to what the manifest names)");
	assert.equal(broken((manifest) => void (manifest.chunks = [...(manifest.chunks as string[]), "0099.part"])), "the project's memory is stored in parts that are damaged (0099.part is missing)");
	assert.equal(broken((manifest) => void (manifest.chunks = ["../../../../etc/passwd"])), "the project's memory is stored in parts that are damaged (a part's name is not the harness's)");
	assert.equal(broken((manifest) => void (manifest.key = "reasoning-runtime")), "the project's memory is stored in parts that are damaged (its manifest is not the harness's)");
});

interface Written { change: MemoryChange; entry: Record<string, unknown> }
const WRITTEN = (FIXTURE as unknown as { written: Written[] }).written;

test("what a change writes is an entry GatPi-Harness loads as it is", () => {
	// scripts/memory-recall-fixture.ts checked each of these against the harness's own loader.
	assert.equal(WRITTEN.length, 6);
	for (const { change, entry: written } of WRITTEN) {
		const planned = planChange(FIXTURE.memory.entries, change, NOW, (type) => `mem_${type}_feedc0de`);
		// A new memory must be the first under its id; a rewritten one takes the place of the entry as it was read.
		assert.deepEqual(planned.store, { kind: "put", entry: written, replaces: change.kind === "update" ? change.updatedAt : null }, `${change.kind}: ${String(written.title)}`);
		assert.deepEqual([planned.row?.id, planned.row?.title, planned.row?.source], [written.id, written.title, "user"]);
	}
	const [added, , , guess, rewritten] = WRITTEN.map((item) => item.entry);
	assert.deepEqual([added.createdAt, added.updatedAt, added.lastAccessedAt, added.usageFrequency, added.expiresAt, added.architectureWeight], [NOW, NOW, NOW, 0, null, 1], "new now, never recalled, and weighed by its tags, kind and words as the harness would");
	assert.equal(guess.speculative, true, "a speculative memory is marked as the harness marks one");
	const turn = FIXTURE.memory.entries.find((item) => item.id === rewritten.id)!;
	assert.deepEqual([turn.title, (turn.provenance as { source: string }).source, turn.type], ["Assistant turn", "pi-message", "episodic"]);
	assert.deepEqual([rewritten.createdAt, rewritten.usageFrequency, rewritten.lastAccessedAt, rewritten.kind], [turn.createdAt, turn.usageFrequency, turn.lastAccessedAt, turn.kind], "an edit keeps the harness's bookkeeping");
	assert.deepEqual([rewritten.updatedAt, rewritten.provenance], [NOW, { source: "user" }], "and makes the memory its editor's, from now");
});

const leftovers: string[] = [];
after(() => {
	for (const directory of leftovers) rmSync(directory, { recursive: true, force: true });
});
/** A project directory holding `entries`, for a check inside a test that makes several. */
function holding(entries: unknown[]): string {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-memory-"));
	leftovers.push(root);
	save(root, { version: 1, entries }, NOW);
	return root;
}

test("a change is checked against the store as it is: what is there, whether it moved on, and what would repeat", () => {
	const entries = FIXTURE.memory.entries;
	const relay = entries.find((item) => item.title === "Relay protocol") as { id: string; updatedAt: number; content: string };
	const draft: MemoryDraft = { type: "semantic", title: "Relay protocol", content: "A relay change bumps RELAY_VERSION.", tags: ["architecture"], verification: "verified", confidence: 0.92 };
	const fails = (change: unknown, message: RegExp) => assert.throws(() => planChange(entries, change as MemoryChange, NOW), message);

	// A draft is cleaned, not trusted: one-line title, no control sequences, each tag once.
	const cleaned = planChange(entries, { kind: "add", draft: { ...draft, title: "  A \x1b[31mtitle\x1b[0m\non two lines ", content: "line one  \r\nline \x1b]0;x\x07two\t\n\n", tags: ["api", "api", " convention "] } }, NOW).row!;
	assert.deepEqual([cleaned.title, cleaned.content, cleaned.tags, cleaned.recalls, cleaned.recalledAt], ["A title on two lines", "line one\nline two", ["api", "convention"], 0, undefined]);
	assert.match(cleaned.id, /^mem_semantic_[0-9a-f]{8}$/);
	for (const [bad, message] of [
		[{ ...draft, type: "dream" }, /A memory is episodic, semantic, procedural, strategic/], [{ ...draft, title: " \n " }, /Give the memory a title/], [{ ...draft, title: "x".repeat(201) }, /longer than 200 characters/],
		[{ ...draft, content: " \x1b[0m " }, /Give the memory a text/], [{ ...draft, content: "x".repeat(2001) }, /longer than 2,000 characters/], [{ ...draft, tags: ["two words"] }, /A tag is one word/],
		[{ ...draft, tags: Array.from({ length: 21 }, (_, index) => `tag${index}`) }, /at most 20 tags/], [{ ...draft, tags: "api" }, /Tags are a list of words/], [{ ...draft, verification: "contradicted" }, /A memory is verified, corroborated, inferred, speculative, stale/],
		[{ ...draft, confidence: 1.2 }, /a number from 0 to 1/], [{ ...draft, confidence: "high" }, /a number from 0 to 1/], [undefined, /The memory to save is missing/],
	] as const) fails({ kind: "add", draft: bad }, message);
	fails({ kind: "replace" }, /Unknown change/);
	fails(null, /Unknown change/);

	// One memory of a kind per text, however it is spelled; another kind may say the same.
	fails({ kind: "add", draft: { ...draft, content: `${relay.content.toUpperCase().replace(/ /g, "   ")} !` } }, /The same text is already remembered as "Relay protocol" \(mem_semantic_\w+\)/);
	assert.equal(planChange(entries, { kind: "add", draft: { ...draft, type: "procedural", content: relay.content } }, NOW).row?.type, "procedural");

	// An update or a removal names the memory and when it was last written.
	const update = { kind: "update", id: relay.id, updatedAt: relay.updatedAt, draft } as const;
	const planned = planChange(entries, update, NOW);
	assert.deepEqual([planned.row?.id, planned.row?.content, planned.row?.updatedAt, planned.row?.recalls], [relay.id, "A relay change bumps RELAY_VERSION.", NOW, 57]);
	assert.deepEqual(planned.audit, { at: NOW, action: "update", id: relay.id, type: "semantic", provenance: { source: "user" } });
	assert.equal(planChange(entries, update, relay.updatedAt - 5000).row?.updatedAt, relay.updatedAt + 1, "the time of writing always moves on, whatever this machine's clock says");
	fails({ ...update, updatedAt: relay.updatedAt - 1 }, /changed after the list was read/);
	fails({ ...update, id: "mem_gone" }, /no longer there/);
	fails({ ...update, draft: { ...draft, content: relay.content, tags: ["architecture", "api", "contract"] } }, /Nothing was changed/);
	fails({ ...update, draft: { ...draft, content: (entries.find((item) => item.title === "Gateway security invariant") as { content: string }).content } }, /already remembered as "Gateway security invariant"/);
	assert.equal(planChange(entries, { ...update, draft: { ...draft, content: relay.content, tags: ["architecture", "api", "contract"], confidence: 0.5 } }, NOW).row?.confidence, 0.5, "the same text is no repeat of itself");
	// A verification the harness wrote and a person may not choose stays while it is not changed.
	const reviewed = entries.find((item) => item.verification === "reviewed") as { id: string; updatedAt: number };
	assert.equal(planChange(entries, { kind: "update", id: reviewed.id, updatedAt: reviewed.updatedAt, draft: { ...draft, title: "Fonts", content: "Use Source Code Pro.", verification: "reviewed" } }, NOW).row?.verification, "reviewed");
	// An entry longer than a row shows cannot be saved back from what is shown.
	const long = [...entries, entry("mem_long", { content: "x".repeat(2001) }), entry("mem_tagged", { tags: Array.from({ length: 21 }, (_, index) => `t${index}`) })];
	const listed = holding(long);
	for (const id of ["mem_long", "mem_tagged"]) {
		assert.equal(queryMemories(listed, find({ text: id }), NOW).rows[0].clipped, true);
		assert.throws(() => planChange(long, { kind: "update", id, updatedAt: NOW - 60 * MINUTE, draft }, NOW), /longer than pi-dash shows.*it can be removed/);
		assert.deepEqual(planChange(long, { kind: "remove", id, updatedAt: NOW - 60 * MINUTE }, NOW).store, { kind: "remove", id, updatedAt: NOW - 60 * MINUTE });
	}
	assert.equal(queryMemories(listed, find({ text: relay.id }), NOW).rows[0].clipped, undefined);

	const removal = planChange(entries, { kind: "remove", id: relay.id, updatedAt: relay.updatedAt }, NOW);
	assert.deepEqual([removal.store, removal.row], [{ kind: "remove", id: relay.id, updatedAt: relay.updatedAt }, undefined]);
	assert.deepEqual(removal.audit, { at: NOW, action: "removeWhere", removed: [{ id: relay.id, type: "semantic", title: "Relay protocol", reason: "removed by the user" }] });
	fails({ kind: "remove", id: relay.id, updatedAt: 1 }, /changed after the list was read/);
	fails({ kind: "remove", id: "mem_gone", updatedAt: 1 }, /no longer there/);
});

/** The sessions of this machine as the store lists them: open in `cwd`, with or without a bridge and a memory service. */
function sessions(...open: { pid: number; cwd: string; writer?: boolean; bridge?: boolean; connected?: boolean }[]): Store {
	const store = new Store(() => {});
	const base = fleet(NOW).store.rows.get("101")!.bridge!;
	const unbridged = open.filter((session) => session.bridge === false).map(({ pid, cwd }) => ({ pid, cwd, startedAt: NOW }));
	for (const { pid, cwd, writer, bridge, connected } of open) {
		if (bridge === false) continue;
		store.setState(pid, { ...base, pid, cwd, sessionId: `session-${pid}`, instanceId: `instance-${pid}`, name: `s${pid}`, memoryWriter: writer ? true : undefined });
		if (connected === false) store.disconnect(pid, true);
	}
	if (unbridged.length) store.applySample({ resources: new Map(), piProcesses: unbridged, host: { cpu: 0, cores: 1, load: [0, 0, 0], memUsed: 0, memTotal: 1 } } as never, undefined, NOW);
	return store;
}

test("a project without an open session has its file changed, as the harness would write it", async (t) => {
	const root = project(t, { ...FIXTURE.memory, audit: [{ at: 1, action: "retrieve" }], lastConsolidatedAt: 7 });
	const file = join(root, ".pi", "cognitive-automation", "cognitive-memory.json");
	const elsewhere = sessions({ pid: 11, cwd: "/somewhere/else" }, { pid: 12, cwd: root, writer: true });
	elsewhere.bye(12, "quit");
	const never = async () => assert.fail("no session is asked");
	const stored = () => JSON.parse(readFileSync(file, "utf8")) as { version: number; lastConsolidatedAt: number; entries: Record<string, unknown>[]; audit: Record<string, unknown>[] };
	const before = stored().entries;

	const draft: MemoryDraft = { type: "semantic", title: "Memory file", content: "Sessions write their copy over it.", tags: ["architecture"], verification: "verified", confidence: 0.9 };
	const added = (await changeMemory(root, { kind: "add", draft }, NOW, elsewhere.ordered(), never))!;
	assert.deepEqual([added.title, added.source, added.updatedAt], ["Memory file", "user", NOW]);
	if (!WINDOWS) assert.equal(statSync(file).mode & 0o777, 0o600, "private, like the harness's"); // Windows has no mode bits to compare
	assert.match(readFileSync(file, "utf8"), /^\{\n  "version": 1,\n/, "and indented as it writes it");
	assert.deepEqual([stored().version, stored().lastConsolidatedAt, stored().entries.length], [1, 7, 35]);
	assert.deepEqual(stored().entries.slice(0, 34), before, "every other entry is as it was");
	assert.deepEqual(stored().entries.at(-1)?.id, added.id);
	assert.deepEqual(stored().audit, [{ at: 1, action: "retrieve" }, { at: NOW, action: "remember", id: added.id, type: "semantic", provenance: { source: "user" } }]);
	assert.deepEqual(queryMemories(root, find({ text: "sessions write" }), NOW).rows.map((row) => row.id), [added.id], "the list has it at once");

	const edited = (await changeMemory(root, { kind: "update", id: added.id, updatedAt: added.updatedAt, draft: { ...draft, content: "Every open session writes its copy over it.", confidence: 0.8 } }, NOW + 1000, [], never))!;
	assert.deepEqual([edited.id, edited.content, edited.confidence, edited.updatedAt, edited.createdAt], [added.id, "Every open session writes its copy over it.", 0.8, NOW + 1000, NOW]);
	const relay = before.find((item) => item.title === "Relay protocol") as { id: string; updatedAt: number };
	await changeMemory(root, { kind: "update", id: relay.id, updatedAt: relay.updatedAt, draft: { ...draft, title: "Relay protocol", content: "A relay change bumps RELAY_VERSION." } }, NOW + 2000, [], never);
	assert.equal(stored().entries.findIndex((item) => item.id === relay.id), before.findIndex((item) => item.id === relay.id), "an edited memory keeps its place");
	await assert.rejects(changeMemory(root, { kind: "update", id: added.id, updatedAt: added.updatedAt, draft }, NOW + 3000, [], never), /changed after the list was read/, "the first reading of it is out of date");
	assert.equal(await changeMemory(root, { kind: "remove", id: added.id, updatedAt: edited.updatedAt }, NOW + 4000, [], never), null);
	assert.deepEqual([stored().entries.length, stored().entries.some((item) => item.id === added.id)], [34, false]);
	assert.deepEqual(stored().audit.map((record) => record.action), ["retrieve", "remember", "update", "update", "removeWhere"]);
	assert.deepEqual(readdirSync(join(root, ".pi", "cognitive-automation")), ["cognitive-memory.json"], "nothing is left beside the file");

	// A project the harness has not written in yet gets its file; a store kept in parts becomes one file a session reads.
	const fresh = project(t);
	await changeMemory(fresh, { kind: "add", draft }, NOW, [], never);
	assert.equal(queryMemories(fresh, find(), NOW).total, 1);
	if (!WINDOWS) assert.equal(statSync(join(fresh, ".pi", "cognitive-automation")).mode & 0o777, 0o700);
	const parted = project(t);
	saveInParts(parted, FIXTURE.memory, 4096);
	await changeMemory(parted, { kind: "add", draft }, NOW, [], never);
	assert.deepEqual(readdirSync(join(parted, ".pi", "cognitive-automation", "!chunks")), [], "the parts would be read instead of the file");
	assert.equal(queryMemories(parted, find(), NOW).total, 35);
	// A project whose directory is gone is not made again for its memory.
	await assert.rejects(changeMemory(join(fresh, "gone"), { kind: "add", draft }, NOW, [], never), /The project's directory is no longer there/);
	assert.equal(existsSync(join(fresh, "gone")), false);
	// A store that cannot be read is not replaced by a new one.
	const damaged = project(t, "{");
	await assert.rejects(changeMemory(damaged, { kind: "add", draft }, NOW, [], never), /not valid JSON/);
	assert.equal(readFileSync(join(damaged, ".pi", "cognitive-automation", "cognitive-memory.json"), "utf8"), "{");
});

test("sessions open in the project store the change and take it in, or it is refused", async (t) => {
	const root = project(t, FIXTURE.memory);
	const file = join(root, ".pi", "cognitive-automation", "cognitive-memory.json");
	const untouched = readFileSync(file, "utf8");
	const draft: MemoryDraft = { type: "semantic", title: "Memory file", content: "Sessions merge what they save into it.", tags: [], verification: "verified", confidence: 0.9 };
	const sent: [string, Command][] = [];
	const send = async (row: SessionRow, command: Command) => void sent.push([row.key, command]);

	// Each session of the project is asked; one working elsewhere is not. A session stores the change, not the dashboard.
	const two = sessions({ pid: 21, cwd: root, writer: true }, { pid: 22, cwd: "/somewhere/else" }, { pid: 23, cwd: root, writer: true });
	assert.equal(memoryChangeBlocked(two.ordered(), root), undefined);
	const added = (await changeMemory(root, { kind: "add", draft }, NOW, two.ordered(), send))!;
	assert.deepEqual(sent.map(([key, command]) => [key, command.kind]), [["21", "memory"], ["23", "memory"]]);
	const [first, second] = sent.map(([, command]) => (command as Extract<Command, { kind: "memory" }>).change);
	assert.deepEqual(first, second, "the same entry, under the same id, for every session");
	assert.deepEqual(first.kind === "put" && [first.entry.id, first.entry.title, first.entry.createdAt, first.replaces], [added.id, "Memory file", NOW, null], "a new memory: there must be none under its id");
	assert.equal(readFileSync(file, "utf8"), untouched);
	assert.deepEqual(readdirSync(join(root, ".pi", "cognitive-automation")), ["cognitive-memory.json"], "the lock the store was read under is released");
	// A change to a memory names it as it was read: the session refuses when it is no longer that.
	const relay = FIXTURE.memory.entries.find((item) => item.title === "Relay protocol") as { id: string; updatedAt: number };
	sent.length = 0;
	const edited = (await changeMemory(root, { kind: "update", id: relay.id, updatedAt: relay.updatedAt, draft: { ...draft, title: "Relay protocol" } }, NOW, two.ordered(), send))!;
	const put = (sent[0][1] as Extract<Command, { kind: "memory" }>).change;
	assert.deepEqual(put.kind === "put" && [put.entry.id, put.entry.updatedAt, put.replaces], [relay.id, edited.updatedAt, relay.updatedAt]);
	sent.length = 0;
	assert.equal(await changeMemory(root, { kind: "remove", id: relay.id, updatedAt: relay.updatedAt }, NOW, two.ordered(), send), null);
	assert.deepEqual(sent.map(([, command]) => command), [{ kind: "memory", change: { kind: "remove", id: relay.id, updatedAt: relay.updatedAt } }, { kind: "memory", change: { kind: "remove", id: relay.id, updatedAt: relay.updatedAt } }]);

	// A session whose harness does not merge would write its copy over the change: nothing is changed anywhere.
	sent.length = 0;
	const refused = async (store: Store, reason: RegExp) => {
		assert.match(memoryChangeBlocked(store.ordered(), root) ?? "", reason);
		await assert.rejects(changeMemory(root, { kind: "add", draft }, NOW, store.ordered(), send), (error: Error) => reason.test(error.message));
	};
	await refused(sessions({ pid: 31, cwd: root, writer: true }, { pid: 32, cwd: root }), /^s32 would overwrite the change: update its GatPi-Harness and \/reload it, or close it$/);
	await refused(sessions({ pid: 33, cwd: root, writer: true, connected: false }), /^s33 cannot be reached and would overwrite the change$/);
	await refused(sessions({ pid: 34, cwd: root, bridge: false }), / has no current bridge and would overwrite the change: \/reload it, or close it$/);
	const outdated = sessions({ pid: 35, cwd: root, writer: true });
	outdated.incompatible(35, 3);
	await refused(outdated, /^s35 has no current bridge/);
	assert.deepEqual(sent, []);
	assert.equal(readFileSync(file, "utf8"), untouched);
	// A problem with the change itself is found before any session is asked.
	await assert.rejects(changeMemory(root, { kind: "remove", id: relay.id, updatedAt: 1 }, NOW, two.ordered(), send), /changed after the list was read/);
	assert.deepEqual(sent, []);

	// Stored by one session is stored: another that does not answer merges it when it next saves.
	const asked: string[] = [];
	const failing = (...keys: string[]) => async (row: SessionRow) => {
		asked.push(row.key);
		if (keys.includes(row.key)) throw row.key === "21" ? new UncertainCommandError("no acknowledgement") : new Error("could not save");
	};
	assert.equal((await changeMemory(root, { kind: "add", draft }, NOW, two.ordered(), failing("23")))?.title, "Memory file");
	assert.equal((await changeMemory(root, { kind: "add", draft }, NOW, two.ordered(), failing("21")))?.title, "Memory file", "the next session is asked when the first did not answer");
	assert.deepEqual(asked, ["21", "23", "21", "23"]);
	// Stored by none, it failed: with the first session's reason, and as unknown when one of them may still have taken it.
	await assert.rejects(changeMemory(root, { kind: "add", draft }, NOW, two.ordered(), async (row) => { throw new Error(`memory ${row.key} changed since it was read`); }), (error: Error) => !(error instanceof UncertainCommandError) && error.message === "s21: memory 21 changed since it was read");
	await assert.rejects(changeMemory(root, { kind: "add", draft }, NOW, two.ordered(), failing("21", "23")), (error: Error) => error instanceof UncertainCommandError && error.message === "s21: no acknowledgement");
	assert.equal(readFileSync(file, "utf8"), untouched);
});

test("the project's store is changed under the harness's lock, and two changes at once are one after the other", async (t) => {
	const root = project(t, FIXTURE.memory);
	const directory = join(root, ".pi", "cognitive-automation");
	const lock = join(directory, "cognitive-memory.json.lock");
	const draft = (title: string): MemoryDraft => ({ type: "semantic", title, content: `${title}: a text of its own.`, tags: [], verification: "verified", confidence: 0.9 });
	const never = async () => assert.fail("no session is open");
	const titles = () => readMemory(root)!.entries.map((entry) => entry.title);

	// Two dashboards add at the same moment: each reads the store the other has finished with.
	await Promise.all(["First", "Second", "Third", "Fourth"].map((title) => changeMemory(root, { kind: "add", draft: draft(title) }, NOW, [], never)));
	assert.deepEqual(titles().slice(34).sort(), ["First", "Fourth", "Second", "Third"]);
	assert.deepEqual(readdirSync(directory), ["cognitive-memory.json"]);
	// Each write begins with a revision of its own: a session sees by it that the store is not what it last read.
	const revision = () => (JSON.parse(readFileSync(join(directory, "cognitive-memory.json"), "utf8")) as { revision: string }).revision;
	const before = revision();
	assert.match(readFileSync(join(directory, "cognitive-memory.json"), "utf8"), /^\{\n  "version": 1,\n  "revision": "[0-9a-f-]{36}",\n/);
	await changeMemory(root, { kind: "add", draft: draft("Fifth") }, NOW, [], never);
	assert.notEqual(revision(), before);

	// A session that is saving holds the lock: the change waits for it, and reads what the session saved.
	writeFileSync(lock, JSON.stringify({ pid: process.pid }));
	let done = false;
	const waiting = changeMemory(root, { kind: "add", draft: draft("Sixth") }, NOW, [], never).then(() => { done = true; });
	await new Promise((resolve) => setTimeout(resolve, 60));
	assert.equal(done, false, "held by a process that is alive");
	const saved = JSON.parse(readFileSync(join(directory, "cognitive-memory.json"), "utf8")) as { entries: unknown[] };
	writeFileSync(join(directory, "cognitive-memory.json"), JSON.stringify({ ...saved, entries: [...saved.entries, entry("mem_session", { title: "Saved by the session" })] }));
	rmSync(lock);
	await waiting;
	assert.deepEqual(titles().slice(-2), ["Saved by the session", "Sixth"], "what the session saved meanwhile is kept");
	// A lock left by a process that is gone is taken over; one nobody wrote is not touched.
	writeFileSync(lock, JSON.stringify({ pid: 2 ** 22 + 1 }));
	await changeMemory(root, { kind: "add", draft: draft("Seventh") }, NOW, [], never);
	assert.equal(titles().at(-1), "Seventh");
	writeFileSync(lock, "{}");
	await assert.rejects(changeMemory(root, { kind: "add", draft: draft("Eighth") }, NOW, [], never), /The lock of the project's memory is not one GatPi-Harness wrote/);
	rmSync(lock);
	assert.deepEqual(readdirSync(directory), ["cognitive-memory.json"], "its own claim is removed either way");
});

interface ServiceStep {
	session: string;
	change: Extract<Command, { kind: "memory" }>["change"];
	applied?: boolean;
	error?: string;
	stored: Record<string, unknown> | null;
}

test("the stand-in for a session's memory service answers as GatPi-Harness does", (t) => {
	// scripts/memory-recall-fixture.ts recorded these from the harness's own service, two sessions on one store.
	const steps = (FIXTURE as unknown as { service: ServiceStep[] }).service;
	assert.ok(steps.length >= 10);
	const root = project(t, FIXTURE.memory);
	const sessions = new Map<string, SessionMemory>();
	for (const [index, step] of steps.entries()) {
		if (!sessions.has(step.session)) sessions.set(step.session, new SessionMemory(root));
		const id = step.change.kind === "put" ? step.change.entry.id : step.change.id;
		let outcome: { applied?: boolean; error?: string };
		try {
			outcome = { applied: sessions.get(step.session)!.apply(step.change).applied };
		} catch (error) {
			outcome = { error: (error as Error).message };
		}
		assert.deepEqual(outcome, step.error === undefined ? { applied: step.applied } : { error: step.error }, `step ${index + 1}`);
		const stored = (JSON.parse(readFileSync(join(root, ".pi", "cognitive-automation", "cognitive-memory.json"), "utf8")) as { entries: { id: string }[] }).entries.find((item) => item.id === id) ?? null;
		assert.deepEqual(stored, step.stored, `what is stored after step ${index + 1}`);
	}
});

/** What the harness keeps of an assistant response's text in the turn's memory (diagnosticTextMetadata). */
function kept(text: string): string {
	return `Assistant response metadata; sha256=${sha256(text)}; chars=${text.length}; lines=${text.split(/\r?\n/).length}; bytes=${Buffer.byteLength(text)}`;
}

function sha256(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

/** A line of a pi session log: a message, as pi writes it. */
function logLine(role: "user" | "assistant" | "toolResult", content: unknown[]): string {
	return JSON.stringify({ type: "message", id: Math.random().toString(16).slice(2, 10), parentId: null, timestamp: new Date().toISOString(), message: { role, content, timestamp: Date.now() } });
}

/** A directory of pi session logs: `files` names each log by its project directory and file, with its lines. */
function sessionLogs(t: TestContext, files: Record<string, string>): string {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-sessions-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	for (const [name, text] of Object.entries(files)) {
		mkdirSync(join(root, name, ".."), { recursive: true });
		writeFileSync(join(root, name), text);
	}
	return root;
}

/** A turn of the harness's memory for `text`, written at `createdAt`. */
const turnOf = (text: string, createdAt: number) => ({ response: responseMetadata(kept(text))!, createdAt });

test("an assistant turn's text is found in the session log that has it, taken as the harness hashed it", async (t) => {
	const relay = "The relay speaks JSON lines.\nIts version is checked when it greets.";
	const long = `${"word ".repeat(399)}word`;
	const cut = `${long.slice(0, 1800)}…`;
	const moved = "The project moved to its new path.";
	const oldLog = join("--home-rob-dev-old--", "2026-01-01T00-00-00-000Z_a.jsonl");
	const newLog = join("--home-rob-dev-new--", "2026-01-02T00-00-00-000Z_b.jsonl");
	const root = sessionLogs(t, {
		[oldLog]: [
			JSON.stringify({ type: "session", version: 3, id: "a", timestamp: new Date().toISOString(), cwd: "/home/rob/dev/old" }),
			logLine("user", [{ type: "text", text: "How does the relay talk?" }]),
			// Thinking and tool calls are not the response's text; its text blocks are, one to a line.
			logLine("assistant", [{ type: "thinking", thinking: "private", thinkingSignature: "sig" }, { type: "text", text: "The relay speaks JSON lines." }, { type: "toolCall", id: "t1", name: "read", arguments: { path: "src/relay/protocol.ts" } }, { type: "text", text: "Its version is checked when it greets." }]),
			logLine("assistant", [{ type: "toolCall", id: "t2", name: "bash", arguments: { command: "ls" } }]),
			// Longer than a read of the log at once: one line passed over, and one read whole.
			logLine("toolResult", [{ type: "text", text: "y".repeat(600_000) }]),
			logLine("assistant", [{ type: "text", text: long }, { type: "toolCall", id: "t3", name: "write", arguments: { content: "z".repeat(400_000) } }]),
			"{ damaged",
		].join("\n") + "\n",
		// pi is still writing its last line.
		[newLog]: `${logLine("assistant", [{ type: "text", text: moved }])}\n${logLine("assistant", [{ type: "text", text: "Still being written." }])}`,
	});
	const cachePath = join(root, "cache", "responses-index.json");
	let updated = () => {};
	const index = new ResponseIndex({ sessionRoot: root, cachePath, onUpdate: () => updated() });
	t.after(() => index.close());
	index.scanNow();
	assert.deepEqual(index.find(sha256(relay)), { text: relay, path: join(root, oldLog) });
	assert.equal(index.find(sha256(cut))?.text, cut, "a long response as the harness hashed it: its first 1,800 characters and an ellipsis");
	assert.equal(index.find(sha256(moved))?.path, join(root, newLog), "found in any project's logs: a moved project's turns are in those of its old path");
	assert.equal(index.find(sha256("Still being written.")), undefined, "a line not yet whole is not read");
	assert.deepEqual(responseMetadata(kept(relay)), { sha256: sha256(relay), chars: relay.length, lines: 2, bytes: relay.length });

	const gone = turnOf("A response whose log was removed.", Date.now() - 10 * MINUTE);
	const answer = index.texts([turnOf(relay, Date.now()), turnOf(moved, Date.now()), gone]);
	assert.deepEqual([[...answer.texts.values()], answer.pending], [[relay, moved], false], "a turn written well before the logs were read is in none of them, and not looked for again");

	// The last line is finished and another turn is written: the logs are read again in the background, from where they were.
	const fresh = "Still being written.";
	writeFileSync(join(root, newLog), `${readFileSync(join(root, newLog), "utf8")}\n`);
	const read = new Promise<void>((resolve) => (updated = resolve));
	const revision = index.revision;
	assert.deepEqual(index.texts([turnOf(fresh, Date.now())]).pending, true, "a turn written since the logs were read is looked for");
	await read;
	assert.equal(index.revision, revision + 1);
	assert.deepEqual([...index.texts([turnOf(fresh, Date.now())]).texts.values()], [fresh]);

	// What is kept for the next process: where responses are, not what they say.
	const cache = readFileSync(cachePath, "utf8");
	assert.ok(cache.includes(sha256(relay)));
	assert.doesNotMatch(cache, /relay speaks|moved to its new path|being written/);
	const next = new ResponseIndex({ sessionRoot: root, cachePath });
	t.after(() => next.close());
	assert.deepEqual(next.texts([turnOf(relay, Date.now()), turnOf(fresh, Date.now())]), { texts: new Map([[sha256(relay), relay], [sha256(fresh), fresh]]), pending: false }, "found without reading the logs again");
	assert.equal(next.revision, 0);

	// A log rewritten in place is read again from its start; a response that only a removed log had is gone with it,
	// and one that another log has too is found there.
	writeFileSync(join(root, oldLog), `${logLine("assistant", [{ type: "text", text: "Rewritten." }])}\n`);
	mkdirSync(join(root, "--home-rob-dev-copy--"));
	writeFileSync(join(root, "--home-rob-dev-copy--", "c.jsonl"), `${logLine("assistant", [{ type: "text", text: moved }])}\n`);
	index.scanNow();
	rmSync(join(root, newLog));
	index.scanNow();
	assert.deepEqual([index.find(sha256(relay)), index.find(sha256("Rewritten."))?.text, index.find(sha256(fresh))], [undefined, "Rewritten.", undefined]);
	assert.equal(index.find(sha256(moved))?.path, join(root, "--home-rob-dev-copy--", "c.jsonl"));
	// A log changed under the index since it was read gives no wrong text, and is read again.
	writeFileSync(join(root, "--home-rob-dev-copy--", "c.jsonl"), `${logLine("assistant", [{ type: "text", text: "Replaced." }])}\n`);
	assert.equal(index.find(sha256(moved)), undefined);
	index.scanNow();
	assert.equal(index.find(sha256("Replaced."))?.text, "Replaced.");
});

test("an assistant turn is found and shown by its response's text, and what a change writes is what the harness keeps", (t) => {
	mock.timers.enable({ apis: ["Date"], now: NOW });
	t.after(() => mock.timers.reset());
	const reply = "Paired the phone again after its device token was revoked.";
	const colored = "Colored \x1b[31mred\x1b[0m output.";
	const sessions = sessionLogs(t, { [join("--p--", "s.jsonl")]: `${[logLine("assistant", [{ type: "text", text: reply }]), logLine("assistant", [{ type: "text", text: colored }])].join("\n")}\n` });
	const index = new ResponseIndex({ sessionRoot: sessions });
	t.after(() => index.close());
	index.scanNow();
	const lost = "A response no log has any more.\nIt had two lines.";
	const root = project(t, { version: 1, entries: [
		entry("mem_turn", { content: kept(reply), updatedAt: NOW - MINUTE, createdAt: NOW - MINUTE }),
		entry("mem_colored", { content: kept(colored), updatedAt: NOW - 2 * MINUTE, createdAt: NOW - 2 * MINUTE }),
		entry("mem_lost", { content: kept(lost), updatedAt: NOW - 3 * MINUTE, createdAt: NOW - 3 * MINUTE }),
		entry("mem_note", { type: "semantic", title: "Pairing", content: "A device token is bound to one phone.", provenance: { source: "user" }, updatedAt: NOW - 4 * MINUTE }),
	] });
	const found = queryMemories(root, find({ text: "revoked PHONE" }), NOW, index);
	assert.deepEqual(found.rows.map((row) => [row.id, row.content, row.response]), [["mem_turn", kept(reply), { chars: reply.length, lines: 1, text: reply }]], "found by its text; its content is what the harness keeps");
	assert.equal(queryMemories(root, find({ text: "revoked phone" }), NOW).matched, 0, "without the logs a turn is only what the harness keeps");
	const all = queryMemories(root, find(), NOW, index);
	assert.deepEqual(all.rows.map((row) => row.response), [{ chars: reply.length, lines: 1, text: reply }, { chars: colored.length, lines: 1, text: "Colored red output." }, { chars: lost.length, lines: 2 }, undefined], "drawn without control sequences; a turn no log has is its size");
	assert.equal(all.responsesPending, undefined, "the logs were read after these turns were written");

	const ctx = viewing(root);
	ctx.memories = new MemoryMonitor(new Map(), index);
	const page = new MemoriesPage();
	const ui = pageHost(ctx);
	page.enter(ui.host);
	const frame = () => strip(page.render(ctx, room(160), 40).join("\n"));
	assert.match(frame(), /^▌ episodic +Assistant turn +1m00s 0\.45 +— inferred +pi-message +Paired the phone again after its device token was revoked\. *$/m);
	assert.match(frame(), /^ {2}episodic +Assistant turn +3m00s 0\.45 +— inferred +pi-message +49 chars · 2 lines · no session log has it *$/m);
	assert.match(frame(), /^ FROM +pi-message · text from its session log · confidence 0\.45 · architecture 0\.25 *\n TAGS +assistant-turn *\n TEXT +Paired the phone again after its device token was revoked\. *$/m);
	assert.ok(page.handleInput("\r", ui.host));
	assert.match(ui.reads[0].text, /\nresponse +58 chars · 1 line · the text below is from its session log\n\nPaired the phone again after its device token was revoked\.$/);
	// The form edits what the harness keeps, so saving it does not put the response's text in the memory.
	assert.ok(page.handleInput("E", ui.host));
	assert.equal(ui.forms[0].draft.content, kept(reply));
	assert.ok(page.handleInput("j", ui.host) && page.handleInput("j", ui.host) && page.handleInput("\r", ui.host));
	assert.match(ui.reads[1].text, /\nresponse +49 chars · 2 lines · no session log has it\n\nAssistant response metadata; sha256=\w+; chars=49; lines=2; bytes=49$/);
});

test("the page reads the session logs in the background, and asks again once they are read", async (t) => {
	const reply = "Read from the log in the background.";
	const sessions = sessionLogs(t, { [join("--p--", "s.jsonl")]: `${logLine("assistant", [{ type: "text", text: reply }])}\n` });
	const root = project(t, { version: 1, entries: [entry("mem_turn", { content: kept(reply) })] });
	// As the runtime wires them: a scan that ends has the monitor ask again at its next poll.
	let read = () => {};
	const monitor: MemoryMonitor = new MemoryMonitor(new Map(), new ResponseIndex({ sessionRoot: sessions, onUpdate: () => { monitor.refresh(); read(); } }));
	const target = { cwd: root };
	const scanned = new Promise<void>((resolve) => (read = resolve));
	monitor.poll(NOW, target, find());
	assert.deepEqual([monitor.view(target).page?.responsesPending, monitor.view(target).page?.rows[0].response], [true, { chars: reply.length, lines: 1 }]);
	await scanned;
	monitor.poll(NOW + 1, target, find());
	assert.deepEqual([monitor.view(target).page?.responsesPending, monitor.view(target).page?.rows[0].response?.text], [undefined, reply]);
});
