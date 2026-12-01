// Local session hosting: GNU screen on POSIX, a Windows Terminal tab on Windows.
//
// A screen session can be attached, peeked at and proven alive by its socket, which is what the
// launch reservation relies on. A Windows tab has none of that: pi runs in a terminal tab that
// pi-dash cannot read, so a local Windows session is driven only through its bridge.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/** Runs pi inside the tab and removes the launch reservation when pi exits; the tab has no shell to do it. */
const SESSION_HOST = fileURLToPath(new URL("../../../scripts/session-host.mjs", import.meta.url));

/** A Windows command line token. Paths and flags never contain a double quote. */
function quote(value: string): string {
	return `"${value}"`;
}

/**
 * Opens pi in a new tab of the current Windows Terminal window, in `cwd`. `wt.exe` hands the rest
 * of its arguments to `cmd.exe`, which resolves the `pi` shim.
 */
export function openTerminalTab(options: { cwd: string; label: string; sessionFile?: string; reservation?: string }): void {
	const pi = ["pi", ...(options.sessionFile ? ["--session", options.sessionFile] : [])];
	const command = [process.execPath, SESSION_HOST, options.reservation ?? "-", "--", ...pi].map(quote).join(" ");
	execFileSync("wt.exe", ["-w", "0", "new-tab", "--title", `pi ${options.label}`, "-d", options.cwd, "cmd.exe", "/d", "/s", "/c", command], { stdio: "ignore" });
}
