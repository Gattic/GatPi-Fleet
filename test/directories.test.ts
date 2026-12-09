import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, parse } from "node:path";
import { test } from "node:test";
import { DIRECTORIES_MAX, expandDirectory, folderName, listDirectories } from "../src/manager/actions/directories.ts";
import { posixTest } from "./platform.ts";

const posix = posixTest("the fixture has symbolic links and a name with a control character");

posix("a folder's listing names its subdirectories and links to them, hidden ones last, and never a file", (t) => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-dash-directories-")));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const work = join(root, "work");
	for (const name of ["beta", "Alpha", "proj10", "proj2", ".hidden", "bad\x1b[31mname"]) mkdirSync(join(work, name), { recursive: true });
	writeFileSync(join(work, "notes.txt"), "");
	symlinkSync(join(root, "work", "beta"), join(work, "link"));
	symlinkSync(join(root, "nothing"), join(work, "dangling"));
	symlinkSync(join(work, "notes.txt"), join(work, "file-link"));

	assert.deepEqual(listDirectories(work), { path: work, parent: root, directories: ["Alpha", "beta", "link", "proj2", "proj10", ".hidden"], truncated: false });
	// Through a link the folder is the one it leads to, so its parent is that folder's.
	assert.deepEqual(listDirectories(join(work, "link")), { path: join(work, "beta"), parent: work, directories: [], truncated: false });
	const top = parse(root).root;
	assert.equal(listDirectories(top).parent, null, "a root has no parent");

	assert.throws(() => listDirectories(join(root, "absent")), { message: `${join(root, "absent")} does not exist` });
	assert.throws(() => listDirectories(join(work, "notes.txt")), { message: `${join(work, "notes.txt")} is not a directory` });
	assert.throws(() => listDirectories("work"), { message: "work is not an absolute path" });
});

posix("~ is the home directory, alone or before a path, and nothing else is", (t) => {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "pi-dash-home-")));
	const previous = process.env.HOME;
	process.env.HOME = home;
	t.after(() => {
		process.env.HOME = previous;
		rmSync(home, { recursive: true, force: true });
	});
	mkdirSync(join(home, "code", "one"), { recursive: true });
	assert.equal(expandDirectory("~"), home);
	assert.equal(expandDirectory("~/code"), join(home, "code"));
	assert.deepEqual(listDirectories("~/code"), { path: join(home, "code"), parent: home, directories: ["one"], truncated: false });
	assert.throws(() => expandDirectory("~code"), /not an absolute path/, "another user's home is not expanded");
});

test("a listing stops at its limit and says that it did", (t) => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-dash-many-")));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	for (let index = 0; index <= DIRECTORIES_MAX; index++) mkdirSync(join(root, `d${index}`));
	const listing = listDirectories(root);
	assert.deepEqual([listing.directories.length, listing.truncated, listing.directories[0], listing.directories.at(-1)], [DIRECTORIES_MAX, true, "d0", `d${DIRECTORIES_MAX - 1}`]);
	assert.equal(listing.parent, dirname(root));
});

test("a new folder has one name, not a path", () => {
	assert.equal(folderName("  my project "), "my project");
	assert.equal(folderName(".config"), ".config");
	for (const [name, reason] of [["", /needs a name/], ["   ", /needs a name/], [".", /not a folder name/], ["..", /not a folder name/], ["a/b", /cannot contain \/ or \\/], ["a\\b", /cannot contain \/ or \\/], ["../up", /cannot contain/], ["a\nb", /control characters/]] as const) {
		assert.throws(() => folderName(name), reason, JSON.stringify(name));
	}
});
