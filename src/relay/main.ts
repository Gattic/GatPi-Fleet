// pi-dash-relay: pi-dash starts it over ssh on a remote host. It serves that host's pi bridges,
// process samples, peeks, project, session and folder listings, launches, Git operations and project memories on stdin/stdout.
// `pi-dash-relay install` registers this package's bridge with the host's pi.
import { execFileSync } from "node:child_process";
import { mkdirSync, unlinkSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expandDirectory, listDirectories } from "../manager/actions/directories.ts";
import { GitCli } from "../manager/actions/git.ts";
import { launchSession } from "../manager/actions/launch.ts";
import { restartSession } from "../manager/actions/restart.ts";
import { readHardcopy, requestHardcopy } from "../manager/actions/peek.ts";
import { isProject, listProjects, listSessions } from "../manager/actions/sessions.ts";
import { BridgeHub, pidAlive, UncertainCommandError } from "../manager/collectors/bridges.ts";
import { Dismissals } from "../manager/dismissals.ts";
import { GpuMonitor } from "../manager/collectors/gpu.ts";
import { machineInfo } from "../manager/collectors/machine.ts";
import { createProcSampler } from "../manager/collectors/procs.ts";
import { openProjects } from "../manager/jobs/monitor.ts";
import { workLog, workRecords } from "../manager/jobs/records.ts";
import { changeMemory } from "../manager/memory/change.ts";
import { queryMemories } from "../manager/memory/query.ts";
import { ResponseIndex } from "../manager/memory/responses.ts";
import { openCwds, rowCwd, rowIncarnation, Store } from "../manager/model/store.ts";
import { agentDir, RecoveryJournal } from "../manager/recovery.ts";
import { noSessionDir } from "../manager/usage/no-session.ts";
import type { IndexUpdate } from "../manager/usage/types.ts";
import { UsageIndex, USAGE_RETENTION_MS } from "../manager/usage/usage-index.ts";
import { cacheDir, diffState, LineDecoder, PROTOCOL_VERSION, sameSession, type SessionState, socketDir } from "../protocol/index.ts";
import { chunkUsage, encodeRelay, GIT_METHODS, RELAY_VERSION, type RelayMessage, type RelayOp, type RelayOps, type RelayRequest } from "./protocol.ts";

type Handlers = { [K in RelayOp]: (params: RelayOps[K]["params"]) => RelayOps[K]["result"] | Promise<RelayOps[K]["result"]> };

/** A usage message stays well below the receiver's line limit however many files a first scan finds. */
const USAGE_MESSAGE_CHARS = 1024 * 1024;

