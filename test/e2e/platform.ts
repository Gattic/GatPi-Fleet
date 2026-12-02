// End-to-end tests drive a real interactive pi inside GNU screen. Screen does not exist on
// Windows, so every case is recorded as skipped there with the reason instead of failing on a
// missing fixture. The rest of the suite covers the Windows hosting path.
import { spawnSync } from "node:child_process";
import { test as nodeTest } from "node:test";

export const SCREEN_AVAILABLE = spawnSync("screen", ["--version"], { stdio: "ignore" }).status === 0;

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
