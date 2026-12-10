import assert from "node:assert/strict";
import { swarmFixture, swarmRunFixture, swarmServiceFixture } from "../scripts/swarm-fixture.ts";
import { renderSwarm, SWARM_STALE_MS, swarmState } from "../src/dashboard/ui/views/swarm.ts";
import type { SessionRow } from "../src/manager/model/store.ts";
import type { ViewContext } from "../src/dashboard/ui/views/shared.ts";

const strip = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "");

function context(selected: SessionRow | undefined, now = Date.now()): ViewContext {
	return {
		selected,
		now,
		spinner: "⠋",
		store: { ordered: () => [] },
		usage: { total: () => ({ cost: 0 }), scanned: false, files: new Set() },
	} as unknown as ViewContext;
}

function row(bridge: unknown): SessionRow {
	return { key: "101", pid: 101, slot: 1, cwd: "/work", label: "work", host: undefined, connected: true, proc: { cwd: "/work" }, bridge } as unknown as SessionRow;
}

const page = (ctx: ViewContext, width = 120, height = 40) => strip(renderSwarm(ctx, width, height, swarmState()).join("\n"));

assert.match(page(context(undefined)), /No session selected/);
assert.match(page(context(row(undefined))), /No swarm publisher in work \(unsupported\)/, "a row without a bridge is unsupported, never empty success");

const emptyBridge = { sessionId: "s", usage: { direct: { cost: 0, tokens: 0 }, indirect: { cost: 0, tokens: 0 } } };
assert.match(page(context(row(emptyBridge))), /No swarm runs published for work/);

