import { createHash } from "node:crypto";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { hostPath } from "../platform/index.ts";
import { realpathSync } from "node:fs";
import { stripVTControlCharacters } from "node:util";
import { hostRows, openCwds, rowCwd, rowIncarnation, rowLabel, type SessionRow } from "../manager/model/store.ts";
import { isAlert } from "../manager/model/status.ts";
import { type DirectoryListing, expandDirectory, folderName, listDirectories } from "../manager/actions/directories.ts";
import { launchSession, resumeBlocked } from "../manager/actions/launch.ts";
import { listProjects, listSessions, type Project, type SessionSummary } from "../manager/actions/sessions.ts";
import { UncertainCommandError } from "../manager/collectors/bridges.ts";
import { memoryChangeBlocked } from "../manager/memory/change.ts";
import { type MemoryPage, queryMemories } from "../manager/memory/query.ts";
import type { ManagerRuntime } from "../manager/runtime.ts";
import { MAX_APPROVALS, MAX_PROMPTS, MAX_QUESTIONS, MAX_SLASH_COMMANDS, SLASH_COMMAND_TEXT_LIMIT, TREE_ENTRY_TEXT_LIMIT, TREE_LABEL_LIMIT, TREE_ROWS_MAX, TREE_TEXT_LIMIT, type ContextBreakdown, type Query, type QueryOf, type QueryResults, type SessionState, type SessionTree, type TreeEntryText, type TreeFilter } from "../protocol/index.ts";
import { ApiError, type CommandRequest, type DirectoriesRequest, type LaunchRequest, MAX_PROMPT, type MemoriesRequest, type MemoryChangeRequest } from "./contract.ts";

type CommandKind = CommandRequest["command"]["kind"];
const COMMANDS = ["prompt", "ask", "abort", "shutdown", "compact", "rename", "model", "thinking", "reload", "new", "resume", "restart", "suggest", "suggestionModel", "dismiss", "approval", "question", "tree", "label", "swarm"] as const satisfies readonly CommandKind[];

/** A directory to start or resume pi in, on this machine (host null) or a remote host. */
export interface ProjectChoice {
	id: string;
	host: string | null;
	label: string;
	path: string;
}

export const ref = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 32);
export const clean = (text: string | undefined, max = 500): string | null => text === undefined ? null : stripVTControlCharacters(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "").slice(0, max);
export function sessionRef(row: SessionRow): string {
	return ref(rowIncarnation(row));
}
export function revision(row: SessionRow): string {
	return ref(JSON.stringify([sessionRef(row), row.bridge?.phase, row.bridge?.phaseSince, row.bridge?.lastSettledAt, row.bridge?.model, row.bridge?.thinking, row.exitedAt]));
}
/** The session's state when its bridge can be told or asked something now, else why it cannot. */
function reachable(row: SessionRow): SessionState | string {
	if (row.exitedAt !== undefined) return "Session exited";
	if (row.incompatibleVersion !== undefined) return "Reload the bridge locally (/reload)";
	if (!row.bridge) return "No bridge; reload this session locally";
	if (!row.connected) return "Session bridge disconnected";
	return row.bridge;
}
export function disabled(row: SessionRow, kind: CommandKind): string | null {
	if (kind === "dismiss") return row.exitedAt === undefined ? "Only exited sessions can be dismissed" : null;
	if (kind === "resume") {
		if (row.exitedAt === undefined) return "Only exited sessions can be resumed";
		return row.bridge?.sessionFile ? null : "Resume requires a saved conversation";
	}
	const bridge = reachable(row);
	if (typeof bridge === "string") return bridge;
	if (kind === "suggest" && bridge.phase !== "idle") return "Request a prompt suggestion only while idle";
	if ((kind === "reload" || kind === "new" || kind === "restart") && bridge.phase !== "idle") return "Reload, new session and restart only while idle";
	if ((kind === "reload" || kind === "new" || kind === "restart") && bridge.asks.some((ask) => ask.status === "answering")) return "A side question is still answering";
	if (kind === "restart" && !bridge.sessionFile) return "Restart requires a saved conversation";
	if (kind === "compact" && bridge.phase !== "idle") return "Compact only while idle";
	if (kind === "ask" && bridge.asks.some((ask) => ask.status === "answering")) return "A side question is still answering";
	if (kind === "approval" && !bridge.approvals?.length) return "No approval is pending";
	if (kind === "question" && !bridge.questions?.length) return "No question is pending";
	// pi takes no prompt while it summarizes the branch a move leaves.
	if (kind === "prompt" && bridge.activity?.kind === "summarizing") return "The session is moving in its tree; prompt when it has moved";
	if (kind === "tree" && bridge.phase !== "idle") return "Move in the session tree only while idle";
	if (kind === "swarm") {
		if (!bridge.swarm) return "No swarm publisher in this session";
		if (bridge.swarm.service?.enabled === false) return "Swarm runtime is disabled";
		const control = bridge.swarm.service?.capabilities?.control;
		if (control !== true && control !== "operator-confirmed") return "Swarm control unavailable; update GatPi-Harness and reload this session";
	}
	return null;
}

