import assert from "node:assert/strict";
import { test } from "node:test";
import { estimateTokens, type SessionEntry } from "@earendil-works/pi-coding-agent";
import { computeContextBreakdown, contextHistory, HISTORY_LIMIT } from "../src/bridge/context.ts";
import { breakdownProjection } from "../src/server/sessions.ts";

type AgentMessage = Parameters<typeof estimateTokens>[0];
type SystemMessage = Extract<AgentMessage, { role: "system" }>;

const at = 1;
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

function system(text: string, tools: string[] = []): SystemMessage {
	return {
		role: "system",
		content: text,
		toolsAdded: tools.map((name) => ({ name, description: `${name} tool`, parameters: { type: "object", properties: {} } })),
		timestamp: at,
	};
}

function user(text: string, images = 0): AgentMessage {
	const content: Extract<AgentMessage, { role: "user" }>["content"] = [{ type: "text", text }];
	for (let i = 0; i < images; i++) content.push({ type: "image", data: "x", mimeType: "image/png" });
	return { role: "user", content, timestamp: at };
}

function assistant(text: string, tokens = 0): AgentMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "openai-completions",
		provider: "test",
		model: "test",
		usage: { ...usage, totalTokens: tokens },
		stopReason: "stop",
		timestamp: at,
	};
}

/** A response of a provider that runs its own loop: an occupancy of its own beside a billing total. */
function providerAssistant(text: string, contextTokens: number | null, billing: number): AgentMessage {
	const message = assistant(text, billing) as Extract<AgentMessage, { role: "assistant" }>;
	return { ...message, usage: { ...message.usage, contextTokens } } as AgentMessage;
}

function toolResult(text: string): AgentMessage {
	return { role: "toolResult", toolCallId: "call", toolName: "bash", content: [{ type: "text", text }], isError: false, timestamp: at };
}

function injected(text: string): AgentMessage {
	return { role: "custom", customType: "note", content: text, display: true, timestamp: at };
}

function summary(text: string): AgentMessage {
	return { role: "compactionSummary", summary: text, tokensBefore: 100, timestamp: at };
}

function bash(command: string, output: string): AgentMessage {
	return { role: "bashExecution", command, output, exitCode: 0, cancelled: false, truncated: false, timestamp: at };
}

let seq = 0;
function messageEntry(message: AgentMessage): SessionEntry {
	return { type: "message", id: String(seq++), parentId: null, timestamp: new Date(0).toISOString(), message };
}

test("splits the leading system message into prompt and tool declarations", () => {
	const message = system("You are a careful assistant.", ["bash", "read"]);
	const breakdown = computeContextBreakdown({ system: message, messages: [], usage: undefined, now: at });
	assert.ok(breakdown.parts.tools > 0);
	assert.equal(breakdown.parts.tools, estimateTokens(message) - estimateTokens({ ...message, toolsAdded: undefined }));
	assert.equal(breakdown.parts.system + breakdown.parts.tools, estimateTokens(message));
});

test("buckets projected messages by role and counts them", () => {
	const messages = [user("hello"), assistant("hi"), toolResult("out"), injected("note"), summary("summary"), bash("ls", "files")];
	const breakdown = computeContextBreakdown({ messages, usage: undefined, now: at });
	assert.equal(breakdown.parts.user, estimateTokens(messages[0]));
	assert.equal(breakdown.parts.assistant, estimateTokens(messages[1]));
	assert.equal(breakdown.parts.toolResults, estimateTokens(messages[2]) + estimateTokens(messages[5]));
	assert.equal(breakdown.parts.injected, estimateTokens(messages[3]));
	assert.equal(breakdown.parts.summary, estimateTokens(messages[4]));
	assert.equal(breakdown.parts.system, 0);
	assert.deepEqual(breakdown.counts, { user: 1, assistant: 1, toolResults: 2, injected: 1, imageBlocks: 0 });
});

