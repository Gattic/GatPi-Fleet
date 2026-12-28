// Shared, terminal-independent view of this machine and the remote hosts. Each client owns its lifecycle.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { cacheDir, socketDir } from "../protocol/index.ts";
import { launchSession } from "./actions/launch.ts";
import { restartSession } from "./actions/restart.ts";
import { agentDir, RecoveryJournal, type InterruptedSession } from "./recovery.ts";
import { ContextWindows } from "./context/windows.ts";
import { BridgeHub, pidAlive } from "./collectors/bridges.ts";
import { GpuMonitor } from "./collectors/gpu.ts";
import { type MachineInfo, machineInfo } from "./collectors/machine.ts";
import { createProcSampler, type Sampler } from "./collectors/procs.ts";
import { QuotaMonitor } from "./collectors/quota.ts";
import { Dismissals, dismissalName } from "./dismissals.ts";
import { WorkMonitor } from "./jobs/monitor.ts";
import { changeMemory, type MemoryChange } from "./memory/change.ts";
import { MemoryMonitor, type MemoryTarget } from "./memory/monitor.ts";
import type { MemoryRow } from "./memory/query.ts";
import { ResponseIndex } from "./memory/responses.ts";
import { hostRows, rowCwd, rowIncarnation, rowLabel, SAMPLE_MS, type SessionRow, Store } from "./model/store.ts";
import { Network } from "./network.ts";
import { relayCommand } from "./remote/hosts.ts";
import { RemoteHost } from "./remote/host.ts";
import { noSessionDir } from "./usage/no-session.ts";
import { UsageIndex, USAGE_RETENTION_MS } from "./usage/usage-index.ts";

export class ManagerRuntime {
	readonly sessionRoot: string;
	readonly runtimeDir: string;
	readonly cacheDir: string;
	readonly store: Store;
	readonly hub: BridgeHub;
	readonly network: Network;
	readonly gpu = new GpuMonitor();
	/** What this machine is. */
	readonly machine: MachineInfo = machineInfo();
	readonly quota: QuotaMonitor;
	readonly usage: UsageIndex;
	readonly windows = new ContextWindows();
	/** Background work of the open sessions' projects; read only while a viewer polls it. */
	readonly work: WorkMonitor;
	/** What the harness remembers about a project; read only while a viewer polls it. */
	readonly memories: MemoryMonitor;
	readonly recovery: RecoveryJournal;
	private interrupted: InterruptedSession[] = [];
	/** This machine's session logs, read for the text of assistant turns while the memories are viewed. */
	private readonly responses: ResponseIndex;
	private readonly dismissals: Dismissals;
	private readonly sampler?: Sampler;
	private readonly listeners = new Set<() => void>();
	/** Remote hosts with a sample request in flight. */
	private readonly sampling = new Set<string>();
	private timers: NodeJS.Timeout[] = [];

	/**
	 * `hosts`: remote hosts (hosts.json names) whose sessions to include; `relay` starts a host's relay (ssh by default);
	 * `procRoot`: where this machine's processes are read (/proc by default).
	 * `workspacePilot`: discover sessions through the isolated bridge directory only.
	 */
	constructor(options: { agent?: string; runtimeDir?: string; cacheDir?: string; cacheName?: string; procRoot?: string; workspacePilot?: boolean; hosts?: readonly string[]; relay?: (host: string) => readonly string[] } = {}) {
		const agent = options.agent ?? agentDir();
		if (options.workspacePilot) {
			if (options.hosts?.length) throw new Error("Workspace pilot cannot subscribe to dashboard hosts");
			this.gpu.available = false;
		} else {
			this.sampler = createProcSampler({ procRoot: options.procRoot });
		}
		this.sessionRoot = join(agent, "sessions");
		this.recovery = new RecoveryJournal(agent, options.workspacePilot ? () => null : undefined);
		this.runtimeDir = options.runtimeDir ?? socketDir();
		this.cacheDir = options.cacheDir ?? cacheDir();
		this.store = new Store(() => this.changed());
		this.dismissals = new Dismissals(join(this.runtimeDir, "dismissed"));
		this.hub = new BridgeHub(this.runtimeDir, {
			onState: (pid, state) => this.store.setState(pid, state),
			onBye: (pid, reason) => this.store.bye(pid, reason),
			onDisconnect: (pid) => this.store.disconnect(pid, this.sampler ? pidAlive(pid) : false),
			onIncompatible: (pid, version) => this.store.incompatible(pid, version),
		}, { workspacePilot: options.workspacePilot });
		const remotes = new Map(
			(options.hosts ?? []).map((name) => [
				name,
				new RemoteHost(name, {
					onState: (pid, state) => this.store.setState(pid, state, name),
					onBye: (pid, reason) => this.store.bye(pid, reason, name),
					onDisconnect: (pid, alive) => this.store.disconnect(pid, alive, name),
					onIncompatible: (pid, version) => this.store.incompatible(pid, version, name),
					onUsage: (delta) => {
						this.usage.applyRemote(name, delta);
						this.changed();
					},
					onLost: () => this.store.hostLost(name),
				}, (options.relay ?? relayCommand)(name)),
			]),
		);
		this.network = new Network(this.hub, remotes);
		this.work = new WorkMonitor({ store: this.store, remotes }, () => this.changed());
		this.responses = new ResponseIndex({
			sessionRoot: this.sessionRoot,
			cachePath: join(this.cacheDir, "responses-index.json"),
			onUpdate: () => {
				this.memories.refresh();
				this.changed();
			},
		});
		this.memories = new MemoryMonitor(remotes, this.responses, () => this.changed());
		this.quota = new QuotaMonitor(join(agent, "multi-login-state.json"), join(agent, "auth.json"));
		this.usage = new UsageIndex({ sessionRoot: this.sessionRoot, noSessionDir: noSessionDir(), cachePath: join(this.cacheDir, options.cacheName ?? "usage-index.json"), retentionMs: USAGE_RETENTION_MS, onUpdate: () => this.changed() });
	}

