// The memories of one project at a time, for a viewer that polls: asked (here, or of the project's
// host) when the question changes, and again every few seconds while it stays the same, because a
// working session keeps writing them. Nothing is read while no viewer polls.
import type { RemoteHost } from "../remote/host.ts";
import { type MemoryPage, type MemoryQuery, queryMemories } from "./query.ts";
import type { ResponseIndex } from "./responses.ts";

const REFRESH_MS = 5000;

/** A project on this machine, or on a remote host. */
export interface MemoryTarget {
	host?: string;
	cwd: string;
}

export interface MemoryView {
	/** The last answer about the project; undefined until there is one. */
	page?: MemoryPage;
	/** `page` answers an earlier question, and the answer to the current one is on its way. */
	pending: boolean;
	/** Why the project's host could not be asked. */
	error?: string;
}

export class MemoryMonitor {
	private readonly remotes: ReadonlyMap<string, RemoteHost>;
	/** This machine's session logs, for the text of its projects' assistant turns; a remote host's relay reads its own. */
	private readonly responses: ResponseIndex;
	private readonly onChange: () => void;
	private project?: string;
	private question?: string;
	private askedAt = 0;
	private answer?: { question: string; mode: MemoryQuery["mode"]; page: MemoryPage };
	private error?: string;
	/** Questions a remote host has yet to answer. */
	private readonly asking = new Set<string>();

	constructor(remotes: ReadonlyMap<string, RemoteHost>, responses: ResponseIndex, onChange: () => void = () => {}) {
		this.remotes = remotes;
		this.responses = responses;
		this.onChange = onChange;
	}

	/** What is known about `target`'s memories; empty for a project that was not the last one polled. */
	view(target: MemoryTarget): MemoryView {
		if (this.project !== projectKey(target)) return { pending: false };
		return { page: this.answer?.page, pending: this.answer?.question !== this.question && this.error === undefined, error: this.error };
	}

	/** The project's memories, or the session logs they are shown with, were changed: the next poll asks again, whatever was asked last. */
	refresh(): void {
		this.askedAt = 0;
	}

	/** Take `page` as the answer to `query` about `target`. */
	apply(target: MemoryTarget, query: MemoryQuery, page: MemoryPage): void {
		this.project = projectKey(target);
		this.question = questionKey(target, query);
		this.answer = { question: this.question, mode: query.mode, page };
		this.error = undefined;
	}

	/** Called about once a second by the viewer, and whenever its question changes. */
	poll(now: number, target: MemoryTarget, query: MemoryQuery): void {
		const project = projectKey(target);
		const question = questionKey(target, query);
		if (project !== this.project) {
			this.project = project;
			this.answer = undefined;
			this.error = undefined;
		}
		if (question === this.question && now - this.askedAt < REFRESH_MS) return;
		this.question = question;
		this.askedAt = now;
		// An earlier answer stays in view until this one arrives, unless it is of the other kind: a list is not a recall.
		if (this.answer && this.answer.mode !== query.mode) this.answer = undefined;
		if (target.host === undefined) {
			this.apply(target, query, queryMemories(target.cwd, query, now, this.responses));
			return;
		}
		const remote = this.remotes.get(target.host);
		if (!remote || remote.status.kind !== "online") {
			this.error = remote ? `${target.host} is ${remote.status.kind}` : `${target.host} is not a configured host`;
			return;
		}
		if (this.asking.has(question)) return;
		this.asking.add(question);
		remote.request("memories", { cwd: target.cwd, query }).then(
			(page) => {
				// A slower answer to an earlier question must not replace the current one's.
				if (this.question !== question) return;
				this.apply(target, query, page);
				this.onChange();
			},
			(error: Error) => {
				if (this.question !== question) return;
				this.error = error.message;
				this.onChange();
			},
		).finally(() => this.asking.delete(question));
	}
}

function projectKey(target: MemoryTarget): string {
	return `${target.host ?? ""}\0${target.cwd}`;
}

function questionKey(target: MemoryTarget, query: MemoryQuery): string {
	return `${projectKey(target)}\0${JSON.stringify(query)}`;
}
