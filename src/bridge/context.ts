// Composition of a session's model context. The total stays pi's measurement;
// every part is pi's own chars/4 estimate, so the residual is shown, never hidden.
import { DEFAULT_COMPACTION_SETTINGS, estimateTokens, type SessionEntry } from "@earendil-works/pi-coding-agent";
import { CONTEXT_DETAIL_LARGEST, CONTEXT_DETAIL_OTHER, CONTEXT_DETAIL_SOURCES, CONTEXT_DETAIL_TOOLS, contextTokensOf, type ContextBreakdown, type ContextDetail, type ContextParts, type PiUsage } from "../protocol/index.ts";

/**
 * pi's estimator shape. `AgentMessage` lives in pi-agent-core, which is nested inside
 * pi-coding-agent and not a direct dependency here, so derive it from the function.
 */
type AgentMessage = Parameters<typeof estimateTokens>[0];
export type SystemMessage = Extract<AgentMessage, { role: "system" }>;

/** Matches pi's ESTIMATED_IMAGE_CHARS in core/compaction/compaction.ts; pinned by a test. */
const IMAGE_CHARS = 4800;
/** How many past requests the context series keeps. */
export const HISTORY_LIMIT = 32;

export interface BreakdownInput {
	/** The request's leading system message (prompt plus tool declarations), when captured. */
	system?: SystemMessage;
	/** The conversation projection: everything the next request carries besides the system message. */
	messages: readonly AgentMessage[];
	/** pi's measurement for the active model, when it has a context window. */
	usage?: { tokens: number | null; window: number; percent: number | null };
	/** From `pi.getSettings().compaction`. */
	compaction?: { enabled?: boolean; reserveTokens?: number };
	/**
	 * True when the provider ran the request inside its own loop (an ACP server, for example). Pi's
	 * system message and tool declarations are then not what the request carried, so they are left
	 * out of the parts and fall into `unattributed` with the provider's own prompt and schemas.
	 */
	providerOwned?: boolean;
	/** Context tokens of past requests, oldest first. */
	history?: readonly number[];
	now: number;
}

/** Context tokens of each assistant response, oldest first, bounded to HISTORY_LIMIT. */
export function contextHistory(entries: readonly SessionEntry[]): number[] {
	const history: number[] = [];
	for (const entry of entries) {
		if (entry.type !== "message" || entry.message.role !== "assistant") continue;
		const tokens = contextTokensOf(entry.message.usage as PiUsage | undefined);
		if (tokens > 0) history.push(tokens);
	}
	return history.slice(-HISTORY_LIMIT);
}

/** Split the system message into its prompt text and its tool declarations, both estimated. */
function systemParts(system: SystemMessage): [number, number] {
	const combined = estimateTokens(system);
	const text = estimateTokens({ ...system, toolsAdded: undefined });
	return [text, Math.max(0, combined - text)];
}

function imageBlocksOf(message: AgentMessage): number {
	const content: unknown = (message as { content?: unknown }).content;
	if (!Array.isArray(content)) return 0;
	let blocks = 0;
	for (const block of content) if ((block as { type?: unknown })?.type === "image") blocks++;
	return blocks;
}

/** Characters of a tool or extension name in the detail: a name, not text. */
const NAME_LIMIT = 60;
/** Turns counted as recent, and as the middle of the conversation. */
const RECENT_TURNS = 5;
const MIDDLE_TURNS = 20;

function name(value: unknown, fallback: string): string {
	return typeof value === "string" && value ? value.slice(0, NAME_LIMIT) : fallback;
}

