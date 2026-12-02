// Background work recognition, shared by the /proc sampler and the Windows one: both see a command
// line and a start time, and both name a job or subagent from its record file.
import { dirname, join } from "node:path";
import { workIdentity } from "../jobs/records.ts";
import type { Background } from "./procs.ts";

/** A sample is sent every two seconds, so what labels its background work is kept short. */
export const BACKGROUND_LIMITS = { name: 120, detail: 300 };

export type BackgroundInfo = Omit<Background, "cpu" | "rss">;

/** The last segment of a path from either platform's command line. */
function lastSegment(path: string): string {
	return path.split(/[\\/]/).pop() ?? path;
}

/** Split a Windows command line into arguments. Node and npm quote paths, not much else. */
export function splitCommandLine(line: string): string[] {
	const args: string[] = [];
	let current = "";
	let quoted = false;
	for (const char of line) {
		if (char === '"') {
			quoted = !quoted;
			continue;
		}
		if (!quoted && /\s/.test(char)) {
			if (current) {
				args.push(current);
				current = "";
			}
			continue;
		}
		current += char;
	}
	if (current) args.push(current);
	return args;
}

/**
 * The job supervisor's launch file or an RPC subagent's session directory, when the command line
 * names one. A GatPi-Harness job supervisor runs `managed-job-supervisor.js <cwd>/.pi/jobs/<job>.launch.json`
 * and its name is in `<job>.json`; a subagent runs `pi --mode rpc --session-dir <cwd>/.pi/subagents/rpc-sessions/<id>`
 * and its role is in `<cwd>/.pi/subagents/records/<id>.json`.
 */
export function detectBackground(args: readonly string[], startedAt: number): BackgroundInfo | undefined {
	const supervisor = args.findIndex((arg) => arg.replace(/\\/g, "/").endsWith("/managed-job-supervisor.js"));
	const launch = supervisor >= 0 ? args[supervisor + 1] : undefined;
	if (launch?.endsWith(".launch.json")) {
		const record = launch.replace(/\.launch\.json$/, ".json");
		const id = lastSegment(record).replace(/\.json$/, "");
		const identity = workIdentity("job", record, BACKGROUND_LIMITS);
		return { kind: "job", id, label: identity.name ?? id, detail: identity.detail, startedAt };
	}
	const mode = args.indexOf("--mode");
	if (mode < 0 || args[mode + 1] !== "rpc") return undefined;
	const sessionDir = args.includes("--session-dir") ? args[args.indexOf("--session-dir") + 1] : undefined;
	const id = sessionDir ? lastSegment(sessionDir) : undefined;
	const identity = sessionDir && id ? workIdentity("subagent", join(dirname(dirname(sessionDir)), "records", `${id}.json`), BACKGROUND_LIMITS) : {};
	return { kind: "subagent", id, label: identity.name ?? id ?? "subagent", detail: identity.detail, startedAt };
}
