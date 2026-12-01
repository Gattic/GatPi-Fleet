// Recall as a pi session does it. GatPi-Harness ranks a project's memories for a prompt in
// `CognitiveMemory.retrieve` (its src/cognitive-memory.js): every candidate is scored by the policy
// of its type, and the twelve best are recalled. This is that ranking, step for step and in the same
// arithmetic order, over the entries of the same file; test/fixtures/memory-recall.json pins it to
// what the harness itself returns. Unlike a session's recall, nothing is written: looking a memory
// up here does not count as a use of it.
import { MEMORY_TYPES, type MemoryEntry, type MemoryType } from "./entries.ts";

export const RECALL_SCOPES = ["turn", "command"] as const;
/**
 * `turn`: what a prompt recalls when a turn starts, which is what reaches the model. `command`: what
 * the session's `/cognitive-memory` lists for the same words.
 */
export type RecallScope = (typeof RECALL_SCOPES)[number];

/** Memories a session recalls at once. */
export const RECALL_LIMIT = 12;

interface Scope {
	types: readonly MemoryType[];
	/** Entries recorded by these are left out. */
	excludedSources: readonly string[];
}

/** A turn leaves out the session's own transcript and the automatic file and verification records; the command asks for everything. */
const SCOPES: Record<RecallScope, Scope> = {
	turn: { types: ["semantic", "procedural", "strategic"], excludedSources: ["verification-adapter", "anchoring-adapter", "pi-message"] },
	command: { types: MEMORY_TYPES, excludedSources: [] },
};

/** What a score weighs, each 0–1. */
export interface RecallFactors {
	/** Words the query shares with the memory. */
	semantic: number;
	/** Tag, symbol and path filters; a session recalls without them, which leaves the base. */
	symbolic: number;
	/** How recently it was written, and how recently recalled. */
	recency: number;
	accessRecency: number;
	confidence: number;
	verification: number;
	/** How often it was recalled. */
	usage: number;
	architecture: number;
	/** Multipliers: 1 unless the memory is speculative, or expired. */
	speculativePenalty: number;
	stalePenalty: number;
}

export interface Recalled {
	entry: MemoryEntry;
	score: number;
	factors: RecallFactors;
}

const DAY = 24 * 60 * 60 * 1000;

interface Policy {
	halfLifeMs: number;
	speculativePenalty: number;
	baseWeight: number;
	weights: { semantic: number; symbolic: number; recency: number; confidence: number; verification: number; usage: number; architecture: number };
}

const POLICIES: Record<MemoryType, Policy> = {
	episodic: { halfLifeMs: 3 * DAY, speculativePenalty: 0.35, baseWeight: 0.82, weights: { semantic: 0.24, symbolic: 0.18, recency: 0.30, confidence: 0.08, verification: 0.08, usage: 0.08, architecture: 0.04 } },
	semantic: { halfLifeMs: 120 * DAY, speculativePenalty: 0.22, baseWeight: 1.08, weights: { semantic: 0.28, symbolic: 0.18, recency: 0.08, confidence: 0.14, verification: 0.16, usage: 0.06, architecture: 0.10 } },
	procedural: { halfLifeMs: 45 * DAY, speculativePenalty: 0.25, baseWeight: 1.0, weights: { semantic: 0.22, symbolic: 0.24, recency: 0.12, confidence: 0.12, verification: 0.12, usage: 0.13, architecture: 0.05 } },
	strategic: { halfLifeMs: 240 * DAY, speculativePenalty: 0.18, baseWeight: 1.12, weights: { semantic: 0.20, symbolic: 0.16, recency: 0.05, confidence: 0.17, verification: 0.17, usage: 0.08, architecture: 0.17 } },
};

const VERIFICATION_SCORE: Record<string, number> = { verified: 1, corroborated: 0.86, inferred: 0.62, speculative: 0.38, contradicted: 0, stale: 0.18 };
const UNKNOWN_VERIFICATION_SCORE = 0.5;
const SYMBOLIC_BASE = 0.25;
const STOP = new Set("a an and are as at be by for from has have in is it of on or that the this to with must should via was were will".split(" "));

function clamp01(value: number): number {
	return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}

/** Text as the harness compares it: lower case, with every run of other characters than letters, digits and `_ . / : -` as one space. */
export function normalizeText(text: string): string {
	return text.toLowerCase().replace(/[^a-z0-9_./:-]+/g, " ").trim();
}

function tokenSet(text: string): Set<string> {
	return new Set(normalizeText(text).split(/\s+/).filter((token) => token && !STOP.has(token)));
}

/** Shared words over the geometric mean of both vocabularies. */
function overlap(query: ReadonlySet<string>, text: ReadonlySet<string>): number {
	if (!query.size || !text.size) return 0;
	let hits = 0;
	for (const token of query) if (text.has(token)) hits++;
	return hits / Math.sqrt(query.size * text.size);
}

/** The words a memory is matched by: its title, content, tags, symbols and paths. */
function entryText(entry: MemoryEntry): string {
	return `${entry.title}\n${entry.content}\n${entry.tags.join(" ")}\n${entry.symbols.join(" ")}\n${entry.paths.join(" ")}`;
}

/**
 * What a session would recall for `query` at `now`, best first, and how many memories it scored to
 * choose them.
 */
export function recall(entries: readonly MemoryEntry[], query: string, scope: RecallScope, now: number): { recalled: Recalled[]; candidates: number } {
	const { types, excludedSources } = SCOPES[scope];
	const architectureFocus = /architecture|api|invariant|dependency|security|performance/i.test(query) ? 0.8 : 0.35;
	const words = tokenSet(query);
	const scored: Recalled[] = [];
	for (const entry of entries) {
		if (!types.includes(entry.type) || excludedSources.includes(entry.source)) continue;
		const policy = POLICIES[entry.type];
		const expired = entry.expiresAt !== undefined && entry.expiresAt < now;
		const factors: RecallFactors = {
			semantic: query ? overlap(words, tokenSet(entryText(entry))) : 0.42,
			symbolic: SYMBOLIC_BASE,
			recency: expired ? 0 : Math.exp(-Math.max(0, now - entry.updatedAt) / policy.halfLifeMs),
			accessRecency: Math.exp(-Math.max(0, now - entry.lastAccessedAt) / policy.halfLifeMs),
			confidence: entry.confidence,
			verification: VERIFICATION_SCORE[entry.verification] ?? UNKNOWN_VERIFICATION_SCORE,
			usage: clamp01(Math.log1p(entry.usageFrequency) / Math.log(30)),
			architecture: clamp01(entry.architectureWeight * (0.5 + architectureFocus)),
			speculativePenalty: entry.speculative ? policy.speculativePenalty : 1,
			stalePenalty: expired ? 0.25 : 1,
		};
		const weights = policy.weights;
		const score = clamp01(policy.baseWeight * factors.speculativePenalty * factors.stalePenalty * (
			weights.semantic * factors.semantic + weights.symbolic * factors.symbolic + weights.recency * ((factors.recency + factors.accessRecency) / 2) +
			weights.confidence * factors.confidence + weights.verification * factors.verification + weights.usage * factors.usage + weights.architecture * factors.architecture
		));
		if (score > 0) scored.push({ entry, score, factors });
	}
	// Equal scores keep the newer memory first, then the file's order.
	scored.sort((a, b) => b.score - a.score || b.entry.updatedAt - a.entry.updatedAt);
	return { recalled: scored.slice(0, RECALL_LIMIT), candidates: scored.length };
}
