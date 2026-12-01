// What GatPi-Harness remembers about a project: its cognitive memory, one JSON file under
// `.pi/cognitive-automation` that every pi session of the project loads when it starts and rewrites
// as it works. The file is the harness's: it is only read, an entry without the fields the harness
// always writes is counted and left out, and a file that does not parse is reported, never guessed at.
// The one reader, for this machine's dashboard, a relay and the gateway.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export const MEMORY_TYPES = ["episodic", "semantic", "procedural", "strategic"] as const;
export type MemoryType = (typeof MEMORY_TYPES)[number];

/** An entry as the harness saved it. Its text is a session's own and is not yet safe to draw. */
export interface MemoryEntry {
	id: string;
	type: MemoryType;
	title: string;
	content: string;
	tags: string[];
	symbols: string[];
	paths: string[];
	/** Epoch ms. */
	createdAt: number;
	updatedAt: number;
	/** When a session last recalled it; `updatedAt` until one does. */
	lastAccessedAt: number;
	expiresAt?: number;
	/** 0–1. */
	confidence: number;
	/** `verified`, `corroborated`, `inferred`, `speculative`, `stale` or `contradicted`, in the harness's words. */
	verification: string;
	/** What recorded it: `pi-input`, `pi-message`, `verification-adapter`, … */
	source: string;
	/** Times a session recalled it. */
	usageFrequency: number;
	/** 0–1: how much it says about the project's architecture. */
	architectureWeight: number;
	speculative: boolean;
}

export interface ProjectMemory {
	/** When the harness last wrote the file. */
	savedAt: number;
	entries: MemoryEntry[];
	/** Entries without the fields the harness always writes. */
	skipped: number;
}

/** The harness caps a project's memory at 9,300 entries of about 2 KB; a larger file is not its work. */
const MAX_FILE_BYTES = 64 * 1024 * 1024;
/** A parsed file is kept this long after it was last asked for: a viewer polls, and then leaves. */
const CACHE_MS = 30_000;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isType(value: unknown): value is MemoryType {
	return MEMORY_TYPES.includes(value as MemoryType);
}

function isNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

/** A list of the entry's words, each once, as the harness holds it. */
function strings(value: unknown): string[] | undefined {
	return Array.isArray(value) && value.every((item) => typeof item === "string") ? [...new Set(value.filter(Boolean))] : undefined;
}

function clamp01(value: number): number {
	return Math.max(0, Math.min(1, value));
}

/** An entry with the fields the harness saves, read as a session reads it when it loads the file. */
function parseEntry(value: unknown): MemoryEntry | undefined {
	if (!isRecord(value)) return undefined;
	const { id, type, title, content, verification, createdAt, updatedAt, lastAccessedAt, expiresAt, confidence, usageFrequency, architectureWeight } = value;
	if (typeof id !== "string" || !id || !isType(type) || typeof title !== "string" || typeof content !== "string" || typeof verification !== "string") return undefined;
	if (!isNumber(createdAt) || !isNumber(updatedAt) || !isNumber(lastAccessedAt) || !isNumber(confidence) || !isNumber(usageFrequency) || !isNumber(architectureWeight)) return undefined;
	const [tags, symbols, paths] = [strings(value.tags), strings(value.symbols), strings(value.paths)];
	if (!tags || !symbols || !paths) return undefined;
	const source = isRecord(value.provenance) ? value.provenance.source : undefined;
	return {
		id, type, content, tags, symbols, paths, verification, createdAt, updatedAt, lastAccessedAt, usageFrequency,
		title: title || (typeof value.kind === "string" && value.kind ? value.kind : type),
		// The harness writes null, or the time it expires.
		expiresAt: isNumber(expiresAt) && expiresAt !== 0 ? expiresAt : undefined,
		confidence: clamp01(confidence),
		source: typeof source === "string" && source ? source : "unknown",
		architectureWeight: clamp01(architectureWeight),
		speculative: value.speculative === true,
	};
}

interface Cached {
	file: string;
	mtimeMs: number;
	size: number;
	memory: ProjectMemory;
}

/** The file last read: a viewer asks for the same project again and again, and the harness rewrites it only as a session works. */
let cached: Cached | undefined;
let expiry: NodeJS.Timeout | undefined;

/**
 * The memory of project `cwd` as last saved, or undefined when the harness keeps none there.
 * Throws when the file is there and cannot be read as the harness writes it.
 */
export function readMemory(cwd: string): ProjectMemory | undefined {
	const file = join(cwd, ".pi", "cognitive-automation", "cognitive-memory.json");
	let stat: { mtimeMs: number; size: number };
	try {
		stat = statSync(file);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR") return undefined;
		throw new Error(`the project's memory cannot be read (${(error as NodeJS.ErrnoException).code ?? "error"})`);
	}
	clearTimeout(expiry);
	expiry = setTimeout(() => {
		cached = undefined;
	}, CACHE_MS);
	expiry.unref();
	if (cached?.file === file && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.memory;
	cached = undefined;
	if (stat.size > MAX_FILE_BYTES) throw new Error("the project's memory file is too large to read");
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(file, "utf8"));
	} catch (error) {
		// The harness replaces the file in one rename, so a file that does not parse is damaged, not half written.
		throw new Error(error instanceof SyntaxError ? "the project's memory file is not valid JSON" : `the project's memory cannot be read (${(error as NodeJS.ErrnoException).code ?? "error"})`);
	}
	if (!isRecord(raw) || !Array.isArray(raw.entries)) throw new Error("the project's memory file is not in the harness's format");
	// A session holds its entries by id: of two with one id it keeps the later, in the place of the first.
	const byId = new Map<string, MemoryEntry>();
	let skipped = 0;
	for (const value of raw.entries) {
		const entry = parseEntry(value);
		if (entry) byId.set(entry.id, entry);
		else skipped++;
	}
	const memory = { savedAt: stat.mtimeMs, entries: [...byId.values()], skipped };
	cached = { file, mtimeMs: stat.mtimeMs, size: stat.size, memory };
	return memory;
}
