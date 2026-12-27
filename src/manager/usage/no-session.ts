// Pi writes no file for a session started with --no-session, so its usage is kept here instead: one log a day
// and project, in pi's session line format, which the usage index reads like a session file. Only token counts
// are written, never prompts or replies. Programs that run pi without extensions can append the same lines to
// the same directory themselves.
import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, readdirSync, statSync, unlinkSync, writeSync } from "node:fs";
import { basename, join } from "node:path";
import type { PiUsage } from "../../protocol/index.ts";
import { agentDir } from "../recovery.ts";
import { USAGE_RETENTION_MS } from "./usage-index.ts";

export function noSessionDir(): string {
	return join(agentDir(), "pi-dash", "no-session");
}

/** The entries of a session file that carry usage, without their content. */
export type UsageEntry =
	| { type: "message"; message: { role: "assistant"; provider: string; model: string; usage: PiUsage } | { role: "toolResult"; usage: PiUsage } }
	| { type: "compaction" | "branch_summary"; usage: PiUsage };

export function logNoSessionUsage(cwd: string, { type, ...entry }: UsageEntry, now = new Date()): void {
	const dir = noSessionDir();
	const timestamp = now.toISOString();
	const id = `no-session-${basename(cwd) || "root"}-${createHash("sha256").update(cwd).digest("hex").slice(0, 8)}-${timestamp.slice(0, 10)}`;
	const path = join(dir, `${id}.jsonl`);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	let fresh = true;
	let fd: number;
	try {
		fd = openSync(path, "ax", 0o600);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		fresh = false;
		fd = openSync(path, "a", 0o600);
	}
	try {
		const header = [{ type: "session", id, timestamp, cwd }, { type: "session_info", name: "Runs without a session" }];
		// A single append each: several pi processes can log to the same file.
		writeSync(fd, [...(fresh ? header : []), { type, timestamp, ...entry }].map((line) => `${JSON.stringify(line)}\n`).join(""));
	} finally {
		closeSync(fd);
	}
	if (fresh) dropExpired(dir, now.getTime() - USAGE_RETENTION_MS);
}

function dropExpired(dir: string, cutoff: number): void {
	for (const name of readdirSync(dir)) {
		if (!name.endsWith(".jsonl")) continue;
		const path = join(dir, name);
		try {
			if (statSync(path).mtimeMs < cutoff) unlinkSync(path);
		} catch (error) {
			// Another pi process dropped it first.
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}
}
