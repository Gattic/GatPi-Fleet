// End-to-end check of memory changes against a GatPi-Harness checkout, with real pi sessions: each runs
// the harness's reasoning runtime from that checkout and pi-dash's bridge, with the scripted model of the
// tests, and pi-dash's manager changes the project's memory through them.
//   A. Two sessions in one project work at once: every turn of each is remembered, and a memory added,
//      edited and removed from pi-dash is kept as it was left, whichever session saves next.
//   B. With <ref>, a commit of the harness from before it had the memory service: a session on that
//      harness makes its project read-only; updating the harness in place and /reload makes it writable.
// Nothing outside a temporary directory is written. Needs pi and screen, like `npm run test:e2e`.
// usage: node scripts/memory-sessions-check.ts <GatPi-Harness checkout> [<ref>]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { screenConfig } from "../src/manager/actions/screen-config.ts";
import type { MemoryDraft } from "../src/manager/memory/change.ts";
import { queryMemories } from "../src/manager/memory/query.ts";
import type { SessionRow } from "../src/manager/model/store.ts";
import { ManagerRuntime } from "../src/manager/runtime.ts";

const [checkout, ref] = process.argv.slice(2);
if (!checkout) throw new Error("usage: node scripts/memory-sessions-check.ts <GatPi-Harness checkout> [<ref of a harness without the memory service>]");
const harness = resolve(checkout);
const repo = fileURLToPath(new URL("..", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "pi-dash-memory-sessions-"));
const xdg = join(root, "run");
mkdirSync(xdg, { mode: 0o700 });
mkdirSync(join(root, "agent"));
writeFileSync(join(root, "agent", "settings.json"), "{}");
const screens: string[] = [];
/** The parts of the harness that reach for a provider, other processes or the network stay off. */
const quiet = {
	PI_COGNITIVE_AUTO_VERIFY: "0", PI_COGNITIVE_ORCHESTRATION_ENABLED: "0", PI_MULTI_AGENT_TOPOLOGIES_ENABLED: "0", PI_SPECIALIST_TASKS_ENABLED: "0",
	PI_SKILL_SYNTHESIS_ENABLED: "0", PI_SKILL_INTAKE_ENABLED: "0", PI_LEARNING_LOOP: "0", PI_COGNITIVE_BRANCHING_ENABLED: "0", PI_TOPOLOGY_AUTO_ROUTE: "off", PI_JEV_TURN_INTENT: "off",
};

/** Starts pi in `cwd` under screen, with the reasoning runtime of the harness at `lib`. */
function launch(name: string, cwd: string, lib: string): void {
	const screen = `pi-dash-memory-sessions-${process.pid}-${name}`;
	const pi = [
		"pi", "--offline", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-context-files",
		"-e", join(repo, "src/bridge/index.ts"), "-e", join(repo, "test/fixtures/scripted-provider.ts"), "-e", join(lib, ".pi/extensions/reasoning-runtime/index.ts"),
		"--model", "dash-test/scripted", "--session-dir", join(root, "sessions", name),
	];
	const { path: screenrc, env } = screenConfig({ ...process.env, XDG_CONFIG_HOME: join(root, "config") });
	// This may itself run inside a pi session: what that one's harness put in the environment is not this session's.
	const inherited = Object.fromEntries(Object.entries(env).filter(([key]) => !/^(TYPESAFE_|PI_SUBAGENT_|PI_COGNITIVE_)/.test(key)));
	execFileSync("screen", ["-c", screenrc, "-dmS", screen, "sh", "-c", 'cd "$1" && shift && exec "$@"', "check", cwd, ...pi], { env: { ...inherited, ...quiet, PI_CODING_AGENT_DIR: join(root, "agent"), XDG_RUNTIME_DIR: xdg } });
	screens.push(screen);
}

const runtime = new ManagerRuntime({ runtimeDir: join(xdg, "pi-dash"), agent: join(root, "agent"), cacheDir: join(root, "cache") });
const sessionsIn = (cwd: string): SessionRow[] => runtime.store.ordered().filter((row) => row.bridge?.cwd === cwd && row.exitedAt === undefined && row.connected);

async function until<T>(what: string, check: () => T | undefined | false, timeoutMs = 60_000): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		runtime.hub.scan();
		const value = check();
		if (value) return value;
		await new Promise((done) => setTimeout(done, 100));
	}
	throw new Error(`timed out waiting for ${what}`);
}

interface Stored {
	revision?: string;
	entries: { id: string; title: string; content: string; provenance: { source: string } }[];
	audit: { action: string }[];
}
const stored = (cwd: string) => JSON.parse(readFileSync(join(cwd, ".pi", "cognitive-automation", "cognitive-memory.json"), "utf8")) as Stored;
const count = (cwd: string, title: string) => stored(cwd).entries.filter((entry) => entry.title === title).length;

/** One turn of the session `row` was: a prompt, the scripted reply, and the session idle again. */
async function turn(cwd: string, row: SessionRow, text: string): Promise<void> {
	await runtime.hub.send(row.bridge!, { kind: "prompt", text });
	await until(`"${text}" to settle`, () => sessionsIn(cwd).find((item) => item.pid === row.pid && item.bridge?.lastPrompt === text && item.bridge.phase === "idle" && item.bridge.lastSettledAt));
}

const draft = (content: string): MemoryDraft => ({ type: "semantic", title: "Release rule", content, tags: ["workflow"], verification: "verified", confidence: 0.9 });
const say = (text: string) => console.log(`  ${text}`);

