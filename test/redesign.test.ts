// The redesign's acceptance checks (PLAN-7 §14.2), by outcome, on the fleet fixture. The session
// table and the usage page are pinned in pins.test.ts; jobs and work records are in work.test.ts,
// the roadmap in roadmap-view.test.ts, and the bridge's context detail in context.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { FLEET_HOSTS, fleet, toolRuns } from "../scripts/fleet-fixture.ts";
import { gauge } from "../src/dashboard/ui/charts.ts";
import { columns, columnWidths, flow, flowPlaces } from "../src/dashboard/ui/layout.ts";
import { Cursor, Scroll } from "../src/dashboard/ui/list.ts";
import { theme } from "../src/dashboard/ui/theme.ts";
import { contextState, renderContext } from "../src/dashboard/ui/views/context.ts";
import { contextLines } from "../src/dashboard/ui/views/context-parts.ts";
import { detailState, renderDetail, toolText } from "../src/dashboard/ui/views/detail.ts";
import { hostGrid, hostInfo, hostSpotAt, hostsTable } from "../src/dashboard/ui/views/hosts.ts";
import { jobsState, renderJobs } from "../src/dashboard/ui/views/jobs.ts";
import { memoriesState, renderMemories } from "../src/dashboard/ui/views/memories.ts";
import { overviewState, renderOverview } from "../src/dashboard/ui/views/overview.ts";
import { quotaStrip } from "../src/dashboard/ui/views/quota.ts";
import { renderRoadmap, roadmapState } from "../src/dashboard/ui/views/roadmap.ts";
import type { ViewContext } from "../src/dashboard/ui/views/shared.ts";
import { renderUsage } from "../src/dashboard/ui/views/usage.ts";
import { RemoteHost } from "../src/manager/remote/host.ts";
import type { PlanSnapshot, RoadmapEntry, SessionState } from "../src/protocol/index.ts";

const strip = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "");
const GIB = 1024 ** 3;
const SIZES: [width: number, height: number][] = [[80, 24], [100, 30], [140, 40], [212, 50]];

function text(lines: readonly string[]): string {
	return lines.map(strip).join("\n");
}

/** Replace the selected session's state. */
function patch(ctx: ViewContext, changes: Partial<SessionState>): void {
	const row = ctx.selected!;
	ctx.store.setState(row.pid, { ...row.bridge!, ...changes }, row.host);
}

/** The fixture as a view context whose selection a test may change. */
function fleetContext(): ViewContext {
	return fleet();
}

test("every page fits every terminal size", () => {
	const ctx = fleet();
	for (const [width, height] of SIZES) {
		const pages: [string, string[]][] = [
			["sessions", renderOverview(ctx, width, height, overviewState())],
			["detail", renderDetail(ctx, width, height, detailState())],
			["detail with charts", renderDetail(ctx, width, height, { ...detailState(), charts: true })],
			["jobs", renderJobs(ctx, width, height, jobsState())],
			["usage", renderUsage(ctx, width, height, "7d", "cost")],
			["context", renderContext(ctx, width, height, contextState())],
			["roadmap", renderRoadmap(ctx, width, height, roadmapState())],
			["memories", renderMemories(ctx, width, height, memoriesState())],
		];
		for (const [name, lines] of pages) {
			assert.ok(lines.length <= height - 1, `${name} at ${width}×${height} has ${lines.length} lines`);
			for (const line of lines) assert.ok(visibleWidth(line) <= width, `${name} at ${width}×${height}: a line is ${visibleWidth(line)} wide: ${strip(line)}`);
			assert.match(strip(lines[0]), /sessions +detail.* +jobs.* +usage.* +context.* +roadmap.* +memories/, `${name}: seven tabs`);
		}
	}
});

