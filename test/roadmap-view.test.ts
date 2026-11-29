import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { fleet, largeRoadmap } from "../scripts/fleet-fixture.ts";
import { roadmapFixture } from "../scripts/roadmap-fixture.ts";
import { Reader } from "../src/dashboard/ui/overlays.ts";
import { focusNodes, isFolded, nextNodes, roadmapTree, type TreeNode, treeRows } from "../src/dashboard/ui/roadmap-tree.ts";
import { theme } from "../src/dashboard/ui/theme.ts";
import { renderRoadmap, roadmapState } from "../src/dashboard/ui/views/roadmap.ts";
import type { ViewContext } from "../src/dashboard/ui/views/shared.ts";
import { ManagerRuntime } from "../src/manager/runtime.ts";
import { emptyUsage, type PlanSnapshot } from "../src/protocol/index.ts";
import { Sessions } from "../src/server/sessions.ts";

const strip = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "");

/** A fleet whose selected session publishes `plan`. */
function withPlan(plan: PlanSnapshot | undefined): ViewContext {
	const ctx = fleet(Date.now());
	ctx.store.setState(ctx.selected.pid, { ...ctx.selected.bridge!, plan }, ctx.selected.host);
	return ctx;
}

function shown(plan: PlanSnapshot | undefined, width = 120, height = 40): string {
	return strip(renderRoadmap(withPlan(plan), width, height, roadmapState()).join("\n"));
}

test("the roadmap page shows nested paths, explicit statuses, notes and separate outcome/workflow counts", () => {
	const plan = roadmapFixture();
	const page = shown(plan);
	assert.match(page, /outcomes ▰*▱* 0\/2 · 1 blocked +workflow ▰*▱* 1\/4 +⚠ 1 blocked/, "root outcomes and the workflow are two counts");
	assert.match(page, /│ ▶ 1\.1 +Build goals ·+ 1\/2 ▾/, "a nested roadmap is a branch with its own progress");
	assert.match(page, /│ │ ✔ 1\.1\.1 +Terminal viewer/);
	assert.match(page, /│ │ ⚠ 1\.1\.2 +Phone viewer blocked *\n[ │]*↳ Waiting for dependency/);
	assert.match(page, /○ 2 +Release/);
	assert.match(page, /here +1 Build/);
	assert.match(shown(undefined), /No roadmap published/);
	const milestones = shown({ ...plan, viewer: undefined });
	assert.match(milestones, /Update GatPi-Harness and \/reload/);
	assert.match(milestones, /▶ 1 +Build[\s\S]*○ 2 +Release/, "without nested detail the milestones are listed");
	assert.match(shown({ ...plan, lifecycle: "shelved" }), /lifecycle: shelved/);
	const viewer = plan.viewer!;
	assert.match(shown({ ...plan, viewer: { ...viewer, entries: [], totalEntries: 0 } }), /No roadmap items yet/);
	assert.match(shown({ ...plan, viewer: { ...viewer, totalEntries: 1000 } }), /showing first 5 of 1000 entries \(snapshot limit\)/);
	assert.match(shown({ ...plan, viewer: { ...viewer, entries: [{ ...viewer.entries[0], status: "verified-unsubstantiated" }] } }), /Build verified-unsubstantiated/, "a status keeps the publisher's word");
	const stale = withPlan(plan);
	stale.store.disconnect(stale.selected!.pid, true, stale.selected!.host);
	assert.match(strip(renderRoadmap(stale, 120, 40, roadmapState()).join("\n")), /last known · session disconnected or exited/);
});