try {
	console.log(`A. two sessions in one project, on ${harness}`);
	const project = join(root, "project");
	mkdirSync(project);
	launch("a", project, harness);
	launch("b", project, harness);
	const [a, b] = await until("two sessions with a memory service", () => {
		const rows = sessionsIn(project).filter((row) => row.bridge?.memoryWriter);
		return rows.length === 2 && rows;
	});
	say(`both publish the memory service (pids ${a.pid} and ${b.pid})`);

	const added = (await runtime.changeMemory({ cwd: project }, { kind: "add", draft: draft("Tag only from main.") }))!;
	assert.equal(stored(project).entries.find((entry) => entry.id === added.id)?.provenance.source, "user");
	assert.match(stored(project).revision ?? "", /^[0-9a-f-]{36}$/, "stored by a session, which marks each of its writes");
	say(`a memory added from pi-dash is in the store (${added.id})`);

	const TURNS = 4;
	await Promise.all([[a, "alpha"] as const, [b, "beta"] as const].map(async ([row, name]) => {
		for (let step = 1; step <= TURNS; step++) await turn(project, row, `session ${name} step ${step}`);
	}));
	const objectives = stored(project).entries.filter((entry) => entry.title === "User objective").map((entry) => entry.content);
	assert.equal(count(project, "Assistant turn"), 2 * TURNS, "no session's turn was written over by the other's save");
	assert.ok(["alpha", "beta"].every((name) => objectives.some((text) => text.includes(name))), "the objectives of both sessions are remembered");
	assert.equal(stored(project).entries.filter((entry) => entry.id === added.id).length, 1, "and the memory added by hand");
	assert.deepEqual(readdirSync(join(project, ".pi", "cognitive-automation")).filter((name) => name.includes(".lock") || name.endsWith(".tmp")), [], "no lock is left behind");
	say(`${TURNS} turns in each at once: all ${2 * TURNS} are remembered, with both objectives and the added memory`);

	const [listed] = queryMemories(project, { mode: "find", text: "release rule", filters: {}, sort: "newest", offset: 0, limit: 10 }, Date.now()).rows;
	const edited = (await runtime.changeMemory({ cwd: project }, { kind: "update", id: listed.id, updatedAt: listed.updatedAt, draft: draft("Tag only from main, after the checks pass.") }))!;
	await assert.rejects(runtime.changeMemory({ cwd: project }, { kind: "update", id: listed.id, updatedAt: listed.updatedAt, draft: draft("Tag from anywhere.") }), /changed after the list was read/);
	await Promise.all([turn(project, a, "session alpha after the edit"), turn(project, b, "session beta after the edit")]);
	assert.equal(stored(project).entries.find((entry) => entry.id === added.id)?.content, "Tag only from main, after the checks pass.", "neither session put the old text back");
	say("edited; an edit from the list as it was before is refused; both sessions kept working and the new text stands");

	assert.equal(await runtime.changeMemory({ cwd: project }, { kind: "remove", id: edited.id, updatedAt: edited.updatedAt }), null);
	await Promise.all([turn(project, a, "session alpha after the removal"), turn(project, b, "session beta after the removal")]);
	assert.equal(stored(project).entries.some((entry) => entry.id === added.id), false, "neither session put the memory back");
	assert.equal(count(project, "Assistant turn"), 2 * TURNS + 4);
	assert.ok(["remember", "update", "removeWhere"].every((action) => stored(project).audit.some((record) => record.action === action)), "each change is in the audit trail");
	say(`removed; after more turns it is still gone, and all ${2 * TURNS + 4} turns are remembered`);

	if (ref) {
		console.log(`B. a session on the harness at ${ref}, then updated to the checkout and reloaded`);
		const old = join(root, "harness");
		mkdirSync(old);
		execFileSync("sh", ["-c", 'git -C "$1" archive "$2" | tar -x -C "$3"', "export", harness, ref, old]);
		const other = join(root, "other-project");
		mkdirSync(other);
		launch("c", other, old);
		const c = await until("the session", () => sessionsIn(other)[0]);
		await turn(other, c, "session gamma step 1");
		assert.equal(sessionsIn(other)[0].bridge?.memoryWriter, undefined, `${ref} has no memory service`);
		await assert.rejects(runtime.changeMemory({ cwd: other }, { kind: "add", draft: draft("Tag only from main.") }), /would overwrite the change: update its GatPi-Harness and \/reload it, or close it/);
		say("no memory service: the project is read-only and the change is refused");
		for (const part of ["src", ".pi/extensions"]) cpSync(join(harness, part), join(old, part), { recursive: true });
		const before = sessionsIn(other)[0].bridge!.instanceId;
		await runtime.hub.send(sessionsIn(other)[0].bridge!, { kind: "reload" });
		const reloaded = await until("the reloaded session's memory service", () => sessionsIn(other).find((row) => row.bridge?.memoryWriter && row.bridge.instanceId !== before));
		const kept = (await runtime.changeMemory({ cwd: other }, { kind: "add", draft: draft("Tag only from main.") }))!;
		await turn(other, reloaded, "session gamma step 2");
		assert.equal(stored(other).entries.filter((entry) => entry.id === kept.id).length, 1);
		assert.equal(count(other, "Assistant turn"), 2, "what it remembered before the reload is kept");
		say("harness updated in place and the session reloaded: it publishes the service, and the change is kept");
	}
	console.log("memory sessions check passed");
} finally {
	runtime.close();
	for (const screen of screens) {
		try {
			execFileSync("screen", ["-S", screen, "-X", "quit"], { stdio: "ignore" });
		} catch {}
	}
	rmSync(root, { recursive: true, force: true });
}
