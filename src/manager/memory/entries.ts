// What GatPi-Harness remembers about a project: its cognitive memory, one JSON file under
// `.pi/cognitive-automation` that every pi session of the project loads when it starts and rewrites
// as it works. The file is the harness's: an entry without the fields the harness always writes is
// counted and left out, and a file that does not parse is reported, never guessed at.
// The one reader, for this machine's dashboard, a relay and the gateway.
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type ResponseMetadata, responseMetadata } from "./responses.ts";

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
	/** An assistant turn: the harness keeps of its response only what `content` says, its size and hash. */
	response?: ResponseMetadata;
}

export interface ProjectMemory {
	/** When the harness last wrote the file. */
	savedAt: number;
	entries: MemoryEntry[];
	/** Entries without the fields the harness always writes. */
	skipped: number;
}

/** What the harness itself will read: a larger store is not its work. */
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
export function parseEntry(value: unknown): MemoryEntry | undefined {
	if (!isRecord(value)) return undefined;
	const { id, type, title, content, verification, createdAt, updatedAt, lastAccessedAt, expiresAt, confidence, usageFrequency, architectureWeight } = value;
	if (typeof id !== "string" || !id || !isType(type) || typeof title !== "string" || typeof content !== "string" || typeof verification !== "string") return undefined;
	if (!isNumber(createdAt) || !isNumber(updatedAt) || !isNumber(lastAccessedAt) || !isNumber(confidence) || !isNumber(usageFrequency) || !isNumber(architectureWeight)) return undefined;
	const [tags, symbols, paths] = [strings(value.tags), strings(value.symbols), strings(value.paths)];
	if (!tags || !symbols || !paths) return undefined;
	const source = isRecord(value.provenance) ? value.provenance.source : undefined;
	const response = responseMetadata(content);
	return {
		id, type, content, tags, symbols, paths, verification, createdAt, updatedAt, lastAccessedAt, usageFrequency,
		title: title || (typeof value.kind === "string" && value.kind ? value.kind : type),
		// The harness writes null, or the time it expires.
		expiresAt: isNumber(expiresAt) && expiresAt !== 0 ? expiresAt : undefined,
		confidence: clamp01(confidence),
		source: typeof source === "string" && source ? source : "unknown",
		architectureWeight: clamp01(architectureWeight),
		speculative: value.speculative === true,
		...(response ? { response } : {}),
	};
}

/** Where the harness keeps a project's state. */
export function memoryDir(cwd: string): string {
	return join(cwd, ".pi", "cognitive-automation");
}

/** The harness's name for the memory in that directory: `<key>.json`, or `!chunks/<key>.json` and `!chunks/<key>/`. */
export const MEMORY_KEY = "cognitive-memory";

/** A project's memory as it is stored: when, a stamp that changes whenever it is written, and its JSON text. */
interface Stored {
	stamp: string;
	savedAt: number;
	bytes: number;
	text(): string;
}

function stat(path: string): { mtimeMs: number; size: number } | undefined {
	try {
		return statSync(path);
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT" || code === "ENOTDIR") return undefined;
		throw new Error(`the project's memory cannot be read (${code ?? "error"})`);
	}
}

function damaged(what: string): Error {
	return new Error(`the project's memory is stored in parts that are damaged (${what})`);
}

/**
 * The harness writes a memory of up to 8 MiB as one file. A larger one goes into numbered parts beside a
 * manifest that names them with their total size and hash, and then the manifest is what a session reads.
 */
function locate(cwd: string): Stored | undefined {
	const dir = memoryDir(cwd);
	const manifestFile = join(dir, "!chunks", `${MEMORY_KEY}.json`);
	const manifestStat = stat(manifestFile);
	if (manifestStat) {
		return {
			stamp: `parts:${manifestStat.mtimeMs}:${manifestStat.size}`,
			savedAt: manifestStat.mtimeMs,
			// Known once the manifest is read.
			bytes: 0,
			text: () => {
				let manifest: unknown;
				try {
					manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
				} catch {
					throw damaged("its manifest does not parse");
				}
				if (!isRecord(manifest) || manifest.schemaVersion !== 1 || manifest.key !== MEMORY_KEY || !Array.isArray(manifest.chunks) || !isNumber(manifest.bytes) || typeof manifest.sha256 !== "string") throw damaged("its manifest is not the harness's");
				if (manifest.bytes > MAX_FILE_BYTES) throw new Error("the project's memory is too large to read");
				const parts: Buffer[] = [];
				for (const name of manifest.chunks) {
					if (typeof name !== "string" || !/^[0-9]{4,}\.part$/.test(name)) throw damaged("a part's name is not the harness's");
					try {
						parts.push(readFileSync(join(dir, "!chunks", MEMORY_KEY, name)));
					} catch {
						throw damaged(`${name} is missing`);
					}
				}
				const whole = Buffer.concat(parts);
				if (whole.length !== manifest.bytes || createHash("sha256").update(whole).digest("hex") !== manifest.sha256) throw damaged("they do not add up to what the manifest names");
				return whole.toString("utf8");
			},
		};
	}
	const file = join(dir, `${MEMORY_KEY}.json`);
	const fileStat = stat(file);
	if (!fileStat) return undefined;
	return {
		stamp: `file:${fileStat.mtimeMs}:${fileStat.size}`,
		savedAt: fileStat.mtimeMs,
		bytes: fileStat.size,
		text: () => {
			try {
				return readFileSync(file, "utf8");
			} catch (error) {
				throw new Error(`the project's memory cannot be read (${(error as NodeJS.ErrnoException).code ?? "error"})`);
			}
		},
	};
}

/** The harness's whole store as it is on disk: its entries as they are, and whatever else it keeps beside them. */
export interface RawStore extends Record<string, unknown> {
	entries: unknown[];
}

function parseStore(stored: Stored): RawStore {
	if (stored.bytes > MAX_FILE_BYTES) throw new Error("the project's memory is too large to read");
	let raw: unknown;
	try {
		raw = JSON.parse(stored.text());
	} catch (error) {
		// The harness replaces the file in one rename, so a file that does not parse is damaged, not half written.
		if (error instanceof SyntaxError) throw new Error("the project's memory file is not valid JSON");
		throw error;
	}
	if (!isRecord(raw) || !Array.isArray(raw.entries)) throw new Error("the project's memory file is not in the harness's format");
	return raw as RawStore;
}

/** The store of project `cwd` as it is on disk now, or undefined when the harness keeps none there. Throws like `readMemory`. */
export function readStore(cwd: string): RawStore | undefined {
	const stored = locate(cwd);
	return stored && parseStore(stored);
}

interface Cached {
	cwd: string;
	stamp: string;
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
	const stored = locate(cwd);
	if (!stored) return undefined;
	clearTimeout(expiry);
	expiry = setTimeout(() => {
		cached = undefined;
	}, CACHE_MS);
	expiry.unref();
	if (cached?.cwd === cwd && cached.stamp === stored.stamp) return cached.memory;
	cached = undefined;
	const raw = parseStore(stored);
	// A session holds its entries by id: of two with one id it keeps the later, in the place of the first.
	const byId = new Map<string, MemoryEntry>();
	let skipped = 0;
	for (const value of raw.entries) {
		const entry = parseEntry(value);
		if (entry) byId.set(entry.id, entry);
		else skipped++;
	}
	const memory = { savedAt: stored.savedAt, entries: [...byId.values()], skipped };
	cached = { cwd, stamp: stored.stamp, memory };
	return memory;
}
