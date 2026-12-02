// End-to-end: a real interactive pi (in a detached GNU screen, as users run it)
// with the bridge and a local scripted model, driven through the dashboard's BridgeHub.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { connect } from "node:net";
import { LineDecoder, encodeMessage, socketPath, type BridgeMessage } from "../../src/protocol/index.ts";
import { join } from "node:path";
import { after, before, screenTest } from "./platform.ts";
import { fileURLToPath } from "node:url";
import { readHardcopy, requestHardcopy } from "../../src/manager/actions/peek.ts";
import { screenConfig } from "../../src/manager/actions/screen-config.ts";
import { BridgeHub } from "../../src/manager/collectors/bridges.ts";
import { RecoveryJournal } from "../../src/manager/recovery.ts";
import { pidFromSocketName, type SessionState, type SessionTree, type TreeFilter } from "../../src/protocol/index.ts";

const test = screenTest("a real pi runs in a detached GNU screen");

const repo = fileURLToPath(new URL("../..", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "pi-dash-e2e-"));
const runtime = join(root, "run");
const sockets = join(runtime, "pi-dash");
const screenName = `pi-dash-e2e-${process.pid}`;
const states = new Map<number, SessionState>();
const byes: string[] = [];
const hub = new BridgeHub(sockets, {
	onState: (pid, state) => states.set(pid, state),
	onBye: (_pid, reason) => byes.push(reason),
	onDisconnect: () => {},
	onIncompatible: () => {},
});
let pid = 0;

async function waitFor<T>(what: string, check: () => T | undefined | false, timeoutMs = 15_000): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		hub.scan();
		const value = check();
		if (value) return value;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw new Error(`timed out waiting for ${what}`);
}

const current = () => states.get(pid) as SessionState;
const lastAsk = () => current().asks.at(-1);
const sessionLines = () => readFileSync(current().sessionFile as string, "utf8").split("\n").filter(Boolean).length;

before(async () => {
	mkdirSync(join(root, "agent"), { recursive: true });
	mkdirSync(join(root, "project"));
	mkdirSync(runtime, { mode: 0o700 });
	writeFileSync(join(root, "agent", "settings.json"), "{}");
	const pi = [
		"pi",
		"--offline",
		"--no-extensions",
		"--no-skills",
		"--no-prompt-templates",
		"--no-context-files",
		"-e",
		join(repo, "src/bridge/index.ts"),
		"-e",
		join(repo, "test/fixtures/scripted-provider.ts"),
		"-e",
		join(repo, "test/fixtures/roadmap-publisher.ts"),
		"-e",
		join(repo, "test/fixtures/suggestion-publisher.ts"),
		"-e",
		join(repo, "test/fixtures/memory-service.ts"),
		"--model",
		"dash-test/scripted",
		"--session-dir",
		join(root, "sessions"),
	];
	const { path: screenrc, env } = screenConfig({ ...process.env, XDG_CONFIG_HOME: join(root, "config") });
	execFileSync("screen", ["-c", screenrc, "-dmS", screenName, "sh", "-c", 'cd "$1" && shift && exec "$@"', "e2e", join(root, "project"), ...pi], {
		env: { ...env, PI_CODING_AGENT_DIR: join(root, "agent"), XDG_RUNTIME_DIR: runtime },
	});
	pid = await waitFor("bridge socket", () => {
		const name = existsSync(sockets) ? readdirSync(sockets).find((entry) => entry.endsWith(".sock")) : undefined;
		return name ? pidFromSocketName(name) : undefined;
	}, 30_000);
	await waitFor("snapshot", () => states.get(pid));
});

after(() => {
	hub.close();
	try {
		execFileSync("screen", ["-S", screenName, "-X", "quit"], { stdio: "ignore" });
	} catch {}
	rmSync(root, { recursive: true, force: true });
});

