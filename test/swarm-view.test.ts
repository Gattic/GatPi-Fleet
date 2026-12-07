import assert from "node:assert/strict";
import { swarmFixture, swarmRunFixture, swarmServiceFixture } from "../scripts/swarm-fixture.ts";
import { renderSwarm, SWARM_STALE_MS, swarmState } from "../src/dashboard/ui/views/swarm.ts";
import type { SessionRow } from "../src/manager/model/store.ts";
import type { ViewContext } from "../src/dashboard/ui/views/shared.ts";

const strip = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "");

function context(selected: SessionRow | undefined, now = Date.now()): ViewContext {
	return {
		selected,
		now,
		spinner: "⠋",
		store: { ordered: () => [] },
		usage: { total: () => ({ cost: 0 }), scanned: false, files: new Set() },
	} as unknown as ViewContext;
}

function row(bridge: unknown): SessionRow {
	return { key: "101", pid: 101, slot: 1, cwd: "/work", label: "work", host: undefined, connected: true, proc: { cwd: "/work" }, bridge } as unknown as SessionRow;
}

const page = (ctx: ViewContext, width = 120, height = 40) => strip(renderSwarm(ctx, width, height, swarmState()).join("\n"));

assert.match(page(context(undefined)), /No session selected/);
assert.match(page(context(row(undefined))), /No swarm publisher in work \(unsupported\)/, "a row without a bridge is unsupported, never empty success");

const emptyBridge = { sessionId: "s", usage: { direct: { cost: 0, tokens: 0 }, indirect: { cost: 0, tokens: 0 } } };
assert.match(page(context(row(emptyBridge))), /No swarm runs published for work/);

const now = Date.now();
const live = swarmFixture({ updatedAt: new Date(now).toISOString(), runs: [swarmRunFixture({ updatedAt: new Date(now).toISOString() })] });
const livePage = page(context(row({ ...emptyBridge, swarm: live }), now));
assert.match(livePage, /SWARM +1 work/);
assert.match(livePage, /live · 1 run · read-only projection/);
assert.match(livePage, /board \(bodies withheld\)/, "bodies are withheld from the Fleet projection");
assert.match(livePage, /#40 @lead → @worker \[progress_summary\] task_plan 120 chars/);
assert.doesNotMatch(livePage, /evidence packet body/i);

const stalePage = page(context(row({ ...emptyBridge, swarm: { ...live, updatedAt: new Date(now - SWARM_STALE_MS - 1_000).toISOString() } }), now));
assert.match(stalePage, /last known · \d+[sm] ago/, "an old snapshot keeps its values but is labelled stale");

const disabledPage = page(context(row({ ...emptyBridge, swarm: swarmFixture({ service: { ...swarmServiceFixture(), enabled: false } }) }), now));
assert.match(disabledPage, /runtime disabled/);
assert.match(disabledPage, /Swarm runtime is disabled in this session/);

const emptyPage = page(context(row({ ...emptyBridge, swarm: swarmFixture({ runs: [] }) }), now));
assert.match(emptyPage, /No swarm runs yet/);

console.log("swarm view tests passed");
