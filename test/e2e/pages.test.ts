// End-to-end: the pages of the real pi-dash TUI on a real interactive pi (PLAN-7 §14.3). The test walks
// the tabs, clicks the machine among the hosts for its details, reads a tool run's output on the detail page,
// folds the roadmap, opens the jobs page with a job the "harness" left on disk and reads its log, and opens the hosts table.
// pi runs plain in a detached GNU screen with the bridge, a local scripted model and a roadmap publisher
// loaded from its settings; the TUI runs in a private tmux. Everything it does here is reading: the only
// thing sent to the session is the prompt of the turn that gives it a tool run.
// Isolated and offline: a temporary HOME, agent, runtime, config and Screen directory, and a process tree
// of the test's own in place of /proc (PI_DASH_PROC_ROOT): of everything that runs on the machine, the
// TUI sees this run's pi and nothing else. Needs tmux and screen.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { constants as osConstants, tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, screenTest } from "./platform.ts";
import { fileURLToPath } from "node:url";
import { screenConfig } from "../../src/manager/actions/screen-config.ts";
import { BridgeHub } from "../../src/manager/collectors/bridges.ts";
import type { SessionState } from "../../src/protocol/index.ts";

const test = screenTest("end-to-end pages drive a real pi in GNU screen");

const repo = fileURLToPath(new URL("../..", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "pi-dash-e2e-pages-"));
// The project's name is the session's label; pi sessions of this machine that the TUI also lists never share it.
const label = `pages-e2e-${process.pid}`;
const project = join(root, label);
const agent = join(root, "home", ".pi", "agent");
const sockets = join(root, "run", "pi-dash");
const exitFile = join(root, "exit.code");
/** The machine as the TUI reads it: see `before`. */
const procRoot = join(root, "proc");
const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
const env: NodeJS.ProcessEnv = {
	PATH: process.env.PATH, HOME: join(root, "home"), PI_CODING_AGENT_DIR: agent,
	XDG_RUNTIME_DIR: join(root, "run"), XDG_CACHE_HOME: join(root, "cache"), XDG_CONFIG_HOME: join(root, "config"), XDG_DATA_HOME: join(root, "data"),
	SCREENDIR: join(root, "screens"), TERM: "xterm-256color", LC_ALL: "C.UTF-8",
	PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0", PI_DASH_PROC_ROOT: procRoot,
};
const tmuxEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: env.HOME, TMUX_TMPDIR: join(root, "tmux"), LC_ALL: "C.UTF-8" };
const tmuxSocket = `pi-dash-e2e-pages-${process.pid}`;
/** A job as GatPi-Harness leaves it in the project: it ran for a minute and exited with 3. */
const jobId = `job-${(Date.now() - 120_000).toString(36)}-0a1b`;

const states = new Map<number, SessionState>();
const hub = new BridgeHub(sockets, {
	onState: (pid, state) => states.set(pid, state),
	onBye: () => {},
	onDisconnect: () => {},
	onIncompatible: () => {},
});
let pid = 0;
const session = () => states.get(pid) as SessionState;

function tmux(...args: string[]) {
	return spawnSync("tmux", ["-u", "-L", tmuxSocket, ...args], { env: tmuxEnv, encoding: "utf8", timeout: 15_000 });
}

/** One key at a time: keys sent together can reach the TUI as a single chunk (Esc then q is Alt+q). */
const press = (key: string) => void tmux("send-keys", "-t", "s", key);
/** Text as typed into a dialog's input. */
const type = (text: string) => void tmux("send-keys", "-t", "s", "-l", text);
const screen = () => tmux("capture-pane", "-p", "-t", "s").stdout;
/** A left click on column `x` of line `y`, as a terminal reports it: the press, then its release (SGR, counted from 1). */
function click(x: number, y: number): void {
	type(`\x1b[<0;${x + 1};${y + 1}M`);
	type(`\x1b[<0;${x + 1};${y + 1}m`);
}

/** The text inside the dialog's frame as one line, without the dimmed view around it. */
function dialog(): string | undefined {
	const lines = screen().split("\n");
	const top = lines.findIndex((line) => line.includes("╭─"));
	const bottom = lines.findIndex((line) => line.includes("╰─"));
	if (top < 0 || bottom < top) return undefined;
	return lines.slice(top, bottom + 1).map((line) => /[╭│╰](.*)[╮│╯]/.exec(line)?.[1] ?? "").join(" ").replace(/\s+/g, " ");
}

