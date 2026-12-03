// One question about a project's memories and its answer: the entries a text and filters find, in
// the order asked for, or the entries a pi session would recall for a prompt. The answer is a window
// of rows that are safe to draw and bounded, so the same shape serves the dashboard, a relay and the gateway.
import { safeLine, safeText } from "../text.ts";
import { type MemoryEntry, type MemoryType, type ProjectMemory, readMemory } from "./entries.ts";
import { recall, type RecallFactors, type RecallScope } from "./recall.ts";
import type { ResponseIndex } from "./responses.ts";

export const MEMORY_SORTS = ["newest", "oldest", "recalled", "used", "confidence", "title"] as const;
/**
 * `newest` / `oldest`: by when it was last written. `recalled`: by when a session last recalled it,
 * those never recalled last. `used`: by how often. `confidence`: highest first. `title`: A to Z.
 */
export type MemorySort = (typeof MEMORY_SORTS)[number];

export const MEMORY_FACETS = ["type", "verification", "source", "tag"] as const;
export type MemoryFacet = (typeof MEMORY_FACETS)[number];
/** At most one value per facet; an entry has to match each of them. */
export type MemoryFilters = Partial<Record<MemoryFacet, string>>;

export type MemoryQuery =
	/** Every word of `text` occurs in the entry (any case), and the entry matches the filters. */
	| { mode: "find"; text: string; filters: MemoryFilters; sort: MemorySort; offset: number; limit: number }
	/** What a session would recall for the prompt `text`. */
	| { mode: "recall"; text: string; scope: RecallScope };

/** Rows in one answer. */
export const MEMORY_WINDOW_MAX = 300;
/** Values listed per facet, most frequent first. */
export const MEMORY_FACET_VALUES = 50;
export const MEMORY_CONTENT_LIMIT = 2000;
export const MEMORY_TITLE_LIMIT = 200;
/** Characters of a tag, path or symbol, and how many of each a row lists. */
export const MEMORY_WORD_LIMIT = 200;
export const MEMORY_WORDS_MAX = 20;

export interface MemoryRow {
	id: string;
	type: MemoryType;
	/** One line. */
	title: string;
	/** At most MEMORY_CONTENT_LIMIT characters; a longer one ends in an ellipsis. */
	content: string;
	tags: string[];
	paths: string[];
	symbols: string[];
	/** Epoch ms. */
	createdAt: number;
	updatedAt: number;
	/** When a session last recalled it; absent when none has. */
	recalledAt?: number;
	/** Times a session recalled it. */
	recalls: number;
	/** 0–1. */
	confidence: number;
	verification: string;
	source: string;
	architectureWeight: number;
	speculative: boolean;
	expiresAt?: number;
	/** The entry's title, text or tags are longer than this row shows: it can be removed, and not edited from what is shown. */
	clipped?: true;
	/** Recall: the session's score for the prompt, 0–1, and what it weighed. */
	score?: number;
	factors?: RecallFactors;
	/**
	 * An assistant turn, whose response the harness keeps only as its size and a hash (which `content` holds): the
	 * response's text as the harness hashed it, when a session log has it, at most MEMORY_CONTENT_LIMIT characters.
	 */
	response?: { chars: number; lines: number; text?: string };
}

export type MemoryFacets = Record<MemoryFacet, { value: string; count: number }[]>;

export interface MemoryPage {
	/** When the harness last saved the project's memory; absent when it keeps none there. */
	savedAt?: number;
	/** Why the memory that is there could not be read. */
	error?: string;
	/** Entries in the file, and those among them without the fields the harness writes. */
	total: number;
	skipped: number;
	/** Find: entries the text and filters match. Recall: entries the session scored to choose from. */
	matched: number;
	/** Find: each facet's values among the entries that match the text and the other filters. */
	facets: MemoryFacets;
	/** Where `rows` starts among the matches. */
	offset: number;
	rows: MemoryRow[];
	/** Session logs are being read for the text of assistant turns that rows lack it for. */
	responsesPending?: true;
}

function noFacets(): MemoryFacets {
	return { type: [], verification: [], source: [], tag: [] };
}

