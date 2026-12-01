// GatPi-Harness's side of a memory change, for tests: the memory service a session of a project
// publishes, as the harness's reasoning runtime does. All sessions of a project save to one store,
// so the service makes a change in the store itself: for the entry as it was read, or not at all.
// What it answers and refuses is pinned to the harness by the `service` steps of memory-recall.json
// (scripts/memory-recall-fixture.ts records them from the harness; test/memory.test.ts replays them
// here). Loaded into a real pi as an extension, it publishes the service on pi's event bus.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { changedEntries } from "../../src/manager/memory/change.ts";
import { readStore } from "../../src/manager/memory/entries.ts";
import { MEMORY_SERVICE_EVENT, type MemoryService, type MemoryStoreChange } from "../../src/protocol/index.ts";

/** What a recall changes on an entry: two entries that differ only in these say the same. */
const USAGE = new Set(["lastAccessedAt", "usageFrequency"]);
const said = (entry: Record<string, unknown>) => JSON.stringify(Object.entries(entry).filter(([key]) => !USAGE.has(key)));

export class SessionMemory implements MemoryService {
	private readonly cwd: string;

	constructor(cwd: string) {
		this.cwd = cwd;
	}

	apply(change: MemoryStoreChange): { applied: boolean; id: string } {
		const store = readStore(this.cwd) ?? { version: 1, lastConsolidatedAt: 0, entries: [], audit: [] };
		const id = change.kind === "put" ? String(change.entry.id) : change.id;
		const current = store.entries.find((entry) => (entry as { id?: unknown }).id === id) as Record<string, unknown> | undefined;
		// A change that is already there: another session of the project was asked first.
		if (change.kind === "put" ? current !== undefined && said(current) === said(change.entry) : current === undefined) return { applied: false, id };
		const expected = change.kind === "put" ? change.replaces : change.updatedAt;
		if (expected === null && current) throw new Error(`memory ${id} already exists`);
		if (expected !== null && !current) throw new Error(`memory ${id} is no longer there`);
		if (expected !== null && current!.updatedAt !== expected) throw new Error(`memory ${id} changed since it was read`);
		const directory = join(this.cwd, ".pi", "cognitive-automation");
		mkdirSync(directory, { recursive: true });
		writeFileSync(join(directory, "cognitive-memory.json"), `${JSON.stringify({ ...store, entries: changedEntries(store.entries, change) }, null, 2)}\n`);
		return { applied: true, id };
	}
}

export default function memoryService(pi: ExtensionAPI): void {
	pi.on("session_start", (_event, ctx) => {
		pi.events.emit(MEMORY_SERVICE_EVENT, new SessionMemory(ctx.cwd));
	});
}
