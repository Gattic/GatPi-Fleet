// Windows process sampler: the same per-session split as the /proc sampler (CPU, memory and GPU
// memory per pi session, direct and indirect), from one streamed Win32_Process table.
//
// What Windows does not give: a process's environment (so a detached process cannot be attributed
// to a session by PI_SESSION_ID; only its parent tree can) and its working directory (so a pi
// without a bridge shows no project). Both are stated limits, not silent guesses.
import { cpus, freemem, totalmem } from "node:os";
import { basename } from "node:path";
import { WindowsProcessTable, type WinProcess } from "../../platform/processes.ts";
import { detectBackground, splitCommandLine, type BackgroundInfo } from "./background.ts";
import type { Consumer, HostSample, PiProcess, ResourceSample, Sample, SampleTarget, Sampler } from "./procs.ts";
import type { GpuSample } from "./gpu.ts";

const TOP_CONSUMERS = 6;
/** A pi process: its bundle, whether installed globally or linked from a source checkout. */
const PI_ENTRY = /[\\/](?:pi-)?coding-agent[\\/]dist[\\/]bundle[\\/]cli\.js/;
/** One-shot and headless runs are not interactive sessions. */
const NON_INTERACTIVE = new Set(["--mode", "-p", "--print", "--version", "--help"]);

function isInteractivePi(process: WinProcess): boolean {
	if (!PI_ENTRY.test(process.commandLine)) return false;
	const args = splitCommandLine(process.commandLine);
	return !args.some((arg) => NON_INTERACTIVE.has(arg));
}

export class WindowsProcSampler implements Sampler {
	private readonly table = new WindowsProcessTable();
	private prev = new Map<number, { cpuTicks: number; startedAt: number }>();
	private prevAt = 0;
	private prevHost: { idle: number; total: number } | undefined;
	private readonly backgroundCache = new Map<string, BackgroundInfo | null>();

	/** The streamed table starts with the manager, not with the sampler, so that building one costs no process. */
	start(): void {
		this.table.start();
	}

	close(): void {
		this.table.stop();
	}

