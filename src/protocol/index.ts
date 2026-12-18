// Wire protocol between the in-process pi bridge extension and the pi-dash
// dashboard: LF-delimited JSON over a per-process endpoint: a unix socket, or a named pipe on Windows.
import { cacheDir as platformCacheDir, endpointPath, pidFromEndpoint, runtimeDir } from "../platform/index.ts";

export const PROTOCOL_VERSION = 11;

/** Where the endpoints live: a directory of `<pid>.sock` files, or the named-pipe namespace. */
export function socketDir(env: NodeJS.ProcessEnv = process.env): string {
	return runtimeDir(env);
}

/** pi-dash's cache directory (`~/.cache/pi-dash`, `%LOCALAPPDATA%\pi-dash\cache`). */
export function cacheDir(env: NodeJS.ProcessEnv = process.env): string {
	return platformCacheDir(env);
}

export function socketPath(pid: number, dir: string = socketDir()): string {
	return endpointPath(pid, dir);
}

export function pidFromSocketName(name: string): number | undefined {
	return pidFromEndpoint(name);
}

export interface UsageTotals {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	/** input + output + cacheRead + cacheWrite, matching pi's /session total. */
	tokens: number;
	/** API-equivalent dollars as computed by pi. */
	cost: number;
}

/** Usage shape persisted by pi on assistant/toolResult messages and summaries. */
export interface PiUsage {
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
	cost?: { total?: number };
	/** The provider's own total for the request; a billing figure when the provider runs its own loop. */
	totalTokens?: number;
	/**
	 * Tokens the request had in context, when the provider reports that figure for the request
	 * itself. A provider that runs its own loop (an ACP server) sums several internal calls into
	 * the other fields, so only this may be read as the context's size; `null` means it reports none.
	 */
	contextTokens?: number | null;
}

export function emptyUsage(): UsageTotals {
	return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tokens: 0, cost: 0 };
}

export function addUsage(totals: UsageTotals, usage: PiUsage): void {
	const input = usage.input ?? 0;
	const output = usage.output ?? 0;
	const cacheRead = usage.cacheRead ?? 0;
	const cacheWrite = usage.cacheWrite ?? 0;
	totals.input += input;
	totals.output += output;
	totals.cacheRead += cacheRead;
	totals.cacheWrite += cacheWrite;
	totals.tokens += input + output + cacheRead + cacheWrite;
	totals.cost += usage.cost?.total ?? 0;
}

