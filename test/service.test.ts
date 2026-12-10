import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { installService, renderUnit, UNIT, type UnitValues } from "../src/server/service.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TEMPLATE = readFileSync(join(ROOT, "config", UNIT), "utf8");
const VALUES: UnitValues = { node: process.execPath, server: join(ROOT, "bin", "pi-dash-server"), args: [], path: "/usr/local/bin:/usr/bin", agentDir: "/home/me/.pi/agent" };

function tempDir(t: TestContext): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-dash-service-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

/** The words of one `Key=` line of a unit, unquoted the way systemd reads them. */
function words(unit: string, key: string): string[] {
	const line = unit.split("\n").find((text) => text.startsWith(`${key}=`));
	assert.ok(line, `${key}= is in the unit`);
	return [...line.slice(key.length + 1).matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((match) => match[1].replace(/\\(.)/g, "$1").replace(/%%/g, "%").replace(/\$\$/g, "$"));
}

test("the unit starts this install: every path it names exists and no placeholder is left", () => {
	const unit = renderUnit(TEMPLATE, VALUES);
	assert.doesNotMatch(unit, /@[A-Z_]+@/);
	const [node, server, action] = words(unit, "ExecStart");
	assert.deepEqual([node, server, action], [process.execPath, join(ROOT, "bin", "pi-dash-server"), "serve"]);
	assert.ok(existsSync(node) && existsSync(server));
	assert.ok(unit.includes('Environment="PATH=/usr/local/bin:/usr/bin"'));
	assert.ok(unit.includes('Environment="PI_CODING_AGENT_DIR=/home/me/.pi/agent"'));
});

test("a path with a space, a percent sign, a dollar sign or a quote reaches systemd as one word", () => {
	const awkward = { ...VALUES, node: "/opt/my node/bin/node", server: '/srv/50% "off"/$HOME/pi-dash-server', args: ["--dir", "/etc/pi dash"] };
	const unit = renderUnit(TEMPLATE, awkward);
	assert.deepEqual(words(unit, "ExecStart"), [awkward.node, awkward.server, "--dir", "/etc/pi dash", "serve"]);
	assert.ok(unit.includes('"/srv/50%% \\"off\\"/$$HOME/pi-dash-server"'), "systemd would otherwise expand %o and $HOME");
});

test("an unknown placeholder in the template is an error, not text in the unit", () => {
	assert.throws(() => renderUnit("ExecStart=@EXEC_START@\nUser=@USER@\n", VALUES), /unknown placeholder @USER@/);
});

test("installing writes the unit, enables it and starts it with the new definition", (t) => {
	const file = join(tempDir(t), "systemd", "user", UNIT);
	const ran: string[] = [];
	const run = (command: string, args: readonly string[]) => { ran.push([command, ...args].join(" ")); return command === "loginctl" ? "yes\n" : ""; };
	const notes = installService({ values: VALUES, replace: false, file, run });
	assert.equal(readFileSync(file, "utf8"), renderUnit(TEMPLATE, VALUES));
	assert.deepEqual(ran.slice(0, 3), ["systemctl --user daemon-reload", `systemctl --user enable ${UNIT}`, `systemctl --user restart ${UNIT}`]);
	assert.equal(notes.length, 1, "a lingering account needs no further step");
	assert.match(notes[0], /^Wrote /);
	// The same install again changes nothing on disk.
	assert.match(installService({ values: VALUES, replace: false, file, run })[0], /^Kept /);
});

test("a unit that differs is kept unless --replace is given", (t) => {
	const file = join(tempDir(t), UNIT);
	writeFileSync(file, "[Service]\nExecStart=/usr/bin/node /home/me/dev/GatPi-Fleet/src/server/main.ts serve\n");
	const ran: string[] = [];
	const run = (command: string, args: readonly string[]) => { ran.push([command, ...args].join(" ")); return "yes\n"; };
	assert.throws(() => installService({ values: VALUES, replace: false, file, run }), /exists and differs.*--replace/);
	assert.deepEqual(ran, [], "nothing is reloaded for a unit that was not written");
	assert.match(readFileSync(file, "utf8"), /GatPi-Fleet\/src\/server\/main\.ts/);
	installService({ values: VALUES, replace: true, file, run });
	assert.equal(readFileSync(file, "utf8"), renderUnit(TEMPLATE, VALUES));
});

test("without lingering the user is told the gateway stops at logout, and how to keep it", (t) => {
	const file = join(tempDir(t), UNIT);
	const off = installService({ values: VALUES, replace: false, file, run: (command) => (command === "loginctl" ? "no\n" : "") });
	assert.match(off[1], /Lingering is off.*loginctl enable-linger/);
	const unknown = installService({ values: VALUES, replace: false, file, run: (command) => { if (command === "loginctl") throw new Error("no loginctl"); return ""; } });
	assert.match(unknown[1], /Lingering is unknown/);
});
