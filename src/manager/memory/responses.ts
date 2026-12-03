// The text of the assistant turns GatPi-Harness remembers. The harness keeps no response text in a
// project's memory: an "Assistant turn" entry holds only `Assistant response metadata; sha256=…; chars=…;
// lines=…; bytes=…` of the text, and the session's log still has the message. The index here hashes the
// assistant messages of this machine's session logs as the harness does and keeps where each one is, so a
// turn's text is found by its hash and read from its log when it is shown. No text is written anywhere: the
// memory keeps its hash, and the index's cache keeps hashes and places in logs.
import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const CACHE_VERSION = 1;
/** The harness hashes a response's first this many characters, and an ellipsis after a longer one. */
const HASHED_CHARS = 1800;
/** One step of a scan reads this much, so that a step takes a millisecond or less. */
const CHUNK_BYTES = 256 * 1024;
/** A scan shares its thread with everything else its process does: it runs this long, then lets the event loop turn. */
const SLICE_MS = 4;
/**
 * The harness writes a turn's entry a moment before pi writes the message to its log. A turn older than the last
 * scan's start by this much was in a log that scan read, or is in none: it is not looked for again.
 */
const WRITE_MARGIN_MS = 60_000;
/** Enough of a session line to tell whether it is an assistant message. */
const HEAD_BYTES = 512;
const NEWLINE = 0x0a;
const PREFIX_MESSAGE = Buffer.from('{"type":"message"');
const ROLE_ASSISTANT = Buffer.from('"message":{"role":"assistant"');
/** Of the blocks of pi's assistant messages (text, thinking, tool calls), only text has words the harness hashes. */
const TEXT_BLOCK = Buffer.from('"type":"text"');
/** What `diagnosticTextMetadata` in the harness's src/managed-state-sanitizer.js writes for an assistant turn. */
const METADATA = /^Assistant response metadata; sha256=([0-9a-f]{64}); chars=(\d+); lines=(\d+); bytes=(\d+)$/;

/** What an assistant turn's entry keeps of its response's text. */
export interface ResponseMetadata {
	sha256: string;
	chars: number;
	lines: number;
	bytes: number;
}

/** The response an entry's text stands for, or undefined for an entry that is not an assistant turn kept as a hash. */
export function responseMetadata(content: string): ResponseMetadata | undefined {
	const match = METADATA.exec(content);
	return match ? { sha256: match[1], chars: Number(match[2]), lines: Number(match[3]), bytes: Number(match[4]) } : undefined;
}

function blockText(block: unknown): string {
	const fields = (typeof block === "object" && block !== null ? block : {}) as { type?: unknown; text?: unknown; content?: unknown };
	const type = String(fields.type || "").toLowerCase();
	if (type.includes("thinking") || type.includes("reasoning")) return "";
	return String(fields.text || fields.content || "");
}

/**
 * The text the harness hashes of an assistant message's content, taken as its reasoning runtime takes it when a
 * message ends (`textOf` and `short` in its .pi/extensions/reasoning-runtime/index.ts): every block but thinking,
 * one to a line, cut after HASHED_CHARS characters. Empty for a message the harness keeps no turn of.
 */
export function responseText(content: unknown): string {
	let text: string;
	if (typeof content === "string") text = content;
	else if (Array.isArray(content)) text = content.map(blockText).filter(Boolean).join("\n");
	else if (typeof content === "object" && content !== null) text = blockText(content);
	else text = String(content ?? "");
	return text.length > HASHED_CHARS ? `${text.slice(0, HASHED_CHARS)}…` : text;
}

export function responseHash(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

/** A session log as far as it was read, and where in it each assistant response is. */
interface LogFile {
	path: string;
	size: number;
	mtimeMs: number;
	/** Bytes read: through the end of the last whole line. */
	offset: number;
	/** A response's hash, and the start and length of its message's line. */
	responses: [sha256: string, start: number, length: number][];
}

interface Place {
	file: LogFile;
	start: number;
	length: number;
}

function startsWith(line: Buffer, prefix: Buffer): boolean {
	return line.length >= prefix.length && line.compare(prefix, 0, prefix.length, 0, prefix.length) === 0;
}

/** Whether a line that starts with `head` can be an assistant message. */
function assistantHead(head: Buffer): boolean {
	return startsWith(head, PREFIX_MESSAGE) && head.subarray(0, HEAD_BYTES).indexOf(ROLE_ASSISTANT) >= 0;
}

function listDirs(dir: string): string[] {
	try {
		return readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => join(dir, entry.name));
	} catch {
		return [];
	}
}

function listLogs(dir: string): string[] {
	try {
		return readdirSync(dir).filter((name) => name.endsWith(".jsonl")).map((name) => join(dir, name));
	} catch {
		return [];
	}
}

/** Bytes `start` to `start + length` of `path`. */
function readRange(path: string, start: number, length: number): Buffer {
	const fd = openSync(path, "r");
	try {
		const bytes = Buffer.alloc(length);
		let done = 0;
		while (done < length) {
			const read = readSync(fd, bytes, done, length - done, start + done);
			if (read <= 0) break;
			done += read;
		}
		return bytes.subarray(0, done);
	} finally {
		closeSync(fd);
	}
}