test("snapshot identifies the session, its screen and its plan", () => {
	const state = current();
	assert.equal(state.pid, pid);
	assert.match(state.sty ?? "", new RegExp(`\\.${screenName}$`));
	assert.equal(state.window, "0");
	assert.equal(state.model, "dash-test/scripted");
	assert.equal(state.phase, "idle");
	assert.equal(state.plan?.title, "E2E plan");
	assert.deepEqual(state.plan?.activePath.map((step) => step.title), ["Two"]);
	assert.deepEqual(state.models, ["dash-test/scripted", "dash-test/scripted-thinking"]);
	const slash = state.slashCommands.map((command) => command.name);
	assert.ok(slash.includes("model") && slash.includes("thinking") && slash.includes("compact") && slash.includes("name"), "the built-ins pi-dash can run are offered");
	assert.ok(!slash.some((name) => name.startsWith("pi-dash-")), "the bridge's own commands are not offered");
	assert.ok(state.slashCommands.every((command) => command.source === "builtin"), "this session loads no templates, skills or other extensions");
	assert.equal(state.lastSettledAt, undefined, "a fresh session is ready, not waiting");
	assert.equal(state.timeline.length, 1);
	assert.equal(state.timeline[0].state, "idle");
	assert.ok(state.timeline[0].at <= Date.now() - 100, "the timeline starts with the process");
});

test("the bridge itself rejects a stale incarnation, not only the dashboard hub", async () => {
	const reply = await new Promise<BridgeMessage>((resolve, reject) => {
		const socket = connect(socketPath(pid, sockets));
		const timer = setTimeout(() => { socket.destroy(); reject(new Error("no stale-target ack")); }, 3000);
		const decoder = new LineDecoder();
		socket.setEncoding("utf8");
		socket.on("error", reject);
		socket.on("data", (data: string) => {
			for (const message of decoder.push(data) as BridgeMessage[]) if (message.type === "ack") {
				clearTimeout(timer); socket.destroy(); resolve(message);
			}
		});
		socket.on("connect", () => socket.write(encodeMessage({ type: "command", id: 99, target: { pid, sessionId: current().sessionId, instanceId: "obsolete" }, command: { kind: "rename", name: "WRONG TARGET" } })));
	});
	assert.equal(reply.type, "ack");
	assert.equal(reply.type === "ack" && reply.ok, false);
	assert.notEqual(current().name, "WRONG TARGET");
});

test("a prompt from the dashboard runs a turn: working → tool → idle with usage and a suggestion", async () => {
	await hub.send(current(), { kind: "prompt", text: "sleep 1" });
	await waitFor("tool activity", () => current().activity?.kind === "tool" && current().activity?.tool === "bash");
	assert.equal(current().phase, "working");
	await waitFor("settled", () => current().phase === "idle" && current().lastSettledAt);
	const state = current();
	assert.equal(state.lastPrompt, "sleep 1");
	assert.equal(state.lastSaid, "slept 1");
	await waitFor("suggestion", () => current().suggestion === "Run the tests next");
	assert.equal(state.usage.direct.tokens, 2200, "two scripted model calls of 1100 tokens");
	assert.ok(state.usage.direct.cost > 0);
	assert.equal(state.tools.at(-1)?.name, "bash");
	assert.ok(state.tools.at(-1)?.endedAt);
	assert.ok((state.context?.percent ?? 0) > 0);
	const breakdown = state.context?.breakdown;
	assert.ok(breakdown, "the context carries a breakdown");
	assert.ok(breakdown.parts.system > 0, "the prompt is measured");
	assert.ok(breakdown.parts.tools > 0, "the tool declarations are measured");
	assert.ok(breakdown.parts.user > 0);
	assert.ok(breakdown.parts.assistant > 0);
	assert.equal(breakdown.totalBasis, "measured");
	assert.equal(breakdown.compactAt, 200_000 - 16_384);
	assert.ok(breakdown.history.length >= 2, "one entry per scripted request");
	assert.ok(breakdown.unattributed !== null, "a measured total has a residual");
	assert.ok(breakdown.counts.user >= 1);
	assert.deepEqual(state.timeline.map((entry) => entry.state), ["idle", "working", "waiting"]);
});

