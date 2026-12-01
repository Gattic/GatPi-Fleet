// Runs pi inside a Windows Terminal tab opened by pi-dash.
//
// A GNU screen session removes its launch reservation with a shell trap. A Windows tab has no such
// shell: this process is the tab's parent, so it removes the reservation when pi exits, including
// when the tab is closed.
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";

const [reservation, separator, ...command] = process.argv.slice(2);

if (separator !== "--" || command.length === 0) {
	console.error("usage: session-host.mjs <reservation|-> -- <command> [args...]");
	process.exit(2);
}

function remove(): void {
	if (reservation === "-") return;
	try {
		rmSync(reservation, { force: true });
	} catch {
		// The next launch's staleness check handles a reservation that cannot be removed.
	}
}

const quote = (value: string): string => `"${value}"`;
const child = spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", command.map(quote).join(" ")], {
	stdio: "inherit",
});

child.on("error", () => {
	remove();
	process.exit(127);
});
child.on("exit", (code, signal) => {
	remove();
	process.exitCode = signal ? 1 : (code ?? 0);
});
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
	process.on(signal, () => child.kill());
}
