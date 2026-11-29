// The work records of the open sessions' projects, on this machine and on the remote hosts, and the
// end of one job's log. Nothing is read until a viewer polls: records every few seconds, the log
// every second.
import { rowCwd, type SessionRow } from "../model/store.ts";
import type { RemoteHost } from "../remote/host.ts";
import { WORK_LOG_MAX_BYTES, workLog, type WorkRecord, workRecords } from "./records.ts";

const RECORDS_MS = 5000;
const LOG_MS = 1000;

/** A job whose log is wanted. */
export interface LogTarget {
	host?: string;
	cwd: string;
	id: string;
}

interface Sources {
	store: { ordered(): readonly SessionRow[] };
	remotes: ReadonlyMap<string, RemoteHost>;
}

function projectKey(host: string | undefined, cwd: string): string {
	return `${host ?? ""}\0${cwd}`;
}

/** The projects of the sessions that still run, by host: the only directories whose records and logs are read. */
export function openProjects(rows: readonly SessionRow[]): Map<string | undefined, string[]> {
	const projects = new Map<string | undefined, string[]>();
	for (const row of rows) {
		const cwd = rowCwd(row);
		if (!cwd || row.exitedAt !== undefined) continue;
		const list = projects.get(row.host) ?? [];
		if (!list.includes(cwd)) list.push(cwd);
		projects.set(row.host, list);
	}
	return projects;
}

export class WorkMonitor {
	private readonly sources: Sources;
	private readonly onChange: () => void;
	private readonly records = new Map<string, WorkRecord[]>();
	private readonly asking = new Set<string>();
	private recordsAt = 0;
	private logAt = 0;
	private logKey?: string;
	private logText?: string;
	private logError?: string;

	constructor(sources: Sources, onChange: () => void = () => {}) {
		this.sources = sources;
		this.onChange = onChange;
	}

	/** The records last read for a project, newest first. */
	recordsOf(host: string | undefined, cwd: string): readonly WorkRecord[] {
		return this.records.get(projectKey(host, cwd)) ?? [];
	}

	/** Replace what is known about `host`'s projects `cwds` with `records`. */
	apply(host: string | undefined, cwds: readonly string[], records: readonly WorkRecord[]): void {
		for (const cwd of cwds) this.records.set(projectKey(host, cwd), records.filter((record) => record.cwd === cwd));
	}

	/** Take `text` as the end of `target`'s log. */
	applyLog(target: LogTarget, text: string): void {
		this.logKey = projectKey(target.host, `${target.cwd}\0${target.id}`);
		this.logText = text;
		this.logError = undefined;
	}

	/** The end of `target`'s log as last read; undefined until it was, and an error says why it could not be. */
	log(target: LogTarget): { text?: string; error?: string } {
		return this.logKey === projectKey(target.host, `${target.cwd}\0${target.id}`) ? { text: this.logText, error: this.logError } : {};
	}

	/** Called about once a second by the viewer: reads what is due, and the log of `target` if it names one. */
	poll(now: number, target?: LogTarget): void {
		if (now - this.recordsAt >= RECORDS_MS) {
			this.recordsAt = now;
			this.readRecords(now);
		}
		const key = target && projectKey(target.host, `${target.cwd}\0${target.id}`);
		if (key !== this.logKey) {
			this.logKey = key;
			this.logText = undefined;
			this.logError = undefined;
			this.logAt = 0;
		}
		if (target && now - this.logAt >= LOG_MS) {
			this.logAt = now;
			this.readLog(target, key!);
		}
	}

	private readRecords(now: number): void {
		const projects = openProjects(this.sources.store.ordered());
		// A project without an open session is no longer listed.
		const open = new Set([...projects].flatMap(([host, cwds]) => cwds.map((cwd) => projectKey(host, cwd))));
		for (const key of this.records.keys()) if (!open.has(key)) this.records.delete(key);
		for (const [host, cwds] of projects) {
			if (host === undefined) {
				this.apply(undefined, cwds, cwds.flatMap((cwd) => workRecords(cwd, now)));
				continue;
			}
			const remote = this.sources.remotes.get(host);
			if (!remote || remote.status.kind !== "online" || this.asking.has(host)) continue;
			this.asking.add(host);
			remote.request("work", { cwds }).then(
				(records) => {
					this.apply(host, cwds, records);
					this.onChange();
				},
				// A lost link shows in the host's status; what it reported before stays listed.
				() => {},
			).finally(() => this.asking.delete(host));
		}
	}

	private readLog(target: LogTarget, key: string): void {
		const settle = (text: string | undefined, error: string | undefined) => {
			if (this.logKey !== key) return;
			this.logText = text ?? this.logText;
			this.logError = error;
		};
		if (target.host === undefined) {
			try {
				// Only the log of an open session's project is read.
				if (!openProjects(this.sources.store.ordered()).get(undefined)?.includes(target.cwd)) throw new Error("no open session in this project");
				settle(workLog(target.cwd, target.id, WORK_LOG_MAX_BYTES), undefined);
			} catch (error) {
				settle(undefined, (error as NodeJS.ErrnoException).code === "ENOENT" ? "no log file" : (error as Error).message);
			}
			return;
		}
		const remote = this.sources.remotes.get(target.host);
		const asking = `log:${target.host}`;
		if (!remote || remote.status.kind !== "online" || this.asking.has(asking)) return;
		this.asking.add(asking);
		remote.request("workLog", { cwd: target.cwd, id: target.id, bytes: WORK_LOG_MAX_BYTES }).then(
			(text) => {
				settle(text, undefined);
				this.onChange();
			},
			(error: Error) => settle(undefined, error.message),
		).finally(() => this.asking.delete(asking));
	}
}
