#!/usr/bin/env node
// Spike S1 for the Windows plan (M0.5): a named pipe as pi-dash creates it.
//
// Run it from PowerShell on Windows, once as the normal user and, when the plan asks, with a
// second user's credentials:
//
//   node scripts/spike-named-pipe.mjs
//
// It creates a pipe with Node's default settings, prints its security descriptor, lists the pipe
// namespace the way a dashboard scan does, and waits for a client. A second local user connects
// with the command it prints; whether that connection succeeds is the answer the plan needs. A
// user who can connect to another user's pipe could send prompts to that user's sessions.
import { spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { userInfo } from "node:os";

const WINDOWS = process.platform === "win32";
const PREFIX = "pi-dash-spike";
const user = userInfo().username.replace(/[^A-Za-z0-9_.-]+/g, "_");
const name = `${PREFIX}-${user}-${process.pid}`;
const path = `\\\\.\\pipe\\${name}`;
const WAIT_MS = 120_000;

function powershell(script) {
	const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], { encoding: "utf8" });
	return result.status === 0 ? result.stdout.trim() : `(failed: ${result.stderr.trim()})`;
}

if (!WINDOWS) {
	console.error("spike-named-pipe: run this on Windows; it answers a Windows-only question.");
	process.exit(2);
}

const server = createServer((socket) => {
	console.log(`\nA client connected to ${path}.`);
	socket.on("data", (chunk) => console.log(`  it sent: ${chunk.toString("utf8").trim()}`));
	socket.on("error", () => {});
});
server.listen(path, () => {
	console.log(`pipe: ${path}`);
	console.log(`creator: ${userInfo().username}`);
	console.log(`\nsecurity descriptor (owner and DACL):\n${powershell(`(Get-Acl '${path}').Sddl`)}`);

	// What a dashboard scan reads: the namespace, filtered by this user and parsed for a pid.
	const listing = powershell(`(Get-ChildItem \\\\.\\pipe\\ | Where-Object { $_.Name -like '${PREFIX}-*' } | Select-Object -ExpandProperty Name) -join "\\n"`);
	const names = listing.split(/\r?\n/).filter(Boolean);
	console.log(`\npipe namespace entries with prefix ${PREFIX}: ${names.length}`);
	for (const entry of names) {
		const parsed = new RegExp(`^${PREFIX}-(.+)-(\\d+)$`).exec(entry);
		console.log(`  ${entry} -> ${parsed ? `user ${parsed[1]}, pid ${parsed[2]}` : "not ours"}`);
	}

	console.log(`\nSecond-user probe. In an elevated PowerShell, as another local user, run:`);
	console.log(`  $c = New-Object System.IO.Pipes.NamedPipeClientStream('.', '${name}', 'Out')`);
	console.log(`  $c.Connect(5000); $w = New-Object System.IO.StreamWriter($c); $w.WriteLine('probe from another user'); $w.Flush(); $c.Dispose()`);
	console.log(`\nA connection means the default DACL lets other local users reach a bridge; a refusal means it does not.`);
	console.log(`Waiting up to ${WAIT_MS / 1000} s for a client (Ctrl+C to stop).`);
	setTimeout(() => {
		console.log("\nNo client connected within the wait; the descriptor above is the answer to judge.");
		server.close(() => process.exit(0));
	}, WAIT_MS).unref();
});

server.on("error", (error) => {
	console.error(`spike-named-pipe: ${error.message}`);
	process.exit(1);
});