	sample(targets: readonly SampleTarget[], gpu: GpuSample | undefined): Sample {
		const procs = this.table.snapshot();
		const now = Date.now();
		const elapsed = this.prevAt === 0 ? 0 : Math.max(0.001, (now - this.prevAt) / 1000);

		const children = new Map<number, number[]>();
		for (const process of procs.values()) {
			const list = children.get(process.ppid);
			if (list) list.push(process.pid);
			else children.set(process.ppid, [process.pid]);
		}
		const descendantsOf = (root: number): Set<number> => {
			const found = new Set<number>();
			const stack = [...(children.get(root) ?? [])];
			while (stack.length) {
				const pid = stack.pop() as number;
				if (found.has(pid)) continue;
				found.add(pid);
				stack.push(...(children.get(pid) ?? []));
			}
			return found;
		};

		/** CPU cores used since the previous sample. Windows reports each process's own time only. */
		const cpuOf = (process: WinProcess): number => {
			if (elapsed === 0) return 0;
			const previous = this.prev.get(process.pid);
			const ticks = previous && previous.startedAt === process.startedAt ? process.cpuTicks - previous.cpuTicks : process.cpuTicks;
			return Math.max(0, ticks) / 1e7 / elapsed;
		};
		const labelOf = (process: WinProcess): string => {
			const args = splitCommandLine(process.commandLine);
			const program = args[0] ? basename(args[0]) : process.name;
			return [program, ...args.slice(1)].join(" ").slice(0, 80) || process.name;
		};
		const backgroundOf = (process: WinProcess): BackgroundInfo | undefined => {
			const key = `${process.pid}:${process.startedAt}`;
			const cached = this.backgroundCache.get(key);
			if (cached !== undefined) return cached ?? undefined;
			const work = detectBackground(splitCommandLine(process.commandLine), process.startedAt);
			if (!work) {
				this.backgroundCache.set(key, null);
				return undefined;
			}
			if (work.kind === "job" && work.label === work.id) return work;
			this.backgroundCache.set(key, work);
			return work;
		};

		const resources = new Map<string, ResourceSample>();
		for (const target of targets) {
			const root = procs.get(target.pid);
			if (!root) continue;
			const tree = descendantsOf(target.pid);
			const members = [root, ...[...tree].map((pid) => procs.get(pid)).filter((value): value is WinProcess => Boolean(value))];
			const consumers: Consumer[] = [];
			const background: Array<BackgroundInfo & { cpu: number; rss: number }> = [];
			let indirectCpu = 0;
			let indirectMem = 0;
			for (const member of members) {
				const cpu = cpuOf(member);
				if (member !== root) {
					indirectCpu += cpu;
					indirectMem += member.rssBytes;
				}
				consumers.push({ kind: "process", label: labelOf(member), cpu, rss: member.rssBytes });
				const work = backgroundOf(member);
				if (work) {
					// A job supervisor's own RSS says little about the command it owns; report its subtree.
					let workCpu = cpu;
					let workMem = member.rssBytes;
					for (const pid of descendantsOf(member.pid)) {
						const child = procs.get(pid);
						if (!child) continue;
						workCpu += cpuOf(child);
						workMem += child.rssBytes;
					}
					background.push({ ...work, cpu: workCpu, rss: workMem });
				}
			}
			const directCpu = cpuOf(root);
			consumers.push({ kind: "self", label: "pi (self)", cpu: directCpu, rss: root.rssBytes });
			consumers.sort((a, b) => b.cpu - a.cpu || b.rss - a.rss);

			let directGpuMem = 0;
			let indirectGpuMem = 0;
			for (const [pid, bytes] of gpu?.processes ?? []) {
				if (pid === target.pid) directGpuMem += bytes;
				else if (tree.has(pid)) indirectGpuMem += bytes;
			}

			resources.set(target.key, {
				directCpu,
				indirectCpu,
				directMem: root.rssBytes,
				indirectMem,
				directGpuMem,
				indirectGpuMem,
				consumers: consumers.slice(0, TOP_CONSUMERS),
				childProcesses: tree.size,
				background: background.sort((a, b) => a.startedAt - b.startedAt),
			});
		}

		const next = new Map<number, { cpuTicks: number; startedAt: number }>();
		for (const process of procs.values()) next.set(process.pid, { cpuTicks: process.cpuTicks, startedAt: process.startedAt });
		this.prev = next;
		this.prevAt = now;
		for (const key of this.backgroundCache.keys()) {
			const pid = Number(key.split(":")[0]);
			const process = procs.get(pid);
			if (!process || `${process.pid}:${process.startedAt}` !== key) this.backgroundCache.delete(key);
		}

		const piProcesses: PiProcess[] = [];
		for (const process of procs.values()) {
			if (!isInteractivePi(process)) continue;
			let ancestor = procs.get(process.ppid);
			let nested = false;
			while (ancestor && ancestor.pid > 4) {
				if (isInteractivePi(ancestor)) {
					nested = true;
					break;
				}
				ancestor = procs.get(ancestor.ppid);
			}
			if (nested) continue;
			// The working directory of another process is not readable on Windows; a bridged session
			// has one from its bridge, and a session without one shows no project.
			piProcesses.push({ pid: process.pid, startedAt: process.startedAt });
		}

		return { resources, piProcesses, host: this.hostSample() };
	}

	private hostSample(): HostSample {
		const times = cpus().map((cpu) => cpu.times);
		let total = 0;
		let idle = 0;
		for (const time of times) {
			total += time.user + time.nice + time.sys + time.idle + time.irq;
			idle += time.idle;
		}
		let cpu = 0;
		if (this.prevHost && total > this.prevHost.total) {
			cpu = 1 - (idle - this.prevHost.idle) / (total - this.prevHost.total);
		}
		this.prevHost = { idle, total };
		const memTotal = totalmem();
		return {
			cpu,
			cores: times.length || 1,
			memUsed: memTotal - freemem(),
			memTotal,
			// Windows has no load average; the dashboard's CPU gauge comes from `cpu`.
			load1: 0,
		};
	}
}
