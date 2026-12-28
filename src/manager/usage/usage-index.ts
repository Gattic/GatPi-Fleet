// The usage index: this machine's session files, indexed here, and the remote hosts' as their relays report them.
import { type ScanResult, UsageIndexer } from "./indexer.ts";
import type { FileUsage, IndexUpdate, UsageBucket, UsageDelta } from "./types.ts";

const HOUR_MS = 3_600_000;
/**
 * A scan shares its thread with everything else its process does (drawing, input, the bridges), so it
 * runs this long and then lets the event loop turn. A worker thread would spare the thread this
 * work, but keeps a second JavaScript engine in memory: about 35 MB, for an index of under 1 MB.
 */
const SLICE_MS = 4;
export const USAGE_RETENTION_MS = 30 * 86_400_000;

export function emptyBucket(): UsageBucket {
	return { tokens: 0, cost: 0, cacheRead: 0, prompt: 0 };
}

function addBucket(target: UsageBucket, source: UsageBucket): void {
	target.tokens += source.tokens;
	target.cost += source.cost;
	target.cacheRead += source.cacheRead;
	target.prompt += source.prompt;
}

/** A file's key in the index. Remote hosts' paths and session ids are only unique within their host; `:` cannot occur in a host name. */
function qualified(host: string | undefined, name: string): string {
	return host === undefined ? name : `${host}:${name}`;
}

/** The session a file's usage belongs to (subagents count toward their parent), as `ownerKey`. */
export function ownerSessionId(file: FileUsage): string | undefined {
	const id = file.kind === "subagent" ? file.parentSessionId : file.sessionId;
	return id === undefined ? undefined : ownerKey(file.host, id);
}

/** Identifies a session of `host` (undefined: this machine) in `byOwner`. */
export function ownerKey(host: string | undefined, sessionId: string): string {
	return qualified(host, sessionId);
}

/** One model's usage in one hour of a file. */
interface HourBucket {
	hour: number;
	model: string;
	bucket: UsageBucket;
}

/** A file's `hours` as one list, in their order, with the hours it spans. */
interface FileBuckets {
	first: number;
	last: number;
	buckets: HourBucket[];
}

function flatten(file: FileUsage): FileBuckets {
	const flat: FileBuckets = { first: Number.POSITIVE_INFINITY, last: Number.NEGATIVE_INFINITY, buckets: [] };
	for (const [hourKey, models] of Object.entries(file.hours)) {
		const hour = Number(hourKey);
		flat.first = Math.min(flat.first, hour);
		flat.last = Math.max(flat.last, hour);
		for (const [model, bucket] of Object.entries(models)) flat.buckets.push({ hour, model, bucket });
	}
	return flat;
}

export interface UsageIndexOptions {
	sessionRoot: string;
	noSessionDir?: string;
	cachePath: string;
	retentionMs: number;
	onUpdate: (update: IndexUpdate) => void;
}

export class UsageIndex {
	/** This machine's files by path, and remote hosts' by `host:path`. */
	readonly files = new Map<string, FileUsage>();
	scanned = false;
	scanning = false;
	lastScanMs = 0;
	/** This machine's files; the entries it changes are these objects in `files`, updated in place. */
	private indexer?: UsageIndexer;
	/** The scan in progress. */
	private task?: { steps: Generator<void, ScanResult>; startedAt: number };
	private nextSlice?: NodeJS.Immediate;
	/** Remote hosts whose relay has finished a scan of its session files. */
	private readonly scannedHosts = new Set<string>();
	/**
	 * The views query the index on every frame, and walking the nested `hours` records allocates
	 * per file each time (megabytes per frame for a fleet's files). Each file is flattened once
	 * instead, when first queried, and again after an update to it.
	 */
	private readonly flat = new WeakMap<FileUsage, FileBuckets>();
	private readonly options: UsageIndexOptions;

	constructor(options: UsageIndexOptions) {
		this.options = options;
	}

	/** Loads what the last run indexed, so usage shows before the first scan ends. */
	start(): void {
		this.indexer = new UsageIndexer(this.options.cachePath);
		this.apply({ changed: this.indexer.load(), removed: [], scanned: false, durationMs: 0 });
	}

	/** Starts a scan unless one is running; `onUpdate` reports its result. */
	scan(subagentCwds: readonly string[]): void {
		if (!this.indexer || this.scanning) return;
		this.scanning = true;
		const request = { sessionRoot: this.options.sessionRoot, noSessionDir: this.options.noSessionDir, subagentCwds: [...subagentCwds], retentionMs: this.options.retentionMs };
		this.task = { steps: this.indexer.steps(request), startedAt: Date.now() };
		this.nextSlice = setImmediate(() => this.runSlice());
	}

	close(): void {
		clearImmediate(this.nextSlice);
		// Ends the scan where it paused; that closes the file it was reading.
		this.task?.steps.return({ changed: [], removed: [] });
		this.task = undefined;
		this.indexer = undefined;
		this.scanning = false;
	}

	private runSlice(): void {
		const { task, indexer } = this;
		if (!task || !indexer) return;
		const deadline = performance.now() + SLICE_MS;
		let step: IteratorResult<void, ScanResult>;
		try {
			do step = task.steps.next();
			while (!step.done && performance.now() < deadline);
		} catch {
			// A scan that fails must not take its process down; the next scan tries again.
			this.task = undefined;
			this.scanning = false;
			return;
		}
		if (!step.done) {
			this.nextSlice = setImmediate(() => this.runSlice());
			return;
		}
		this.task = undefined;
		const { changed, removed } = step.value;
		// The cache only speeds up the next start. If it cannot be written (read-only home, full disk), the scan must
		// still be reported, or usage would show as still indexing for good.
		if (changed.length || removed.length) {
			try {
				indexer.save();
			} catch {}
		}
		this.apply({ changed, removed, scanned: true, durationMs: Date.now() - task.startedAt });
	}

