import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { ProcSampler } from "../src/manager/collectors/procs.ts";
import { ManagerRuntime } from "../src/manager/runtime.ts";
import { WORKSPACE_VERSION, workspaceClient, workspaceText } from "../src/manager/remote/workspace.ts";

test("an unpaired workspace request cannot open the dashboard stream", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "dash-no-workspace-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	await assert.rejects(promisify(execFile)(process.execPath, ["src/relay/main.ts", "workspace"], { env: { ...process.env, HOME: dir, USERPROFILE: dir }, timeout: 5000 }), (e: Error & { stdout: string; stderr: string }) => {
		assert.equal(e.stdout, "");
		assert.match(e.stderr, /Workspace request refused/);
		return true;
	});
});

test("no request content sent before capability negotiation", { skip: process.platform === "win32" }, async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "dash-workspace-"));
	const prior = process.env.PATH;
	t.after(() => { process.env.PATH = prior; rmSync(dir, { recursive: true, force: true }); });
	process.env.PATH = dir;
	const authorize = () => { throw new Error("should never authorize"); };
	for (const frame of [JSON.stringify({ body: { version: 1, operations: ["search"] } }), JSON.stringify({ body: { version: WORKSPACE_VERSION, operations: ["scan"] } }), "x".repeat(98000) + "xx".repeat(500)]) {
		writeFileSync(join(dir, "ssh"), `#!/bin/sh\nprintf '%s\\n' '${frame}'\n`, { mode: 0o700 });
		await assert.rejects(workspaceClient("test-host", "search", authorize, AbortSignal.timeout(3000)), /Incompatible workspace peer|frame too large|Invalid workspace frame/);
	}
	await assert.rejects(workspaceClient("-oProxyCommand", "inventory", authorize, AbortSignal.timeout(1000)), /approved SSH host/);
});

test("workspace pilot starts private bridge discovery without process, cgroup, GPU or provider polling", { skip: process.platform === "win32" }, async (t) => {
	const root = mkdtempSync(join(tmpdir(), "dash-pilot-"));
	const options = { workspacePilot: true, runtimeDir: join(root, "run"), agent: join(root, "agent"), cacheDir: join(root, "cache"), procRoot: join(root, "proc") };
	t.after(() => rmSync(root, { recursive: true, force: true }));
	assert.throws(() => new ManagerRuntime({ ...options, hosts: ["ordinary-host"] }), /pilot/);
	const runtime = new ManagerRuntime(options);
	const procs = t.mock.method(ProcSampler.prototype, "sample", () => { throw new Error("unexpected host sampling"); });
	const gpu = t.mock.method(runtime.gpu, "poll", async () => {});
	const quota = t.mock.method(runtime.quota, "refresh", async () => {});
	mkdirSync(options.runtimeDir);
	writeFileSync(join(options.runtimeDir, "4242.sock"), "not a pilot socket");
	const probes = t.mock.method(process, "kill", () => { throw new Error("unexpected PID probe"); });
	const bridges = t.mock.method(runtime.hub, "scan");
	t.mock.method(runtime.usage, "start", () => {});
	t.mock.method(runtime.usage, "scan", () => {});
	try {
		runtime.start();
		assert.equal(bridges.mock.callCount(), 1);
		assert.equal(probes.mock.callCount(), 0);
		assert.equal(procs.mock.callCount(), 0);
		assert.equal(gpu.mock.callCount(), 0);
		assert.equal(runtime.gpu.available, false);
		assert.equal(quota.mock.callCount(), 0);
		assert.equal(runtime.store.host, undefined);
	} finally {
		await runtime.close();
	}
});

test("workspace display keeps exact origins and never describes a disconnected copy as idle", () => {
	const text = workspaceText({ results: [
		{ project: "shop", key: "desk:one", host: "desk", label: "main", status: "complete", snapshot: { head: "abc", branch: "work", dirty: true }, sessions: [{ id: "unit" }] },
		{ project: "shop", key: "laptop:two", host: "laptop", label: "main", status: "unavailable" },
	], remaining: [], overlaps: [{ copies: ["desk:one", "laptop:two"], paths: ["src/cart.ts"] }] });
	assert.match(text, /desk:one.*\n.*work abc · dirty · sessions unit/);
	assert.match(text, /laptop:two · unavailable\n.*sessions unknown/);
	assert.match(text, /Possible overlap: desk:one \/ laptop:two\n  src\/cart.ts/);
});

test("workspace display marks presence-advertising copies and avoids an empty overlay", () => {
	const text = workspaceText({ results: [
		{ project: "shop", key: "desk:one", host: "desk", label: "main", status: "complete", snapshot: { head: "abc", branch: "work", dirty: false }, lastSeen: 1700000000000, presence: "active", sessions: [{ id: "live" }] },
	], remaining: [], overlaps: [] });
	assert.match(text, /desk:one · complete/);
	assert.match(text, /sessions live · observed 2023-11-14T22:13:20\.000Z · presence active/);
	assert.equal(workspaceText({ results: [], remaining: [], overlaps: [] }), "No approved workspace copies.");
});
