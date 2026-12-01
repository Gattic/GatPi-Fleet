// The seven pages of the fleet fixture at 212×50 as ANSI frames, screenshot1.ansi to screenshot7.ansi in the
// README's order, for scripts/screenshots.sh.
// usage: node scripts/screenshot-frames.ts <directory>
import "../test/fixtures/pin-env.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { mock } from "node:test";
import type { Page } from "../src/dashboard/ui/page.ts";
import { keyHints, theme } from "../src/dashboard/ui/theme.ts";
import { ContextPage, contextState, renderContext } from "../src/dashboard/ui/views/context.ts";
import { DetailPage, detailState, renderDetail } from "../src/dashboard/ui/views/detail.ts";
import { JobsPage, renderJobs } from "../src/dashboard/ui/views/jobs.ts";
import { MemoriesPage, memoriesState, renderMemories } from "../src/dashboard/ui/views/memories.ts";
import { OverviewPage, renderOverview } from "../src/dashboard/ui/views/overview.ts";
import { RoadmapPage, renderRoadmap, roadmapState } from "../src/dashboard/ui/views/roadmap.ts";
import { background } from "../src/dashboard/ui/views/shared.ts";
import { renderUsage, UsagePage } from "../src/dashboard/ui/views/usage.ts";
import { FLEET_NOW, fleet } from "./fleet-fixture.ts";

const directory = process.argv[2];
if (!directory) throw new Error("usage: node scripts/screenshot-frames.ts <directory>");

mock.timers.enable({ apis: ["Date"], now: FLEET_NOW });
const ctx = fleet(FLEET_NOW);
const [W, H] = [212, 50];
// The detail page with the cursor on the run that failed, and the jobs page with the running job's log.
const detail = detailState();
detail.follow = false;
detail.runId = "call-16";
renderDetail(ctx, W, H, detail);
const tests = ["decimal.add", "decimal.round", "decimal.parse", "bigint.mul", "bigint.divmod", "move.basic", "move.field", "move.loop", "dtor.order", "dtor.nested", "dtor.early_return", "borrow.shared", "borrow.unique", "borrow.reborrow", "slice.bounds", "slice.iter", "string.concat", "string.utf8", "closure.capture", "closure.move", "generic.mono", "generic.bounds", "trait.dispatch", "trait.default", "match.exhaustive", "match.guard", "ffi.call", "ffi.struct"];
const log = [
	"Test project /home/rob/dev/GatticLang/build/asan",
	...tests.map((name, index) => `${String(index + 1).padStart(6)}/212 Test ${String(`#${index + 1}:`).padEnd(5)} ${name} ${".".repeat(34 - name.length)}   Passed ${(0.4 + ((index * 37) % 23) / 10).toFixed(2).padStart(6)} sec`),
	"    29/212 Test #29:  ffi.callback ......................   running",
].join("\n");
ctx.work.applyLog({ host: "bigbox03", cwd: "/home/rob/dev/GatticLang", id: "job-asansuite-0a1b" }, log);
// The context page looking at a session whose bridge publishes the second level.
const harness = ctx.store.ordered().find((row) => row.bridge?.cwd.endsWith("GatPi-Harness"))!;
const measured = harness.bridge!.context!;
ctx.store.setState(harness.pid, { ...harness.bridge!, context: { ...measured, breakdown: { ...measured.breakdown!, detail: {
	toolResults: [{ tool: "bash", tokens: 21_400, count: 46 }, { tool: "read", tokens: 12_900, count: 23 }, { tool: "code_context", tokens: 5200, count: 9 }, { tool: "test_runner", tokens: 3400, count: 6 }, { tool: "edit", tokens: 1900, count: 3 }, { tool: "roadmap_update", tokens: 1300, count: 1 }],
	toolSchemas: [{ tool: "roadmap_update", tokens: 1900 }, { tool: "media_runtime", tokens: 1600 }, { tool: "code_context", tokens: 1500 }, { tool: "test_runner", tokens: 1300 }, { tool: "docs_lookup", tokens: 1100 }, { tool: "codemode", tokens: 1000 }, { tool: "memory_explorer", tokens: 900 }, { tool: "commit_plan", tokens: 800 }, { tool: "other", tokens: 4600 }],
	activeTools: 38,
	assistant: { text: 14_200, thinking: 24_800, toolCalls: 11_300 },
	injected: [{ source: "cognitive-automation", tokens: 3100, count: 6 }, { source: "memory", tokens: 1900, count: 3 }, { source: "roadmap", tokens: 1300, count: 3 }],
	largest: [{ part: "toolResults", tool: "bash", tokens: 3900, turnsAgo: 4 }, { part: "toolResults", tool: "read", tokens: 3600, turnsAgo: 1 }, { part: "assistant", tokens: 2800, turnsAgo: 0 }, { part: "toolResults", tool: "code_context", tokens: 2100, turnsAgo: 5 }, { part: "user", tokens: 1700, turnsAgo: 2 }],
	recency: { recent: 38_000, middle: 51_000, older: 17_900 },
} } } }, harness.host);
// The memories page with the cursor a few memories down the list.
const memories = memoriesState();
memories.cursor.to(6);
const pages: [string, string[], Page][] = [
	["sessions", renderOverview(ctx, W, H), new OverviewPage()],
	["detail", renderDetail(ctx, W, H, detail), new DetailPage()],
	["jobs", renderJobs(ctx, W, H), new JobsPage()],
	["roadmap", renderRoadmap(ctx, W, H, roadmapState()), new RoadmapPage()],
	["context", renderContext(ctx, W, H, contextState()), new ContextPage()],
	["usage", renderUsage(ctx, W, H, "7d", "cost"), new UsagePage()],
	["memories", renderMemories(ctx, W, H, memories), new MemoriesPage()],
];
pages.forEach(([name, body, page], index) => {
	if (body.length > H - 1) throw new Error(`${name}: ${body.length} rows`);
	// As the app frames a page: the body, then the key bar on the last row.
	const lines = [...body, ...Array.from({ length: H - 1 - body.length }, () => ""), background(` ${keyHints(page.keys)}`, W, theme.bar)];
	writeFileSync(join(directory, `screenshot${index + 1}.ansi`), lines.join("\n"));
});
