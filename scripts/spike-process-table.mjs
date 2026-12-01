#!/usr/bin/env node
// Spike S2 for the Windows plan (M0.6): the cost of reading process data the way the Windows
// sampler does, one PowerShell streaming Win32_Process rows.
//
//   node scripts/spike-process-table.mjs [seconds]
//
// Prints the rows per sample, the interval between samples, and how much CPU and memory the
// PowerShell process itself used while sampling. The plan decides go or no-go from these figures
// against the /proc sampler, which reads files and starts nothing.
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";

const WINDOWS = process.platform === "win32";
const seconds = Math.max(1, Number(process.argv[2] ?? 10));
const intervalMs = 1000;

const script = [
	"$ErrorActionPreference='SilentlyContinue'",
	"while ($true) {",
	"  $rows = foreach ($p in Get-CimInstance -ClassName Win32_Process) {",
	"    $created = if ($p.CreationDate) { [int64]$p.CreationDate.ToFileTimeUtc() } else { [int64]0 }",
	"    [pscustomobject]@{ pid=[int]$p.ProcessId; ppid=[int]$p.ParentProcessId; cmd=[string]$p.CommandLine; rss=[int64]$p.WorkingSetSize; cpu=[int64]$p.KernelModeTime + [int64]$p.UserModeTime; created=$created } | ConvertTo-Json -Compress",
	"  }",
	"  Write-Output ('[' + ($rows -join ',') + ']')",
	`  Start-Sleep -Milliseconds ${intervalMs}`,
	"}",
].join("; ");

function powershell(script) {
	const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], { encoding: "utf8" });
	return result.status === 0 ? result.stdout.trim() : "";
}

if (!WINDOWS) {
	console.error("spike-process-table: run this on Windows; it answers a Windows-only question.");
	process.exit(2);
}

const startedAt = Date.now();
const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
const rows = [];
let samples = 0;
let bytes = 0;
let last = Date.now();
const gaps = [];

createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", (line) => {
	const now = Date.now();
	gaps.push(now - last);
	last = now;
	bytes += line.length;
	try {
		const parsed = JSON.parse(line);
		if (Array.isArray(parsed)) {
			rows.push(parsed.length);
			samples++;
		}
	} catch {
		// A partial line is not a sample.
	}
});

const usage = () => {
	const line = powershell(`$p = Get-Process -Id ${child.pid}; "$($p.CPU) $($p.WorkingSet64)"`);
	const [cpu, rss] = line.split(" ").map(Number);
	return { cpu: Number.isFinite(cpu) ? cpu : 0, rss: Number.isFinite(rss) ? rss : 0 };
};

const before = usage();
setTimeout(() => {
	child.kill();
	const after = usage();
	const elapsed = (Date.now() - startedAt) / 1000;
	const mean = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0;
	const max = gaps.length ? Math.max(...gaps) : 0;
	console.log(`\nsampled for ${elapsed.toFixed(1)} s`);
	console.log(`samples: ${samples}, rows per sample: ${rows.length ? `${Math.min(...rows)}-${Math.max(...rows)}` : "none"}`);
	console.log(`interval: mean ${mean.toFixed(0)} ms, max ${max} ms`);
	console.log(`payload: ${(bytes / 1024).toFixed(0)} KiB over the run (${(bytes / 1024 / Math.max(elapsed, 1)).toFixed(1)} KiB/s)`);
	console.log(`powershell CPU: ${(after.cpu - before.cpu).toFixed(2)} s of ${elapsed.toFixed(1)} s (${(((after.cpu - before.cpu) / elapsed) * 100).toFixed(1)}% of one core)`);
	console.log(`powershell working set: ${(after.rss / 1024 / 1024).toFixed(1)} MiB`);
	console.log(`\nThe /proc sampler reads files and starts nothing; compare these figures with a dashboard on the same machine.`);
	process.exit(0);
}, seconds * 1000);
