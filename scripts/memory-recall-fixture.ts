// Regenerates test/fixtures/memory-recall.json: a small project memory as GatPi-Harness saves it, with
// every kind of entry a recall treats differently, and what the harness itself recalls from it for a
// few prompts, in both ways a session recalls. It also holds the entries the dashboard writes for a few
// changes, checked here to be entries a session loads as they are, and what the harness's memory service
// answers when two sessions of a project are asked for such changes. test/memory.test.ts holds the
// dashboard's ranking, its writing and its stand-in for that service to these answers, so run this again
// when the harness changes how it scores, what it saves or how it takes a change, and then `npm run api:generate`:
// the gateway's memories fixture is made from this one.
// usage: node scripts/memory-recall-fixture.ts <GatPi-Harness checkout>
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { type MemoryChange, planChange } from "../src/manager/memory/change.ts";
import type { MemoryStoreChange } from "../src/protocol/index.ts";

const harness = process.argv[2];
if (!harness) throw new Error("usage: node scripts/memory-recall-fixture.ts <GatPi-Harness checkout>");
const harnessRequire = createRequire(import.meta.url);
const { CognitiveMemory, MemoryEntry } = harnessRequire(resolve(harness, "src/cognitive-memory.js"));
const { CognitiveMemoryAdapter } = harnessRequire(resolve(harness, "src/integration-boundary.js"));
const { FileIntegrationStorage } = harnessRequire(resolve(harness, "src/file-integration-storage.js"));

/** The fixture's clock: recency is measured from here. */
const NOW = Date.UTC(2026, 0, 15, 15, 23);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

interface Entry {
	type: "episodic" | "semantic" | "procedural" | "strategic";
	title: string;
	content: string;
	/** How long ago it was written, and last recalled. */
	age: number;
	recalled?: number;
	source: string;
	tags?: string[];
	paths?: string[];
	symbols?: string[];
	confidence?: number;
	verification?: string;
	usageFrequency?: number;
	speculative?: boolean;
	/** Relative to the clock: negative has expired. */
	expiresIn?: number;
}