test("unattributed is the measured total minus the estimates and may be negative", () => {
	const breakdown = computeContextBreakdown({
		system: system("x".repeat(400)),
		messages: [user("y".repeat(400))],
		usage: { tokens: 10, window: 200_000, percent: 0 },
		now: at,
	});
	assert.equal(breakdown.totalBasis, "measured");
	assert.ok(breakdown.unattributed !== null && breakdown.unattributed < 0);
});

test("a provider-owned request keeps its prompt out of the parts and names the residual", () => {
	const prompt = system("You are a careful assistant.", ["bash", "read"]);
	const messages = [user("hello"), providerAssistant("hi", 66_298, 367_149)];
	const measured = { tokens: 66_298, window: 1_048_576, percent: 6.3 };
	const owned = computeContextBreakdown({ system: prompt, messages, usage: measured, providerOwned: true, now: at });
	assert.equal(owned.parts.system, 0, "pi's prompt is not what the provider's request carried");
	assert.equal(owned.parts.tools, 0, "the provider declares its own tools");
	assert.equal(owned.parts.user, estimateTokens(messages[0]));
	assert.equal(owned.parts.assistant, estimateTokens(messages[1]));
	assert.equal(owned.providerOwned, true);
	assert.equal(owned.unattributed, 66_298 - owned.parts.user - owned.parts.assistant, "the provider's own prompt is the residual");

	const pi = computeContextBreakdown({ system: prompt, messages, usage: measured, now: at });
	assert.ok(pi.parts.system > 0, "a request pi builds carries its prompt");
	assert.equal(pi.providerOwned, false);
	assert.equal(breakdownProjection(owned).providerOwned, true, "the phone is told which kind of request it is");
	assert.equal(breakdownProjection(pi).providerOwned, undefined, "an ordinary request adds no field to the wire");
});

test("a system message inside the projection is left out when the provider owns the request", () => {
	const messages = [{ ...system("injected prompt"), timestamp: at } as AgentMessage, user("hello")];
	assert.ok(computeContextBreakdown({ messages, now: at }).parts.system > 0);
	assert.equal(computeContextBreakdown({ messages, providerOwned: true, now: at }).parts.system, 0);
});

test("context history reads a provider's own occupancy, not its billing total", () => {
	const entries = [
		messageEntry(providerAssistant("x", 65_906, 331_947)),
		messageEntry(providerAssistant("y", null, 12_000)),
		messageEntry(assistant("z", 20_000)),
	];
	assert.deepEqual(contextHistory(entries), [65_906, 20_000], "a null occupancy is no measurement, never the billing sum");
});

test("an unknown total stays unknown instead of becoming zero", () => {
	const breakdown = computeContextBreakdown({ messages: [user("hello")], usage: { tokens: null, window: 200_000, percent: null }, now: at });
	assert.equal(breakdown.unattributed, null);
	assert.equal(breakdown.totalBasis, "estimate");
	assert.ok(breakdown.parts.user > 0);
});

test("compactAt follows the window and reserve, and disappears when compaction is off", () => {
	const usage = { tokens: 0, window: 200_000, percent: 0 };
	assert.equal(computeContextBreakdown({ messages: [], usage, compaction: { enabled: true, reserveTokens: 16_384 }, now: at }).compactAt, 183_616);
	assert.equal(computeContextBreakdown({ messages: [], usage, compaction: { enabled: false, reserveTokens: 16_384 }, now: at }).compactAt, null);
	assert.equal(computeContextBreakdown({ messages: [], usage, now: at }).compactAt, 200_000 - 16_384, "pi's default reserve applies");
	assert.equal(computeContextBreakdown({ messages: [], now: at }).compactAt, null, "no window means no threshold");
});

