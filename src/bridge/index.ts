// pi-dash bridge: runs inside every interactive pi session, publishes live
// session state over a unix socket and executes dashboard commands.
import { chmodSync, mkdirSync, unlinkSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { randomUUID } from "node:crypto";
import { WINDOWS } from "../platform/index.ts";
import { sameSession, type ClientMessage, type QueryMessage } from "../protocol/index.ts";
import type { Api, AssistantMessage, AssistantMessageEventStream, Context, Model, SimpleStreamOptions, Tool } from "@earendil-works/pi-ai";
import { buildSessionContext, type ExtensionAPI, type ExtensionContext, type SessionEntry } from "@earendil-works/pi-coding-agent";
import {
	type Activity,
	type ApprovalDecision,
	type ApprovalRequestData,
	APPROVAL_REQUEST_EVENT,
	type ApprovalSettleData,
	APPROVAL_SETTLE_EVENT,
	type AskRun,
	addUsage,
	type BridgeMessage,
	type Command,
	emptyUsage,
	encodeMessage,
	LineDecoder,
	MAX_APPROVALS,
	MAX_ASKS,
	MAX_PROMPTS,
	MAX_QUESTION_OPTIONS,
	MAX_QUESTIONS,
	MEMORY_SERVICE_EVENT,
	type MemoryService,
	MAX_SUGGESTION_DIRECTION,
	type PendingApproval,
	type PendingQuestion,
	type PiUsage,
	type PlanSnapshot,
	OPERATOR_PROMPT_EVENT,
	PROMPT_SUGGESTION_CHANGED_EVENT,
	PROMPT_SUGGESTION_MODEL_EVENT,
	PROMPT_SUGGESTION_REQUEST_EVENT,
	type PromptSuggestionModelReply,
	PROTOCOL_VERSION,
	type Query,
	type QueryResults,
	type QuestionRequestData,
	QUESTION_REQUEST_EVENT,
	type QuestionSettleData,
	QUESTION_SETTLE_EVENT,
	ROADMAP_CHANGED_EVENT,
	SWARM_CHANGED_EVENT,
	SWARM_CONTROL_EVENT,
	SWARM_SERVICE_EVENT,
	SWARM_SNAPSHOT_VERSION,
	type SwarmAttemptView,
	type SwarmCandidateView,
	type SwarmCommandReceipt,
	type SwarmServiceDescriptor,
	type SwarmSnapshot,
	type SwarmUnverifiedView,
	type SessionPatch,
	type SessionState,
	socketDir,
	type SuggestionModel,
	socketPath,
	THINKING_LEVELS,
	TIMELINE_MS,
	TOOL_TEXT_LIMIT,
	TREE_FILTERS,
	TREE_INSTRUCTIONS_LIMIT,
	TREE_LABEL_LIMIT,
	type TimelineEntry,
	type TimelineState,
	type ToolRun,
	type UsageMinute,
	type UsageTotals,
	usageTokens,
} from "../protocol/index.ts";
import { answerOf, buildAskContext, cacheBeforeQuestion, textOf } from "./ask.ts";
import { computeContextBreakdown, contextHistory, type SystemMessage } from "./context.ts";
import { DESKTOP_ONLY_SLASH_COMMANDS, parseSlashCommand, publishedSlashCommands } from "./slash.ts";
import { clip, toolDetail, truncate } from "./text.ts";
import { sessionTree, treeEntryText } from "./tree.ts";
import { RecoveryJournal } from "../manager/recovery.ts";
import { logNoSessionUsage, type UsageEntry } from "../manager/usage/no-session.ts";

const FLUSH_INTERVAL_MS = 250;
const HEARTBEAT_MS = 10_000;
/** The least time between live context publishes: a streamed turn must not rebuild the projection per chunk. */
const LIVE_CONTEXT_MS = 1000;
const MAX_TOOL_RUNS = 20;
const USAGE_MINUTES = 120;
const TEXT_LIMIT = 200;
/** Bounded tool input/output kept for the selected session's tool details, never in overview broadcasts. */
const SAID_LIMIT = 32_000;
const SUGGESTION_LIMIT = 2000;
/** Characters of prompt history: a few pasted logs must not make every session update large. */
const PROMPTS_LIMIT = 100_000;
/** An approval's title, detail and id are bounded here so a requester cannot make every session update large. */
const APPROVAL_TITLE_LIMIT = 200;
const APPROVAL_DETAIL_LIMIT = 300;
const APPROVAL_ID_LIMIT = 80;
/** The longest a requester may wait for a remote decision; a longer request falls back to the requester's own UI. */
const APPROVAL_WAIT_MS = 10 * 60_000;
/** A question's wording and options are bounded here so a requester cannot make every session update large. */
const QUESTION_TEXT_LIMIT = 4000;
const QUESTION_OPTION_LIMIT = 300;
const QUESTION_ID_LIMIT = 80;

/** Like clip, but keeps line breaks (Markdown). */
function bound(text: string, limit: number): string {
	const trimmed = text.trim();
	return trimmed.length > limit ? `${trimmed.slice(0, limit - 1)}…` : trimmed;
}

/** The direction shaping a requested suggestion; undefined when the request carries none. */
function suggestionDirection(value: unknown): string | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "string") throw new Error("Suggestion direction must be text");
	const direction = value.trim();
	if (!direction) return undefined;
	if (direction.length > MAX_SUGGESTION_DIRECTION) throw new Error(`Suggestion direction must be at most ${MAX_SUGGESTION_DIRECTION} characters`);
	return direction;
}

/**
 * A call Pi ran itself. Provider-executed calls (an ACP server) do not suppress the reply: the
 * server ran them inside the same message that carries the model's answer.
 */
function isPiToolCall(block: unknown): boolean {
	if (!block || typeof block !== "object") return false;
	const candidate = block as { type?: string; providerExecuted?: boolean };
	return candidate.type === "toolCall" && candidate.providerExecuted !== true;
}

/** SAID text of an assistant message: none when it calls Pi's own tools, since that text only narrates the work. */
function replyOf(content: unknown): string {
	if (Array.isArray(content) && content.some(isPiToolCall)) return "";
	return bound(textOf(content), SAID_LIMIT);
}

/**
 * `prompts` after `text` is sent: it becomes the newest, and an earlier copy is dropped. Then the newest
 * prompts that fit in MAX_PROMPTS and PROMPTS_LIMIT are kept whole, skipping any too long to fit.
 */
function remember(prompts: readonly string[], text: string): string[] {
	const prompt = text.trim();
	const all = [...prompts.filter((earlier) => earlier !== prompt), prompt];
	const kept: string[] = [];
	let chars = 0;
	for (let index = all.length - 1; index >= 0 && kept.length < MAX_PROMPTS; index--) {
		if (chars + all[index].length > PROMPTS_LIMIT) continue;
		chars += all[index].length;
		kept.unshift(all[index]);
	}
	return kept;
}

/** The call's arguments as JSON, so the phone can show what the tool was asked to do. */
function toolArguments(args: unknown): string {
	return args === undefined ? "" : truncate(JSON.stringify(args), TOOL_TEXT_LIMIT);
}

/** A tool call as it appears in a streamed assistant message, before Pi has executed it. */
interface StreamedToolCall {
	type?: string;
	id?: string;
	name?: string;
	arguments?: unknown;
	providerExecuted?: boolean;
	providerResult?: { content?: string; isError?: boolean };
}

function toolResult(content: unknown): string {
	return truncate(textOf(content).trim(), TOOL_TEXT_LIMIT);
}

/**
 * The model's provider, called with the auth the registry resolves, as the registry itself does. The
 * provider applies its own request shaping (pi-multi-account's Claude OAuth shaping lives there).
 * pi 0.84's registry has no streamSimple. Its providers take a raw Context; pi 1.x providers take a
 * transcript that declares the prompt and tools, which buildAskContext sends unchanged.
 */
interface AskProvider {
	streamSimple(model: Model<Api>, context: Context, options?: SimpleStreamOptions): AssistantMessageEventStream;
}

function modelName(model: { provider: string; id: string } | undefined): string | undefined {
	return model ? `${model.provider}/${model.id}` : undefined;
}

