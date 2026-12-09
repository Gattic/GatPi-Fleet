// pi-dash as the @gattic/gatpi npm package carries it: the files package-files.json names, with the
// build in place of the sources, under node_modules, where Node refuses to strip types.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "../scripts/build.ts";
import { installScript, PACKAGE, packagedVersion } from "../src/hosts/packaged.ts";
import { RELAY_VERSION } from "../src/relay/protocol.ts";
import { posixTest } from "./platform.ts";

const test = posixTest("the launchers are executed through their POSIX shebangs");

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MANIFEST = JSON.parse(readFileSync(join(ROOT, "package-files.json"), "utf8")) as { build: string[]; files: string[]; packageJson: Record<string, unknown> };
/** What the build command of the manifest produces; everything else it names is tracked. */
const BUILT = "dist";

/** The packaged tree, in a directory whose path has a `node_modules` segment. */
function packaged(t: TestContext): string {
	const top = mkdtempSync(join(tmpdir(), "pi-dash-packaged-"));
	t.after(() => rmSync(top, { recursive: true, force: true }));
	const root = join(top, "node_modules", "@gattic", "gatpi", "fleet");
	mkdirSync(root, { recursive: true });
	for (const file of MANIFEST.files) {
		if (file === BUILT) build(join(ROOT, "src"), join(root, BUILT));
		else { mkdirSync(dirname(join(root, file)), { recursive: true }); cpSync(join(ROOT, file), join(root, file), { recursive: true }); }
	}
	const { name, version, type, dependencies } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
	writeFileSync(join(root, "package.json"), JSON.stringify({ name, version, type, dependencies, ...MANIFEST.packageJson }));
	// The package bundles pi-dash's dependencies and pi's own packages beside it; here they are the repository's.
	symlinkSync(join(ROOT, "node_modules"), join(dirname(root), "node_modules"));
	return root;
}

test("the manifest names files of the repository, and nothing that only development needs", () => {
	assert.deepEqual(MANIFEST.build, ["node", "scripts/build.ts"]);
	for (const file of MANIFEST.files) {
		if (file !== BUILT) assert.ok(existsSync(join(ROOT, file)), `${file} exists`);
		assert.doesNotMatch(file, /^(test|android|screenshots|api|src|node_modules)(\/|$)/, `${file} is not development material or a source`);
	}
	assert.ok(MANIFEST.files.includes(BUILT), "the build is shipped in place of the sources");
});

test("the packaged tree has no source for Node to strip, and its bridge is the built one", (t) => {
	const root = packaged(t);
	assert.ok(!existsSync(join(root, "src")));
	const bridge = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { pi: { extensions: string[] } }).pi.extensions;
	assert.deepEqual(bridge, ["./dist/bridge/index.js"]);
	for (const entry of bridge) assert.ok(existsSync(join(root, entry)), `${entry} is in the package`);
	// What the build refers to outside dist/ is shipped too.
	for (const file of ["config/screenrc", "config/pi-dash-server.service", "scripts/session-host.mjs"]) assert.ok(existsSync(join(root, file)), file);
});

test("every command of the packaged tree starts under node_modules", (t) => {
	const root = packaged(t);
	const home = dirname(root);
	const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_CACHE_HOME: join(home, "cache"), XDG_RUNTIME_DIR: join(home, "run"), PI_CODING_AGENT_DIR: join(home, "agent") };
	for (const [command, expected] of [["pi-dash-host", /remote hosts whose pi sessions pi-dash shows/], ["pi-dash-server", /authenticated intranet session gateway/]] as const) {
		const result = spawnSync(join(root, "bin", command), ["--help"], { encoding: "utf8", env });
		assert.equal(result.status, 0, `${command} --help: ${result.stderr}`);
		assert.match(result.stdout, expected);
	}
	// The dashboard needs a terminal. It can only say so once its build has loaded, with no build script to run first.
	const dash = spawnSync(join(root, "bin", "pi-dash"), [], { encoding: "utf8", env, input: "" });
	assert.match(dash.stderr, /needs an interactive terminal/, dash.stderr);
});