test("a typed suggestion request refreshes the shared suggestion without writing or running a prompt", async () => {
	const before = current();
	const lines = sessionLines();
	await hub.send(before, { kind: "suggest" });
	await waitFor("requested suggestion", () => current().suggestion === "Run the focused tests next");
	assert.equal(sessionLines(), lines, "suggesting never writes to the conversation");
	assert.equal(current().lastPrompt, before.lastPrompt);
	assert.equal(current().lastSettledAt, before.lastSettledAt);
	assert.deepEqual(current().asks, before.asks);
	assert.deepEqual(current().usage, before.usage);
});

test("a direction-based suggestion request shapes the suggestion without writing or running a prompt", async () => {
	const before = current();
	const lines = sessionLines();
	await hub.send(before, { kind: "suggest", direction: "focus on the failing tests" });
	await waitFor("shaped suggestion", () => current().suggestion === "Run the focused tests next: focus on the failing tests");
	assert.equal(sessionLines(), lines, "a direction never writes to the conversation");
	assert.equal(current().lastPrompt, before.lastPrompt);
	assert.deepEqual(current().usage, before.usage);
});

test("interactive pi persists its exact identity and custom session directory for crash recovery", () => {
	const journal = new RecoveryJournal(join(root, "agent"), () => undefined);
	const record = journal.list()[0];
	assert.equal(record.sessionId, current().sessionId);
	assert.equal(record.instanceId, current().instanceId);
	assert.equal(record.sessionFile, current().sessionFile);
	assert.equal(record.cwd, join(root, "project"));
	assert.equal(new RecoveryJournal(join(root, "agent")).list().length, 0, "a live process is not interrupted");
});

test("a multi-line reply arrives whole", async () => {
	await hub.send(current(), { kind: "prompt", text: "two\nlines" });
	await waitFor("settled", () => current().phase === "idle" && current().lastSaid?.startsWith("echo: two"));
	assert.equal(current().lastSaid, "echo: two\nlines");
	assert.equal(current().lastPrompt, "two lines");
});

test("while the session works, the text beside a tool call does not replace the latest reply", async () => {
	const reply = current().lastSaid;
	assert.ok(reply);
	await hub.send(current(), { kind: "prompt", text: "sleep 1" });
	await waitFor("tool activity", () => current().activity?.kind === "tool");
	assert.equal(current().lastSaid, reply);
	await waitFor("settled", () => current().phase === "idle" && current().lastSaid === "slept 1");
});

test("the prompt is visible in pi's own TUI (peek via screen hardcopy)", async () => {
	const file = join(root, "peek.txt");
	requestHardcopy(current().sty as string, current().window, file);
	const lines = await waitFor("hardcopy", () => readHardcopy(file));
	assert.ok(lines.some((line) => line.includes("slept 1")), lines.join("\n"));
});

test("steer while working is delivered in the same run; the suggestion is withdrawn meanwhile", async () => {
	await waitFor("suggestion", () => current().suggestion === "Run the tests next");
	await hub.send(current(), { kind: "prompt", text: "sleep 2" });
	await waitFor("working", () => current().phase === "working");
	await waitFor("suggestion withdrawn", () => current().suggestion === undefined);
	await hub.send(current(), { kind: "prompt", text: "steered", deliverAs: "steer" });
	await waitFor("settled", () => current().phase === "idle" && current().lastSaid === "echo: steered");
});

test("abort stops the run without reporting an error or replacing the latest reply", async () => {
	await hub.send(current(), { kind: "prompt", text: "sleep 30" });
	await waitFor("tool running", () => current().activity?.kind === "tool");
	await hub.send(current(), { kind: "abort" });
	await waitFor("idle after abort", () => current().phase === "idle");
	assert.equal(current().lastError, undefined);
	assert.equal(current().lastSaid, "echo: steered");
});

