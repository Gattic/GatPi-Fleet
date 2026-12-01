// Synthetic pending approvals shared by the host projection checks and Android's wire fixture.
import { emptyUsage, type PendingApproval, type SessionState } from "../src/protocol/index.ts";

export function approvalsFixture(): PendingApproval[] {
	return [
		{
			id: "approval-3f1c9a",
			title: "Policy approval required",
			detail: "bash: rm -rf build\noutside-repo-write: /tmp/report",
			since: 1_700_000_000_000,
			expiresAt: 1_700_000_300_000,
		},
		{
			id: "approval-9a0207",
			title: "Allow tool call?",
			since: 1_700_000_010_000,
			expiresAt: 1_700_000_310_000,
		},
	];
}

/**
 * The session state the approvals fixture is projected from: the exported wire fixture and the host
 * check read the same state, so a field one of them adds cannot drift from the other.
 */
export function approvalsSessionState(approvals?: PendingApproval[]): SessionState {
	return {
		pid: 11, instanceId: "incarnation", sessionId: "session", cwd: "/project", phase: "idle", phaseSince: 1, lastEventAt: 1,
		usage: { direct: emptyUsage(), indirect: emptyUsage() }, usageMinutes: [], tools: [], timeline: [], models: [], asks: [], prompts: [],
		slashCommands: [
			{ name: "model", description: "Switch the session's model", argumentHint: "<provider/modelId>", source: "builtin" },
			{ name: "skill:commit", description: "Commit work", source: "skill" },
		],
		approvals,
	};
}