function addMinute(minutes: UsageMinute[], timestamp: number, usage: PiUsage, now: number): void {
	const minute = Math.floor(timestamp / 60_000);
	const oldest = Math.floor(now / 60_000) - USAGE_MINUTES + 1;
	if (minute < oldest) return;
	let bucket = minutes.find((entry) => entry.minute === minute);
	if (!bucket) {
		bucket = { minute, tokens: 0, cost: 0 };
		minutes.push(bucket);
		minutes.sort((a, b) => a.minute - b.minute);
	}
	bucket.tokens += usageTokens(usage);
	bucket.cost += usage.cost?.total ?? 0;
	while (minutes.length && minutes[0].minute < oldest) minutes.shift();
}

/**
 * Records `state` from `at`. A change at the same moment as the latest entry replaces it, and an unchanged
 * state adds nothing. Entries older than the timeline reaches are dropped; the one in force at its start
 * is kept, moved to the start.
 */
function pushTimeline(timeline: readonly TimelineEntry[], at: number, state: TimelineState): TimelineEntry[] {
	const next = [...timeline];
	while (next.length && (next.at(-1) as TimelineEntry).at >= at) next.pop();
	if (next.at(-1)?.state !== state) next.push({ at, state });
	const start = at - TIMELINE_MS;
	let first = 0;
	while (first + 1 < next.length && next[first + 1].at <= start) first++;
	const kept = next.slice(first);
	if (kept[0].at < start) kept[0] = { at: start, state: kept[0].state };
	return kept;
}

function activeTools(pi: ExtensionAPI): Tool[] {
	const all = new Map(pi.getAllTools().map((tool) => [tool.name, tool]));
	return pi.getActiveTools().flatMap((name) => {
		const tool = all.get(name);
		return tool ? [{ name, description: tool.description, parameters: tool.parameters }] : [];
	});
}

/** The request's leading system message, reconstructed until the first request captures the real one. */
function systemMessageOf(ctx: ExtensionContext, pi: ExtensionAPI): SystemMessage {
	return { role: "system", content: [{ type: "text", text: ctx.getSystemPrompt() }], toolsAdded: activeTools(pi), timestamp: Date.now() };
}

/**
 * Whether the newest request was run inside the provider's own loop (an ACP server, for example).
 * Pi's usage says so: such a provider reports the request's own occupancy in `contextTokens` (a
 * number, or null when it reports none), while the other fields sum its internal calls. Pi's own
 * system message and tool declarations are then not what the request carried.
 */
function providerOwnedRequest(entries: readonly SessionEntry[]): boolean {
	for (let index = entries.length - 1; index >= 0; index--) {
		const entry = entries[index];
		if (entry.type !== "message" || entry.message.role !== "assistant") continue;
		const usage = entry.message.usage as PiUsage | undefined;
		if (!usage) continue;
		return usage.contextTokens !== undefined;
	}
	return false;
}

/** A swarm snapshot is bounded, versioned and body-free; a malformed one is ignored, never guessed. */
const SWARM_RUN_LIMIT = 20;
function boundSwarmService(data: unknown): SwarmServiceDescriptor | undefined {
	const value = data as SwarmServiceDescriptor | undefined;
	if (!value || typeof value !== "object" || value.service !== "swarm" || value.schemaVersion !== SWARM_SNAPSHOT_VERSION) return undefined;
	if (typeof value.enabled !== "boolean" || typeof value.autoRouter !== "string" || !value.capabilities || typeof value.capabilities !== "object") return undefined;
	return value;
}

function boundSwarmSnapshot(data: unknown, service: SwarmServiceDescriptor | undefined): SwarmSnapshot | undefined {
	const value = data as SwarmSnapshot | undefined;
	if (!value || typeof value !== "object" || value.schemaVersion !== SWARM_SNAPSHOT_VERSION || !Array.isArray(value.runs)) return undefined;
	const valid = (run: unknown): run is SwarmSnapshot["runs"][number] => {
		const candidate = run as SwarmSnapshot["runs"][number] | undefined;
		return Boolean(candidate && typeof candidate.runId === "string" && typeof candidate.state === "string" && Array.isArray(candidate.members) && Array.isArray(candidate.tasks));
	};
	if (!value.runs.every(valid)) return undefined;
	const runs = value.runs.slice(0, SWARM_RUN_LIMIT).map((run) => ({
		...run,
		blockedReason: typeof run.blockedReason === "string" ? run.blockedReason.slice(0, 120) : null,
		unverified: boundSwarmUnverified(run.unverified),
		candidate: boundSwarmCandidate(run.candidate),
		applied: typeof run.applied === "boolean" ? run.applied : undefined,
		attempts: Array.isArray(run.attempts) ? run.attempts.map(boundSwarmAttemptInputs) : [],
	}));
	return {
		schemaVersion: SWARM_SNAPSHOT_VERSION,
		updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : new Date().toISOString(),
		service: service ?? value.service,
		runs,
	};
}

const SWARM_UNVERIFIED_LIMIT = 32;
/** Which declared artifacts a settlement could not verify; unknown shapes are dropped. */
function boundSwarmUnverified(value: unknown): SwarmUnverifiedView[] {
	if (!Array.isArray(value)) return [];
	return value
		.slice(0, SWARM_UNVERIFIED_LIMIT)
		.filter((entry): entry is SwarmUnverifiedView => Boolean(entry && typeof entry === "object" && typeof (entry as SwarmUnverifiedView).taskId === "string" && typeof (entry as SwarmUnverifiedView).reason === "string"))
		.map((entry) => ({ taskId: entry.taskId.slice(0, 80), reason: entry.reason.slice(0, 80) }));
}

const SWARM_CANDIDATE_DIGEST = /^[a-f0-9]{64}$/;
/**
 * An editing run's candidate. Its digest names the exact candidate the run verified and applied,
 * so a malformed candidate is dropped to "not reported" rather than shown with a digest that
 * matches no candidate the Harness holds.
 */
function boundSwarmCandidate(value: unknown): SwarmCandidateView | null | undefined {
	if (value === null) return null;
	const candidate = value as SwarmCandidateView | undefined;
	if (!candidate || typeof candidate !== "object" || typeof candidate.digest !== "string" || !SWARM_CANDIDATE_DIGEST.test(candidate.digest)) return undefined;
	if (!Number.isSafeInteger(candidate.changedPathCount) || candidate.changedPathCount < 0) return undefined;
	return { digest: candidate.digest, changedPathCount: candidate.changedPathCount, verified: candidate.verified === true, invalidated: candidate.invalidated === true };
}

const SWARM_INPUT_LIMIT = 16;
/**
 * The prerequisite evidence an attempt received. A malformed list is dropped to "not reported"
 * rather than an empty one, which would claim the attempt received nothing.
 */
function boundSwarmAttemptInputs(attempt: SwarmAttemptView): SwarmAttemptView {
	const { inputArtifactIds, ...rest } = attempt;
	if (!Array.isArray(inputArtifactIds) || !inputArtifactIds.every((id) => typeof id === "string")) return rest;
	return { ...rest, inputArtifactIds: inputArtifactIds.slice(0, SWARM_INPUT_LIMIT).map((id) => id.slice(0, 80)) };
}