/** `total` split in whole tokens in proportion to `weights`, so that the shares sum to it exactly. */
function apportion(total: number, weights: readonly number[]): number[] {
	const sum = weights.reduce((acc, weight) => acc + weight, 0);
	if (sum <= 0) return weights.map(() => 0);
	const exact = weights.map((weight) => (total * weight) / sum);
	const shares = exact.map(Math.floor);
	const left = total - shares.reduce((acc, share) => acc + share, 0);
	// The largest remainders take what flooring left over.
	const byRemainder = exact.map((_, index) => index).sort((a, b) => exact[b] - shares[b] - (exact[a] - shares[a]));
	for (let index = 0; index < left; index++) shares[byRemainder[index]]++;
	return shares;
}

/** The `limit` largest entries, then one that sums the rest: the list still sums to its category. */
function bounded<T extends { tokens: number }>(entries: T[], limit: number, rest: (tokens: number, entries: T[]) => T): T[] {
	const sorted = [...entries].sort((a, b) => b.tokens - a.tokens);
	if (sorted.length <= limit) return sorted;
	const tail = sorted.slice(limit);
	return [...sorted.slice(0, limit), rest(tail.reduce((sum, entry) => sum + entry.tokens, 0), tail)];
}

/** Characters of an assistant message's text, thinking and tool calls, counted as pi's estimator counts them. */
function assistantChars(message: AgentMessage): [text: number, thinking: number, toolCalls: number] {
	const chars: [number, number, number] = [0, 0, 0];
	const content: unknown = (message as { content?: unknown }).content;
	if (!Array.isArray(content)) return chars;
	for (const block of content as { type?: string; text?: string; thinking?: string; name?: string; arguments?: unknown }[]) {
		if (block.type === "text") chars[0] += block.text?.length ?? 0;
		else if (block.type === "thinking") chars[1] += block.thinking?.length ?? 0;
		else if (block.type === "toolCall") chars[2] += (block.name?.length ?? 0) + JSON.stringify(block.arguments ?? null).length;
	}
	return chars;
}

/**
 * The second level of the breakdown: which tools' results, which tool schemas, which part of the
 * assistant's output and which extensions fill the context, the largest single items and how recent
 * the conversation is. Names and counts only; every figure is the same chars/4 estimate as the parts.
 */
function contextDetail(input: BreakdownInput, parts: ContextParts): ContextDetail {
	const results = new Map<string, { tokens: number; count: number }>();
	const injected = new Map<string, { tokens: number; count: number }>();
	const assistant: [number, number, number] = [0, 0, 0];
	const items: { part: keyof ContextParts; tool?: string; tokens: number; turn: number }[] = [];
	const add = (map: Map<string, { tokens: number; count: number }>, key: string, tokens: number) => {
		const entry = map.get(key) ?? { tokens: 0, count: 0 };
		entry.tokens += tokens;
		entry.count++;
		map.set(key, entry);
	};
	let turn = 0;
	for (const message of input.messages) {
		const tokens = estimateTokens(message);
		switch (message.role) {
			case "user":
				turn++;
				items.push({ part: "user", tokens, turn });
				break;
			case "custom":
				add(injected, name((message as { customType?: unknown }).customType, "extension"), tokens);
				items.push({ part: "injected", tokens, turn });
				break;
			case "assistant": {
				const chars = assistantChars(message);
				chars.forEach((value, index) => (assistant[index] += value));
				items.push({ part: "assistant", tokens, turn });
				break;
			}
			case "toolResult":
			case "bashExecution": {
				// A command the user ran with `!` is context of the same kind as a tool's result.
				const tool = message.role === "bashExecution" ? "user bash" : name((message as { toolName?: unknown }).toolName, "tool");
				add(results, tool, tokens);
				items.push({ part: "toolResults", tool, tokens, turn });
				break;
			}
			case "branchSummary":
			case "compactionSummary":
				items.push({ part: "summary", tokens, turn });
				break;
		}
	}
	const tools = (input.providerOwned ? [] : (input.system?.toolsAdded ?? [])) as { name?: unknown }[];
	const schemaShares = apportion(parts.tools, tools.map((tool) => JSON.stringify(tool).length));
	const [text, thinking, toolCalls] = apportion(parts.assistant, assistant);
	const recency = { recent: 0, middle: 0, older: 0 };
	for (const item of items) {
		const ago = turn - item.turn;
		recency[ago < RECENT_TURNS ? "recent" : ago < MIDDLE_TURNS ? "middle" : "older"] += item.tokens;
	}
	return {
		toolResults: bounded([...results].map(([tool, entry]) => ({ tool, ...entry })), CONTEXT_DETAIL_TOOLS, (tokens, rest) => ({ tool: CONTEXT_DETAIL_OTHER, tokens, count: rest.reduce((sum, entry) => sum + entry.count, 0) })),
		toolSchemas: bounded(tools.map((tool, index) => ({ tool: name(tool.name, "tool"), tokens: schemaShares[index] })), CONTEXT_DETAIL_TOOLS, (tokens) => ({ tool: CONTEXT_DETAIL_OTHER, tokens })),
		activeTools: tools.length,
		assistant: { text, thinking, toolCalls },
		injected: bounded([...injected].map(([source, entry]) => ({ source, ...entry })), CONTEXT_DETAIL_SOURCES, (tokens, rest) => ({ source: CONTEXT_DETAIL_OTHER, tokens, count: rest.reduce((sum, entry) => sum + entry.count, 0) })),
		largest: [...items].sort((a, b) => b.tokens - a.tokens).slice(0, CONTEXT_DETAIL_LARGEST).filter((item) => item.tokens > 0).map((item) => ({ part: item.part, tool: item.tool, tokens: item.tokens, turnsAgo: turn - item.turn })),
		recency,
	};
}

