// The memories page: what GatPi-Harness remembers about the selected session's project. A list to
// search, filter and sort, with the memory under the cursor in full; recall, the memories a pi
// session would bring back for a prompt, ranked as the session ranks them; and a memory added,
// rewritten or removed by hand. The text is a session's or a person's and is drawn as plain text; an
// assistant turn, of which the harness keeps only a hash, shows its response from the session's log.
import { Key, matchesKey, type SelectItem, type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import { type MemoryChange, type MemoryDraft, memoryChangeBlocked, NEW_MEMORY } from "../../../manager/memory/change.ts";
import type { MemoryTarget, MemoryView } from "../../../manager/memory/monitor.ts";
import { MEMORY_FACETS, MEMORY_SORTS, MEMORY_WINDOW_MAX, type MemoryFacet, type MemoryFilters, type MemoryPage, type MemoryQuery, type MemoryRow, type MemorySort } from "../../../manager/memory/query.ts";
import { RECALL_SCOPES, type RecallScope } from "../../../manager/memory/recall.ts";
import { hostRows, rowCwd, rowLabel, type SessionRow } from "../../../manager/model/store.ts";
import { fit, fitRight, fmtDuration, oneLine, shortPath } from "../format.ts";
import { Cursor, listClick } from "../list.ts";
import { Memo } from "../memo.ts";
import type { Page, PageHost } from "../page.ts";
import { theme } from "../theme.ts";
import { background, chips, FIELD_WIDTH, field, plainLines, rule, titleBar, type ViewContext } from "./shared.ts";

export interface MemoriesState {
	cursor: Cursor;
	/** Find: every word of the text occurs in a listed memory, which also matches the filters. */
	text: string;
	filters: MemoryFilters;
	sort: MemorySort;
	/** A prompt whose recall is listed instead, and whose recall it is. */
	recall?: { text: string; scope: RecallScope };
}

export function memoriesState(): MemoriesState {
	return { cursor: new Cursor(), text: "", filters: {}, sort: "newest" };
}

export const SORT_LABELS: Record<MemorySort, string> = { newest: "newest", oldest: "oldest", recalled: "last recalled", used: "most recalled", confidence: "confidence", title: "title" };
export const SCOPE_LABELS: Record<RecallScope, string> = { turn: "a turn", command: "/cognitive-memory" };

/** The list is asked for in windows of MEMORY_WINDOW_MAX rows that move by this many, so the rows around the cursor are always among them. */
const WINDOW_STEP = 100;
/** Rows a page needs before the memory under the cursor is shown below the list: its rule, when, from and a few lines of its text. */
const INSPECT_MIN_ROWS = 8;
const INDENT = " ".repeat(FIELD_WIDTH);
/** Columns of the recalled prompt that stay readable beside the hint of its keys. */
const HINT_MIN_PROMPT = FIELD_WIDTH + 24;
const TYPE_WIDTH = 10;
const AGE_WIDTH = 7;
const CONFIDENCE_WIDTH = 4;
const RECALLS_WIDTH = 8;
const VERIFICATION_WIDTH = 12;
const RANK_WIDTH = 2;
const SCORE_WIDTH = 5;

/** The project whose memories the page shows: the selected session's. */
export function memoryTarget(row: SessionRow | undefined): MemoryTarget | undefined {
	const cwd = row && rowCwd(row);
	return row && cwd ? { host: row.host, cwd } : undefined;
}

/** Why the memories of `target` cannot be changed now: a session open in the project that would write its own copy over the change. */
export function memoryReadOnly(ctx: ViewContext, target: MemoryTarget): string | undefined {
	return memoryChangeBlocked(hostRows(ctx.store.ordered(), target.host), target.cwd);
}

/** What the page asks for its state: the recall, or the window of the list around the cursor. */
export function memoryQuery(state: MemoriesState): MemoryQuery {
	if (state.recall) return { mode: "recall", text: state.recall.text, scope: state.recall.scope };
	const offset = Math.max(0, Math.floor(state.cursor.index / WINDOW_STEP) * WINDOW_STEP - WINDOW_STEP);
	return { mode: "find", text: state.text, filters: state.filters, sort: state.sort, offset, limit: MEMORY_WINDOW_MAX };
}

function count(value: number): string {
	return value.toLocaleString("en-US");
}

function ago(at: number, now: number): string {
	return at > now ? `in ${fmtDuration(at - now)}` : `${fmtDuration(now - at)} ago`;
}

function verificationText(value: string): string {
	switch (value) {
		case "verified": return theme.working(value);
		case "corroborated": return theme.text(value);
		case "speculative":
		case "stale": return theme.waiting(value);
		case "contradicted": return theme.error(value);
		default: return theme.muted(value);
	}
}

/** An assistant turn whose text no session log read has: what the harness keeps of it, and whether the logs are still being read. */
function responseLabel(response: NonNullable<MemoryRow["response"]>, pending: boolean): string {
	return `${responseSize(response)} · ${missingText(pending)}`;
}

function responseSize(response: NonNullable<MemoryRow["response"]>): string {
	return `${count(response.chars)} chars · ${count(response.lines)} ${response.lines === 1 ? "line" : "lines"}`;
}

function missingText(pending: boolean): string {
	return pending ? "reading session logs…" : "no session log has it";
}

/** The text a row shows: what the entry says, or an assistant turn's response; `missing` when only what the harness keeps of the response can be said. */
function rowText(row: MemoryRow, pending: boolean): { text: string; missing: boolean } {
	if (!row.response) return { text: row.content, missing: false };
	if (row.response.text !== undefined) return { text: row.response.text, missing: false };
	return { text: responseLabel(row.response, pending), missing: true };
}

/** The factors of a recall score in the order the session weighs them, and the penalties that applied. */
function factorParts(row: MemoryRow): [string, string][] {
	const factors = row.factors;
	if (!factors) return [];
	const parts: [string, string][] = [
		["semantic", factors.semantic.toFixed(2)], ["symbolic", factors.symbolic.toFixed(2)], ["recency", factors.recency.toFixed(2)], ["recalled", factors.accessRecency.toFixed(2)],
		["confidence", factors.confidence.toFixed(2)], ["verification", factors.verification.toFixed(2)], ["usage", factors.usage.toFixed(2)], ["architecture", factors.architecture.toFixed(2)],
	];
	if (factors.speculativePenalty !== 1) parts.push(["speculative", `×${factors.speculativePenalty}`]);
	if (factors.stalePenalty !== 1) parts.push(["expired", `×${factors.stalePenalty}`]);
	return parts;
}

/** A memory in full as plain text, for the full-screen reader. `pending`: session logs are being read for assistant turns' texts. */
export function memoryText(row: MemoryRow, now: number, pending: boolean): string {
	const stamp = (at: number) => `${ago(at, now)} (${new Date(at).toISOString()})`;
	const lines = [
		row.title,
		`${row.id} · ${row.type} · ${row.verification}${row.speculative ? " · speculative" : ""}`,
		"",
		`updated       ${stamp(row.updatedAt)}`,
		`created       ${stamp(row.createdAt)}`,
		`recalled      ${row.recalledAt === undefined ? "never" : `${count(row.recalls)}× · last ${stamp(row.recalledAt)}`}`,
	];
	if (row.expiresAt !== undefined) lines.push(`${row.expiresAt > now ? "expires" : "expired"}       ${stamp(row.expiresAt)}`);
	lines.push(`source        ${row.source}`, `confidence    ${row.confidence.toFixed(2)}`, `architecture  ${row.architectureWeight.toFixed(2)}`);
	if (row.tags.length) lines.push(`tags          ${row.tags.join("  ")}`);
	if (row.paths.length) lines.push(`paths         ${row.paths.join("  ")}`);
	if (row.symbols.length) lines.push(`symbols       ${row.symbols.join("  ")}`);
	if (row.score !== undefined) lines.push(`recall score  ${row.score.toFixed(3)}  (${factorParts(row).map(([name, value]) => `${name} ${value}`).join(" · ")})`);
	// Below: the response's text, or what the harness keeps of it.
	if (row.response) lines.push(`response      ${responseSize(row.response)} · ${row.response.text === undefined ? missingText(pending) : "the text below is from its session log"}`);
	return [...lines, "", row.response?.text ?? row.content].join("\n");
}

/** The memory under the cursor in `rows` lines: when and where it comes from, how a recall scored it, and its text. */
function inspector(row: MemoryRow, now: number, width: number, rows: number, pending: boolean): string[] {
	const separator = theme.dim(" · ");
	const title = [theme.bold(theme.text(row.title)), theme.dim(row.id), theme.text(row.type), verificationText(row.verification)].join(separator);
	const when = [
		`${theme.dim("updated")} ${theme.text(ago(row.updatedAt, now))}`,
		Math.abs(row.createdAt - row.updatedAt) >= 1000 ? `${theme.dim("created")} ${theme.text(ago(row.createdAt, now))}` : "",
		row.recalledAt === undefined ? theme.dim("never recalled") : `${theme.dim("recalled")} ${theme.text(`${count(row.recalls)}×`)}${theme.dim(", last")} ${theme.text(ago(row.recalledAt, now))}`,
		row.expiresAt === undefined ? "" : theme.waiting(`${row.expiresAt > now ? "expires" : "expired"} ${ago(row.expiresAt, now)}`),
	].filter(Boolean);
	const from = [
		theme.text(row.source),
		row.response?.text === undefined ? "" : theme.dim("text from its session log"),
		`${theme.dim("confidence")} ${theme.text(row.confidence.toFixed(2))}`,
		`${theme.dim("architecture")} ${theme.text(row.architectureWeight.toFixed(2))}`,
		row.speculative ? theme.waiting("speculative") : "",
	].filter(Boolean);
	const lines = [rule(width, title), fit(`${field("WHEN")}${when.join(separator)}`, width), fit(`${field("FROM")}${from.join(separator)}`, width)];
	if (row.tags.length) lines.push(fit(`${field("TAGS")}${theme.text(row.tags.join("  "))}`, width));
	if (row.paths.length || row.symbols.length) lines.push(fit(`${field("PATHS")}${theme.text([...row.paths, ...row.symbols].join("  "))}`, width));
	if (row.score !== undefined) lines.push(fit(`${field("SCORE")}${theme.bold(theme.text(row.score.toFixed(3)))}   ${factorParts(row).map(([name, value]) => `${theme.dim(name)} ${theme.text(value)}`).join(separator)}`, width));
	const shown = rowText(row, pending);
	const text = shown.missing ? [theme.dim(shown.text)] : plainLines(shown.text, Math.max(1, width - FIELD_WIDTH - 1));
	lines.push(fit(`${field("TEXT")}${text[0] || theme.dim("empty")}`, width));
	const room = rows - lines.length;
	const rest = text.slice(1);
	if (rest.length > room && room > 0) lines.push(...rest.slice(0, room - 1).map((line) => fit(`${INDENT}${line}`, width)), fit(`${INDENT}${theme.dim(`… ${count(rest.length - room + 1)} more lines`)}`, width));
	else lines.push(...rest.map((line) => fit(`${INDENT}${line}`, width)));
	return lines.slice(0, rows);
}

/** Rows the longest memory of `page` needs below the list, so the list keeps its height as the cursor moves. Long lines are counted by their length, not wrapped. */
function inspectorRows(page: MemoryPage, width: number): number {
	const textWidth = Math.max(1, width - FIELD_WIDTH - 1);
	let most = 0;
	for (const row of page.rows) {
		let rows = 3 + Number(row.tags.length > 0) + Number(row.paths.length + row.symbols.length > 0) + Number(row.score !== undefined);
		for (const line of rowText(row, false).text.split("\n")) rows += Math.max(1, Math.ceil(line.length / textWidth));
		most = Math.max(most, rows);
	}
	return most;
}

const inspectorRowsOf = new Memo<MemoryPage, number>();

/** The page's second line: whose memories, how many, how many of them are listed, and the order or the recall's scope. */
function summaryLine(session: SessionRow | undefined, target: MemoryTarget | undefined, view: MemoryView, state: MemoriesState, width: number, now: number, position: string, readOnly: boolean): string {
	const page = view.page;
	const separator = theme.dim(" · ");
	const project = session && target ? `${theme.text(`${session.slot !== undefined ? `${session.slot} ` : ""}${rowLabel(session)}`)}${separator}${theme.dim(target.host === undefined ? shortPath(target.cwd) : target.cwd)}` : "";
	const counts: string[] = [];
	if (page?.savedAt !== undefined) {
		if (state.recall) counts.push(`${theme.text(`${count(page.rows.length)} recalled`)} ${theme.muted(`of the ${count(page.matched)} scored`)}`, theme.muted(`${count(page.total)} memories`));
		else counts.push(theme.text(`${count(page.total)} ${page.total === 1 ? "memory" : "memories"}`), page.matched < page.total - page.skipped ? theme.text(`${count(page.matched)} match`) : "");
		if (page.skipped) counts.push(theme.waiting(`${count(page.skipped)} not in the harness's format`));
		counts.push(theme.muted(`saved ${ago(page.savedAt, now)}`));
	}
	// A or E says which session stands in the way, and how to change that.
	if (readOnly) counts.push(theme.waiting("read-only"));
	if (view.pending) counts.push(theme.dim("reading…"));
	else if (page?.responsesPending) counts.push(theme.dim("reading session logs…"));
	if (view.error && page) counts.push(theme.waiting(view.error));
	const left = ` ${theme.bold(theme.text("Memories"))}  ${project}${counts.length ? `   ${counts.filter(Boolean).join(separator)}` : ""}${position ? theme.dim(`   ${position}`) : ""}`;
	// Every order is named where there is room for them beside the counts; otherwise the one in force.
	const orders = chips(MEMORY_SORTS, state.sort, (sort) => SORT_LABELS[sort]);
	const right = state.recall ? chips(RECALL_SCOPES, state.recall.scope, (scope) => SCOPE_LABELS[scope]) : visibleWidth(left) + 1 + visibleWidth(orders) <= width ? orders : chips([state.sort], state.sort, (sort) => SORT_LABELS[sort]);
	return `${fit(left, width - visibleWidth(right) - 1)} ${right}`;
}

/** The page's third line, when there is something to say: the text and the filters of the list, or the prompt recalled. */
function criteriaLine(state: MemoriesState, width: number): string | undefined {
	if (state.recall) {
		const prompt = `${field("RECALL")}${theme.text(state.recall.text)}`;
		const hint = theme.dim("f whose recall · l another prompt · Esc the list");
		// The hint goes first on a terminal without room for it beside the prompt.
		const room = width - visibleWidth(hint) - 1;
		return room >= HINT_MIN_PROMPT ? `${fit(prompt, room)} ${hint}` : fit(prompt, width);
	}
	const filters = MEMORY_FACETS.filter((facet) => state.filters[facet] !== undefined).map((facet) => `${theme.dim(`${facet}:`)} ${theme.text(state.filters[facet]!)}`);
	if (!state.text && !filters.length) return undefined;
	const parts = [state.text ? `${field("FIND")}${theme.text(state.text)}` : "", filters.length ? `${state.text ? `   ${theme.dim("FILTER")}  ` : field("FILTER")}${filters.join(theme.dim(" · "))}` : ""];
	return fit(parts.join(""), width);
}

/** Why there is no list to draw, in a line and an optional second one. */
function vacancy(session: SessionRow | undefined, target: MemoryTarget | undefined, view: MemoryView, state: MemoriesState): [string, string] | undefined {
	if (!session) return ["No session selected.", "The page lists the memories of the selected session's project."];
	if (!target) return [`The project directory of ${rowLabel(session)} is not known.`, "A session reports it once its bridge is connected."];
	const page = view.page;
	if (!page) return view.error ? [`The memories of this project cannot be asked for: ${view.error}.`, ""] : ["Reading…", ""];
	if (page.error) return [`The memories of this project cannot be shown: ${page.error}.`, ".pi/cognitive-automation/cognitive-memory.json in the project is GatPi-Harness's file."];
	if (page.savedAt === undefined) return ["No memories recorded in this project.", "GatPi-Harness writes them as pi sessions work in it."];
	if (page.rows.length) return undefined;
	// Matches without rows: the window asked for lies past them, and the next answer brings the right one.
	if (view.pending || (!state.recall && page.matched > 0)) return ["Reading…", ""];
	if (state.recall) return state.recall.scope === "turn"
		? ["A session would recall nothing for this prompt when a turn starts.", "A turn recalls semantic, procedural and strategic memories only; f lists what /cognitive-memory recalls for it."]
		: ["A session would recall nothing for this prompt.", ""];
	return page.total ? ["No memory matches.", "/ changes the text, f the filters."] : ["The project's memory is empty.", ""];
}

/** `state` carries the cursor, what to find and how to order it, or the prompt to recall, across renders. */
export function renderMemories(ctx: ViewContext, width: number, height: number, state: MemoriesState = memoriesState()): string[] {
	const session = ctx.selected;
	const target = memoryTarget(session);
	const view: MemoryView = target ? ctx.memories.view(target) : { pending: false };
	const readOnly = target !== undefined && memoryReadOnly(ctx, target) !== undefined;
	const lines = [titleBar(ctx, width, "memories"), summaryLine(session, target, view, state, width, ctx.now, "", readOnly)];
	const criteria = criteriaLine(state, width);
	if (criteria) lines.push(criteria);
	lines.push("");
	const nothing = vacancy(session, target, view, state);
	const page = view.page;
	if (nothing || !page) {
		if (nothing) lines.push(fit(`  ${theme.text(nothing[0])}`, width), ...(nothing[1] ? [fit(`  ${theme.dim(nothing[1])}`, width)] : []));
		return lines.slice(0, Math.max(0, height - 1));
	}

	const recall = state.recall !== undefined;
	const total = recall ? page.rows.length : page.matched;
	const wide = width >= 110;
	const widest = width >= 150;
	const sourceWidth = widest ? Math.min(22, Math.max(6, ...page.rows.map((row) => visibleWidth(row.source)))) : 0;
	const fixed = 2 + (recall ? RANK_WIDTH + SCORE_WIDTH + 2 : 0) + TYPE_WIDTH + AGE_WIDTH + CONFIDENCE_WIDTH + RECALLS_WIDTH + 4 + (wide ? VERIFICATION_WIDTH + 1 : 0) + (widest ? sourceWidth + 1 : 0);
	// A wide page has the room for titles that carry a path.
	let titleWidth = Math.min(Math.max(36, Math.floor(width / 4)), Math.max(12, ...page.rows.map((row) => visibleWidth(row.title))));
	// The text is what tells entries of one title apart: take room from the title before giving it up.
	let textWidth = width - fixed - titleWidth - 1;
	if (textWidth < 16) {
		const shrink = Math.min(16 - textWidth, titleWidth - 12);
		titleWidth -= shrink;
		textWidth += shrink;
	}
	if (textWidth < 10) {
		titleWidth = Math.max(1, titleWidth + textWidth + 1);
		textWidth = 0;
	}

	const header: string[] = [];
	if (recall) header.push(fitRight("#", RANK_WIDTH), fitRight("SCORE", SCORE_WIDTH));
	header.push(fit("TYPE", TYPE_WIDTH), fit("TITLE", titleWidth), fitRight("UPDATED", AGE_WIDTH), fitRight("CONF", CONFIDENCE_WIDTH), fitRight("RECALLED", RECALLS_WIDTH));
	if (wide) header.push(fit("VERIFICATION", VERIFICATION_WIDTH));
	if (widest) header.push(fit("SOURCE", sourceWidth));
	if (textWidth) header.push(fit("TEXT", textWidth));
	lines.push(fit(`  ${theme.dim(header.join(" "))}`, width));

	// The memory under the cursor gets the rows the longest of the memories read needs, up to half of the page when the list is that long; the list has the rest.
	const available = Math.max(1, height - 1 - lines.length);
	const inspect = available >= INSPECT_MIN_ROWS * 2 ? Math.min(inspectorRowsOf.get(page, String(width), () => inspectorRows(page, width)), available - Math.min(total, Math.max(4, Math.floor(available * 0.5)))) : 0;
	const window = state.cursor.view(total, available - inspect, lines.length);
	if (total > window.end - window.start) lines[1] = summaryLine(session, target, view, state, width, ctx.now, `${count(window.start + 1)}–${count(window.end)} of ${count(total)}`, readOnly);
	for (let index = window.start; index < window.end; index++) {
		const row = page.rows[index - page.offset];
		const selected = index === state.cursor.index;
		// A row outside the window that was read arrives with the next answer.
		if (!row) {
			lines.push(fit(`${selected ? theme.accent("▌") : " "} ${theme.faint("…")}`, width));
			continue;
		}
		const cells: string[] = [];
		if (recall) cells.push(fitRight(theme.dim(String(index + 1)), RANK_WIDTH), fitRight(theme.text((row.score ?? 0).toFixed(3)), SCORE_WIDTH));
		cells.push(
			fit(theme.text(row.type), TYPE_WIDTH),
			fit(selected ? theme.bold(theme.text(row.title)) : theme.text(row.title), titleWidth),
			fitRight(theme.muted(fmtDuration(ctx.now - row.updatedAt)), AGE_WIDTH),
			fitRight(theme.text(row.confidence.toFixed(2)), CONFIDENCE_WIDTH),
			fitRight(row.recalls ? theme.text(`${count(row.recalls)}×`) : theme.faint("—"), RECALLS_WIDTH),
		);
		if (wide) cells.push(fit(verificationText(row.verification), VERIFICATION_WIDTH));
		if (widest) cells.push(fit(theme.muted(row.source), sourceWidth));
		if (textWidth) {
			const shown = rowText(row, page.responsesPending === true);
			cells.push(fit(shown.missing ? theme.dim(shown.text) : theme.muted(oneLine(shown.text.slice(0, 400))), textWidth));
		}
		const line = `${selected ? theme.accent("▌") : " "} ${cells.join(" ")}`;
		lines.push(selected ? background(line, width, theme.selected) : fit(line, width));
	}
	const current = page.rows[state.cursor.index - page.offset];
	if (inspect && current) lines.push(...inspector(current, ctx.now, width, inspect, page.responsesPending === true));
	return lines.slice(0, Math.max(0, height - 1));
}

export class MemoriesPage implements Page {
	readonly name = "memories";
	readonly keys = [["Esc", "back"], ["↑↓", "memory"], ["⏎", "read"], ["/", "find"], ["f", "filter"], ["t", "sort"], ["l", "recall"], ["A", "add"], ["E", "edit"], ["D", "remove"], ["1-9", "session's project"], ["?", "help"]] as const;
	// The cursor is on a memory, not on a session: the session commands do not apply here.
	readonly sessionCommands = false;
	readonly state = memoriesState();
	/** The project the list belongs to; another one starts at its top. */
	private project?: string;
	/** The memory under the cursor, so it stays there as the list changes around it. */
	private at?: string;

	private view(ctx: ViewContext): MemoryView {
		const target = memoryTarget(ctx.selected);
		return target ? ctx.memories.view(target) : { pending: false };
	}

	render(ctx: ViewContext, width: number, height: number): string[] {
		const target = memoryTarget(ctx.selected);
		const project = target && `${target.host ?? ""}\0${target.cwd}`;
		if (project !== this.project) {
			this.project = project;
			this.restart();
		}
		const view = this.view(ctx);
		const page = view.pending ? undefined : view.page;
		const position = this.at === undefined ? -1 : (page?.rows.findIndex((row) => row.id === this.at) ?? -1);
		if (page && position >= 0) this.state.cursor.to(page.offset + position);
		// A list that got shorter leaves no window past its end to ask for.
		else if (page && !this.state.recall && this.state.cursor.index >= page.matched) this.state.cursor.to(Math.max(0, page.matched - 1));
		return renderMemories(ctx, width, height, this.state);
	}

	/** The list starts over: what it holds, or its order, changed. */
	private restart(): void {
		this.state.cursor.to(0);
		this.at = undefined;
	}

	private place(index: number, page: MemoryPage | undefined): void {
		if (!page) return;
		const total = this.state.recall ? page.rows.length : page.matched;
		this.state.cursor.to(Math.max(0, Math.min(total - 1, index)));
		this.at = page.rows[this.state.cursor.index - page.offset]?.id;
	}

	/** The project's memories are asked for when the question changes and every few seconds, only while this page is shown. */
	tick(host: PageHost): void {
		const ctx = host.context();
		const target = memoryTarget(ctx.selected);
		if (target) ctx.memories.poll(Date.now(), target, memoryQuery(this.state));
	}

	enter(host: PageHost): void {
		this.tick(host);
	}

	handleInput(data: string, host: PageHost): boolean {
		const state = this.state;
		const page = this.view(host.context()).page;
		const up = matchesKey(data, Key.up) || data === "k";
		if (up || matchesKey(data, Key.down) || data === "j") this.place(state.cursor.index + (up ? -1 : 1), page);
		else if (matchesKey(data, Key.pageUp) || matchesKey(data, Key.pageDown)) this.place(state.cursor.index + (matchesKey(data, Key.pageUp) ? -1 : 1) * state.cursor.stride, page);
		else if (data === "/") {
			host.prompt("Find in the memories: every word has to occur (empty lists them all)", state.text, "find", (text) => {
				state.text = text.trim();
				state.recall = undefined;
				this.restart();
				this.tick(host);
			});
		} else if (data === "l") {
			host.prompt("Recall as a pi session would: a prompt", state.recall?.text ?? "", "recall", (text) => {
				state.recall = text.trim() ? { text: text.trim(), scope: state.recall?.scope ?? "turn" } : undefined;
				this.restart();
				this.tick(host);
			});
		} else if (data === "f") {
			if (state.recall) {
				state.recall = { ...state.recall, scope: RECALL_SCOPES[(RECALL_SCOPES.indexOf(state.recall.scope) + 1) % RECALL_SCOPES.length] };
				this.restart();
			} else this.pickFilter(page, host);
		} else if (data === "t") {
			if (state.recall) host.notify("A recall is in the order of the session's score");
			else {
				state.sort = MEMORY_SORTS[(MEMORY_SORTS.indexOf(state.sort) + 1) % MEMORY_SORTS.length];
				this.restart();
			}
		} else if (matchesKey(data, Key.escape) && state.recall) {
			state.recall = undefined;
			this.restart();
		} else if (data === "A" || data === "E" || data === "D") {
			this.change(data, page?.rows[state.cursor.index - page.offset], host);
		} else if (matchesKey(data, Key.enter)) {
			const current = page?.rows[state.cursor.index - page.offset];
			if (!current) host.notify("No memory under the cursor", true);
			else {
				const text = memoryText(current, Date.now(), page?.responsesPending === true);
				host.read(`memory · ${current.title} · ${current.id}`, () => text);
			}
		} else return false;
		this.tick(host);
		return true;
	}

	/** Adds a memory, or rewrites or removes the one under the cursor: on the project's host, in every copy of its memories. */
	private change(key: "A" | "E" | "D", current: MemoryRow | undefined, host: PageHost): void {
		const ctx = host.context();
		const target = memoryTarget(ctx.selected);
		if (!target || !ctx.selected) return host.notify("No project to change the memories of", true);
		const readOnly = memoryReadOnly(ctx, target);
		if (readOnly) return host.notify(readOnly, true);
		const project = rowLabel(ctx.selected);
		const apply = async (change: MemoryChange, done: string) => {
			const row = await host.changeMemory(target, change);
			// The list is read again at once, and the cursor goes to the memory when it is among those listed.
			host.context().memories.refresh();
			this.at = row?.id;
			this.tick(host);
			host.notify(done);
		};
		if (key === "A") return host.editMemory(`Add a memory · ${project}`, NEW_MEMORY, (draft) => apply({ kind: "add", draft }, `memory added to ${project}`));
		if (!current) return host.notify("No memory under the cursor", true);
		if (key === "D") {
			return host.confirm("Remove memory", `Remove "${current.title}" (${current.id}) from what GatPi-Harness remembers about ${project}? It is not kept anywhere else.`, () => {
				apply({ kind: "remove", id: current.id, updatedAt: current.updatedAt }, `memory removed from ${project}`).catch((error: Error) => host.notify(error.message, true));
			});
		}
		if (current.clipped) return host.notify("Part of this memory is longer than pi-dash shows, so it cannot be edited from here; it can be removed", true);
		const draft: MemoryDraft = { type: current.type, title: current.title, content: current.content, tags: current.tags, verification: current.verification, confidence: current.confidence };
		host.editMemory(`Edit memory · ${current.id}`, draft, (written) => apply({ kind: "update", id: current.id, updatedAt: current.updatedAt, draft: written }, `memory saved in ${project}`));
	}

	/** Every value of every facet with the memories it would list; the one in force clears its filter. */
	private pickFilter(page: MemoryPage | undefined, host: PageHost): void {
		const state = this.state;
		const items: SelectItem[] = [];
		if (MEMORY_FACETS.some((facet) => state.filters[facet] !== undefined)) items.push({ value: "", label: "clear the filters", description: "list every memory the text finds" });
		for (const facet of MEMORY_FACETS) {
			const values = page?.facets[facet] ?? [];
			const active = state.filters[facet];
			// A filter that finds nothing has no value left to list, and still has to be removable.
			if (active !== undefined && !values.some((entry) => entry.value === active)) items.push({ value: `${facet}\0${active}`, label: `${facet}: ${active}`, description: "in force, finds nothing · choose to clear" });
			for (const { value, count: found } of values) items.push({ value: `${facet}\0${value}`, label: `${facet}: ${value}`, description: `${count(found)}${value === active ? " · in force, choose to clear" : ""}` });
		}
		if (!items.length) return host.notify("No memories to filter", true);
		host.pick("Filter the memories", items, (item) => {
			const [facet, value] = item.value.split("\0") as [MemoryFacet | "", string | undefined];
			if (facet === "") state.filters = {};
			else state.filters = { ...state.filters, [facet]: state.filters[facet] === value ? undefined : value };
			this.restart();
			this.tick(host);
		});
	}

	handleMouse(event: TuiMouseEvent, host: PageHost): boolean {
		const page = this.view(host.context()).page;
		if (event.type === "wheel") {
			this.place(this.state.cursor.index + (event.wheelDelta ?? 0), page);
			this.tick(host);
			return true;
		}
		const hit = listClick(event, this.state.cursor);
		if (!hit) return false;
		if (hit.released) {
			this.place(hit.row, page);
			this.tick(host);
		}
		return true;
	}
}