const entries: Entry[] = [
	{ type: "strategic", title: "User objective", content: "Add a Memories page to the dashboard: search, filter and sort the memories of a project, and recall them as a session would.", age: 20 * 60_000, recalled: 19 * 60_000, source: "pi-input", tags: ["objective"], confidence: 0.58, usageFrequency: 1 },
	{ type: "strategic", title: "User objective", content: "Update the relay on every host without restarting the sessions that are running there.", age: 3 * HOUR, recalled: 2 * HOUR, source: "pi-input", tags: ["objective"], confidence: 0.58, usageFrequency: 6 },
	{ type: "strategic", title: "User objective", content: "Build the Android app and install it on the connected phone.", age: 5 * HOUR, recalled: 4 * HOUR, source: "pi-input", tags: ["objective"], confidence: 0.58, usageFrequency: 3 },
	{ type: "strategic", title: "Performance budget", content: "The dashboard must stay under two percent of a core and 150 MB. Measure before and after every change to the render loop.", age: 30 * DAY, recalled: 2 * DAY, source: "user", tags: ["performance", "maintainability"], confidence: 0.9, verification: "verified", usageFrequency: 41 },
	{ type: "semantic", title: "Relay protocol", content: "The dashboard talks to a remote host through pi-dash-relay over ssh stdio. Any change to its messages bumps RELAY_VERSION, and a host on another version is refused until pi-dash-host add updates it.", age: 12 * DAY, recalled: 3 * HOUR, source: "user", tags: ["architecture", "api", "contract"], paths: ["src/relay/protocol.ts", "src/relay/main.ts"], symbols: ["RELAY_VERSION"], confidence: 0.92, verification: "verified", usageFrequency: 57 },
	{ type: "semantic", title: "Gateway security invariant", content: "Every gateway route requires a paired device token over TLS. There is no shell endpoint and no unauthenticated route; project paths supplied by a client are never executed.", age: 45 * DAY, recalled: 6 * DAY, source: "user", tags: ["security", "invariant"], paths: ["src/server/gateway.ts"], confidence: 0.95, verification: "verified", usageFrequency: 22 },
	{ type: "semantic", title: "Reasoning runtime architecture", content: "Model-side reasoning via src/reasoning-runtime.js is canonical. Obsolete internal role-orchestration error records should not be used as context.", age: 60 * DAY, recalled: 20 * 60_000, source: "reasoning-cleanup", tags: ["architecture", "reasoning-runtime"], confidence: 0.95, verification: "verified", usageFrequency: 572 },
	{ type: "semantic", title: "Planned: memory search index", content: "A full text index of the project memories might replace the linear scan once a project holds tens of thousands of entries.", age: 2 * DAY, source: "pi-input", tags: ["architecture"], confidence: 0.4, verification: "speculative", speculative: true },
	{ type: "semantic", title: "Session table layout", content: "The session table is pinned by test/pins.test.ts and may not change without regenerating its frames.", age: 200 * DAY, source: "user", tags: ["convention"], paths: ["test/pins.test.ts"], confidence: 0.7, verification: "stale", usageFrequency: 2, recalled: 150 * DAY },
	{ type: "semantic", title: "Screenshot fonts", content: "The README screenshots need the Source Code Pro font; another font moves the pixels.", age: 20 * DAY, source: "user", tags: ["convention"], confidence: 0.8, verification: "reviewed" },
	{ type: "semantic", title: "Temporary: gateway address", content: "The phone gateway answers on 192.168.2.81 while the VPN is down.", age: 9 * DAY, source: "user", tags: ["dependency"], confidence: 0.8, verification: "corroborated", expiresIn: -2 * DAY, usageFrequency: 4, recalled: 8 * DAY },
	{ type: "semantic", title: "Temporary: release freeze", content: "No relay version bump until the fleet migration is finished.", age: 1 * DAY, source: "user", tags: ["contract"], confidence: 0.8, verification: "corroborated", expiresIn: 5 * DAY },
	{ type: "procedural", title: "Release checklist", content: "Run npm run check and npm test, then npm run check:android. Merge the feature branch with --no-ff, push main, and update every host with pi-dash-host add.", age: 8 * DAY, recalled: 1 * DAY, source: "user", tags: ["workflow"], confidence: 0.85, verification: "corroborated", usageFrequency: 11 },
	{ type: "procedural", title: "Android install", content: "cd android && ./gradlew assembleDebug, then adb install -r app/build/outputs/apk/debug/app-debug.apk on the connected phone. The pairing survives an in-place update.", age: 4 * HOUR, recalled: 4 * HOUR, source: "user", tags: ["workflow"], paths: ["android/app/build.gradle.kts"], confidence: 0.8, verification: "verified", usageFrequency: 2 },
	{ type: "procedural", title: "Automatic verification completed", content: "npm run check and npm test passed after the host header gauges change: 334 tests, 0 failures.", age: 6 * HOUR, source: "verification-adapter", tags: ["verification"], paths: ["src/dashboard/ui/views/hosts.ts"], confidence: 0.8, verification: "verified", usageFrequency: 1, recalled: 5 * HOUR },
	{ type: "procedural", title: "Automatic verification failed", content: "npm test failed: the relay test timed out waiting for the hello of a relay on another version.", age: 2 * DAY, source: "verification-adapter", tags: ["verification"], paths: ["test/relay.test.ts"], confidence: 0.7, verification: "corroborated" },
	{ type: "episodic", title: "File changed: src/relay/protocol.ts", content: "src/relay/protocol.ts changed: the memories request was added and RELAY_VERSION went from 8 to 9.", age: 30 * 60_000, source: "anchoring-adapter", tags: ["file-change"], paths: ["src/relay/protocol.ts"], confidence: 0.62, verification: "corroborated" },
	{ type: "episodic", title: "File changed: src/dashboard/ui/app.ts", content: "src/dashboard/ui/app.ts changed: a seventh page and its tab key.", age: 25 * 60_000, source: "anchoring-adapter", tags: ["file-change"], paths: ["src/dashboard/ui/app.ts"], confidence: 0.62, verification: "corroborated" },
	{ type: "episodic", title: "Debugging attempt", content: "The memories page showed nothing for a remote project because its relay refused a directory without a session; listing the project first fixed it.", age: 2 * HOUR, recalled: 1 * HOUR, source: "user", tags: ["debugging"], confidence: 0.6, usageFrequency: 1 },
	{ type: "episodic", title: "Debugging attempt", content: "A recall of the same prompt ranked two objectives equally; the newer one comes first.", age: 9 * DAY, source: "user", tags: ["debugging"], confidence: 0.6 },
	...Array.from({ length: 14 }, (_, index): Entry => ({ type: "episodic", title: "Assistant turn", content: `Assistant response ${index + 1}: reviewed step ${index + 1} of the memories page plan and continued.`, age: (index + 1) * 7 * 60_000, source: "pi-message", tags: ["assistant-turn"], confidence: 0.45, usageFrequency: index % 3 === 0 ? 1 : 0, recalled: index % 3 === 0 ? (index + 1) * 6 * 60_000 : undefined })),
];