export function breakdownProjection(breakdown: ContextBreakdown) {
	return {
		parts: breakdown.parts,
		unattributed: breakdown.unattributed,
		totalBasis: breakdown.totalBasis,
		imageTokens: breakdown.imageTokens,
		counts: breakdown.counts,
		compactAt: breakdown.compactAt,
		...(breakdown.providerOwned ? { providerOwned: true } : {}),
	};
}

/** The session's measured context and estimated composition; null when the bridge has no measurement. */
export function contextProjection(context: SessionState["context"]) {
	if (!context) return null;
	return {
		tokens: context.tokens,
		window: context.window,
		percent: context.percent,
		breakdown: context.breakdown ? breakdownProjection(context.breakdown) : null,
	};
}

/** The prompt's slash commands, bounded and control-stripped for the phone. */
function slashProjection(commands: SessionState["slashCommands"] | undefined) {
	return commands?.slice(0, MAX_SLASH_COMMANDS).map((command) => ({
		name: clean(command.name, SLASH_COMMAND_TEXT_LIMIT),
		description: clean(command.description, SLASH_COMMAND_TEXT_LIMIT),
		argumentHint: clean(command.argumentHint, SLASH_COMMAND_TEXT_LIMIT),
		source: command.source,
	})) ?? [];
}

export function summary(row: SessionRow, gpuAvailable = false) {
	const b = row.bridge;
	const r = row.resources;
	return {
		id: sessionRef(row), revision: revision(row), label: clean(rowLabel(row), 120), project: clean(rowCwd(row)),
		status: { ...row.status, label: row.status.kind === "error" ? "error" : clean(row.status.label, 120), since: row.status.since ?? null },
		attentionKey: isAlert(row.status.kind) ? `${sessionRef(row)}:${row.status.kind}:${row.status.since ?? 0}` : null,
		connected: row.connected, model: clean(b?.model, 500), thinking: clean(b?.thinking, 20),
		contextPercent: b?.context?.percent ?? null,
		plan: b?.plan ? { title: clean(b.plan.title), complete: b.plan.complete, total: b.plan.total, blocked: b.plan.blocked, active: clean(b.plan.activePath.map((s) => s.title).join(" / ")) } : null,
		resources: r ? {
			cpu: r.directCpu + r.indirectCpu,
			memory: r.directMem + r.indirectMem,
			gpuMemory: gpuAvailable ? r.directGpuMem + r.indirectGpuMem : null,
			// Live background work with what it was asked to run; an exited session has none.
			background: row.exitedAt === undefined ? r.background.map((work) => ({
				kind: work.kind, label: clean(work.label, 120), detail: clean(work.detail, 300),
				startedAt: work.startedAt, cpu: work.cpu, memory: work.rss,
			})) : [],
		} : null,
		usage: b ? { tokens: b.usage.direct.tokens + b.usage.indirect.tokens, cost: b.usage.direct.cost + b.usage.indirect.cost } : null,
		commands: Object.fromEntries(COMMANDS.map((kind) => [kind, disabled(row, kind)])),
	};
}

/**
 * A page of a project's memories for the phone. The manager already bounded and control-stripped its text; what is
 * unknown is null. `readOnly` says why the memories cannot be changed now, or is null when they can.
 */
