// A machine's folders, for choosing where a new project starts: one pi has not run in yet, or a new one.
import { type Dirent, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, sep } from "node:path";

/** Subdirectories one listing names at most. */
export const DIRECTORIES_MAX = 1000;

export interface DirectoryListing {
	/** The directory itself: absolute, with symbolic links resolved. */
	path: string;
	/** The directory it is in; null for a root. */
	parent: string | null;
	/** Its subdirectories by name, hidden ones last. */
	directories: string[];
	/** Whether it has more subdirectories than are named. */
	truncated: boolean;
}

const CONTROL = /[\x00-\x1f\x7f-\x9f]/;

/** `path` as a directory of this machine: a leading `~` is the home directory. A relative path names nothing here. */
export function expandDirectory(path: string): string {
	const home = path === "~" || path.startsWith("~/") || path.startsWith(`~${sep}`);
	const expanded = home ? join(homedir(), path.slice(1)) : path;
	if (!isAbsolute(expanded)) throw new Error(`${path} is not an absolute path`);
	return expanded;
}

/** `name` as the name of a new folder: one name in the chosen directory, never a path. Throws the reason it cannot be one. */
export function folderName(name: string): string {
	const trimmed = name.trim();
	if (!trimmed) throw new Error("A folder needs a name");
	if (trimmed === "." || trimmed === "..") throw new Error(`${trimmed} is not a folder name`);
	if (/[/\\]/.test(trimmed)) throw new Error("A folder name cannot contain / or \\");
	if (CONTROL.test(trimmed)) throw new Error("A folder name cannot contain control characters");
	return trimmed;
}

function isDirectory(path: string): boolean {
	try {
		return statSync(path).isDirectory();
	} catch {
		// A link to nothing, or into a directory that cannot be read.
		return false;
	}
}

/** The subdirectories of `path`, links to directories included. Files are never named. */
export function listDirectories(path: string): DirectoryListing {
	const expanded = expandDirectory(path);
	let dir: string;
	let entries: Dirent[];
	try {
		dir = realpathSync(expanded);
		entries = readdirSync(dir, { withFileTypes: true });
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT") throw new Error(`${path} does not exist`);
		if (code === "ENOTDIR") throw new Error(`${path} is not a directory`);
		if (code === "EACCES" || code === "EPERM") throw new Error(`${path} cannot be read: permission denied`);
		throw error;
	}
	const names = entries
		// A name with control characters cannot be shown as it is or typed, so it is left out.
		.filter((entry) => !CONTROL.test(entry.name) && (entry.isDirectory() || (entry.isSymbolicLink() && isDirectory(join(dir, entry.name)))))
		.map((entry) => entry.name)
		.sort((a, b) => Number(a.startsWith(".")) - Number(b.startsWith(".")) || a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }) || (a < b ? -1 : 1));
	const parent = dirname(dir);
	return { path: dir, parent: parent === dir ? null : parent, directories: names.slice(0, DIRECTORIES_MAX), truncated: names.length > DIRECTORIES_MAX };
}