	/** Applies a change to this machine's files (tests apply theirs directly, without a scan). */
	apply(update: IndexUpdate): void {
		for (const file of update.changed) {
			this.files.set(file.path, file);
			// The indexer updates its file objects in place, so a changed file is the same object again.
			this.flat.delete(file);
		}
		for (const path of update.removed) this.files.delete(path);
		if (update.scanned) {
			this.scanning = false;
			this.scanned = true;
			this.lastScanMs = update.durationMs;
		}
		this.options.onUpdate(update);
	}

	/** Applies a remote host's relay update. The caller notifies its own listeners. */
	applyRemote(host: string, delta: UsageDelta): void {
		if (delta.reset) {
			for (const [key, file] of this.files) if (file.host === host) this.files.delete(key);
			this.scannedHosts.delete(host);
		}
		for (const file of delta.changed) this.files.set(qualified(host, file.path), { ...file, host });
		for (const path of delta.removed) this.files.delete(qualified(host, path));
		if (delta.scanned) this.scannedHosts.add(host);
	}

	hostScanned(host: string): boolean {
		return this.scannedHosts.has(host);
	}

	private forEachBucket(sinceMs: number, visit: (file: FileUsage, hour: number, model: string, bucket: UsageBucket) => void, untilMs = Number.POSITIVE_INFINITY): void {
		const first = Math.floor(sinceMs / HOUR_MS);
		const last = Number.isFinite(untilMs) ? Math.floor(untilMs / HOUR_MS) : Number.POSITIVE_INFINITY;
		for (const file of this.files.values()) {
			const flat = this.bucketsOf(file);
			if (flat.last < first || flat.first > last) continue;
			for (const { hour, model, bucket } of flat.buckets) {
				if (hour >= first && hour <= last) visit(file, hour, model, bucket);
			}
		}
	}

	private bucketsOf(file: FileUsage): FileBuckets {
		let flat = this.flat.get(file);
		if (!flat) {
			flat = flatten(file);
			this.flat.set(file, flat);
		}
		return flat;
	}

	total(sinceMs: number): UsageBucket {
		const sum = emptyBucket();
		this.forEachBucket(sinceMs, (_file, _hour, _model, bucket) => addBucket(sum, bucket));
		return sum;
	}

	/** Usage grouped by owning session id (subagents folded into their parent). */
	byOwner(sinceMs: number, provider?: string): Map<string, { file: FileUsage; usage: UsageBucket }> {
		const owners = new Map<string, { file: FileUsage; usage: UsageBucket }>();
		this.forEachBucket(sinceMs, (file, _hour, model, bucket) => {
			if (provider && !model.startsWith(`${provider}/`)) return;
			const owner = ownerSessionId(file) ?? qualified(file.host, file.path);
			let entry = owners.get(owner);
			if (!entry) {
				entry = { file, usage: emptyBucket() };
				owners.set(owner, entry);
			}
			if (file.kind === "session") entry.file = file;
			addBucket(entry.usage, bucket);
		});
		return owners;
	}

	byModel(sinceMs: number): Map<string, UsageBucket> {
		const models = new Map<string, UsageBucket>();
		this.forEachBucket(sinceMs, (_file, _hour, model, bucket) => {
			let entry = models.get(model);
			if (!entry) {
				entry = emptyBucket();
				models.set(model, entry);
			}
			addBucket(entry, bucket);
		});
		return models;
	}

	/** Cost or tokens per `bucketHours` from `sinceMs` to `untilMs`, oldest first. */
	series(sinceMs: number, untilMs: number, bucketHours: number, metric: "cost" | "tokens"): number[] {
		const first = Math.floor(sinceMs / HOUR_MS);
		const count = Math.max(1, Math.ceil((Math.floor(untilMs / HOUR_MS) - first + 1) / bucketHours));
		const values = new Array<number>(count).fill(0);
		this.forEachBucket(
			sinceMs,
			(_file, hour, _model, bucket) => {
				const index = Math.floor((hour - first) / bucketHours);
				if (index >= 0 && index < count) values[index] += bucket[metric];
			},
			untilMs,
		);
		return values;
	}

	/** Usage per host (undefined: this machine); hosts without usage are absent. */
	byHost(sinceMs: number): Map<string | undefined, UsageBucket> {
		const hosts = new Map<string | undefined, UsageBucket>();
		this.forEachBucket(sinceMs, (file, _hour, _model, bucket) => {
			let entry = hosts.get(file.host);
			if (!entry) {
				entry = emptyBucket();
				hosts.set(file.host, entry);
			}
			addBucket(entry, bucket);
		});
		return hosts;
	}

	/** All retained subagent usage spawned by `sessionId` on `host` (undefined: this machine). */
	subagentUsage(host: string | undefined, sessionId: string): UsageBucket {
		const sum = emptyBucket();
		for (const file of this.files.values()) {
			if (file.kind !== "subagent" || file.host !== host || file.parentSessionId !== sessionId) continue;
			for (const { bucket } of this.bucketsOf(file).buckets) addBucket(sum, bucket);
		}
		return sum;
	}

	/** Project directories of this machine's files. */
	cwds(): string[] {
		return [...new Set([...this.files.values()].flatMap((file) => (file.host === undefined && file.cwd ? [file.cwd] : [])))];
	}
}