test("a typed mobile reload preserves the conversation and rebuilds its latest reply without an agent turn", async () => {
	const prompts = ["two\nlines", "sleep 1", "sleep 2", "steered", "sleep 30"];
	assert.deepEqual(current().prompts, prompts, "each prompt once, where it was last sent, the steer included");
	const before = current();
	await hub.send(before, { kind: "reload" });
	await waitFor("bye reload", () => byes.includes("reload"));
	await waitFor("snapshot after reload", () => states.get(pid)?.instanceId !== before.instanceId && states.get(pid));
	const state = current();
	assert.equal(state.sessionId, before.sessionId);
	assert.equal(state.sessionFile, before.sessionFile);
	assert.notEqual(state.instanceId, before.instanceId);
	assert.equal(state.phase, "idle");
	assert.equal(state.lastSaid, "echo: steered");
	assert.ok(state.lastSettledAt, "a session with history is waiting on the user, not fresh");
	assert.deepEqual(state.prompts, prompts, "the prompts are rebuilt from the transcript");
	const bash = state.tools.filter((run) => run.name === "bash");
	assert.deepEqual(bash.map((run) => run.detail), ["sleep 1", "sleep 1", "sleep 2", "sleep 30"], "tool runs are rebuilt from the transcript");
	assert.ok(bash.every((run) => run.endedAt !== undefined));
	assert.ok(bash.at(-1)?.isError, "the aborted run did not succeed");
	const timeline = state.timeline.map((entry) => entry.state);
	assert.equal(timeline[0], "idle", "the process started before the first prompt");
	assert.equal(timeline.at(-1), "waiting");
	assert.equal(timeline.filter((entry) => entry === "working").length, 6, "one run per prompt since the process started, the steer included");
});

test("provider errors surface as lastError", async () => {
	await hub.send(current(), { kind: "prompt", text: "fail" });
	await waitFor("error", () => current().phase === "idle" && current().lastError);
	assert.equal(current().lastError?.message, "scripted failure");
});

test("rename updates the session name", async () => {
	await hub.send(current(), { kind: "rename", name: "e2e session" });
	await waitFor("name", () => current().name === "e2e session");
});

test("model and thinking level can be switched; pi clamps the level to the model", async () => {
	await hub.send(current(), { kind: "model", provider: "dash-test", id: "scripted-thinking" });
	await waitFor("model", () => current().model === "dash-test/scripted-thinking");
	await hub.send(current(), { kind: "thinking", level: "high" });
	await waitFor("thinking", () => current().thinking === "high");
	await hub.send(current(), { kind: "model", provider: "dash-test", id: "scripted" });
	await waitFor("model back, thinking clamped", () => current().model === "dash-test/scripted" && current().thinking === "off");
	await assert.rejects(hub.send(current(), { kind: "model", provider: "dash-test", id: "missing" }), /unknown model dash-test\/missing/);
});

test("slash built-ins run from a prompt without starting a turn", async () => {
	const settled = current().lastSettledAt;
	const usage = current().usage.direct.tokens;
	await hub.send(current(), { kind: "prompt", text: "/model dash-test/scripted-thinking" });
	await waitFor("model from a slash prompt", () => current().model === "dash-test/scripted-thinking");
	await hub.send(current(), { kind: "prompt", text: "/thinking high" });
	await waitFor("thinking from a slash prompt", () => current().thinking === "high");
	await hub.send(current(), { kind: "prompt", text: "/model dash-test/scripted" });
	await waitFor("model back", () => current().model === "dash-test/scripted" && current().thinking === "off");
	assert.equal(current().phase, "idle", "a built-in does not start a run");
	assert.equal(current().lastSettledAt, settled, "no turn settles");
	assert.equal(current().usage.direct.tokens, usage, "a built-in spends no tokens");
	assert.equal(current().lastPrompt, "/model dash-test/scripted", "the prompt shows what was typed");
	await assert.rejects(hub.send(current(), { kind: "prompt", text: "/frobnicate" }), /unknown slash command \/frobnicate/);
	await assert.rejects(hub.send(current(), { kind: "prompt", text: "/settings" }), /needs desktop pi/);
});