const directory = mkdtempSync(join(tmpdir(), "pi-dash-memory-fixture-"));
try {
	const file = join(directory, "cognitive-memory.json");
	const memory = new CognitiveMemory({ clock: () => NOW });
	for (const entry of entries) {
		const updatedAt = NOW - entry.age;
		const result = memory.remember({
			type: entry.type, title: entry.title, content: entry.content, tags: entry.tags, paths: entry.paths, symbols: entry.symbols,
			createdAt: updatedAt, updatedAt, lastAccessedAt: entry.recalled === undefined ? undefined : NOW - entry.recalled,
			expiresAt: entry.expiresIn === undefined ? undefined : NOW + entry.expiresIn,
			confidence: entry.confidence, verification: entry.verification, usageFrequency: entry.usageFrequency, speculative: entry.speculative, provenance: { source: entry.source },
		});
		if (!result.accepted || result.deduped) throw new Error(`the harness did not keep "${entry.title}": ${JSON.stringify(result.validation)}`);
	}
	memory.save(file);
	// The audit trail the harness keeps beside the entries is not part of what is recalled.
	const saved = { ...JSON.parse(readFileSync(file, "utf8")), audit: [] };
	if (saved.entries.length !== entries.length) throw new Error(`the harness saved ${saved.entries.length} of ${entries.length} entries`);

	// What the harness's reasoning runtime passes when a turn starts, and what its /cognitive-memory command passes.
	const scopes = {
		turn: { limit: 12, types: ["semantic", "procedural", "strategic"], excludeProvenanceSources: ["verification-adapter", "anchoring-adapter", "pi-message"] },
		command: { limit: 12 },
	};
	const prompts = [
		"Add a way to recall the memories of a project the same way a pi session would",
		"Why is a host refused after a relay protocol change? Check RELAY_VERSION in src/relay/protocol.ts",
		"Review the security and performance of the gateway API",
		"Build the Android app and install it on the connected phone",
		"the and of to",
		"???",
	];
	const cases = [];
	for (const [scope, options] of Object.entries(scopes)) {
		for (const query of prompts) {
			// A recall counts as a use of what it recalls, so each case starts from the file as saved.
			const { observations } = CognitiveMemory.load(file, { clock: () => NOW }).retrieve(query, options);
			cases.push({ scope, query, candidates: observations.candidates, recalled: observations.included.map((item: { id: string; score: { total: number; factors: Record<string, number> } }) => ({ id: item.id, score: item.score.total, factors: item.score.factors })) });
		}
	}
	// What the dashboard writes: a memory added by hand of each kind, and entries of the harness rewritten by hand.
	const stored = (title: string) => saved.entries.find((entry: { title: string }) => entry.title === title) as { id: string; updatedAt: number };
	const turn = stored("Assistant turn");
	const failed = stored("Automatic verification failed");
	const changes: MemoryChange[] = [
		{ kind: "add", draft: { type: "semantic", title: "Memory file", content: "The harness keeps a project's memories in .pi/cognitive-automation. A session must not be asked to forget what it has saved.", tags: ["architecture", "contract"], verification: "verified", confidence: 0.9 } },
		{ kind: "add", draft: { type: "strategic", title: "Ship small", content: "Prefer several small merges to one large one.", tags: ["workflow"], verification: "corroborated", confidence: 0.75 } },
		{ kind: "add", draft: { type: "procedural", title: "Updating a host", content: "Run pi-dash-host add HOST after every relay change.\nIt does not touch the running sessions.", tags: [], verification: "inferred", confidence: 0.6 } },
		{ kind: "add", draft: { type: "episodic", title: "A guess", content: "The quota bars may be a minute late.", tags: ["quota"], verification: "speculative", confidence: 0.3 } },
		{ kind: "update", id: turn.id, updatedAt: turn.updatedAt, draft: { type: "semantic", title: "What the reply said", content: "The session explained the plan for the memories page.", tags: ["assistant-turn", "summary"], verification: "corroborated", confidence: 0.7 } },
		{ kind: "update", id: failed.id, updatedAt: failed.updatedAt, draft: { type: "procedural", title: "Automatic verification failed", content: "npm test failed once: the relay test timed out. It passes since the hello timeout was raised.", tags: ["verification", "performance"], verification: "verified", confidence: 0.85 } },
	];
	const written = changes.map((change) => {
		const planned = planChange(saved.entries, change, NOW, (type) => `mem_${type}_feedc0de`);
		assert.equal(planned.store.kind, "put");
		const entry = (planned.store as { entry: Record<string, unknown> }).entry;
		// A session holds what was written as it is, and would have weighed it the same had the entry not said.
		assert.deepEqual(new MemoryEntry(structuredClone(entry), () => NOW).toJSON(), entry, `the harness loads "${entry.title}" as it was written`);
		const { architectureWeight, ...unweighed } = entry;
		assert.equal(new MemoryEntry(structuredClone(unweighed), () => NOW).architectureWeight, architectureWeight, `the harness weighs "${entry.title}" the same`);
		return { change, entry };
	});
	// The memory service: two sessions of the project, each with its own copy, asked for changes to one memory
	// the dashboard added and one the harness wrote, in and out of turn.
	const root = join(directory, "service");
	new FileIntegrationStorage(root).writeJson("cognitive-memory", saved);
	const services = Object.fromEntries(["a", "b"].map((name) => [name, new CognitiveMemoryAdapter({ storage: new FileIntegrationStorage(root), clock: () => NOW }).service() as { apply(change: MemoryStoreChange): { applied: boolean } }]));
	const added = written[0].entry as { id: string; updatedAt: number };
	const rewritten = { ...added, content: "The harness keeps a project's memories in .pi/cognitive-automation, in one store for all its sessions.", updatedAt: NOW + 1000 };
	const reply = planChange(saved.entries, changes[4], NOW).store;
	const asked: [string, MemoryStoreChange][] = [
		["a", { kind: "put", entry: added, replaces: null }],
		["b", { kind: "put", entry: added, replaces: null }],
		["a", { kind: "put", entry: { ...added, content: "Another text under the same id.", updatedAt: NOW + 1 }, replaces: null }],
		["a", { kind: "put", entry: rewritten, replaces: added.updatedAt - 1 }],
		["a", { kind: "put", entry: rewritten, replaces: added.updatedAt }],
		["b", { kind: "put", entry: { ...added, content: "Rewritten from a list read before.", updatedAt: NOW + 2000 }, replaces: added.updatedAt }],
		["b", { kind: "remove", id: added.id, updatedAt: added.updatedAt }],
		["b", reply],
		["a", reply],
		["b", { kind: "remove", id: added.id, updatedAt: rewritten.updatedAt }],
		["a", { kind: "remove", id: added.id, updatedAt: rewritten.updatedAt }],
		["a", { kind: "put", entry: rewritten, replaces: rewritten.updatedAt }],
		["a", { kind: "remove", id: turn.id, updatedAt: turn.updatedAt }],
	];
	const service = asked.map(([session, change]) => {
		let outcome: { applied: boolean } | { error: string };
		try {
			outcome = { applied: services[session].apply(structuredClone(change)).applied };
		} catch (error) {
			outcome = { error: (error as Error).message };
		}
		const id = change.kind === "put" ? change.entry.id : change.id;
		const stored = new FileIntegrationStorage(root).readJson("cognitive-memory").entries.find((entry: { id: string }) => entry.id === id) ?? null;
		return { session, change, ...outcome, stored };
	});
	assert.deepEqual(service.map((step) => ("error" in step ? step.error.replace(/^memory \S+ /, "") : step.applied)), [true, false, "already exists", "changed since it was read", true, "changed since it was read", "changed since it was read", true, false, true, false, "is no longer there", "changed since it was read"]);
	// `-dirty`: the checkout has changes that are not committed.
	const revision = execFileSync("git", ["-C", harness, "describe", "--always", "--dirty"], { encoding: "utf8" }).trim();
	writeFileSync(new URL("../test/fixtures/memory-recall.json", import.meta.url), `${JSON.stringify({ harness: revision, now: NOW, memory: saved, cases, written, service }, null, "\t")}\n`);
} finally {
	rmSync(directory, { recursive: true, force: true });
}