test("context history keeps the latest requests, oldest first", () => {
	const entries: SessionEntry[] = [];
	for (let i = 1; i <= HISTORY_LIMIT + 3; i++) entries.push(messageEntry(assistant("x", i)));
	entries.push(messageEntry(assistant("x", 0)), { type: "model_change", id: "m", parentId: null, timestamp: new Date(0).toISOString(), provider: "p", modelId: "m" });
	const history = contextHistory(entries);
	assert.equal(history.length, HISTORY_LIMIT);
	assert.equal(history[0], 4);
	assert.equal(history.at(-1), HISTORY_LIMIT + 3);
});

test("history input is bounded as well", () => {
	const breakdown = computeContextBreakdown({ messages: [], history: Array.from({ length: HISTORY_LIMIT + 5 }, (_, i) => i), now: at });
	assert.deepEqual(breakdown.history, Array.from({ length: HISTORY_LIMIT }, (_, i) => i + 5));
});

test("images are counted where they are estimated and reported separately", () => {
	const message = user("look", 2);
	const breakdown = computeContextBreakdown({ messages: [message], usage: undefined, now: at });
	assert.equal(breakdown.counts.imageBlocks, 2);
	assert.equal(breakdown.imageTokens, 2 * Math.ceil(4800 / 4));
	assert.equal(breakdown.parts.user, estimateTokens(message));
	assert.equal(estimateTokens(message), Math.ceil(("look".length + 2 * 4800) / 4));
});

test("an empty projection still yields a complete, zeroed breakdown", () => {
	const breakdown = computeContextBreakdown({ messages: [], now: at });
	assert.deepEqual(breakdown.parts, { system: 0, tools: 0, injected: 0, user: 0, assistant: 0, toolResults: 0, summary: 0 });
	assert.equal(breakdown.unattributed, null);
	assert.equal(breakdown.totalBasis, "estimate");
	assert.equal(breakdown.imageTokens, 0);
	assert.deepEqual(breakdown.counts, { user: 0, assistant: 0, toolResults: 0, injected: 0, imageBlocks: 0 });
	assert.equal(breakdown.compactAt, null);
	assert.deepEqual(breakdown.history, []);
	assert.equal(breakdown.at, at);
});

function calling(text: string, thinking: string, tool: string, args: Record<string, string>): AgentMessage {
	return { ...(assistant(text) as Extract<AgentMessage, { role: "assistant" }>), content: [{ type: "thinking", thinking }, { type: "text", text }, { type: "toolCall", id: "call", name: tool, arguments: args }] };
}

function resultOf(tool: string, text: string): AgentMessage {
	return { ...(toolResult(text) as Extract<AgentMessage, { role: "toolResult" }>), toolName: tool };
}

test("the second level sums to its categories: tool results by tool, schemas, the assistant's kinds, sources and recency", () => {
	const messages = [
		user("first question"),
		calling("Looking.", "t".repeat(401), "read", { path: "a.ts" }),
		resultOf("read", "r".repeat(801)),
		injected("memory ".repeat(13)),
		user("second question"),
		calling("Running the tests now.", "plan the run", "bash", { command: "npm test" }),
		resultOf("bash", "b".repeat(2003)),
		bash("ls", "files ".repeat(31)),
		summary("an earlier summary"),
	];
	const message = system("You are a careful assistant.", ["bash", "read", "roadmap_update"]);
	const breakdown = computeContextBreakdown({ system: message, messages, usage: undefined, now: at });
	const detail = breakdown.detail;
	assert.ok(detail);
	const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
	assert.equal(sum(detail.toolResults.map((entry) => entry.tokens)), breakdown.parts.toolResults);
	assert.deepEqual(detail.toolResults.map((entry) => [entry.tool, entry.count]), [["bash", 1], ["read", 1], ["user bash", 1]], "largest first; a command the user ran is named apart");
	assert.equal(sum(detail.toolSchemas.map((entry) => entry.tokens)), breakdown.parts.tools);
	assert.deepEqual(detail.toolSchemas.map((entry) => entry.tool), ["roadmap_update", "bash", "read"], "by the size of the declaration");
	assert.equal(detail.activeTools, 3);
	assert.equal(detail.assistant.text + detail.assistant.thinking + detail.assistant.toolCalls, breakdown.parts.assistant);
	assert.ok(detail.assistant.thinking > detail.assistant.text && detail.assistant.toolCalls > 0);
	assert.deepEqual(detail.injected, [{ source: "note", tokens: breakdown.parts.injected, count: 1 }]);
	const conversation = breakdown.parts.injected + breakdown.parts.user + breakdown.parts.assistant + breakdown.parts.toolResults + breakdown.parts.summary;
	assert.equal(detail.recency.recent + detail.recency.middle + detail.recency.older, conversation);
	assert.deepEqual(detail.largest[0], { part: "toolResults", tool: "bash", tokens: estimateTokens(messages[6]), turnsAgo: 0 });
	assert.deepEqual(detail.largest[1], { part: "toolResults", tool: "read", tokens: estimateTokens(messages[2]), turnsAgo: 1 }, "an item of the turn before is one turn ago");
	assert.ok(detail.largest.length <= 5);
	assert.deepEqual(Object.keys(breakdownProjection(breakdown)), ["parts", "unattributed", "totalBasis", "imageTokens", "counts", "compactAt"], "the gateway's projection lists its fields: the second level is not sent to the phone");
});

