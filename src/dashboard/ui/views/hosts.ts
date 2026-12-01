// The machines of the fleet: this one and the remote hosts, as the main page's grid (memory, and GPU
// where a machine has one, at every size) and as the hosts table.
import { visibleWidth } from "@earendil-works/pi-tui";
import type { HostSample } from "../../../manager/collectors/procs.ts";
import type { RemoteHost } from "../../../manager/remote/host.ts";
import { hostIndexing, hostUsage, startOfToday } from "../../../manager/usage/report.ts";
import type { GpuSummary } from "../../../relay/protocol.ts";
import { gauge, sparkline } from "../charts.ts";
import { fit, fitRight, fmtBytes, fmtCost, fmtDuration, oneLine } from "../format.ts";
import { flow } from "../layout.ts";
import { levelColor, type Paint, theme } from "../theme.ts";
import { FIELD_WIDTH, field, type ViewContext } from "./shared.ts";

const INDENT = " ".repeat(FIELD_WIDTH);
/** Samples behind a trend: two and a half minutes at 2 s. */
const TREND_SAMPLES = 75;
const TREND_WIDTH = 5;
const GAUGE_WIDTH = 6;
/** A gauge under its name in a grid without figures: as wide as beside a figure while the grid has the room, widest first. */
const NAMED_GAUGE_WIDTHS = [GAUGE_WIDTH, 5, 4] as const;
/** A gauge under its initial. */
const INITIAL_GAUGE_WIDTH = 3;

/** A remote host's link for pickers: online (and which machine), connecting, or offline and why. */
export function hostStatusText(remote: RemoteHost, now: number): string {
	const status = remote.status;
	switch (status.kind) {
		case "online":
			return `online · ${status.hostname}`;
		case "connecting":
			return "connecting…";
		case "offline":
			return `offline ${fmtDuration(now - status.since)}: ${status.error}`;
	}
}

export interface Machine {
	/** The remote host's name in hosts.json; absent for this machine. */
	host?: string;
	name: string;
	link: RemoteHost["status"]["kind"];
	/** Offline: since when, and why. */
	since?: number;
	error?: string;
	/** Absent until the first sample, and while the machine is not online. */
	vitals?: HostSample;
	gpu?: GpuSummary;
	cpuTrend: number[];
	gpuTrend: number[];
}

/** This machine first, then the remote hosts in hosts.json order: every machine keeps its place. */
export function machines(ctx: ViewContext): Machine[] {
	const local: Machine = {
		name: ctx.localName,
		link: "online",
		vitals: ctx.store.host,
		gpu: ctx.gpu.available ? ctx.store.gpu : undefined,
		cpuTrend: ctx.store.hostCpu.last(TREND_SAMPLES),
		gpuTrend: ctx.store.gpuUtil.last(TREND_SAMPLES),
	};
	const remotes = [...ctx.remotes.values()].map((remote): Machine => {
		const status = remote.status;
		const online = status.kind === "online";
		return {
			host: remote.name,
			name: remote.name,
			link: status.kind,
			since: status.kind === "offline" ? status.since : undefined,
			error: status.kind === "offline" ? oneLine(status.error) : undefined,
			vitals: online ? remote.vitals?.host : undefined,
			gpu: online ? remote.vitals?.gpu : undefined,
			cpuTrend: remote.cpu.last(TREND_SAMPLES),
			gpuTrend: remote.gpu.last(TREND_SAMPLES),
		};
	});
	return [local, ...remotes];
}

/** `8.3/15G`: used and total, with the unit once when both share it. */
function pair(used: number, total: number): [used: string, total: string] {
	const [a, b] = [fmtBytes(used), fmtBytes(total)];
	return [a.at(-1) === b.at(-1) ? a.slice(0, -1) : a, `/${b}`];
}

export function sizePair(used: number, total: number): string {
	const [a, b] = pair(used, total);
	return `${theme.text(a)}${theme.dim(b)}`;
}

/** The pair in the color of how full it is, once that is worth a color. */
function fullness(used: number, total: number): string {
	const fraction = share(used, total);
	return fraction >= 0.6 ? levelColor(fraction)(pair(used, total).join("")) : sizePair(used, total);
}

function percent(fraction: number): string {
	return `${Math.round(fraction * 100)}%`;
}

function share(used: number, total: number): number {
	return total > 0 ? used / total : 0;
}

