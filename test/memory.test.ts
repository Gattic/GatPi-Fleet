// A project's memories from the harness's file: reading it, finding, filtering and sorting its entries,
// recalling them as a pi session does, the monitor that polls for a viewer, and the memories page.
// fixtures/memory-recall.json is a memory GatPi-Harness saved and what it recalls from it
// (scripts/memory-recall-fixture.ts regenerates it).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test, type TestContext } from "node:test";
import { type SelectItem, visibleWidth } from "@earendil-works/pi-tui";
import { fleet, memoryPage } from "../scripts/fleet-fixture.ts";
import type { PageHost } from "../src/dashboard/ui/page.ts";
import { MemoriesPage, memoriesState, memoryQuery, renderMemories } from "../src/dashboard/ui/views/memories.ts";
import { readMemory } from "../src/manager/memory/entries.ts";
import { MemoryMonitor } from "../src/manager/memory/monitor.ts";
import { MEMORY_CONTENT_LIMIT, MEMORY_WINDOW_MAX, type MemoryQuery, queryMemories } from "../src/manager/memory/query.ts";
import { recall, type RecallScope } from "../src/manager/memory/recall.ts";

const strip = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "");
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
	const monitor = new MemoryMonitor(new Map());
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
	const host: PageHost = {
		context: () => ctx,
		size: () => ({ width: 160, height: 40 }),
		select: (row) => {
			ctx.selected = row;
		},
		open: () => {},
		read: (title, text) => void reads.push({ title, text: text() }),
		prompt: (title, initial, action, submit) => void prompts.push({ title, initial, action, submit }),
		pick: (title, items, select) => void picks.push({ title, items, select }),
		command: () => {},
		notify: (text) => void notes.push(text),
	};
	return { host, prompts, picks, reads, notes };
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
	assert.match(strip(page.render(ctx, 160, 40).join("\n")), /Reading…/, "nothing is read before the page is entered");
	page.enter(ui.host);
	const frame = () => strip(page.render(ctx, 160, 40).join("\n"));
	const listed = () => frame().split("\n").filter((line) => /^[▌ ] +(\d+ +\d\.\d+ +)?(episodic|semantic|procedural|strategic) /.test(line));
	const press = (key: string) => page.handleInput(key, ui.host);

	assert.match(frame(), /^ Memories +1 \S+ · \S+ +34 memories · saved 21m ago +1–\d+ of 34 /m);
	assert.match(listed()[0], /^▌ episodic +Assistant turn +7m00s 0\.45 +1× inferred +pi-message +Assistant response metadata; sha256=/);
	assert.ok(press("j"));
	assert.match(listed()[1], /^▌ episodic +Assistant turn +14m 0\.45 +— inferred/);
	assert.match(frame(), /^── Assistant turn · mem_episodic_\w+ · episodic · inferred ─+\n WHEN +updated 14m ago · never recalled *\n FROM +pi-message · confidence 0\.45 · architecture 0\.25 *\n TAGS +assistant-turn *\n TEXT +Assistant response metadata; sha256=\w+; chars=78; lines=1; bytes=78 *$/m, "the memory under the cursor is shown in full");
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
	const frame = () => strip(page.render(ctx, 120, 40).join("\n"));
	const wheel = (delta: number) => page.handleMouse({ type: "wheel", button: "none", x: 10, y: 10, screenX: 10, screenY: 10, width: 120, height: 40, shift: false, alt: false, ctrl: false, wheelDelta: delta }, ui.host);
	assert.match(frame(), / 450 memories · saved 21m ago +1–\d+ of 450 /);
	assert.deepEqual(memoryQuery(page.state), find());
	assert.equal(ctx.memories.view({ cwd: root }).page?.rows.length, MEMORY_WINDOW_MAX, "the first window");

	assert.ok(wheel(250));
	assert.deepEqual(memoryQuery(page.state), find({ offset: 100 }), "the window follows the cursor");
	assert.match(frame(), /^▌ episodic +Assistant turn +4h11m 0\.45 +— inferred +content of mem_250 *$/m);
	assert.match(frame(), /── Assistant turn · mem_250 · episodic · inferred ─/);
	assert.doesNotMatch(frame(), /^[▌ ] …/m, "every row in view is among those read");
	wheel(1000);
	assert.match(frame(), /^▌ episodic +Assistant turn +7h30m 0\.45 +— inferred +content of mem_449 *$/m, "the cursor stops at the last memory");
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