test("a 300-entry roadmap opens at its current item with finished branches folded, and every count is its children's", () => {
	const plan = largeRoadmap();
	assert.equal(plan.viewer!.entries.length, 300);
	const ctx = withPlan(plan);
	for (const [width, height] of [[80, 24], [120, 40], [212, 50]]) {
		const lines = renderRoadmap(ctx, width, height, roadmapState());
		assert.ok(lines.length <= height - 1, `${width}×${height} fits the height`);
		for (const line of lines) assert.ok(visibleWidth(line) <= width, `${width}×${height}: ${strip(line)}`);
		const text = lines.map(strip);
		const cursor = text.findIndex((line) => /^▌ .*▶ 3\.1\.5\.1\.2 +Change step 2 of goal 3\.5/.test(line));
		assert.ok(cursor > 5, `${width}×${height}: the current item is in view, under the cursor`);
		assert.match(text[cursor + 1], /↳ ASan 16\/16/, "with its note");
		// A short terminal scrolls to the current item; a tall one also shows what came before it.
		if (height >= 40) assert.ok(text.some((line) => /✔ 1 +Authoritative.* 30\/30 ▸$/.test(line.trimEnd())), "a finished milestone is one folded row");
		assert.ok(!text.some((line) => / 1\.1 /.test(line)), "its 49 entries stay out of the way");
	}
	const raw = renderRoadmap(ctx, 150, 40, roadmapState()).join("\n");
	assert.ok(raw.includes(theme.working("✔")), "done is green");
	assert.ok(raw.includes(theme.accent("▶")), "active is blue");
	assert.ok(raw.includes(theme.muted("○")), "pending is plain");

	const tree = roadmapTree(plan);
	const check = (node: TreeNode): void => {
		if (!node.children.length) return assert.equal(node.total, 1);
		assert.equal(node.total, node.children.reduce((sum, child) => sum + child.total, 0), `${node.entry.path} counts its children`);
		assert.equal(node.done, node.children.reduce((sum, child) => sum + child.done, 0));
		node.children.forEach(check);
	};
	tree.roots.forEach(check);
	assert.equal(tree.roots.reduce((sum, root) => sum + root.total, 0), plan.total, "the leaves are the workflow's items");
	assert.equal(tree.current?.entry.path, "3.1.5.1.2");
	assert.deepEqual(tree.blocked.map((node) => node.entry.path), ["4.1.2"]);
	assert.deepEqual(nextNodes(tree, tree.current).slice(0, 3).map((node) => node.entry.path), ["3.1.5.1.3", "3.1.6", "3.1.7"], "what is next: later siblings, then the parents'");
	assert.deepEqual(focusNodes(tree, 5).map((node) => node.entry.path), ["3.1.5.1", "3.1.5.1.1", "3.1.5.1.2", "3.1.5.1.3", "4.1.2"], "five rows around the current item keep its parent, its neighbors and what is blocked");

	const folds = { chosen: new Map<string, boolean>(), finishedOpen: false };
	const folded = treeRows(tree, folds, "all");
	assert.ok(folded.length < 40, "the default view of 300 entries is a screenful");
	assert.ok(isFolded(tree, tree.roots[0], folds) && !isFolded(tree, tree.roots[2], folds));
	assert.equal(treeRows(tree, { ...folds, finishedOpen: true }, "all").length, folded.length + 98 + 16, "unfolding what is finished adds the entries of the two done milestones and of the done goals");
	assert.ok(treeRows(tree, folds, "open").every((row) => row.node.entry.status !== "done"), "the open filter leaves out what is finished");
	assert.deepEqual(treeRows(tree, folds, "blocked").map((row) => row.node.entry.path), ["4", "4.1", "4.1.2"], "the blocked filter keeps the way to each blocked item");
});

test("a plain reader wraps Unicode and long text, and follows a text that grows only while it is at the end", () => {
	const lines = Array.from({ length: 100 }, (_, index) => `Goal ${index + 1} 界 🧭 ${"long ".repeat(10)}`);
	let closed = false;
	const reader = new Reader({ title: "log", plain: true, keepPosition: true, text: () => lines.join("\n"), height: () => 15, keys: [["Esc", "close"]], onKey: () => { closed = true; } });
	for (const width of [20, 40, 80, 120]) {
		const frame = reader.render(width);
		assert.equal(frame.length, 15);
		for (const line of frame) assert(visibleWidth(line) <= width, `line exceeds ${width} columns`);
	}
	reader.handleInput("\x1b[F");
	assert.match(strip(reader.render(80).join("\n")), /Goal 100/);
	lines.push("Goal 101");
	assert.match(strip(reader.render(80).join("\n")), /Goal 101/, "at its end it follows");
	reader.handleInput("\x1b[5~");
	const scrolled = reader.render(80);
	lines.push("Goal 102");
	assert.deepEqual(reader.render(80).slice(1, -1), scrolled.slice(1, -1), "a growing text does not move a reader that was scrolled up");
	reader.handleInput("\x1b[H");
	assert.match(strip(reader.render(80).join("\n")), /Goal 1 /);
	reader.handleInput("\x1b");
	assert.equal(closed, true);
	const following = new Reader({ title: "log", plain: true, keepPosition: true, follow: true, text: () => lines.join("\n"), height: () => 15, keys: [], onKey: () => {} });
	assert.match(strip(following.render(80).join("\n")), /Goal 102/, "a reader asked to follow opens at the end");
});