/**
 * How much a cell says. Memory is in every tier, and so are GPU use and GPU memory for a machine with a GPU.
 * Only 1 has figures, beside its trends and gauges: among more machines than it has room for, figures bury the names, and the hosts table has them all.
 * 2 is a gauge each for CPU, memory, GPU use and GPU memory (`vram`), 3 the same without CPU, 4 those three shorter and under their initials (`m`, `g`, `v`).
 * How busy is drawn in the accent and how full in the color of its level, so that what stands out is what is running out.
 */
type Tier = 1 | 2 | 3 | 4;

interface Part {
	text: string;
	/** Spaces before the part. */
	gap: number;
	right?: boolean;
}

interface Cell {
	head: string;
	/** An online machine's gauges and figures, aligned with those of the cells above and below. */
	parts: Part[];
	/** Any other machine: its link in the `room` the column leaves after the name. */
	note?: (room: number) => string;
}

/** `gaugeWidth` is that of a gauge under its name. */
function cell(machine: Machine, now: number, tier: Tier, gaugeWidth: number = GAUGE_WIDTH): Cell {
	if (machine.link === "connecting") return { head: `${theme.dim("…")} ${theme.muted(machine.name)}`, parts: [], note: () => theme.dim("connecting") };
	if (machine.link === "offline") {
		const short = `offline ${fmtDuration(now - (machine.since ?? now))}`;
		const long = `${short}: ${machine.error ?? ""}`;
		return { head: `${theme.error("✖")} ${theme.muted(machine.name)}`, parts: [], note: (room) => theme.dim(room >= short.length + 12 ? long : short) };
	}
	const head = `${theme.working("●")} ${theme.text(machine.name)}`;
	const host = machine.vitals;
	if (!host) return { head, parts: [], note: () => theme.dim("…") };
	const mem = share(host.memUsed, host.memTotal);
	const gpu = machine.gpu;
	const gpuMem = gpu ? share(gpu.memUsed, gpu.memTotal) : 0;
	const parts: Part[] = [];
	if (tier === 1) {
		const wide = 2;
		parts.push({ text: `${theme.muted("cpu")} ${sparkline(machine.cpuTrend, TREND_WIDTH, 1)}`, gap: wide }, { text: theme.muted(percent(host.cpu)), gap: 1, right: true });
		parts.push({ text: `${theme.muted("mem")} ${gauge(mem, gaugeWidth)}`, gap: wide }, { text: sizePair(host.memUsed, host.memTotal), gap: 1, right: true });
		if (gpu) parts.push({ text: `${theme.muted("gpu")} ${sparkline(machine.gpuTrend, TREND_WIDTH, 1)}`, gap: wide }, { text: theme.text(percent(gpu.utilization)), gap: 1, right: true }, { text: sizePair(gpu.memUsed, gpu.memTotal), gap: 1, right: true });
	} else {
		const meter = (name: string, fraction: number, paint?: Paint): Part =>
			tier === 4 ? { text: `${theme.muted(name[0])}${gauge(fraction, INITIAL_GAUGE_WIDTH, paint)}`, gap: 1 } : { text: `${theme.muted(name)} ${gauge(fraction, gaugeWidth, paint)}`, gap: 2 };
		if (tier === 2) parts.push(meter("cpu", host.cpu, theme.accent));
		parts.push(meter("mem", mem));
		if (gpu) parts.push(meter("gpu", gpu.utilization, theme.accent), meter("vram", gpuMem));
	}
	return { head, parts };
}

/** A column of the grid: the widths its cells' names and figures are padded to. */
interface Shape {
	head: number;
	parts: { width: number; gap: number }[];
	width: number;
}

/** The columns of `cells` in rows of `count`: each as wide as its widest cell. */
function gridShapes(cells: readonly Cell[], count: number): Shape[] {
	return Array.from({ length: count }, (_, column) => {
		const members = cells.filter((_, index) => index % count === column);
		const head = Math.max(0, ...members.map((entry) => visibleWidth(entry.head)));
		const parts: Shape["parts"] = [];
		for (const entry of members) {
			entry.parts.forEach((part, index) => {
				parts[index] = { width: Math.max(parts[index]?.width ?? 0, visibleWidth(part.text)), gap: part.gap };
			});
		}
		const figures = parts.reduce((sum, part) => sum + part.gap + part.width, 0);
		const notes = Math.max(0, ...members.map((entry) => (entry.note ? 1 + visibleWidth(entry.note(0)) : 0)));
		return { head, parts, width: head + Math.max(figures, notes) };
	});
}

