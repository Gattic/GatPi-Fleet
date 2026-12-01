// Changing what the harness remembers about a project: a memory added by hand, one rewritten, one
// removed. A change is checked against the store as it is on disk and becomes one entry to keep or one
// id to drop, for the entry as it was read. Every pi session open in the project holds a copy of the
// store and merges it into the file when it saves, under the store's lock. So the change goes to those
// sessions, through their bridges: the first stores it and the others take it in at once. A project
// without an open session has its file changed here, under the same lock. A session whose harness does
// not merge would write its whole copy over the change, so while one is open the change is refused.
import { randomBytes, randomUUID } from "node:crypto";
import { closeSync, existsSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Command, MemoryStoreChange } from "../../protocol/index.ts";
import { UncertainCommandError } from "../collectors/bridges.ts";
import { rowCwd, rowLabel, type SessionRow } from "../model/store.ts";
import { safeLine, safeText } from "../text.ts";
import { MEMORY_KEY, MEMORY_TYPES, type MemoryEntry, type MemoryType, memoryDir, parseEntry, type RawStore, readStore } from "./entries.ts";
import { MEMORY_CONTENT_LIMIT, MEMORY_TITLE_LIMIT, MEMORY_WORD_LIMIT, MEMORY_WORDS_MAX, type MemoryRow, memoryRow } from "./query.ts";
import { normalizeText } from "./recall.ts";

/** How well founded a memory is, in the harness's words, as a person may set it. */
export const MEMORY_VERIFICATIONS = ["verified", "corroborated", "inferred", "speculative", "stale"] as const;

/** What a person writes of a memory. The rest of an entry is the harness's bookkeeping. */
export interface MemoryDraft {
	type: MemoryType;
	/** One line. */
	title: string;
	content: string;
	/** Words without spaces, each once. */
	tags: string[];
	/** One of MEMORY_VERIFICATIONS, or what the entry already says. */
	verification: string;
	/** 0–1. */
	confidence: number;
}

/** What a new memory starts as: a fact about the project that its author vouches for. */
export const NEW_MEMORY: MemoryDraft = { type: "semantic", title: "", content: "", tags: [], verification: "verified", confidence: 0.9 };

export type MemoryChange =
	| { kind: "add"; draft: MemoryDraft }
	/** `updatedAt` is the entry's when it was read: a memory that changed since is not written over. */
	| { kind: "update"; id: string; updatedAt: number; draft: MemoryDraft }
	| { kind: "remove"; id: string; updatedAt: number };

/** Who a memory written or rewritten by hand comes from. The harness ranks what a user states above what it inferred. */
const USER_SOURCE = "user";
/** Tags that say a memory is about how the project is built, as the harness lists them. */
const ARCHITECTURE_TAGS = new Set(["architecture", "api", "invariant", "contract", "dependency", "security", "performance", "maintainability", "convention"]);
/** The harness keeps this many records of what happened to the store. */
const AUDIT_RECORDS = 500;
/** How long a change waits for a session that is saving the store; the harness's sessions wait as long for each other. */
const LOCK_TIMEOUT_MS = 10_000;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A title as it is kept: one line without control sequences. */
function cleanTitle(title: string): string {
	return safeLine(title);
}

/** A text as it is kept: without control sequences, carriage returns, or blanks at the end of its lines. */
function cleanText(text: string): string {
	return safeText(text.replace(/\r\n?/g, "\n")).replace(/[ \t]+$/gm, "").trim();
}

/** `value` as a draft with its text made safe to keep: one-line title, no control sequences, each tag once. Throws what is wrong with it. */
function draftOf(value: unknown, current?: MemoryEntry): MemoryDraft {
	if (!isRecord(value)) throw new Error("The memory to save is missing");
	const type = value.type;
	if (!MEMORY_TYPES.includes(type as MemoryType)) throw new Error(`A memory is ${MEMORY_TYPES.join(", ")}`);
	if (typeof value.title !== "string" || typeof value.content !== "string") throw new Error("A memory has a title and a text");
	const title = cleanTitle(value.title);
	if (!title) throw new Error("Give the memory a title");
	if (title.length > MEMORY_TITLE_LIMIT) throw new Error(`The title is longer than ${MEMORY_TITLE_LIMIT} characters`);
	const content = cleanText(value.content);
	if (!content) throw new Error("Give the memory a text");
	if (content.length > MEMORY_CONTENT_LIMIT) throw new Error(`The text is longer than ${MEMORY_CONTENT_LIMIT.toLocaleString("en-US")} characters`);
	if (!Array.isArray(value.tags) || !value.tags.every((tag) => typeof tag === "string")) throw new Error("Tags are a list of words");
	const tags = [...new Set(value.tags.map((tag: string) => safeLine(tag)).filter(Boolean))];
	if (tags.length > MEMORY_WORDS_MAX) throw new Error(`A memory has at most ${MEMORY_WORDS_MAX} tags`);
	const unfit = tags.find((tag) => /[\s,]/.test(tag) || tag.length > MEMORY_WORD_LIMIT);
	if (unfit !== undefined) throw new Error(`A tag is one word of at most ${MEMORY_WORD_LIMIT} characters: ${unfit.slice(0, 40)}`);
	const verification = value.verification;
	if (typeof verification !== "string" || (!MEMORY_VERIFICATIONS.includes(verification as (typeof MEMORY_VERIFICATIONS)[number]) && verification !== current?.verification)) throw new Error(`A memory is ${MEMORY_VERIFICATIONS.join(", ")}`);
	const confidence = value.confidence;
	if (typeof confidence !== "number" || !(confidence >= 0 && confidence <= 1)) throw new Error("Confidence is a number from 0 to 1");
	return { type: type as MemoryType, title, content, tags, verification, confidence };
}