	/** Offline hosts offer no actionable recovery until their process identities can be checked. */
	interruptedSessions(): InterruptedSession[] {
		return [...this.interrupted, ...[...this.network.remotes.values()].flatMap((remote) =>
			remote.status.kind === "online" ? remote.interrupted.map((entry) => ({ ...entry, host: remote.name })) : [])];
	}

	async resumeInterrupted(entry: InterruptedSession): Promise<string> {
		if (entry.host !== undefined) return this.network.remote(entry.host).request("recover", { instanceId: entry.instanceId });
		const current = this.recovery.interrupted(entry.instanceId);
		this.hub.scan();
		this.sampleLocal();
		return launchSession({ cwd: current.cwd, label: current.name ?? "recovered", sessionFile: current.sessionFile }, hostRows(this.store.ordered(), undefined), this.runtimeDir);
	}

	async dismissInterrupted(entry: InterruptedSession): Promise<void> {
		// The suggestion names one run, identified on its own host without the host prefix.
		const incarnation = `${entry.pid}:${entry.sessionId}:${entry.instanceId}`;
		if (entry.host !== undefined) {
			const remote = this.network.remote(entry.host);
			await remote.request("dismissRecovery", { instanceId: entry.instanceId });
			// Record it on the host, where its relay reports it to every controller.
			await remote.dismiss(incarnation);
			this.dismissals.add(`${entry.host}:${incarnation}`);
		} else {
			this.recovery.dismiss(entry.instanceId);
			// Record it even where this process has no row for it, so other controllers release theirs.
			this.dismissals.add(incarnation);
		}
		const row = [...this.store.rows.values()].find((row) => row.host === entry.host && row.bridge?.instanceId === entry.instanceId);
		if (row?.exitedAt !== undefined) this.forgetRow(row);
		this.interrupted = this.recovery.list();
		const remote = entry.host === undefined ? undefined : this.network.remotes.get(entry.host);
		if (remote) remote.interrupted = remote.interrupted.filter((record) => record.instanceId !== entry.instanceId);
		this.changed();
	}

	/**
	 * Changes what the harness remembers about a project, on the project's host: in the copy of every session open
	 * there, or in the file when there is none. Resolves to the memory as it will be listed, null for a removal.
	 */
	async changeMemory(target: MemoryTarget, change: MemoryChange): Promise<MemoryRow | null> {
		if (target.host !== undefined) return this.network.remote(target.host).request("changeMemory", { cwd: target.cwd, change });
		// A session that started a moment ago holds a copy too: look for the project's sessions again before changing anything.
		this.hub.scan();
		this.sampleLocal();
		return changeMemory(target.cwd, change, Date.now(), hostRows(this.store.ordered(), undefined), async (row, command) => {
			if (!row.bridge) throw new Error("session has no bridge");
			await this.hub.send(row.bridge, command);
		});
	}

	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private changed(): void { for (const listener of this.listeners) listener(); }

	/** Starts the saved conversation of an exited session again and replaces its row with the new run. */
	async resume(row: SessionRow): Promise<void> {
		if (row.exitedAt === undefined) throw new Error("Only exited sessions can be resumed");
		const state = row.bridge;
		if (!state?.sessionFile) throw new Error("Resume requires a saved conversation");
		const { host, slot, key } = row;
		const options = { cwd: state.cwd, label: rowLabel({ ...row, host: undefined }), sessionFile: state.sessionFile };
		const screen = host === undefined
			? launchSession(options, hostRows(this.store.ordered(), undefined), this.runtimeDir)
			: await this.network.remote(host).request("launch", options);
		this.store.expectLaunch(screen, slot, key, host);
	}

	async restart(row: SessionRow): Promise<void> {
		if (!row.bridge) throw new Error("Session has no bridge");
		const { host, slot, key } = row;
		const screen = host === undefined
			? await restartSession(row, this.hub, () => {
				this.sampleLocal();
				return hostRows(this.store.ordered(), undefined);
			}, this.runtimeDir)
			: await this.network.remote(host).request("restart", { target: { pid: row.pid, sessionId: row.bridge.sessionId, instanceId: row.bridge.instanceId } }, 25_000);
		this.store.expectLaunch(screen, slot, key, host);
	}

