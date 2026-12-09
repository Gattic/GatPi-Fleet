// End-to-end: a real interactive pi that loads the bridge from two directories, as a machine does that has a
// checkout registered with pi (`pi install`) and a pi-dash-host install that another controller put there.
// pi gives commands that two extensions register different names (`pi-dash-new:1`, `pi-dash-new:2`), so a
// second bridge must stay out of the first one's way.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { screenConfig } from "../../src/manager/actions/screen-config.ts";
import { BridgeHub } from "../../src/manager/collectors/bridges.ts";
import { pidFromSocketName, type SessionState } from "../../src/protocol/index.ts";
import { after, before, screenTest } from "./platform.ts";

const test = screenTest("a real pi runs in a detached GNU screen");

const repo = fileURLToPath(new URL("../..", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "pi-dash-e2e-twice-"));
const runtime = join(root, "run");
const sockets = join(runtime, "pi-dash");
const screenName = `pi-dash-e2e-twice-${process.pid}`;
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

before(async () => {
	mkdirSync(join(root, "agent"), { recursive: true });
	mkdirSync(join(root, "project"));
	mkdirSync(runtime, { mode: 0o700 });
	writeFileSync(join(root, "agent", "settings.json"), "{}");
	// What pi-dash-host add copies to a host: the sources, in a directory of their own.
	cpSync(join(repo, "src"), join(root, "installed", "src"), { recursive: true });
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
		join(root, "installed", "src/bridge/index.ts"),
		"-e",
		join(repo, "test/fixtures/scripted-provider.ts"),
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

/** What the model was sent as a prompt and answered, if anything: a command for pi must never get there. */
const reachedTheModel = () => [current().prompts, current().lastSaid ?? null];

test("a new conversation asked for by a controller starts one, and the model is sent nothing", async () => {
	const before = current();
	await hub.send(before, { kind: "new" });
	await waitFor("new session snapshot", () => states.get(pid)?.sessionId !== before.sessionId && hub.isConnected(pid)).catch((error: Error) => {
		throw new Error(`${error.message}; the model was sent ${JSON.stringify(reachedTheModel())}`);
	});
	assert.deepEqual(reachedTheModel(), [[], null]);
	assert.equal(current().phase, "idle");
});

test("a reload asked for by a controller reloads pi, and the reloaded session still takes a new conversation", async () => {
	const before = current();
	byes.length = 0;
	await hub.send(before, { kind: "reload" });
	await waitFor("bye reload", () => byes.includes("reload")).catch((error: Error) => {
		throw new Error(`${error.message}; the model was sent ${JSON.stringify(reachedTheModel())}`);
	});
	const reloaded = await waitFor("reloaded snapshot", () => (states.get(pid)?.instanceId !== before.instanceId && hub.isConnected(pid) ? current() : undefined));
	assert.equal(reloaded.sessionId, before.sessionId, "a reload keeps the conversation");
	await hub.send(reloaded, { kind: "new" });
	await waitFor("new session snapshot", () => states.get(pid)?.sessionId !== reloaded.sessionId && hub.isConnected(pid));
	assert.deepEqual(reachedTheModel(), [[], null]);
});
