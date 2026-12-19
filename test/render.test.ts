import assert from "node:assert/strict";
import { test } from "node:test";
import { type TUI, visibleWidth } from "@earendil-works/pi-tui";
import { GpuMonitor } from "../src/manager/collectors/gpu.ts";
import { machineInfo } from "../src/manager/collectors/machine.ts";
import { ContextWindows } from "../src/manager/context/windows.ts";
import { QuotaMonitor } from "../src/manager/collectors/quota.ts";
import { Store } from "../src/manager/model/store.ts";
import { activityLane, gauge, planBar, sparkline, splitBar, stackedArea, stackedBar, stretch } from "../src/dashboard/ui/charts.ts";
import { LANE } from "../src/manager/model/status.ts";
import { AskView, Reader } from "../src/dashboard/ui/overlays.ts";
import { theme } from "../src/dashboard/ui/theme.ts";
import { detailState, renderDetail } from "../src/dashboard/ui/views/detail.ts";
import { contextRows, contextState, renderContext } from "../src/dashboard/ui/views/context.ts";
import { contextLines } from "../src/dashboard/ui/views/context-parts.ts";
import { jobsState, renderJobs } from "../src/dashboard/ui/views/jobs.ts";
import { renderOverview } from "../src/dashboard/ui/views/overview.ts";
import { renderRoadmap, roadmapState } from "../src/dashboard/ui/views/roadmap.ts";
import type { ViewContext } from "../src/dashboard/ui/views/shared.ts";
import { renderUsage } from "../src/dashboard/ui/views/usage.ts";
import { WorkMonitor } from "../src/manager/jobs/monitor.ts";
import { MemoryMonitor } from "../src/manager/memory/monitor.ts";
import { ResponseIndex } from "../src/manager/memory/responses.ts";
import { RemoteHost } from "../src/manager/remote/host.ts";
import { UsageIndex } from "../src/manager/usage/usage-index.ts";
import { type AskRun, emptyUsage, type SessionState } from "../src/protocol/index.ts";

const strip = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "");

test("charts render exactly the requested width", () => {
	for (const width of [1, 5, 17, 40]) {
		assert.equal(visibleWidth(sparkline([1, 5, 2, Number.NaN, 8], width)), width);
		assert.equal(visibleWidth(gauge(0.42, width + 2)), width + 2);
		assert.equal(visibleWidth(splitBar(1, 2, 4, width)), width);
		assert.equal(visibleWidth(planBar(3, 7, width)), width);
		assert.equal(visibleWidth(activityLane([LANE.working, LANE.waiting, LANE.idle], width)), width);
		for (const row of stackedArea([1, 2, 3], [1, 1, 1], width, 3, 4)) assert.equal(visibleWidth(row), width);
		assert.equal(visibleWidth(stackedBar([{ value: 2, paint: theme.accent }, { value: 1, paint: theme.direct }], 4, width)), width);
	}
	assert.equal(strip(planBar(3, 6, 6)), "▰▰▰▱▱▱");
	assert.equal(strip(splitBar(0.01, 0, 100, 5)), "▓░░░░", "small non-zero shares stay visible");
	assert.equal(strip(gauge(0.25, 6)), "━╸━━━━", "gauges fill in half cells");
	assert.deepEqual(stretch([1, 2], 5), [1, 1, 1, 2, 2], "a series covering the whole range spans the chart");
});

test("an activity lane column shows its slice's most frequent state", () => {
	const { none, idle, waiting, working, error } = LANE;
	assert.equal(strip(activityLane([working, working, idle, waiting, waiting, waiting], 2)), "█▒");
	assert.equal(strip(activityLane([idle, working, working, idle], 1)), "░", "among equally frequent states the earlier one shows");
	assert.equal(strip(activityLane([none, none, error, none], 1)), "▓", "time without a sample never outvotes a state");
	assert.equal(strip(activityLane([none, none], 1)), " ");
	assert.equal(strip(activityLane([working, idle], 5)), "   █░", "a short history fills the right end, one column per sample");
	assert.equal(activityLane([], 3), "   ");
});

/** The main page's quota strip: its row, and the second one when it has it. */
function quotaStrip(lines: readonly string[]): string {
	const text = lines.map(strip);
	const first = text.findIndex((line) => line.startsWith(" QUOTA"));
	return text.slice(first, text.findIndex((line) => line.startsWith(" HOST"))).join("\n");
}

function state(pid: number, overrides: Partial<SessionState>): SessionState {
	return {
		pid,
		sty: `${pid}.s${pid}`,
		window: "0",
		cwd: `/home/user/dev/project-${pid}`,
		sessionId: `session-${pid}`,
		instanceId: `instance-${pid}`,
		phase: "idle",
		phaseSince: Date.now(),
		lastEventAt: Date.now(),
		usage: { direct: { ...emptyUsage(), tokens: 120_000, cost: 4.2 }, indirect: emptyUsage() },
		usageMinutes: [{ minute: Math.floor(Date.now() / 60_000), tokens: 5000, cost: 0.1 }],
		tools: [{ id: "1", name: "bash", detail: "npm test", startedAt: Date.now() - 5000 }],
		timeline: [],
		models: [],
		asks: [],
		prompts: [],
		slashCommands: [],
		...overrides,
	};
}

function context(): ViewContext {
	const store = new Store(() => {});
	store.setState(101, state(101, { phase: "working", context: { tokens: 166_000, window: 200_000, percent: 83, breakdown: {
		parts: { system: 12_000, tools: 14_000, injected: 30_000, user: 6_000, assistant: 16_000, toolResults: 68_000, summary: 2_000 },
		unattributed: 18_000,
		totalBasis: "measured",
		imageTokens: 2400,
		counts: { user: 12, assistant: 31, toolResults: 28, injected: 4, imageBlocks: 2 },
		compactAt: 183_616,
		history: [1000, 2000],
		at: Date.now(),
	} }, activity: { kind: "tool", tool: "bash", detail: "npm test", since: Date.now() - 4000 }, plan: { title: "Ship it", lifecycle: "active", complete: 4, total: 6, blocked: 0, milestones: [{ title: "Build", status: "done" }, { title: "Verify", status: "active" }], activePath: [{ title: "Verify", status: "active", path: "2" }, { title: "Run tests", status: "active", path: "2.1.1" }] } }));
	store.setState(102, state(102, { lastSettledAt: Date.now() - 60_000, lastSaid: "All done — tests pass." }));
	store.setState(103, state(103, { lastSettledAt: Date.now(), lastError: { message: "529 overloaded", at: Date.now() } }));
	store.setState(104, state(104, { name: "a very long session name that needs truncation" }));
	const usage = new UsageIndex({ sessionRoot: "", cachePath: "", retentionMs: 0, onUpdate: () => {} });
	const quota = new QuotaMonitor("/nonexistent", "/nonexistent");
	quota.providers = ["anthropic"];
	quota.cooldowns = [];
	const remotes = new Map<string, RemoteHost>();
	return { store, remotes, usage, windows: new ContextWindows(), quota, gpu: new GpuMonitor(), work: new WorkMonitor({ store, remotes }), memories: new MemoryMonitor(remotes, new ResponseIndex({ sessionRoot: "" })), localName: "local", localMachine: machineInfo(), now: Date.now(), spinner: "⠹", selected: store.ordered()[0] };
}