function initialState(pi: ExtensionAPI, ctx: ExtensionContext, published: Pick<SessionState, "plan" | "suggestion" | "memoryWriter" | "swarm">, capturedSystem: SystemMessage | undefined): SessionState {
	const now = Date.now();
	const entries = ctx.sessionManager.getEntries();
	const idle = ctx.isIdle();
	const direct = emptyUsage();
	const indirect = emptyUsage();
	const usageMinutes: UsageMinute[] = [];
	let lastPrompt: string | undefined;
	let prompts: string[] = [];
	let lastSaid: string | undefined;
	const tools = new Map<string, ToolRun>();
	// Runs in the transcript: working from each user message to the last message before the next one.
	const runs: TimelineEntry[] = [];
	let lastMessageAt: number | undefined;
	// Same accounting as pi's /session: assistant + summaries are direct,
	// toolResult usage is nested LLM work performed by tools.
	for (const entry of entries) {
		const timestamp = Date.parse(entry.timestamp);
		if ((entry.type === "compaction" || entry.type === "branch_summary") && entry.usage) {
			addUsage(direct, entry.usage);
			addMinute(usageMinutes, timestamp, entry.usage, now);
		}
		if (entry.type !== "message") continue;
		const message = entry.message;
		if (message.role === "assistant") {
			addUsage(direct, message.usage);
			addMinute(usageMinutes, timestamp, message.usage, now);
			const said = replyOf(message.content);
			if (said) lastSaid = said;
			for (const block of message.content) {
				if (block.type === "toolCall") tools.set(block.id, { id: block.id, name: block.name, detail: toolDetail(block.arguments), arguments: toolArguments(block.arguments), startedAt: timestamp });
			}
		} else if (message.role === "toolResult") {
			if (message.usage) {
				addUsage(indirect, message.usage);
				addMinute(usageMinutes, timestamp, message.usage, now);
			}
			const run = tools.get(message.toolCallId);
			if (run) Object.assign(run, { endedAt: timestamp, isError: message.isError, result: toolResult(message.content) });
		} else if (message.role === "user") {
			const prompt = textOf(message.content);
			if (prompt.trim()) {
				lastPrompt = clip(prompt, TEXT_LIMIT);
				prompts = remember(prompts, prompt);
			}
			if (lastMessageAt !== undefined && runs.at(-1)?.state === "working") runs.push({ at: lastMessageAt, state: "waiting" });
			runs.push({ at: timestamp, state: "working" });
		}
		lastMessageAt = timestamp;
	}
	// Idle with a transcript means the last run is over and the user is up.
	const lastSettledAt = idle && lastMessageAt !== undefined ? lastMessageAt : undefined;
	if (lastSettledAt !== undefined) runs.push({ at: lastSettledAt, state: "waiting" });
	// Before this process the session was not open, so the timeline starts with the process.
	let timeline: TimelineEntry[] = [{ at: now - process.uptime() * 1000, state: "idle" }];
	for (const run of runs) timeline = pushTimeline(timeline, Math.max(run.at, timeline[0].at), run.state);
	timeline = pushTimeline(timeline, now, idle ? (lastSettledAt !== undefined ? "waiting" : "idle") : "working");
	// A call without a result did not finish (the process ended or the run was cut off).
	const recentTools = [...tools.values()].slice(-MAX_TOOL_RUNS).map((run) => (run.endedAt === undefined ? { ...run, endedAt: run.startedAt, isError: true } : run));
	// A session scoped to some models can still switch to any other one with auth, so viewers get both lists.
	const scoped = ctx.scopedModels.map((scoped) => scoped.model);
	const models = scoped.length ? scoped : ctx.modelRegistry.getAvailable();
	const allModels = scoped.length ? ctx.modelRegistry.getAvailable() : undefined;
	const context = ctx.getContextUsage();
	const providerOwned = providerOwnedRequest(entries);
	const breakdown = context
		? computeContextBreakdown({
			system: capturedSystem ?? systemMessageOf(ctx, pi),
			messages: buildSessionContext(entries, ctx.sessionManager.getLeafId()).messages,
			usage: { tokens: context.tokens, window: context.contextWindow, percent: context.percent },
			compaction: pi.getSettings().compaction,
			history: contextHistory(entries),
			providerOwned,
			now,
		})
		: undefined;
	return {
		pid: process.pid,
		instanceId: randomUUID(),
		sty: process.env.STY,
		window: process.env.WINDOW,
		cwd: ctx.cwd,
		sessionId: ctx.sessionManager.getSessionId(),
		sessionFile: ctx.sessionManager.getSessionFile(),
		name: pi.getSessionName(),
		model: modelName(ctx.model),
		thinking: ctx.thinkingLevel,
		phase: idle ? "idle" : "working",
		phaseSince: now,
		lastSettledAt,
		lastEventAt: now,
		lastPrompt,
		prompts,
		lastSaid,
		context: context ? { tokens: context.tokens, window: context.contextWindow, percent: context.percent, breakdown } : undefined,
		usage: { direct, indirect },
		usageMinutes,
		plan: published.plan,
		swarm: published.swarm,
		suggestion: published.suggestion,
		memoryWriter: published.memoryWriter,
		tools: recentTools,
		timeline,
		models: models.map((model) => `${model.provider}/${model.id}`),
		allModels: allModels?.map((model) => `${model.provider}/${model.id}`),
		slashCommands: publishedSlashCommands(pi),
		asks: [],
	};
}

// Unique per process, so an answer that outlives its session cannot land in the next one.
let askSeq = 0;

/** Asked on pi's event bus by a bridge that is loading; a bridge the session already has answers it. */
const BRIDGE_LOADED_EVENT = "pi-dash:bridge-loaded";