test("O1: quotas take at most two rows at every width, for six accounts and for twelve", () => {
	const ctx = fleet();
	// Each account with a reading, by its tightest window: what is left of it and when it resets.
	const tightest: [string, string, string][] = [["codex", "4%", "↻2d19h"], ["anthropic", "60%", "↻3d15h"], ["xai", "99%", "↻5d4h"], ["codex#2", "45%", "↻1d6h"]];
	for (const width of [80, 100, 140, 212]) {
		const rows = quotaStrip(ctx, width);
		assert.ok(rows.length <= 2, `${rows.length} rows at ${width}`);
		for (const row of rows) assert.ok(visibleWidth(row) <= width);
		const strip1 = text(rows);
		for (const [name, left, reset] of tightest) assert.match(strip1, new RegExp(`${name.replace("#", "\\#")} [^+]*${left}( left)? ${reset}`), `${name} at ${width}: ${strip1}`);
		assert.match(strip1, /xai .*99%( left)? ↻5d4h cooldown 12m/, "a cooldown shows on its account");
		assert.match(strip1, /codex#2 .* stale/, "a stale reading is labelled");
		assert.match(strip1, /\+2 no data/, "accounts without a quota endpoint are counted, not listed");
		assert.doesNotMatch(strip1, /COOLDOWN|unsupported|none recorded/, "no row without information");
	}
	assert.match(text(quotaStrip(ctx, 212)), /codex 5h ━+╸?━* 17% left ↻2h14m · 7d ╸?━+ 4% left ↻2d19h {4}anthropic 5h/, "with room: every window with its gauge");
	assert.match(text(quotaStrip(ctx, 80)), /codex 5h 17% ↻2h14m · 7d 4% ↻2d19h {3}anthropic 5h 88% · 7d 60% ↻3d15h/, "without: the figures alone");

	const now = ctx.now;
	for (const [index, provider] of ["anthropic-account-2", "anthropic-account-3", "openai-codex-account-3", "openai-codex-account-4", "xai-account-2", "xai-account-3"].entries()) {
		ctx.quota.providers!.push(provider);
		ctx.quota.readings.set(provider, { fetchedAt: now, windows: [{ label: "5h", usedPercent: 10 + index, resetAt: now + 3_600_000 }, { label: "7d", usedPercent: index === 1 ? 91 : 30 + index, resetAt: now + 86_400_000 * (index + 1) }] });
	}
	for (const width of [80, 100, 140, 212]) {
		const rows = quotaStrip(ctx, width);
		assert.ok(rows.length <= 2, `twelve accounts: ${rows.length} rows at ${width}`);
		for (const row of rows) assert.ok(visibleWidth(row) <= width);
		const strip12 = text(rows);
		// The accounts that are running low are named at every width; the rest may only be counted.
		assert.match(strip12, /codex [^+]*4%( left)? ↻2d19h/, `${width}: ${strip12}`);
		assert.match(strip12, /anthropic#3 [^+]*9%( left)? ↻2d0h/);
		assert.match(strip12, /xai .*cooldown 12m/);
		const counted = /\+(\d+) ok/.exec(strip12);
		if (!counted) for (const name of ["anthropic#2", "codex#3", "codex#4", "xai#2", "xai#3"]) assert.match(strip12, new RegExp(`${name.replace("#", "\\#")} [^+]*\\d+%( left)? ↻`), `${name} at ${width}`);
		else assert.ok(width < 212 && Number(counted[1]) >= 5, "only a narrow terminal counts the accounts that have plenty");
	}
	ctx.quota.cooldowns = null;
	assert.match(text(quotaStrip(ctx, 140)), /cooldowns unknown/, "unknown is not none");

	// An account whose reading failed is named at every width, with the provider's reason while there is room.
	const failing = fleet();
	failing.quota.providers!.push("anthropic-account-2");
	failing.quota.readings.set("anthropic-account-2", { fetchedAt: null, windows: [], error: "OAuth refresh required in Pi" });
	assert.match(text(quotaStrip(failing, 212)), /anthropic#2 unknown · OAuth refresh required in Pi/);
	for (const width of [80, 100, 140]) assert.match(text(quotaStrip(failing, width)), /anthropic#2 unknown/, `named at ${width}`);
	assert.match(text(quotaStrip(failing, 212)), /\+2 no data/, "apart from the accounts that never report");
});

/** The grid's cells by machine name. */
function hostCells(lines: readonly string[]): Map<string, string> {
	const cells = text(lines).replace(/^ HOSTS? +/, "").split(/\s*(?=[●✖…] )/).filter(Boolean);
	return new Map(cells.map((cell) => [cell.split(" ")[1], cell.trim()]));
}

test("O2: every host shows memory, and GPU where it has one, at any host count and width", () => {
	const idle = { onState() {}, onBye() {}, onDisconnect() {}, onIncompatible() {}, onUsage() {}, onLost() {} };
	const memory = /\bm(em )?[━╸]{3,}/;
	const gpu = /\bg(pu )?[━╸]{3,} +v(ram )?[━╸]{3,}/;
	for (const machines of [10, 20]) {
		const ctx = fleet();
		for (let index = 10; index < machines; index++) {
			const remote = new RemoteHost(`node${index}`, idle, ["true"]);
			remote.status = { kind: "online", since: 1, hostname: remote.name };
			remote.vitals = { host: { cpu: 0.5, cores: 16, memUsed: (10 + index) * GIB, memTotal: 64 * GIB, load1: 1 }, gpu: index % 4 === 0 ? { utilization: 0.4, memUsed: 20 * GIB, memTotal: 24 * GIB, names: ["NVIDIA GeForce RTX 3090"] } : undefined };
			ctx.remotes.set(remote.name, remote);
		}
		const withGpu = new Set(["desk", "spark0", "spark1", "node12", "node16"].filter((name) => name === "desk" || ctx.remotes.has(name)));
		for (const width of [80, 100, 140, 212]) {
			const rows = hostGrid(ctx, width);
			for (const row of rows) assert.ok(visibleWidth(row) <= width, `${machines} machines at ${width}: ${strip(row)}`);
			const cells = hostCells(rows);
			assert.equal(cells.size, machines, `every machine has its cell at ${width}`);
			for (const [name, cell] of cells) {
				if (name === "spark2") {
					assert.match(cell, /^✖ spark2 +offline 3h00m/, "an offline host is shown as offline");
					continue;
				}
				assert.match(cell, memory, `${name} at ${width} keeps its memory gauge: ${cell}`);
				if (withGpu.has(name)) assert.match(cell, gpu, `${name} at ${width} keeps its GPU use and GPU memory: ${cell}`);
				else assert.doesNotMatch(cell, /\b(g|gpu|v|vram) ?[━╸]/, "no GPU is invented");
				assert.doesNotMatch(cell, /\d%|\d[MG]\b/, `${name} at ${width} has no figure among this many machines: ${cell}`);
			}
			// Ten machines never take more than three rows; twenty take what the tightest cells need.
			assert.ok(rows.length <= (machines === 10 ? 3 : width >= 140 ? 4 : width >= 100 ? 5 : 7), `${machines} machines at ${width} take ${rows.length} rows`);
		}
	}
	const ctx = fleet();
	const wide = hostGrid(ctx, 212);
	assert.equal(wide.length, 2, "ten machines in two rows of 212 columns");
	assert.match(text(wide), /● spark0 +mem [━╸]{6} +gpu [━╸]{6} +vram [━╸]{6}/, "a gauge each for memory, GPU use and GPU memory");
	// A gauge is as full as what it measures: how full in the color of its level, how busy in the accent.
	for (const [what, drawn] of [
		["desk's memory, 8.3 of 15G", `${theme.muted("mem")} ${gauge(8.3 / 15, 6, theme.working)}`],
		["spark0's memory, 115 of 123G", `${theme.muted("mem")} ${gauge(115 / 123, 6, theme.error)}`],
		["spark0's GPU, 62% busy", `${theme.muted("gpu")} ${gauge(0.62, 6, theme.accent)}`],
		["spark0's GPU memory, 98 of 123G", `${theme.muted("vram")} ${gauge(98 / 123, 6, theme.waiting)}`],
	]) assert.ok(wide.join("\n").includes(drawn), what);
	assert.match(text(hostGrid(ctx, 260)), /● spark0 +cpu [━╸]{4,} +mem [━╸]{4,} +gpu [━╸]{4,} +vram [━╸]{4,}/, "CPU has its gauge where four fit");
	assert.match(text(hostGrid(ctx, 180)), /● spark0 +mem [━╸]{6} +gpu [━╸]{6} +vram [━╸]{6}/, "a third row before the gauges lose their names");
	assert.match(text(hostGrid(ctx, 100)), /● spark0 m[━╸]{3} g[━╸]{3} v[━╸]{3}/, "at 100 columns: the same three gauges under their initials");
	// With few machines there is room for trends and figures.
	for (const name of FLEET_HOSTS.slice(2)) ctx.remotes.delete(name);
	const few = text(hostGrid(ctx, 212));
	assert.equal(few.split("\n").length, 1);
	assert.match(few, /● desk +cpu [▁▂▃▄▅▆▇█]+ +34% +mem ━+╸?━* +8\.3\/15G +gpu [▁▂▃▄▅▆▇█ ]+ +0% +3M\/4\.0G/);
	// The hosts table has everything about every machine.
	const table = text(hostsTable(fleet(), 120));
	assert.match(table, /HOST +LINK +CPU +LOAD +CORES +MEMORY +GPU +SESSIONS +TODAY \$/);
	assert.match(table, /● spark0 +online +14% +4\.5 +32 +━+╸?━* 115\/123G +62% 98\/123G +⠿ 0 ◆ 1 +[\d.]+ +indexing usage…/);
	assert.match(table, /✖ spark2 +offline 3h00m .* ssh: connect to host spark/, "an offline host says why");
	assert.match(text(hostsTable(fleet(), 90)), /✖ spark2 +offline 3h00m +ssh: connect to host spark2 port 22: Connection timed out/, "in a narrow table too");
	assert.match(table, /● desk +this machine +34% +2\.7 +8 /);
});

test("the mouse finds each machine's cell among the hosts, however the grid is laid out", () => {
	const ctx = fleet();
	// 212 columns align the cells in columns; 100 and 60 have them flow, each as wide as what it says.
	for (const width of [60, 100, 140, 212]) {
		const rows = hostGrid(ctx, width).map(strip);
		for (const name of ["desk", ...FLEET_HOSTS]) {
			const cell = new RegExp(`[●✖…] ${name}\\b`);
			const line = rows.findIndex((row) => cell.test(row));
			const start = rows[line].search(cell);
			const spot = hostSpotAt(ctx, width, start, line);
			assert.deepEqual(spot && [spot.host, spot.line, spot.start], [name === "desk" ? undefined : name, line, start], `${name} at ${width}`);
			assert.equal(hostSpotAt(ctx, width, spot!.end - 1, line), spot, `${name} at ${width}: to the end of what its cell says`);
			assert.notEqual(hostSpotAt(ctx, width, spot!.end, line), spot, `${name} at ${width}: and no further`);
			assert.equal(hostSpotAt(ctx, width, start - 1, line), undefined, `${name} at ${width}: the space before a cell is no machine's`);
		}
		assert.equal(hostSpotAt(ctx, width, 2, 0), undefined, "the label is no machine");
		assert.equal(hostSpotAt(ctx, width, 10, rows.length), undefined, "nor is the line under the grid");
	}
	// A machine without a GPU leaves room in its column at 212: that room is not its cell.
	const wide = hostGrid(ctx, 212).map(strip);
	const bare = hostSpotAt(ctx, 212, wide[0].indexOf("● bigbox00"), 0)!;
	assert.equal(wide[0].slice(bare.start, bare.end), wide[0].slice(bare.start).match(/^● bigbox00 +mem [━╸]+/)![0]);
});

test("a machine's details: what it is, how busy and how full it is, what runs on it, and why it is offline", () => {
	const ctx = fleet();
	/** The details as the popup has them, without the padding to its width. */
	const details = (host: string | undefined, width = 58) => hostInfo(ctx, host, width).map((line) => strip(line).trimEnd()).join("\n");
	const desk = details(undefined);
	assert.match(desk, /^LINK +● this machine$/m);
	assert.match(desk, /^OS +Fedora Linux 43 \(Workstation Edition\)$/m);
	assert.match(desk, /^KERNEL +Linux 6\.17\.9-300\.fc43\.x86_64 · x86_64$/m);
	assert.match(desk, /^UPTIME +1d13h$/m);
	assert.match(desk, /^CPU +Intel\(R\) Core\(TM\) i7-10510U CPU @ 1\.80GHz\n +[▁▂▃▄▅▆▇█]{12} +34% of 8 cores · load 2\.7$/m, "the model, and under it the trend and the figures");
	assert.match(desk, /^MEMORY +[━╸]{12} +8\.3\/15G · 55%$/m);
	assert.match(desk, /^GPU +NVIDIA GeForce GTX 1050\n +▁{12} +0%$/m);
	assert.match(desk, /^VRAM +━{12} +3M\/4\.0G · 0%$/m);
	assert.match(desk, /^SESSIONS +3 open · ⠿ 2 working · ◆ 1 needs you$/m);
	assert.match(desk, /^TODAY +\$[\d.]+$/m);

	// A remote host says which machine it is and for how long it has been linked; one without a processor model has no line for it.
	const spark = ctx.remotes.get("spark0")!;
	for (const load of [0.1, 0.2, 0.4]) spark.cpu.push(load);
	const remote = details("spark0");
	assert.match(remote, /^LINK +● online 1h00m · spark0$/m);
	assert.match(remote, /^KERNEL +Linux 6\.11\.0-1016-nvidia · aarch64$/m);
	assert.match(remote, /^UPTIME +12d0h$/m);
	assert.match(remote, /^CPU + {9}[▁▂▃▄▅▆▇█]{3} +14% of 32 cores · load 4\.5$/m, "a trend fills from the right as samples arrive");
	assert.match(remote, /^MEMORY +[━╸]{12} +115\/123G · 93%$/m);
	assert.match(remote, /^GPU +NVIDIA GB10\n.* 62%$/m);
	assert.match(remote, /^VRAM +[━╸]{12} +98\/123G · 80%$/m);
	assert.match(remote, /^SESSIONS +1 open · ◆ 1 needs you$/m, "only the states its sessions are in");
	assert.match(remote, /^TODAY +\$[\d.]+ · indexing usage…$/m);
	spark.vitals!.gpu!.names = ["NVIDIA RTX A6000", "NVIDIA T400", "NVIDIA RTX A6000"];
	assert.match(details("spark0"), /^GPU +2× NVIDIA RTX A6000, NVIDIA T400$/m, "each model once, with how many of it there are");
	assert.doesNotMatch(details("bigbox00"), /GPU|VRAM/, "no GPU is invented");

	// An offline host has nothing but its link, and why it is down in full; a host that is connecting says for how long.
	const offline = details("spark2", 40);
	assert.match(offline, /^LINK +✖ offline 3h00m\n +ssh: connect to host spark2\n +port 22: Connection timed out$/m, "wrapped under the link, not cut");
	assert.doesNotMatch(offline, /OS|CPU|MEMORY/);
	assert.match(offline, /^SESSIONS +—\nTODAY +—$/m);
	ctx.remotes.get("home")!.status = { kind: "connecting", since: ctx.now - 4000 };
	assert.match(details("home"), /^LINK +… connecting 4s$/m);
	for (const host of [undefined, ...FLEET_HOSTS]) for (const line of hostInfo(ctx, host, 40)) assert.ok(visibleWidth(line) <= 40, `${host}: ${strip(line)}`);
	assert.throws(() => hostInfo(ctx, "nowhere", 58), /nowhere is not a configured host/);
});

test("O3: the session table scrolls to keep the selection in view when the sessions outnumber its rows", () => {
	const ctx = fleetContext();
	const base = ctx.store.rows.get("101")!.bridge!;
	for (let pid = 110; pid < 115; pid++) ctx.store.setState(pid, { ...base, pid, cwd: `/home/rob/dev/extra-${pid}`, sessionId: `session-${pid}`, instanceId: `instance-${pid}`, sty: undefined });
	const rows = ctx.store.ordered();
	assert.equal(rows.length, 14);
	const state = overviewState();
	const shown = (): { lines: string[]; sessions: string[] } => {
		// Fourteen sessions fit a terminal of 24 rows since the quotas and hosts take six of them; 20 rows do not hold them.
		const lines = renderOverview(ctx, 140, 20, state).map(strip);
		const header = lines.findIndex((line) => line.startsWith("   SESSION "));
		return { lines, sessions: lines.slice(header + 1).filter((line) => /^[ ▌][1-9·] /.test(line)) };
	};
	ctx.selected = rows.at(-1);
	const last = shown();
	assert.ok(last.sessions.some((line) => line.startsWith("▌· extra-114")), "the last session is in the frame, selected");
	const above = Number(/▲ (\d+) more/.exec(last.lines.join("\n"))?.[1]);
	assert.equal(above + last.sessions.length, 14, "the marker counts the rows above");
	assert.doesNotMatch(last.lines.join("\n"), /▼/);
	ctx.selected = rows[0];
	const first = shown();
	assert.ok(first.sessions[0].startsWith("▌1 HavenCity"));
	assert.equal(Number(/▼ (\d+) more/.exec(first.lines.join("\n"))?.[1]) + first.sessions.length, 14);
	// A terminal with room for all of them has no marker, and the dock under them.
	const tall = renderOverview(ctx, 140, 50, overviewState()).map(strip).join("\n");
	assert.doesNotMatch(tall, /▲|▼ \d+ more/);
	assert.match(tall, /│ CONTEXT[\s\S]*│ API tokens\/min/, "and the selected session's cards");
});

test("O4: the dock inspects the selected session in the columns and rows the terminal has, and takes no session's row", () => {
	const ctx = fleetContext();
	const sessions = (lines: readonly string[]) => lines.map(strip).filter((line) => /^[ ▌][1-9] /.test(line));
	const table = sessions(renderOverview(ctx, 150, 20));
	assert.equal(table.length, 9);
	for (const [width, height] of [[212, 50], [150, 40], [100, 40], [80, 24]]) {
		const lines = renderOverview(ctx, width, height);
		const page = text(lines);
		assert.equal(sessions(lines).length, 9, `${width}×${height}: every session keeps its row`);
		assert.ok(lines.map(strip).filter((line) => /detail \d+$|^ SAID /.test(line.trimEnd())).length <= 1, "the reply takes one line at most");
		assert.doesNotMatch(page, /- detail 2/, "and never its second");
		const cards = ["ROADMAP", "CONTEXT", "API tokens/min", "TOP CONSUMERS", "ACTIVITY"].filter((title) => page.includes(title));
		if (width >= 150) {
			assert.deepEqual(cards.length, 5, `${width}×${height}: all five cards`);
			assert.match(page, /^ ROADMAP \d+\/\d+ · ⚠ 1 blocked +│ CONTEXT +│ ACTIVITY/m, "in three columns");
			assert.match(page, /▌▶ 3\.1\.5\.1\.2 +Change step 2 of goal 3\.5/, "the roadmap around the current item");
			assert.match(page, /^ +⚠ 4\.1\.2 +Goal 4\.2/m, "with what is blocked");
			assert.match(page, /trend [▁▂▃▄▅▆▇█]+ \+3\.0k per request · ~56 left/, "the context with its trend");
			assert.match(page, /job asan-suite 12m · subagent coder 4m12s/);
			assert.match(page, /│ ACTIVITY *\n.*│ ⠹ bash +cd \/home\/rob\/dev\/GatticLang && cma/, "the running tool first");
		} else if (width >= 100) {
			assert.match(page, /^ ROADMAP \d+\/\d+ · ⚠ 1 blocked +│ CONTEXT *$/m, "two columns from 100");
			assert.ok(cards.includes("ACTIVITY") && cards.includes("TOP CONSUMERS"));
		} else {
			assert.deepEqual(cards, [], "80×24 with nine sessions and ten machines has no rows for cards");
		}
	}
	assert.deepEqual(sessions(renderOverview(ctx, 150, 40)), table, "the table's rows are the same with and without the dock");
	// Four rows for cards: each column shows what fits of its first card, and none is left blank.
	const tight = text(renderOverview(ctx, 100, 30));
	assert.match(tight, /^ ROADMAP \d+\/\d+ · ⚠ 1 blocked +│ CONTEXT *\n.*▶ 3\.1\.5\.1 .*│ [█░│]+ 76\.0k \/ 262k 29%/m);
	assert.doesNotMatch(tight, /ACTIVITY|TOP CONSUMERS/);

	// A session without a bridge has processes and nothing else to describe: no card is drawn for it.
	ctx.store.applyRemoteSample("home", { resources: new Map(), piProcesses: [{ pid: 777, startedAt: ctx.now, cwd: "/home/rob/dev/plain" }, { pid: 201, startedAt: ctx.now }], host: { cpu: 0, cores: 1, memUsed: 0, memTotal: 1, load1: 0 } }, [], ctx.now);
	ctx.selected = ctx.store.rows.get("home:777");
	assert.ok(ctx.selected && !ctx.selected.bridge);
	const plain = text(renderOverview(ctx, 150, 45));
	assert.match(plain, /── · plain@home/);
	assert.doesNotMatch(plain, /ROADMAP|CONTEXT|API tokens|TOP CONSUMERS|ACTIVITY/);
	// One that exited keeps what it last said about itself, and nothing that was live.
	ctx.selected = ctx.store.rows.get("104");
	const exited = text(renderOverview(ctx, 150, 45));
	assert.match(exited, /API tokens\/min/);
	assert.doesNotMatch(exited, /CONTEXT|TOP CONSUMERS/);
});

/** A roadmap of `count` milestones, the `active`th being worked on, with one blocked later. */
function milestones(count: number, active: number, nested: boolean): PlanSnapshot {
	const entries: RoadmapEntry[] = [];
	for (let index = 1; index <= count; index++) {
		entries.push({ kind: "item", path: String(index), title: `Milestone ${index}`, status: index < active ? "done" : index === active ? "active" : index === active + 4 ? "blocked" : "pending", notes: [] });
		if (index !== active) continue;
		entries.push({ kind: "roadmap", path: `${index}.1`, title: "Goals", status: "active", notes: [] });
		["done", "active", "pending"].forEach((status, goal) => entries.push({ kind: "item", path: `${index}.1.${goal + 1}`, title: `Goal ${goal + 1}`, status, notes: [] }));
	}
	const steps = entries.filter((entry) => !entry.path.includes(".")).map(({ title, status, path }) => ({ title, status, path }));
	return {
		title: "A very large plan", lifecycle: "active", complete: active, total: count + 2, blocked: 1, milestones: steps,
		activePath: [{ title: `Milestone ${active}`, status: "active", path: String(active) }, { title: "Goal 2", status: "active", path: `${active}.1.2` }],
		viewer: nested ? { id: "large", updatedAt: new Date().toISOString(), outcomes: { complete: active - 1, total: count, blocked: 1 }, entries, totalEntries: entries.length } : undefined,
	};
}

test("O5: the plan block shows the current item, what is next and what is blocked for a roadmap of any size", () => {
	const ctx = fleet();
	patch(ctx, { plan: milestones(40, 31, true) });
	for (const width of [100, 212]) {
		const lines = renderDetail(ctx, width, 40).map(strip);
		const plan = lines.findIndex((line) => line.startsWith(" PLAN "));
		assert.match(lines[plan], /^ PLAN +A very large plan +▰+▱* 31\/42 · ⚠ 1 blocked$/);
		assert.match(lines[plan + 1], /‹ \d+ done +(✔ \d+ Milestone \d+ +)*▶ 31 Milestone 31 +([○⚠] \d+ Milestone \d+ +)*\d+ more ›/, `${width}: the active milestone with what is hidden counted on each side`);
		const [, before, after] = /‹ (\d+) done .* (\d+) more ›/.exec(lines[plan + 1])!;
		const shown = lines[plan + 1].match(/Milestone \d+/g)!.length;
		assert.equal(Number(before) + shown + Number(after), 40, "every milestone is shown or counted");
		assert.match(lines[plan + 2], /^ +31 Milestone 31 ▸ 31\.1\.2 Goal 2/);
		assert.match(lines[plan + 3], /^ +next ○ 31\.1\.3 Goal 3 +blocked ⚠ 35 Milestone 35/);
	}
	assert.ok(renderDetail(ctx, 212, 40).map(strip).find((line) => /‹ \d+ done/.test(line))!.match(/Milestone \d+/g)!.length > 5, "a wide terminal shows more of them");
	// An older publisher sends milestones only: the window still holds, and nothing is said about next or blocked.
	patch(ctx, { plan: milestones(40, 31, false) });
	const flat = text(renderDetail(ctx, 140, 40));
	assert.match(flat, /‹ \d+ done .*▶ 31 Milestone 31 .*\d+ more ›/);
	assert.doesNotMatch(flat, /^ +next /m);
	patch(ctx, { plan: undefined });
	assert.match(text(renderDetail(ctx, 140, 40)), /^ PLAN +no roadmap published/m);
	// A short terminal keeps the title and the active path, and gives the rest up before the reply or the lane.
	patch(ctx, { plan: milestones(40, 31, true) });
	const short = renderDetail(ctx, 100, 24).map(strip);
	assert.ok(short.some((line) => /31 Milestone 31 ▸ 31\.1\.2 Goal 2/.test(line)));
	assert.match(short.at(-1) ?? "", /^ 60m /);
});

test("O6: each tool run shows its own arguments and output, as plain text without control sequences", () => {
	const ctx = fleet();
	const runs = ctx.selected!.bridge!.tools;
	assert.equal(runs.length, 20);
	for (const run of runs) {
		const state = { ...detailState(), follow: false, runId: run.id };
		const frame = renderDetail(ctx, 212, 60, state);
		const page = text(frame);
		state.pane.to("end");
		const end = text(renderDetail(ctx, 212, 60, state));
		assert.match(page, new RegExp(`^▌ . ${run.name} `, "m"), `${run.id} is under the cursor`);
		assert.match(page, /│ ARGUMENTS/);
		const args = JSON.parse(run.arguments!) as Record<string, string>;
		assert.ok(page.includes(`"${Object.keys(args)[0]}": "${Object.values(args)[0]}"`), `${run.id}: its own arguments, indented`);
		for (const line of frame) assert.ok(!/\x1b\]|\x07|\x1b\[2J|\x1b\[H|[\x00-\x08]/.test(line), `${run.id}: no control sequence of a tool reaches the terminal`);
		if (run.endedAt === undefined) assert.match(page, /│ RESULT *\n.*│ running for 1m30s · no result yet/, "a running tool has no result");
		else if (run.id === "call-4") assert.match(end, /│ x+… *\n.*│ cut at 4,000 characters · v peeks at the screen/, "a result at the bridge's limit says, at its end, that it was cut");
		else if (run.id === "call-9") assert.match(page, /│ red line *\n.*│ second line/, "what the tool printed, without its colors, title and screen clear");
		else if (run.isError) assert.match(page, /│ RESULT · error *\n.*│ error: t\/rfz5\.gat:12:4: destructor order/);
		else assert.ok(page.includes(`100% tests passed, 0 tests failed out of ${30 + Number(run.id.slice(5))}`), `${run.id}: its own result`);
	}
	// Following: the newest run, until a run is chosen; then that run, wherever the list moves it.
	const following = detailState();
	assert.match(text(renderDetail(ctx, 212, 50, following)), /TOOLS 20 · newest first · following[\s\S]*^▌ ⠹ bash +cd \/home\/rob\/dev\/GatticLang && cmake/m);
	assert.equal(following.runId, "call-19");
	const chosen = { ...detailState(), follow: false, runId: "call-18" };
	patch(ctx, { tools: [...runs.slice(1), { id: "call-20", name: "read", detail: "NEW.md", arguments: "{}", startedAt: ctx.now }] });
	assert.match(text(renderDetail(ctx, 212, 50, chosen)), /^▌ ✔ bash +cd \/home\/rob\/dev\/GatticLang && \.\/build/m, "a new run does not move the cursor off a chosen one");
	assert.equal(chosen.runId, "call-18");
	// A bridge that sends no arguments and output says what would bring them.
	patch(ctx, { tools: [{ id: "old", name: "bash", detail: "ls", startedAt: ctx.now - 2000, endedAt: ctx.now - 1000 }] });
	assert.match(text(renderDetail(ctx, 140, 40)), /arguments and output need \/reload/);
	patch(ctx, { tools: [] });
	assert.match(text(renderDetail(ctx, 140, 40)), /── TOOLS ─+\n +none yet/);
	// Below 100 columns the list is above and the output under it.
	patch(ctx, { tools: toolRuns(ctx.now) });
	const narrow = renderDetail(ctx, 90, 50).map(strip);
	const list = narrow.findIndex((line) => line.startsWith("── TOOLS 20"));
	const pane = narrow.findIndex((line) => /^── bash · ⠹ running/.test(line));
	assert.ok(list > 0 && pane > list + 2);
	assert.match(narrow[pane + 1], /^ARGUMENTS/);
	assert.match(toolText(runs[9], ctx.now), /^ARGUMENTS\n\{\n {2}"command": .*\n {2}"timeout": 600\n\}\n\nRESULT\n/, "the whole of a run, for the full-screen reader");
});

test("O7: the detail page keeps the context block, API tokens and top consumers; the charts are one row each until asked for", () => {
	const ctx = fleet();
	const row = ctx.selected!;
	for (const width of [100, 140, 212]) {
		const frame = renderDetail(ctx, width, 50);
		const block = contextLines(row, width);
		assert.equal(block.length, 3);
		const at = frame.indexOf(block[0]);
		assert.ok(at > 0, `${width}: the context block is on the page`);
		assert.deepEqual(frame.slice(at, at + 3), block, "as its three lines, unchanged");
		const page = text(frame);
		assert.match(page, /API tokens\/min · 60m .* total +│ TOP CONSUMERS +cpu +mem/);
		assert.match(page, /direct +█+ \$43\.0/);
		assert.match(page, /cache hit ━+╸?━* 94% +total \$43\.0/);
		assert.match(page, /│ ▒ cc1plus -O2 src\/mir\/lower\.cpp +2\.0c +896M/);
		assert.match(page, /│ CPU 30m [▁▂▃▄▅▆▇█]+ +\d\.\dc +peak \d\.\dc/);
		assert.match(page, /│ MEM 30m [▁▂▃▄▅▆▇█]+ +\d\.\dG +peak \d\.\dG/);
		assert.doesNotMatch(page, /CPU cores · 30m|MEMORY · 30m|┤/, "no chart until G");
		const charts = text(renderDetail(ctx, width, 50, { ...detailState(), charts: true }));
		assert.match(charts, /CPU cores · 30m +▓ pi +▒ indirect +│ MEMORY · 30m +▓ pi +▒ indirect/);
		assert.match(charts, /\d\.\dc┤[\s\S]* 0┤/, "the stacked charts with their axes");
		assert.doesNotMatch(charts, /CPU 30m|MEM 30m/, "in place of the trend rows");
		assert.match(charts, /TOP CONSUMERS/);
	}
});

test("a cursor keeps its selection in view, pages by what was drawn, and knows the rows it drew", () => {
	const cursor = new Cursor();
	assert.deepEqual(cursor.view(100, 10, 5), { start: 0, end: 10 });
	cursor.move(3, 100);
	assert.deepEqual(cursor.view(100, 10, 5), { start: 0, end: 10 }, "a move inside the window does not scroll");
	cursor.move(20, 100);
	assert.deepEqual(cursor.view(100, 10, 5), { start: 14, end: 24 }, "the window follows the selection no further than it must");
	assert.equal(cursor.rowAt(5), 14);
	assert.equal(cursor.rowAt(14), 23);
	assert.equal(cursor.rowAt(15), undefined);
	assert.equal(cursor.rowAt(4), undefined);
	cursor.page(1, 100);
	assert.equal(cursor.index, 32, "a page keeps one row of context");
	cursor.move(1000, 100);
	assert.equal(cursor.index, 99);
	assert.deepEqual(cursor.view(100, 10), { start: 90, end: 100 });
	assert.deepEqual(cursor.view(4, 10), { start: 0, end: 4 }, "a list that shrank keeps the cursor on its last row");
	assert.equal(cursor.index, 3);
	cursor.to(50, true);
	assert.deepEqual(cursor.view(100, 11), { start: 45, end: 56 }, "centered once");
	cursor.move(1, 100);
	assert.deepEqual(cursor.view(100, 11), { start: 45, end: 56 });
	assert.deepEqual(new Cursor().view(0, 10), { start: 0, end: 0 });

	const scroll = new Scroll();
	assert.deepEqual(scroll.view(100, 10), { start: 0, end: 10 });
	scroll.page(1);
	assert.deepEqual(scroll.view(100, 10), { start: 9, end: 19 });
	scroll.to("end");
	assert.deepEqual(scroll.view(100, 10), { start: 90, end: 100 });
	scroll.by(-1000);
	assert.deepEqual(scroll.view(5, 10), { start: 0, end: 5 });
});

test("columns sit side by side at their widths, and chips flow into as many rows as they need", () => {
	assert.deepEqual(columnWidths(100, 2), [48, 49]);
	assert.deepEqual(columnWidths(150, 3), [48, 48, 48]);
	assert.deepEqual(columnWidths(80, 1), [80]);
	const side = columns([{ lines: ["a", "bb"], width: 4 }, { lines: ["c"], width: 3 }]).map(strip);
	assert.deepEqual(side, ["a    │ c  ", "bb   │    "], "padded to the tallest, each to its width");
	assert.equal(columns([{ lines: ["a", "b", "c"], width: 1 }], 2).length, 2, "no taller than asked");
	assert.deepEqual(flow(["aaaa", "bbbb", "cccc"], 9, 1), ["aaaa bbbb", "cccc"]);
	assert.deepEqual(flow(["aaaa", "bbbb", "cccc"], 8, 1), ["aaaa", "bbbb", "cccc"]);
	assert.deepEqual(flow(["a-chip-wider-than-the-row", "b"], 5, 2), ["a-chip-wider-than-the-row", "b"], "a chip wider than a row has one to itself");
	assert.deepEqual(flow([], 10, 2), []);
	assert.deepEqual(flowPlaces([4, 4, 4], 9, 1), [{ row: 0, start: 0 }, { row: 0, start: 5 }, { row: 1, start: 0 }], "where flow puts each chip");
});

test("text from a process loses every control sequence before it is drawn, and keeps its words", async () => {
	const { safeLine, safeText } = await import("../src/manager/text.ts");
	assert.equal(safeText("\x1b[2J\x1b[H\x1b]0;stolen title\x07\x1b[31mred\x1b[0m line\nsecond\tline"), "red line\nsecond\tline", "a title, a color and a screen clear go; tabs and newlines stay");
	assert.equal(safeText("a\x1b]52;c;c3ludGhldGlj\x07b"), "ab", "a clipboard write goes with its payload");
	assert.equal(safeText("x\x1b]8;;http://example.com\x1b\\link\x1b]8;;\x1b\\y"), "xlinky", "a hyperlink keeps its text");
	assert.equal(safeText("p\x1bPq#0;2;0;0;0\x1b\\q"), "pq", "a device control string goes");
	for (const hostile of ["\x1b]0;never closed", "\x9b31m8-bit", "bell\x07 null\x00 del\x7f", "\x1b", "\x1bPnever closed"]) assert.ok(!/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(safeText(hostile)), `no control character is left in ${JSON.stringify(safeText(hostile))}`);
	assert.equal(safeLine("  Review\t the\nparser\x1b[0m  "), "Review the parser");
});

/** Rows at the end of a page that say nothing. */
function blankTail(lines: readonly string[], height: number): number {
	const last = lines.map(strip).findLastIndex((line) => line.trim() !== "");
	return height - 1 - (last + 1);
}

test("O9: the context page looks closer at the session under its cursor, and does not end in a blank half", () => {
	const ctx = fleetContext();
	for (const key of [...ctx.store.rows.keys()]) if (!["101", "102", "bigbox03:301"].includes(key)) ctx.store.rows.delete(key);
	const frame = renderContext(ctx, 140, 40, contextState());
	assert.ok(blankTail(frame, 40) <= 3, `three open sessions at 140×40 leave ${blankTail(frame, 40)} blank rows`);
	const page = text(frame);
	assert.match(page, /BY SESSION +CTX +TOKENS +WINDOW +FILL +HEADROOM +REQUESTS +\+\/REQ +LEFT/);
	assert.match(page, /^▌ HavenCity +[█░│]+ +152k +262k +58% +93\.7k +[▁▂▃▄▅▆▇█]+ +\+6\.0k +~15 /m, "fill, headroom to compaction, the latest requests, growth per request and the requests it leaves");
	assert.match(page, /[█░]+│░* +152k/, "the bar marks where compaction starts");
	assert.match(page, /── HavenCity · claude-opus-5-5 · 152k \/ 262k 58% · compacts at 246k: 93\.7k headroom/);
	assert.match(page, /COMPOSITION est\. +tokens +parts +window/);
	assert.match(page, /^assistant +█+[▏▎▍▌▋▊▉]? +36\.5k +24% +14%/m, "each part: tokens, share of the parts, share of the window");
	assert.match(page, /CONTEXT, LAST 24 REQUESTS +top = compaction/);
	assert.match(page, /246k┤/, "the history is drawn up to the compaction threshold");
	assert.match(page, /by tool, by source, largest: needs \/reload/, "what only a newer bridge sends is named, not left blank");
	assert.match(page, /CUMULATIVE \(open sessions\)[\s\S]*BY HOST[\s\S]*BY MODEL/);
	assert.match(text(renderContext(ctx, 212, 50, contextState())), /^assistant +█+[▏▎▍▌▋▊▉]? +36\.5k +24% +14% +88 +415/m, "a wide page adds the items and their mean size");

	// What is not known is a dash, never a zero.
	const young = ctx.store.rows.get("102")!;
	ctx.store.setState(102, { ...young.bridge!, context: { ...young.bridge!.context!, breakdown: { ...young.bridge!.context!.breakdown!, history: [90_000, 113_000] } } });
	assert.match(text(renderContext(ctx, 140, 40, contextState())), /^ {2}GatPi-Fleet .* 133k +[▁▂▃▄▅▆▇█ ]+ +— +— /m, "two requests are not a trend");
	const selected = ctx.store.rows.get("bigbox03:301")!;
	ctx.store.setState(301, { ...selected.bridge!, context: { tokens: null, window: 262_144, percent: null, breakdown: { ...selected.bridge!.context!.breakdown!, unattributed: null, totalBasis: "estimate" } } }, "bigbox03");
	const state = contextState();
	state.cursor.to(2);
	const unknown = text(renderContext(ctx, 140, 40, state));
	assert.match(unknown, /^▌ GatticLang@bigbox03 · unknown +[█░│]+ +— +262k +— +— /m, "after a compaction the total is unknown until the next response");
	assert.match(unknown, /── GatticLang@bigbox03 · claude-opus-5-5 · context unknown until the next response/);
	assert.doesNotMatch(unknown, /GatticLang@bigbox03[^\n]* 0%/);
	// An ended session has its fill and nothing else; one without a breakdown says what would bring it.
	const today = { ...contextState(), scope: "today" as const };
	const rows = text(renderContext(ctx, 140, 40, today)).split("\n").filter((line) => /^[ ▌] \S/.test(line) && !line.includes("BY SESSION"));
	today.cursor.to(rows.findIndex((line) => line.includes("ShredRun")));
	assert.match(text(renderContext(ctx, 140, 40, today)), /▌ ShredRun › .*· unknown[\s\S]*ended: fill only\. Composition is known only while a session is open\./);
	ctx.store.setState(101, { ...ctx.store.rows.get("101")!.bridge!, context: { tokens: 90_000, window: 200_000, percent: 45 } });
	const plain = contextState();
	plain.cursor.to(1);
	assert.match(text(renderContext(ctx, 140, 40, plain)), /▌ HavenCity · no breakdown[\s\S]*no breakdown: this session's bridge predates it and needs \/reload\./);
});

test("O10: the bridge's second level is drawn beside the composition: by tool, by schema, by source, the largest items and recency", () => {
	const ctx = fleetContext();
	const context = ctx.selected!.bridge!.context!;
	patch(ctx, { context: { ...context, breakdown: { ...context.breakdown!, detail: {
		toolResults: [{ tool: "bash", tokens: 9600, count: 41 }, { tool: "read\x1b]0;x\x07", tokens: 5100, count: 17 }, { tool: "other", tokens: 2000, count: 30 }],
		toolSchemas: [{ tool: "roadmap_update", tokens: 1900 }, { tool: "media_runtime", tokens: 1600 }, { tool: "other", tokens: 1800 }],
		activeTools: 38,
		assistant: { text: 4000, thinking: 10_000, toolCalls: 4200 },
		injected: [{ source: "cognitive-automation", tokens: 1500, count: 9 }, { source: "memory", tokens: 780, count: 3 }],
		largest: [{ part: "toolResults", tool: "bash", tokens: 2100, turnsAgo: 14 }, { part: "assistant", tokens: 1200, turnsAgo: 0 }, { part: "user", tokens: 900, turnsAgo: 1 }],
		recency: { recent: 12_000, middle: 20_000, older: 9000 },
	} } } });
	const state = contextState();
	state.cursor.to(5);
	const frame = renderContext(ctx, 212, 50, state);
	const page = text(frame);
	assert.match(page, /^▌ GatticLang@bigbox03 /m);
	assert.match(page, /│ TOOL RESULTS est\. by tool +tokens +n +mean/);
	assert.match(page, /│ bash +█+ +9\.6k +41 +234/);
	assert.match(page, /│ read +█+[▏▎▍▌▋▊▉]? +5\.1k +17 +300/, "a tool's name is drawn without the control sequences it carried");
	assert.match(page, /│ other +█+[▏▎▍▌▋▊▉]? +2\.0k +30 +67/);
	assert.match(page, /│ TOOL SCHEMAS est\. · 38 active +tokens *│?[\s\S]*│ roadmap_update +█+ +1\.9k[\s\S]*│ media_runtime +█+[▏▎▍▌▋▊▉]? +1\.6k/);
	assert.match(text(renderContext(ctx, 264, 50, state)), /TOOL RESULTS est\. by tool +tokens +n +mean +│ TOOL SCHEMAS est\. · 38 active +tokens *│?.*\n.*bash +█+ +9\.6k +41 +234 +│ roadmap_update/, "with room the two tables stand side by side");
	assert.match(page, /ASSISTANT +text 4\.0k · thinking 10\.0k · tool calls 4\.2k/);
	assert.match(page, /INJECTED +cognitive-automation 1\.5k \(9\) · memory 780 \(3\)/);
	assert.match(page, /LARGEST +tool result bash 2\.1k, 14 turns ago[^\n]*\n[^\n]* assistant 1\.2k, this turn[^\n]*\n[^\n]* user 900, 1 turn ago/);
	assert.match(page, /RECENCY +last 5 turns 12\.0k · turns 6 to 20 20\.0k · older 9\.0k/);
	assert.match(page, /COMPOSITION est\.[\s\S]*CONTEXT, LAST 24 REQUESTS/, "with the second level beside it, the history goes under the table");
	assert.doesNotMatch(page, /needs \/reload/);
	for (const line of frame) assert.ok(!/\x1b\]|\x07/.test(line));
	// A narrower page stacks them: the table, the history, then the second level.
	const narrow = text(renderContext(ctx, 140, 50, state));
	assert.match(narrow, /COMPOSITION est\.[\s\S]*CONTEXT, LAST 24 REQUESTS[\s\S]*TOOL RESULTS est\. by tool[\s\S]*RECENCY/);
});