export function memoriesProjection(page: MemoryPage, readOnly: string | null) {
	return {
		savedAt: page.savedAt ?? null, error: page.error ?? null, total: page.total, skipped: page.skipped, matched: page.matched, facets: page.facets, offset: page.offset, readOnly,
		rows: page.rows.map((row) => ({
			id: row.id, type: row.type, title: row.title, content: row.content, tags: row.tags, paths: row.paths, symbols: row.symbols,
			createdAt: row.createdAt, updatedAt: row.updatedAt, recalledAt: row.recalledAt ?? null, recalls: row.recalls,
			confidence: row.confidence, verification: row.verification, source: row.source, architectureWeight: row.architectureWeight, speculative: row.speculative,
			expiresAt: row.expiresAt ?? null, clipped: row.clipped === true, score: row.score ?? null, factors: row.factors ?? null,
		})),
	};
}

/**
 * A session's tree for the phone. The session already bounded its lines; an id names an entry of the session and is
 * kept whole. `rows.length < matched` means the oldest listed entries are left out.
 */
export function treeProjection(tree: SessionTree) {
	const id = (value: string | null) => (value === null ? null : clean(value, value.length));
	return {
		leafId: id(tree.leafId), matched: tree.matched,
		rows: tree.rows.slice(0, TREE_ROWS_MAX).map((row) => ({
			id: id(row.id), parent: id(row.parent), kind: row.kind,
			text: clean(row.text, TREE_TEXT_LIMIT), label: clean(row.label, TREE_LABEL_LIMIT), active: row.active === true,
		})),
	};
}

/** An entry's text for the phone, with line breaks and without terminal controls. */
export function treeEntryProjection(entry: TreeEntryText) {
	return { text: clean(entry.text, TREE_ENTRY_TEXT_LIMIT), clipped: entry.clipped === true };
}

/**
 * A directory's folders for the phone. A path is its host's own, kept whole: it comes back as it is, in the next
 * question or in a launch. Only folders are named, never a file.
 */
export function directoriesProjection(host: string | undefined, listing: DirectoryListing) {
	const whole = (text: string) => clean(text, text.length)!;
	return {
		host: host ?? null, path: whole(listing.path), parent: listing.parent === null ? null : whole(listing.parent),
		directories: listing.directories.map((name) => ({ name: whole(name), path: whole(host === undefined ? join(listing.path, name) : hostPath.join(listing.path, name)) })),
		truncated: listing.truncated,
	};
}

function choices(host: string | undefined, projects: readonly Project[]): ProjectChoice[] {
	return projects.slice(0, 200).map(({ cwd }) => ({ id: ref(host === undefined ? cwd : `${host}:${cwd}`), host: host ?? null, label: host === undefined ? basename(cwd) : hostPath.basename(cwd), path: cwd }));
}