export interface ResponseIndexOptions {
	/** pi's session directory: a directory per project, of `.jsonl` logs. */
	sessionRoot: string;
	/** Where what was read is kept for the next process; without one, a process reads every log once. */
	cachePath?: string;
	/** A scan in the background ended. */
	onUpdate?: () => void;
}

export interface ResponseTexts {
	/** The texts found, by hash: what the harness hashed. */
	texts: ReadonlyMap<string, string>;
	/** Some turns have no text yet, and the logs are being read for them. */
	pending: boolean;
}

/**
 * The assistant responses in this machine's session logs, by hash. It reads the logs only when a turn is looked
 * for that it does not know of, a few milliseconds at a time, and then only what was written since it last did.
 */
export class ResponseIndex {
	/** Counts the scans that ended: an answer made before the last one may lack texts it found. */
	revision = 0;
	private readonly options: ResponseIndexOptions;
	private readonly files = new Map<string, LogFile>();
	private readonly places = new Map<string, Place>();
	private readonly chunk = Buffer.allocUnsafe(CHUNK_BYTES);
	private loaded = false;
	/** The texts last asked for, so that a memory with one more turn reads only that one from its log. */
	private known = new Map<string, string>();
	private task?: Generator<void, void>;
	private nextSlice?: NodeJS.Immediate;
	private startedAt = 0;
	/** When the last scan that ended began. */
	private scannedFrom = Number.NEGATIVE_INFINITY;
	/** A log no longer has a response where it was read: the next scan reads that log again. */
	private stale = false;
	/** A log was dropped or read again: a response it had may still be in another. */
	private orphans = false;
	/** The scan in progress read something; the cache is written when it ends. */
	private changed = false;

	constructor(options: ResponseIndexOptions) {
		this.options = options;
	}

	/**
	 * The texts of the responses of `turns` that the logs have. A turn not found may be in a log written since the
	 * logs were read: they are read again in the background, and `revision` moves on when that ends.
	 */
	texts(turns: readonly { response?: ResponseMetadata; createdAt: number }[]): ResponseTexts {
		this.load();
		const texts = new Map<string, string>();
		let missing = false;
		let look = this.stale;
		for (const { response, createdAt } of turns) {
			if (!response || texts.has(response.sha256)) continue;
			const text = this.known.get(response.sha256) ?? this.find(response.sha256)?.text;
			if (text !== undefined) texts.set(response.sha256, text);
			else {
				missing = true;
				if (createdAt >= this.scannedFrom - WRITE_MARGIN_MS) look = true;
			}
		}
		this.known = texts;
		if (look) this.scan();
		return { texts, pending: missing && this.task !== undefined };
	}

	/** The response with this hash: its text and the log it is in, or undefined when no log read has it. */
	find(sha256: string): { text: string; path: string } | undefined {
		this.load();
		const place = this.places.get(sha256);
		if (!place) return undefined;
		let text: string | undefined;
		try {
			text = responseText((JSON.parse(readRange(place.file.path, place.start, place.length).toString("utf8")) as { message?: { content?: unknown } }).message?.content);
		} catch {}
		if (text !== undefined && responseHash(text) === sha256) return { text, path: place.file.path };
		// The log is no longer what was read, or is gone: the next scan reads it again from its start.
		this.reset(place.file);
		this.stale = true;
		return undefined;
	}

	/** Reads what was written to the logs since they were last read, now and to the end: for a script, which has nothing else to do. */
	scanNow(): void {
		this.load();
		this.close();
		this.startedAt = Date.now();
		const steps = this.steps();
		while (!steps.next().done);
		this.finish();
	}

	close(): void {
		clearImmediate(this.nextSlice);
		// Ends the scan where it paused, which closes the log it was reading.
		this.task?.return();
		this.task = undefined;
	}

	/** Starts reading the logs in the background, unless that is under way. */
	private scan(): void {
		if (this.task) return;
		this.stale = false;
		this.startedAt = Date.now();
		this.task = this.steps();
		this.nextSlice = setImmediate(() => this.runSlice());
	}

	private runSlice(): void {
		const task = this.task;
		if (!task) return;
		const deadline = performance.now() + SLICE_MS;
		try {
			let step: IteratorResult<void, void>;
			do step = task.next();
			while (!step.done && performance.now() < deadline);
			if (!step.done) {
				this.nextSlice = setImmediate(() => this.runSlice());
				return;
			}
		} catch {
			// A scan that fails must not take its process down; a turn written later asks for another.
		}
		this.finish();
	}

	private finish(): void {
		this.task = undefined;
		this.scannedFrom = this.startedAt;
		if (this.orphans) this.place();
		this.orphans = false;
		this.revision++;
		// The cache only spares the next process a scan: one that cannot be written (read-only home, full disk) costs nothing else.
		if (this.changed) {
			try {
				this.save();
			} catch {}
		}
		this.changed = false;
		this.options.onUpdate?.();
	}