test("reader titles strip terminal controls from session labels without adding terminal rows", () => {
	const reader = new Reader({ title: () => "session\x1b]52;c;c3ludGhldGlj\x07\nnext line", text: () => "synthetic data", height: () => 8, keys: [], onKey: () => {} });
	const lines = reader.render(80);
	assert.equal(lines.length, 8);
	for (const line of lines) {
		assert(!line.includes("\x1b]52;"), "session labels must not emit clipboard control sequences");
		assert(!line.includes("\n"), "session labels must not escape the header row");
		assert(!line.includes("\x07"));
	}
});

test("the roadmap page strips terminal control sequences and never interprets task markup", () => {
	const plan = roadmapFixture();
	plan.viewer!.entries[0].title = "\x1b[31m**literal**\x1b[0m\x1b]52;c;bad\x07";
	plan.viewer!.entries[3].notes = ["\x1b[2Jnote\x00"];
	plan.title = "title\x1b]0;stolen\x07\nsecond line";
	const output = renderRoadmap(withPlan(plan), 120, 40, roadmapState()).join("\n");
	assert(!output.includes("\x1b]"), "no operating system command reaches the terminal");
	assert(!output.includes("\x07") && !output.includes("\x00") && !output.includes("\x1b[2J"));
	assert.match(strip(output), /▶ 1 +\*\*literal\*\*/, "Markdown stays as it was written");
	assert.match(strip(output), /↳ note/);
	assert.match(strip(output), /title second line/, "a title stays on its line");
});

test("selected roadmap projection matches Android's actual fixture, stays out of overview and is sanitized", () => {
	const runtime = new ManagerRuntime();
	const plan = roadmapFixture();
	runtime.store.setState(11, { pid: 11, instanceId: "incarnation", sessionId: "session", cwd: "/project", phase: "idle", phaseSince: 1, lastEventAt: 1, usage: { direct: emptyUsage(), indirect: emptyUsage() }, usageMinutes: [], tools: [], timeline: [], models: [], asks: [], prompts: [], slashCommands: [
		{ name: "model", description: "Switch the session's model", argumentHint: "<provider/modelId>", source: "builtin" },
		{ name: "skill:commit", description: "Commit work", source: "skill" },
	], plan });
	const sessions = new Sessions(runtime);
	const overview = sessions.overview()[0];
	assert(!("roadmap" in overview));
	assert(!JSON.stringify(overview).includes("Waiting for dependency"));
	const detail = sessions.detail(overview.id);
	assert.deepEqual(detail, JSON.parse(readFileSync(new URL("../api/fixtures/roadmap.json", import.meta.url), "utf8")));
	plan.viewer!.entries[0].notes = ["\x1b[31mred\x1b[0m\x00"];
	assert.deepEqual(sessions.detail(overview.id).roadmap?.entries[0].notes, ["red"]);
	// Paths are structural identifiers, not preview text: valid deeply nested
	// publisher paths must reach Android unchanged rather than ending in a dot.
	const deepPath = Array.from({ length: 91 }, () => "1").join(".");
	plan.viewer!.entries[0].path = deepPath;
	assert.equal(sessions.detail(overview.id).roadmap?.entries[0].path, deepPath);
	delete plan.viewer;
	assert.equal(sessions.detail(overview.id).roadmap, null, "missing detail is not an invented empty roadmap");
});
