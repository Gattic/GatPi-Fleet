// End-to-end tests drive a real interactive pi inside GNU screen. Screen does not exist on
// Windows, so every case is recorded as skipped there with the reason instead of failing on a
// missing fixture. The rest of the suite covers the Windows hosting path.
import { spawnSync } from "node:child_process";
import { after as nodeAfter, before as nodeBefore, test as nodeTest } from "node:test";

export const SCREEN_AVAILABLE = spawnSync("screen", ["--version"], { stdio: "ignore" }).status === 0;

/**
 * `before` and `after` hooks that run only where GNU screen exists. `node:test` runs a file's own
 * hooks even when every case in it is skipped, and these hooks start tmux and screen and assert
 * that they are there: skipped cases must not fail on the fixture they skipped.
 */
export const before: typeof nodeBefore = (fn, options) => { if (SCREEN_AVAILABLE) nodeBefore(fn, options); };
export const after: typeof nodeAfter = (fn, options) => { if (SCREEN_AVAILABLE) nodeAfter(fn, options); };

/** The `node:test` test, skipping every case when GNU screen is unavailable. */
export function screenTest(reason: string): typeof nodeTest {
	if (SCREEN_AVAILABLE) return nodeTest;
	const skipped = ((name: string, optionsOrFn: unknown, maybeFn?: unknown) => {
		const fn = typeof optionsOrFn === "function" ? optionsOrFn : maybeFn;
		const options = typeof optionsOrFn === "function" ? {} : (optionsOrFn as Record<string, unknown>);
		return nodeTest(name, { ...options, skip: reason }, fn as never);
	}) as typeof nodeTest;
	return Object.assign(skipped, nodeTest);
}