/** `cells` drawn in the columns `shapes`, their figures aligned with those above and below. */
function gridRows(cells: readonly Cell[], shapes: readonly Shape[], gap: number): string[] {
	const rows: string[] = [];
	for (let start = 0; start < cells.length; start += shapes.length) {
		const row = cells.slice(start, start + shapes.length).map((entry, column) => {
			const shape = shapes[column];
			const figures = entry.note
				? ` ${entry.note(shape.width - shape.head - 1)}`
				: entry.parts.map((part, index) => `${" ".repeat(part.gap)}${part.right ? fitRight(part.text, shape.parts[index].width) : fit(part.text, shape.parts[index].width)}`).join("");
			return fit(`${fit(entry.head, shape.head)}${figures}`, shape.width);
		});
		rows.push(row.join(" ".repeat(gap)).trimEnd());
	}
	return rows;
}

/** The grid in at most `maxRows` rows that are no wider than `width`, if the cells allow it. Nothing is drawn for a grid that does not fit. */
function gridWithin(cells: readonly Cell[], width: number, gap: number, maxRows: number): string[] | undefined {
	for (let rows = 1; rows <= Math.min(maxRows, cells.length); rows++) {
		const shapes = gridShapes(cells, Math.ceil(cells.length / rows));
		if (shapes.reduce((sum, shape) => sum + shape.width, 0) + gap * (shapes.length - 1) <= width) return gridRows(cells, shapes, gap);
	}
	return undefined;
}

/** Richest first: two rows for anything. Gauges shorten before CPU goes, and take a third row before they lose their names. */
const GRID_STEPS: readonly (readonly [tier: Tier, rows: number, gaugeWidth?: number])[] = [
	[1, 2],
	...NAMED_GAUGE_WIDTHS.map((width) => [2, 2, width] as const),
	...NAMED_GAUGE_WIDTHS.map((width) => [3, 2, width] as const),
	...NAMED_GAUGE_WIDTHS.map((width) => [3, 3, width] as const),
	[4, 3],
];
/** Spaces between two cells of a row. */
const GRID_GAP: Record<Tier, number> = { 1: 4, 2: 3, 3: 3, 4: 2 };

/** A cell on its own, as wide as what it says. */
function loose(entry: Cell): string {
	return `${entry.head}${entry.note ? ` ${entry.note(0)}` : entry.parts.map((part) => `${" ".repeat(part.gap)}${part.text}`).join("")}`;
}

/** The grid as last drawn, and what it was drawn from: samples arrive every two seconds, frames several times a second. */
let drawn: { inputs: unknown[]; lines: string[] } | undefined;

/**
 * One cell per machine. Space takes figures and trends, then CPU, then the gauges' names and length, then the alignment of the cells;
 * it never takes a machine's memory gauge, so many machines on a narrow terminal take the rows they need.
 */
export function hostGrid(ctx: ViewContext, width: number): string[] {
	// A sample replaces the objects it changes; an offline host's time shows seconds.
	const inputs: unknown[] = [width, Math.floor(ctx.now / 1000), ctx.localName, ctx.store.host, ctx.store.gpu, ctx.gpu.available, ctx.remotes.size];
	for (const remote of ctx.remotes.values()) inputs.push(remote, remote.status, remote.vitals);
	if (drawn && drawn.inputs.length === inputs.length && drawn.inputs.every((input, index) => input === inputs[index])) return drawn.lines;
	const all = machines(ctx);
	const room = Math.max(1, width - FIELD_WIDTH);
	let grid: string[] | undefined;
	for (const [tier, rows, gaugeWidth] of GRID_STEPS) {
		grid = gridWithin(all.map((machine) => cell(machine, ctx.now, tier, gaugeWidth)), room, GRID_GAP[tier], rows);
		if (grid) break;
	}
	grid ??= flow(all.map((machine) => loose(cell(machine, ctx.now, 4))), room, GRID_GAP[4]);
	const label = field(all.length > 1 ? "HOSTS" : "HOST");
	const lines = grid.map((line, index) => fit(`${index === 0 ? label : INDENT}${line}`, width));
	drawn = { inputs, lines };
	return lines;
}

