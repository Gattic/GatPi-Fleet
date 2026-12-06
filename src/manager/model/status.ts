import type { Activity, SessionState, TimelineState } from "../../protocol/index.ts";
export const LANE = { none: 0, idle: 1, waiting: 2, working: 3, error: 4 } as const;
export type LaneState = (typeof LANE)[keyof typeof LANE];

export type StatusKind = "working" | "rate-limited" | "stalled" | "needs-you" | "ready" | "error" | "connecting" | "exited" | "unbridged";

export interface Status {
	kind: StatusKind;
	/** Short state description, e.g. "bash", "thinking", "needs you". */
	label: string;
	/** Start of the current state, for the timer. */
	since?: number;
}

export interface StatusInput {
	bridge?: SessionState;
	connected: boolean;
	exitedAt?: number;
	/** Total (direct + indirect) CPU cores in the latest sample. */
	cpu: number;
	/** Live descendants of the pi process: the tool processes it is running. */
	childProcesses: number;
	/** Start of the oldest live background job or subagent, including detached work. */
	backgroundSince?: number;
}

/**
 * A tool with no pi event, no CPU activity and no live child process for this long may be stalled
 * (often a blocking dialog). A quiet command such as `sleep 300` keeps its child process alive.
 */
export const STALL_MS = 180_000;
const STALL_CPU = 0.05;
const RATE_LIMIT_MS = 120_000;

function activityLabel(activity: Activity | undefined): string {
	switch (activity?.kind) {
		case "tool":
			return activity.tool ?? "tool";
		case "thinking":
			return "thinking";
		case "writing":
			return "writing";
		case "compacting":
			return "compacting";
		case "summarizing":
			return "summarizing";
		case "continuing":
			return "continuing";
		default:
			return "model";
	}
}

export function deriveStatus(input: StatusInput, now: number): Status {
	const { bridge } = input;
	if (input.exitedAt !== undefined) return { kind: "exited", label: "exited", since: input.exitedAt };
	if (!bridge) return { kind: "unbridged", label: "no bridge" };
	if (!input.connected) return { kind: "connecting", label: "reconnecting" };
	// A tool call is blocked until someone decides, so the board must point at the session that waits.
	const approvals = bridge.approvals ?? [];
	if (approvals.length) return { kind: "needs-you", label: approvals.length === 1 ? "approval" : `${approvals.length} approvals`, since: approvals[0].since };
	// So is a turn whose agent asked the person a question: the tool that asked it is not working.
	const questions = bridge.questions ?? [];
	if (questions.length) return { kind: "needs-you", label: "needs you", since: questions[0].since };
	if (bridge.phase === "working") {
		if (bridge.rateLimited && now - bridge.rateLimited.at < RATE_LIMIT_MS) return { kind: "rate-limited", label: "429 rate limited", since: bridge.rateLimited.at };
		// Remote inference, compaction and continuation can be silent with no local CPU.
		// Their inactivity is not evidence of a stall; retain the heuristic only for tools.
		// A tool that spawned a process is still executing, however quiet it is.
		if (bridge.activity?.kind === "tool" && now - bridge.lastEventAt > STALL_MS && input.cpu < STALL_CPU && input.childProcesses === 0) return { kind: "stalled", label: "stalled?", since: bridge.lastEventAt };
		return { kind: "working", label: activityLabel(bridge.activity), since: bridge.activity?.since ?? bridge.phaseSince };
	}
	if (bridge.lastError) return { kind: "error", label: bridge.lastError.message, since: bridge.lastError.at };
	if (input.backgroundSince !== undefined) return { kind: "working", label: "background work", since: input.backgroundSince };
	if (bridge.lastSettledAt !== undefined) return { kind: "needs-you", label: "needs you", since: bridge.lastSettledAt };
	return { kind: "ready", label: "ready", since: bridge.phaseSince };
}

export function laneState(status: Status): LaneState {
	switch (status.kind) {
		case "working":
		case "rate-limited":
		case "stalled":
			return LANE.working;
		case "needs-you":
			return LANE.waiting;
		case "error":
			return LANE.error;
		case "ready":
		case "connecting":
			return LANE.idle;
		default:
			return LANE.none;
	}
}

/** The lane cell for a bridge timeline state. */
export function timelineLane(state: TimelineState): LaneState {
	return state === "working" ? LANE.working : state === "waiting" ? LANE.waiting : LANE.idle;
}

/** States that deserve the user's attention when newly entered. */
export function isAlert(kind: StatusKind): boolean {
	return kind === "needs-you" || kind === "error" || kind === "stalled";
}