const now = Date.now();
const live = swarmFixture({ updatedAt: new Date(now).toISOString(), runs: [swarmRunFixture({ updatedAt: new Date(now).toISOString() })] });
const livePage = page(context(row({ ...emptyBridge, swarm: live }), now));
assert.match(livePage, /SWARM +1 work/);
assert.match(livePage, /live · 1 run · operator control/);
assert.match(livePage, /board \(bodies withheld\)/, "bodies are withheld from the Fleet projection");
assert.match(livePage, /owner live \(owner\) · attempts 2 · artifacts 1 · verifications 1/, "usage comes from counts");
assert.doesNotMatch(livePage, /activations|wall .* left/, "a swarm run has no activation budget or deadline to show");
assert.match(livePage, /#40 @lead → @worker \[progress_summary\] task_plan 120 chars/);
assert.doesNotMatch(livePage, /evidence packet body/i);
assert.match(livePage, /task_execute r1 assigned owner=@worker deps=task_plan inputs=1/, "a dependent shows the prerequisite evidence it received");
assert.doesNotMatch(livePage, /task_plan r1 settled owner=@lead[^\n]*inputs=/, "a task without prerequisites shows no inputs");

// A dependent that ran without any prerequisite evidence worked blind, which is
// how a lead's plan was lost before the runtime handed it off; it is flagged.
const blindRun = swarmRunFixture({
	attempts: swarmRunFixture().attempts.map((attempt) => (attempt.taskId === "task_execute" ? { ...attempt, inputArtifactIds: [] } : attempt)),
});
assert.match(page(context(row({ ...emptyBridge, swarm: swarmFixture({ runs: [blindRun] }) }), now), 160), /task_execute r1 assigned owner=@worker deps=task_plan ⚠ no prerequisite evidence/);
// A publisher that does not report inputs shows nothing rather than a guess.
const unreportedRun = swarmRunFixture({
	attempts: swarmRunFixture().attempts.map(({ inputArtifactIds: _inputs, ...attempt }) => attempt),
});
const unreportedPage = page(context(row({ ...emptyBridge, swarm: swarmFixture({ runs: [unreportedRun] }) }), now), 160);
assert.doesNotMatch(unreportedPage, /inputs=|no prerequisite evidence/);

const stalePage = page(context(row({ ...emptyBridge, swarm: { ...live, updatedAt: new Date(now - SWARM_STALE_MS - 1_000).toISOString() } }), now));
assert.match(stalePage, /last known · \d+[sm] ago/, "an old snapshot keeps its values but is labelled stale");

const disabledPage = page(context(row({ ...emptyBridge, swarm: swarmFixture({ service: { ...swarmServiceFixture(), enabled: false } }) }), now));
assert.match(disabledPage, /runtime disabled/);
assert.match(disabledPage, /Swarm runtime is disabled in this session/);

const emptyPage = page(context(row({ ...emptyBridge, swarm: swarmFixture({ runs: [] }) }), now));
assert.match(emptyPage, /No swarm runs yet/);

// A run that failed its evidence gate names the declared artifacts it could not
// verify, so an empty board is never mistaken for success.
const failedRun = swarmRunFixture({
	state: "failed",
	terminal: true,
	terminalReason: "declared-artifacts-unverified",
	counts: { members: 2, tasks: 2, attempts: 2, artifacts: 0, verifications: 0, posts: 0, activeAttempts: 0 },
	tasks: [
		{ taskId: "task_plan", revision: 1, ownerHandle: "lead", status: "settled", scope: "Publish a bounded plan", dependencies: [], expectedArtifacts: ["evidence_packet"], artifactId: null, verificationOutcome: null },
		{ taskId: "task_execute", revision: 1, ownerHandle: "worker", status: "failed", scope: "Execute the declared scope", dependencies: ["task_plan"], expectedArtifacts: ["evidence_packet"], artifactId: null, verificationOutcome: null },
	],
	unverified: [
		{ taskId: "task_plan", reason: "missing-artifact" },
		{ taskId: "task_execute", reason: "missing-artifact" },
	],
	posts: [],
});
const failedPage = page(context(row({ ...emptyBridge, swarm: swarmFixture({ runs: [failedRun] }) }), now));
assert.match(failedPage, /state=failed terminal=true reason=declared-artifacts-unverified/);
assert.match(failedPage, /artifacts 0 · verifications 0/);
assert.match(failedPage, /task_plan r1 settled owner=@lead expected=evidence_packet/);
assert.match(failedPage, /unverified/);
assert.match(failedPage, /⚠ task_plan missing-artifact/);
assert.match(failedPage, /⚠ task_execute missing-artifact/);
assert.match(failedPage, /no posts/, "an evidence-free run still reports its empty board");

// A settled run the runtime accepted but that left no evidence on the board is
// marked in the run list, so an empty success is never silent.
const emptySuccess = swarmRunFixture({
	state: "succeeded",
	terminal: true,
	terminalReason: "declared-scope-settled",
	counts: { members: 2, tasks: 2, attempts: 2, artifacts: 0, verifications: 0, posts: 0, activeAttempts: 0 },
	posts: [],
});
const emptySuccessPage = page(context(row({ ...emptyBridge, swarm: swarmFixture({ runs: [emptySuccess] }) }), now));
assert.match(emptySuccessPage, /succeeded swarm_fixture [^\n]*⚠ no evidence/, "a settled run with no artifacts is flagged");
const evidencedSuccess = swarmRunFixture({ state: "succeeded", terminal: true, terminalReason: "declared-scope-settled" });
assert.doesNotMatch(page(context(row({ ...emptyBridge, swarm: swarmFixture({ runs: [evidencedSuccess] }) }), now)), /no evidence/, "a settled run with a registered artifact is not flagged");

// A blocked run admits no work until an operator resumes it, so its cause is
// named in the run list and the detail instead of looking like a healthy run.
const blockedRun = swarmRunFixture({ state: "blocked", blockedReason: "recovery-pump-failed:ENOTDIR", counts: { members: 2, tasks: 2, attempts: 0, artifacts: 0, verifications: 0, posts: 0, activeAttempts: 0 } });
const blockedPage = page(context(row({ ...emptyBridge, swarm: swarmFixture({ runs: [blockedRun] }) }), now), 160);
assert.match(blockedPage, /blocked swarm_fixture [^\n]*⚠ recovery-pump-failed:ENOTDIR/, "the run list names why the run is blocked");
assert.match(blockedPage, /⚠ blocked: recovery-pump-failed:ENOTDIR/, "the detail names why the run is blocked");
assert.doesNotMatch(livePage, /⚠ blocked/, "a running run reports no block");

// An editing run applies its verified candidate to the parent tree and tests it there itself
// (mutationApply: "after-verification"), so the view reports where the candidate stands and never
// offers the operator an apply step.
const digest = "c".repeat(64);
const editingRun = (overrides: Parameters<typeof swarmRunFixture>[0] = {}) =>
	swarmRunFixture({ state: "succeeded", terminal: true, terminalReason: "applied-and-tested", mutation: "isolated", candidate: { digest, changedPathCount: 3, verified: true, invalidated: false }, applied: true, ...overrides });
const editingPage = (run: ReturnType<typeof swarmRunFixture>) => page(context(row({ ...emptyBridge, swarm: swarmFixture({ runs: [run] }) }), now), 200);
const noApplyStep = /apply pending|\/swarm apply/;
const appliedPage = editingPage(editingRun());
assert.match(appliedPage, new RegExp(`candidate applied and tested · 3 paths · ${digest}`));
assert.doesNotMatch(appliedPage, noApplyStep, "an applied candidate is not offered again");
// A verified candidate the run is applying and testing, or whose tests failed on the parent, was
// never kept there; neither is offered to the operator.
const applyingPage = editingPage(editingRun({ state: "running", terminal: false, terminalReason: null, applied: false }));
assert.match(applyingPage, new RegExp(`candidate verified · 3 paths · ${digest}`));
assert.doesNotMatch(applyingPage, noApplyStep, "a candidate the run is applying is not offered for apply");
const testsFailedPage = editingPage(editingRun({ state: "failed", terminalReason: "post-apply-tests-failed", applied: false }));
assert.match(testsFailedPage, new RegExp(`candidate verified · 3 paths · ${digest}`));
assert.doesNotMatch(testsFailedPage, noApplyStep, "a candidate whose tests failed on the parent is not offered for apply");
const invalidatedPage = editingPage(editingRun({ state: "running", terminal: false, terminalReason: null, applied: false, candidate: { digest, changedPathCount: 1, verified: true, invalidated: true } }));
assert.match(invalidatedPage, /⚠ candidate invalidated · 1 path ·/);
assert.doesNotMatch(invalidatedPage, noApplyStep, "an invalidated candidate cannot be applied");
const unverifiedPage = editingPage(editingRun({ state: "running", terminal: false, terminalReason: null, applied: false, candidate: { digest, changedPathCount: 2, verified: false, invalidated: false } }));
assert.match(unverifiedPage, /candidate unverified · 2 paths ·/);
assert.doesNotMatch(unverifiedPage, noApplyStep, "an unverified candidate is not offered for apply");
assert.match(editingPage(editingRun({ state: "running", terminal: false, terminalReason: null, applied: false, candidate: null })), /candidate: none/);
// The fixture task mentions a "release candidate", so only the candidate view itself is matched.
const candidateView = /candidate (?:verified|unverified|applied|invalidated)|candidate: none/;
assert.doesNotMatch(livePage, candidateView, "a read-only run has no candidate");
const unreportedCandidate = editingRun();
delete unreportedCandidate.candidate;
assert.doesNotMatch(editingPage(unreportedCandidate), candidateView, "a publisher that does not report the candidate shows no guess");

console.log("swarm view tests passed");