export function computeContextBreakdown(input: BreakdownInput): ContextBreakdown {
	const parts: ContextParts = { system: 0, tools: 0, injected: 0, user: 0, assistant: 0, toolResults: 0, summary: 0 };
	const counts = { user: 0, assistant: 0, toolResults: 0, injected: 0, imageBlocks: 0 };
	let imageTokens = 0;

	if (input.system && !input.providerOwned) {
		const [text, tools] = systemParts(input.system);
		parts.system = text;
		parts.tools = tools;
	}

	for (const message of input.messages) {
		const tokens = estimateTokens(message);
		switch (message.role) {
			case "system":
				// A provider that owns its loop never receives Pi's prompt, so it does not fill the request.
				if (!input.providerOwned) parts.system += tokens;
				break;
			case "custom":
				parts.injected += tokens;
				counts.injected++;
				break;
			case "user":
				parts.user += tokens;
				counts.user++;
				break;
			case "assistant":
				parts.assistant += tokens;
				counts.assistant++;
				break;
			case "toolResult":
			case "bashExecution":
				parts.toolResults += tokens;
				counts.toolResults++;
				break;
			case "branchSummary":
			case "compactionSummary":
				parts.summary += tokens;
				break;
		}
		const blocks = imageBlocksOf(message);
		if (blocks) {
			counts.imageBlocks += blocks;
			imageTokens += Math.ceil((IMAGE_CHARS * blocks) / 4);
		}
	}

	const measured = input.usage?.tokens ?? null;
	const total = parts.system + parts.tools + parts.injected + parts.user + parts.assistant + parts.toolResults + parts.summary;
	const enabled = input.compaction?.enabled !== false;
	const reserve = input.compaction?.reserveTokens ?? DEFAULT_COMPACTION_SETTINGS.reserveTokens;
	return {
		parts,
		unattributed: measured === null ? null : measured - total,
		totalBasis: measured === null ? "estimate" : "measured",
		imageTokens,
		counts,
		compactAt: input.usage && enabled ? Math.max(0, input.usage.window - reserve) : null,
		history: [...(input.history ?? [])].slice(-HISTORY_LIMIT),
		detail: contextDetail(input, parts),
		providerOwned: input.providerOwned === true,
		at: input.now,
	};
}
