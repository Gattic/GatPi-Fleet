// Synthetic read-only swarm projection shared by dashboard tests, host projections and wire fixtures.
import type { SwarmRunView, SwarmServiceDescriptor, SwarmSnapshot } from "../src/protocol/index.ts";

export function swarmServiceFixture(): SwarmServiceDescriptor {
	return {
		schemaVersion: 1,
		service: "swarm",
		enabled: true,
		autoRouter: "off",
		capabilities: { create: "operator-command", drive: true, post: true, assign: true, plan: true, pause: "operator-confirmed", resume: "operator-confirmed", cancel: "operator-confirmed", message: "operator-command", control: "operator-confirmed", controlVersion: "1", receipts: true, reconcile: true, export: true, mutationApply: "operator-command", remotePlacement: false },
		note: "Swarm control is operator-only, confirmation-bound and receipt-backed; runs edit in isolated workspaces by default, applying a candidate remains an explicit operator command and remote placement is out of scope.",
	};
}

export function swarmRunFixture(overrides: Partial<SwarmRunView> = {}): SwarmRunView {
	return {
		runId: "swarm_fixture",
		seq: 42,
		digest: "sha256:fixture",
		state: "running",
		task: "Review the release candidate and record evidence",
		title: "Release review swarm 界 🧭",
		terminal: false,
		terminalReason: null,
		blockedReason: null,
		mutation: "read-only",
		createdAt: "2026-10-22T11:55:00.000Z",
		settledAt: null,
		deadlineAt: "2026-10-22T12:10:00.000Z",
		updatedAt: "2026-10-22T12:00:00.000Z",
		counts: { members: 2, tasks: 2, attempts: 2, artifacts: 1, verifications: 1, posts: 3, activeAttempts: 1 },
		budgets: { activationsUsed: 3, maxActivations: 24, postsUsed: 3, maxPosts: 64, wallClockMs: 900_000, wallClockRemainingMs: 600_000 },
		ownership: { present: true, live: true, epoch: 2, reason: "owner" },
		members: [
			{ memberId: "member_lead", handle: "lead", roleId: "researcher", status: "active", statusReason: null, attemptCount: 1, lastDisposition: "completed", currentAttemptId: "attempt_lead" },
			{ memberId: "member_worker", handle: "worker", roleId: "worker", status: "waiting", statusReason: "task-settled", attemptCount: 1, lastDisposition: "completed", currentAttemptId: null },
		],
		tasks: [
			{ taskId: "task_plan", revision: 1, ownerHandle: "lead", status: "settled", scope: "Publish a bounded plan", dependencies: [], expectedArtifacts: [], artifactId: "artifact_plan", verificationOutcome: "passed" },
			{ taskId: "task_execute", revision: 1, ownerHandle: "worker", status: "assigned", scope: "Execute the declared scope", dependencies: ["task_plan"], expectedArtifacts: [], artifactId: null, verificationOutcome: null },
		],
		attempts: [
			{ attemptId: "attempt_lead", memberHandle: "lead", taskId: "task_plan", status: "settled", resultStatus: "succeeded", disposition: "completed", subagentId: "sub_fixture_lead", startedAt: "2026-10-22T11:56:00.000Z", settledAt: "2026-10-22T11:57:00.000Z" },
			{ attemptId: "attempt_worker", memberHandle: "worker", taskId: "task_execute", status: "launched", resultStatus: null, disposition: null, subagentId: "sub_fixture_worker", inputArtifactIds: ["artifact_plan"], startedAt: "2026-10-22T11:59:00.000Z", settledAt: null },
		],
		artifacts: [{ artifactId: "artifact_plan", taskId: "task_plan", type: "evidence_packet", revision: 1, digest: "sha256:plan", validation: "verified" }],
		verifications: [{ verificationId: "verification_plan", artifactId: "artifact_plan", taskId: "task_plan", outcome: "passed", invalidated: false }],
		alerts: [{ code: "waiting-member", seq: 41, reason: "worker is waiting for a correction", memberHandle: "worker" }],
		posts: [
			{ postId: "post_1", seq: 40, authorHandle: "lead", recipientHandles: ["worker"], kind: "progress_summary", taskId: "task_plan", bodyChars: 120, bodyOmitted: true },
			{ postId: "post_2", seq: 41, authorHandle: "worker", recipientHandles: ["lead"], kind: "verification_result", taskId: "task_execute", bodyChars: 80, bodyOmitted: true },
		],
		postsHasMore: false,
		...overrides,
	};
}

export function swarmFixture(overrides: Partial<SwarmSnapshot> = {}): SwarmSnapshot {
	return {
		schemaVersion: 1,
		updatedAt: "2026-10-22T12:00:00.000Z",
		service: swarmServiceFixture(),
		runs: [swarmRunFixture()],
		...overrides,
	};
}