test("compact runs only while idle, reports failures, and compacts a long session", async () => {
	await hub.send(current(), { kind: "prompt", text: "sleep 2" });
	await waitFor("working", () => current().phase === "working");
	await assert.rejects(hub.send(current(), { kind: "compact" }), /session is working/);
	await waitFor("settled", () => current().phase === "idle" && current().lastSaid === "slept 2");

	await hub.send(current(), { kind: "compact" });
	await waitFor("compaction error", () => current().lastError);
	assert.match(current().lastError?.message ?? "", /^compaction failed: Nothing to compact/);

	// Without spaces the scripted model takes a long prompt in one step.
	for (const letter of ["a", "b", "c", "d"]) {
		const settled = current().lastSettledAt ?? 0;
		await hub.send(current(), { kind: "prompt", text: letter.repeat(60_000) });
		await waitFor("bulk turn", () => current().phase === "idle" && (current().lastSettledAt ?? 0) > settled);
	}
	const before = current().usage.direct.tokens;
	await hub.send(current(), { kind: "compact" });
	await waitFor("compacted, then idle", () => current().usage.direct.tokens > before && current().phase === "idle", 30_000);
	assert.equal(current().lastError, undefined, "the finished compaction clears the earlier failure");
});

test("an ask while idle sees the whole context (summary, tool output, system prompt, tools) and changes nothing", async () => {
	await hub.send(current(), { kind: "prompt", text: "shell echo marker-42" });
	await waitFor("settled", () => current().phase === "idle" && current().lastSaid === "tool finished");
	const before = { lines: sessionLines(), said: current().lastSaid, tokens: current().usage.direct.tokens };

	await hub.send(current(), { kind: "ask", question: "Where is the marker?" });
	assert.deepEqual([lastAsk()?.status, lastAsk()?.question], ["answering", "Where is the marker?"], "the question arrives before the ack");
	await waitFor("answered", () => lastAsk()?.status === "answered");
	const seen = JSON.parse(lastAsk()?.answer ?? "");
	assert.equal(seen.prompt, true, "the session's system prompt");
	assert.ok(seen.tools.includes("bash"), "the session's tools");
	assert.match(seen.first, /compacted into the following summary/, "the compaction summary of the earlier conversation");
	assert.match(seen.lastResult, /^marker-42\s*$/, "the tool's output");
	assert.match(seen.roles, /,user,assistant,toolResult,assistant,user$/);
	assert.match(seen.status, /^Session status: idle for \d+s, waiting for the user\.$/);
	assert.equal(seen.question, "Where is the marker?");
	assert.equal(lastAsk()?.usage?.tokens, 1100);

	assert.equal(sessionLines(), before.lines, "nothing is written to the session");
	assert.equal(current().lastSaid, before.said);
	assert.equal(current().usage.direct.tokens, before.tokens, "an ask is not session usage");
	assert.equal(current().phase, "idle");
});

test("an ask during a tool run sees the tool still running; one ask at a time", async () => {
	await hub.send(current(), { kind: "prompt", text: "sleep 4" });
	await waitFor("tool running", () => current().activity?.kind === "tool");
	await hub.send(current(), { kind: "ask", question: "What are you doing?" });
	await assert.rejects(hub.send(current(), { kind: "ask", question: "And now?" }), /still answering the previous question/);
	await waitFor("answered", () => lastAsk()?.status === "answered");
	const seen = JSON.parse(lastAsk()?.answer ?? "");
	assert.match(seen.lastResult, /^Still running \(started \d+s ago\)\. No output yet\.$/, "the unanswered call is answered as running, not failed");
	assert.match(seen.roles, /,user,assistant,toolResult,user$/);
	assert.match(seen.status, /^Session status: working for \d+s\.$/);
	await waitFor("settled", () => current().phase === "idle" && current().lastSaid === "slept 4");
	assert.deepEqual(
		current().asks.map((ask) => ask.question),
		["Where is the marker?", "What are you doing?"],
	);
});

