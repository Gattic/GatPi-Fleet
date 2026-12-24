// Real startup: Pi must resolve project trust before the bridge can publish a session.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchSession } from "../../src/manager/actions/launch.ts";
import { BridgeHub } from "../../src/manager/collectors/bridges.ts";
import { screenTest } from "./platform.ts";

const test = screenTest("project trust is resolved in a real interactive pi in GNU screen");

test("a mobile launch trusts only the chosen folder and connects without terminal input", async (t) => {
	const repo = fileURLToPath(new URL("../..", import.meta.url));
	const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-dash-trust-")));
	const agent = join(root, "agent");
	const cwd = join(root, "new project");
	const runtime = join(root, "run");
	const previous = process.env;
	process.env = {
		PATH: previous.PATH, HOME: root, PI_CODING_AGENT_DIR: agent, XDG_RUNTIME_DIR: runtime,
		XDG_CONFIG_HOME: join(root, "config"), SCREENDIR: join(root, "screens"), TERM: "xterm-256color",
		PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0",
	};
	let screen: string | undefined;
	let connected: string | undefined;
	const hub = new BridgeHub(join(runtime, "pi-dash"), {
		onState: (_pid, state) => { connected = state.cwd; },
		onBye() {}, onDisconnect() {}, onIncompatible() {},
	});
	t.after(() => {
		hub.close();
		if (screen) spawnSync("screen", ["-S", screen, "-X", "quit"]);
		process.env = previous;
		rmSync(root, { recursive: true, force: true });
	});
	for (const dir of [runtime, agent, join(root, "screens"), join(cwd, ".pi")]) mkdirSync(dir, { recursive: true, mode: 0o700 });
	writeFileSync(join(agent, "settings.json"), JSON.stringify({
		extensions: [join(repo, "src/bridge/index.ts"), join(repo, "test/fixtures/scripted-provider.ts")],
		defaultProvider: "dash-test", defaultModel: "scripted", defaultProjectTrust: "ask",
	}));
	writeFileSync(join(cwd, ".pi", "settings.json"), "{}");
	screen = launchSession({ cwd, label: "trust", trustFolder: true }, []);
	for (const deadline = Date.now() + 30_000; !connected && Date.now() < deadline;) {
		hub.scan();
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	assert.equal(connected, cwd);
	assert.deepEqual(JSON.parse(readFileSync(join(agent, "trust.json"), "utf8")), { [cwd]: true });
});