test("views fit the terminal at 80, 100 and 140 columns and show each state", () => {
	const ctx = context();
	for (const width of [80, 100, 140]) {
		for (const [name, lines] of [
			["overview", renderOverview(ctx, width, 30)],
			["detail", renderDetail(ctx, width, 40)],
			["jobs", renderJobs(ctx, width, 30)],
			["usage", renderUsage(ctx, width, 30, "today", "cost")],
			["context", renderContext(ctx, width, 30, contextState())],
			["roadmap", renderRoadmap(ctx, width, 30, roadmapState())],
		] as const) {
			assert.ok(lines.length <= 39, `${name} fits the height`);
			for (const line of lines) assert.ok(visibleWidth(line) <= width, `${name}@${width}: line too wide (${visibleWidth(line)}): ${strip(line)}`);
		}
	}
	const overview = strip(renderOverview(ctx, 120, 30).join("\n"));
	assert.match(overview, /⠹ ⚙ bash/);
	assert.match(overview, /◆ needs you/);
	assert.match(overview, /✖ 529 overloaded/);
	assert.match(overview, /○ ready/);
	assert.match(overview, /▰▰▰▰▱▱ 4\/6 Run tests/);
	assert.match(overview, /PLAN {3}Ship it ▸ Verify ▸ Run tests/);
	assert.match(overview, /QUOTA +anthropic unknown/);
	assert.match(overview, /CTX/);
	assert.match(overview, /Run tests +83% /, "context fill sits beside the plan");
});

test("the detail context block labels measured, unknown and missing breakdowns", () => {
	const ctx = context();
	const measured = ctx.store.rows.get("101")!;
	for (const width of [80, 100, 140]) {
		const lines = contextLines(measured, width);
		assert.ok(lines.length <= 4, "the block is bounded");
		for (const line of lines) assert.ok(visibleWidth(line) <= width, `${width}: ${strip(line)}`);
	}
	const text = strip(contextLines(measured, 120).join("\n"));
	assert.match(text, /CTX +█/);
	assert.match(text, /166k \/ 200k/);
	assert.match(text, /83%/);
	assert.match(text, /compacts at 184k \(17\.6k headroom\)/);
	assert.match(text, /est\. .*system 8%.*tool results 46%/);
	assert.match(text, /unattributed \+18\.0k \(11%\)/);
	assert.match(text, /12 user.*31 assistant.*28 tool results.*4 injected.*2 images/);

	const unknown = strip(contextLines(unknownRow(), 120).join("\n"));
	assert.match(unknown, /unknown until the next response/);
	assert.match(unknown, /estimate/);
	assert.match(unknown, /unattributed unknown/);
	assert.doesNotMatch(unknown, /0%/);

	const missing = contextLines(missingRow(), 120);
	assert.equal(missing.length, 1);
	assert.match(strip(missing[0]), /breakdown needs \/reload/);
	assert.doesNotMatch(strip(missing[0]), /0%/);
});

function unknownRow() {
	const store = new Store(() => {});
	store.setState(1, state(1, { context: { tokens: null, window: 200_000, percent: null, breakdown: {
		parts: { system: 8000, tools: 9000, injected: 0, user: 4000, assistant: 11_000, toolResults: 0, summary: 0 },
		unattributed: null,
		totalBasis: "estimate",
		imageTokens: 0,
		counts: { user: 0, assistant: 0, toolResults: 0, injected: 0, imageBlocks: 0 },
		compactAt: 183_616,
		history: [],
		at: Date.now(),
	} } }));
	return store.ordered()[0];
}

function missingRow() {
	const store = new Store(() => {});
	store.setState(2, state(2, { context: { tokens: 90_000, window: 200_000, percent: 45 } }));
	return store.ordered()[0];
}

test("a provider-owned request is labelled as the provider's, not as pi's prompt", () => {
	const store = new Store(() => {});
	store.setState(3, state(3, { context: { tokens: 93_000, window: 1_048_576, percent: 9, breakdown: {
		// A provider that runs its own loop builds the prompt: pi's system part is empty and the
		// provider's own prompt is the residual.
		parts: { system: 0, tools: 0, injected: 9_000, user: 4_000, assistant: 6_000, toolResults: 14_000, summary: 0 },
		unattributed: 60_000,
		totalBasis: "measured",
		imageTokens: 0,
		counts: { user: 2, assistant: 3, toolResults: 4, injected: 1, imageBlocks: 0 },
		compactAt: 1_032_192,
		history: [93_000],
		providerOwned: true,
		at: Date.now(),
	} } }));
	const row = store.ordered()[0];
	for (const width of [80, 100, 140]) {
		const lines = contextLines(row, width);
		assert.ok(lines.length <= 4, "the block stays bounded");
		for (const line of lines) assert.ok(visibleWidth(line) <= width, `${width}: ${strip(line)}`);
	}
	const text = strip(contextLines(row, 120).join("\n"));
	assert.match(text, /content est\./, "the shares are the content's, not the whole request's");
	assert.match(text, /provider-owned \+60\.0k \(65%\)/);
	assert.doesNotMatch(text, /system \d/, "pi's prompt is not presented as the request's");
	assert.match(text, /prompt and tool schemas are built by the provider/);
});