/** How much a memory says about the project's architecture, by the harness's own rule for an entry that does not say. */
function architectureWeight(draft: MemoryDraft, kind: string): number {
	let weight = [...draft.tags, kind].some((word) => ARCHITECTURE_TAGS.has(word)) ? 0.75 : 0.25;
	if (draft.type === "semantic") weight += 0.18;
	if (draft.type === "strategic") weight += 0.12;
	if (/\b(must|invariant|contract|api|architecture|security|performance)\b/i.test(draft.content)) weight += 0.15;
	return Math.max(0, Math.min(1, weight));
}

/** A memory that was never there, as the harness would have saved it. */
function newEntry(id: string, draft: MemoryDraft, at: number): Record<string, unknown> {
	return {
		id, type: draft.type, title: draft.title, content: draft.content, kind: "memory", tags: draft.tags, symbols: [], paths: [],
		createdAt: at, updatedAt: at, lastAccessedAt: at, expiresAt: null, confidence: draft.confidence, verification: draft.verification,
		provenance: { source: USER_SOURCE }, usageFrequency: 0, architectureWeight: architectureWeight(draft, "memory"),
		links: { episodic: [], semantic: [], procedural: [], strategic: [] }, supersedes: [], contradicts: [], speculative: draft.verification === "speculative", metadata: {},
	};
}

/** `raw` rewritten by hand: what the draft says, by the user from now on, and everything else as it was. */
function editedEntry(raw: Record<string, unknown>, draft: MemoryDraft, at: number): Record<string, unknown> {
	return {
		...raw, type: draft.type, title: draft.title, content: draft.content, tags: draft.tags, updatedAt: at, confidence: draft.confidence, verification: draft.verification,
		provenance: { ...(isRecord(raw.provenance) ? raw.provenance : {}), source: USER_SOURCE },
		architectureWeight: architectureWeight(draft, typeof raw.kind === "string" ? raw.kind : "memory"), speculative: draft.verification === "speculative",
	};
}

/** Whether `draft` says what `entry` already does, as far as a person can see: confidence is shown to two decimals. */
function sameDraft(entry: MemoryEntry, draft: MemoryDraft): boolean {
	return entry.type === draft.type && cleanTitle(entry.title) === draft.title && cleanText(entry.content) === draft.content && entry.verification === draft.verification
		&& Math.abs(entry.confidence - draft.confidence) < 0.005 && entry.tags.length === draft.tags.length && entry.tags.every((tag, index) => tag === draft.tags[index]);
}

/** An id of the harness's form that the store does not have. */
function freshId(type: MemoryType, taken: ReadonlySet<string>): string {
	for (;;) {
		const id = `mem_${type}_${randomBytes(4).toString("hex")}`;
		if (!taken.has(id)) return id;
	}
}

export interface PlannedChange {
	/** What the store has to do. */
	store: MemoryStoreChange;
	/** The memory as it will be listed; absent for a removal. */
	row?: MemoryRow;
	/** What the harness's record of the store says about it. */
	audit: Record<string, unknown>;
}

/**
 * `change` against the store's `entries` as they are now: what to keep or drop, or an error that says why not.
 * `newId` names an added memory (given the ids taken).
 */