	/** Every log, from where it was last read; a log that is gone is forgotten. */
	private *steps(): Generator<void, void> {
		const seen = new Set<string>();
		for (const dir of listDirs(this.options.sessionRoot)) {
			for (const path of listLogs(dir)) {
				let size: number;
				let mtimeMs: number;
				try {
					({ size, mtimeMs } = statSync(path));
				} catch {
					continue;
				}
				seen.add(path);
				let file = this.files.get(path);
				if (file && file.size === size && file.mtimeMs === mtimeMs) continue;
				if (!file) {
					file = { path, size: 0, mtimeMs: 0, offset: 0, responses: [] };
					this.files.set(path, file);
				} else if (size < file.offset || !this.endsLineAt(file)) this.reset(file);
				yield* this.read(file, size);
				file.size = size;
				file.mtimeMs = mtimeMs;
				this.changed = true;
			}
			yield;
		}
		for (const file of this.files.values()) {
			if (seen.has(file.path)) continue;
			this.reset(file);
			this.files.delete(file.path);
			this.changed = true;
		}
	}

	/** A log rewritten in place (pi migrating an old session format) no longer has a line break where it was read to. */
	private endsLineAt(file: LogFile): boolean {
		if (file.offset === 0) return true;
		try {
			const byte = readRange(file.path, file.offset - 1, 1);
			return byte.length === 1 && byte[0] === NEWLINE;
		} catch {
			return false;
		}
	}

	/**
	 * Indexes the whole lines of `file` from where it was read to up to `size`, a chunk a step. A line is gathered
	 * while it may be an assistant message; any other is passed over once its start says so, however long it is.
	 */
	private *read(file: LogFile, size: number): Generator<void> {
		let fd: number;
		try {
			fd = openSync(file.path, "r");
		} catch {
			return;
		}
		try {
			let position = file.offset;
			let parts: Buffer[] = [];
			let gathered = 0;
			let passing = false;
			while (position < size) {
				const read = readSync(fd, this.chunk, 0, Math.min(CHUNK_BYTES, size - position), position);
				if (read <= 0) break;
				const chunk = this.chunk.subarray(0, read);
				let from = 0;
				for (let newline = chunk.indexOf(NEWLINE); newline >= 0; newline = chunk.indexOf(NEWLINE, from)) {
					if (!passing) this.indexLine(file, parts.length ? Buffer.concat([...parts, chunk.subarray(from, newline)]) : chunk.subarray(from, newline));
					parts = [];
					gathered = 0;
					passing = false;
					from = newline + 1;
					file.offset = position + from;
				}
				if (!passing && from < read) {
					// The chunk is read into again: what is kept of it is copied.
					parts.push(Buffer.from(chunk.subarray(from)));
					const before = gathered;
					gathered += read - from;
					if (before < HEAD_BYTES && gathered >= HEAD_BYTES && !assistantHead(Buffer.concat(parts))) {
						parts = [];
						passing = true;
					}
				}
				position += read;
				yield;
			}
		} finally {
			closeSync(fd);
		}
	}

	private indexLine(file: LogFile, line: Buffer): void {
		if (!assistantHead(line) || line.indexOf(TEXT_BLOCK) < 0) return;
		let text: string;
		try {
			text = responseText((JSON.parse(line.toString("utf8")) as { message?: { content?: unknown } }).message?.content);
		} catch {
			// A damaged line must not stop the rest of the log from being read.
			return;
		}
		if (!text) return;
		const sha256 = responseHash(text);
		const start = file.offset;
		file.responses.push([sha256, start, line.length]);
		// Two logs with one text (a short reply, a copied session) say the same: the first found stays its place.
		if (!this.places.has(sha256)) this.places.set(sha256, { file, start, length: line.length });
	}

	/** `file` is read again from its start. */
	private reset(file: LogFile): void {
		for (const [sha256] of file.responses) {
			if (this.places.get(sha256)?.file === file) {
				this.places.delete(sha256);
				this.orphans = true;
			}
		}
		Object.assign(file, { size: 0, mtimeMs: 0, offset: 0, responses: [] });
	}

	/** Where each response is that has no place, from the logs read. */
	private place(): void {
		for (const file of this.files.values()) {
			for (const [sha256, start, length] of file.responses) if (!this.places.has(sha256)) this.places.set(sha256, { file, start, length });
		}
	}

	private load(): void {
		if (this.loaded) return;
		this.loaded = true;
		if (!this.options.cachePath) return;
		try {
			const cache = JSON.parse(readFileSync(this.options.cachePath, "utf8")) as { version: number; files: LogFile[] };
			if (cache.version !== CACHE_VERSION) return;
			for (const file of cache.files) this.files.set(file.path, file);
		} catch {
			return;
		}
		this.place();
	}

	private save(): void {
		const path = this.options.cachePath;
		if (!path) return;
		mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
		const temporary = `${path}.${process.pid}.tmp`;
		writeFileSync(temporary, JSON.stringify({ version: CACHE_VERSION, files: [...this.files.values()] }), { mode: 0o600 });
		renameSync(temporary, path);
	}
}