test("the packaged relay greets", async (t) => {
	const root = packaged(t);
	const home = dirname(root);
	const bin = join(home, "fake-bin");
	mkdirSync(bin);
	writeFileSync(join(bin, "screen"), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "Screen version 4.09.01 (GNU)"; fi\nexit 0\n', { mode: 0o700 });
	mkdirSync(join(home, "run", "pi-dash"), { recursive: true, mode: 0o700 });
	const relay = spawn(join(root, "bin", "pi-dash-relay"), [], {
		stdio: ["pipe", "pipe", "pipe"],
		// SHELL is plain sh, so the login PATH the relay asks for is this one rather than the developer's.
		env: { HOME: home, SHELL: "/bin/sh", PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, XDG_RUNTIME_DIR: join(home, "run"), XDG_CONFIG_HOME: join(home, "config"), XDG_CACHE_HOME: join(home, "cache"), PI_CODING_AGENT_DIR: join(home, "agent") },
	});
	t.after(() => relay.kill());
	let stderr = "";
	relay.stderr.on("data", (chunk) => { stderr += chunk; });
	const line = await new Promise<string>((resolve, reject) => {
		let text = "";
		relay.stdout.on("data", (chunk) => { text += chunk; if (text.includes("\n")) resolve(text.slice(0, text.indexOf("\n"))); });
		relay.on("exit", (code) => reject(new Error(`the relay exited with ${code}: ${stderr}`)));
	});
	const hello = JSON.parse(line) as { type: string; version: number };
	assert.deepEqual([hello.type, hello.version], ["hello", RELAY_VERSION]);
});

/** A directory with only the commands node.sh itself uses, so whether a Node.js is found is the test's choice. */
function plainTools(dir: string): string {
	mkdirSync(dir, { recursive: true });
	for (const tool of ["tail", "ls", "sort", "dirname"]) {
		const found = spawnSync("/bin/sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
		symlinkSync(found, join(dir, tool));
	}
	return dir;
}

test("this pi-dash is part of the npm package only when the directory above it is that package", (t) => {
	const top = mkdtempSync(join(tmpdir(), "pi-dash-packaged-version-"));
	t.after(() => rmSync(top, { recursive: true, force: true }));
	const fleet = join(top, "fleet");
	mkdirSync(fleet);
	assert.equal(packagedVersion(fleet), undefined, "a checkout has no package above it");
	writeFileSync(join(top, "package.json"), JSON.stringify({ name: "some-monorepo", version: "1.0.0" }));
	assert.equal(packagedVersion(fleet), undefined, "another package above it is not ours");
	writeFileSync(join(top, "package.json"), JSON.stringify({ name: PACKAGE, version: "1.4.0-next.2" }));
	assert.equal(packagedVersion(fleet), "1.4.0-next.2");
	writeFileSync(join(top, "package.json"), JSON.stringify({ name: PACKAGE, version: "1.0.0; rm -rf ~" }));
	assert.throws(() => packagedVersion(fleet), /unusable version/, "a version is never passed to a host's shell unchecked");
	assert.equal(packagedVersion(ROOT), undefined, "this repository is a checkout");
});

test("a host installs the package with the Node.js that node.sh finds, and says when it has none", (t) => {
	const home = mkdtempSync(join(tmpdir(), "pi-dash-host-install-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const tools = plainTools(join(home, "tools"));
	const script = installScript(readFileSync(join(ROOT, "bin", "node.sh"), "utf8"), "1.4.0");
	// The login shell of this "host" reports a PATH without Node.js.
	const shell = join(home, "login-shell");
	writeFileSync(shell, `#!/bin/sh\nprintf '\\n%s\\n' ${JSON.stringify(tools)}\n`, { mode: 0o700 });
	const host = (path: string) => spawnSync("/bin/sh", ["-c", script], { encoding: "utf8", env: { HOME: home, SHELL: shell, PATH: path } });

	assert.equal(host(tools).status, 127, "no Node.js on PATH or under ~/.nvm");

	// A Node.js under ~/.nvm is found, and npx beside it runs with that directory first on PATH.
	const nvm = join(home, ".nvm", "versions", "node", "v22.19.0", "bin");
	mkdirSync(nvm, { recursive: true });
	symlinkSync(process.execPath, join(nvm, "node"));
	writeFileSync(join(nvm, "npx"), `#!/bin/sh\nprintf '%s\\n' "$*" > ${JSON.stringify(join(home, "npx-args"))}\nprintf '%s\\n' "$PATH" > ${JSON.stringify(join(home, "npx-path"))}\n`, { mode: 0o700 });
	const installed = host(tools);
	assert.equal(installed.status, 0, installed.stderr);
	assert.equal(readFileSync(join(home, "npx-args"), "utf8").trim(), `--yes ${PACKAGE}@1.4.0 init --yes`);
	assert.ok(readFileSync(join(home, "npx-path"), "utf8").startsWith(`${nvm}:`), "the found Node.js is first on PATH");
});
