// Builds dist/: the sources of src/ with their types already stripped.
//
// Node strips the types of a .ts file when it loads it, with a compiler that then stays in the
// process for good: about 20 MB in a dashboard that runs for days. This runs the same stripping
// ahead of time. The output is the text Node itself would have compiled, so every position, and
// with it every line of a stack trace, is that of the source; only references to other sources
// change, from `.ts` to `.js`.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** In the build directory, written when a build starts: a source that is newer needs a rebuild. */
export const STAMP = ".built";

/** A relative source named by an import or export: `from "./x.ts"`, `import "./x.ts"`, `import("./x.ts")`. */
const IMPORTED = /(\b(?:from|import)\s*\(?\s*")(\.{1,2}\/[^"\n]+)\.ts(?=")/g;
/** A relative source named as a file, for a child process: `new URL("./x.ts", import.meta.url)`. */
const BESIDE = /(\bnew URL\(\s*")(\.{1,2}\/[^"\n]+)\.ts(?="\s*,\s*import\.meta\.url\b)/g;
/** Any other quoted relative `.ts` path would still name a source at run time. */
const UNBUILT = /(["'`])\.{1,2}\/[^"'`\n]*\.ts\1/;

/** `source`, the text of `file`, with its types stripped and its references to sources of `sourceDir` naming their builds. */
function strip(source: string, file: string, sourceDir: string): string {
	const reference = (_match: string, before: string, path: string) => {
		const target = resolve(dirname(file), `${path}.ts`);
		if (relative(sourceDir, target).startsWith("..") || !existsSync(target)) throw new Error(`${file}: ${path}.ts is not a source in ${sourceDir}`);
		return `${before}${path}.js`;
	};
	const built = stripTypeScriptTypes(source).replace(IMPORTED, reference).replace(BESIDE, reference);
	const unbuilt = UNBUILT.exec(built);
	if (unbuilt) throw new Error(`${file}: ${unbuilt[0]} names a source in a way the build does not rewrite`);
	return built;
}

/** Builds every `.ts` file of `sourceDir` into `outDir`, replacing what was there only once all of it is built. */
export function build(sourceDir: string, outDir: string): void {
	const next = `${outDir}.${process.pid}.tmp`;
	rmSync(next, { recursive: true, force: true });
	mkdirSync(next, { recursive: true });
	try {
		writeFileSync(join(next, STAMP), "");
		for (const name of readdirSync(sourceDir, { recursive: true, encoding: "utf8" })) {
			if (!name.endsWith(".ts")) continue;
			const file = join(sourceDir, name);
			const target = join(next, `${name.slice(0, -".ts".length)}.js`);
			mkdirSync(dirname(target), { recursive: true });
			writeFileSync(target, strip(readFileSync(file, "utf8"), file, sourceDir));
		}
	} catch (error) {
		rmSync(next, { recursive: true, force: true });
		throw error;
	}
	const previous = `${outDir}.${process.pid}.old`;
	if (existsSync(outDir)) renameSync(outDir, previous);
	renameSync(next, outDir);
	rmSync(previous, { recursive: true, force: true });
}

if (import.meta.main) {
	const root = dirname(dirname(fileURLToPath(import.meta.url)));
	build(join(root, "src"), join(root, "dist"));
}