export function usageTokens(usage: PiUsage): number {
	return (usage.input ?? 0) + (usage.output ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
}

/**
 * The context size a persisted usage block measures. A provider that runs its own loop reports the
 * request's own occupancy in `contextTokens`; its other fields then sum every internal call, so they
 * are only a fallback for providers that report no occupancy. A `null` occupancy means the provider
 * reports none: zero, so the caller treats the block as no measurement rather than a billing total.
 */
export function contextTokensOf(usage: PiUsage | undefined): number {
	if (!usage) return 0;
	if (usage.contextTokens !== undefined) return usage.contextTokens ?? 0;
	return usage.totalTokens ?? usageTokens(usage);
}

export interface UsageMinute {
	/** Epoch minute (ms / 60000, floored). */
	minute: number;
	tokens: number;
	cost: number;
}

/** `summarizing`: the branch a tree navigation leaves is being summarized. */
export type ActivityKind = "model" | "thinking" | "writing" | "tool" | "compacting" | "summarizing" | "continuing";

export interface Activity {
	kind: ActivityKind;
	/** Tool name when kind is "tool". */
	tool?: string;
	/** Short argument summary when kind is "tool". */
	detail?: string;
	since: number;
}

export interface PlanStep {
	title: string;
	status: string;
	/** Dotted roadmap path such as "2.1.3". */
	path?: string;
}

export interface RoadmapEntry extends PlanStep {
	kind: "item" | "roadmap";
	path: string;
	/** Latest three notes, each bounded to 200 characters by the publisher. */
	notes: string[];
}

/** Display-only nested detail, bounded by the publisher to 500 entries / 64 KiB. */
export interface RoadmapViewer {
	id: string;
	updatedAt: string;
	outcomes: { complete: number; total: number; blocked: number };
	entries: RoadmapEntry[];
	totalEntries: number;
}

/** Where the session stands against its plan. Absent from publishers that do not track it. */
export interface PlanFocus {
	/** Why the session looks off its plan, in one line; null while it is on it. */
	drift: string | null;
}

/** Published by the GatPi-Harness roadmap extension on the `roadmap:changed` event. */
export interface PlanSnapshot {
	title: string;
	lifecycle: string;
	complete: number;
	total: number;
	blocked: number;
	milestones: PlanStep[];
	activePath: PlanStep[];
	focus?: PlanFocus;
	/** Absent when the roadmap publisher does not supply nested detail. */
	viewer?: RoadmapViewer;
}

export const ROADMAP_CHANGED_EVENT = "roadmap:changed";

/** Version of the read-only swarm projection the Harness publisher emits. */
export const SWARM_SNAPSHOT_VERSION = 1;

/** Capabilities the owning Harness session reports for its swarm service. */
export interface SwarmServiceDescriptor {
	schemaVersion: number;
	service: "swarm";
	enabled: boolean;
	autoRouter: "off" | string;
	capabilities: Record<string, boolean | string>;
	note?: string;
}

export interface SwarmCounts {
	members: number;
	tasks: number;
	attempts: number;
	artifacts: number;
	verifications: number;
	posts: number;
	activeAttempts: number;
}

export interface SwarmOwnership {
	present: boolean;
	live: boolean;
	epoch: number | null;
	reason: string | null;
}

/** A declared artifact a settlement reported as never registered or never verified. */
export interface SwarmUnverifiedView {
	taskId: string;
	reason: string;
}

/**
 * An editing run's integrated candidate. Once it is verified, the run applies it to the parent tree
 * and tests it there (`mutationApply: "after-verification"`), keeping it only if the tests pass.
 */
export interface SwarmCandidateView {
	digest: string;
	changedPathCount: number;
	/** An independent member verified this exact candidate. */
	verified: boolean;
	/** A later correction superseded it; a fresh candidate and verification are required. */
	invalidated: boolean;
}

/** Bounded summary of one durable swarm run. */
export interface SwarmRunSummary {
	runId: string;
	seq: number;
	digest?: string | null;
	state: string;
	task: string;
	title: string;
	terminal: boolean;
	terminalReason: string | null;
	/** Why a blocked run stopped admitting work; null unless the run is blocked. */
	blockedReason?: string | null;
	/** Which declared artifacts the settlement could not verify; empty when it could. */
	unverified?: SwarmUnverifiedView[];
	/** `isolated` runs edit in isolated workspaces; the parent keeps their change only once the verified candidate passed its tests there. */
	mutation: "isolated" | "read-only";
	/** An editing run's candidate: null until built, absent when the publisher does not report it. */
	candidate?: SwarmCandidateView | null;
	/** Whether the candidate was applied to the parent tree and passed its tests there; absent when the publisher does not report it. */
	applied?: boolean;
	createdAt: string;
	settledAt?: string | null;
	/** Publisher time of this summary; a stale run keeps its last known values. */
	updatedAt: string;
	counts: SwarmCounts;
	ownership: SwarmOwnership;
}

export interface SwarmMemberView {
	memberId: string;
	handle: string;
	roleId: string;
	status: string;
	statusReason?: string | null;
	attemptCount: number;
	lastDisposition?: string | null;
	currentAttemptId?: string | null;
}

export interface SwarmTaskView {
	taskId: string;
	revision: number;
	ownerHandle: string;
	status: string;
	scope: string;
	dependencies: string[];
	expectedArtifacts: string[];
	artifactId?: string | null;
	verificationOutcome?: string | null;
}

export interface SwarmAttemptView {
	attemptId: string;
	memberHandle: string;
	taskId?: string | null;
	status: string;
	resultStatus?: string | null;
	disposition?: string | null;
	subagentId?: string | null;
	/** Prerequisite evidence packets the runtime handed this attempt; absent when the publisher does not report it. */
	inputArtifactIds?: string[];
	startedAt?: string | null;
	settledAt?: string | null;
}

export interface SwarmArtifactView {
	artifactId: string;
	taskId?: string | null;
	type: string;
	revision: number;
	digest: string;
	validation: string;
}

export interface SwarmVerificationView {
	verificationId: string;
	artifactId?: string | null;
	taskId?: string | null;
	outcome: string;
	invalidated: boolean;
}

export interface SwarmAlertView {
	code: string;
	seq: number;
	reason: string;
	memberHandle?: string | null;
}

/** Board metadata only: bodies are withheld from the Fleet projection in this release. */
export interface SwarmPostView {
	postId: string;
	seq: number;
	authorHandle: string;
	recipientHandles: string[];
	kind: string;
	taskId?: string | null;
	bodyChars: number;
	bodyOmitted: true;
}

/** One run as the owning Harness session publishes it: bounded, read-only and body-free. */
export interface SwarmRunView extends SwarmRunSummary {
	members: SwarmMemberView[];
	tasks: SwarmTaskView[];
	attempts: SwarmAttemptView[];
	artifacts: SwarmArtifactView[];
	verifications: SwarmVerificationView[];
	alerts: SwarmAlertView[];
	posts: SwarmPostView[];
	postsHasMore: boolean;
}

/** Published on `swarm:changed`: the latest bounded projection of recent runs. */
export interface SwarmSnapshot {
	schemaVersion: number;
	updatedAt: string;
	service?: SwarmServiceDescriptor;
	runs: SwarmRunView[];
}

/** Published on `swarm:service` before any run exists. */
export const SWARM_SERVICE_EVENT = "swarm:service";
export const SWARM_CHANGED_EVENT = "swarm:changed";
/** A missing publisher is unsupported, never an empty successful swarm. */
export const SWARM_UNSUPPORTED = "unsupported";

/** Version of the typed operator-control channel carried by the owning Harness bridge. */
export const SWARM_CONTROL_VERSION = 1;
/** The bridge asks the owning Harness's swarm publisher to apply one confirmed command. */
export const SWARM_CONTROL_EVENT = "swarm:control";
export type SwarmControlOperation = "pause" | "resume" | "cancel" | "message";
/** A typed, confirmed command aimed at one exact run revision. */
export interface SwarmControlCommand {
	kind: "swarm";
	/** Stable across reconnects; reused with different content is refused. */
	commandId: string;
	operation: SwarmControlOperation;
	runId: string;
	/** The run sequence the operator reviewed; a changed run must be inspected again. */
	expectedSeq: number;
	expectedState?: string;
	/** Exactly the run id for pause, resume and cancel. */
	confirmation?: string;
	/** A member handle for message. */
	recipient?: string;
	/** Bounded operator text for message; never projected to Fleet. */
	text?: string;
}
/** What the owning Harness accepted, bound to the command id and run revision. */
export interface SwarmCommandReceipt {
	schemaVersion: number;
	commandId: string;
	operation: SwarmControlOperation;
	runId: string;
	accepted: true;
	state: string | null;
	seq: number | null;
	digest?: string | null;
	ownerEpoch?: number | null;
	at: string;
	postId?: string | null;
	postSeq?: number | null;
	deduped?: boolean;
}

/**
 * Emitted with `{ text }` immediately before the bridge submits a prompt the operator sent from pi-dash. Pi tags every
 * prompt an extension submits alike; this is what tells the operator's from the ones other extensions write.
 */
export const OPERATOR_PROMPT_EVENT = "operator-prompt:submitted";

/** Published by the GatPi-Harness prompt-suggestions extension: the suggested next prompt, or null. */
export const PROMPT_SUGGESTION_CHANGED_EVENT = "prompt-suggestion:changed";
/** Request the publisher's retry, shaped by an optional direction; respond(null) accepts, respond(error) rejects synchronously. */
export const PROMPT_SUGGESTION_REQUEST_EVENT = "prompt-suggestion:request";
/**
 * Read the publisher's suggestion model, or save `set` ("provider/modelId") machine-wide first; `respond` is called
 * synchronously with the model in effect afterwards (null when none is configured), or with why it was refused.
 */
export const PROMPT_SUGGESTION_MODEL_EVENT = "prompt-suggestion:model";
export type PromptSuggestionModelReply = { ok: true; model: string | null } | { ok: false; error: string };

/** The model a session's prompt suggestions use: "provider/modelId", or null when none is configured. */
export interface SuggestionModel {
	model: string | null;
}

export interface ToolRun {
	id: string;
	name: string;
	/** One-line argument summary for the activity lane. */
	detail: string;
	/** The call's arguments as JSON, bounded by the bridge; absent from older bridges. */
	arguments?: string;
	/** Text the tool returned, bounded by the bridge; absent while it runs and from older bridges. */
	result?: string;
	startedAt: number;
	endedAt?: number;
	isError?: boolean;
}

/** Characters of a tool run's arguments and of its result that a session publishes; a longer text ends in "…". */
export const TOOL_TEXT_LIMIT = 4000;

/** A slash command the session can run from a prompt; the name has no leading slash. */
export interface SlashCommand {
	name: string;
	description?: string;
	argumentHint?: string;
	/** "builtin" is a Pi built-in that pi-dash can execute remotely; the others come from Pi's resources. */
	source: "extension" | "prompt" | "skill" | "builtin";
}

/** How many slash commands a session publishes, most useful first. */
export const MAX_SLASH_COMMANDS = 1000;

/** Characters in a published command description or argument hint. */
export const SLASH_COMMAND_TEXT_LIMIT = 200;

export type Phase = "working" | "idle";

/** What a session is doing, for the activity lane: waiting means idle after a run (the user is up). */
export type TimelineState = "working" | "waiting" | "idle";

/** A change of state; it holds until the next entry. */
export interface TimelineEntry {
	at: number;
	state: TimelineState;
}

/** How far back the timeline reaches. */
export const TIMELINE_MS = 3_600_000;

/** A side question to the session's model about the session; it is not added to the session. */
export interface AskRun {
	id: number;
	question: string;
	askedAt: number;
	status: "answering" | "answered" | "failed";
	/** Markdown; grows while answering. */
	answer: string;
	error?: string;
	usage?: UsageTotals;
}

/** How many asks a session keeps. */
export const MAX_ASKS = 10;

/** A decision on a pending approval; `timeout` means the requester stopped waiting for one. */
export type ApprovalDecision = "accept" | "deny" | "timeout";

/** A decision a session's extension waits on: published to the dashboard and phone until answered or expired. */
export interface PendingApproval {
	id: string;
	/** Short question, e.g. "Policy approval required". */
	title: string;
	/** What the requester wants to do, control-stripped and bounded by the requester. */
	detail?: string;
	since: number;
	/** When the requester stops waiting for a remote answer. */
	expiresAt: number;
}

/** How many approvals a session publishes at once. */
export const MAX_APPROVALS = 8;

/**
 * Published by an extension that needs a human decision. The bridge publishes the request as a pending
 * approval and calls `respond` once with the answer, or with "timeout" when the request expires. A bridge
 * that can deliver the request sets `handled` before returning; otherwise the requester asks locally.
 */
export const APPROVAL_REQUEST_EVENT = "approval:request";
export interface ApprovalRequestData {
	request: { id: string; title: string; detail?: string; timeoutMs: number };
	respond: (decision: ApprovalDecision) => void;
	/** Set by the bridge when it took the request; false/absent means the requester must ask locally. */
	handled?: boolean;
}

/** Published by a requester that resolved its approval another way (e.g. at the desktop); the bridge drops it. */
export const APPROVAL_SETTLE_EVENT = "approval:settle";
export interface ApprovalSettleData {
	id: string;
}

/** A multiple-choice question a session's extension waits on (an ACP server's, for one): published until it is answered or withdrawn. */
export interface PendingQuestion {
	id: string;
	/** Markdown, bounded by the bridge. */
	text: string;
	/** The choices, in order; an answer names one by its index. */
	options: string[];
	since: number;
}

/** How many questions a session publishes at once; an extension may ask several together. */
export const MAX_QUESTIONS = 8;
/** How many options a published question has at most. */
export const MAX_QUESTION_OPTIONS = 20;

/**
 * Published by an extension that asks the person a multiple-choice question while its own dialog is open.
 * The bridge publishes it as a pending question and calls `respond` once with the index of the option
 * chosen, or with undefined when the person would rather answer in their next message. `respond` throws
 * for an answer the question does not offer. A bridge that took the request sets `handled` before
 * returning; the requester withdraws it with QUESTION_SETTLE_EVENT once it stops waiting.
 */
export const QUESTION_REQUEST_EVENT = "question:request";
export interface QuestionRequestData {
	request: { id: string; text: string; options: string[] };
	respond: (answer: number | undefined) => void;
	handled?: boolean;
}

/** Published by a requester that no longer waits for its question (answered at the desktop, or its turn ended); the bridge drops it. */
export const QUESTION_SETTLE_EVENT = "question:settle";
export interface QuestionSettleData {
	id: string;
}

/**
 * A change to the store of a project's memories, made for one entry as it was read: an entry (in the form
 * GatPi-Harness saves it) to keep under its id, where `replaces` is the `updatedAt` of the entry it takes the place
 * of, or null when there must be none; or the id of an entry to remove, with the `updatedAt` it had.
 */
export type MemoryStoreChange = { kind: "put"; entry: Record<string, unknown>; replaces: number | null } | { kind: "remove"; id: string; updatedAt: number };

/**
 * Published at session start by the extension that holds the project's memories in the session's process (GatPi-Harness's
 * reasoning runtime). Every session of a project saves to one store and merges what the others saved. `apply` makes a
 * change in that store and in the session's copy as one step, under the store's lock, and throws without changing
 * anything when the entry is no longer what the change was made for. A change the store already has only brings the
 * session's copy up to date, so the same change can be sent to every session of the project.
 */
export const MEMORY_SERVICE_EVENT = "cognitive-memory:service";
export interface MemoryService {
	apply(change: MemoryStoreChange): unknown;
}

/** How many earlier prompts a session offers to recall, as many as pi's editor history. */
export const MAX_PROMPTS = 100;

/** Characters in the direction that shapes a requested next-prompt suggestion. */
export const MAX_SUGGESTION_DIRECTION = 2000;

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

/** How pi's /tree narrows the entries it lists; `default` leaves out bookkeeping such as model changes and labels. */
export const TREE_FILTERS = ["default", "no-tools", "user-only", "labeled-only", "all"] as const;
export type TreeFilter = (typeof TREE_FILTERS)[number];

/**
 * What a listed entry is. Going to a `user` or `message` entry (an extension's injected message) puts the
 * session before it, to send it again; going to any other puts the session after it. `other` is bookkeeping:
 * model and thinking changes, labels, titles and extension data.
 */
export const TREE_ROW_KINDS = ["user", "assistant", "tool", "bash", "message", "compaction", "summary", "other"] as const;
export type TreeRowKind = (typeof TREE_ROW_KINDS)[number];

export interface TreeRow {
	id: string;
	/** The nearest listed entry above it; null for a root. */
	parent: string | null;
	kind: TreeRowKind;
	/** One line, at most TREE_TEXT_LIMIT characters. */
	text: string;
	label?: string;
	/** On the path from the root to the session's position. */
	active?: boolean;
}

/** A session's entries as pi's /tree lists them: each branch after its parent, the session's own branch first. */
export interface SessionTree {
	/** The entry the next prompt continues from; null before the first. It need not be listed. */
	leafId: string | null;
	/** How many entries the filter lists; `rows` has the newest TREE_ROWS_MAX of them. */
	matched: number;
	rows: TreeRow[];
}

/** An entry's text: a message's, a tool's output, a command, a summary. `clipped` when it is longer than TREE_ENTRY_TEXT_LIMIT. */
export interface TreeEntryText {
	text: string;
	clipped: boolean;
}

export const TREE_ROWS_MAX = 1000;
export const TREE_TEXT_LIMIT = 200;
/** As long as a prompt a phone can send, so a prompt it reads back can be sent again. */
export const TREE_ENTRY_TEXT_LIMIT = 32_000;
export const TREE_LABEL_LIMIT = 100;
/** Characters in the instructions for summarizing the branch a navigation leaves. */
export const TREE_INSTRUCTIONS_LIMIT = 2000;

export interface SessionIdentity {
	pid: number;
	sessionId: string;
	/** New random identity on every bridge start, including reload and session switch. */
	instanceId: string;
}

/** Estimated composition of a session's model context. Every part is an estimate. */
export interface ContextParts {
	system: number;
	tools: number;
	injected: number;
	user: number;
	assistant: number;
	toolResults: number;
	summary: number;
}

/**
 * Second-level estimates of a session's context, from the same estimator as the parts: names and
 * counts only, never prompt, reply or tool output text. Each list sums to its category.
 */
export interface ContextDetail {
	/** Tool results by tool, largest first: at most CONTEXT_DETAIL_TOOLS names, then the rest as "other". */
	toolResults: { tool: string; tokens: number; count: number }[];
	/** Declared tools by the size of their schema, largest first, bounded like `toolResults`. */
	toolSchemas: { tool: string; tokens: number }[];
	/** How many tools the session declares. */
	activeTools: number;
	assistant: { text: number; thinking: number; toolCalls: number };
	/** Injected context by the custom type of the extension that injected it: at most CONTEXT_DETAIL_SOURCES, then "other". */
	injected: { source: string; tokens: number; count: number }[];
	/** The largest single items, largest first, at most CONTEXT_DETAIL_LARGEST. `turnsAgo` counts user turns since. */
	largest: { part: keyof ContextParts; tool?: string; tokens: number; turnsAgo: number }[];
	/** Tokens of the conversation in the latest 5 turns, in turns 6 to 20, and in older ones. */
	recency: { recent: number; middle: number; older: number };
}

export const CONTEXT_DETAIL_TOOLS = 8;
export const CONTEXT_DETAIL_SOURCES = 6;
export const CONTEXT_DETAIL_LARGEST = 5;
/** The name of the row that sums what a bounded list of `ContextDetail` leaves out. */
export const CONTEXT_DETAIL_OTHER = "other";

/**
 * The breakdown of `SessionState.context`. `tokens`, `window` and `percent` stay pi's measurement;
 * the parts come from pi's chars/4 estimator, so `unattributed` is a real residual, not noise to hide.
 */
export interface ContextBreakdown {
	parts: ContextParts;
	/** `tokens − Σ parts` when `tokens` is known; null while the total is unknown (after compaction). */
	unattributed: number | null;
	/** Whether the total came from pi or is only the projection estimate. */
	totalBasis: "measured" | "estimate";
	/** Image tokens, already counted inside their owning category; informational only. */
	imageTokens: number;
	counts: { user: number; assistant: number; toolResults: number; injected: number; imageBlocks: number };
	/** `window − reserveTokens`; null when compaction is disabled or the window is unknown. */
	compactAt: number | null;
	/** Context tokens of the latest requests, oldest first, at most 32. */
	history: number[];
	/** Absent from older bridges. */
	detail?: ContextDetail;
	/**
	 * True when the provider ran the request inside its own loop (an ACP server, for example): its own
	 * prompt and tool schemas fill the context, so Pi's `system` and `tools` are not part of it and stay
	 * in `unattributed`. Absent from older bridges, where the two parts are always Pi's.
	 */
	providerOwned?: boolean;
	at: number;
}

export interface SessionState extends SessionIdentity {
	/** GNU screen session (`$STY`) and window hosting this pi, when inside screen. */
	sty?: string;
	window?: string;
	cwd: string;
	sessionFile?: string;
	name?: string;
	/** "provider/modelId". */
	model?: string;
	thinking?: string;
	phase: Phase;
	phaseSince: number;
	/** When the agent last settled in this process; absent until the first run completes. */
	lastSettledAt?: number;
	activity?: Activity;
	/** Coarse heartbeat (≤ every 10 s) of the latest pi event, used to detect stalls. */
	lastEventAt: number;
	lastPrompt?: string;
	/**
	 * The session's prompts to recall, oldest first. Like pi's editor history, each appears once, where it
	 * was last sent: the newest MAX_PROMPTS that fit in a size budget, whole.
	 */
	prompts: string[];
	/** Full text (Markdown, bounded) of the latest assistant reply: a message with text and no tool calls. */
	lastSaid?: string;
	/** Suggested next prompt; absent while the agent works or without the prompt-suggestions extension. */
	suggestion?: string;
	/** The session's harness published its memory service: the session merges into the project's memories instead of writing over them, and takes changes to them. */
	memoryWriter?: boolean;
	lastError?: { message: string; at: number };
	rateLimited?: { at: number; retryAfter?: string };
	context?: { tokens: number | null; window: number; percent: number | null; breakdown?: ContextBreakdown };
	usage: { direct: UsageTotals; indirect: UsageTotals };
	/** Per-minute usage (direct + indirect) for the last two hours. */
	usageMinutes: UsageMinute[];
	plan?: PlanSnapshot;
	/** The owning Harness session's read-only swarm projection; absent without a swarm publisher. */
	swarm?: SwarmSnapshot;
	/** Most recent tool runs, oldest first. */
	tools: ToolRun[];
	/** State changes over the last TIMELINE_MS, oldest first, starting no earlier than the pi process. */
	timeline: TimelineEntry[];
	/** Models the session can switch to ("provider/modelId"): its scoped models, else all with configured auth. */
	models: string[];
	/**
	 * Every model with configured auth ("provider/modelId") when `models` is limited to the session's
	 * scoped models, so a viewer can offer the rest. Absent when the session already offers every model.
	 */
	allModels?: string[];
	/** Slash commands a prompt can run: Pi's extension commands, prompt templates and skills, plus supported built-ins. */
	slashCommands: SlashCommand[];
	/** Side questions asked since the session started in this process, the last MAX_ASKS, oldest first. */
	asks: AskRun[];
	/** Approvals the session is waiting on, oldest first; absent when none are pending. */
	approvals?: PendingApproval[];
	/** Questions the session is waiting on the person to answer, oldest first; absent when none are pending. */
	questions?: PendingQuestion[];
}

/** Top-level field replacement; `null` clears a field. */
export type SessionPatch = { [K in keyof SessionState]?: SessionState[K] | null };

export type BridgeMessage =
	/** `instanceId` names the bridge instance: a reload replaces it, and the hub reconnects to the new one. */
	| { type: "hello"; version: number; instanceId: string }
	| { type: "snapshot"; state: SessionState }
	| { type: "patch"; changes: SessionPatch }
	| { type: "ack"; id: number; ok: boolean; error?: string; receipt?: SwarmCommandReceipt }
	/** The answer to a query, or why there is none. */
	| { type: "result"; id: number; ok: true; value: unknown }
	| { type: "result"; id: number; ok: false; error: string }
	| { type: "bye"; reason: string };

export type DeliverAs = "steer" | "followUp";

export type Command =
	| { kind: "prompt"; text: string; deliverAs?: DeliverAs }
	| { kind: "abort" }
	| { kind: "shutdown" }
	| { kind: "reload" }
	/** Starts a fresh conversation in the same project, like pi's /new or /clear. Only while idle. */
	| { kind: "new" }
	| { kind: "suggest"; direction?: string }
	/** Saves the model the session's prompt suggestions use, for every session on its host, like /prompt-suggestions-model. */
	| { kind: "suggestionModel"; provider: string; id: string }
	| { kind: "rename"; name: string }
	/** Only while idle. */
	| { kind: "compact" }
	| { kind: "model"; provider: string; id: string }
	| { kind: "thinking"; level: ThinkingLevel }
	/** Acknowledged once the answer starts; one ask at a time. */
	| { kind: "ask"; question: string }
	/** Answers one pending approval by its id; unknown or expired ids are refused. */
	| { kind: "approval"; id: string; decision: "accept" | "deny" }
	/** Answers one pending question by its id with the index of an option; null answers it in the next message instead. */
	| { kind: "question"; id: string; option: number | null }
	/** Changes the project's memories through the session's memory service. Refused without one (`memoryWriter`). */
	| { kind: "memory"; change: MemoryStoreChange }
	/**
	 * Moves the session to an entry of its tree, like choosing it in pi's /tree; `summarize` first summarizes the branch
	 * it leaves with the session's model, following `instructions` when given. Only while idle. Acknowledged when the
	 * move starts: a move that fails afterwards is the session's `lastError`.
	 */
	| { kind: "tree"; entryId: string; summarize: boolean; instructions?: string }
	/** Labels an entry of the session's tree; an empty label removes the one it has. */
	| { kind: "label"; entryId: string; label: string }
	/** Operator control of a swarm run through its owning Harness; confirmation and receipts are typed. */
	| SwarmControlCommand;

export type ClientMessage = { type: "command"; id: number; target: SessionIdentity; command: Command };

/** A question a session answers, from what it holds in memory or by asking its prompt-suggestions publisher; it changes nothing. */
export type Query = { kind: "tree"; filter: TreeFilter } | { kind: "entry"; id: string } | { kind: "suggestionModel" };
export interface QueryResults {
	tree: SessionTree;
	entry: TreeEntryText;
	suggestionModel: SuggestionModel;
}
export type QueryOf<K extends Query["kind"]> = Extract<Query, { kind: K }>;

export type QueryMessage = { type: "query"; id: number; target: SessionIdentity; query: Query };

export function sameSession(a: SessionIdentity, b: SessionIdentity): boolean {
	return a.pid === b.pid && a.sessionId === b.sessionId && a.instanceId === b.instanceId;
}

export function encodeMessage(message: BridgeMessage | ClientMessage | QueryMessage): string {
	return `${JSON.stringify(message)}\n`;
}

const MAX_LINE_CHARS = 8 * 1024 * 1024;

/** Splits a UTF-8 text stream on LF only (never on Unicode line separators) and parses JSON lines. */
export class LineDecoder {
	private buffer = "";

	push(chunk: string): unknown[] {
		this.buffer += chunk;
		const messages: unknown[] = [];
		let newline = this.buffer.indexOf("\n");
		while (newline !== -1) {
			const line = this.buffer.slice(0, newline);
			this.buffer = this.buffer.slice(newline + 1);
			if (line.trim()) messages.push(JSON.parse(line));
			newline = this.buffer.indexOf("\n");
		}
		if (this.buffer.length > MAX_LINE_CHARS) throw new Error("protocol line exceeds limit");
		return messages;
	}
}

/** The patch that turns `previous` into `next` under applyPatch: fields whose value is no longer the same object. */
export function diffState(previous: SessionState, next: SessionState): SessionPatch {
	const before = previous as unknown as Record<string, unknown>;
	const after = next as unknown as Record<string, unknown>;
	const changes: Record<string, unknown> = {};
	for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
		if (after[key] === undefined) {
			if (before[key] !== undefined) changes[key] = null;
		} else if (after[key] !== before[key]) changes[key] = after[key];
	}
	return changes as SessionPatch;
}

export function applyPatch(state: SessionState, changes: SessionPatch): SessionState {
	const next: Record<string, unknown> = { ...state };
	for (const [key, value] of Object.entries(changes)) {
		if (value === null) delete next[key];
		else next[key] = value;
	}
	return next as unknown as SessionState;
}