function count(value: number, paint: (text: string) => string, glyph: string): string {
	return value ? paint(`${glyph} ${value}`) : theme.faint(`${glyph} 0`);
}

/** Width from which the hosts table has all of its columns. */
const TABLE_FULL_WIDTH = 96;

/** Every machine with everything known about it: where the figures are read when the grid has only gauges. A narrow table keeps link, CPU, memory, GPU and sessions. */
export function hostsTable(ctx: ViewContext, width: number): string[] {
	const all = machines(ctx);
	const full = width >= TABLE_FULL_WIDTH;
	const rows = ctx.store.ordered().filter((row) => row.exitedAt === undefined);
	const spend = new Map(hostUsage(ctx.usage, startOfToday(ctx.now), "cost", [...ctx.remotes.keys()]).map(({ host, value }) => [host, value]));
	const nameWidth = Math.min(full ? 24 : 16, Math.max(8, ...all.map((machine) => visibleWidth(machine.name))) + 2);
	const memoryWidth = full ? GAUGE_WIDTH + 10 : 9;
	const line = (cell: Record<"host" | "link" | "cpu" | "load" | "cores" | "memory" | "gpu" | "sessions" | "today" | "note", string>): string =>
		fit([
			fit(cell.host, nameWidth), fit(cell.link, 13), fitRight(cell.cpu, 4),
			...(full ? [fitRight(cell.load, 5), fitRight(cell.cores, 5)] : []),
			` ${fit(cell.memory, memoryWidth)}`, fit(cell.gpu, 14), fit(cell.sessions, 8),
			...(full ? [fitRight(cell.today, 7), ` ${cell.note}`] : []),
		].join(" "), width);
	const none = theme.faint("—");
	const lines = [theme.dim(line({ host: "HOST", link: "LINK", cpu: "CPU", load: "LOAD", cores: "CORES", memory: "MEMORY", gpu: "GPU", sessions: "SESSIONS", today: "TODAY $", note: "" }))];
	for (const machine of all) {
		const mine = rows.filter((row) => row.host === machine.host);
		const working = mine.filter((row) => row.status.kind === "working" || row.status.kind === "rate-limited" || row.status.kind === "stalled").length;
		const waiting = mine.filter((row) => row.status.kind === "needs-you" || row.status.kind === "error").length;
		const today = spend.get(machine.host) ?? 0;
		const remote = machine.host === undefined ? undefined : ctx.remotes.get(machine.host);
		const host = machine.vitals;
		const gpu = machine.gpu;
		// A narrow table has no column for why a host is offline, and nothing else to say about it.
		if (!full && machine.link === "offline") {
			lines.push(fit(`${fit(`${theme.error("✖")} ${theme.muted(machine.name)}`, nameWidth)} ${theme.error(`offline ${fmtDuration(ctx.now - (machine.since ?? ctx.now))}`)}  ${theme.dim(machine.error ?? "")}`, width));
			continue;
		}
		lines.push(line({
			host: machine.link === "online" ? `${theme.working("●")} ${theme.text(machine.name)}` : machine.link === "offline" ? `${theme.error("✖")} ${theme.muted(machine.name)}` : `${theme.dim("…")} ${theme.muted(machine.name)}`,
			link: machine.link === "offline" ? theme.error(`offline ${fmtDuration(ctx.now - (machine.since ?? ctx.now))}`) : machine.link === "online" ? theme.muted(machine.host === undefined ? "this machine" : "online") : theme.dim("connecting"),
			cpu: host ? theme.text(percent(host.cpu)) : none,
			load: host ? theme.muted(host.load1.toFixed(1)) : none,
			cores: host ? theme.muted(String(host.cores)) : none,
			memory: host ? `${full ? `${gauge(share(host.memUsed, host.memTotal), GAUGE_WIDTH)} ` : ""}${sizePair(host.memUsed, host.memTotal)}` : none,
			gpu: gpu ? `${fitRight(theme.text(percent(gpu.utilization)), 4)} ${fullness(gpu.memUsed, gpu.memTotal)}` : none,
			sessions: mine.length ? `${count(working, theme.working, "⠿")} ${count(waiting, theme.waiting, "◆")}` : none,
			today: today > 0 ? theme.text(fmtCost(today)) : none,
			note: machine.link === "offline" ? theme.dim(machine.error ?? "") : remote && hostIndexing(ctx.usage, remote) ? theme.waiting("indexing usage…") : "",
		}));
	}
	return lines;
}