test("the second level is bounded, names what it leaves out as other, and carries no text of the conversation", () => {
	const secret = "the-user-said-this";
	const messages: AgentMessage[] = [];
	for (let turn = 0; turn < 500; turn++) {
		messages.push(user(`${secret} ${turn}`));
		messages.push(calling(`${secret} reply`, `${secret} thought`, `tool-${turn % 40}`, { command: secret }));
		messages.push(resultOf(`tool-${turn % 40}`, `${secret} ${"x".repeat(turn)}`));
		messages.push({ ...(injected(`${secret} injected`) as Extract<AgentMessage, { role: "custom" }>), customType: `extension-${turn % 12}` });
	}
	assert.equal(messages.length, 2000);
	const tools = Array.from({ length: 200 }, (_, index) => `tool-${index}-${"n".repeat(index % 80)}`);
	const breakdown = computeContextBreakdown({ system: system(`${secret} prompt`, tools), messages, usage: undefined, now: at });
	const detail = breakdown.detail;
	assert.ok(detail);
	assert.ok(JSON.stringify(detail).length <= 2048, `the detail is ${JSON.stringify(detail).length} characters`);
	assert.ok(!JSON.stringify(detail).includes(secret), "names and counts only");
	assert.equal(detail.toolResults.length, 9);
	assert.equal(detail.toolResults.at(-1)?.tool, "other");
	assert.equal(detail.toolResults.reduce((total, entry) => total + entry.count, 0), 500);
	assert.equal(detail.toolResults.reduce((total, entry) => total + entry.tokens, 0), breakdown.parts.toolResults);
	assert.equal(detail.toolSchemas.length, 9);
	assert.equal(detail.toolSchemas.reduce((total, entry) => total + entry.tokens, 0), breakdown.parts.tools);
	assert.ok(detail.toolSchemas.every((entry) => entry.tool.length <= 60), "a long name is cut");
	assert.equal(detail.activeTools, 200);
	assert.equal(detail.injected.length, 7);
	assert.equal(detail.injected.reduce((total, entry) => total + entry.tokens, 0), breakdown.parts.injected);
	assert.equal(detail.largest.length, 5);
	assert.ok(detail.recency.older > detail.recency.middle && detail.recency.middle > detail.recency.recent, "500 turns: most of the context is old");
});

test("an empty projection has an empty second level", () => {
	const detail = computeContextBreakdown({ messages: [], usage: undefined, now: at }).detail;
	assert.deepEqual(detail, { toolResults: [], toolSchemas: [], activeTools: 0, assistant: { text: 0, thinking: 0, toolCalls: 0 }, injected: [], largest: [], recency: { recent: 0, middle: 0, older: 0 } });
});
