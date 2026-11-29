// What the redesign (PLAN-7) must not change: the session table and the usage page, frame for frame.
// The pinned frames were generated from the dashboard before the redesign; UPDATE_PINS=1 rewrites them.
import "./fixtures/pin-env.ts";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { mock, test } from "node:test";
import { FLEET_NOW, fleet } from "../scripts/fleet-fixture.ts";
import { renderOverview } from "../src/dashboard/ui/views/overview.ts";
import { renderUsage } from "../src/dashboard/ui/views/usage.ts";

const PINS = new URL("./fixtures/pins.json", import.meta.url);
const strip = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "");

interface Pins {
	/** Width → the table's header and its nine session rows, with their colors. */
	sessionTable: Record<string, string[]>;
	/** "width metric" → the usage page below the title bar. */
	usage: Record<string, string[]>;
}

function frames(): Pins {
	mock.timers.enable({ apis: ["Date"], now: FLEET_NOW });
	try {
		const ctx = fleet(FLEET_NOW);
		const sessionTable: Pins["sessionTable"] = {};
		for (const width of [80, 100, 120, 140, 212]) {
			const lines = renderOverview(ctx, width, 80);
			const header = lines.findIndex((line) => strip(line).startsWith("   SESSION "));
			assert.ok(header > 0, `the table has its header at ${width} columns`);
			sessionTable[width] = lines.slice(header, header + 1 + ctx.store.rows.size);
		}
		const usage: Pins["usage"] = {};
		for (const width of [100, 140, 212]) for (const metric of ["cost", "tokens"] as const) usage[`${width} ${metric}`] = renderUsage(ctx, width, 50, "7d", metric).slice(1);
		return { sessionTable, usage };
	} finally {
		mock.timers.reset();
	}
}

test("the session table and the usage page render exactly as before the redesign", () => {
	const actual = frames();
	if (process.env.UPDATE_PINS) writeFileSync(PINS, `${JSON.stringify(actual, null, "\t")}\n`);
	const pinned = JSON.parse(readFileSync(PINS, "utf8")) as Pins;
	for (const [width, lines] of Object.entries(pinned.sessionTable)) {
		assert.equal(lines.length, 10, "a header and nine sessions");
		assert.deepEqual(actual.sessionTable[width].map(strip), lines.map(strip), `session table at ${width} columns`);
		assert.deepEqual(actual.sessionTable[width], lines, `session table colors at ${width} columns`);
	}
	for (const [key, lines] of Object.entries(pinned.usage)) {
		assert.deepEqual(actual.usage[key].map(strip), lines.map(strip), `usage page at ${key}`);
		assert.deepEqual(actual.usage[key], lines, `usage page colors at ${key}`);
	}
});