test("the context view keeps live, ended, unknown and unbridged sessions visible and honest", () => {
	const ctx = context();
	// A running pi without a bridge.
	ctx.store.applySample({ resources: new Map(), piProcesses: [{ pid: 300, startedAt: Date.now(), cwd: "/home/user/dev/unbridged" }], host: { cpu: 0, cores: 1, memUsed: 0, memTotal: 1, load1: 0 } } as unknown as Parameters<typeof ctx.store.applySample>[0], undefined, Date.now());
	// A live remote session with its own breakdown.
	const idle = { onState() {}, onBye() {}, onDisconnect() {}, onIncompatible() {}, onUsage() {}, onLost() {} };
	const lab = new RemoteHost("lab", idle, ["true"]);
	lab.status = { kind: "online", since: 1, hostname: "lab" };
	ctx.remotes = new Map([["lab", lab]]);
	ctx.store.setState(201, state(201, { model: "dash-test/scripted", name: "remote work", context: { tokens: 40_000, window: 200_000, percent: 20, breakdown: {
		parts: { system: 8000, tools: 9000, injected: 0, user: 3000, assistant: 4000, toolResults: 16_000, summary: 0 },
		unattributed: 0,
		totalBasis: "measured",
		imageTokens: 0,
		counts: { user: 2, assistant: 3, toolResults: 4, injected: 0, imageBlocks: 0 },
		compactAt: 183_616,
		history: [40_000],
		at: Date.now(),
	} } }), "lab");
	// Ended sessions: one with a last-known context, one unknown.
	const now = Date.now();
	ctx.usage.apply({ scanned: true, durationMs: 0, removed: [], changed: [
		{ path: "/ended.jsonl", kind: "session", sessionId: "ended", cwd: "/home/user/dev/old", name: "old work", size: 1, mtimeMs: now, offset: 1, hours: {}, context: { tokens: 30_000, at: now, model: "anthropic/claude-opus-5-5", peak: 50_000, requests: 4 } },
		{ path: "/unknown-ended.jsonl", kind: "session", sessionId: "unknown-ended", cwd: "/home/user/dev/other", firstPrompt: "lost session", size: 1, mtimeMs: now, offset: 1, hours: {} },
	] });

	for (const width of [80, 100, 140]) {
		for (const height of [24, 30, 40]) {
			for (const scope of ["open", "today", "30d"] as const) {
				const lines = renderContext(ctx, width, height, { ...contextState(), scope });
				assert.ok(lines.length <= height - 1, `${width}x${height} ${scope} fits the height`);
				for (const line of lines) assert.ok(visibleWidth(line) <= width, `${width}x${height}: ${strip(line)}`);
			}
		}
	}

	const open = strip(renderContext(ctx, 140, 30, contextState()).join("\n"));
	assert.match(open, /CONTEXT +open 5/);
	assert.match(open, /BY SESSION/);
	assert.match(open, /project-101/);
	assert.match(open, /166k/);
	assert.match(open, /unknown/);
	assert.match(open, /no bridge/);
	assert.match(open, /remote work/);
	assert.match(open, /CUMULATIVE/);
	assert.match(open, /Σ 206k measured/);
	assert.match(open, /weighted mean fill 52%/);
	assert.match(open, /BY HOST/);
	assert.match(open, /this machine +█+ +166k/);
	assert.match(open, /lab … +█[█▏▎▍▌▋▊▉]* +40\.0k/, "a host still being indexed keeps its mark");
	assert.doesNotMatch(open, /ended \(fill only\)/);

	const today = strip(renderContext(ctx, 140, 30, { ...contextState(), scope: "today" }).join("\n"));
	assert.match(today, /open 5 \+ ended today 2/);
	assert.match(today, /old › old work/);
	assert.match(today, /ended \(fill only\) 30\.0k over 1/);
	assert.match(today, /other › lost/);

	const narrow = strip(renderContext(ctx, 80, 24, contextState()).join("\n"));
	assert.match(narrow, /Σ 206k measured · fill 52%/);
	assert.match(narrow, /est\./);
	assert.match(narrow, /unattributed/);

	assert.ok(contextRows(ctx, "today").length > contextRows(ctx, "open").length);
	assert.equal(contextRows(ctx, "open").length, 6);
	const scrolled = contextState();
	scrolled.cursor.to(99);
	const last = strip(renderContext(ctx, 140, 12, scrolled).join("\n"));
	assert.match(last, /BY SESSION/);
	assert.match(last, /▌ unbridged · no bridge/, "a cursor past the end rests on the last session, which stays in view");
});

test("the context view renders an empty scope without invented numbers", () => {
	const ctx = context();
	ctx.store.rows.clear();
	ctx.usage.files.clear();
	const text = strip(renderContext(ctx, 140, 24, contextState()).join("\n"));
	assert.match(text, /CONTEXT +open 0/);
	assert.match(text, /no sessions/);
	assert.match(text, /no live breakdowns/);
	assert.match(text, /Σ 0 measured/);
	assert.doesNotMatch(text, /0%\)/, "no fake residual");
});

test("quota unknown and account cooldowns are separate at narrow and wide sizes", () => {
	const ctx = context();
	ctx.quota.cooldowns = [{ provider: "anthropic", until: ctx.now + 60_000 }];
	for (const width of [80, 100, 140]) {
		const usage = renderUsage(ctx, width, 30, "today", "cost");
		const quota = strip(usage.find((line) => strip(line).startsWith(" QUOTA"))!);
		assert.match(quota, /unknown/);
		assert.doesNotMatch(quota, /%|↻|exhausted/);
		assert.match(strip(usage.find((line) => strip(line).startsWith(" COOLDOWN"))!), /anthropic 1m00s/);
		// The main page's strip names both on the account's chip, and has no row for a cooldown.
		const overview = renderOverview(ctx, width, 30);
		const strip1 = strip(overview.find((line) => strip(line).startsWith(" QUOTA"))!);
		assert.match(strip1, /anthropic unknown cooldown 1m00s/);
		assert.doesNotMatch(strip1, /%|↻|exhausted/);
		assert.ok(!overview.some((line) => strip(line).startsWith(" COOLDOWN")));
		for (const line of [...usage, ...overview]) assert.ok(visibleWidth(line) <= width);
	}
	ctx.now += 60_000;
	assert.match(strip(renderUsage(ctx, 100, 30, "today", "cost").join("\n")), /COOLDOWN +none recorded/);
	assert.doesNotMatch(strip(renderOverview(ctx, 100, 30).join("\n")), /cooldown/, "no cooldown, no word of one");
	ctx.quota.cooldowns = null;
	assert.match(strip(renderUsage(ctx, 100, 30, "today", "cost").join("\n")), /COOLDOWN +unknown \(state unavailable\)/);
	assert.match(strip(renderOverview(ctx, 100, 30).join("\n")), /QUOTA +anthropic unknown +cooldowns unknown/, "unknown is not none");
});

test("xAI period without a percentage shows its reset time and explicit label", () => {
	const ctx = context();
	ctx.quota.providers = ["xai"];
	ctx.quota.readings.set("xai", { fetchedAt: null, windows: [], error: "weekly reset 2026-10-19 10:00 UTC · usage % not reported" });
	for (const width of [80, 100, 140]) {
		const usage = renderUsage(ctx, width, 30, "today", "cost");
		assert.match(strip(usage.join("\n")), /xai unknown · weekly reset 2026-10-19 10:00 UTC · usage % not reported/);
		// The strip has no figure to show for it and invents none: it says what the provider said.
		const overview = renderOverview(ctx, width, 30);
		assert.match(quotaStrip(overview), /QUOTA +xai unknown · weekly reset 2026-10-19 10:00 UTC · usage % not reported *$/);
		for (const line of [...usage, ...overview]) assert.ok(visibleWidth(line) <= width);
	}
});

