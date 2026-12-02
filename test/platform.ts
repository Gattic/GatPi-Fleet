// Tests whose fixtures only exist on POSIX: unix sockets, /proc, shell scripts, symlinks and modes.
// On Windows they are recorded as skipped with the reason, so the counts say what did not run rather
// than leaving failures that describe the fixture instead of the program.
import { test as nodeTest } from "node:test";

export const WINDOWS = process.platform === "win32";

/** The `node:test` test, skipping every case on Windows where the fixture itself is POSIX-only. */
export function posixTest(reason: string): typeof nodeTest {
	if (!WINDOWS) return nodeTest;
	const skipped = ((name: string, optionsOrFn: unknown, maybeFn?: unknown) => {
		const fn = typeof optionsOrFn === "function" ? optionsOrFn : maybeFn;
		const options = typeof optionsOrFn === "function" ? {} : (optionsOrFn as Record<string, unknown>);
		return nodeTest(name, { ...options, skip: reason }, fn as never);
	}) as typeof nodeTest;
	return Object.assign(skipped, nodeTest);
}
