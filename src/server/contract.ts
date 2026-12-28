// Authoritative API v1 input schemas. Exportable JSON Schema; shared fixtures test Android decoding.
import Type, { type Static } from "typebox";
import Schema from "typebox/schema";
import { MEMORY_TYPES } from "../manager/memory/entries.ts";
import { MEMORY_CONTENT_LIMIT, MEMORY_SORTS, MEMORY_TITLE_LIMIT, MEMORY_WORD_LIMIT, MEMORY_WORDS_MAX } from "../manager/memory/query.ts";
import { RECALL_SCOPES } from "../manager/memory/recall.ts";
import { MAX_QUESTION_OPTIONS, MAX_SUGGESTION_DIRECTION, THINKING_LEVELS, TREE_INSTRUCTIONS_LIMIT, TREE_LABEL_LIMIT } from "../protocol/index.ts";

export const API_VERSION = 1;
export const MAX_BODY = 128 * 1024;
export const MAX_FRAME = 1024 * 1024;
/** Characters in a prompt command. */
export const MAX_PROMPT = 32_000;
/** Characters in the text a memories request finds, or recalls for. */
export const MAX_MEMORY_TEXT = 4000;
/** Memories in one response: with their text, well under what the phone accepts. */
export const MEMORIES_PAGE_MAX = 50;
const text = (max: number) => Type.String({ minLength: 1, maxLength: max, pattern: "\\S" });
const object = <P extends Type.TProperties>(properties: P) => Type.Object(properties, { additionalProperties: false });
export const Reference = Type.String({ pattern: "^[a-f0-9]{32}$" });
export const RequestId = Type.String({ pattern: "^[a-f0-9-]{36}$" });
/** An entry of a session's tree, by the id the tree lists it with: pi's own, so not a reference the gateway made. */
export const ENTRY_ID = "[A-Za-z0-9_-]{1,64}";
export const EntryId = Type.String({ pattern: `^${ENTRY_ID}$` });
export const CommandSchema = Type.Union([
	object({ kind: Type.Literal("prompt"), text: text(MAX_PROMPT), deliverAs: Type.Optional(Type.Union([Type.Literal("steer"), Type.Literal("followUp")])) }),
	object({ kind: Type.Literal("ask"), question: text(4000) }),
	object({ kind: Type.Literal("rename"), name: text(120) }),
	object({ kind: Type.Literal("model"), provider: text(200), id: text(300) }),
	object({ kind: Type.Literal("thinking"), level: Type.Union(THINKING_LEVELS.map((level) => Type.Literal(level))) }),
	object({ kind: Type.Literal("abort") }), object({ kind: Type.Literal("shutdown") }), object({ kind: Type.Literal("compact") }),
	object({ kind: Type.Literal("reload") }), object({ kind: Type.Literal("new") }),
	object({ kind: Type.Literal("suggest"), direction: Type.Optional(text(MAX_SUGGESTION_DIRECTION)) }),
	// Saved for every session on the session's host.
	object({ kind: Type.Literal("suggestionModel"), provider: text(200), id: text(300) }),
	// Answers one pending approval by the id the bridge published.
	object({ kind: Type.Literal("approval"), id: text(80), decision: Type.Union([Type.Literal("accept"), Type.Literal("deny")]) }),
	// Answers one pending question by the id the bridge published with an option's index; null answers it in the next message instead.
	object({ kind: Type.Literal("question"), id: text(80), option: Type.Union([Type.Integer({ minimum: 0, maximum: MAX_QUESTION_OPTIONS - 1 }), Type.Null()]) }),
	// Moves the session to an entry of its tree; the branch it leaves is summarized first when asked.
	object({ kind: Type.Literal("tree"), entryId: EntryId, summarize: Type.Boolean(), instructions: Type.Optional(text(TREE_INSTRUCTIONS_LIMIT)) }),
	// An empty label removes the entry's label.
	object({ kind: Type.Literal("label"), entryId: EntryId, label: Type.String({ maxLength: TREE_LABEL_LIMIT }) }),
	// Operator control of one exact swarm run through its owning Harness. Pause, resume and cancel name the run again.
	object({ kind: Type.Literal("swarm"), commandId: RequestId, operation: Type.Union([Type.Literal("pause"), Type.Literal("resume"), Type.Literal("cancel")]), runId: text(120), expectedSeq: Type.Integer({ minimum: 0 }), expectedState: Type.Optional(text(80)), confirmation: text(120) }),
	object({ kind: Type.Literal("swarm"), commandId: RequestId, operation: Type.Literal("message"), runId: text(120), expectedSeq: Type.Integer({ minimum: 0 }), expectedState: Type.Optional(text(80)), confirmation: Type.Optional(text(120)), recipient: text(80), text: text(4000) }),
	// The managers act on these, not the bridge.
	object({ kind: Type.Literal("resume") }), object({ kind: Type.Literal("restart") }), object({ kind: Type.Literal("dismiss") }),
]);
export const CommandRequestSchema = object({ requestId: RequestId, epoch: RequestId, revision: Reference, command: CommandSchema });
/** A directory of a host as a client names it: absolute, or under the host's home (`~`). `host` is a remote host's name, or null for the gateway's machine. */
const Directory = { host: Type.Union([text(255), Type.Null()]), path: text(4096) };
/** Which folders a directory of a host has, to choose where a new project starts. It reads, so it carries no request id or epoch. */
export const DirectoriesRequestSchema = object(Directory);
export type DirectoriesRequest = Static<typeof DirectoriesRequestSchema>;
export const directoriesRequest = Schema.Compile(DirectoriesRequestSchema);
// Only fresh launches can carry an explicit decision about the folder shown on the phone.
const FreshLaunch = { requestId: RequestId, epoch: RequestId, trustFolder: Type.Optional(Type.Literal(true)) };
export const LaunchRequestSchema = Type.Union([
	object({ requestId: RequestId, epoch: RequestId, projectId: Reference, sessionRef: Reference }),
	object({ ...FreshLaunch, projectId: Reference }),
	// A new project: a directory pi need not have run in, or with `folder` a new one made in it.
	object({ ...FreshLaunch, directory: object({ ...Directory, folder: Type.Optional(text(255)) }) }),
]);
export const GitRequestSchema = object({ requestId: RequestId, epoch: RequestId, revision: Reference, action: Type.Union([
	object({ kind: Type.Literal("pull") }), object({ kind: Type.Literal("push") }),
	object({ kind: Type.Literal("switch"), branch: text(300) }),
]) });
export type GitRequest = Static<typeof GitRequestSchema>;
export const gitRequest = Schema.Compile(GitRequestSchema);
/** A question about a project's memories: what a text and filters find, a page at a time, or what a pi session would recall for a prompt. It reads, so it carries no request id or epoch. */
export const MemoriesRequestSchema = Type.Union([
	object({
		mode: Type.Literal("find"), text: Type.String({ maxLength: MAX_MEMORY_TEXT }),
		filters: object({ type: Type.Optional(text(200)), verification: Type.Optional(text(200)), source: Type.Optional(text(200)), tag: Type.Optional(text(200)) }),
		sort: Type.Enum(MEMORY_SORTS), offset: Type.Integer({ minimum: 0, maximum: 1_000_000 }), limit: Type.Integer({ minimum: 1, maximum: MEMORIES_PAGE_MAX }),
	}),
	object({ mode: Type.Literal("recall"), text: text(MAX_MEMORY_TEXT), scope: Type.Enum(RECALL_SCOPES) }),
]);
export type MemoriesRequest = Static<typeof MemoriesRequestSchema>;
export const memoriesRequest = Schema.Compile(MemoriesRequestSchema);
/** What a person writes of a memory; the host cleans it and checks it against the project's store. */
const MemoryDraftSchema = object({
	type: Type.Enum(MEMORY_TYPES), title: text(MEMORY_TITLE_LIMIT), content: text(MEMORY_CONTENT_LIMIT), tags: Type.Array(text(MEMORY_WORD_LIMIT), { maxItems: MEMORY_WORDS_MAX }),
	verification: text(MEMORY_WORD_LIMIT), confidence: Type.Number({ minimum: 0, maximum: 1 }),
});
/** A memory added, rewritten or removed. `updatedAt` is the memory's as the client read it: one that changed since is not written over. */
export const MemoryChangeRequestSchema = object({ requestId: RequestId, epoch: RequestId, change: Type.Union([
	object({ kind: Type.Literal("add"), draft: MemoryDraftSchema }),
	object({ kind: Type.Literal("update"), id: text(MEMORY_WORD_LIMIT), updatedAt: Type.Number(), draft: MemoryDraftSchema }),
	object({ kind: Type.Literal("remove"), id: text(MEMORY_WORD_LIMIT), updatedAt: Type.Number() }),
]) });
export type MemoryChangeRequest = Static<typeof MemoryChangeRequestSchema>;
export const memoryChangeRequest = Schema.Compile(MemoryChangeRequestSchema);
export const SubscriptionSchema = object({ type: Type.Literal("subscribe"), sessionId: Type.Union([Reference, Type.Null()]) });
export type CommandRequest = Static<typeof CommandRequestSchema>;
export type LaunchRequest = Static<typeof LaunchRequestSchema>;
export const commandRequest = Schema.Compile(CommandRequestSchema);
export const launchRequest = Schema.Compile(LaunchRequestSchema);
export const subscription = Schema.Compile(SubscriptionSchema);

export class ApiError extends Error {
	readonly status: number;
	constructor(status: number, message: string) { super(message); this.status = status; }
}

export function parseJson(text: string): unknown {
	try { return JSON.parse(text); } catch { throw new ApiError(400, "Invalid JSON"); }
}