test("live quota bars, remaining percentages, both window timers and stale labels fit every width", () => {
	const ctx = context();
	ctx.quota.readings.set("anthropic", { fetchedAt: ctx.now, windows: [{ label: "5h", usedPercent: 25, resetAt: ctx.now + 60_000 }, { label: "7d", usedPercent: 90, resetAt: ctx.now + 86400_000 }] });
	ctx.quota.providers!.push("openai-codex-account-2", "xai");
	ctx.quota.readings.set("openai-codex-account-2", { fetchedAt: ctx.now, windows: [{ label: "30d", usedPercent: 7, resetAt: ctx.now + 86400_000 }] });
	ctx.quota.readings.set("xai", { fetchedAt: ctx.now, windows: [{ label: "7d", usedPercent: 12, resetAt: ctx.now + 7 * 86400_000 }] });
	for (const width of [80, 100, 140]) {
		const usage = renderUsage(ctx, width, 30, "today", "cost");
		const text = strip(usage.join("\n"));
		assert.match(text, /anthropic 5h .+75% left.*↻ 1m00s/);
		assert.match(text, /anthropic 7d .+10% left/);
		assert.match(text, /codex#2 30d .+93% left/);
		assert.match(text, /xai 7d .+88% left/);
		assert.match(text, /━/);
		assert.doesNotMatch(text, /stale|unknown/);
		// The strip: one chip per account with its windows side by side, in at most two rows.
		const overview = renderOverview(ctx, width, 30);
		const quota = quotaStrip(overview);
		assert.ok(quota.split("\n").length <= 2, "at most two rows");
		assert.match(quota, /anthropic 5h ━+╸?━* 75% left ↻1m00s · 7d ━*╸?━* 10% left ↻1d0h/);
		assert.match(quota, /codex#2 30d ━+╸?━* 93% left ↻1d0h/);
		assert.match(quota, /xai 7d ━+╸?━* 88% left ↻7d0h/);
		assert.doesNotMatch(quota, /stale|unknown/);
		for (const line of [...usage, ...overview]) assert.ok(visibleWidth(line) <= width);
	}
	ctx.now += 60_000;
	const stale = strip(renderUsage(ctx, 80, 30, "today", "cost").join("\n"));
	assert.match(stale, /75% left.*reset due.*stale/);
	assert.doesNotMatch(stale, /100% left/, "reset is not assumed to refill quota");
	const strip2 = strip(renderOverview(ctx, 140, 30).join("\n"));
	assert.match(strip2, /anthropic 5h ━+╸?━* 75% left ↻due · .* stale/, "a reading past its reset is labelled, and its figure is not refilled");
});

test("a scoped Fable window label renders as a plain label at every width", () => {
	const ctx = context();
	ctx.quota.readings.set("anthropic", { fetchedAt: ctx.now, windows: [
		{ label: "5h", usedPercent: 25, resetAt: ctx.now + 60_000 },
		{ label: "7d", usedPercent: 90, resetAt: ctx.now + 86400_000 },
		{ label: "7d fable", usedPercent: 40, resetAt: ctx.now + 2 * 86400_000 },
	] });
	for (const width of [80, 100, 140]) {
		const usage = renderUsage(ctx, width, 30, "today", "cost");
		assert.match(strip(usage.join("\n")), /anthropic 7d fable .+60% left.*↻ 2d/);
		// Three windows do not fit one row of 80 columns with their gauges: the figures stay, the gauges go.
		const overview = renderOverview(ctx, width, 30);
		assert.match(quotaStrip(overview), /anthropic 5h .*75%.* · 7d .*10%.* · 7d fable .*60%( left)? ↻2d0h/);
		for (const line of [...usage, ...overview]) assert.ok(visibleWidth(line) <= width);
	}
});

test("Anthropic's idle five-hour balance is visible without a fabricated reset or Codex window", () => {
	const ctx = context();
	ctx.quota.readings.set("anthropic", { fetchedAt: ctx.now, windows: [{ label: "5h", usedPercent: 0, resetAt: null }, { label: "7d", usedPercent: 100, resetAt: ctx.now + 60_000 }] });
	ctx.quota.providers!.push("openai-codex-account-2");
	ctx.quota.readings.set("openai-codex-account-2", { fetchedAt: ctx.now, windows: [{ label: "7d", usedPercent: 56, resetAt: ctx.now + 86400_000 }] });
	for (const width of [80, 100, 140]) {
		const usage = renderUsage(ctx, width, 30, "today", "cost");
		const text = strip(usage.join("\n"));
		assert.match(text, /anthropic 5h .+100% left.*reset time not reported/);
		assert.match(text, /anthropic 7d .+0% left.*↻ 1m00s/);
		assert.match(text, /codex#2 7d .+44% left/);
		assert.doesNotMatch(text, /stale|reset due|codex#2 5h/);
		// In the strip a window without a reported reset shows its balance and no reset at all.
		const overview = renderOverview(ctx, width, 30);
		const quota = quotaStrip(overview);
		assert.match(quota, /anthropic 5h [^↻·]*100%( left)? · 7d [^·]*0%( left)? ↻1m00s/);
		assert.match(quota, /codex#2 7d .*44%/);
		assert.doesNotMatch(quota, /stale|due|codex#2 5h/);
		for (const line of [...usage, ...overview]) assert.ok(visibleWidth(line) <= width);
	}
	ctx.now += 60_000;
	const expired = strip(renderUsage(ctx, 100, 30, "today", "cost").join("\n"));
	assert.match(expired, /anthropic 5h .+100% left.*reset time not reported.*stale/);
	assert.match(expired, /anthropic 7d .+0% left.*reset due.*stale/);
});

test("a highlighted row keeps its background across truncated cells", () => {
	const ctx = context();
	ctx.selected = ctx.store.rows.get("104");
	const background = theme.selected("x").split("x")[0];
	const line = renderOverview(ctx, 80, 30).find((text) => strip(text).includes("a very long")) ?? "";
	assert.ok(line.includes("\x1b[0m"), "the long name is truncated");
	for (const rest of line.split("\x1b[0m").slice(1)) assert.ok(rest.startsWith(background), "the background resumes after each reset");
});

test("the dock shows the reply as one line, above the suggested next prompt, and the session's cards in the rows the table leaves", () => {
	const ctx = context();
	const plan = { title: "Ship it", lifecycle: "active", complete: 1, total: 2, blocked: 0, milestones: [], activePath: [] };
	ctx.store.setState(101, state(101, { plan, lastPrompt: "Ship it", suggestion: "Run the tests", context: { tokens: 166_000, window: 200_000, percent: 83 }, lastSaid: Array.from({ length: 60 }, (_, index) => `reply line ${index + 1}`).join("\n") }));
	ctx.selected = ctx.store.rows.get("101");
	const lines = renderOverview(ctx, 100, 30).map(strip);
	assert.equal(lines.filter((line) => /reply line/.test(line)).length, 1, "the reply takes one line");
	assert.match(lines.at(-2) ?? "", /^ SAID +reply line 1 +· 59 more lines · s reads it$/);
	assert.match(lines.at(-3) ?? "", /^ PROMPT +"Ship it"/, "the prompt comes before the reply");
	assert.match(lines.at(-1) ?? "", /^ NEXT +"Run the tests"/, "the suggested next prompt comes last");
	const text = lines.join("\n");
	assert.match(text, /^ CONTEXT/m);
	assert.match(text, /166k \/ 200k 83%/);
	assert.match(text, /^ API tokens\/min/m);
	assert.match(text, /^ ACTIVITY/m);
	assert.match(text, /⠹ bash +npm test/, "the running tool heads the activity");
	assert.doesNotMatch(text, /ROADMAP|TOP CONSUMERS/, "a card without data is not drawn");
	// In a short terminal the dock keeps what the summary under the table always said, and leaves the cards out.
	const short = renderOverview(ctx, 100, 18).map(strip);
	assert.doesNotMatch(short.join("\n"), /ACTIVITY|CONTEXT/);
	assert.ok(short.some((line) => /^ PLAN +Ship it/.test(line)));
	assert.ok(short.some((line) => /^ SAID +reply line 1 /.test(line)));
});

test("plan counts with three digits are shown whole", () => {
	const ctx = context();
	ctx.store.setState(101, state(101, { plan: { title: "Big plan", lifecycle: "active", complete: 92, total: 100, blocked: 0, milestones: [], activePath: [{ title: "Assess", status: "active" }] } }));
	ctx.selected = ctx.store.rows.get("101");
	for (const width of [80, 100, 150]) {
		assert.match(strip(renderOverview(ctx, width, 30).join("\n")), /^ PLAN .*[▰▱] 92\/100 *$/m, `at ${width} columns`);
	}
});

test("a session that has drifted off its plan is marked on its row and explained on its detail page", () => {
	const ctx = context();
	const plan = { title: "Implement PLAN-10", lifecycle: "active", complete: 17, total: 19, blocked: 1, milestones: [], activePath: [{ title: "Acceptance runbook", status: "active" }] };
	const drift = "25 prompts since a planned item was completed · open: M6 Integration and acceptance";
	ctx.store.setState(101, state(101, { plan: { ...plan, focus: { drift: null } } }));
	ctx.selected = ctx.store.rows.get("101");
	assert.doesNotMatch(strip(renderOverview(ctx, 120, 30).join("\n")), /⚠/, "a session on its plan carries no marker");
	assert.doesNotMatch(strip(renderDetail(ctx, 120, 40).join("\n")), /⚠ \d+ prompts/);
	const rows = renderDetail(ctx, 80, 24).length;

	ctx.store.setState(101, state(101, { plan: { ...plan, focus: { drift } } }));
	for (const width of [80, 120, 160]) {
		const overview = renderOverview(ctx, width, 30);
		assert.match(strip(overview.join("\n")), /^▌1 .* 17\/19 ⚠ Acce/m, `the row says so at ${width} columns`);
		for (const line of overview) assert.ok(visibleWidth(line) <= width);
	}
	const detail = renderDetail(ctx, 120, 40);
	assert.match(strip(detail.join("\n")), /^ PLAN +Implement PLAN-10 .*\n +⚠ 25 prompts since a planned item was completed · open: M6 Integration and acceptance *$/m, "the detail page gives the reason under the plan");
	for (const line of detail) assert.ok(visibleWidth(line) <= 120);
	assert.equal(renderDetail(ctx, 80, 24).length, rows, "the line takes a row from the workbench, not from the page");
});

test("overview sparklines share one scale, so an idle session does not look busy", () => {
	const ctx = context();
	const load = (pid: number, cores: number) => {
		const row = ctx.store.rows.get(String(pid));
		assert.ok(row);
		for (let index = 0; index < 60; index++) {
			row.cpuDirect.push(cores);
			row.cpuIndirect.push(0);
		}
		row.resources = { directCpu: cores, indirectCpu: 0, directMem: 1e8, indirectMem: 0, directGpuMem: 0, indirectGpuMem: 0, consumers: [], childProcesses: 0, background: [] };
	};
	load(101, 2.5);
	load(102, 0.1);
	const overview = strip(renderOverview(ctx, 120, 30).join("\n"));
	const spark = (cores: string) => new RegExp(`(\\S{5}) +${cores.replace(".", "\\.")}c`).exec(overview)?.[1];
	assert.equal(spark("2.5"), "█████");
	assert.equal(spark("0.1"), "▁▁▁▁▁");
});

test("detail charts have a floor, so small, flat use does not fill them", () => {
	const ctx = context();
	const row = ctx.store.rows.get("101");
	assert.ok(row);
	for (let index = 0; index < 30; index++) {
		row.cpuDirect.push(0.4);
		row.cpuIndirect.push(0);
		row.memDirect.push(438 * 1024 ** 2);
		row.memIndirect.push(0);
	}
	ctx.selected = row;
	const detail = strip(renderDetail(ctx, 120, 40, { ...detailState(), charts: true }).join("\n"));
	assert.match(detail, /1\.0c┤/);
	assert.match(detail, /4\.0G┤/);
});

test("at 80×24 the detail view still shows SAID, NEXT and the activity lane", () => {
	const ctx = context();
	ctx.store.setState(101, state(101, { lastSaid: "Done.", suggestion: "Run the tests", tools: Array.from({ length: 8 }, (_, index) => ({ id: String(index), name: "bash", detail: `step ${index}`, startedAt: Date.now() - 1000, endedAt: Date.now() })) }));
	ctx.selected = ctx.store.rows.get("101");
	const lines = renderDetail(ctx, 80, 24).map(strip);
	assert.equal(lines.length, 23);
	assert.ok(lines.some((line) => /^ SAID +Done\./.test(line)));
	assert.match(lines.at(-2) ?? "", /^ NEXT +"Run the tests"/);
	assert.match(lines.at(-1) ?? "", /^ 60m /);
	assert.ok(lines.some((line) => /✔ bash +step 7/.test(line)), "the newest tool run is listed even there");

	const tall = renderDetail(ctx, 120, 50).map(strip);
	const tools = tall.filter((line) => /✔ bash +step \d/.test(line));
	assert.equal(tools.length, 8, "a tall terminal lists every tool run");
	assert.match(tools[0], /step 7/, "newest first");

	ctx.store.setState(101, state(101, { lastSaid: "Done.", suggestion: "Run the tests", lastSettledAt: Date.now(), lastError: { message: "529 overloaded", at: Date.now() } }));
	const withError = renderDetail(ctx, 80, 24).map(strip);
	assert.ok(withError.some((line) => /^ ERROR +529 overloaded/.test(line)));
	assert.match(withError.at(-1) ?? "", /^ 60m /, "an ERROR line costs a row above it, not the lane");
});

test("background jobs and subagents show as a BG badge on wide terminals and as a list for the selected session", () => {
	const ctx = context();
	const row = ctx.store.rows.get("101");
	assert.ok(row);
	const now = ctx.now;
	row.resources = {
		directCpu: 0.1,
		indirectCpu: 0,
		directMem: 1e8,
		indirectMem: 0,
		directGpuMem: 0,
		indirectGpuMem: 0,
		consumers: [],
		childProcesses: 0,
		background: [
			{ kind: "job", label: "nightly-build", detail: "npm run test", startedAt: now - 12 * 60_000, cpu: 0.3, rss: 120 * 1024 ** 2 },
			{ kind: "subagent", label: "coder", detail: "Review the parser", startedAt: now - 3 * 60_000, cpu: 0.1, rss: 40 * 1024 ** 2 },
		],
	};
	ctx.selected = row;
	const wide = strip(renderOverview(ctx, 150, 40).join("\n"));
	assert.match(wide, / BG +\$/m);
	assert.match(wide, /^▌1 project-101 .* 1j 1s +4\.20 $/m);
	assert.match(wide, /job nightly-build 12m · subagent coder 3m00s/, "under the consumers in the dock");
	assert.match(wide, /⚙ 2 /, "and counted in the title bar");
	assert.match(strip(renderOverview(ctx, 170, 40)[0]), /⚙ 2 jobs/, "in words where the bar has the room");
	assert.match(strip(renderOverview(ctx, 150, 16).join("\n")), /^ BG +job nightly-build 12m {2}· {2}subagent coder 3m00s/m, "a dock without cards lists them on a line");
	assert.doesNotMatch(strip(renderOverview(ctx, 120, 40).join("\n")), / BG +\$/m, "no column when PLAN needs the room");
	assert.match(strip(renderDetail(ctx, 120, 40).join("\n")), /job nightly-build 12m · subagent coder 3m00s/);
});

test("the jobs page lists every live job with its command and drops exited sessions", () => {
	const ctx = context();
	const first = ctx.store.rows.get("101");
	assert.ok(first);
	first.resources = {
		directCpu: 0.1, indirectCpu: 0, directMem: 1e8, indirectMem: 0, directGpuMem: 0, indirectGpuMem: 0,
		consumers: [], childProcesses: 0,
		background: [
			{ kind: "job", label: "nightly-build", detail: "npm run test", startedAt: ctx.now - 12 * 60_000, cpu: 0.3, rss: 120 * 1024 ** 2 },
			{ kind: "subagent", label: "coder", detail: "Review the parser", startedAt: ctx.now - 3 * 60_000, cpu: 0.1, rss: 40 * 1024 ** 2 },
		],
	};
	const second = ctx.store.rows.get("102");
	assert.ok(second);
	second.resources = {
		directCpu: 0.1, indirectCpu: 0, directMem: 1e8, indirectMem: 0, directGpuMem: 0, indirectGpuMem: 0,
		consumers: [], childProcesses: 0,
		background: [{ kind: "subagent", label: "reviewer", detail: "Audit the diff", startedAt: ctx.now - 60_000, cpu: 0.2, rss: 50 * 1024 ** 2 }],
	};
	const wide = strip(renderJobs(ctx, 120, 24).join("\n"));
	assert.match(wide, /Background work +1 job · 2 subagents running · across 2 sessions/);
	assert.match(wide, /^▌⠹ 1 project-101 +job +nightly-build +12m +0\.3c +120M +npm run test/m, "the cursor starts on the first");
	assert.match(wide, /^ ⠹ 1 project-101 +subagent +coder +3m00s +0\.1c +40M +Review the parser/m);
	assert.match(wide, /^ ⠹ 2 project-102 +subagent +reviewer +1m00s +0\.2c +50M +Audit the diff/m);
	// The narrow layout keeps WHAT and drops the resource columns.
	const narrow = strip(renderJobs(ctx, 80, 24).join("\n"));
	assert.doesNotMatch(narrow, / CPU +MEM /);
	assert.match(narrow, /npm run test/);
	assert.match(narrow, /Audit the diff/);
	for (const width of [60, 80, 100, 120, 160]) {
		for (const line of renderJobs(ctx, width, 24)) assert.ok(visibleWidth(line) <= width, `jobs line fits ${width}: ${strip(line)}`);
	}
	// An exited session keeps its resources in the store, but its jobs are no longer live.
	ctx.store.bye(102, "quit");
	assert.doesNotMatch(strip(renderJobs(ctx, 120, 24).join("\n")), /reviewer/);
	assert.match(strip(renderJobs(ctx, 120, 24).join("\n")), /Background work +1 job · 1 subagent running · across 1 session/);
});

test("the jobs page shows an empty state and keeps its cursor in a bounded list", () => {
	const ctx = context();
	assert.match(strip(renderJobs(ctx, 120, 24).join("\n")), /No background jobs or subagents/);
	const row = ctx.store.rows.get("101");
	assert.ok(row);
	row.resources = {
		directCpu: 0, indirectCpu: 0, directMem: 0, indirectMem: 0, directGpuMem: 0, indirectGpuMem: 0,
		consumers: [], childProcesses: 0,
		background: Array.from({ length: 30 }, (_, index) => ({ kind: "job" as const, label: `job-${index}`, detail: `run ${index}`, startedAt: ctx.now - index * 60_000, cpu: 0, rss: 1e6 })),
	};
	const state = jobsState();
	const first = strip(renderJobs(ctx, 120, 24, state).join("\n"));
	assert.match(first, /1–10 of 30/, "the list leaves the lower part of the page to the job under the cursor");
	assert.match(first, /^▌⠹ 1 project-101 +job +job-0 /m);
	assert.doesNotMatch(first, /job-25/);
	assert.match(first, /── job-0 · running 0s · 1 project-101/, "which is described under the list");
	state.cursor.to(29);
	const last = strip(renderJobs(ctx, 120, 24, state).join("\n"));
	assert.match(last, /21–30 of 30/);
	assert.match(last, /^▌⠹ 1 project-101 +job +job-29 /m);
	assert.match(last, /── job-29 · running 29m/);
});

test("sessions on models without a price show tokens instead of an empty cost", () => {
	const ctx = context();
	const hour = String(Math.floor(Date.now() / 3_600_000));
	ctx.store.setState(102, state(102, { lastSettledAt: Date.now(), usage: { direct: { ...emptyUsage(), tokens: 172_600_000 }, indirect: emptyUsage() } }));
	ctx.quota.providers!.push("openai-codex-account-2");
	ctx.usage.apply({
		scanned: true,
		durationMs: 0,
		removed: [],
		changed: [
			{ path: "/a.jsonl", kind: "session", sessionId: "session-102", cwd: "/home/user/dev/project-102", size: 1, mtimeMs: 1, offset: 1, hours: { [hour]: { "openai-codex-account-2/gpt-6": { tokens: 4e6, cost: 0, cacheRead: 0, prompt: 0 }, "openai-codex/gpt-6": { tokens: 1e6, cost: 0, cacheRead: 0, prompt: 0 } } } },
			{ path: "/b.jsonl", kind: "session", sessionId: "session-101", cwd: "/home/user/dev/project-101", size: 1, mtimeMs: 1, offset: 1, hours: { [hour]: { "anthropic/opus": { tokens: 2e6, cost: 3, cacheRead: 0, prompt: 0 } } } },
		],
	});

	assert.match(strip(renderOverview(ctx, 120, 30).join("\n")), /^ 2 project-102 .* 173Mt $/m);
	ctx.selected = ctx.store.rows.get("102");
	const detail = strip(renderDetail(ctx, 120, 40).join("\n"));
	assert.match(detail, /direct +█+ 173M tok/);
	assert.match(detail, /total 173M tok/);

	const cost = strip(renderUsage(ctx, 140, 30, "today", "cost").join("\n"));
	assert.match(cost, /QUOTA +codex#2 unknown/, "unpriced usage must not imply a known subscription balance");
	assert.doesNotMatch(cost, /^2 project-102 /m, "cost lists only priced sessions");
	const tokens = strip(renderUsage(ctx, 140, 30, "today", "tokens").join("\n"));
	assert.match(tokens, /TOKENS BY SESSION/);
	assert.match(tokens, /^2 project-102 +█+ +5\.0M/m);
	assert.match(tokens, /gpt-6 +█+ +71% +5\.0M/, "one model through two accounts is one row");
});

test("the usage view keeps open and ended sessions apart", () => {
	const ctx = context();
	const hour = String(Math.floor(Date.now() / 3_600_000));
	const bucket = (cost: number) => ({ tokens: cost * 1000, cost, cacheRead: 0, prompt: 0 });
	ctx.usage.apply({
		scanned: true,
		durationMs: 0,
		removed: [],
		changed: [
			{ path: "/open.jsonl", kind: "session", sessionId: "session-101", cwd: "/home/user/dev/project-101", size: 1, mtimeMs: 1, offset: 1, hours: { [hour]: { "anthropic/opus": bucket(3) } } },
			{ path: "/ended.jsonl", kind: "session", sessionId: "ended", cwd: "/home/user/dev/project-101", firstPrompt: "Fix the bug", size: 1, mtimeMs: 1, offset: 1, hours: { [hour]: { "anthropic/opus": bucket(2) } } },
		],
	});
	const usage = strip(renderUsage(ctx, 140, 30, "today", "cost").join("\n"));
	assert.match(usage, /QUOTA +anthropic unknown/);
	assert.match(usage, /^1 project-101 +█+ +3\.00/m);
	assert.match(usage, /^project-101 › Fix the bug +█+[▏▎▍▌▋▊▉]? +2\.00/m);
});

test("the usage view counts remote hosts and marks those whose usage is incomplete", () => {
	const ctx = context();
	const hour = String(Math.floor(Date.now() / 3_600_000));
	const bucket = (cost: number) => ({ tokens: cost * 1000, cost, cacheRead: 0, prompt: 0 });
	const file = (sessionId: string, cost: number) => ({ path: "/same.jsonl", kind: "session" as const, sessionId, cwd: "/home/user/dev/train", size: 1, mtimeMs: 1, offset: 1, hours: { [hour]: { "anthropic/opus": bucket(cost) } } });
	const idle = { onState() {}, onBye() {}, onDisconnect() {}, onIncompatible() {}, onUsage() {}, onLost() {} };
	const hosts = ["box00", "boxhome", "box01"].map((name) => new RemoteHost(name, idle, ["true"]));
	ctx.remotes = new Map(hosts.map((host) => [host.name, host]));
	hosts[0].status = { kind: "online", since: 1, hostname: "box00" };
	hosts[1].status = { kind: "offline", since: 1, error: "unreachable" };
	ctx.store.setState(201, state(201, { sessionId: "remote-open", cwd: "/home/user/dev/train" }), "box00");
	ctx.usage.apply({ scanned: true, durationMs: 0, removed: [], changed: [file("local", 1)] });
	ctx.usage.applyRemote("box00", { reset: true, changed: [file("remote-open", 3)], removed: [], scanned: false });
	ctx.usage.applyRemote("boxhome", { reset: true, changed: [file("earlier", 2)], removed: [], scanned: true });

	const view = strip(renderUsage(ctx, 140, 36, "today", "cost").join("\n"));
	assert.match(view, /\$6\.00 · 6\.0k tokens/, "the total counts every host");
	assert.match(view, /indexing session files/, "a connected host is still being indexed");
	assert.match(view, /│ BY HOST/);
	assert.match(view, /│ this machine +[█▏▎▍▌▋▊▉]+ +17% +\$1\.00/);
	assert.match(view, /│ box00 … +[█▏▎▍▌▋▊▉]+ +50% +\$3\.00/, "still indexing");
	assert.match(view, /│ boxhome ✖ +[█▏▎▍▌▋▊▉]+ +33% +\$2\.00/, "offline: what it reported stays counted");
	assert.match(view, /│ box01 … +0% +\$0\.00/, "not connected yet");
	assert.match(view, /^5 train@box00 +█+ +3\.00/m, "an open remote session is named as in the session list");
	assert.match(view, /^train@boxhome +[█▏▎▍▌▋▊▉]+ +2\.00/m, "an ended one by project and host");
	assert.match(view, /^train +[█▏▎▍▌▋▊▉]+ +1\.00/m);
	assert.match(strip(renderOverview(ctx, 160, 30)[0]), /\$6\.00 today/, "the title bar's total counts every host too");
});

test("the usage view with many hosts fits any terminal, keeps its notes in view and never shortens a host's mark", () => {
	const ctx = context();
	const idle = { onState() {}, onBye() {}, onDisconnect() {}, onIncompatible() {}, onUsage() {}, onLost() {} };
	const names = ["box00", "box01", "box02", "box03", "box04", "rob@a-training-node-with-a-very-long-name.cluster.example.org"];
	const hosts = names.map((name) => new RemoteHost(name, idle, ["true"]));
	hosts[5].status = { kind: "offline", since: 1, error: "unreachable" };
	ctx.remotes = new Map(hosts.map((host) => [host.name, host]));
	ctx.usage.apply({ scanned: true, durationMs: 0, removed: [], changed: [] });
	for (const host of names) ctx.usage.applyRemote(host, { reset: true, changed: [], removed: [], scanned: true });
	for (const height of [14, 24, 30, 45]) {
		for (const width of [80, 100, 140]) {
			const lines = renderUsage(ctx, width, height, "today", "cost");
			assert.equal(lines.length, height - 1, `${width}x${height} fills the terminal`);
			for (const line of lines) assert.ok(visibleWidth(line) <= width, `${width}x${height}: a line is ${visibleWidth(line)} wide`);
			if (height >= 24) assert.match(strip(lines.join("\n")), /Hosts: … still indexing/, `${width}x${height} keeps the notes`);
		}
	}
	assert.match(strip(renderUsage(ctx, 140, 45, "today", "cost").join("\n")), /│ rob@a-training… ✖/, "a long name is shortened before its mark");
});

test("the title bar keeps today's total in view at 100 columns with remote hosts and a busy machine", () => {
	const ctx = context();
	const idle = { onState() {}, onBye() {}, onDisconnect() {}, onIncompatible() {}, onUsage() {}, onLost() {} };
	ctx.remotes = new Map([["box00", new RemoteHost("box00", idle, ["true"])]]);
	// The widest realistic bar: sessions in every state, background work, and a four-digit day.
	ctx.store.rows.get("101")!.resources = { directCpu: 1, indirectCpu: 0, directMem: 1e8, indirectMem: 0, directGpuMem: 0, indirectGpuMem: 0, consumers: [], childProcesses: 0, background: [{ kind: "job", label: "build", startedAt: ctx.now, cpu: 0, rss: 0 }] };
	const hour = String(Math.floor(Date.now() / 3_600_000));
	ctx.usage.apply({ scanned: true, durationMs: 0, removed: [], changed: [{ path: "/a", kind: "session", size: 1, mtimeMs: 1, offset: 1, hours: { [hour]: { "p/m": { tokens: 1, cost: 1234.5, cacheRead: 0, prompt: 0 } } } }] });
	for (const width of [100, 120, 160]) {
		for (const lines of [renderOverview(ctx, width, 30), renderUsage(ctx, width, 30, "today", "cost"), renderDetail(ctx, width, 30)]) {
			const title = strip(lines[0]);
			assert.match(title, /\$1235/, `${width} columns: ${title.trim()}`);
			assert.match(title, /⠹ 1.*◆ 1.*✖ 1.*⚙ 1/, "with every count");
			assert.ok(visibleWidth(lines[0]) <= width);
		}
	}
	assert.match(strip(renderOverview(ctx, 200, 30)[0]), /pi-dash +sessions +detail ⏎ +jobs J +usage u +context K +roadmap o +swarm w +memories y +⠹ 1 working +◆ 1 needs you +✖ 1 error +⚙ 1 job +\$1235 today/, "a wide bar spells everything out and names each tab's key");
	assert.match(strip(renderOverview(ctx, 100, 30)[0]), /^ +sessions +detail +jobs +usage +context +roadmap +swarm +memories +⠹ 1 +◆ 1 +✖ 1 +⚙ 1 +\$1235 +\d\d:\d\d $/, "a bar without the room gives up the tabs' keys, the words and the name before today's total");
	assert.match(strip(renderOverview(ctx, 80, 30)[0]), /^ +sessions +detail jobs usage context roadmap swarm memories +⠹ 1 +◆ 1 +✖ 1 +\d\d:\d\d $/, "a narrow one keeps the eight tabs, closer together, the counts and the clock");
});

test("detail shows the reply as one line, then the suggested next prompt", () => {
	const ctx = context();
	const said = Array.from({ length: 60 }, (_, index) => `reply line ${index + 1}`).join("\n");
	ctx.store.setState(101, state(101, { lastSaid: said, suggestion: "Run the full test suite\nand report" }));
	ctx.selected = ctx.store.rows.get("101");
	const page = detailState();
	const lines = renderDetail(ctx, 100, 40, page).map(strip);
	assert.equal(lines.length, 39);
	assert.equal(lines.filter((line) => /reply line/.test(line)).length, 1, "the reply takes one line; s reads the whole of it");
	const said1 = lines.findIndex((line) => /^ SAID +reply line 1 +· 59 more lines · s reads it$/.test(line));
	assert.equal(said1, page.saidLine, "where the mouse finds it");
	assert.match(lines[said1 + 1], /^ NEXT +"Run the full test suite and report"/);
});

test("the ask view fills 80×24 and 150×45 with the newest answer in view, and keeps a scrolled-up position as answers grow", () => {
	const now = Date.now();
	const usage = { ...emptyUsage(), input: 4, cacheRead: 76_600, cacheWrite: 396, output: 300, tokens: 77_300, cost: 0.0231 };
	const long = Array.from({ length: 40 }, (_, index) => `- finding ${index + 1}`).join("\n");
	let asks: AskRun[] = [
		{ id: 1, question: "What changed?", askedAt: now - 2 * 86_400_000, status: "answered", answer: `# Summary\n\n${long}`, usage },
		{ id: 2, question: "Why did it fail?", askedAt: now - 120_000, status: "failed", answer: "", error: "prompt is too long" },
		{ id: 3, question: "What are you doing now?", askedAt: now - 2000, status: "answering", answer: "Running npm test" },
	];
	for (const [width, height] of [[80, 24], [150, 45]]) {
		const tui = { terminal: { rows: height, columns: width }, requestRender: () => {} } as unknown as TUI;
		const view = new AskView(tui, { target: "1 proj", asks: () => asks, height: () => height, onAsk: async () => {}, onClose: () => {} });
		const lines = view.render(width);
		assert.equal(lines.length, height, `${width}×${height} height`);
		for (const line of lines) assert.equal(visibleWidth(line), width, `${width}×${height} width`);
		const text = lines.map(strip);
		assert.match(text[0], /ask · 1 proj/);
		assert.match(text.at(-1) ?? "", /⏎ ask.*PgUp PgDn scroll.*Esc close/);
		const body = text.join("\n");
		assert.match(body, /What are you doing now\?[\s\S]*Running npm test[\s\S]*answering…/, "the newest ask is in view");
		assert.match(body, /● answering · the next question waits for this answer/);

		view.handleInput("\x1b[5~");
		const scrolled = view.render(width).slice(1, -1);
		assert.doesNotMatch(scrolled.map(strip).join("\n"), /Running npm test/, "PgUp leaves the newest answer");
		asks = asks.map((ask) => (ask.id === 3 ? { ...ask, answer: "Running npm test, then the linter" } : ask));
		assert.deepEqual(view.render(width).slice(1, -1), scrolled, "a growing answer does not move a scrolled-up thread");
		asks = asks.map((ask) => (ask.id === 3 ? { ...ask, answer: "Running npm test" } : ask));
	}
	const tui = { terminal: { rows: 24, columns: 80 }, requestRender: () => {} } as unknown as TUI;
	const failed = new AskView(tui, { target: "1 proj", asks: () => asks.slice(0, 2), height: () => 24, onAsk: async () => {}, onClose: () => {} });
	assert.match(failed.render(80).map(strip).join("\n"), /Why did it fail\?[\s\S]*✖ prompt is too long/);
});

test("content-sized reader omits empty rows while full readers still fill the viewport", () => {
	const options = {
		title: "Workspace copies",
		text: () => "gatpi-fleet\n  GatPi Fleet · live · presence active",
		plain: true,
		height: () => 24,
		keys: [["Esc", "close"] as [string, string]],
		onKey: () => {},
	};
	const fitted = new Reader({ ...options, fit: true }).render(80).map(strip);
	assert.equal(fitted.length, 4, "header + two content rows + footer");
	assert.match(fitted.join("\n"), /presence active/);
	assert.equal(new Reader(options).render(80).length, 24, "ordinary readers keep the existing full-height frame");
});
