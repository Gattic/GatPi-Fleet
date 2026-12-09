// Where one entry point of pi-dash is on this install. A checkout and a host's copy have the
// sources, which Node runs as they are. The npm package has only dist/, their build: it is
// installed under node_modules, where Node refuses to strip types.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

/** The module to import for entry `name`, such as `hosts/main`. */
export function entry(name) {
	const source = join(root, "src", `${name}.ts`);
	return pathToFileURL(existsSync(source) ? source : join(root, "dist", `${name}.js`)).href;
}