async function waitFor<T>(what: string, check: () => T | undefined | false | null, timeoutMs = 20_000): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		hub.scan();
		const value = check();
		if (value) return value;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw new Error(`timed out waiting for ${what}; the TUI shows:\n${screen()}`);
}

/** The page once it shows every pattern and none of `absent`. */
function shows(what: string, patterns: RegExp[], absent: RegExp[] = [], timeoutMs?: number): Promise<string> {
	return waitFor(what, () => {
		const shown = screen();
		return patterns.every((pattern) => pattern.test(shown)) && !absent.some((pattern) => pattern.test(shown)) && shown;
	}, timeoutMs);
}

const dialogShows = (what: string, ...patterns: RegExp[]) => waitFor(what, () => {
	const text = dialog();
	return text !== undefined && patterns.every((pattern) => pattern.test(text)) && text;
});
const dialogCloses = () => waitFor("the dialog to close", () => dialog() === undefined);
/** What only the sessions page shows: the session table's header. */
const SESSIONS = /^ {3}SESSION +STATE +PLAN/m;

function screens(): string[] {
	let output: string;
	try { output = execFileSync("screen", ["-ls"], { env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); }
	catch (error) { output = String((error as { stdout?: string }).stdout ?? ""); }
	return [...output.matchAll(/^\s+(\d+\.\S+)\s/gm)].map((match) => match[1]);
}

let cleaned = false;
/** The TUI never quits on its own and pi outlives its launcher, so nothing of this run may be left behind. */
function cleanup(): void {
	if (cleaned) return;
	cleaned = true;
	hub.close();
	tmux("kill-server");
	for (const name of screens()) {
		try { execFileSync("screen", ["-S", name, "-X", "quit"], { env, stdio: "ignore" }); } catch {}
	}
	rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
process.once("exit", cleanup);
for (const name of ["SIGINT", "SIGTERM"] as const) process.on(name, () => process.exit(128 + osConstants.signals[name]));

before(async () => {
	assert.equal(spawnSync("tmux", ["-V"]).status, 0, "tmux must be on PATH");
	mkdirSync(agent, { recursive: true });
	mkdirSync(join(project, ".pi", "jobs"), { recursive: true });
	for (const dir of ["cache", "config", "data"]) mkdirSync(join(root, dir));
	for (const dir of ["run", "screens", "tmux"]) mkdirSync(join(root, dir), { mode: 0o700 });
	const jobs = join(project, ".pi", "jobs");
	writeFileSync(join(jobs, `${jobId}.json`), JSON.stringify({ jobId, name: "nightly-check", command: "make check", pid: 1, startedAt: new Date(Date.now() - 120_000).toISOString() }));
	writeFileSync(join(jobs, `${jobId}.guard.json`), JSON.stringify({ phase: "finished", rssLimitBytes: 6 * 1024 ** 3, peakRssBytes: 3 * 1024 ** 3, currentRssBytes: 0, terminationReason: null, finishedAt: new Date(Date.now() - 60_000).toISOString() }));
	writeFileSync(join(jobs, `${jobId}.exit`), "3\n");
	writeFileSync(join(jobs, `${jobId}.log`), `${Array.from({ length: 40 }, (_, index) => `check ${index + 1} ok`).join("\n")}\ncheck 41 FAILED: boom\n`);
	// What GatPi-Harness remembers about the project, as it saves it.
	const remembered = (id: string, type: string, title: string, content: string, source: string, minutes: number) => ({
		id, type, title, content, kind: "memory", tags: [], symbols: [], paths: [], createdAt: Date.now() - minutes * 60_000, updatedAt: Date.now() - minutes * 60_000, lastAccessedAt: Date.now() - minutes * 60_000, expiresAt: null,
		confidence: 0.8, verification: "verified", provenance: { source }, usageFrequency: 0, architectureWeight: 0.5, links: { episodic: [], semantic: [], procedural: [], strategic: [] }, supersedes: [], contradicts: [], speculative: false, metadata: {},
	});
	mkdirSync(join(project, ".pi", "cognitive-automation"));
	writeFileSync(join(project, ".pi", "cognitive-automation", "cognitive-memory.json"), JSON.stringify({ version: 1, lastConsolidatedAt: 0, audit: [], entries: [
		remembered("mem_goal", "strategic", "User objective", "Keep the nightly check green.", "pi-input", 5),
		remembered("mem_procedure", "procedural", "Nightly check procedure", "Run make check; retry a flaky check once before reporting it.", "user", 60),
		remembered("mem_turn", "episodic", "Assistant turn", "Explained why check 41 fails.", "pi-message", 90),
	] }));
	writeFileSync(join(agent, "settings.json"), JSON.stringify({
		extensions: [join(repo, "src/bridge/index.ts"), join(repo, "test/fixtures/scripted-provider.ts"), join(repo, "test/fixtures/roadmap-tree-publisher.ts")],
		defaultProvider: "dash-test",
		defaultModel: "scripted",
	}));
	const { path: screenrc, env: screenEnv } = screenConfig(env);
	execFileSync("screen", ["-c", screenrc, "-dmS", `pi-${label}`, "sh", "-c", 'cd "$1" && exec pi', "e2e", project], { env: screenEnv });
	pid = await waitFor("the bridge of the real pi", () => [...states.keys()][0], 30_000);
	// The machine as the TUI reads it. Its only process is this run's pi, as the kernel reports it, beside the two
	// files that say how long the machine has run, by which a process's times are read. The pi sessions of whoever
	// runs the test, and the jobs of their projects, are not in it. The memory and the load are this fixture's own,
	// 16 of 64 GiB and 4.2: the pages can only show those when this tree is what the TUI reads.
	mkdirSync(procRoot);
	for (const name of ["stat", "uptime", String(pid)]) symlinkSync(join("/proc", name), join(procRoot, name));
	writeFileSync(join(procRoot, "meminfo"), `MemTotal:       ${64 * 1024 ** 2} kB\nMemAvailable:   ${48 * 1024 ** 2} kB\n`);
	writeFileSync(join(procRoot, "loadavg"), "4.20 3.10 2.05 1/100 1\n");
	// One turn with a tool run, so the session has something to inspect.
	await hub.send(session(), { kind: "prompt", text: "shell echo hello-from-the-tool" });
	await waitFor("the turn to settle", () => session().phase === "idle" && session().lastSaid === "tool finished");

	const script = join(root, "run.sh");
	const exports = Object.entries(env).map(([name, value]) => `export ${name}=${quote(value as string)}`).join("\n");
	writeFileSync(script, `#!/bin/sh\n${exports}\ncd ${quote(repo)}\n${quote(process.execPath)} src/dashboard/main.ts\necho $? > ${quote(exitFile)}\n`);
	const started = tmux("-f", "/dev/null", "new-session", "-d", "-s", "s", "-x", "160", "-y", "50", `sh ${quote(script)}`);
	assert.equal(started.status, 0, `tmux failed: ${started.stderr}`);
	const slot = await waitFor("the session's live row with a slot", () => new RegExp(`^[▌ ]([1-9]) ${label} +[○◆]`, "m").exec(screen())?.[1]);
	press(slot);
	await waitFor("the session to be selected", () => new RegExp(`^▌${slot} ${label} `, "m").test(screen()));
});

after(cleanup);

test("the sessions page shows quotas and hosts in a few rows, and the selected session in the dock", async () => {
	const page = await shows("the dock of the selected session", [SESSIONS, /^ QUOTA +no logins/m, /^ HOST +● \S+ +cpu .*mem /m, new RegExp(`── \\d ${label} `), /^ SAID +tool finished/m, /ACTIVITY/, /✔ bash +echo hello-from-the-tool/]);
	assert.match(page.split("\n")[0], /pi-dash +sessions +detail ⏎ +jobs J +usage u +context K +roadmap o +swarm w +memories y/, "the title bar names each tab's key");
	assert.match(page, /ROADMAP 1\/4 · ⚠ 1 blocked/, "the roadmap around the current item is among the cards");
	assert.doesNotMatch(page, /COOLDOWN/);
	// The machine is the one the TUI was given in place of /proc: this run's pi is its only session, and its memory the fixture's.
	assert.deepEqual([...page.matchAll(/^[▌ ]\d (\S+) /gm)].map((row) => row[1]), [label], "of the pi sessions on this machine, only this run's is listed");
	await shows("the fixture's memory in the host row", [/^ HOST +● \S+ +cpu .*mem \S+ 16\/64G/m]);
});

test("a click on the machine among the hosts opens its details under its cell; a click beside them, or Esc, closes them", async () => {
	const lines = screen().split("\n");
	const y = lines.findIndex((line) => /^ HOST +● /.test(line));
	const x = lines[y].indexOf("●");
	click(x + 2, y);
	// What the machine is comes from the system itself; how full and how loaded it is, from the process tree the TUI was given.
	await dialogShows("the machine's details", /Host · \S+/, /LINK ● this machine/, /OS \S+/, /KERNEL \S+ \S+ · \S+/, /UPTIME \d+/, /\d+% of \d+ cores · load 4\.2/, /MEMORY \S+ 16\/64G · 25%/, /SESSIONS 1 open/, /TODAY/);
	const popup = screen().split("\n");
	assert.deepEqual([popup.findIndex((line) => line.includes("╭─")), popup[y + 1].indexOf("╭─")], [y + 1, x], "the popup's corner is under the cell's");
	click(2, y);
	await dialogCloses();
	click(x, y);
	await dialogShows("the details again", /Host · \S+/);
	press("Escape");
	await dialogCloses();
	await shows("the sessions page as it was", [SESSIONS, /^ HOST +● /m]);
});

test("the detail page lists the tool runs; the run under the cursor shows its arguments and output, and opens full screen", async () => {
	press("Enter");
	await shows("the tools workbench", [/TOOLS 1 · newest first · following/, /▌ ✔ bash +echo hello-from-the-tool/, /ARGUMENTS/, /"command": "echo hello-from-the-tool"/, /RESULT/, /│ hello-from-the-tool/], [SESSIONS]);
	press("Enter");
	await shows("the output pane to take the keys", [/· scrolling/]);
	press("Enter");
	await dialogShows("the whole run full screen", new RegExp(`bash · ${label}`), /ARGUMENTS \{ "command": "echo hello-from-the-tool" \} RESULT hello-from-the-tool/);
	press("Escape");
	await dialogCloses();
	press("Escape");
	await shows("the keys back on the list", [/TOOLS 1 /], [/· scrolling/]);
	press("G");
	await shows("the 30-minute charts", [/CPU cores · 30m/, /MEMORY · 30m/]);
	press("G");
	await shows("the trend rows again", [/CPU 30m/], [/CPU cores · 30m/]);
	assert.equal(session().prompts.length, 1, "inspecting sent nothing to the session");
});

test("] and [ walk the tabs; the roadmap page folds and jumps, and the context page looks at the session", async () => {
	press("]");
	await shows("the jobs page", [/Background work/], [/TOOLS 1 /]);
	press("]");
	await shows("the usage page", [/COST BY SESSION/]);
	press("]");
	const context = await shows("the context page", [/CONTEXT +open \d/, /CUMULATIVE \(open sessions\)/, new RegExp(`▌ ${label} `)]);
	assert.match(context, /COMPOSITION est\./, "the session under the cursor is looked at more closely");
	assert.match(context, /TOOL RESULTS est\. by tool[\s\S]*bash +\S+ +\d+ +1 /, "with what its bridge knows: its one tool result, by tool");
	press("]");
	await shows("the roadmap page", [new RegExp(`ROADMAP +\\d ${label} · live`), /^▌ ▶ 1 +Build/m, /⚠ 1\.1\.2 +Phone viewer blocked/, /↳ Waiting for dependency/, /outcomes \S+ 0\/2 · 1 blocked +workflow \S+ 1\/4/]);
	press("Left");
	await shows("the folded branch", [/^▌ ▶ 1 +Build ·+ 1\/2 ▸/m], [/Phone viewer/]);
	press("b");
	await shows("the blocked item, unfolded again", [/^▌ │ │ ⚠ 1\.1\.2 +Phone viewer blocked/m]);
	press("[");
	await shows("the context page again", [/CUMULATIVE \(open sessions\)/]);
	press("o");
	await shows("the roadmap by its key", [/ROADMAP +\d /]);
	press("o");
	await shows("the sessions again", [SESSIONS], [/ROADMAP +\d /]);
});

test("the jobs page lists the job the harness left in the project with its exit code, and shows its log", async () => {
	press("J");
	// The project's record is all the background work there is: no other session of this machine is in the TUI's process tree.
	const page = await shows("the ended job, read from its record", [/^ Background work +none running · 1 failed or stopped · 1 ended in 24h /m, new RegExp(`^▌✖ 1 ${label} +job +nightly-check +1m00s .* 3 make check`, "m"), /LOG +last \d+ lines/, /check 41 FAILED: boom/], [], 30_000);
	assert.match(page, new RegExp(`── nightly-check · ${jobId} · exit 3 1m\\d\\ds ago · took 1m00s`));
	assert.match(page, /MEMORY +peak 3\.0G of the 6\.0G limit/);
	press("Enter");
	await dialogShows("the log full screen, at its end", new RegExp(`log · nightly-check · ${jobId}`), /check 40 ok check 41 FAILED: boom/);
	press("Escape");
	await dialogCloses();
	press("f");
	await shows("the running filter", [/No running work/]);
	press("Escape");
	await shows("the sessions", [SESSIONS]);
});

test("the memories page lists what the harness remembers about the project, finds it by text and recalls it for a prompt", async () => {
	press("y");
	const page = await shows("the project's memories, newest first", [new RegExp(`^ Memories +\\d ${label} · \\S+ +3 memories · saved `, "m"), /^▌ strategic +User objective +5m\d\ds 0\.80 +— verified +pi-input +Keep the nightly check green\./m, /^  episodic +Assistant turn /m], [SESSIONS]);
	assert.match(page, /── User objective · mem_goal · strategic · verified ─/);
	assert.match(page, /^ TEXT +Keep the nightly check green\. *$/m, "the memory under the cursor in full");
	press("/");
	await dialogShows("the find dialog", /Find in the memories/);
	type("flaky retry");
	press("Enter");
	await shows("the one memory with both words", [/ 3 memories · 1 match /, /^ FIND +flaky retry *$/m, /^▌ procedural +Nightly check procedure /m], [/User objective/]);
	press("l");
	await dialogShows("the recall dialog", /Recall as a pi session would: a prompt/);
	type("why does the nightly check fail");
	press("Enter");
	const recalled = await shows("what a turn would recall for the prompt", [/^ RECALL why does the nightly check fail /m, / 2 recalled of the 2 scored · 3 memories /, /^▌ +1 0\.\d{3} \w+ /m, /^ SCORE +0\.\d{3} +semantic 0\.\d\d /m]);
	assert.doesNotMatch(recalled, /Assistant turn/, "a turn does not recall the session's own transcript");
	press("f");
	await shows("what /cognitive-memory recalls for it", [/ 3 recalled of the 3 scored /, /^ +\d 0\.\d{3} episodic +Assistant turn /m]);
	press("Enter");
	await dialogShows("the memory under the cursor full screen", /memory · .* · mem_/, /recall score +0\.\d{3}/);
	press("Escape");
	await dialogCloses();
	press("Escape");
	await shows("the list again, as it was found", [/^ FIND +flaky retry *$/m], [/^ RECALL /m]);
	press("Escape");
	await shows("the sessions", [SESSIONS]);
	assert.equal(session().prompts.length, 1, "the memories were only read");
});

test("h opens the hosts table, ? the help of every page, and q leaves the dashboard", async () => {
	press("h");
	await dialogShows("the hosts table, with the load and memory of the process tree the TUI was given", /Hosts/, /HOST +LINK +CPU +LOAD +CORES +MEMORY/, /● \S+ +this machine +\d+% 4\.2 \d+ \S+ 16\/64G /);
	press("Escape");
	await dialogCloses();
	press("?");
	await dialogShows("the help", /pi-dash help/, /PAGES +detail .* jobs .* usage .* context .* roadmap .* memories/);
	press("x");
	await dialogCloses();
	press("q");
	await waitFor("pi-dash to exit", () => existsSync(exitFile));
	assert.equal(readFileSync(exitFile, "utf8").trim(), "0");
	assert.equal(session().prompts.length, 1, "the session was only read");
});
