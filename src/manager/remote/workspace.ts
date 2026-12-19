// Independent, one-request protocol. No dashboard subscription, bridge or
// session RPC is ever started in this mode (including on malformed input).
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { isWslHost, relayCommand, validHostName } from "./hosts.ts";

// v2 adds scoped topic matching for reviewed recall. Reject peers that cannot check conflicts.
export const WORKSPACE_VERSION = 2;
const MAX_FRAME = 96 * 1024;
export type WorkspaceOperation = "inventory" | "presence" | "search" | "graph" | "scan" | "recall";
interface Signed<T> { body: T; signature: string }
export interface Greeting { version: number; host: string; nonce: string; operations: WorkspaceOperation[] }
export interface Request { host: string; nonce: string; request: { from: string; to: string; workspace: string; op: WorkspaceOperation } }
export interface Response { nonce: string; result: unknown }
interface Harness {
	hello(version: number): Signed<Greeting>;
	answer(greeting: Signed<Greeting>, request: Signed<Request>, signal: AbortSignal): Promise<Signed<Response>>;
	presence(cwd: string, signal: AbortSignal): Promise<Overview>;
}
export interface Copy {
	project: string; key: string; host: string; label: string; status: string;
	snapshot?: { head: string | null; branch?: string; dirty: boolean | null };
	lastSeen?: number; sessions?: { id: string }[]; presence?: string;
}
interface Overview { results: Copy[]; remaining: string[]; overlaps: { copies: string[]; paths: string[] }[] }

export function workspaceHarness(): Harness {
	const file = join(homedir(), ".config", "gatpi-workspace", "runtime.json");
	const { harness } = JSON.parse(readFileSync(file, "utf8"));
	if (typeof harness !== "string" || !isAbsolute(harness)) throw new Error("Configure a local workspace runtime first");
	return createRequire(import.meta.url)(harness);
}

async function* frames(stream: Readable): AsyncGenerator<unknown> {
	let pending = Buffer.alloc(0);
	for await (const chunk of stream) {
		pending = Buffer.concat([pending, chunk]);
		let end: number;
		while ((end = pending.indexOf(10)) !== -1) {
			if (end === 0 || end > MAX_FRAME) throw new Error("Invalid workspace frame");
			const value = JSON.parse(pending.subarray(0, end).toString("utf8"));
			pending = pending.subarray(end + 1);
			yield value;
		}
		if (pending.length > MAX_FRAME) throw new Error("Workspace frame too large");
	}
	if (pending.length) throw new Error("Incomplete workspace frame");
}
function send(stream: Writable, frame: unknown): void {
	const data = JSON.stringify(frame);
	if (Buffer.byteLength(data) > MAX_FRAME) throw new Error("Workspace frame too large");
	stream.write(`${data}\n`);
}

export async function serveWorkspace(): Promise<void> {
	const harness = workspaceHarness();
	const deadline = setTimeout(() => process.exit(1), 45000);
	const abort = new AbortController();
	process.once("SIGTERM", () => abort.abort());
	process.stdin.once("end", () => abort.abort());
	try {
		const greeting = harness.hello(WORKSPACE_VERSION);
		send(process.stdout, greeting);
		const input = frames(process.stdin);
		const { value, done } = await input.next();
		if (done) throw new Error("Missing workspace request");
		const reply = await harness.answer(greeting, value as Signed<Request>, abort.signal);
		if (!abort.signal.aborted) send(process.stdout, reply);
	} finally {
		clearTimeout(deadline);
		process.stdin.destroy();
	}
}

/** The signed callback checks the peer identity before any query leaves the machine. */
export async function workspaceClient(alias: string, op: WorkspaceOperation, authorize: (hello: Signed<Greeting>) => Signed<Request>, signal: AbortSignal): Promise<Signed<Response>> {
	if (!validHostName(alias) || isWslHost(alias)) throw new Error("Workspace requires an approved SSH host");
	const [command, ...args] = relayCommand(alias, ["workspace"]);
	const child = spawn(command, ["-o", "StrictHostKeyChecking=yes", "-o", "ForwardAgent=no", ...args], { stdio: ["pipe", "pipe", "ignore"], signal });
	const input = frames(child.stdout);
	child.on("error", error => child.stdout.destroy(error));
	child.stdin.on("error", error => child.stdout.destroy(error));
	try {
		const hello = (await input.next()).value as Signed<Greeting>;
		if (hello?.body?.version !== WORKSPACE_VERSION || !Array.isArray(hello.body.operations) || !hello.body.operations.includes(op)) throw new Error("Incompatible workspace peer");
		send(child.stdin, authorize(hello));
		const response = await input.next();
		if (response.done) throw new Error("Workspace link closed");
		return response.value as Signed<Response>;
	} finally {
		child.stdin.end();
		child.kill();
	}
}

export function workspaceText(data: Overview): string {
	if (!data.results.length) return "No approved workspace copies.";
	const lines: string[] = [];
	for (const project of new Set(data.results.map(c => c.project))) {
		const copies = data.results.filter(c => c.project === project);
		lines.push(project);
		for (const copy of copies) {
			const snapshot = copy.snapshot;
			const dirty = snapshot?.dirty == null ? "unknown" : snapshot.dirty ? "dirty" : "clean";
			const seen = copy.lastSeen ? new Date(copy.lastSeen).toISOString() : "unknown";
			const active = copy.sessions?.map(s => s.id).join(", ") || "unknown";
			lines.push(`  ${copy.label} · ${copy.key} · ${copy.status}`, `  ${snapshot?.branch || "—"} ${snapshot?.head?.slice(0, 10) || "—"} · ${dirty} · sessions ${active} · observed ${seen} · presence ${copy.presence || "unknown"}`);
		}
	}
	for (const overlap of data.overlaps) lines.push(`Possible overlap: ${overlap.copies.join(" / ")}`, ...overlap.paths.map(path => `  ${path}`));
	if (data.remaining.length) lines.push(`${data.remaining.length} more copies: use project_scope presence to page`);
	return lines.join("\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, "");
}
