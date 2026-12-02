// Process data on Windows. POSIX reads /proc (manager/collectors/procs.ts); Windows has no such
// interface, so one long-lived PowerShell streams Win32_Process rows and the sampler reads the
// latest snapshot synchronously. The same query, for one pid, gives a process identity: its
// creation time, which a reused pid does not share.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import type { Socket } from "node:net";
import { createInterface } from "node:readline";

export interface WinProcess {
	pid: number;
	ppid: number;
	/** Executable name, such as `node.exe`. */
	name: string;
	commandLine: string;
	rssBytes: number;
	/** Kernel and user time, in 100 ns units. */
	cpuTicks: number;
	/** Creation time, epoch ms; 0 when Windows does not report it (protected processes). */
	startedAt: number;
}

/** How often the streamed snapshot is refreshed. The dashboard samples every two seconds. */
const STREAM_INTERVAL_MS = 1000;
const RESTART_MS = 1000;

/** One JSON array per line: an array literal is built by hand, because ConvertTo-Json unwraps a one-row array. */
const STREAM_SCRIPT = [
	"$ErrorActionPreference='SilentlyContinue'",
	`while ($true) {`,
	"  $items = Get-CimInstance -ClassName Win32_Process",
	"  $rows = foreach ($p in $items) {",
	"    $created = if ($p.CreationDate) { [int64]$p.CreationDate.ToFileTimeUtc() } else { [int64]0 }",
	"    [pscustomobject]@{ pid=[int]$p.ProcessId; ppid=[int]$p.ParentProcessId; name=[string]$p.Name; cmd=[string]$p.CommandLine; rss=[int64]$p.WorkingSetSize; cpu=[int64]$p.KernelModeTime + [int64]$p.UserModeTime; created=$created } | ConvertTo-Json -Compress",
	"  }",
	"  Write-Output ('[' + ($rows -join ',') + ']')",
	`  Start-Sleep -Milliseconds ${STREAM_INTERVAL_MS}`,
	"}",
].join("; ");

/** Windows FILETIME (100 ns since 1601) to epoch milliseconds. */
function fileTimeToEpochMs(value: number): number {
	return value > 0 ? value / 10_000 - 11_644_473_600_000 : 0;
}

interface Row {
	pid?: unknown;
	ppid?: unknown;
	name?: unknown;
	cmd?: unknown;
	rss?: unknown;
	cpu?: unknown;
	created?: unknown;
}

function row(value: Row): WinProcess | undefined {
	const pid = Number(value.pid);
	if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
	return {
		pid,
		ppid: Number(value.ppid) || 0,
		name: typeof value.name === "string" ? value.name : "",
		commandLine: typeof value.cmd === "string" ? value.cmd : "",
		rssBytes: Number(value.rss) || 0,
		cpuTicks: Number(value.cpu) || 0,
		startedAt: fileTimeToEpochMs(Number(value.created) || 0),
	};
}

/** A streamed table of this machine's processes. */
export class WindowsProcessTable {
	private rows = new Map<number, WinProcess>();
	private child: ChildProcess | undefined;
	private restart: NodeJS.Timeout | undefined;
	private stopped = false;

	start(): void {
		if (this.child || this.stopped) return;
		const child = spawn(
			"powershell.exe",
			["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", STREAM_SCRIPT],
			{ stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
		);
		this.child = child;
		// The sampler is a helper, never a reason to stay alive: a process that forgot `stop()` still exits.
		child.unref();
		(child.stdout as Socket).unref();
		const lines = createInterface({ input: child.stdout!, crlfDelay: Infinity });
		lines.on("line", (line) => {
			let parsed: unknown;
			try {
				parsed = JSON.parse(line);
			} catch {
				return;
			}
			if (!Array.isArray(parsed)) return;
			const next = new Map<number, WinProcess>();
			for (const value of parsed as Row[]) {
				const process = row(value);
				if (process) next.set(process.pid, process);
			}
			this.rows = next;
		});
		child.on("error", () => {});
		child.on("exit", () => {
			this.child = undefined;
			if (this.stopped) return;
			// A PowerShell that cannot start or that exits must not leave the sampler empty forever.
			this.restart = setTimeout(() => this.start(), RESTART_MS);
			this.restart.unref();
		});
	}

	stop(): void {
		this.stopped = true;
		if (this.restart) clearTimeout(this.restart);
		this.restart = undefined;
		this.child?.kill();
		this.child = undefined;
		this.rows = new Map();
	}

	snapshot(): Map<number, WinProcess> {
		return this.rows;
	}
}

/** Identity queries are cheap but spawn a process; the same pid is answered from a short cache. */
const IDENTITY_TTL_MS = 1000;
const identityCache = new Map<number, { at: number; value: string | null | undefined }>();

/**
 * `win32:<creation time>` while the process exists, undefined when it is gone, null when the
 * query itself failed and the answer is unknown.
 */
export function windowsProcessIdentity(pid: number): string | undefined | null {
	const cached = identityCache.get(pid);
	if (cached && Date.now() - cached.at < IDENTITY_TTL_MS) return cached.value;
	const script = `$p = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = ${pid}"; if ($p -and $p.CreationDate) { [int64]$p.CreationDate.ToFileTimeUtc() } else { '' }`;
	const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], {
		encoding: "utf8",
		timeout: 4000,
		windowsHide: true,
	});
	let value: string | undefined | null;
	if (result.error || result.status !== 0) value = null;
	else {
		const fileTime = result.stdout.trim();
		value = /^\d+$/.test(fileTime) ? `win32:${fileTime}` : undefined;
	}
	identityCache.set(pid, { at: Date.now(), value });
	return value;
}