test("an empty question is rejected, and a provider failure fails only the ask", async () => {
	await assert.rejects(hub.send(current(), { kind: "ask", question: "  " }), /question is empty/);
	await hub.send(current(), { kind: "ask", question: "fail" });
	await waitFor("failed", () => lastAsk()?.status === "failed");
	assert.equal(lastAsk()?.error, "scripted failure");
	assert.equal(current().lastError, undefined, "a failed ask is not a session error");
});

test("a memory change is made through the session's memory service, which stores it or says why not", async () => {
	assert.equal(current().memoryWriter, true, "the harness published its memory service on pi's event bus");
	const file = join(root, "project", ".pi", "cognitive-automation", "cognitive-memory.json");
	const saved = () => (JSON.parse(readFileSync(file, "utf8")) as { entries: { id: string; content: string }[] }).entries.map((entry) => [entry.id, entry.content]);
	const entry = { id: "mem_semantic_e2e", type: "semantic", title: "Fact", content: "Kept by the session.", updatedAt: 1000 };
	await hub.send(current(), { kind: "memory", change: { kind: "put", entry, replaces: null } });
	assert.deepEqual(saved(), [["mem_semantic_e2e", "Kept by the session."]], "stored before the command is acknowledged");
	await hub.send(current(), { kind: "memory", change: { kind: "put", entry: { ...entry, content: "Rewritten.", updatedAt: 2000 }, replaces: 1000 } });
	assert.deepEqual(saved(), [["mem_semantic_e2e", "Rewritten."]]);
	// What the service refuses is the command's failure, in its words.
	await assert.rejects(hub.send(current(), { kind: "memory", change: { kind: "remove", id: "mem_semantic_e2e", updatedAt: 1000 } }), /memory mem_semantic_e2e changed since it was read/);
	assert.deepEqual(saved(), [["mem_semantic_e2e", "Rewritten."]]);
	await hub.send(current(), { kind: "memory", change: { kind: "remove", id: "mem_semantic_e2e", updatedAt: 2000 } });
	assert.deepEqual(saved(), []);
});

test("the session answers for its tree; a move to an earlier prompt branches before it, with a summary of the branch left when asked", async () => {
	const prompt = async (text: string) => {
		const settled = current().lastSettledAt ?? 0;
		await hub.send(current(), { kind: "prompt", text });
		await waitFor(`the reply to "${text}"`, () => current().phase === "idle" && (current().lastSettledAt ?? 0) > settled && current().lastSaid === `echo: ${text}`);
	};
	const tree = (filter: TreeFilter) => hub.query(current(), { kind: "tree", filter });
	/** The prompts at the end of the tree: what each says, whether the session is on it, and what it is listed under. */
	const last = async (count: number) => (await tree("user-only")).rows.slice(-count).map((row) => [row.text, row.active ?? false, row.parent]);
	const treeWhen = async (what: string, filter: TreeFilter, check: (tree: SessionTree) => boolean, timeoutMs = 15_000): Promise<SessionTree> => {
		for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 100))) {
			const listed = await tree(filter);
			if (check(listed)) return listed;
		}
		throw new Error(`timed out waiting for ${what}: ${current().lastError?.message ?? "no error"}`);
	};

	await prompt("first way");
	await prompt("and on");
	const before = await tree("user-only");
	const [first, on] = before.rows.slice(-2);
	assert.deepEqual(await last(2), [["first way", true, first.parent], ["and on", true, first.id]]);
	assert.deepEqual(await hub.query(current(), { kind: "entry", id: first.id }), { text: "first way", clipped: false });
	await assert.rejects(hub.send(current(), { kind: "tree", entryId: before.leafId!, summarize: false }), /Already at this point/);

	// Going to a prompt puts the session before it: pi's own editor gets its text, and the next prompt is another branch.
	await hub.send(current(), { kind: "tree", entryId: first.id, summarize: false });
	await treeWhen("the move", "user-only", (listed) => listed.leafId !== before.leafId);
	assert.deepEqual(await last(2), [["first way", false, first.parent], ["and on", false, first.id]]);
	assert.equal(current().lastError, undefined);
	execFileSync("screen", ["-S", screenName, "-p", "0", "-X", "stuff", "\x15"]);
	await prompt("second way");
	assert.deepEqual(await last(3), [["second way", true, first.parent], ["first way", false, first.parent], ["and on", false, first.id]], "the branch the session is on is listed first");

	await hub.send(current(), { kind: "label", entryId: first.id, label: "first try" });
	assert.deepEqual((await tree("labeled-only")).rows.map((row) => [row.id, row.label]), [[first.id, "first try"]]);

	// Leaving the second branch with a summary: the session goes on from a summary of it, where it left the first.
	// The scripted model writes the summary a word at a time, so the session is seen summarizing.
	const tokens = current().usage.direct.tokens;
	await hub.send(current(), { kind: "tree", entryId: on.id, summarize: true, instructions: "Keep it short" });
	await waitFor("summarizing", () => current().phase === "working" && current().activity?.kind === "summarizing");
	await assert.rejects(hub.send(current(), { kind: "prompt", text: "too early" }), /moving in its tree/);
	const moved = await treeWhen("the summarized move", "default", (listed) => listed.rows.some((row) => row.kind === "summary" && row.id === listed.leafId), 60_000);
	assert.equal(moved.rows.find((row) => row.id === moved.leafId)?.active, true);
	assert.deepEqual(await last(3), [["first way", true, first.parent], ["and on", false, first.id], ["second way", false, first.parent]]);
	await waitFor("idle after the move", () => current().phase === "idle" && current().activity === undefined && current().usage.direct.tokens > tokens);
	assert.equal(current().lastError, undefined);
	execFileSync("screen", ["-S", screenName, "-p", "0", "-X", "stuff", "\x15"]);
});

