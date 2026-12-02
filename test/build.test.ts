import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { build, STAMP } from "../scripts/build.ts";
import { posixTest } from "./platform.ts";

const test = posixTest("the launcher is executed through its POSIX shebang");

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SRC = join(ROOT, "src");

/** A directory that packages and `"type": "module"` resolve in as they do in the repository, removed after the test. */
function tree(t: TestContext): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-dash-build-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	copyFileSync(join(ROOT, "package.json"), join(dir, "package.json"));
	symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"));
	return dir;
}

function filesOf(dir: string, extension: string): string[] {
	return readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(extension)).map((name) => name.slice(0, -extension.length)).sort();
}

/** The relative modules a JavaScript text imports, as TypeScript's scanner (not the build's own patterns) finds them. */
function imports(javascript: string): string[] {
	return ts.preProcessFile(javascript, true, true).importedFiles.map((file) => file.fileName).filter((name) => name.startsWith("."));
}

test("the build is the text Node compiles from each source, with only its references to sources renamed", (t) => {
	const out = join(tree(t), "dist");
	build(SRC, out);
	const names = filesOf(SRC, ".ts");
	assert.ok(names.includes("dashboard/main"));
	assert.deepEqual(filesOf(out, ".js"), names, "one build per source and nothing else");
	for (const name of names) {
		// What Node's own loader compiles for a .ts file (it adds only a sourceURL comment).
		const stripped = stripTypeScriptTypes(readFileSync(join(SRC, `${name}.ts`), "utf8"));
		const built = readFileSync(join(out, `${name}.js`), "utf8");
		assert.equal(built.length, stripped.length, `${name}: every position is the source's`);
		let renamed = 0;
		for (let index = 0; index < stripped.length; index++) {
			if (built[index] === stripped[index]) continue;
			assert.deepEqual([stripped.slice(index - 1, index + 3), built.slice(index - 1, index + 3)], ['.ts"', '.js"'], `${name}: offset ${index}`);
			renamed++;
		}
		const imported = imports(stripped);
		const forked = [...stripped.matchAll(/new URL\("(\.[^"]+)", import\.meta\.url\)/g)].map((match) => match[1]).filter((path) => path.endsWith(".ts"));
		assert.equal(renamed, imported.length + forked.length, `${name}: nothing but a reference to a source is renamed`);
		const references = [...imported, ...forked].map((path) => path.replace(/\.ts$/, ".js"));
		assert.deepEqual(imports(built), references.slice(0, imported.length), `${name}: every import names a build`);
		for (const reference of references) assert.ok(existsSync(resolve(dirname(join(out, name)), reference)), `${name}: ${reference} is built`);
	}
});

test("a built program runs without Node's TypeScript stripper", (t) => {
	const out = join(tree(t), "dist");
	build(SRC, out);
	// The dashboard's entry prints its help and returns; the exit status says whether the stripper was loaded meanwhile.
	const run = (entry: string) => spawnSync(process.execPath, ["--input-type=module", "-e", `process.argv.push("--help"); await import(${JSON.stringify(pathToFileURL(entry).href)}); process.exitCode = process.moduleLoadList.some((name) => name.includes("amaro")) ? 3 : 0;`], { encoding: "utf8", timeout: 30_000 });
	const fromSources = run(join(SRC, "dashboard/main.ts"));
	assert.equal(fromSources.status, 3, `run from the sources, Node loads its stripper (or this check no longer detects it): ${fromSources.stderr}`);
	const fromBuild = run(join(out, "dashboard/main.js"));
	assert.equal(fromBuild.status, 0, fromBuild.stderr);
	assert.equal(fromBuild.stdout, fromSources.stdout, "and it is the same program");
	assert.match(fromBuild.stdout, /^pi-dash — dashboard and manager/);
});

test("pi-dash builds before it starts when the build is missing or a source is newer, and only then", (t) => {
	const root = tree(t);
	const main = join(root, "src/dashboard/main.ts");
	const extra = join(root, "src/dashboard/ui/extra.ts");
	for (const dir of ["bin", "scripts", "src/dashboard/ui"]) mkdirSync(join(root, dir), { recursive: true });
	copyFileSync(join(ROOT, "bin/pi-dash"), join(root, "bin/pi-dash"));
	copyFileSync(join(ROOT, "scripts/build.ts"), join(root, "scripts/build.ts"));
	const program = (greeting: string) => `import { name } from "./ui/extra.ts";\nconst greeting: string = ${JSON.stringify(greeting)};\nconsole.log(greeting, name, ...process.argv.slice(2));\n`;
	writeFileSync(main, program("hello"));
	writeFileSync(extra, `export const name: string = "pi-dash";\n`);
	const start = (...args: string[]) => {
		const result = spawnSync(join(root, "bin/pi-dash"), args, { encoding: "utf8", timeout: 30_000 });
		assert.equal(result.status, 0, result.stderr);
		return result.stdout;
	};
	const builtAt = () => statSync(join(root, "dist", STAMP)).mtimeMs;

	assert.equal(start("a", "b c"), "hello pi-dash a b c\n", "the first start builds, then passes its arguments on");
	const first = builtAt();
	assert.equal(start(), "hello pi-dash\n");
	assert.equal(builtAt(), first, "a current build is not rebuilt");

	writeFileSync(main, program("changed"));
	assert.equal(start(), "changed pi-dash\n", "a changed source is rebuilt before the start");
	const second = builtAt();
	assert.ok(second > first);

	// A source that is gone leaves no build behind; its directory is what is newer.
	writeFileSync(main, `console.log("alone");\n`);
	rmSync(extra);
	assert.equal(start(), "alone\n");
	assert.equal(existsSync(join(root, "dist/dashboard/ui/extra.js")), false);

	writeFileSync(main, `const broken: = 1;\n`);
	const failed = spawnSync(join(root, "bin/pi-dash"), [], { encoding: "utf8", timeout: 30_000 });
	assert.notEqual(failed.status, 0, "a source that cannot be built stops the start");
	assert.equal(failed.stdout, "", "rather than running the previous build");
});