function serve(): void {
	const dir = socketDir();
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const sessionRoot = join(agentDir(), "sessions");
	const recovery = new RecoveryJournal();
	const write = (message: RelayMessage) => process.stdout.write(encodeRelay(message));
	// The state last forwarded per bridge: later states go out as patches against it.
	const forwarded = new Map<number, SessionState>();
	const store = new Store(() => {});
	// This host's dismissals, which its local dashboard and gateway also write: a controller elsewhere
	// learns them through the sample below, and a dismissal it sends is recorded here for every controller.
	const dismissals = new Dismissals(join(dir, "dismissed"));
	let reportedDismissed = "";
	const hub = new BridgeHub(dir, {
		onState: (pid, state) => {
			store.setState(pid, state);
			const previous = forwarded.get(pid);
			forwarded.set(pid, state);
			write(previous ? { type: "patch", pid, changes: diffState(previous, state) } : { type: "snapshot", pid, state });
		},
		onBye: (pid, reason) => {
			store.bye(pid, reason);
			if (reason === "quit") store.dismiss(String(pid));
			write({ type: "bye", pid, reason });
		},
		onDisconnect: (pid) => {
			forwarded.delete(pid);
			const alive = pidAlive(pid);
			store.disconnect(pid, alive);
			if (!alive) store.dismiss(String(pid));
			write({ type: "disconnect", pid, alive });
		},
		onIncompatible: (pid, version) => write({ type: "incompatible", pid, version }),
	});
	// This host's usage, indexed a few milliseconds at a time so a first scan does not hold up the bridges. Updates go out as they
	// arrive: the first message replaces what an earlier relay of this host delivered.
	let firstUsage = true;
	let scanReported = false;
	const usage = new UsageIndex({
		sessionRoot,
		noSessionDir: noSessionDir(),
		cachePath: join(cacheDir(), "usage-index-relay.json"),
		retentionMs: USAGE_RETENTION_MS,
		onUpdate: (update: IndexUpdate) => {
			if (!firstUsage && !update.changed.length && !update.removed.length && (!update.scanned || scanReported)) return;
			scanReported ||= update.scanned;
			const messages = chunkUsage(update.changed, USAGE_MESSAGE_CHARS);
			messages.forEach((changed, index) => {
				const last = index === messages.length - 1;
				write({ type: "usage", reset: firstUsage, changed, removed: index === 0 ? update.removed : [], scanned: last && update.scanned });
				firstUsage = false;
			});
		},
	});
	// This host's session logs, read for the text of assistant turns while a dashboard views a project's memories here.
	const responses = new ResponseIndex({ sessionRoot, cachePath: join(cacheDir(), "responses-index-relay.json") });
	const sampler = createProcSampler();
	sampler.start?.();
	const gpu = new GpuMonitor();
	const git = new GitCli();
	const peeks = new Set<string>();
	const launchRows = () => {
		// Controller snapshots can lag. Recheck ownership on the host performing the mutation,
		// including processes whose bridge predates lifecycle tracking or is disconnected.
		hub.scan();
		store.applySample(sampler.sample(store.targets(), gpu.latest), gpu.latest, Date.now());
		// Unlike a dashboard, the relay needs only current owners, not an ever-growing exit history.
		for (const row of store.rows.values()) if (row.exitedAt !== undefined) store.dismiss(row.key);
		return store.ordered();
	};

	const handlers: Handlers = {
		command: async ({ target, command }) => {
			await hub.send(target, command);
			return null;
		},
		query: ({ target, query }) => hub.query(target, query),
		sample: ({ targets }) => {
			const sample = sampler.sample(targets, gpu.latest);
			const latest = gpu.latest;
			// Report the full set only when it changed, so a steady link does not repeat it every sample.
			const names = [...dismissals.names()].sort();
			const key = names.join(",");
			const dismissed = key === reportedDismissed ? undefined : names;
			reportedDismissed = key;
			return { resources: [...sample.resources], piProcesses: sample.piProcesses, interrupted: recovery.list(), host: sample.host, gpu: latest && { utilization: latest.utilization, memUsed: latest.memUsed, memTotal: latest.memTotal, names: latest.names }, dismissed };
		},
		peek: ({ pid, sty, window }) => {
			// The pid names a file in the private runtime directory.
			if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error(`invalid pid ${String(pid)}`);
			const file = join(dir, `peek-${pid}.txt`);
			peeks.add(file);
			const lines = readHardcopy(file) ?? null;
			try {
				unlinkSync(file);
			} catch {}
			requestHardcopy(sty, window, file);
			return lines;
		},
		projects: ({ live }) => listProjects(sessionRoot, live),
		sessions: ({ cwd }) => listSessions(sessionRoot, cwd, usage),
		directories: ({ path }) => {
			if (typeof path !== "string") throw new Error("invalid path");
			return listDirectories(path);
		},
		launch: ({ cwd, label, sessionFile, create, trustFolder }) => launchSession({ cwd: expandDirectory(cwd), label, sessionFile, create: create === true, trustFolder: trustFolder === true }, sessionFile ? launchRows() : [], dir),
		restart: ({ target }) => {
			const row = launchRows().find((row) => row.bridge && sameSession(row.bridge, target));
			if (!row) throw new Error("Session changed; refresh before restarting");
			return restartSession(row, hub, launchRows, dir);
		},
		recover: ({ instanceId }) => {
			const record = recovery.interrupted(instanceId);
			return launchSession({ cwd: record.cwd, label: record.name ?? "recovered", sessionFile: record.sessionFile }, launchRows(), dir);
		},
		dismissRecovery: ({ instanceId }) => { recovery.dismiss(instanceId); return null; },
		dismiss: ({ incarnation }) => {
			dismissals.add(incarnation);
			// A controller may dismiss a row the relay still holds as disconnected; drop it too.
			const row = [...store.rows.values()].find((row) => rowIncarnation(row) === incarnation);
			if (row) store.dismiss(row.key);
			return null;
		},
		work: ({ cwds }) => {
			if (!Array.isArray(cwds)) throw new Error("invalid projects");
			const open = openProjects(store.ordered()).get(undefined) ?? [];
			return cwds.filter((cwd) => open.includes(cwd)).flatMap((cwd) => workRecords(cwd, Date.now()));
		},
		workLog: ({ cwd, id, bytes }) => {
			// A relay reads job logs of its sessions' projects, and nothing else.
			if (!(openProjects(store.ordered()).get(undefined) ?? []).includes(cwd)) throw new Error("no open session in this project");
			return workLog(cwd, id, Number.isSafeInteger(bytes) ? bytes : 0);
		},
		memories: ({ cwd, query }) => {
			// A relay reads the memory of a project pi has run in on this host, and of nothing else.
			if (typeof cwd !== "string" || !isProject(sessionRoot, cwd, openCwds(store.ordered()))) throw new Error("pi has not run in this project on this host");
			return queryMemories(cwd, query, Date.now(), responses);
		},
		changeMemory: ({ cwd, change }) => {
			// Controller snapshots can lag: the sessions open in the project are looked for again here, where the change is made.
			const rows = launchRows();
			if (typeof cwd !== "string" || !isProject(sessionRoot, cwd, openCwds(rows))) throw new Error("pi has not run in this project on this host");
			return changeMemory(cwd, change, Date.now(), rows, async (row, command) => {
				if (!row.bridge) throw new Error("session has no bridge");
				await hub.send(row.bridge, command);
			});
		},
		git: ({ method, args }) => {
			if (!GIT_METHODS.includes(method)) throw new Error(`unknown git operation ${String(method)}`);
			return (git[method] as (...args: unknown[]) => Promise<unknown>).apply(git, args);
		},
	};

	const run = async (request: RelayRequest) => {
		try {
			const handler = handlers[request.op] as (params: unknown) => unknown;
			write({ type: "result", id: request.id, ok: true, value: await handler(request.params) });
		} catch (error) {
			write({ type: "result", id: request.id, ok: false, error: (error as Error).message || "relay request failed", uncertain: error instanceof UncertainCommandError || undefined });
		}
	};

	const scanUsage = () => usage.scan([...new Set([...usage.cwds(), ...store.ordered().flatMap((row) => rowCwd(row) ?? [])])]);
	const timers = [setInterval(() => hub.scan(), 1000), setInterval(() => void gpu.poll(), 5000), setInterval(scanUsage, 15_000)];
	// pi-dash ends the ssh session when it quits or loses the host; stdin closes then.
	const stop = () => {
		for (const timer of timers) clearInterval(timer);
		sampler.close();
		hub.close();
		usage.close();
		responses.close();
		for (const file of peeks) {
			try {
				unlinkSync(file);
			} catch {}
		}
		process.exit(0);
	};
	const decoder = new LineDecoder();
	process.stdin.setEncoding("utf8");
	process.stdin.on("data", (chunk: string) => {
		let requests: unknown[];
		try {
			requests = decoder.push(chunk);
		} catch {
			return stop();
		}
		for (const request of requests) void run(request as RelayRequest);
	});
	process.stdin.on("end", stop);
	process.on("SIGTERM", stop);
	process.on("SIGHUP", stop);
	// pi-dash disconnects when stdout closes; a write error then is expected.
	process.stdout.on("error", stop);

	write({ type: "hello", version: RELAY_VERSION, bridge: PROTOCOL_VERSION, hostname: hostname(), machine: machineInfo() });
	hub.scan();
	void gpu.poll();
	usage.start();
	scanUsage();
}

if (process.argv[2] === "workspace" && process.argv.length === 3) {
	try {
		const { serveWorkspace } = await import("../manager/remote/workspace.ts");
		await serveWorkspace();
	} catch {
		process.stderr.write("Workspace request refused or unavailable\n");
		process.exitCode = 1;
	}
} else if (process.argv[2] === "install") {
	execFileSync("pi", ["install", dirname(dirname(dirname(fileURLToPath(import.meta.url))))], { stdio: "inherit" });
} else if (process.argv.length > 2) {
	process.stderr.write("usage: pi-dash-relay [install|workspace]\n");
	process.exit(2);
} else {
	serve();
}