export function planChange(entries: readonly unknown[], change: MemoryChange, now: number, newId: (type: MemoryType, taken: ReadonlySet<string>) => string = freshId): PlannedChange {
	const known = new Map<string, { raw: Record<string, unknown>; entry: MemoryEntry }>();
	for (const raw of entries) {
		const entry = parseEntry(raw);
		if (entry) known.set(entry.id, { raw: raw as Record<string, unknown>, entry });
	}
	const current = (id: unknown, updatedAt: unknown) => {
		const found = typeof id === "string" ? known.get(id) : undefined;
		if (!found) throw new Error("This memory is no longer there: it was removed after the list was read");
		if (found.entry.updatedAt !== updatedAt) throw new Error("This memory changed after the list was read; read it again first");
		return found;
	};
	// The harness keeps one memory of a kind per text, and merges a second into the first.
	const unlike = (draft: MemoryDraft, id?: string) => {
		const text = normalizeText(draft.content);
		for (const { entry } of known.values()) {
			if (entry.id !== id && entry.type === draft.type && normalizeText(entry.content) === text) throw new Error(`The same text is already remembered as "${safeLine(entry.title).slice(0, 80)}" (${safeLine(entry.id)})`);
		}
	};
	if (!isRecord(change)) throw new Error("Unknown change to the memories");
	switch (change.kind) {
		case "add": {
			const draft = draftOf(change.draft);
			unlike(draft);
			const entry = newEntry(newId(draft.type, new Set(known.keys())), draft, now);
			return { store: { kind: "put", entry, replaces: null }, row: memoryRow(parseEntry(entry)!), audit: { at: now, action: "remember", id: entry.id, type: draft.type, provenance: { source: USER_SOURCE } } };
		}
		case "update": {
			const found = current(change.id, change.updatedAt);
			if (memoryRow(found.entry).clipped) throw new Error("Part of this memory is longer than pi-dash shows, so it cannot be edited from here; it can be removed");
			const draft = draftOf(change.draft, found.entry);
			if (sameDraft(found.entry, draft)) throw new Error("Nothing was changed");
			unlike(draft, found.entry.id);
			// The entry's time of writing is what the next change is checked against, so it always moves on.
			const entry = editedEntry(found.raw, draft, Math.max(now, found.entry.updatedAt + 1));
			return { store: { kind: "put", entry, replaces: found.entry.updatedAt }, row: memoryRow(parseEntry(entry)!), audit: { at: now, action: "update", id: found.entry.id, type: draft.type, provenance: { source: USER_SOURCE } } };
		}
		case "remove": {
			const { entry } = current(change.id, change.updatedAt);
			return { store: { kind: "remove", id: entry.id, updatedAt: entry.updatedAt }, audit: { at: now, action: "removeWhere", removed: [{ id: entry.id, type: entry.type, title: entry.title, reason: "removed by the user" }] } };
		}
		default:
			throw new Error("Unknown change to the memories");
	}
}

/** `entries` after `change`: an entry kept under its id takes the place of the one that had it, or comes last. */
export function changedEntries(entries: readonly unknown[], change: MemoryStoreChange): unknown[] {
	const id = change.kind === "put" ? change.entry.id : change.id;
	const kept = entries.filter((entry) => !isRecord(entry) || entry.id !== id);
	if (change.kind === "remove") return kept;
	const at = entries.findIndex((entry) => isRecord(entry) && entry.id === id);
	return at < 0 ? [...kept, change.entry] : [...kept.slice(0, at), change.entry, ...kept.slice(at)];
}

/**
 * Writes the store of project `cwd` as the harness does: the whole JSON, private, in one rename, beginning with a
 * revision of its own, by which a session tells that the store is no longer what it last saw. A session reads a
 * store kept in parts by their manifest, so the parts go once the whole file is in place. Call with the store locked.
 */
function writeStore(cwd: string, store: RawStore): void {
	const dir = memoryDir(cwd);
	const file = join(dir, `${MEMORY_KEY}.json`);
	const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
	const { version, revision: _replaced, ...rest } = store;
	try {
		writeFileSync(temporary, `${JSON.stringify({ version, revision: randomUUID(), ...rest }, null, 2)}\n`, { mode: 0o600, flag: "wx" });
		renameSync(temporary, file);
	} catch (error) {
		rmSync(temporary, { force: true });
		throw error;
	}
	rmSync(join(dir, "!chunks", `${MEMORY_KEY}.json`), { force: true });
	rmSync(join(dir, "!chunks", MEMORY_KEY), { recursive: true, force: true });
}

const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | undefined)?.code;

/**
 * Runs `fn` while no session of project `cwd`, and no other dashboard, reads its store to change it. The lock is
 * GatPi-Harness's own (withStorageLock in its src/file-integration-storage.js): a claim file with the owner's pid,
 * hard-linked to `cognitive-memory.json.lock`, which only one process at a time succeeds in. A lock whose owner is
 * gone is taken over.
 */