test("/new replaces the session: bye, then a fresh snapshot on the same pid", async () => {
	const before = current().sessionId;
	execFileSync("screen", ["-S", screenName, "-p", "0", "-X", "stuff", "/new\r"]);
	await waitFor("bye new", () => byes.includes("new"));
	await waitFor("new session snapshot", () => states.get(pid)?.sessionId !== before && hub.isConnected(pid));
	assert.equal(current().usage.direct.tokens, 0);
	assert.deepEqual(current().asks, [], "asks belong to the session they were asked in");
	assert.equal(current().plan?.title, "E2E plan", "plan is republished for the new session");
	const records = new RecoveryJournal(join(root, "agent"), () => undefined).list();
	assert.ok(records.every((record) => record.sessionId === current().sessionId), "the old session's recovery record was retired");
});

test("a typed mobile new starts a fresh conversation in the same project, like /new", async () => {
	const before = current();
	await hub.send(before, { kind: "new" });
	await waitFor("new session snapshot", () => states.get(pid)?.sessionId !== before.sessionId && hub.isConnected(pid));
	const state = current();
	assert.equal(state.pid, before.pid);
	assert.equal(state.cwd, before.cwd);
	assert.notEqual(state.sessionId, before.sessionId);
	assert.notEqual(state.instanceId, before.instanceId);
	assert.equal(state.usage.direct.tokens, 0);
	assert.deepEqual(state.prompts, []);
	assert.equal(state.phase, "idle");
	assert.equal(state.plan?.title, "E2E plan", "plan is republished for the new session");
});

test("shutdown closes pi, removes the socket and ends its screen", async () => {
	await hub.send(current(), { kind: "shutdown" });
	await waitFor("bye quit", () => byes.includes("quit"));
	await waitFor("socket removed", () => !existsSync(join(sockets, `${pid}.sock`)));
	assert.deepEqual(new RecoveryJournal(join(root, "agent"), () => undefined).list(), [], "graceful shutdown leaves no recovery suggestion");
	await waitFor("screen gone", () => {
		try {
			execFileSync("screen", ["-ls", screenName], { stdio: "ignore" });
			return false;
		} catch (error) {
			return !String((error as { stdout?: Buffer }).stdout ?? "").includes(screenName);
		}
	});
});
