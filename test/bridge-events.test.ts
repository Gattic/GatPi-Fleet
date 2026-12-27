import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext } from "node:test";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import piDashBridge from "../src/bridge/index.ts";
import { type ApprovalRequestData, emptyUsage, LineDecoder, MAX_PROMPTS, MAX_SUGGESTION_DIRECTION, type PromptSuggestionModelReply, type QuestionRequestData, socketPath, SWARM_CONTROL_EVENT, type BridgeMessage, type SessionState } from "../src/protocol/index.ts";
import { RecoveryJournal } from "../src/manager/recovery.ts";
import { roadmapFixture } from "../scripts/roadmap-fixture.ts";
import { swarmFixture, swarmRunFixture, swarmServiceFixture } from "../scripts/swarm-fixture.ts";
import type { SwarmCandidateView, SwarmUnverifiedView } from "../src/protocol/index.ts";
import { TREE_LEAF, treeEntries, treeNodes } from "../scripts/tree-fixture.ts";
import { posixTest } from "./platform.ts";

const test = posixTest("bridges listen on unix sockets");

type Handler = (event: unknown, ctx?: ExtensionContext) => void;

// Drive the extension's registered events and observe its public socket snapshots.
interface ModelRef { provider: string; id: string }

function startBridge(t: TestContext, entries: unknown[] = [], catalogue: { scoped?: { model: ModelRef }[]; available?: ModelRef[] } = {}) {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-events-"));
	const previousRuntime = process.env.XDG_RUNTIME_DIR;
	const previousAgent = process.env.PI_CODING_AGENT_DIR;
	process.env.XDG_RUNTIME_DIR = root;
	process.env.PI_CODING_AGENT_DIR = root;
	const session = { id: "test", file: undefined as string | undefined };
	const handlers = new Map<string, Handler>();
	const bus = new Map<string, (data: unknown) => void>();
	const commands = new Map<string, { handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> }>();
	const sent: { text: string; options: Parameters<ExtensionAPI["sendUserMessage"]>[1] }[] = [];
	let idle = true;
	const calls = {
		compacted: [] as (string | undefined)[],
		thinking: [] as string[],
		names: [] as string[],
		models: [] as { provider: string; id: string }[],
		labels: [] as [string, string | undefined][],
		shutdown: 0,
	};
	const pi = {
		registerCommand: (name: string, command: { handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> }) => commands.set(name, command),
		sendUserMessage: (text: string, options: Parameters<ExtensionAPI["sendUserMessage"]>[1]) => sent.push({ text, options }),
		on: (name: string, handler: Handler) => handlers.set(name, handler),
		events: {
			on: (name: string, handler: (data: unknown) => void) => bus.set(name, handler),
			emit: (name: string, data: unknown) => bus.get(name)?.(data),
		},
		getCommands: () => [
			{ name: "roadmap", description: "Show the roadmap", source: "extension", sourceInfo: { path: join(root, "roadmap"), source: "extension", scope: "user", origin: "top-level" } },
			{ name: "review", description: "Review the diff", source: "prompt", sourceInfo: { path: join(root, "prompts/review.md"), source: "prompt", scope: "project", origin: "top-level" } },
			{ name: "skill:commit", description: "Commit work", source: "skill", sourceInfo: { path: join(root, "skills/commit"), source: "skill", scope: "user", origin: "top-level" } },
			{ name: "pi-dash-reload", description: "Reload pi resources from pi-dash", source: "extension", sourceInfo: { path: join(root, "bridge"), source: "extension", scope: "user", origin: "top-level" } },
		],
		getSessionName: () => calls.names.at(-1),
		getSettings: () => ({ compaction: { enabled: true, reserveTokens: 16_384 } }),
		getSystemPrompt: () => "You are pi.",
		getAllTools: () => [],
		getActiveTools: () => [],
		setSessionName: (name: string) => { calls.names.push(name); },
		setLabel: (id: string, label: string | undefined) => { calls.labels.push([id, label]); },
		setThinkingLevel: (level: string) => { calls.thinking.push(level); },
		setModel: async (model: { provider: string; id: string }) => { calls.models.push(model); return true; },
	} as unknown as ExtensionAPI;
	const ctx = {
		mode: "tui", cwd: root, isIdle: () => idle, scopedModels: catalogue.scoped ?? [],
		modelRegistry: { getAvailable: () => catalogue.available ?? [], find: (provider: string, id: string) => ({ provider, id }) },
		getContextUsage: () => undefined,
		compact: (options?: { customInstructions?: string }) => calls.compacted.push(options?.customInstructions),
		shutdown: () => { calls.shutdown++; },
		sessionManager: {
			getEntries: () => entries, getLeafId: () => (entries.at(-1) as { id?: string } | undefined)?.id ?? null, getSessionId: () => session.id, getSessionFile: () => session.file,
			getEntry: (id: string) => (entries as SessionEntry[]).find((entry) => entry.id === id), getTree: () => treeNodes(entries as SessionEntry[]),
		},
	} as unknown as ExtensionContext;
	piDashBridge(pi);
	t.after(() => {
		handlers.get("session_shutdown")?.({ reason: "quit" });
		if (previousRuntime === undefined) delete process.env.XDG_RUNTIME_DIR;
		else process.env.XDG_RUNTIME_DIR = previousRuntime;
		if (previousAgent === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgent;
		rmSync(root, { recursive: true, force: true });
	});
	handlers.get("session_start")!({}, ctx);

	async function snapshot(): Promise<SessionState> {
		const socket = connect(socketPath(process.pid));
		socket.setEncoding("utf8");
		const decoder = new LineDecoder();
		try {
			for await (const chunk of socket.iterator({ destroyOnReturn: false })) {
				for (const message of decoder.push(String(chunk)) as BridgeMessage[]) {
					if (message.type === "snapshot") return message.state;
				}
			}
			throw new Error("bridge closed before snapshot");
		} finally {
			const closed = once(socket, "close");
			socket.destroy();
			await closed;
		}
	}
	async function command(command: object) {
		const target = await snapshot();
		const socket = connect(socketPath(process.pid));
		socket.setEncoding("utf8");
		const decoder = new LineDecoder();
		try {
			socket.write(JSON.stringify({ type: "command", id: 1, target, command }) + "\n");
			for await (const chunk of socket.iterator({ destroyOnReturn: false })) {
				for (const message of decoder.push(String(chunk)) as BridgeMessage[]) if (message.type === "ack") return message;
			}
			throw new Error("bridge closed before acknowledgement");
		} finally {
			const closed = once(socket, "close");
			socket.destroy();
			await closed;
		}
	}
	/** What the bridge answers to a question about the session; `as` asks as a controller that holds that identity of it. */
	async function query(query: object, as?: object) {
		const target = as ?? await snapshot();
		const socket = connect(socketPath(process.pid));
		socket.setEncoding("utf8");
		const decoder = new LineDecoder();
		try {
			socket.write(JSON.stringify({ type: "query", id: 1, target, query }) + "\n");
			for await (const chunk of socket.iterator({ destroyOnReturn: false })) {
				for (const message of decoder.push(String(chunk)) as BridgeMessage[]) if (message.type === "result") return message;
			}
			throw new Error("bridge closed before it answered");
		} finally {
			const closed = once(socket, "close");
			socket.destroy();
			await closed;
		}
	}
	/** A client that stays connected, so the bridge can deliver approvals while the test observes its frames. */
	async function stream() {
		const socket = connect(socketPath(process.pid));
		socket.setEncoding("utf8");
		t.after(() => socket.destroy());
		const iterator = socket.iterator({ destroyOnReturn: false });
		const queue: BridgeMessage[] = [];
		const decoder = new LineDecoder();
		const next = async (): Promise<BridgeMessage> => {
			while (!queue.length) {
				const { value, done } = await iterator.next();
				if (done) throw new Error("bridge closed");
				queue.push(...(decoder.push(String(value)) as BridgeMessage[]));
			}
			return queue.shift()!;
		};
		const hello = await next();
		assert.equal(hello.type, "hello");
		const opened = await next();
		assert.equal(opened.type, "snapshot");
		const target = (opened as Extract<BridgeMessage, { type: "snapshot" }>).state;
		// Frames that are not the one being awaited stay available for the next wait.
		const seen: BridgeMessage[] = [];
		async function take(match: (message: BridgeMessage) => boolean): Promise<BridgeMessage> {
			for (let index = 0; index < seen.length; index++) if (match(seen[index])) return seen.splice(index, 1)[0];
			for (;;) {
				const message = await next();
				if (match(message)) return message;
				seen.push(message);
			}
		}
		return {
			target,
			send: (command: object, id = 1) => socket.write(JSON.stringify({ type: "command", id, target, command }) + "\n"),
			close: () => socket.destroy(),
			next,
			ack: async (id?: number) => take((message) => message.type === "ack" && (id === undefined || message.id === id)) as Promise<Extract<BridgeMessage, { type: "ack" }>>,
			/** The approvals carried by the next patch that changes them. */
			approvals: async () => {
				const message = await take((frame) => frame.type === "patch" && "approvals" in frame.changes);
				return (message as Extract<BridgeMessage, { type: "patch" }>).changes.approvals ?? undefined;
			},
			/** The questions carried by the next patch that changes them. */
			questions: async () => {
				const message = await take((frame) => frame.type === "patch" && "questions" in frame.changes);
				return (message as Extract<BridgeMessage, { type: "patch" }>).changes.questions ?? undefined;
			},
		};
	}
	return { commands, sent, bus, command, query, handlers, snapshot, stream, root, session, ctx, calls, setIdle: (value: boolean) => { idle = value; }, publish: (data: unknown) => bus.get("roadmap:changed")!(data) };
}

test("swarm control reaches the owning Harness and returns its typed receipt", async (t) => {
	const { bus, command } = startBridge(t);
	const commandId = randomUUID();
	const seen: unknown[] = [];
	bus.set(SWARM_CONTROL_EVENT, (data: any) => {
		seen.push(data.request);
		data.respond({ ok: true, receipt: { schemaVersion: 1, commandId, operation: "pause", runId: "swarm_a", accepted: true, state: "paused", seq: 43, digest: "sha256:a", ownerEpoch: 2, at: "2026-10-22T12:01:00.000Z" } });
	});
	const ack = await command({ kind: "swarm", commandId, operation: "pause", runId: "swarm_a", expectedSeq: 42, expectedState: "running", confirmation: "swarm_a" });
	assert.equal(ack.ok, true);
	assert.equal(ack.receipt?.commandId, commandId);
	assert.equal(ack.receipt?.state, "paused");
	assert.deepEqual(seen, [{ commandId, operation: "pause", runId: "swarm_a", expectedSeq: 42, expectedState: "running", confirmation: "swarm_a", recipient: undefined, text: undefined }]);
	bus.delete(SWARM_CONTROL_EVENT);
	const missing = await command({ kind: "swarm", commandId: randomUUID(), operation: "cancel", runId: "swarm_a", expectedSeq: 42, confirmation: "swarm_a" });
	assert.equal(missing.ok, false);
	assert.match(missing.error!, /swarm control unavailable/);
});

test("a scoped session reports the models it could still switch to", async (t) => {
	const opus = { provider: "anthropic", id: "claude-opus" };
	const sol = { provider: "openai-codex", id: "gpt-6.1-sol" };
	const state = await startBridge(t, [], { scoped: [{ model: opus }], available: [opus, sol] }).snapshot();
	assert.deepEqual(state.models, ["anthropic/claude-opus"], "the session's scope stays the offered list");
	assert.deepEqual(state.allModels, ["anthropic/claude-opus", "openai-codex/gpt-6.1-sol"], "the rest of the catalogue is still reachable");
});

test("an unscoped session offers every model and reports no separate catalogue", async (t) => {
	const opus = { provider: "anthropic", id: "claude-opus" };
	const sol = { provider: "openai-codex", id: "gpt-6.1-sol" };
	const state = await startBridge(t, [], { available: [opus, sol] }).snapshot();
	assert.deepEqual(state.models, ["anthropic/claude-opus", "openai-codex/gpt-6.1-sol"]);
	assert.equal(state.allModels, undefined, "no scope means no second list");
});

test("suggest requests the existing publisher, propagates rejection, and never submits a prompt", async (t) => {
	const { command, bus, sent, snapshot, ctx } = startBridge(t);
	const missing = await command({ kind: "suggest" });
	assert.equal(missing.ok, false);
	assert.match(missing.error!, /prompt-suggestions.*update/i);
	let requests = 0;
	const directions: unknown[] = [];
	bus.set("prompt-suggestion:request", (data) => {
		requests++;
		directions.push((data as { direction?: unknown }).direction);
		bus.get("prompt-suggestion:changed")!("Inspect the next task");
		(data as { respond: (error: string | null) => void }).respond(null);
	});
	assert.equal((await command({ kind: "suggest" })).ok, true);
	assert.equal((await snapshot()).suggestion, "Inspect the next task");
	assert.deepEqual(sent, []);
	assert.equal(requests, 1);
	assert.deepEqual(directions, [undefined], "a plain request carries no direction");
	assert.equal((await command({ kind: "suggest", direction: "  focus on the failing tests  " })).ok, true);
	assert.deepEqual(directions, [undefined, "focus on the failing tests"], "the publisher receives the trimmed direction");
	assert.equal((await command({ kind: "suggest", direction: "   " })).ok, true);
	assert.equal(directions.at(-1), undefined, "a blank direction is no direction");
	const tooLong = await command({ kind: "suggest", direction: "x".repeat(MAX_SUGGESTION_DIRECTION + 1) });
	assert.equal(tooLong.ok, false);
	assert.match(tooLong.error!, /at most 2000/);
	const notText = await command({ kind: "suggest", direction: 42 });
	assert.equal(notText.ok, false);
	assert.match(notText.error!, /text/);
	assert.equal(requests, 3, "invalid directions never reach the publisher");
	bus.set("prompt-suggestion:request", (data) => (data as { respond: (error: string | null) => void }).respond("Keep the desktop draft"));
	assert.equal((await command({ kind: "suggest" })).error, "Keep the desktop draft");
	t.mock.method(ctx, "isIdle", () => false);
	assert.match((await command({ kind: "suggest" })).error!, /idle/);
	assert.deepEqual(sent, []);
});

test("the suggestion model is read from and saved through the existing publisher, even while the session works", async (t) => {
	const { command, query, bus, sent, ctx } = startBridge(t);
	const unavailable = "prompt suggestion model unavailable; update GatPi-Harness and reload this session";
	assert.deepEqual(await query({ kind: "suggestionModel" }), { type: "result", id: 1, ok: false, error: unavailable });
	assert.equal((await command({ kind: "suggestionModel", provider: "anthropic", id: "claude-haiku" })).error, unavailable);
	let model: string | null = null;
	const requests: unknown[] = [];
	bus.set("prompt-suggestion:model", (data) => {
		const request = data as { set?: string; respond: (reply: PromptSuggestionModelReply) => void };
		requests.push(request.set);
		if (request.set === "anthropic/missing") return request.respond({ ok: false, error: "Model not found: anthropic/missing" });
		if (request.set !== undefined) model = request.set;
		request.respond({ ok: true, model });
	});
	assert.deepEqual(await query({ kind: "suggestionModel" }), { type: "result", id: 1, ok: true, value: { model: null } });
	t.mock.method(ctx, "isIdle", () => false);
	assert.deepEqual(await command({ kind: "suggestionModel", provider: "anthropic", id: "claude-haiku" }), { type: "ack", id: 1, ok: true });
	assert.deepEqual(await query({ kind: "suggestionModel" }), { type: "result", id: 1, ok: true, value: { model: "anthropic/claude-haiku" } });
	assert.equal((await command({ kind: "suggestionModel", provider: "anthropic", id: "missing" })).error, "Model not found: anthropic/missing");
	assert.deepEqual(requests, [undefined, "anthropic/claude-haiku", undefined, "anthropic/missing"], "a question saves nothing");
	assert.deepEqual(sent, [], "choosing the model sends no prompt");
});

test("reload is acknowledged as a typed command and dispatches the command-context reload, never an agent prompt", async (t) => {
	const { commands, sent, snapshot, ctx } = startBridge(t);
	const target = await snapshot();
	const socket = connect(socketPath(process.pid));
	socket.setEncoding("utf8");
	const decoder = new LineDecoder();
	t.after(() => socket.destroy());
	socket.write(JSON.stringify({ type: "command", id: 1, target, command: { kind: "reload" } }) + "\n");
	for await (const chunk of socket.iterator({ destroyOnReturn: false })) {
		const ack = (decoder.push(String(chunk)) as BridgeMessage[]).find((m) => m.type === "ack");
		if (ack?.type === "ack") { assert.equal(ack.ok, true); break; }
	}
	await new Promise<void>((resolve) => setImmediate(resolve));
	assert.deepEqual(sent, [{ text: "/pi-dash-reload", options: { deliverAs: "followUp", expandPromptTemplates: true } }]);
	let reloaded = false;
	await commands.get("pi-dash-reload")!.handler("", { ...ctx, reload: async () => { reloaded = true; } } as ExtensionCommandContext);
	assert.equal(reloaded, true);
	await assert.rejects(commands.get("pi-dash-reload")!.handler("", { ...ctx, isIdle: () => false } as ExtensionCommandContext), /idle/);
});

test("new session is acknowledged as a typed command and dispatches the command-context newSession, never an agent prompt", async (t) => {
	const { commands, sent, snapshot, ctx, command } = startBridge(t);
	const target = await snapshot();
	const socket = connect(socketPath(process.pid));
	socket.setEncoding("utf8");
	const decoder = new LineDecoder();
	t.after(() => socket.destroy());
	socket.write(JSON.stringify({ type: "command", id: 1, target, command: { kind: "new" } }) + "\n");
	for await (const chunk of socket.iterator({ destroyOnReturn: false })) {
		const ack = (decoder.push(String(chunk)) as BridgeMessage[]).find((m) => m.type === "ack");
		if (ack?.type === "ack") { assert.equal(ack.ok, true); break; }
	}
	await new Promise<void>((resolve) => setImmediate(resolve));
	assert.deepEqual(sent, [{ text: "/pi-dash-new", options: { deliverAs: "followUp", expandPromptTemplates: true } }]);
	let created = false;
	await commands.get("pi-dash-new")!.handler("", { ...ctx, newSession: async () => { created = true; return { cancelled: false }; } } as ExtensionCommandContext);
	assert.equal(created, true);
	await assert.rejects(commands.get("pi-dash-new")!.handler("", { ...ctx, isIdle: () => false } as ExtensionCommandContext), /idle/);
	t.mock.method(ctx, "isIdle", () => false);
	assert.match((await command({ kind: "new" })).error!, /idle/);
	assert.deepEqual(sent, [{ text: "/pi-dash-new", options: { deliverAs: "followUp", expandPromptTemplates: true } }], "a refused new session never dispatches");
});

test("startup consent cannot be inherited or used for another directory, a noninteractive run or a later request", (t) => {
	const previous = process.env.PI_DASH_TRUST_FOLDER;
	t.after(() => {
		if (previous === undefined) delete process.env.PI_DASH_TRUST_FOLDER;
		else process.env.PI_DASH_TRUST_FOLDER = previous;
	});
	const cwd = process.cwd();
	const other = join(cwd, "another");
	const load = (folder: string) => {
		process.env.PI_DASH_TRUST_FOLDER = folder;
		const handlers = new Map<string, Handler>();
		piDashBridge({
			on: (name: string, handler: Handler) => handlers.set(name, handler),
			registerCommand() {}, events: { on() {}, emit() {} },
		} as unknown as ExtensionAPI);
		assert.equal(process.env.PI_DASH_TRUST_FOLDER, undefined);
		return handlers.get("project_trust");
	};
	assert.equal(load(other), undefined, "the pi process started in a different directory");
	const ui = { cwd, mode: "tui", hasUI: true } as ExtensionContext;
	const decide = load(cwd)!;
	assert.deepEqual(decide({ cwd: other }, ui), { trusted: "undecided" });
	assert.deepEqual(decide({ cwd }, ui), { trusted: "undecided" }, "the first request consumed the choice");
	assert.deepEqual(load(cwd)!({ cwd }, { ...ui, mode: "rpc", hasUI: false }), { trusted: "undecided" });
});

test("a second pi-dash install loaded into the same session registers nothing, so the bridge's commands keep their names", (t) => {
	const { bus, commands, handlers } = startBridge(t);
	// The same session's event bus, as pi gives it to every extension it loads: the bridge already there answers on it.
	const second = { commands: [] as string[], handlers: [] as string[], subscriptions: [] as string[] };
	piDashBridge({
		registerCommand: (name: string) => second.commands.push(name),
		on: (name: string) => second.handlers.push(name),
		events: { on: (name: string) => second.subscriptions.push(name), emit: (name: string, data: unknown) => bus.get(name)?.(data) },
	} as unknown as ExtensionAPI);
	assert.deepEqual(second, { commands: [], handlers: [], subscriptions: [] }, "no commands, and no session_start to open a second socket on");
	// pi renames a command two extensions register (`pi-dash-new:1`, `pi-dash-new:2`); the bridge dispatches these by name.
	assert.deepEqual([...commands.keys()].sort(), ["pi-dash-new", "pi-dash-reload", "pi-dash-tree"]);
	assert.ok(handlers.has("session_start"), "the first bridge is the session's");
});

test("bridge tracks file/name, retains reload recovery until replacement, and clears intentional session exits", async (t) => {
	const { handlers, snapshot, root, session, ctx } = startBridge(t);
	const journal = new RecoveryJournal(root, () => undefined); // inspect the records as if the owner died
	assert.deepEqual(journal.list(), [], "an ephemeral session is not recoverable");
	for (const reason of ["reload", "new", "resume", "fork", "quit"]) {
		session.file = join(root, `${reason}.jsonl`);
		handlers.get("message_end")!({ message: { role: "user", content: "first prompt" } });
		handlers.get("session_info_changed")!({ name: `work-${reason}` });
		const state = await snapshot();
		assert.equal(state.sessionFile, session.file);
		assert.equal(journal.list()[0].name, `work-${reason}`);
		assert.equal(journal.list()[0].sessionId, session.id);
		handlers.get("session_shutdown")!({ reason });
		if (reason === "reload") {
			assert.equal(journal.list()[0]?.instanceId, state.instanceId, "a crash before replacement startup must remain recoverable");
			assert.deepEqual(new RecoveryJournal(root).list(), [], "reload of a living process is not an interruption");
		} else assert.deepEqual(journal.list(), []);
		if (reason !== "quit") {
			if (reason !== "reload") session.id = `after-${reason}`;
			handlers.get("session_start")!({}, ctx);
			assert.equal(journal.list().length, 1);
			assert.notEqual(journal.list()[0].instanceId, state.instanceId, "replacement retires the reload marker");
		}
	}
});

for (const mode of ["tui", "print"]) {
	test(`bridge logs the usage of a ${mode} session only while pi keeps no file for it`, (t) => {
		const { handlers, session, ctx, root } = startBridge(t);
		handlers.get("session_shutdown")!({ reason: "new" });
		const usage = { input: 3, output: 4, cacheRead: 0, cacheWrite: 0, cost: { total: 0.1 } };
		const reply = { role: "assistant", provider: "openai", model: "gpt-6.3-astra", content: [{ type: "text", text: "private" }], usage };
		const dir = join(root, "pi-dash", "no-session");
		session.file = join(root, "saved.jsonl");
		handlers.get("session_start")!({}, { ...ctx, mode } as ExtensionContext);
		handlers.get("message_end")!({ message: reply });
		assert.equal(existsSync(dir), false, "a saved session's usage is in its own file");
		handlers.get("session_shutdown")!({ reason: "new" });

		session.file = undefined;
		handlers.get("session_start")!({}, { ...ctx, mode } as ExtensionContext);
		handlers.get("message_end")!({ message: { role: "user", content: "private prompt" } });
		handlers.get("message_end")!({ message: reply });
		const [name, ...others] = readdirSync(dir);
		assert.deepEqual(others, []);
		const text = readFileSync(join(dir, name), "utf8");
		assert.deepEqual(text.trimEnd().split("\n").map((line) => JSON.parse(line).type), ["session", "session_info", "message"]);
		assert.deepEqual(JSON.parse(text.trimEnd().split("\n")[2]).message, { role: "assistant", provider: "openai", model: "gpt-6.3-astra", usage });
		assert.doesNotMatch(text, /private/);
	});
}

test("bridge carries nested roadmap viewer snapshots and clears them without invoking the model", async (t) => {
	const { publish, snapshot, handlers, ctx } = startBridge(t);
	const plan = roadmapFixture();
	publish(plan);
	assert.deepEqual((await snapshot()).plan, plan);
	handlers.get("session_shutdown")!({ reason: "reload" });
	publish(plan); // Publishers can run before the replacement bridge's session_start.
	handlers.get("session_start")!({}, ctx);
	assert.deepEqual((await snapshot()).plan?.viewer, plan.viewer);
	publish(null);
	assert.equal((await snapshot()).plan, undefined);
});

test("bridge carries bounded swarm snapshots, ignores malformed frames and clears on null", async (t) => {
	const { bus, snapshot } = startBridge(t);
	assert.equal((await snapshot()).swarm, undefined, "an absent publisher is not an empty successful swarm");
	bus.get("swarm:service")!(swarmServiceFixture());
	bus.get("swarm:changed")!(swarmFixture({ service: undefined }));
	const carried = (await snapshot()).swarm;
	assert.equal(carried?.service?.service, "swarm");
	assert.equal(carried?.runs.length, 1);
	assert.equal(carried?.runs[0].posts[0].bodyOmitted, true, "the projection is body-free");
	assert.deepEqual(carried?.runs[0].unverified, [], "a publisher that reports no unverified artifacts carries an empty list");
	const malformedUnverified: unknown[] = [{ taskId: "task_plan", reason: "missing-artifact" }, { taskId: "task_execute" }, "junk", { reason: "no-task" }];
	bus.get("swarm:changed")!(swarmFixture({ service: undefined, runs: [{ ...swarmRunFixture(), unverified: malformedUnverified as unknown as SwarmUnverifiedView[] }] }));
	const boundedUnverified = (await snapshot()).swarm?.runs[0].unverified;
	assert.deepEqual(boundedUnverified, [{ taskId: "task_plan", reason: "missing-artifact" }], "only well-formed unverified rows cross the bridge");
	assert.equal(carried?.runs[0].blockedReason, null, "a run that is not blocked carries no block reason");
	assert.deepEqual(carried?.runs[0].attempts.map((attempt) => attempt.inputArtifactIds), [undefined, ["artifact_plan"]], "each attempt carries the prerequisite evidence it received");
	const flooded = swarmRunFixture().attempts.map((attempt) => ({ ...attempt, inputArtifactIds: Array.from({ length: 40 }, (_, index) => `artifact_${index}_${"x".repeat(200)}`) }));
	bus.get("swarm:changed")!(swarmFixture({ service: undefined, runs: [{ ...swarmRunFixture(), attempts: flooded }] }));
	const floodedInputs = (await snapshot()).swarm?.runs[0].attempts[1].inputArtifactIds;
	assert.equal(floodedInputs?.length, 16, "attempt inputs are bounded in count at the bridge");
	assert.ok(floodedInputs?.every((id) => id.length === 80), "attempt inputs are bounded in length at the bridge");
	const malformedInputs = swarmRunFixture().attempts.map((attempt) => ({ ...attempt, inputArtifactIds: ["artifact_plan", 7] as unknown as string[] }));
	bus.get("swarm:changed")!(swarmFixture({ service: undefined, runs: [{ ...swarmRunFixture(), attempts: malformedInputs }] }));
	assert.equal((await snapshot()).swarm?.runs[0].attempts[1].inputArtifactIds, undefined, "malformed inputs are dropped to not reported, never to an empty list");
	bus.get("swarm:changed")!(swarmFixture({ service: undefined, runs: [{ ...swarmRunFixture(), state: "blocked", blockedReason: `recovery-pump-failed:${"E".repeat(400)}` }] }));
	assert.equal((await snapshot()).swarm?.runs[0].blockedReason?.length, 120, "the block reason is bounded at the bridge");
	bus.get("swarm:changed")!(swarmFixture({ service: undefined, runs: [{ ...swarmRunFixture(), blockedReason: 7 as unknown as string }] }));
	assert.equal((await snapshot()).swarm?.runs[0].blockedReason, null, "a malformed block reason is dropped");
	assert.equal(carried?.runs[0].candidate, undefined, "a publisher that reports no candidate carries none");
	const digest = "c".repeat(64);
	const reported = { digest, changedPathCount: 3, verified: true, invalidated: false, patchFile: "/private/changes.patch" } as unknown as SwarmCandidateView;
	bus.get("swarm:changed")!(swarmFixture({ service: undefined, runs: [{ ...swarmRunFixture(), mutation: "isolated", candidate: reported, applied: false }] }));
	const editing = (await snapshot()).swarm?.runs[0];
	assert.deepEqual(editing?.candidate, { digest, changedPathCount: 3, verified: true, invalidated: false }, "a well-formed candidate crosses the bridge with only its view fields");
	assert.equal(editing?.applied, false, "an editing run reports whether its candidate was applied");
	bus.get("swarm:changed")!(swarmFixture({ service: undefined, runs: [{ ...swarmRunFixture(), mutation: "isolated", candidate: { ...reported, digest: "sha256:short" }, applied: "yes" as unknown as boolean }] }));
	const malformedCandidate = (await snapshot()).swarm?.runs[0];
	assert.equal(malformedCandidate?.candidate, undefined, "a candidate digest that names no Harness candidate is dropped to not reported");
	assert.equal(malformedCandidate?.applied, undefined, "a malformed apply state is dropped to not reported");
	bus.get("swarm:changed")!(swarmFixture({ service: undefined, runs: [{ ...swarmRunFixture(), mutation: "isolated", candidate: null, applied: false }] }));
	assert.equal((await snapshot()).swarm?.runs[0].candidate, null, "an editing run without a candidate yet reports null");
	bus.get("swarm:changed")!({ schemaVersion: 1, runs: [{ runId: "bad" }] });
	assert.equal((await snapshot()).swarm?.runs.length, 1, "a malformed frame cannot erase the last known projection");
	bus.get("swarm:changed")!(null);
	assert.equal((await snapshot()).swarm, undefined, "a null publisher clears the projection");
});

test("bridge counts tool progress and raw provider events as activity", async (t) => {
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const { handlers, snapshot } = startBridge(t);

	handlers.get("agent_start")!({});
	handlers.get("tool_execution_start")!({ toolCallId: "call", toolName: "bash", args: { command: "long job" } });
	now += 200_000;
	handlers.get("tool_execution_update")!({ toolCallId: "call", partialResult: { content: [{ type: "text", text: "progress" }] } });
	assert.equal((await snapshot()).lastEventAt, now, "tool progress must refresh activity even with no local CPU");

	now += 200_000;
	handlers.get("provider_stream_event")?.({ provider: "test", api: "test", model: "test", data: { type: "reasoning" } });
	assert.equal((await snapshot()).lastEventAt, now, "raw provider progress may arrive without normalized message deltas");
	const lastEventAt = now;
	now += 1000;
	handlers.get("provider_stream_event")?.({ data: {} });
	assert.equal((await snapshot()).lastEventAt, lastEventAt, "stream heartbeats remain coalesced");
});

test("the prompts to recall are the transcript's, each once where it was last sent: the newest that fit, whole", async (t) => {
	const prompt = (text: string) => ({ type: "message", timestamp: new Date(0).toISOString(), message: { role: "user", content: [{ type: "text", text }] } });
	const short = Array.from({ length: MAX_PROMPTS }, (_, index) => `p${index}`);
	const [a, b] = ["a".repeat(60_000), "b".repeat(50_000)];
	const { handlers, snapshot } = startBridge(t, [...short, a, "first", "  \n", "second\nline ", b, "first"].map(prompt));
	assert.deepEqual((await snapshot()).prompts, [...short.slice(3), "second\nline", b, "first"], "a prompt that no longer fits is skipped, not cut");
	handlers.get("message_end")!({ message: { role: "user", content: "second\nline" } });
	assert.deepEqual((await snapshot()).prompts, [...short.slice(3), b, "first", "second\nline"], "a prompt sent again moves to the end");
});

test("tool runs carry the call's arguments and bounded output, live and from the transcript", async (t) => {
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const { handlers, snapshot } = startBridge(t);

	handlers.get("agent_start")!({});
	handlers.get("tool_execution_start")!({ toolCallId: "call", toolName: "bash", args: { command: "npm test", cwd: "/project" } });
	const running = (await snapshot()).tools.at(-1)!;
	assert.equal(running.arguments, JSON.stringify({ command: "npm test", cwd: "/project" }));
	assert.equal(running.result, undefined, "a running tool has no result yet");
	assert.equal(running.endedAt, undefined);

	now += 1500;
	handlers.get("tool_execution_end")!({ toolCallId: "call", toolName: "bash", result: { content: [{ type: "text", text: "  all green\n" }] }, isError: false });
	const ended = (await snapshot()).tools.at(-1)!;
	assert.equal(ended.result, "all green", "the tool's text output is kept for detail, trimmed");
	assert.equal(ended.isError, false);
	assert.equal(ended.endedAt, now);
});

test("tool runs restored from a transcript keep arguments and output", async (t) => {
	const at = new Date(0).toISOString();
	const entries = [
		{ type: "message", timestamp: at, message: { role: "assistant", usage: emptyUsage(), content: [{ type: "toolCall", id: "call", name: "read", arguments: { path: "README.md" } }] } },
		{ type: "message", timestamp: at, message: { role: "toolResult", toolCallId: "call", isError: false, content: [{ type: "text", text: "hello" }] } },
	];
	const { snapshot } = startBridge(t, entries);
	const run = (await snapshot()).tools.at(-1)!;
	assert.equal(run.arguments, '{"path":"README.md"}');
	assert.equal(run.result, "hello");
});

test("a provider-executed turn shows its tool runs and occupancy while it streams", async (t) => {
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const { handlers, snapshot, ctx } = startBridge(t);
	// An ACP server runs the model and its tools inside one message, and reports the occupancy of its
	// own loop in `usage.contextTokens`; pi's own prompt and tools never reach it.
	const window = 1_048_576;
	(ctx as { model?: unknown }).model = { provider: "google-antigravity-acp", id: "gemini-3-pro", contextWindow: window };
	const usage = { input: 300_000, output: 4_000, cacheRead: 27_000, cacheWrite: 0, contextTokens: 67_000, cost: { total: 0.4 } };
	const call = (result?: string) => ({ type: "toolCall", id: "call-1", name: "acp_execute", arguments: { CommandLine: "npm test" }, providerExecuted: true, ...(result === undefined ? {} : { providerResult: { content: result, isError: false } }) });
	const message = (content: unknown[]) => ({ role: "assistant", api: "acp", provider: "google-antigravity-acp", model: "gemini-3-pro", usage, content, stopReason: "toolUse", timestamp: now });
	const update = (partial: ReturnType<typeof message>, stream: object) => handlers.get("message_update")!({ message: partial, assistantMessageEvent: stream });

	handlers.get("agent_start")!({});
	const partial = message([{ type: "thinking", thinking: "planning" }]);
	update(partial, { type: "thinking_start", contentIndex: 0, partial });
	assert.equal((await snapshot()).activity?.kind, "thinking");

	// The server starts its call inside the stream: it is a run already, open and without output.
	partial.content.push(call());
	update(partial, { type: "toolcall_start", contentIndex: 1, partial });
	let state = await snapshot();
	const running = state.tools.find((run) => run.id === "call-1")!;
	assert.equal(running.name, "acp_execute");
	assert.equal(running.detail, "npm test");
	assert.equal(running.endedAt, undefined, "the run stays open while the server runs it");
	assert.equal(state.activity?.tool, "acp_execute");
	assert.equal(state.tools.filter((run) => run.id === "call-1").length, 1, "the streaming call is one row");

	// The occupancy the server reported sizes the context now, not after the turn.
	assert.equal(state.context?.tokens, 67_000, "the provider's own occupancy, not the billing sum");
	assert.equal(state.context?.window, window);
	assert.equal(state.context?.breakdown?.providerOwned, true);
	assert.equal(state.context?.breakdown?.parts.system, 0, "pi's prompt is not in the provider's request");
	assert.equal(state.usage.direct.tokens, 331_000, "the in-flight usage grows with the stream");

	// The server's output arrives with the call's end.
	partial.content[1] = call("  all green\n");
	update(partial, { type: "toolcall_end", contentIndex: 1, partial });
	state = await snapshot();
	assert.equal(state.tools.find((run) => run.id === "call-1")?.result, "all green");

	// Pi settles the call after the message: that settles the row instead of adding a second one.
	now += 1200;
	handlers.get("tool_execution_start")!({ toolCallId: "call-1", toolName: "acp_execute", args: { CommandLine: "npm test" } });
	state = await snapshot();
	assert.equal(state.tools.filter((run) => run.id === "call-1").length, 1);
	handlers.get("tool_execution_end")!({ toolCallId: "call-1", toolName: "acp_execute", result: { content: [{ type: "text", text: "all green" }] }, isError: false });
	state = await snapshot();
	assert.equal(state.tools.find((run) => run.id === "call-1")?.endedAt, now);
});

test("provider-executed calls are shown and do not hide the model's reply", async (t) => {
	const at = new Date(0).toISOString();
	const assistant = {
		role: "assistant",
		usage: emptyUsage(),
		content: [
			{ type: "toolCall", id: "call-1", name: "acp_execute", arguments: { CommandLine: "npm test" }, providerExecuted: true, providerResult: { content: "all green", isError: false } },
			{ type: "text", text: "Tests pass." },
		],
	};
	const entries = [
		{ type: "message", timestamp: at, message: { role: "user", content: [{ type: "text", text: "Run the tests" }] } },
		{ type: "message", timestamp: at, message: assistant },
		{ type: "message", timestamp: at, message: { role: "toolResult", toolCallId: "call-1", isError: false, content: [{ type: "text", text: "all green" }] } },
	];
	const { handlers, snapshot } = startBridge(t, entries);
	const state = await snapshot();
	const run = state.tools.at(-1)!;
	assert.equal(run.name, "acp_execute", "an ACP server's call is a tool run like any other");
	assert.equal(run.detail, "npm test");
	assert.equal(run.arguments, '{"CommandLine":"npm test"}');
	assert.equal(run.result, "all green");
	assert.equal(run.isError, false);
	assert.notEqual(run.endedAt, undefined);
	assert.equal(state.lastSaid, "Tests pass.", "the answer travels in the same message as the server's tool calls");

	handlers.get("message_end")!({ message: assistant });
	assert.equal((await snapshot()).lastSaid, "Tests pass.", "the live path keeps the answer too");
});

test("a Pi tool call still suppresses its narration text", async (t) => {
	const at = new Date(0).toISOString();
	const entries = [
		{
			type: "message",
			timestamp: at,
			message: {
				role: "assistant",
				usage: emptyUsage(),
				content: [
					{ type: "text", text: "Running the tests now." },
					{ type: "toolCall", id: "call", name: "bash", arguments: { command: "npm test" } },
				],
			},
		},
	];
	const { snapshot } = startBridge(t, entries);
	const state = await snapshot();
	assert.equal(state.lastSaid, undefined, "text that only narrates Pi's own tool calls is not the reply");
	assert.equal(state.tools.at(-1)?.name, "bash");
});

test("the snapshot publishes the built-ins pi-dash can run, then Pi's resources, without its own commands", async (t) => {
	const { snapshot } = startBridge(t);
	const commands = (await snapshot()).slashCommands;
	assert.deepEqual(commands.slice(0, 3), [
		{ name: "model", description: "Switch the session's model", argumentHint: "<provider/modelId>", source: "builtin" },
		{ name: "thinking", description: "Set the thinking level", argumentHint: "<level>", source: "builtin" },
		{ name: "compact", description: "Summarize the conversation so far", argumentHint: "[instructions]", source: "builtin" },
	]);
	assert.deepEqual(commands.slice(-2), [
		{ name: "review", description: "Review the diff", source: "prompt" },
		{ name: "skill:commit", description: "Commit work", source: "skill" },
	]);
	assert.ok(commands.every((command) => !command.name.startsWith("pi-dash-")), "the bridge's own commands are not offered");
});

test("skills, prompt templates and extension commands run through Pi's own expansion", async (t) => {
	const { command, sent, setIdle } = startBridge(t);
	assert.equal((await command({ kind: "prompt", text: "/skill:commit now" })).ok, true);
	assert.deepEqual(sent.at(-1), { text: "/skill:commit now", options: { expandPromptTemplates: true } });
	assert.equal((await command({ kind: "prompt", text: "/review API compatibility" })).ok, true);
	assert.deepEqual(sent.at(-1), { text: "/review API compatibility", options: { expandPromptTemplates: true } });
	setIdle(false);
	assert.equal((await command({ kind: "prompt", text: "/skill:commit", deliverAs: "followUp" })).ok, true);
	assert.deepEqual(sent.at(-1), { text: "/skill:commit", options: { deliverAs: "followUp", expandPromptTemplates: true } }, "a skill queues as the chosen delivery while the agent works");
	assert.equal(sent.length, 3);
});

test("a prompt the operator sends is announced before it is submitted; the bridge's own commands are not", async (t) => {
	const { command, sent, bus } = startBridge(t);
	const order: string[] = [];
	bus.set("operator-prompt:submitted", (data) => order.push(`announced ${(data as { text: string }).text}`));
	const submitted = () => order.push(...sent.splice(0).map((message) => `sent ${message.text}`));
	assert.equal((await command({ kind: "prompt", text: "  Continue with M6  " })).ok, true);
	submitted();
	assert.equal((await command({ kind: "prompt", text: "/review API compatibility" })).ok, true);
	submitted();
	assert.deepEqual(order, ["announced Continue with M6", "sent Continue with M6", "announced /review API compatibility", "sent /review API compatibility"], "the text announced is the text submitted");

	order.length = 0;
	assert.equal((await command({ kind: "prompt", text: "/roadmap" })).ok, true);
	submitted();
	assert.deepEqual(order, ["sent /roadmap"], "Pi runs an extension command itself, so no prompt follows to match an announcement");

	order.length = 0;
	assert.equal((await command({ kind: "prompt", text: "/thinking high" })).ok, true);
	assert.equal((await command({ kind: "reload" })).ok, true);
	await new Promise<void>((resolve) => setImmediate(resolve));
	submitted();
	assert.deepEqual(order, ["sent /pi-dash-reload"], "what pi-dash runs itself is not an operator prompt");
});

test("built-ins with a remote equivalent execute without a prompt", async (t) => {
	const { command, sent, calls } = startBridge(t);
	assert.equal((await command({ kind: "prompt", text: "/thinking high" })).ok, true);
	assert.deepEqual(calls.thinking, ["high"]);
	assert.equal((await command({ kind: "prompt", text: "/model anthropic/claude-sonnet" })).ok, true);
	assert.deepEqual(calls.models, [{ provider: "anthropic", id: "claude-sonnet" }]);
	assert.equal((await command({ kind: "prompt", text: "/name Release" })).ok, true);
	assert.deepEqual(calls.names, ["Release"]);
	assert.equal((await command({ kind: "prompt", text: "/compact keep the decisions" })).ok, true);
	assert.deepEqual(calls.compacted, ["keep the decisions"]);
	assert.equal((await command({ kind: "prompt", text: "/quit" })).ok, true);
	assert.equal(calls.shutdown, 1);
	assert.deepEqual(sent, [], "a built-in is never sent to the model as literal text");
});

test("invalid, desktop-only and internal slash commands fail with a reason", async (t) => {
	const { command, sent, setIdle } = startBridge(t);
	const thinking = await command({ kind: "prompt", text: "/thinking loudly" });
	assert.equal(thinking.ok, false);
	assert.match(thinking.error!, /one of off, minimal/);
	const model = await command({ kind: "prompt", text: "/model claude" });
	assert.equal(model.ok, false);
	assert.match(model.error!, /provider\/modelId/);
	const name = await command({ kind: "prompt", text: "/name" });
	assert.equal(name.ok, false);
	assert.match(name.error!, /session name is/);
	const desktop = await command({ kind: "prompt", text: "/settings" });
	assert.equal(desktop.ok, false);
	assert.match(desktop.error!, /needs desktop pi/);
	const unknown = await command({ kind: "prompt", text: "/frobnicate" });
	assert.equal(unknown.ok, false);
	assert.match(unknown.error!, /unknown slash command \/frobnicate/);
	const internal = await command({ kind: "prompt", text: "/pi-dash-reload" });
	assert.equal(internal.ok, false);
	assert.match(internal.error!, /unknown slash command/);
	setIdle(false);
	const compact = await command({ kind: "prompt", text: "/compact" });
	assert.equal(compact.ok, false);
	assert.match(compact.error!, /idle/);
	assert.deepEqual(sent, [], "nothing invalid reaches the model");
});

test("/new, /clear and /reload dispatch the bridge's idle-only commands after the acknowledgement", async (t) => {
	const { command, sent, setIdle } = startBridge(t);
	const deferred = () => new Promise((resolve) => setImmediate(resolve));
	assert.equal((await command({ kind: "prompt", text: "/new" })).ok, true);
	await deferred();
	assert.deepEqual(sent.at(-1), { text: "/pi-dash-new", options: { deliverAs: "followUp", expandPromptTemplates: true } });
	assert.equal((await command({ kind: "prompt", text: "/clear" })).ok, true);
	await deferred();
	assert.equal(sent.at(-1)!.text, "/pi-dash-new");
	assert.equal((await command({ kind: "prompt", text: "/reload" })).ok, true);
	await deferred();
	assert.deepEqual(sent.at(-1), { text: "/pi-dash-reload", options: { deliverAs: "followUp", expandPromptTemplates: true } });
	setIdle(false);
	assert.equal((await command({ kind: "prompt", text: "/reload" })).ok, false);
	assert.equal((await command({ kind: "prompt", text: "/new" })).ok, false);
	assert.equal(sent.length, 3);
});

test("approvals are published only when a client can answer, and the decision reaches the requester once", async (t) => {
	const { stream, bus } = startBridge(t);
	const client = await stream();
	const decisions: string[] = [];
	const ask = (id: string, timeoutMs = 60_000) => {
		const payload: ApprovalRequestData = { request: { id, title: "Policy approval required", detail: "bash: rm -rf build", timeoutMs }, respond: (decision) => decisions.push(decision) };
		bus.get("approval:request")!(payload);
		return payload;
	};

	assert.equal(ask("a1").handled, true);
	const pending = await client.approvals();
	assert.deepEqual(pending?.map((approval) => [approval.id, approval.title, approval.detail]), [["a1", "Policy approval required", "bash: rm -rf build"]]);
	client.send({ kind: "approval", id: "a1", decision: "accept" });
	assert.equal((await client.ack(1)).ok, true);
	assert.deepEqual(decisions, ["accept"]);
	assert.equal(await client.approvals(), undefined, "an answered approval leaves the pending list");

	// An id that is no longer pending, or a decision the wire does not define, is refused without inventing one.
	client.send({ kind: "approval", id: "a1", decision: "deny" }, 2);
	const stale = await client.ack(2);
	assert.equal(stale.ok, false);
	assert.match(stale.error!, /no longer pending/);
	ask("a2");
	await client.approvals();
	client.send({ kind: "approval", id: "a2", decision: "maybe" }, 3);
	const invalid = await client.ack(3);
	assert.equal(invalid.ok, false);
	assert.match(invalid.error!, /unknown decision/);
	client.send({ kind: "approval", id: "a2", decision: "deny" }, 4);
	assert.equal((await client.ack(4)).ok, true);
	assert.deepEqual(decisions, ["accept", "deny"]);
	assert.equal(await client.approvals(), undefined);
});

test("a requester that answered at the desktop withdraws its request before it expires", async (t) => {
	const { stream, bus } = startBridge(t);
	const client = await stream();
	const decisions: string[] = [];
	const payload: ApprovalRequestData = { request: { id: "desktop", title: "Policy approval required", timeoutMs: 60_000 }, respond: (decision) => decisions.push(decision) };
	bus.get("approval:request")!(payload);
	assert.equal(payload.handled, true);
	assert.equal((await client.approvals())?.length, 1);
	bus.get("approval:settle")!({ id: "desktop" });
	assert.equal(await client.approvals(), undefined, "the withdrawn request leaves the pending list");
	assert.deepEqual(decisions, [], "withdrawing is not a decision and must not answer the requester again");
	bus.get("approval:settle")!({ id: "desktop" });
	bus.get("approval:settle")!({});
});

test("an unanswered approval expires at the requester's deadline and leaves the session", async (t) => {
	const { stream, bus } = startBridge(t);
	const client = await stream();
	const decisions: string[] = [];
	bus.get("approval:request")!({
		request: { id: "short", title: "Allow tool call?", timeoutMs: 400 },
		respond: (decision: string) => decisions.push(decision),
	} satisfies ApprovalRequestData);
	assert.equal((await client.approvals())?.length, 1);
	assert.equal(await client.approvals(), undefined, "the bridge stops waiting at the requester's deadline");
	assert.deepEqual(decisions, ["timeout"]);
});

test("requests a bridge cannot deliver are left for the requester's own UI", async (t) => {
	const { stream, bus } = startBridge(t);
	const client = await stream();
	const emit = (request: ApprovalRequestData["request"], respond: (decision: string) => void = () => undefined) => {
		const payload: ApprovalRequestData = { request, respond };
		bus.get("approval:request")!(payload);
		return payload;
	};
	// No id, no title, an unusable deadline, an over-long id, and the bounded queue full.
	assert.equal(emit({ id: "", title: "x", timeoutMs: 1000 }).handled, undefined);
	assert.equal(emit({ id: "b1", title: "  ", timeoutMs: 1000 }).handled, undefined);
	assert.equal(emit({ id: "b2", title: "x", timeoutMs: 0 }).handled, undefined);
	assert.equal(emit({ id: "b3", title: "x", timeoutMs: 11 * 60_000 }).handled, undefined);
	assert.equal(emit({ id: "c".repeat(81), title: "x", timeoutMs: 1000 }).handled, undefined);
	for (let index = 0; index < 8; index++) assert.equal(emit({ id: `full-${index}`, title: "x", timeoutMs: 60_000 }).handled, true);
	assert.equal(emit({ id: "full-8", title: "x", timeoutMs: 60_000 }).handled, undefined, "a full queue falls back instead of dropping an approval");
	assert.equal(emit({ id: "full-0", title: "x", timeoutMs: 60_000 }).handled, undefined, "an id already pending is not taken twice");
	assert.equal((await client.approvals())?.length, 8);

	// With nobody connected there is no answer surface, so the requester must ask locally.
	client.close();
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.equal(emit({ id: "offline", title: "x", timeoutMs: 60_000 }).handled, undefined);
});

test("questions asked together are published oldest first, and each answer reaches its requester once", async (t) => {
	const { stream, bus } = startBridge(t);
	const client = await stream();
	const answers: [string, number | undefined][] = [];
	const ask = (id: string, options = ["1. npm", "2. pnpm"]) => {
		const payload: QuestionRequestData = { request: { id, text: "Which package manager?\nThe lockfile is [missing](file:///p).", options }, respond: (answer) => { answers.push([id, answer]); } };
		bus.get("question:request")!(payload);
		return payload;
	};

	assert.equal(ask("q1").handled, true);
	const first = await client.questions();
	assert.deepEqual(first?.map((question) => [question.id, question.text, question.options]), [["q1", "Which package manager?\nThe lockfile is [missing](file:///p).", ["1. npm", "2. pnpm"]]], "the wording keeps its lines");
	assert.equal(ask("q2", ["1. yes", "2. no"]).handled, true);
	assert.deepEqual((await client.questions())?.map((question) => question.id), ["q1", "q2"], "a batch is listed in the order it was asked");

	client.send({ kind: "question", id: "q2", option: 1 });
	assert.equal((await client.ack(1)).ok, true);
	assert.deepEqual(answers, [["q2", 1]]);
	assert.deepEqual((await client.questions())?.map((question) => question.id), ["q1"], "an answered question leaves the list");

	// An option the question does not offer, or a question no longer pending, is refused without answering.
	for (const [id, option] of [[2, 2], [3, -1], [4, 0.5], [5, "0"]] as const) {
		client.send({ kind: "question", id: "q1", option }, id);
		const refused = await client.ack(id);
		assert.equal(refused.ok, false);
		assert.match(refused.error!, /has no option/);
	}
	client.send({ kind: "question", id: "q2", option: 0 }, 6);
	assert.match((await client.ack(6)).error!, /no longer pending/);
	assert.deepEqual(answers, [["q2", 1]]);

	// null answers it in the next message instead: the requester declines it.
	client.send({ kind: "question", id: "q1", option: null }, 7);
	assert.equal((await client.ack(7)).ok, true);
	assert.deepEqual(answers, [["q2", 1], ["q1", undefined]]);
	assert.equal(await client.questions(), undefined, "no question is left pending");
});

test("a question is published with nobody connected, a requester that refuses an answer keeps it pending, and one that stopped waiting withdraws it", async (t) => {
	const { stream, snapshot, bus } = startBridge(t);
	let refuse = true;
	const answers: (number | undefined)[] = [];
	// Declared before the assertions below narrow `answers` to what they compare it with.
	const answered = (answer: number | undefined) => { answers.push(answer); };
	const payload: QuestionRequestData = {
		request: { id: "early", text: "Proceed?", options: ["1. yes", "2. no"] },
		respond: (answer) => {
			if (refuse) throw new Error("requester is busy");
			answered(answer);
		},
	};
	bus.get("question:request")!(payload);
	assert.equal(payload.handled, true, "the desktop dialog is open beside it, so the bridge takes it without a viewer");
	assert.deepEqual((await snapshot()).questions?.map((question) => question.id), ["early"], "a viewer that connects later sees it");

	const client = await stream();
	client.send({ kind: "question", id: "early", option: 0 });
	const failed = await client.ack(1);
	assert.equal(failed.ok, false);
	assert.match(failed.error!, /requester is busy/);
	assert.deepEqual((await snapshot()).questions?.map((question) => question.id), ["early"], "a failed answer can be tried again");
	refuse = false;
	client.send({ kind: "question", id: "early", option: 0 }, 2);
	assert.equal((await client.ack(2)).ok, true);
	assert.deepEqual(answers, [0]);
	assert.equal(await client.questions(), undefined);

	const desktop: QuestionRequestData = { request: { id: "desktop", text: "Proceed?", options: ["1. yes"] }, respond: answered };
	bus.get("question:request")!(desktop);
	assert.equal((await client.questions())?.length, 1);
	bus.get("question:settle")!({ id: "desktop" });
	assert.equal(await client.questions(), undefined, "the withdrawn question leaves the list");
	assert.deepEqual(answers, [0], "withdrawing is not an answer");
	bus.get("question:settle")!({ id: "desktop" });
	bus.get("question:settle")!({});
});

test("questions a bridge cannot publish are left to the requester's dialog", async (t) => {
	const { snapshot, bus } = startBridge(t);
	const emit = (request: unknown) => {
		const payload = { request, respond: () => undefined } as QuestionRequestData;
		bus.get("question:request")!(payload);
		return payload.handled;
	};
	// No id, an over-long id, no wording, no options, an option that is not text, and too many options.
	assert.equal(emit({ id: "", text: "x", options: ["a"] }), undefined);
	assert.equal(emit({ id: "q".repeat(81), text: "x", options: ["a"] }), undefined);
	assert.equal(emit({ id: "b1", text: "  ", options: ["a"] }), undefined);
	assert.equal(emit({ id: "b2", text: "x", options: [] }), undefined);
	assert.equal(emit({ id: "b3", text: "x", options: ["a", 2] }), undefined);
	assert.equal(emit({ id: "b4", text: "x", options: ["a", " "] }), undefined);
	assert.equal(emit({ id: "b5", text: "x", options: Array.from({ length: 21 }, (_, index) => `option ${index}`) }), undefined);
	// Long wording and options are bounded rather than refused.
	assert.equal(emit({ id: "long", text: `${"w".repeat(5000)}`, options: [`${"o".repeat(400)}\nsecond line`] }), true);
	const [long] = (await snapshot()).questions!;
	assert.equal(long.text.length, 4000);
	assert.equal(long.options[0].length, 300);
	assert(!long.options[0].includes("\n"), "an option is one line");
	for (let index = 1; index < 8; index++) assert.equal(emit({ id: `full-${index}`, text: "x", options: ["a"] }), true);
	assert.equal(emit({ id: "full-8", text: "x", options: ["a"] }), undefined, "a full list leaves the question to the dialog");
	assert.equal(emit({ id: "long", text: "x", options: ["a"] }), undefined, "an id already pending is not taken twice");
	assert.equal((await snapshot()).questions?.length, 8);
});

test("a session whose harness published its memory service takes memory changes in its own copy, and says so", async (t) => {
	const { snapshot, command, bus, handlers, ctx } = startBridge(t);
	assert.equal((await snapshot()).memoryWriter, undefined);
	const change = { kind: "put", entry: { id: "mem_semantic_1", type: "semantic", title: "Fact", content: "Kept." } };
	assert.deepEqual(await command({ kind: "memory", change }), { type: "ack", id: 1, ok: false, error: "memory changes unavailable; update GatPi-Harness and reload this session" }, "without the service the session's copy cannot be changed");

	// The harness publishes the way to change its copy: the bridge says so, and hands each change to it.
	const applied: unknown[] = [];
	let failure: Error | undefined;
	bus.get("cognitive-memory:service")!({ apply: async (received: unknown) => { if (failure) throw failure; applied.push(received); } });
	assert.equal((await snapshot()).memoryWriter, true);
	assert.deepEqual(await command({ kind: "memory", change }), { type: "ack", id: 1, ok: true });
	assert.deepEqual(await command({ kind: "memory", change: { kind: "remove", id: "mem_semantic_1" } }), { type: "ack", id: 1, ok: true });
	assert.deepEqual(applied, [change, { kind: "remove", id: "mem_semantic_1" }]);
	assert.deepEqual(await command({ kind: "memory", change: { kind: "forget-everything" } }), { type: "ack", id: 1, ok: false, error: "unknown memory change" });
	assert.deepEqual(await command({ kind: "memory" }), { type: "ack", id: 1, ok: false, error: "unknown memory change" });
	failure = new Error("the store could not be saved");
	assert.deepEqual(await command({ kind: "memory", change }), { type: "ack", id: 1, ok: false, error: "the store could not be saved" }, "what the harness could not do is the command's failure");
	assert.equal(applied.length, 2);

	// The service is of the copy that session held: a new conversation has none until its harness publishes one.
	handlers.get("session_shutdown")!({ reason: "new" });
	handlers.get("session_start")!({}, ctx);
	assert.equal((await snapshot()).memoryWriter, undefined);
	assert.equal((await command({ kind: "memory", change })).ok, false);
	// It may be published before the bridge's own session start runs, and something that is no service is none.
	handlers.get("session_shutdown")!({ reason: "new" });
	bus.get("cognitive-memory:service")!({ apply: () => {} });
	handlers.get("session_start")!({}, ctx);
	assert.equal((await snapshot()).memoryWriter, true);
	bus.get("cognitive-memory:service")!({ apply: "yes" });
	assert.equal((await snapshot()).memoryWriter, undefined);
});

test("a session answers for its tree and for an entry's text, and only as the session it is asked as", async (t) => {
	const { query, snapshot } = startBridge(t, treeEntries());
	const tree = await query({ kind: "tree", filter: "user-only" });
	assert.deepEqual(tree, { type: "result", id: 1, ok: true, value: { leafId: TREE_LEAF, matched: 3, rows: [
		{ id: "u1", parent: null, kind: "user", text: "Fix the relay test", active: true },
		{ id: "u3", parent: "u1", kind: "user", text: "Mock the clock instead", active: true },
		{ id: "u2", parent: "u1", kind: "user", text: "Use one reading of the clock 界", label: "checkpoint" },
	] } });
	assert.deepEqual(await query({ kind: "entry", id: "u2" }), { type: "result", id: 1, ok: true, value: { text: "Use one reading\nof the clock 界", clipped: false } });
	assert.deepEqual(await query({ kind: "entry", id: "gone" }), { type: "result", id: 1, ok: false, error: "entry no longer exists; refresh the tree" });
	for (const unknown of [{ kind: "tree", filter: "newest" }, { kind: "transcript" }]) {
		const refused = await query(unknown);
		assert.equal(refused.ok, false, JSON.stringify(unknown));
		assert.match(refused.ok ? "" : refused.error, /unknown/);
	}
	const earlier = await query({ kind: "tree", filter: "default" }, { ...(await snapshot()), instanceId: "an earlier incarnation" });
	assert.deepEqual(earlier, { type: "result", id: 1, ok: false, error: "session changed; refresh" });
});

test("a move in the tree is acknowledged, then made through the command context, never as a prompt", async (t) => {
	const { commands, sent, command, ctx } = startBridge(t, treeEntries());
	const moves: unknown[][] = [];
	const context = { ...ctx, navigateTree: async (...args: unknown[]) => { moves.push(args); return { cancelled: false }; } } as unknown as ExtensionCommandContext;
	assert.deepEqual(await command({ kind: "tree", entryId: "u2", summarize: false }), { type: "ack", id: 1, ok: true });
	await new Promise<void>((resolve) => setImmediate(resolve));
	assert.deepEqual(sent, [{ text: "/pi-dash-tree", options: { deliverAs: "followUp", expandPromptTemplates: true } }], "the move is not in the text: only pi-dash names one");
	await commands.get("pi-dash-tree")!.handler("", context);
	assert.deepEqual(moves, [["u2", { summarize: false, customInstructions: undefined }]]);
	await assert.rejects(commands.get("pi-dash-tree")!.handler("u1", context), /no move/, "typed at the desktop, the command moves nowhere");
	assert.equal(moves.length, 1);

	for (const [refused, reason] of [
		[{ kind: "tree", entryId: "gone", summarize: false }, /no longer exists/],
		[{ kind: "tree", entryId: TREE_LEAF, summarize: false }, /Already at this point/],
		[{ kind: "tree", entryId: "u2", summarize: false, instructions: "Keep the test names" }, /instructions/],
		[{ kind: "tree", entryId: "u2" }, /summarize/],
	] as const) {
		const ack = await command(refused);
		assert.equal(ack.ok, false, JSON.stringify(refused));
		assert.match(ack.error!, reason);
	}
	t.mock.method(ctx, "isIdle", () => false);
	assert.match((await command({ kind: "tree", entryId: "u2", summarize: false })).error!, /only while idle/);
	await new Promise<void>((resolve) => setImmediate(resolve));
	assert.equal(sent.length, 1, "a refused move is never dispatched");
});

test("a summarized move shows as summarizing and takes no prompt until it ends; one that fails is the session's error", async (t) => {
	const { commands, command, snapshot, ctx } = startBridge(t, treeEntries());
	let finish!: (result: { cancelled: boolean } | Error) => void;
	const moves: unknown[][] = [];
	const context = { ...ctx, navigateTree: (...args: unknown[]) => {
		moves.push(args);
		return new Promise((resolve, reject) => { finish = (result) => (result instanceof Error ? reject(result) : resolve(result)); });
	} } as unknown as ExtensionCommandContext;
	const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

	assert.equal((await command({ kind: "tree", entryId: "u2", summarize: true, instructions: "Keep the test names" })).ok, true);
	assert.match((await command({ kind: "prompt", text: "hello" })).error!, /moving in its tree/, "between the acknowledgement and the move");
	const moving = commands.get("pi-dash-tree")!.handler("", context);
	const during = await snapshot();
	assert.deepEqual([during.phase, during.activity?.kind], ["working", "summarizing"]);
	assert.deepEqual(moves, [["u2", { summarize: true, customInstructions: "Keep the test names" }]]);
	assert.match((await command({ kind: "prompt", text: "hello" })).error!, /moving in its tree/, "pi would refuse it and tell only its own terminal");
	assert.match((await command({ kind: "tree", entryId: "u1", summarize: false })).error!, /only while idle/);
	finish({ cancelled: false });
	await moving;
	await settled();
	const after = await snapshot();
	assert.deepEqual([after.phase, after.activity, after.lastError], ["idle", undefined, undefined]);
	assert.equal((await command({ kind: "prompt", text: "hello" })).ok, true);

	for (const [result, reason] of [[new Error("No model available for summarization"), /No model available/], [{ cancelled: true }, /cancelled/]] as const) {
		assert.equal((await command({ kind: "tree", entryId: "u2", summarize: true })).ok, true);
		const failing = commands.get("pi-dash-tree")!.handler("", context);
		finish(result);
		await assert.rejects(failing, reason, "pi shows the reason at the desktop too");
		await settled();
		const failed = await snapshot();
		assert.deepEqual([failed.phase, failed.activity], ["idle", undefined]);
		assert.match(failed.lastError!.message, reason);
		assert.match(failed.lastError!.message, /^tree navigation failed: /);
	}
});

test("a label is set on an entry of the tree, and an empty one removes it", async (t) => {
	const { command, calls } = startBridge(t, treeEntries());
	assert.equal((await command({ kind: "label", entryId: "u2", label: "  try \n later " })).ok, true);
	assert.equal((await command({ kind: "label", entryId: "u2", label: " " })).ok, true);
	assert.deepEqual(calls.labels, [["u2", "try later"], ["u2", undefined]], "a label is one line");
	assert.match((await command({ kind: "label", entryId: "gone", label: "x" })).error!, /no longer exists/);
	assert.match((await command({ kind: "label", entryId: "u2", label: "x".repeat(101) })).error!, /at most 100/);
	assert.match((await command({ kind: "label", entryId: "u2" })).error!, /at most 100/);
	assert.equal(calls.labels.length, 2);
});