function clip(text: string, limit: number): string {
	return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function words(values: readonly string[]): string[] {
	return values.slice(0, MEMORY_WORDS_MAX).map((value) => clip(safeLine(value), MEMORY_WORD_LIMIT)).filter(Boolean);
}

/** An entry as a row: bounded, and safe to draw. `texts` are assistant turns' texts by hash. */
export function memoryRow(entry: MemoryEntry, texts?: ReadonlyMap<string, string>): MemoryRow {
	const text = entry.response && texts?.get(entry.response.sha256);
	const clipped = entry.title.length > MEMORY_TITLE_LIMIT || entry.content.length > MEMORY_CONTENT_LIMIT || entry.tags.length > MEMORY_WORDS_MAX || entry.tags.some((tag) => tag.length > MEMORY_WORD_LIMIT);
	return {
		id: clip(safeLine(entry.id), MEMORY_WORD_LIMIT),
		type: entry.type,
		title: clip(safeLine(entry.title), MEMORY_TITLE_LIMIT),
		content: clip(safeText(entry.content), MEMORY_CONTENT_LIMIT),
		tags: words(entry.tags),
		paths: words(entry.paths),
		symbols: words(entry.symbols),
		createdAt: entry.createdAt,
		updatedAt: entry.updatedAt,
		recalledAt: entry.usageFrequency > 0 ? entry.lastAccessedAt : undefined,
		recalls: entry.usageFrequency,
		confidence: entry.confidence,
		verification: clip(safeLine(entry.verification), MEMORY_WORD_LIMIT),
		source: clip(safeLine(entry.source), MEMORY_WORD_LIMIT),
		architectureWeight: entry.architectureWeight,
		speculative: entry.speculative,
		expiresAt: entry.expiresAt,
		...(clipped ? { clipped } : {}),
		...(entry.response ? { response: { chars: entry.response.chars, lines: entry.response.lines, ...(text === undefined ? {} : { text: clip(safeText(text), MEMORY_CONTENT_LIMIT) }) } } : {}),
	};
}

/** The values an entry has for a facet. */
function facetValues(entry: MemoryEntry, facet: MemoryFacet): readonly string[] {
	return facet === "tag" ? entry.tags : [facet === "type" ? entry.type : entry[facet]];
}

/** Lower-cased words of a find text. */
function needles(text: string): string[] {
	return text.toLowerCase().split(/\s+/).filter(Boolean);
}

/** An assistant turn is found by its response's text, when there is one. */
function contains(entry: MemoryEntry, wanted: readonly string[], texts: ReadonlyMap<string, string>): boolean {
	if (!wanted.length) return true;
	const text = (entry.response && texts.get(entry.response.sha256)) ?? entry.content;
	const haystack = `${entry.title}\n${text}\n${entry.tags.join(" ")}\n${entry.paths.join(" ")}\n${entry.symbols.join(" ")}\n${entry.id}\n${entry.source}`.toLowerCase();
	return wanted.every((word) => haystack.includes(word));
}

/** Ties go to the newer entry, then to the id, so the same question always has the same answer. */
function tieBreak(a: MemoryEntry, b: MemoryEntry): number {
	return b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function sorted(entries: MemoryEntry[], sort: MemorySort): MemoryEntry[] {
	switch (sort) {
		case "newest": return entries.sort(tieBreak);
		case "oldest": return entries.sort((a, b) => a.updatedAt - b.updatedAt || tieBreak(a, b));
		case "recalled": return entries.sort((a, b) => Number(b.usageFrequency > 0) - Number(a.usageFrequency > 0) || (a.usageFrequency > 0 ? b.lastAccessedAt - a.lastAccessedAt : 0) || tieBreak(a, b));
		case "used": return entries.sort((a, b) => b.usageFrequency - a.usageFrequency || tieBreak(a, b));
		case "confidence": return entries.sort((a, b) => b.confidence - a.confidence || tieBreak(a, b));
		case "title": {
			const keys = new Map(entries.map((entry) => [entry, entry.title.toLowerCase()]));
			return entries.sort((a, b) => {
				const [left, right] = [keys.get(a)!, keys.get(b)!];
				return left < right ? -1 : left > right ? 1 : tieBreak(a, b);
			});
		}
	}
}

function find(entries: readonly MemoryEntry[], query: Extract<MemoryQuery, { mode: "find" }>, texts: ReadonlyMap<string, string>): Pick<MemoryPage, "matched" | "facets" | "offset" | "rows"> {
	const wanted = needles(query.text);
	const matched: MemoryEntry[] = [];
	const counts: Record<MemoryFacet, Map<string, number>> = { type: new Map(), verification: new Map(), source: new Map(), tag: new Map() };
	for (const entry of entries) {
		if (!contains(entry, wanted, texts)) continue;
		const failed = MEMORY_FACETS.filter((facet) => query.filters[facet] !== undefined && !facetValues(entry, facet).includes(query.filters[facet]!));
		if (!failed.length) matched.push(entry);
		// A facet lists what choosing another of its values would find: the entries that match everything else.
		for (const facet of MEMORY_FACETS) {
			if (failed.length > 1 || (failed.length === 1 && failed[0] !== facet)) continue;
			for (const value of facetValues(entry, facet)) counts[facet].set(value, (counts[facet].get(value) ?? 0) + 1);
		}
	}
	const facets = noFacets();
	for (const facet of MEMORY_FACETS) {
		facets[facet] = [...counts[facet]]
			.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
			.slice(0, MEMORY_FACET_VALUES)
			.map(([value, count]) => ({ value: clip(safeLine(value), MEMORY_WORD_LIMIT), count }));
	}
	const offset = Number.isSafeInteger(query.offset) && query.offset > 0 ? query.offset : 0;
	const limit = Number.isSafeInteger(query.limit) ? Math.max(1, Math.min(MEMORY_WINDOW_MAX, query.limit)) : MEMORY_WINDOW_MAX;
	return { matched: matched.length, facets, offset, rows: sorted(matched, query.sort).slice(offset, offset + limit).map((entry) => memoryRow(entry, texts)) };
}

/** A recall's scores decay over days: one made within this long of the last still stands. */
const RECALL_FRESH_MS = 60_000;

/**
 * The last answer about a memory as it was read: a viewer asks the same question every few seconds,
 * and the answer changes only when the harness rewrites the file, which is then read as another memory,
 * or when the session logs were read for the text of its assistant turns.
 */
const answers = new WeakMap<ProjectMemory, { question: string; page: MemoryPage }>();

const NO_TEXTS: ReadonlyMap<string, string> = new Map();

/**
 * What `query` finds or recalls among the memories of project `cwd`, as of `now`, with the text of its assistant
 * turns from the session logs `responses` reads, if given. The page is shared between callers and is not theirs to change.
 */
export function queryMemories(cwd: string, query: MemoryQuery, now: number, responses?: ResponseIndex): MemoryPage {
	const nothing = { total: 0, skipped: 0, matched: 0, facets: noFacets(), offset: 0, rows: [] };
	let memory: ProjectMemory | undefined;
	try {
		memory = readMemory(cwd);
	} catch (error) {
		return { ...nothing, error: (error as Error).message };
	}
	if (!memory) return nothing;
	const question = `${JSON.stringify(query)}${query.mode === "recall" ? Math.floor(now / RECALL_FRESH_MS) : ""}\0${responses ? responses.revision : ""}`;
	const last = answers.get(memory);
	if (last?.question === question) return last.page;
	const { texts, pending } = responses && memory.entries.some((entry) => entry.response) ? responses.texts(memory.entries) : { texts: NO_TEXTS, pending: false };
	const counts = { savedAt: memory.savedAt, total: memory.entries.length + memory.skipped, skipped: memory.skipped, ...(pending ? { responsesPending: true as const } : {}) };
	let page: MemoryPage;
	if (query.mode === "find") page = { ...counts, ...find(memory.entries, query, texts) };
	else {
		const { recalled, candidates } = recall(memory.entries, query.text, query.scope, now);
		page = { ...counts, matched: candidates, facets: noFacets(), offset: 0, rows: recalled.map(({ entry, score, factors }) => ({ ...memoryRow(entry, texts), score, factors })) };
	}
	answers.set(memory, { question, page });
	return page;
}
