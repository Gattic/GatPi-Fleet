// The parts of the platform split that are pure: command-line splitting, background recognition,
// WSL host commands, endpoint naming and remote-path rules. What needs a real Windows runs on the
// Windows CI job; these run everywhere.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { detectBackground, splitCommandLine } from "../src/manager/collectors/background.ts";
import { endpointPath, hostPath, pidFromEndpoint, WINDOWS } from "../src/platform/index.ts";
import { isWslHost, relayCommand, remoteCommand, validHostName } from "../src/manager/remote/hosts.ts";

test("a Windows command line splits into arguments, keeping quoted paths whole", () => {
	assert.deepEqual(
		splitCommandLine('"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\me\\AppData\\Local\\pi\\cli.js" --mode rpc --session-dir "C:\\work\\.pi\\subagents\\rpc-sessions\\s1"'),
		["C:\\Program Files\\nodejs\\node.exe", "C:\\Users\\me\\AppData\\Local\\pi\\cli.js", "--mode", "rpc", "--session-dir", "C:\\work\\.pi\\subagents\\rpc-sessions\\s1"],
	);
	assert.deepEqual(splitCommandLine("  node   a  "), ["node", "a"]);
});

test("a job supervisor and an RPC subagent are recognized from either platform's command line", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-dash-background-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const jobs = join(root, ".pi", "jobs");
	mkdirSync(jobs, { recursive: true });
	writeFileSync(join(jobs, "job-1.json"), JSON.stringify({ name: "build the site", command: "npm run build" }));
	const job = detectBackground(["node", join(root, ".pi", "jobs", "managed-job-supervisor.js"), join(jobs, "job-1.launch.json")], 42);
	assert.deepEqual(job, { kind: "job", id: "job-1", label: "build the site", detail: "npm run build", startedAt: 42 });
	// A Windows-shaped command line still names the job; its record is only readable on Windows.
	const windowsJob = detectBackground([join(root, ".pi", "jobs", "managed-job-supervisor.js").replace(/\//g, "\\"), join(jobs, "job-1.launch.json").replace(/\//g, "\\")], 42);
	assert.equal(windowsJob?.id, "job-1");

	const sessionDir = join(root, ".pi", "subagents", "rpc-sessions", "agent-1");
	mkdirSync(sessionDir, { recursive: true });
	mkdirSync(join(root, ".pi", "subagents", "records"), { recursive: true });
	writeFileSync(join(root, ".pi", "subagents", "records", "agent-1.json"), JSON.stringify({ role: "reviewer", task: "check the diff" }));
	const subagent = detectBackground(["node", "cli.js", "--mode", "rpc", "--session-dir", sessionDir], 7);
	assert.deepEqual(subagent, { kind: "subagent", id: "agent-1", label: "reviewer", detail: "check the diff", startedAt: 7 });
	assert.equal(detectBackground(["node", "cli.js", "--mode", "json"], 0), undefined);
});

test("a WSL distribution is a host name, reached through wsl.exe rather than ssh", () => {
	assert.equal(validHostName("wsl:Ubuntu"), true);
	assert.equal(validHostName("wsl:Ubuntu-24.04"), true);
	assert.equal(validHostName("wsl:"), false);
	assert.equal(validHostName("wsl:../x"), false);
	assert.equal(validHostName("box00"), true);
	assert.equal(isWslHost("wsl:Ubuntu"), true);
	assert.equal(isWslHost("box00"), false);
	assert.deepEqual(remoteCommand("wsl:Ubuntu", ["hostname"]), ["wsl.exe", "-d", "Ubuntu", "--", "bash", "-lc", 'cd "$HOME" && hostname']);
	assert.deepEqual(relayCommand("wsl:Ubuntu", ["install"]), ["wsl.exe", "-d", "Ubuntu", "--", "bash", "-lc", 'cd "$HOME" && .local/share/pi-dash/bin/pi-dash-relay install']);
	assert.deepEqual(relayCommand("box00", ["install"]).slice(0, 2), ["ssh", "-T"]);
});

test("an endpoint names its pid, and a remote path follows POSIX rules on every platform", () => {
	const path = endpointPath(4321, "/run/pi-dash");
	assert.equal(WINDOWS ? path.startsWith("\\\\.\\pipe\\pi-dash-") : path.endsWith("/4321.sock"), true);
	assert.equal(pidFromEndpoint(WINDOWS ? "pi-dash-someone-4321" : "4321.sock"), WINDOWS ? undefined : 4321);
	assert.equal(hostPath.basename("/home/me/project"), "project");
});