export default function piDashBridge(pi: ExtensionAPI): void {
	// Pi resolves trust before session_start opens our socket. Consume the launch decision now so
	// a child process, reload or session switch cannot inherit it. Pi owns the actual trust store.
	let approved = process.env.PI_DASH_TRUST_FOLDER;
	delete process.env.PI_DASH_TRUST_FOLDER;
	if (approved && approved === process.cwd()) {
		pi.on("project_trust", (event, ctx) => {
			const matches = ctx.mode === "tui" && ctx.hasUI && event.cwd === approved && ctx.cwd === approved;
			approved = undefined;
			return matches ? { trusted: "yes", remember: true } : { trusted: "undecided" };
		});
	}
	// A machine can have pi-dash registered with its pi twice: its own checkout (`pi install`) and the copy that
	// another machine's `pi-dash-host add` installed. pi loads both, and gives a command that two extensions
	// register other names (`pi-dash-new:1`, `pi-dash-new:2`): neither bridge could then run its own, and pi sent
	// `/pi-dash-new` to the model as a prompt. The first bridge pi loads is the session's; another registers
	// nothing. pi drops the answer below with the rest of this instance when the session reloads or is replaced.
	const asked = { loaded: false };
	pi.events.emit(BRIDGE_LOADED_EVENT, asked);
	if (asked.loaded) return;
	pi.events.on(BRIDGE_LOADED_EVENT, (question) => {
		(question as typeof asked).loaded = true;
	});
	let ctx: ExtensionContext | undefined;
	let state: SessionState | undefined;
	/** The project of a session that pi keeps no file for, whose usage is logged here. */
	let noSessionCwd: string | undefined;
	/** The last request's leading system message: exact prompt and tool declarations. */
	let capturedSystem: SystemMessage | undefined;
	// Reload and new session are command-context-only. Dispatch through commands, never through agent prompts.
	pi.registerCommand("pi-dash-reload", {
		description: "Reload pi resources from pi-dash",
		handler: async (_args, commandCtx) => {
			if (!commandCtx.isIdle()) throw new Error("Reload only while idle");
			await commandCtx.reload();
		},
	});
	pi.registerCommand("pi-dash-new", {
		description: "Start a new session from pi-dash",
		handler: async (_args, commandCtx) => {
			if (!commandCtx.isIdle()) throw new Error("New session only while idle");
			if (state?.asks.some((ask) => ask.status === "answering")) throw new Error("A side question is still answering");
			await commandCtx.newSession();
		},
	});
	/** The move a `tree` command asked for, until the command below takes it. */
	let navigation: Extract<Command, { kind: "tree" }> | undefined;
	// Moving in the tree is command-context-only too. The move is not an argument: only pi-dash names one.
	pi.registerCommand("pi-dash-tree", {
		description: "Move in the session tree from pi-dash",
		handler: async (_args, commandCtx) => {
			const move = navigation;
			navigation = undefined;
			if (!move) throw new Error("pi-dash asked for no move; use /tree");
			// pi reports nothing while it summarizes the branch being left, so the session says so itself.
			if (move.summarize) {
				setPhase("working");
				setActivity({ kind: "summarizing" });
			}
			try {
				const { cancelled } = await commandCtx.navigateTree(move.entryId, { summarize: move.summarize, customInstructions: move.instructions });
				if (cancelled) throw new Error("the move was cancelled");
				set({ lastError: undefined });
			} catch (error) {
				set({ lastError: { message: clip(`tree navigation failed: ${error instanceof Error ? error.message : String(error)}`, TEXT_LIMIT), at: Date.now() } });
				throw error;
			} finally {
				if (move.summarize) settleWhenIdle();
			}
		},
	});
	const recovery = new RecoveryJournal();
	let recoveryStartedAt = 0;
	let recoveryMetadata: string | undefined;

	function trackRecovery(): void {
		if (!state || !ctx) return;
		const sessionFile = ctx.sessionManager.getSessionFile();
		if (sessionFile !== state.sessionFile) set({ sessionFile });
		const metadata = JSON.stringify([state.sessionFile, state.name]);
		if (metadata === recoveryMetadata) return;
		recovery.track(state, recoveryStartedAt);
		recoveryMetadata = metadata;
	}
	// The roadmap, prompt suggestions and the memory service may publish before this extension's session_start runs.
	let plan: PlanSnapshot | undefined;
	let swarm: SwarmSnapshot | undefined;
	let swarmService: SwarmServiceDescriptor | undefined;
	let suggestion: string | undefined;
	let memoryService: MemoryService | undefined;
	let server: Server | undefined;
	let serverPath: string | undefined;
	const clients = new Set<Socket>();
	const pending = new Map<string, unknown>();
	let flushTimer: NodeJS.Timeout | undefined;
	const runningTools = new Map<string, ToolRun>();
	/** Latest output snapshot of each running tool that reports progress. */
	const toolOutput = new Map<string, string>();
	/** The assistant message being streamed. */
	let partial: AssistantMessage | undefined;
	/**
	 * Usage of the messages Pi has finished. What the dashboard sees is these totals plus the in-flight
	 * partial's own usage, so a long turn is not frozen at the previous turn's numbers.
	 */
	let settled: { direct: UsageTotals; indirect: UsageTotals } | undefined;
	/** The partial usage last published, so unchanged chunks do not republish the totals. */
	let partialUsageKey = "";
	/** When the streaming message's own context was last published. */
	let liveContextAt = 0;
	let asking: AbortController | undefined;
	/** Approvals an extension is waiting on, by id, with the requester's callback and expiry timer. */
	const approvals = new Map<string, { approval: PendingApproval; respond: (decision: ApprovalDecision) => void; timer: NodeJS.Timeout }>();
	/** Questions an extension is waiting on the person to answer, by id, with the requester's callback. */
	const questions = new Map<string, { question: PendingQuestion; respond: (answer: number | undefined) => void }>();

	function broadcast(message: BridgeMessage): void {
		const line = encodeMessage(message);
		for (const socket of clients) socket.write(line);
	}

	function flush(): void {
		flushTimer = undefined;
		if (!pending.size) return;
		const changes = Object.fromEntries(pending) as SessionPatch;
		pending.clear();
		broadcast({ type: "patch", changes });
	}

	function set(changes: Partial<SessionState>): void {
		if (!state) return;
		const record = state as unknown as Record<string, unknown>;
		for (const [key, value] of Object.entries(changes)) {
			if (value === undefined) delete record[key];
			else record[key] = value;
			pending.set(key, value === undefined ? null : value);
		}
		if (clients.size && !flushTimer) flushTimer = setTimeout(flush, FLUSH_INTERVAL_MS);
		if (!clients.size) pending.clear();
	}

	function touch(): void {
		if (!state) return;
		const now = Date.now();
		if (now - state.lastEventAt >= HEARTBEAT_MS) set({ lastEventAt: now });
	}

	function setActivity(activity: Omit<Activity, "since"> | undefined): void {
		if (!state) return;
		const current = state.activity;
		if (!activity) {
			if (current) set({ activity: undefined });
			return;
		}
		if (current && current.kind === activity.kind && current.tool === activity.tool && current.detail === activity.detail) return;
		set({ activity: { ...activity, since: Date.now() } });
	}

	function currentToolActivity(): Omit<Activity, "since"> {
		const latest = [...runningTools.values()].at(-1);
		return latest ? { kind: "tool", tool: latest.name, detail: latest.detail } : { kind: "model" };
	}

	function refreshContext(): void {
		if (!ctx || !state) return;
		const usage = ctx.getContextUsage();
		if (!usage) {
			set({ context: undefined });
			return;
		}
		const entries = ctx.sessionManager.getEntries();
		set({
			context: {
				tokens: usage.tokens,
				window: usage.contextWindow,
				percent: usage.percent,
				breakdown: computeContextBreakdown({
					system: capturedSystem ?? systemMessageOf(ctx, pi),
					messages: buildSessionContext(entries, ctx.sessionManager.getLeafId()).messages,
					usage: { tokens: usage.tokens, window: usage.contextWindow, percent: usage.percent },
					compaction: pi.getSettings().compaction,
					history: contextHistory(entries),
					providerOwned: providerOwnedRequest(entries),
					now: Date.now(),
				}),
			},
		});
	}

	/**
	 * Publishes the context a provider reports for the request it is running right now, before the message
	 * ends. An ACP server reports the occupancy of its own loop in `usage_update`, which reaches Pi only as
	 * the streaming message's `usage.contextTokens`; without this the dashboard shows the previous turn's
	 * context for the whole turn. The in-flight message is added to the projection, so the parts and the
	 * residual reconcile with the figure published beside them.
	 */
	function refreshLiveContext(): void {
		if (!ctx || !state || !partial || partial.role !== "assistant") return;
		const tokens = (partial.usage as PiUsage | undefined)?.contextTokens;
		if (typeof tokens !== "number" || !(tokens > 0)) return;
		const window = ctx.model?.contextWindow ?? state.context?.window ?? 0;
		if (!(window > 0)) return;
		if (state.context?.tokens === tokens) return;
		const now = Date.now();
		if (now - liveContextAt < LIVE_CONTEXT_MS) return;
		liveContextAt = now;
		const entries = ctx.sessionManager.getEntries();
		const percent = (tokens / window) * 100;
		set({
			context: {
				tokens,
				window,
				percent,
				breakdown: computeContextBreakdown({
					messages: [...buildSessionContext(entries, ctx.sessionManager.getLeafId()).messages, partial],
					usage: { tokens, window, percent },
					compaction: pi.getSettings().compaction,
					history: contextHistory(entries),
					// Only a provider that reports its own occupancy reaches this point, so it owns the request.
					providerOwned: true,
					now,
				}),
			},
		});
	}

	/**
	 * Adds a provider-executed call the server reported while streaming. Pi emits `tool_execution_*` for
	 * such a call only once the whole message ends, so a server that runs its tools inside one message
	 * (an ACP server) would otherwise show no rows until the turn is over. Pi's own TUI draws them from
	 * these stream events; the dashboard reads the same partial message.
	 */
	function syncStreamedToolCalls(message: { role: string; content?: unknown }): void {
		if (!state || message.role !== "assistant" || !Array.isArray(message.content)) return;
		const streamed: ToolRun[] = [];
		for (const block of message.content as StreamedToolCall[]) {
			if (block?.type !== "toolCall" || block.providerExecuted !== true) continue;
			if (typeof block.id !== "string" || typeof block.name !== "string") continue;
			const existing = state.tools.find((run) => run.id === block.id);
			const output = block.providerResult?.content;
			const failed = block.providerResult?.isError;
			streamed.push({
				id: block.id,
				name: block.name,
				detail: toolDetail(block.arguments),
				arguments: toolArguments(block.arguments),
				startedAt: existing?.startedAt ?? Date.now(),
				// The server's output so far; the run stays open until Pi settles it from its own outcome.
				...(typeof output === "string" ? { result: truncate(output.trim(), TOOL_TEXT_LIMIT) } : {}),
				...(typeof failed === "boolean" ? { isError: failed } : {}),
			});
		}
		if (!streamed.length) return;
		const byId = new Map(streamed.map((run) => [run.id, run]));
		const merged = state.tools.map((run) => {
			const update = byId.get(run.id);
			return update ? { ...run, ...update } : run;
		});
		const known = new Set(state.tools.map((run) => run.id));
		merged.push(...streamed.filter((run) => !known.has(run.id)));
		set({ tools: merged.slice(-MAX_TOOL_RUNS) });
	}

	/** Publishes settled totals plus the in-flight partial's own usage, when the provider reports any. */
	function publishUsage(force = false): void {
		if (!state || !settled) return;
		const usage = partial?.role === "assistant" ? partial.usage : undefined;
		const key = usage ? `${usage.input}/${usage.output}/${usage.cacheRead}/${usage.cacheWrite}` : "";
		if (!force && key === partialUsageKey) return;
		partialUsageKey = key;
		const direct = { ...settled.direct };
		const indirect = { ...settled.indirect };
		if (usage) addUsage(direct, usage);
		set({ usage: { direct, indirect } });
	}

	function logNoSession(entry: UsageEntry): void {
		if (noSessionCwd !== undefined) logNoSessionUsage(noSessionCwd, entry);
	}

	function recordUsage(usage: PiUsage, kind: "direct" | "indirect", timestamp: number): void {
		if (!state || !settled) return;
		addUsage(settled[kind], usage);
		const minutes = state.usageMinutes.map((minute) => ({ ...minute }));
		addMinute(minutes, timestamp, usage, Date.now());
		set({ usageMinutes: minutes });
		publishUsage(true);
	}

	/** Adds the current state to the timeline when it changed. */
	function recordTimeline(): void {
		if (!state) return;
		const current: TimelineState = state.phase === "working" ? "working" : state.lastSettledAt !== undefined ? "waiting" : "idle";
		if (state.timeline.at(-1)?.state !== current) set({ timeline: pushTimeline(state.timeline, Date.now(), current) });
	}

	/**
	 * pi reports a compaction (and its failure) while it is still compacting, and no event follows when it
	 * stops; nor does one follow a summarized move in the tree. Both leave pi idle when nothing else runs;
	 * look once pi has finished handling the current event.
	 */
	function settleWhenIdle(): void {
		setTimeout(() => {
			if (!ctx?.isIdle()) return;
			setActivity(undefined);
			setPhase("idle");
			refreshContext();
		}, 0);
	}

	function setPhase(phase: SessionState["phase"]): void {
		if (state && state.phase !== phase) set({ phase, phaseSince: Date.now() });
		recordTimeline();
	}

	function updateAsk(id: number, changes: Partial<AskRun>): void {
		if (!state?.asks.some((run) => run.id === id)) return;
		set({ asks: state.asks.map((run) => (run.id === id ? { ...run, ...changes } : run)) });
	}

	/** Publishes the approvals still waiting, oldest first; absent when none are pending. */
	function publishApprovals(): void {
		const list = [...approvals.values()].map((entry) => entry.approval).sort((a, b) => a.since - b.since);
		set({ approvals: list.length ? list : undefined });
	}

	/** Drops an approval from the session's pending list, after the requester was told. */
	function settleApproval(id: string): void {
		const entry = approvals.get(id);
		if (!entry) return;
		clearTimeout(entry.timer);
		approvals.delete(id);
		publishApprovals();
	}

	/**
	 * An extension that needs a human decision publishes it here. The request is taken only when a dashboard
	 * or phone is connected to answer it; otherwise `handled` stays false and the requester asks locally.
	 */
	pi.events.on(APPROVAL_REQUEST_EVENT, (data) => {
		if (!state || !clients.size) return;
		const payload = data as ApprovalRequestData | undefined;
		const request = payload?.request;
		if (!payload || typeof payload.respond !== "function" || !request) return;
		if (typeof request.id !== "string" || !request.id || request.id.length > APPROVAL_ID_LIMIT) return;
		if (typeof request.title !== "string" || !request.title.trim()) return;
		const timeoutMs = request.timeoutMs;
		if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > APPROVAL_WAIT_MS) return;
		if (approvals.size >= MAX_APPROVALS || approvals.has(request.id)) return;
		const now = Date.now();
		const approval: PendingApproval = {
			id: request.id,
			title: clip(request.title, APPROVAL_TITLE_LIMIT),
			detail: request.detail ? bound(request.detail, APPROVAL_DETAIL_LIMIT) : undefined,
			since: now,
			expiresAt: now + timeoutMs,
		};
		const entry = { approval, respond: payload.respond, timer: setTimeout(() => expireApproval(approval.id), timeoutMs) };
		approvals.set(approval.id, entry);
		payload.handled = true;
		publishApprovals();
	});

	/** A requester that answered some other way withdraws its request, so no stale card is left to press. */
	pi.events.on(APPROVAL_SETTLE_EVENT, (data) => {
		const id = (data as ApprovalSettleData | undefined)?.id;
		if (typeof id === "string") settleApproval(id);
	});

	/** Stops waiting for a remote answer at the requester's deadline and tells it so. */
	function expireApproval(id: string): void {
		const entry = approvals.get(id);
		if (!entry) return;
		try {
			entry.respond("timeout");
		} catch (error) {
			// The requester's callback is its own code; a failure there must not take the session down.
			set({ lastError: { message: clip(`approval requester failed: ${error instanceof Error ? error.message : String(error)}`, TEXT_LIMIT), at: Date.now() } });
		} finally {
			settleApproval(id);
		}
	}

	/** Publishes the questions still waiting, oldest first; absent when none are pending. */
	function publishQuestions(): void {
		const list = [...questions.values()].map((entry) => entry.question).sort((a, b) => a.since - b.since);
		set({ questions: list.length ? list : undefined });
	}

	function settleQuestion(id: string): void {
		if (questions.delete(id)) publishQuestions();
	}

	/**
	 * An extension that asks the person a question publishes it here while its own desktop dialog is open. Unlike an
	 * approval it is taken without a connected viewer: it waits as long as the requester does, so a dashboard or phone
	 * that connects later still sees that the session needs the person, and can answer.
	 */
	pi.events.on(QUESTION_REQUEST_EVENT, (data) => {
		if (!state) return;
		const payload = data as QuestionRequestData | undefined;
		const request = payload?.request;
		if (!payload || typeof payload.respond !== "function" || !request) return;
		if (typeof request.id !== "string" || !request.id || request.id.length > QUESTION_ID_LIMIT) return;
		if (typeof request.text !== "string" || !request.text.trim()) return;
		const options: unknown = request.options;
		if (!Array.isArray(options) || !options.length || options.length > MAX_QUESTION_OPTIONS) return;
		if (!options.every((option) => typeof option === "string" && option.trim())) return;
		if (questions.size >= MAX_QUESTIONS || questions.has(request.id)) return;
		const question: PendingQuestion = {
			id: request.id,
			text: bound(request.text, QUESTION_TEXT_LIMIT),
			options: (options as string[]).map((option) => clip(option, QUESTION_OPTION_LIMIT)),
			since: Date.now(),
		};
		questions.set(question.id, { question, respond: payload.respond });
		payload.handled = true;
		publishQuestions();
	});

	/** A requester that stopped waiting (answered at the desktop, or its turn ended) withdraws its question. */
	pi.events.on(QUESTION_SETTLE_EVENT, (data) => {
		const id = (data as QuestionSettleData | undefined)?.id;
		if (typeof id === "string") settleQuestion(id);
	});

	/** The session's tools as its requests declare them: the active ones, in their order. */
	/**
	 * Asks the session's model about the session: its own system prompt, tools, context, model,
	 * thinking level and session id, so the request reuses the provider's cache of the session's
	 * prefix. Nothing is written to the session.
	 */
	async function startAsk(question: string): Promise<void> {
		if (!ctx || !state) throw new Error("session is not ready");
		const text = question.trim();
		if (!text) throw new Error("question is empty");
		if (asking) throw new Error("still answering the previous question");
		const model = ctx.model;
		if (!model) throw new Error("no model selected");
		const provider: AskProvider | undefined = ctx.modelRegistry.getProvider(model.provider);
		if (!provider) throw new Error(`unknown provider ${model.provider}`);
		const controller = new AbortController();
		asking = controller;
		let stream: AssistantMessageEventStream;
		try {
			const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
			if (!auth.ok) throw new Error(auth.error);
			if (controller.signal.aborted || !ctx || !state) throw new Error("session closed");
			const now = Date.now();
			const running = [...runningTools.values()].map((run) => ({ id: run.id, name: run.name, startedAt: run.startedAt, output: toolOutput.get(run.id) ?? "" }));
			const context = buildAskContext({
				systemPrompt: ctx.getSystemPrompt(),
				tools: activeTools(pi),
				messages: buildSessionContext(ctx.sessionManager.getEntries(), ctx.sessionManager.getLeafId()).messages,
				live: { phase: state.phase, phaseSince: state.phaseSince, partial, running },
				question: text,
				now,
			});
			const level = pi.getThinkingLevel();
			stream = provider.streamSimple(auth.baseUrl ? { ...model, baseUrl: auth.baseUrl } : model, context, {
				apiKey: auth.apiKey,
				headers: auth.headers,
				env: auth.env,
				reasoning: level === "off" ? undefined : level,
				sessionId: ctx.sessionManager.getSessionId(),
				signal: controller.signal,
				onPayload: cacheBeforeQuestion,
			});
		} catch (error) {
			if (asking === controller) asking = undefined;
			throw error;
		}
		const run: AskRun = { id: ++askSeq, question: text, askedAt: Date.now(), status: "answering", answer: "" };
		set({ asks: [...state.asks, run].slice(-MAX_ASKS) });
		// The question reaches the dashboard before the ack does.
		if (flushTimer) clearTimeout(flushTimer);
		flush();
		void answer(run.id, stream, controller);
	}

	async function answer(id: number, stream: AssistantMessageEventStream, controller: AbortController): Promise<void> {
		try {
			for await (const event of stream) {
				if (event.type === "text_delta" || event.type === "text_end") updateAsk(id, { answer: bound(textOf(event.partial.content), SAID_LIMIT) });
			}
			const message = await stream.result();
			const usage = emptyUsage();
			addUsage(usage, message.usage);
			const result = answerOf(message);
			if ("answer" in result) updateAsk(id, { status: "answered", answer: bound(result.answer, SAID_LIMIT), usage });
			else updateAsk(id, { status: "failed", error: clip(result.error, TEXT_LIMIT), usage });
		} catch (error) {
			updateAsk(id, { status: "failed", error: clip(error instanceof Error ? error.message : String(error), TEXT_LIMIT) });
		} finally {
			if (asking === controller) asking = undefined;
		}
	}

	function compactNow(session: ExtensionContext, customInstructions?: string): void {
		session.compact({
			customInstructions,
			onError: (error) => {
				set({ lastError: { message: clip(`compaction failed: ${error.message}`, TEXT_LIMIT), at: Date.now() } });
				settleWhenIdle();
			},
		});
	}

	/** Runs an idle-only extension command after the ACK, so reload/new cannot tear the socket down first. */
	function deferExtensionCommand(name: string, target: ClientMessage["target"]): void {
		setImmediate(() => {
			if (state && sameSession(state, target)) pi.sendUserMessage(`/${name}`, { deliverAs: "followUp", expandPromptTemplates: true });
		});
	}

	/**
	 * Runs a slash command typed into a prompt. Pi's extension commands, prompt templates and skills
	 * go through Pi's own dispatch; the built-ins with a remote equivalent are executed here.
	 */
	async function runSlash(text: string, command: Extract<Command, { kind: "prompt" }>, target: ClientMessage["target"], session: ExtensionContext, current: SessionState): Promise<void> {
		const parsed = parseSlashCommand(text);
		if (!parsed) throw new Error("slash command is empty");
		const { name, args } = parsed;
		if (name.startsWith("pi-dash-")) throw new Error(`unknown slash command /${name}`);
		const known = pi.getCommands().find((candidate) => candidate.name === name);
		if (known) {
			// Pi runs an extension command itself; only a skill or a template becomes a prompt.
			if (known.source !== "extension") pi.events.emit(OPERATOR_PROMPT_EVENT, { text });
			// Extension commands run even while streaming; skills and templates queue as steer or follow-up.
			if (session.isIdle()) pi.sendUserMessage(text, { expandPromptTemplates: true });
			else pi.sendUserMessage(text, { deliverAs: command.deliverAs ?? "steer", expandPromptTemplates: true });
			return;
		}
		switch (name) {
			case "model": {
				const slash = args.indexOf("/");
				if (slash <= 0 || slash === args.length - 1) throw new Error("/model needs <provider/modelId>; the model menu lists the choices");
				const provider = args.slice(0, slash);
				const model = session.modelRegistry.find(provider, args.slice(slash + 1));
				if (!model) throw new Error(`unknown model ${args}`);
				if (!(await pi.setModel(model))) throw new Error(`no credentials for ${provider}`);
				return;
			}
			case "thinking":
				if (!THINKING_LEVELS.includes(args as (typeof THINKING_LEVELS)[number])) throw new Error(`/thinking needs one of ${THINKING_LEVELS.join(", ")}`);
				pi.setThinkingLevel(args as (typeof THINKING_LEVELS)[number]);
				return;
			case "compact":
				if (!session.isIdle()) throw new Error("Compact only while idle");
				if (current.asks.some((ask) => ask.status === "answering")) throw new Error("A side question is still answering");
				compactNow(session, args || undefined);
				return;
			case "new":
			case "clear":
				if (!session.isIdle()) throw new Error("New session only while idle");
				if (current.asks.some((ask) => ask.status === "answering")) throw new Error("A side question is still answering");
				deferExtensionCommand("pi-dash-new", target);
				return;
			case "reload":
				if (!session.isIdle()) throw new Error("Reload only while idle");
				if (current.asks.some((ask) => ask.status === "answering")) throw new Error("A side question is still answering");
				deferExtensionCommand("pi-dash-reload", target);
				return;
			case "name": {
				if (!args) throw new Error(`session name is ${pi.getSessionName() ?? "(none)"}`);
				pi.setSessionName(args);
				return;
			}
			case "quit":
			case "exit":
				session.shutdown();
				return;
		}
		if (DESKTOP_ONLY_SLASH_COMMANDS.has(name)) throw new Error(`/${name} needs desktop pi; use the session's controls instead`);
		throw new Error(`unknown slash command /${name}; type / for the available commands`);
	}

	async function runCommand(command: Command, target: ClientMessage["target"]): Promise<SwarmCommandReceipt | undefined> {
		if (!ctx || !state) throw new Error("session is not ready");
		if (!target || !sameSession(state, target)) throw new Error("session changed; refresh before sending");
		switch (command.kind) {
			case "prompt": {
				const text = command.text.trim();
				if (!text) throw new Error("prompt is empty");
				// pi refuses a prompt while it summarizes a branch, and would only tell its own terminal.
				if (navigation || state.activity?.kind === "summarizing") throw new Error("The session is moving in its tree; send again when it has moved");
				if (text.startsWith("/")) await runSlash(text, command, target, ctx, state);
				else {
					pi.events.emit(OPERATOR_PROMPT_EVENT, { text });
					if (ctx.isIdle()) pi.sendUserMessage(text);
					else pi.sendUserMessage(text, { deliverAs: command.deliverAs ?? "steer" });
				}
				set({ lastPrompt: clip(text, TEXT_LIMIT) });
				return;
			}
			case "abort":
				ctx.abort();
				return;
			case "shutdown":
				ctx.shutdown();
				return;
			case "reload":
				if (!ctx.isIdle()) throw new Error("Reload only while idle");
				if (state.asks.some((ask) => ask.status === "answering")) throw new Error("A side question is still answering");
				// Let the ACK reach the controller before reload tears down this socket/runtime.
				setImmediate(() => {
					if (state && sameSession(state, target)) pi.sendUserMessage("/pi-dash-reload", { deliverAs: "followUp", expandPromptTemplates: true });
				});
				return;
			case "new":
				if (!ctx.isIdle()) throw new Error("New session only while idle");
				if (state.asks.some((ask) => ask.status === "answering")) throw new Error("A side question is still answering");
				// Let the ACK reach the controller before the new session tears down this socket/runtime.
				setImmediate(() => {
					if (state && sameSession(state, target)) pi.sendUserMessage("/pi-dash-new", { deliverAs: "followUp", expandPromptTemplates: true });
				});
				return;
			case "suggest": {
				if (!ctx.isIdle() || state.phase !== "idle") throw new Error("Request a prompt suggestion only while idle");
				const direction = suggestionDirection(command.direction);
				let handled = false;
				let failure: string | null = null;
				pi.events.emit(PROMPT_SUGGESTION_REQUEST_EVENT, {
					direction,
					respond: (error: string | null) => { handled = true; failure = error; },
				});
				if (!handled) throw new Error("prompt-suggestions request unavailable; update GatPi-Harness and reload this session");
				if (failure !== null) throw new Error(failure);
				return;
			}
			case "suggestionModel":
				suggestionModel(`${command.provider}/${command.id}`);
				return;
			case "rename":
				pi.setSessionName(command.name.trim());
				return;
			case "compact":
				if (!ctx.isIdle()) throw new Error("session is working; compact when it is idle");
				compactNow(ctx);
				return;
			case "model": {
				const model = ctx.modelRegistry.find(command.provider, command.id);
				if (!model) throw new Error(`unknown model ${command.provider}/${command.id}`);
				if (!(await pi.setModel(model))) throw new Error(`no credentials for ${command.provider}`);
				return;
			}
			case "thinking":
				if (!THINKING_LEVELS.includes(command.level)) throw new Error(`unknown thinking level ${command.level}`);
				// pi clamps the level to the model; a change arrives as thinking_level_select.
				pi.setThinkingLevel(command.level);
				return;
			case "ask":
				await startAsk(command.question);
				return;
			case "memory": {
				if (!memoryService) throw new Error("memory changes unavailable; update GatPi-Harness and reload this session");
				const change = command.change;
				if (!change || (change.kind !== "put" && change.kind !== "remove")) throw new Error("unknown memory change");
				await memoryService.apply(change);
				return;
			}
			case "approval": {
				if (command.decision !== "accept" && command.decision !== "deny") throw new Error(`unknown decision ${String(command.decision)}`);
				const entry = approvals.get(command.id);
				if (!entry) throw new Error("approval is no longer pending");
				// Tell the requester first: if its callback fails, the approval stays pending for another try.
				entry.respond(command.decision);
				settleApproval(command.id);
				return;
			}
			case "question": {
				const entry = questions.get(command.id);
				if (!entry) throw new Error("question is no longer pending");
				const { option } = command;
				if (option !== null && !(Number.isInteger(option) && option >= 0 && option < entry.question.options.length)) throw new Error(`the question has no option ${String(option)}`);
				// Tell the requester first: if its callback fails, the question stays pending for another try.
				entry.respond(option ?? undefined);
				settleQuestion(command.id);
				return;
			}
			case "tree": {
				if (!ctx.isIdle() || state.phase !== "idle") throw new Error("Move in the session tree only while idle");
				if (typeof command.summarize !== "boolean") throw new Error("a move says whether to summarize the branch it leaves");
				if (command.instructions !== undefined && (!command.summarize || typeof command.instructions !== "string" || command.instructions.length > TREE_INSTRUCTIONS_LIMIT)) throw new Error("invalid summary instructions");
				if (!ctx.sessionManager.getEntry(command.entryId)) throw new Error("entry no longer exists; refresh the tree");
				if (command.entryId === ctx.sessionManager.getLeafId()) throw new Error("Already at this point");
				navigation = command;
				deferExtensionCommand("pi-dash-tree", target);
				return;
			}
			case "label": {
				if (typeof command.label !== "string" || command.label.length > TREE_LABEL_LIMIT) throw new Error(`a label has at most ${TREE_LABEL_LIMIT} characters`);
				if (!ctx.sessionManager.getEntry(command.entryId)) throw new Error("entry no longer exists; refresh the tree");
				pi.setLabel(command.entryId, clip(command.label, TREE_LABEL_LIMIT) || undefined);
				return;
			}
			case "swarm": {
				const request = {
					commandId: command.commandId,
					operation: command.operation,
					runId: command.runId,
					expectedSeq: command.expectedSeq,
					expectedState: command.expectedState,
					confirmation: command.confirmation,
					recipient: command.recipient,
					text: command.text,
				};
				let reply: { ok: boolean; error?: string; receipt?: SwarmCommandReceipt } | undefined;
				pi.events.emit(SWARM_CONTROL_EVENT, { request, respond: (value: typeof reply) => { reply = value; } });
				if (!reply) throw new Error("swarm control unavailable; update GatPi-Harness and reload this session");
				if (!reply.ok) throw new Error(reply.error || "swarm control failed");
				if (!reply.receipt || typeof reply.receipt !== "object") throw new Error("swarm control returned no receipt");
				return reply.receipt;
			}
			default:
				throw new Error(`unknown command ${(command as { kind?: unknown }).kind}`);
		}
	}

	/**
	 * The model the session's prompt suggestions use, as its prompt-suggestions publisher says, which first saves `set`
	 * ("provider/modelId") for every session on this host when given.
	 */
	function suggestionModel(set?: string): SuggestionModel {
		let reply = undefined as PromptSuggestionModelReply | undefined;
		pi.events.emit(PROMPT_SUGGESTION_MODEL_EVENT, { ...(set === undefined ? {} : { set }), respond: (value: PromptSuggestionModelReply) => { reply = value; } });
		if (!reply) throw new Error("prompt suggestion model unavailable; update GatPi-Harness and reload this session");
		if (!reply.ok) throw new Error(reply.error);
		if (reply.model !== null && typeof reply.model !== "string") throw new Error("prompt-suggestions answered with an invalid model");
		return { model: reply.model };
	}

	/** Answers from what pi holds of the session (the entries are pi's own, so nothing is read from disk), or asks its prompt-suggestions publisher. */
	function runQuery(query: Query, target: QueryMessage["target"]): QueryResults[Query["kind"]] {
		if (!ctx || !state) throw new Error("session is not ready");
		if (!target || !sameSession(state, target)) throw new Error("session changed; refresh");
		const session = ctx.sessionManager;
		switch (query.kind) {
			case "tree":
				if (!TREE_FILTERS.includes(query.filter)) throw new Error(`unknown tree filter ${String(query.filter)}`);
				return sessionTree(session.getTree(), session.getEntries(), session.getLeafId(), query.filter);
			case "entry": {
				const entry = session.getEntry(query.id);
				if (!entry) throw new Error("entry no longer exists; refresh the tree");
				return treeEntryText(entry);
			}
			case "suggestionModel":
				return suggestionModel();
			default:
				throw new Error(`unknown query ${(query as { kind?: unknown }).kind}`);
		}
	}

	function onConnection(socket: Socket): void {
		socket.unref();
		socket.setEncoding("utf8");
		clients.add(socket);
		const decoder = new LineDecoder();
		if (state) {
			socket.write(encodeMessage({ type: "hello", version: PROTOCOL_VERSION, instanceId: state.instanceId }));
			socket.write(encodeMessage({ type: "snapshot", state }));
		}
		socket.on("data", (chunk: string) => {
			let messages: unknown[];
			try {
				messages = decoder.push(chunk);
			} catch {
				socket.destroy();
				return;
			}
			for (const message of messages) {
				if (!message || typeof message !== "object" || !("type" in message) || (message.type !== "command" && message.type !== "query") || !("id" in message) || !Number.isSafeInteger(message.id)) {
					socket.destroy();
					return;
				}
				if (message.type === "query") {
					const { id, query, target } = message as QueryMessage;
					try {
						socket.write(encodeMessage({ type: "result", id, ok: true, value: runQuery(query, target) }));
					} catch (error) {
						socket.write(encodeMessage({ type: "result", id, ok: false, error: error instanceof Error ? error.message : String(error) }));
					}
					continue;
				}
				const { id, command, target } = message as ClientMessage;
				runCommand(command, target).then(
					(receipt) => socket.write(encodeMessage({ type: "ack", id, ok: true, ...(receipt ? { receipt } : {}) })),
					(error: unknown) => socket.write(encodeMessage({ type: "ack", id, ok: false, error: error instanceof Error ? error.message : String(error) })),
				);
			}
		});
		socket.on("close", () => clients.delete(socket));
		socket.on("error", () => clients.delete(socket));
	}

	function startServer(): void {
		const dir = socketDir();
		if (!WINDOWS) mkdirSync(dir, { recursive: true, mode: 0o700 });
		const path = socketPath(process.pid, dir);
		if (!WINDOWS) {
			// A previous session instance in this process (or a crashed process with a reused pid) may have left it behind.
			try {
				unlinkSync(path);
			} catch {}
		}
		const created = createServer(onConnection);
		created.on("error", () => {});
		created.listen(path, () => {
			// A named pipe is private through the creating process's default DACL; a socket needs its mode.
			if (!WINDOWS) chmodSync(path, 0o600);
		});
		created.unref();
		server = created;
		serverPath = path;
	}

	function stopServer(reason: string): void {
		if (flushTimer) clearTimeout(flushTimer);
		flush();
		broadcast({ type: "bye", reason });
		for (const socket of clients) socket.end();
		clients.clear();
		server?.close();
		if (serverPath && !WINDOWS) {
			try {
				unlinkSync(serverPath);
			} catch {}
		}
		server = undefined;
		serverPath = undefined;
		asking?.abort();
		asking = undefined;
		for (const entry of approvals.values()) clearTimeout(entry.timer);
		approvals.clear();
		questions.clear();
		navigation = undefined;
		state = undefined;
		ctx = undefined;
		runningTools.clear();
		toolOutput.clear();
		partial = undefined;
	}

	pi.events.on(ROADMAP_CHANGED_EVENT, (data) => {
		plan = (data ?? undefined) as PlanSnapshot | undefined;
		set({ plan });
	});

	pi.events.on(SWARM_SERVICE_EVENT, (data) => {
		const descriptor = boundSwarmService(data);
		if (!descriptor) return;
		swarmService = descriptor;
		if (swarm) set({ swarm: { ...swarm, service: descriptor } });
	});

	pi.events.on(SWARM_CHANGED_EVENT, (data) => {
		// A null publisher means the run list was cleared; a malformed snapshot is
		// ignored so a bad frame cannot erase the last known projection.
		if (data === null || data === undefined) {
			swarm = undefined;
			set({ swarm: undefined });
			return;
		}
		const next = boundSwarmSnapshot(data, swarmService);
		if (!next) return;
		swarm = next;
		set({ swarm: next });
	});

	pi.events.on(PROMPT_SUGGESTION_CHANGED_EVENT, (data) => {
		suggestion = typeof data === "string" && data.trim() ? bound(data, SUGGESTION_LIMIT) : undefined;
		set({ suggestion });
	});

	pi.events.on(MEMORY_SERVICE_EVENT, (data) => {
		memoryService = typeof (data as MemoryService | null | undefined)?.apply === "function" ? (data as MemoryService) : undefined;
		set({ memoryWriter: memoryService ? true : undefined });
	});

	pi.on("session_start", (_event, context) => {
		noSessionCwd = context.sessionManager.getSessionFile() === undefined ? context.cwd : undefined;
		approved = undefined; // A folder without protected resources needed no trust decision.
		if (context.mode !== "tui") return;
		ctx = context;
		capturedSystem = undefined;
		state = initialState(pi, context, { plan, swarm: swarm ? { ...swarm, service: swarm.service ?? swarmService } : undefined, suggestion, memoryWriter: memoryService ? true : undefined }, capturedSystem);
		settled = { direct: { ...state.usage.direct }, indirect: { ...state.usage.indirect } };
		partialUsageKey = "";
		liveContextAt = 0;
		recoveryStartedAt = Date.now();
		recoveryMetadata = undefined;
		startServer();
		trackRecovery();
	});

	pi.on("session_shutdown", (event) => {
		// The service is of the copy this session held; what replaces the session publishes its own.
		memoryService = undefined;
		swarm = undefined;
		swarmService = undefined;
		if (!state) return;
		// Reload closes the extension, not the conversation. Keep recovery until its replacement
		// records ownership, so a fatal error or OOM during reload cannot erase the current session.
		try { if (event.reason !== "reload") recovery.close(state.instanceId); }
		finally { stopServer(event.reason); }
	});

	pi.on("session_info_changed", (event) => {
		set({ name: event.name });
		trackRecovery();
	});
	// The request's leading system message carries the exact prompt and tool declarations;
	// capture it rather than rebuilding them, and keep the handler O(1) (it runs before each call).
	pi.on("context_with_system", (event) => {
		const leading = event.messages[0];
		capturedSystem = leading?.role === "system" ? leading : undefined;
	});

	pi.on("model_select", (event) => {
		// The next request replaces it; until then, rebuild from the new model's prompt and tools.
		capturedSystem = undefined;
		set({ model: modelName(event.model) });
		refreshContext();
	});
	pi.on("thinking_level_select", (event) => set({ thinking: event.level }));

	pi.on("input", (event) => {
		touch();
		if (event.text.trim()) set({ lastPrompt: clip(event.text, TEXT_LIMIT), lastError: undefined });
	});

	pi.on("agent_start", () => {
		touch();
		setPhase("working");
		setActivity(currentToolActivity());
	});

	pi.on("message_update", (event) => {
		touch();
		const message = event.message;
		if (message.role !== "assistant") return;
		partial = message;
		syncStreamedToolCalls(message);
		refreshLiveContext();
		publishUsage();
		if (runningTools.size) return;
		const stream = event.assistantMessageEvent;
		if (stream.type.startsWith("thinking")) setActivity({ kind: "thinking" });
		else if (stream.type.startsWith("text")) setActivity({ kind: "writing" });
		else if (stream.type === "toolcall_start" || stream.type === "toolcall_end") {
			// A provider-executed call is running in the server's own loop: say so while it does.
			const block = message.content[stream.contentIndex] as StreamedToolCall | undefined;
			if (block?.type === "toolCall" && block.providerExecuted === true && typeof block.name === "string") {
				setActivity({ kind: "tool", tool: block.name, detail: toolDetail(block.arguments) });
			}
		}
	});

	pi.on("tool_execution_start", (event) => {
		touch();
		if (!state) return;
		const run: ToolRun = { id: event.toolCallId, name: event.toolName, detail: toolDetail(event.args), arguments: toolArguments(event.args), startedAt: Date.now() };
		runningTools.set(run.id, run);
		// A provider-executed call may already have its row from the stream: settle that one instead of adding a second.
		const existing = state.tools.find((entry) => entry.id === run.id);
		set({ tools: existing
			? state.tools.map((entry) => (entry.id === run.id ? { ...entry, ...run, startedAt: entry.startedAt } : entry))
			: [...state.tools, run].slice(-MAX_TOOL_RUNS) });
		setActivity(currentToolActivity());
	});

	// Providers can report progress without emitting normalized text/thinking deltas.
	pi.on("provider_stream_event", () => touch());

	pi.on("tool_execution_update", (event) => {
		touch();
		const content: unknown = event.partialResult?.content;
		if (runningTools.has(event.toolCallId) && Array.isArray(content)) toolOutput.set(event.toolCallId, textOf(content));
	});

	pi.on("tool_execution_end", (event) => {
		touch();
		toolOutput.delete(event.toolCallId);
		if (!state) return;
		runningTools.delete(event.toolCallId);
		const endedAt = Date.now();
		const output = toolResult((event.result as { content?: unknown } | undefined)?.content);
		set({ tools: state.tools.map((run) => (run.id === event.toolCallId ? { ...run, endedAt, isError: event.isError, result: output } : run)) });
		setActivity(currentToolActivity());
	});

	pi.on("message_end", (event) => {
		trackRecovery();
		touch();
		partial = undefined;
		const message = event.message;
		if (message.role === "assistant") {
			recordUsage(message.usage, "direct", message.timestamp);
			const said = replyOf(message.content);
			if (said) set({ lastSaid: said });
			// After a user abort pi can persist the interrupted turn as an error; that is not a failure.
			const aborted = message.stopReason === "aborted" || ctx?.signal?.aborted === true;
			if (message.stopReason === "error" && !aborted) {
				set({ lastError: { message: clip(message.errorMessage ?? "provider error", TEXT_LIMIT), at: Date.now() } });
			} else if (!aborted) {
				set({ lastError: undefined });
			}
		} else if (message.role === "toolResult" && message.usage) {
			recordUsage(message.usage, "indirect", message.timestamp);
		} else if (message.role === "user" && state) {
			// Prompts typed in pi, sent from the dashboard or the phone, steers and follow-ups alike.
			const prompt = textOf(message.content);
			if (prompt.trim()) set({ prompts: remember(state.prompts, prompt) });
		}
		if (message.role === "assistant") {
			const { role, provider, model, usage } = message;
			if (usageTokens(usage)) logNoSession({ type: "message", message: { role, provider, model, usage } });
		} else if (message.role === "toolResult" && message.usage) {
			logNoSession({ type: "message", message: { role: message.role, usage: message.usage } });
		}
	});

	pi.on("turn_end", () => {
		touch();
		refreshContext();
	});

	pi.on("agent_end", () => {
		touch();
		setActivity({ kind: "continuing" });
	});

	pi.on("agent_settled", () => {
		touch();
		runningTools.clear();
		toolOutput.clear();
		partial = undefined;
		// The in-flight usage is now a settled message, or was dropped: either way the totals are re-published.
		publishUsage(true);
		setActivity(undefined);
		set({ lastSettledAt: Date.now() });
		setPhase("idle");
		refreshContext();
	});

	pi.on("session_before_compact", () => {
		touch();
		setPhase("working");
		setActivity({ kind: "compacting" });
	});

	pi.on("session_compact", (event) => {
		touch();
		if (event.compactionEntry.usage) recordUsage(event.compactionEntry.usage, "direct", Date.now());
		// A finished compaction supersedes an earlier error (such as a failed compaction), which would otherwise show until the next reply.
		set({ lastError: undefined });
		setActivity(currentToolActivity());
		refreshContext();
		settleWhenIdle();
		if (event.compactionEntry.usage) logNoSession({ type: "compaction", usage: event.compactionEntry.usage });
	});

	pi.on("session_tree", (event) => {
		touch();
		if (event.summaryEntry?.usage) recordUsage(event.summaryEntry.usage, "direct", Date.now());
		refreshContext();
		if (event.summaryEntry?.usage) logNoSession({ type: "branch_summary", usage: event.summaryEntry.usage });
	});

	pi.on("after_provider_response", (event) => {
		touch();
		if (event.status === 429) set({ rateLimited: { at: Date.now(), retryAfter: event.headers["retry-after"] } });
		else if (event.status < 400 && state?.rateLimited) set({ rateLimited: undefined });
	});
}
