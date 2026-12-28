// Incremental usage index over pi session files: reads only bytes appended
// since the last scan and keeps hourly buckets for a bounded retention window.
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { type FileMeta, scanBuffer, type UsageRecord } from "./extract.ts";
import type { FileUsage, ScanRequest } from "./types.ts";

// Version 3: a request's context is the provider's own occupancy (`contextTokens`) when it reports one,
// not the billing total the older versions kept.
// Version 4: pi's side requests (`usage` entries, such as cache warming) are counted; older versions skipped them.
const CACHE_VERSION = 4;
/** One step of a scan reads this much (see `steps`): small, so that a step takes a millisecond or less. */
const CHUNK_BYTES = 256 * 1024;
const HOUR_MS = 3_600_000;

/**
 * `name` inside `dir`. A scan names every session file there is, each time, and `join` allocates
 * about 1 KB a call; `dir` is a normalized path here, so this is the same string. The separator is
 * the platform's: these are this machine's files, and a key must equal what `join` gives for them.
 */
function inside(dir: string, name: string): string {
	return dir.endsWith(sep) ? dir + name : dir + sep + name;
}

function listJsonl(dir: string): string[] {
	try {
		return readdirSync(dir)
			.filter((name) => name.endsWith(".jsonl"))
			.map((name) => inside(dir, name));
	} catch {
		return [];
	}
}