	/** Removes an exited session's row here, in this machine's other pi-dash processes and in the gateway. */
	async dismiss(row: SessionRow): Promise<void> {
		// The store reuses row objects when a PID is reused; retain the requested incarnation.
		row = { ...row };
		if (row.exitedAt === undefined) throw new Error(`${rowLabel(row)} is still running`);
		if (row.bridge && row.exitReason !== "quit") {
			if (row.host === undefined) this.recovery.dismiss(row.bridge.instanceId);
			else await this.network.remote(row.host).request("dismissRecovery", { instanceId: row.bridge.instanceId });
		}
		// The run's own host records the dismissal, so every controller (including a gateway on another
		// machine) releases it. An unreachable host keeps it until its link returns.
		if (row.host !== undefined) await this.network.remote(row.host).dismiss(rowIncarnation({ ...row, host: undefined }));
		this.interrupted = this.recovery.list();
		const remote = row.host === undefined ? undefined : this.network.remotes.get(row.host);
		if (remote) remote.interrupted = remote.interrupted.filter((record) => record.instanceId !== row.bridge?.instanceId);
		this.forgetRow(row);
	}

	private forgetRow(row: SessionRow): void {
		const incarnation = rowIncarnation(row);
		this.dismissals.add(incarnation);
		const current = this.store.rows.get(row.key);
		if (current?.exitedAt !== undefined && rowIncarnation(current) === incarnation) this.store.dismiss(row.key);
	}

	/**
	 * Removes the rows that another pi-dash process dismissed: this machine's own, or one recorded on a
	 * remote host and reported by its relay. A run this process has not marked exited yet (a remote
	 * host's link dropped before its bye arrived) is released too; a connected session is running, so a
	 * dismissal never hides it.
	 */
	releaseDismissed(): void {
		const candidates = [...this.store.rows.values()].filter((row) => !row.connected);
		if (!candidates.length) return;
		const local = this.dismissals.names();
		for (const row of candidates) {
			// This machine's files name the row as its store does; a host's files and report name its own run
			// without the host prefix.
			const hostDismissed = row.host === undefined ? undefined : this.network.remotes.get(row.host)?.dismissed;
			if (local.has(dismissalName(rowIncarnation(row))) || hostDismissed?.has(dismissalName(rowIncarnation({ ...row, host: undefined })))) this.store.dismiss(row.key);
		}
	}

	private sampleLocal(): void {
		if (this.sampler) this.store.applySample(this.sampler.sample(this.store.targets(), this.gpu.latest), this.gpu.latest, Date.now());
	}

	start(): void {
		if (this.timers.length) throw new Error("manager already started");
		mkdirSync(this.runtimeDir, { recursive: true, mode: 0o700 });
		const sample = () => {
			this.interrupted = this.recovery.list();
			this.sampleLocal();
			for (const remote of this.network.remotes.values()) this.sampleRemote(remote);
		};
		const slow = () => { void this.quota.refresh().then(() => this.changed()); void this.gpu.poll(); };
		// This machine's session files; each remote host's relay indexes its own and pushes the result.
		const usage = () => this.usage.scan([...new Set([...this.usage.cwds(), ...hostRows(this.store.ordered(), undefined).flatMap((row) => rowCwd(row) ?? [])])]);
		for (const remote of this.network.remotes.values()) remote.start();
		this.sampler?.start?.();
		this.hub.scan();
		// An empty procRoot cannot constrain cgroup or GPU process discovery.
		// In the pilot do not start those collectors or their periodic refreshes.
		if (this.sampler) {
			sample();
			slow();
			void this.windows.load();
			this.timers.push(setInterval(sample, SAMPLE_MS), setInterval(slow, 5000));
		}
		this.usage.start();
		usage();
		this.timers.push(
			setInterval(() => { this.hub.scan(); this.releaseDismissed(); this.store.tick(Date.now()); this.changed(); }, 1000),
			setInterval(usage, 15_000),
		);
	}

	async close(): Promise<void> {
		for (const timer of this.timers) clearInterval(timer);
		this.timers = [];
		this.listeners.clear();
		this.sampler?.close();
		this.hub.close();
		for (const remote of this.network.remotes.values()) remote.close();
		this.usage.close();
		this.responses.close();
		await this.quota.close();
	}

	private sampleRemote(remote: RemoteHost): void {
		if (remote.status.kind !== "online" || this.sampling.has(remote.name)) return;
		this.sampling.add(remote.name);
		const targets = this.store.targets(remote.name);
		remote
			.sample(targets)
			.then(
				(sample) => this.store.applyRemoteSample(remote.name, sample, targets, Date.now()),
				// A lost link shows in the host's status; its sessions were marked by onLost.
				() => {},
			)
			.finally(() => this.sampling.delete(remote.name));
	}
}
