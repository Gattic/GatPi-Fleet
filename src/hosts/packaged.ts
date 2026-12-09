// pi-dash as part of the @gattic/gatpi npm package. Such an install has nothing to copy to a host:
// the host installs the same package version from the registry, which also gives it pi and the
// harness, and it keeps its own logins.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const PACKAGE = "@gattic/gatpi";
/** The package's command on a host, relative to its home (ssh's working directory). */
export const REMOTE_COMMAND = ".local/bin/gatpi";

export const NODE_HELP = `it needs Node.js 22.19 or newer. Without sudo, on that host:
  curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
  . ~/.nvm/nvm.sh && nvm install 22`;

/** The version of the npm package the pi-dash in `root` is part of; undefined in a checkout or a copied install. */
export function packagedVersion(root: string): string | undefined {
	let manifest: { name?: unknown; version?: unknown };
	// The package carries pi-dash in a directory of its own, one level down.
	try {
		manifest = JSON.parse(readFileSync(join(root, "..", "package.json"), "utf8")) as typeof manifest;
	} catch {
		return undefined;
	}
	if (manifest.name !== PACKAGE) return undefined;
	// The version becomes part of a command line on the host.
	if (typeof manifest.version !== "string" || !/^[0-9A-Za-z][0-9A-Za-z.+-]*$/.test(manifest.version)) throw new Error(`${PACKAGE}: unusable version ${JSON.stringify(manifest.version)}`);
	return manifest.version;
}

/**
 * The shell script that installs `version` on a host and makes it the one in use there, whether
 * the host has an older version or none. `findNode` is the text of bin/node.sh. Exit status 127
 * means the host has no usable Node.js.
 */
export function installScript(findNode: string, version: string): string {
	return `${findNode}\nfind_node || exit 127\nexec npx --yes ${PACKAGE}@${version} init --yes\n`;
}