export class Sessions {
	readonly runtime: ManagerRuntime;
	/** The choices last listed, by id. */
	private listed = new Map<string, ProjectChoice>();
	constructor(runtime: ManagerRuntime) { this.runtime = runtime; }
	overview() { return this.runtime.store.ordered().map((r) => summary(r, Boolean(this.runtime.gpu.latest))); }
	find(id: string): SessionRow {
		const row = this.runtime.store.ordered().find((row) => sessionRef(row) === id);
		if (!row) throw new ApiError(404, "Session no longer exists; refresh");
		return row;
	}
	detail(id: string) {
		const row = this.find(id);
		const b = row.bridge;
		return {
			...summary(row, Boolean(this.runtime.gpu.latest)),
			roadmap: b?.plan?.viewer ? {
				title: clean(b.plan.title), lifecycle: clean(b.plan.lifecycle, 40),
				complete: b.plan.complete, total: b.plan.total, blocked: b.plan.blocked,
				id: clean(b.plan.viewer.id, 160), updatedAt: clean(b.plan.viewer.updatedAt, 80),
				outcomes: b.plan.viewer.outcomes,
				totalEntries: b.plan.viewer.totalEntries,
				entries: b.plan.viewer.entries.map((entry) => ({
					// Paths identify tree nodes; truncating one can invalidate or alias it.
					kind: entry.kind, path: clean(entry.path, entry.path.length), title: clean(entry.title),
					status: clean(entry.status, 40), notes: entry.notes.map((note) => clean(note, 200)),
				})),
			} : null,
			lastPrompt: clean(b?.lastPrompt, 200),
			// The prompt's command menu: built-ins pi-dash can run, then Pi's resources.
			slashCommands: slashProjection(b?.slashCommands),
			context: contextProjection(b?.context),
			// Only prompts short enough for the phone to send again.
			prompts: b?.prompts.slice(-MAX_PROMPTS).filter((p) => p.length <= MAX_PROMPT).map((p) => clean(p, MAX_PROMPT)) ?? [],
			lastSaid: clean(b?.lastSaid, 32_000), suggestion: clean(b?.suggestion, 2000),
			error: clean(b?.lastError?.message), models: b?.models.slice(0, 1000) ?? [],
			// Only reported when the session's scope hides models it could still switch to.
			allModels: b?.allModels?.slice(0, 1000) ?? [],
			tools: b?.tools.slice(-20).map((t) => ({ name: clean(t.name, 100), detail: clean(t.detail, 100), arguments: clean(t.arguments, 4000), result: clean(t.result, 4000), startedAt: t.startedAt, endedAt: t.endedAt ?? null, isError: t.isError ?? false })) ?? [],
			asks: b?.asks.slice(-10).map((a) => ({ id: a.id, askedAt: a.askedAt, status: a.status, question: clean(a.question, 4000), answer: clean(a.answer, 32_000), error: clean(a.error), cost: a.usage?.cost ?? null })) ?? [],
			// Answers go back by id; ids identify one request and must not be shortened.
			approvals: b?.approvals?.slice(-MAX_APPROVALS).map((a) => ({
				id: clean(a.id, a.id.length), title: clean(a.title, 200), detail: clean(a.detail, 300), since: a.since, expiresAt: a.expiresAt,
			})) ?? [],
			// Answered by id and option index, so neither the id nor the list of options is shortened.
			questions: b?.questions?.slice(-MAX_QUESTIONS).map((q) => ({
				id: clean(q.id, q.id.length), text: clean(q.text, 4000), options: q.options.map((option) => clean(option, 300)), since: q.since,
			})) ?? [],
		};
	}
	async command(id: string, input: CommandRequest): Promise<unknown> {
		const row = this.find(id);
		if (revision(row) !== input.revision) throw new ApiError(409, "Session state changed; review the action again");
		const command = input.command;
		const reason = disabled(row, command.kind);
		if (reason) throw new ApiError(409, reason);
		if (command.kind === "dismiss") return this.runtime.dismiss(row);
		if (command.kind === "resume") return this.runtime.resume(row);
		if (command.kind === "restart") return this.runtime.restart(row);
		if (command.kind === "swarm") {
			const snapshot = row.bridge!.swarm;
			const run = snapshot?.runs.find((candidate) => candidate.runId === command.runId);
			if (!run) throw new ApiError(409, "Swarm run is no longer published; refresh before acting");
			if (run.seq !== command.expectedSeq) throw new ApiError(409, `Swarm run changed since it was reviewed (seq ${run.seq}, expected ${command.expectedSeq}); refresh before acting`);
			if (command.expectedState !== undefined && run.state !== command.expectedState) throw new ApiError(409, `Swarm run is ${run.state}, not ${command.expectedState}; refresh before acting`);
			if (command.operation !== "message" && command.confirmation !== command.runId) throw new ApiError(409, `Confirm the exact run ${command.runId} before ${command.operation}`);
			if (command.operation !== "message" && run.terminal) throw new ApiError(409, `Swarm run is ${run.state}; a terminal run cannot be ${command.operation}ed`);
			const capability = snapshot?.service?.capabilities?.[command.operation];
			if (capability !== true && capability !== "operator-confirmed" && capability !== "operator-command") throw new ApiError(409, `Swarm ${command.operation} is not supported by this Harness; reload it`);
			return this.runtime.network.send(row, command);
		}
		if (command.kind === "prompt" && row.bridge!.phase === "working" && !command.deliverAs) throw new ApiError(400, "Choose steer or follow-up for a working session");
		await this.runtime.network.send(row, command);
	}
	/** What the session answers to `query`: its bridge is asked on its host, and what it says is not kept. */
	private async ask<K extends Query["kind"]>(id: string, query: QueryOf<K>): Promise<QueryResults[K]> {
		const row = this.find(id);
		const bridge = reachable(row);
		if (typeof bridge === "string") throw new ApiError(409, bridge);
		try {
			return await this.runtime.network.query(row, query);
		} catch (error) {
			throw new ApiError(409, clean(error instanceof Error ? error.message : "The session did not answer")!);
		}
	}
	/** The session's entries as pi's /tree lists them under `filter`. */
	async tree(id: string, filter: TreeFilter) {
		return treeProjection(await this.ask(id, { kind: "tree", filter }));
	}
	/** The text of one entry of the session's tree. */
	async treeEntry(id: string, entryId: string) {
		return treeEntryProjection(await this.ask(id, { kind: "entry", id: entryId }));
	}
	/** The model the session's prompt suggestions use, asked of the session itself. */
	async suggestionModel(id: string) {
		const { model } = await this.ask(id, { kind: "suggestionModel" });
		return { model: clean(model ?? undefined, 500) };
	}
	/**
	 * The dashboard's new-session picker choices, in its order: this machine's, then those of each remote host that answers.
	 * `hosts` names every remote host, also one without a project yet: a new project can start on any of them.
	 */
	async projects(): Promise<{ projects: ProjectChoice[]; unreachable: { host: string; error: string }[]; hosts: string[] }> {
		const rows = this.runtime.store.ordered();
		const remotes = [...this.runtime.network.remotes.values()];
		const listed = await Promise.allSettled(remotes.map((remote) => remote.request("projects", { live: openCwds(hostRows(rows, remote.name)) })));
		const projects = choices(undefined, listProjects(this.runtime.sessionRoot, openCwds(hostRows(rows, undefined))));
		const unreachable: { host: string; error: string }[] = [];
		listed.forEach((result, index) => {
			const host = remotes[index].name;
			if (result.status === "fulfilled") projects.push(...choices(host, result.value));
			else unreachable.push({ host, error: clean(result.reason instanceof Error ? result.reason.message : String(result.reason)) ?? "" });
		});
		this.listed = new Map(projects.map((project) => [project.id, project]));
		return { projects, unreachable, hosts: remotes.map((remote) => remote.name) };
	}
	/** The remote host a client names, or undefined for this machine. Only a host of this gateway is ever asked. */
	private remoteHost(name: string | null): string | undefined {
		if (name !== null && !this.runtime.network.remotes.has(name)) throw new ApiError(404, "Host is not configured here; refresh");
		return name ?? undefined;
	}
	/** The folders of a directory on a host, to choose where a new project starts. */
	async directories(input: DirectoriesRequest) {
		const host = this.remoteHost(input.host);
		try {
			return directoriesProjection(host, host === undefined ? listDirectories(input.path) : await this.runtime.network.remote(host).request("directories", { path: input.path }));
		} catch (error) {
			throw new ApiError(409, clean(`${host === undefined ? "" : `${host}: `}${error instanceof Error ? error.message : "The folder could not be listed"}`)!);
		}
	}
	private async project(id: string): Promise<ProjectChoice> {
		const project = (await this.projects()).projects.find((p) => p.id === id);
		if (!project) throw new ApiError(404, "Project no longer exists; refresh");
		return project;
	}
	/** Session files are paths on the project's host. */
	private async sessionsOf(project: ProjectChoice): Promise<SessionSummary[]> {
		if (project.host === null) return listSessions(this.runtime.sessionRoot, project.path, this.runtime.usage);
		return this.runtime.network.remote(project.host).request("sessions", { cwd: project.path });
	}
	async history(id: string) {
		const project = await this.project(id);
		const sessions = await this.sessionsOf(project);
		const rows = hostRows(this.runtime.store.ordered(), project.host ?? undefined);
		return sessions.slice(0, 200).map((s) => ({
			id: ref(s.path), title: clean(s.title, 200), lastActive: s.lastActive,
			blocked: resumeBlocked(rows, project.path, s.path) ?? null,
		}));
	}
	/** What `query` finds or recalls among the memories of a listed project, read on the project's host; never of a client-supplied path. */
	async memories(id: string, query: MemoriesRequest) {
		// A client lists the projects before it asks about one, and then asks often (as its user types, a page at a time):
		// the listing it chose from answers which project this is, without reading every host's session directories again.
		const project = this.listed.get(id) ?? await this.project(id);
		// A session open in the project that cannot take a change stands in the way of one; the host checks again when one is made.
		const readOnly = clean(memoryChangeBlocked(hostRows(this.runtime.store.ordered(), project.host ?? undefined), project.path));
		if (project.host === null) return memoriesProjection(queryMemories(project.path, query, Date.now()), readOnly);
		try {
			return memoriesProjection(await this.runtime.network.remote(project.host).request("memories", { cwd: project.path, query }), readOnly);
		} catch (error) {
			throw new ApiError(503, clean(`${project.host}: ${error instanceof Error ? error.message : "did not answer"}`)!);
		}
	}
	/** Adds, rewrites or removes a memory of a project that is listed now, on the project's host. */
	async changeMemory(id: string, change: MemoryChangeRequest["change"]): Promise<void> {
		const project = await this.project(id);
		try {
			await this.runtime.changeMemory({ host: project.host ?? undefined, cwd: project.path }, change);
		} catch (error) {
			const message = clean(error instanceof Error ? error.message : "The memory could not be changed")!;
			if (error instanceof UncertainCommandError) throw new UncertainCommandError(message);
			throw new ApiError(409, message);
		}
	}
	/** Starts pi in a directory of a host, or in a new folder made in it. The host checks the path, makes the folder and starts the session. */
	private async launchIn({ directory, trustFolder }: Extract<LaunchRequest, { directory: unknown }>): Promise<{ screen: string }> {
		const host = this.remoteHost(directory.host);
		const folder = directory.folder === undefined ? undefined : folderName(directory.folder);
		let screen: string;
		if (host === undefined) {
			const parent = expandDirectory(directory.path);
			const cwd = folder === undefined ? parent : join(parent, folder);
			screen = launchSession({ cwd, label: basename(cwd), create: folder !== undefined, trustFolder }, [], this.runtime.runtimeDir);
		} else {
			const cwd = folder === undefined ? directory.path : hostPath.join(directory.path, folder);
			screen = await this.runtime.network.remote(host).request("launch", { cwd, label: hostPath.basename(cwd), create: folder !== undefined, trustFolder });
		}
		this.runtime.store.expectLaunch(screen, undefined, undefined, host);
		return { screen };
	}
	async launch(input: LaunchRequest): Promise<{ screen: string }> {
		if ("directory" in input) return this.launchIn(input);
		const project = await this.project(input.projectId);
		const host = project.host ?? undefined;
		const sessionRef = "sessionRef" in input ? input.sessionRef : undefined;
		const file = sessionRef ? (await this.sessionsOf(project)).find((s) => ref(s.path) === sessionRef)?.path : undefined;
		if (sessionRef && !file) throw new ApiError(404, "Historical session no longer exists");
		const rows = hostRows(this.runtime.store.ordered(), host);
		const options = { cwd: project.path, label: project.label, sessionFile: file, trustFolder: "trustFolder" in input && input.trustFolder };
		let screen: string;
		if (host === undefined) {
			if (file) {
				const actual = realpathSync(file);
				const root = realpathSync(this.runtime.sessionRoot);
				const rel = relative(root, actual);
				if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) throw new ApiError(403, "Session file escapes the session directory");
			}
			screen = launchSession(options, rows, this.runtime.runtimeDir);
		} else {
			// Give immediate feedback from this snapshot; the relay rechecks ownership on the host before launching.
			const blocked = file === undefined ? undefined : resumeBlocked(rows, project.path, file);
			if (blocked) throw new ApiError(409, blocked);
			screen = await this.runtime.network.remote(host).request("launch", options);
		}
		this.runtime.store.expectLaunch(screen, undefined, undefined, host);
		return { screen };
	}
}