function listDirs(dir: string): string[] {
	try {
		return readdirSync(dir, { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => inside(dir, entry.name));
	} catch {
		return [];
	}
}

/** A rewritten file (e.g. pi migrating an old session format) no longer has a line break at our offset. */
function endsLineAt(path: string, offset: number): boolean {
	if (offset === 0) return true;
	let fd: number | undefined;
	try {
		fd = openSync(path, "r");
		const byte = Buffer.alloc(1);
		return readSync(fd, byte, 0, 1, offset - 1) === 1 && byte[0] === 0x0a;
	} catch {
		return false;
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

/** GatPi-Harness records which session spawned each subagent. */
function subagentParent(cwd: string, subagentId: string): string | undefined {
	try {
		const record = JSON.parse(readFileSync(join(cwd, ".pi", "subagents", "records", `${subagentId}.json`), "utf8")) as { parentSessionId?: string };
		return record.parentSessionId ?? undefined;
	} catch {
		return undefined;
	}
}

export interface ScanResult {
	changed: FileUsage[];
	removed: string[];
}

/** One scan's bookkeeping. */
interface Scan {
	cutoff: number;
	changed: FileUsage[];
	/** The entries whose files exist and are inside the retention window. */
	seen: Set<FileUsage>;
}

export class UsageIndexer {
	readonly files = new Map<string, FileUsage>();
	private readonly cachePath: string | undefined;
	private readonly parents = new Map<string, string | undefined>();
	private readonly chunk = Buffer.allocUnsafe(CHUNK_BYTES);

	constructor(cachePath?: string) {
		this.cachePath = cachePath;
	}

	load(): FileUsage[] {
		if (!this.cachePath) return [];
		try {
			const cache = JSON.parse(readFileSync(this.cachePath, "utf8")) as { version: number; files: FileUsage[] };
			if (cache.version !== CACHE_VERSION) return [];
			for (const file of cache.files) this.files.set(file.path, file);
		} catch {}
		return [...this.files.values()];
	}

	save(): void {
		if (!this.cachePath) return;
		mkdirSync(dirname(this.cachePath), { recursive: true, mode: 0o700 });
		const temp = `${this.cachePath}.${process.pid}.tmp`;
		writeFileSync(temp, JSON.stringify({ version: CACHE_VERSION, files: [...this.files.values()] }), { mode: 0o600 });
		renameSync(temp, this.cachePath);
	}

	scan(request: ScanRequest, now = Date.now()): ScanResult {
		const steps = this.steps(request, now);
		let step = steps.next();
		while (!step.done) step = steps.next();
		return step.value;
	}

	/**
	 * A scan in short steps (a directory checked, a chunk of a file indexed), for a caller that
	 * shares its thread and pauses between them. A first scan reads every session file of the
	 * retention window, which takes seconds. Every entry is whole at each step: its usage is that of
	 * the bytes before its offset.
	 */
	*steps(request: ScanRequest, now = Date.now()): Generator<void, ScanResult> {
		const cutoff = now - request.retentionMs;
		const cutoffHour = Math.floor(cutoff / HOUR_MS);
		const scan: Scan = { cutoff, changed: [], seen: new Set() };
		for (const dir of listDirs(request.sessionRoot)) yield* this.scanDir(dir, "session", undefined, scan);
		if (request.noSessionDir) yield* this.scanDir(request.noSessionDir, "session", undefined, scan, true);
		for (const cwd of request.subagentCwds) {
			for (const dir of listDirs(join(cwd, ".pi", "subagents", "rpc-sessions"))) {
				const id = basename(dir);
				if (!this.parents.has(dir)) this.parents.set(dir, subagentParent(cwd, id));
				yield* this.scanDir(dir, "subagent", this.parents.get(dir), scan);
			}
			yield;
		}

		const { changed, seen } = scan;
		const removed: string[] = [];
		for (const [path, entry] of this.files) {
			if (!seen.has(entry)) {
				this.files.delete(path);
				removed.push(path);
				continue;
			}
			let pruned = false;
			for (const hour of Object.keys(entry.hours)) {
				if (Number(hour) < cutoffHour) {
					delete entry.hours[hour];
					pruned = true;
				}
			}
			if (pruned && !changed.includes(entry)) changed.push(entry);
		}
		return { changed, removed };
	}

	/**
	 * Checks the session files of one directory and indexes what was appended to them. A scan names
	 * and checks every session file there is, thousands of them; nothing it makes for a file, its
	 * path included, outlives that file's directory, so that all of it is collected young.
	 */
	private *scanDir(dir: string, kind: FileUsage["kind"], parentSessionId: string | undefined, scan: Scan, noSession = false): Generator<void> {
		for (const path of listJsonl(dir)) {
			let size: number;
			let mtimeMs: number;
			try {
				({ size, mtimeMs } = statSync(path));
			} catch {
				continue;
			}
			if (mtimeMs < scan.cutoff) continue;
			let entry = this.files.get(path);
			if (entry && entry.size === size && entry.mtimeMs === mtimeMs) {
				scan.seen.add(entry);
				continue;
			}
			if (!entry || size < entry.offset || !endsLineAt(path, entry.offset)) {
				entry = { path, kind, ...(noSession ? { noSession } : {}), size: 0, mtimeMs: 0, offset: 0, hours: {} };
				this.files.set(path, entry);
			}
			scan.seen.add(entry);
			entry.parentSessionId = parentSessionId ?? entry.parentSessionId;
			yield* this.indexFile(entry, size, scan.cutoff);
			entry.size = size;
			entry.mtimeMs = mtimeMs;
			scan.changed.push(entry);
		}
		yield;
	}

	private *indexFile(entry: FileUsage, size: number, cutoff: number): Generator<void> {
		const meta: FileMeta = { sessionId: entry.sessionId, cwd: entry.cwd, name: entry.name, firstPrompt: entry.firstPrompt };
		const records: UsageRecord[] = [];
		let fd: number;
		try {
			fd = openSync(entry.path, "r");
		} catch {
			return;
		}
		try {
			let position = entry.offset;
			let carry = Buffer.alloc(0);
			while (position < size) {
				const read = readSync(fd, this.chunk, 0, Math.min(CHUNK_BYTES, size - position), position);
				if (read <= 0) break;
				position += read;
				const data = carry.length ? Buffer.concat([carry, this.chunk.subarray(0, read)]) : this.chunk.subarray(0, read);
				const consumed = scanBuffer(data, meta, records);
				carry = Buffer.from(data.subarray(consumed));
				for (const usage of records) {
					if (usage.ts < cutoff) continue;
					const hour = String(Math.floor(usage.ts / HOUR_MS));
					const models = (entry.hours[hour] ??= {});
					const bucket = (models[usage.model] ??= { tokens: 0, cost: 0, cacheRead: 0, prompt: 0 });
					bucket.tokens += usage.tokens;
					bucket.cost += usage.cost;
					bucket.cacheRead += usage.cacheRead;
					bucket.prompt += usage.prompt;
					// Nested, summary and side usage, and the usage of a run without a session, is billed work, not a
					// request that sizes a session's context.
					if (entry.noSession || !usage.conversation) continue;
					// A provider that runs its own loop reports the request's own occupancy beside a billing
					// total; only the former is the context's size.
					const context = usage.context ?? usage.tokens;
					const previous = entry.context;
					entry.context = {
						tokens: context,
						at: usage.ts,
						model: usage.model,
						peak: Math.max(previous?.peak ?? 0, context),
						requests: (previous?.requests ?? 0) + 1,
					};
				}
				records.length = 0;
				entry.offset = position - carry.length;
				entry.sessionId = meta.sessionId;
				entry.cwd = meta.cwd;
				entry.name = meta.name;
				entry.firstPrompt = meta.firstPrompt;
				yield;
			}
		} finally {
			closeSync(fd);
		}
	}
}
