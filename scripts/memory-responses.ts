// Recovers the text of the assistant turns GatPi-Harness remembers only as hashes, from pi's session logs, the
// way the memories page does (src/manager/memory/responses.ts), and reports how much of each project's turns it
// finds. Every log under the session directory is read in full, without the page's cache, so the report is about
// the logs as they are now. Per project: its turns and how many have their text back, which session directories
// had them (a moved project's turns are in the directory of its old path), the turns not found by day, and a few
// recovered texts, each checked against the size the harness kept of it and found again by searching its words.
// Nothing is written. Exits 1 when a recovered text does not fit what the harness kept, or search misses it.
// usage: node scripts/memory-responses.ts [--samples N] [--sessions DIR] <project>...
import { basename, dirname, join, resolve } from "node:path";
import { readMemory } from "../src/manager/memory/entries.ts";
import { MEMORY_WINDOW_MAX, queryMemories } from "../src/manager/memory/query.ts";
import { ResponseIndex } from "../src/manager/memory/responses.ts";
import { agentDir } from "../src/manager/recovery.ts";

const USAGE = "usage: node scripts/memory-responses.ts [--samples N] [--sessions DIR] <project>...";
const args = process.argv.slice(2);
let samples = 3;
let sessionRoot = join(agentDir(), "sessions");
const projects: string[] = [];
for (let index = 0; index < args.length; index++) {
	const arg = args[index];
	if (arg === "--samples") samples = Number(args[++index]);
	else if (arg === "--sessions") sessionRoot = resolve(args[++index] ?? "");
	else if (arg.startsWith("-")) throw new Error(USAGE);
	else projects.push(resolve(arg));
}
if (!projects.length || !Number.isSafeInteger(samples) || samples < 0) throw new Error(USAGE);

const index = new ResponseIndex({ sessionRoot });
const started = performance.now();
index.scanNow();
console.log(`Read the session logs under ${sessionRoot} in ${((performance.now() - started) / 1000).toFixed(1)} s.\n`);

/** Words of a text that a search for it can use: distinctive ones, longest first. */
function searchWords(text: string): string {
	const words = [...new Set(text.toLowerCase().match(/[a-z0-9_]{7,}/g) ?? [])];
	return words.sort((a, b) => b.length - a.length).slice(0, 4).join(" ");
}

const day = (at: number) => new Date(at).toISOString().slice(0, 10);
const percent = (part: number, whole: number) => (whole ? `${((100 * part) / whole).toFixed(1)}%` : "—");
const indent = (text: string) => text.split("\n").map((line) => `      │ ${line}`).join("\n");
let failed = false;

for (const project of projects) {
	console.log(`══ ${project}`);
	const memory = readMemory(project);
	if (!memory) {
		console.log("   GatPi-Harness keeps no memory here.\n");
		continue;
	}
	const turns = memory.entries.filter((entry) => entry.response);
	const found = turns.map((entry) => ({ entry, response: entry.response!, log: index.find(entry.response!.sha256) }));
	const recovered = found.filter((turn) => turn.log);
	console.log(`   ${memory.entries.length} memories, ${turns.length} of them assistant turns kept as a hash.`);
	console.log(`   Text recovered for ${recovered.length} of ${turns.length} turns (${percent(recovered.length, turns.length)}).`);

	const misfits = recovered.filter(({ response, log }) => log!.text.length !== response.chars || log!.text.split(/\r?\n/).length !== response.lines || Buffer.byteLength(log!.text) !== response.bytes);
	console.log(`   Recovered texts whose characters, lines and bytes differ from what the harness kept: ${misfits.length}.`);
	if (misfits.length) failed = true;

	const byDirectory = new Map<string, number>();
	for (const { log } of recovered) byDirectory.set(basename(dirname(log!.path)), (byDirectory.get(basename(dirname(log!.path))) ?? 0) + 1);
	if (byDirectory.size) {
		console.log("   Found in the session directories:");
		for (const [directory, count] of [...byDirectory].sort((a, b) => b[1] - a[1])) console.log(`     ${String(count).padStart(6)}  ${directory}`);
	}
	const missing = found.filter((turn) => !turn.log);
	if (missing.length) {
		const byDay = new Map<string, number>();
		for (const { entry } of missing) byDay.set(day(entry.createdAt), (byDay.get(day(entry.createdAt)) ?? 0) + 1);
		console.log("   Not in any session log (the page shows their size), by the day they were written:");
		for (const [date, count] of [...byDay].sort()) console.log(`     ${String(count).padStart(6)}  ${date}`);
	}

	// Spread over the project's history, among turns with words enough to search them by: the oldest, the newest, and those between.
	const searchable = recovered.filter(({ log }) => searchWords(log!.text).split(" ").length >= 3);
	const picked = Math.min(samples, searchable.length);
	for (let sample = 0; sample < picked; sample++) {
		const { entry, response, log } = searchable[picked === 1 ? 0 : Math.round((sample * (searchable.length - 1)) / (picked - 1))];
		const words = searchWords(log!.text);
		const page = queryMemories(project, { mode: "find", text: words, filters: {}, sort: "newest", offset: 0, limit: MEMORY_WINDOW_MAX }, Date.now(), index);
		const row = page.rows.find((item) => item.id === entry.id);
		const searched = row?.response?.text !== undefined ? `found among ${page.matched}` : page.matched > MEMORY_WINDOW_MAX ? `${page.matched} match, more than a page` : "NOT FOUND";
		if (searched === "NOT FOUND") failed = true;
		console.log(`\n   ── ${entry.id} · ${new Date(entry.createdAt).toISOString()} · ${response.chars} chars · ${response.lines} lines`);
		console.log(`      kept:   ${entry.content}`);
		console.log(`      log:    ${log!.path.slice(sessionRoot.length + 1)}`);
		console.log(`      search: "${words}" → ${searched}`);
		console.log(indent(log!.text));
	}
	console.log("");
}
index.close();
if (failed) process.exitCode = 1;