async function withStoreLock<T>(cwd: string, fn: () => T): Promise<T> {
	const dir = memoryDir(cwd);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const lock = join(dir, `${MEMORY_KEY}.json.lock`);
	const claim = `${lock}.${process.pid}.${randomUUID()}`;
	writeFileSync(claim, JSON.stringify({ pid: process.pid }), { mode: 0o600, flag: "wx" });
	const started = Date.now();
	let held = false;
	try {
		while (!held) {
			try {
				linkSync(claim, lock);
				held = true;
				continue;
			} catch (error) {
				if (errorCode(error) !== "EEXIST") throw error;
			}
			// Held: by a process that is gone, or one to wait for.
			let fd: number;
			try {
				fd = openSync(lock, "r");
			} catch (error) {
				if (errorCode(error) === "ENOENT") continue;
				throw error;
			}
			let owner: unknown;
			let identity: { dev: number; ino: number };
			try {
				identity = fstatSync(fd);
				owner = (JSON.parse(readFileSync(fd, "utf8")) as { pid?: unknown }).pid;
			} finally {
				closeSync(fd);
			}
			if (typeof owner !== "number" || !Number.isInteger(owner) || owner <= 0) throw new Error("The lock of the project's memory is not one GatPi-Harness wrote");
			let alive = true;
			try {
				process.kill(owner, 0);
			} catch (error) {
				alive = errorCode(error) !== "ESRCH";
			}
			if (!alive) {
				// Only the lock that was read: another process may have taken it over meanwhile.
				try {
					const current = lstatSync(lock);
					if (current.dev === identity.dev && current.ino === identity.ino) unlinkSync(lock);
				} catch (error) {
					if (errorCode(error) !== "ENOENT") throw error;
				}
				continue;
			}
			if (Date.now() - started >= LOCK_TIMEOUT_MS) throw new Error("The project's memory is being saved by a session; try again");
			await sleep(5);
		}
		return fn();
	} finally {
		if (held) unlinkSync(lock);
		unlinkSync(claim);
	}
}

/** The sessions of one host that are open in project `cwd`. Each holds a copy of the project's memories. */
function holders(rows: readonly SessionRow[], cwd: string): SessionRow[] {
	return rows.filter((row) => row.exitedAt === undefined && rowCwd(row) === cwd);
}

/**
 * Why the memories of project `cwd` cannot be changed now, given the sessions (`rows`) of its host; undefined when
 * they can. A session whose harness does not offer the memory service does not merge either: it writes its whole
 * copy over the store the next time it saves. Whether a session that cannot be asked would is not known.
 */
export function memoryChangeBlocked(rows: readonly SessionRow[], cwd: string): string | undefined {
	for (const row of holders(rows, cwd)) {
		const label = rowLabel(row);
		if (!row.bridge || row.incompatibleVersion !== undefined) return `${label} has no current bridge and would overwrite the change: /reload it, or close it`;
		if (!row.connected) return `${label} cannot be reached and would overwrite the change`;
		if (!row.bridge.memoryWriter) return `${label} would overwrite the change: update its GatPi-Harness and /reload it, or close it`;
	}
	return undefined;
}

/**
 * Makes `change` to the memories of project `cwd` on this host, whose sessions are `rows`. With sessions open there
 * the change goes to them (`send` reaches a session's bridge): the first stores it, and the others, which would take
 * it in when they next save anyway, do so at once. Without one the store is changed here. Resolves to the memory as
 * it will be listed, or null for a removal.
 */
export async function changeMemory(cwd: string, change: MemoryChange, now: number, rows: readonly SessionRow[], send: (row: SessionRow, command: Command) => Promise<void>): Promise<MemoryRow | null> {
	const blocked = memoryChangeBlocked(rows, cwd);
	if (blocked) throw new Error(blocked);
	// The store's directory is made for the lock: only in a project that is there.
	if (!existsSync(cwd)) throw new Error("The project's directory is no longer there");
	const open = holders(rows, cwd);
	const planned = await withStoreLock(cwd, () => {
		const store = readStore(cwd) ?? { version: 1, lastConsolidatedAt: 0, entries: [], audit: [] };
		const planned = planChange(store.entries, change, now);
		if (!open.length) {
			const audit = Array.isArray(store.audit) ? store.audit : [];
			writeStore(cwd, { ...store, entries: changedEntries(store.entries, planned.store), audit: [...audit, planned.audit].slice(-AUDIT_RECORDS) });
		}
		return planned;
	});
	let stored = !open.length;
	let refusal: string | undefined;
	let uncertain = false;
	for (const row of open) {
		try {
			// The session checks the entry again under the store's lock: it may have changed since the plan was made.
			await send(row, { kind: "memory", change: planned.store });
			stored = true;
		} catch (error) {
			// Once it is stored, a session that did not answer merges it when it next saves.
			if (stored) continue;
			refusal ??= `${rowLabel(row)}: ${error instanceof Error ? error.message : "did not take the change"}`;
			uncertain ||= error instanceof UncertainCommandError;
		}
	}
	if (!stored) throw uncertain ? new UncertainCommandError(refusal!) : new Error(refusal);
	return planned.row ?? null;
}
