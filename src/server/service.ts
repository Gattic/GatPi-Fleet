// The systemd user unit that runs the gateway, written from config/pi-dash-server.service with the
// paths of this install, so nobody edits a unit by hand.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const UNIT = "pi-dash-server.service";
const TEMPLATE = fileURLToPath(new URL("../../config/pi-dash-server.service", import.meta.url));

export interface UnitValues {
	/** The Node binary that runs the gateway. */
	node: string;
	/** The pi-dash-server launcher, as it was started (a path that an update keeps valid). */
	server: string;
	/** Arguments before `serve`, such as `--dir DIRECTORY`. */
	args: readonly string[];
	/** PATH for the gateway and the sessions it launches. */
	path: string;
	agentDir: string;
}

/** One word of a unit file. systemd expands `%` specifiers and `$` variables, and reads C escapes inside quotes. */
function word(text: string): string {
	return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%").replace(/\$/g, "$$$$")}"`;
}

/** `template` with its `@NAME@` placeholders filled in. */
export function renderUnit(template: string, values: UnitValues): string {
	const filled: Record<string, string> = {
		EXEC_START: [values.node, values.server, ...values.args, "serve"].map(word).join(" "),
		PATH: word(`PATH=${values.path}`),
		AGENT_DIR: word(`PI_CODING_AGENT_DIR=${values.agentDir}`),
	};
	return template.replace(/@([A-Z_]+)@/g, (placeholder, name: string) => {
		const value = filled[name];
		if (value === undefined) throw new Error(`${TEMPLATE}: unknown placeholder ${placeholder}`);
		return value;
	});
}

export function unitPath(env: NodeJS.ProcessEnv = process.env): string {
	return join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "systemd", "user", UNIT);
}

export interface InstallOptions {
	values: UnitValues;
	/** Overwrite a unit that is there and differs. */
	replace: boolean;
	file?: string;
	/** Runs one command and returns what it printed; replaced in tests. */
	run?: (command: string, args: readonly string[]) => string;
}

/** Writes the unit, enables it and starts it with the new definition. Returns what the caller should tell the user. */
export function installService(options: InstallOptions): string[] {
	const file = options.file ?? unitPath();
	const run = options.run ?? ((command, args) => execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }));
	const unit = renderUnit(readFileSync(TEMPLATE, "utf8"), options.values);
	const current = existsSync(file) ? readFileSync(file, "utf8") : undefined;
	if (current !== undefined && current !== unit && !options.replace) {
		throw new Error(`${file} exists and differs from the unit for this install; pass --replace to overwrite it`);
	}
	if (current !== unit) {
		mkdirSync(dirname(file), { recursive: true });
		const temp = `${file}.${process.pid}.tmp`;
		writeFileSync(temp, unit);
		renameSync(temp, file);
	}
	run("systemctl", ["--user", "daemon-reload"]);
	run("systemctl", ["--user", "enable", UNIT]);
	run("systemctl", ["--user", "restart", UNIT]);
	const notes = [`${current === unit ? "Kept" : "Wrote"} ${file}; the gateway is enabled and running (systemctl --user status ${UNIT}).`];
	// A user's services stop at logout unless the account lingers.
	let linger = "";
	try { linger = run("loginctl", ["show-user", userInfo().username, "--property=Linger", "--value"]).trim(); } catch { /* reported below as unknown */ }
	if (linger !== "yes") {
		notes.push(`Lingering is ${linger === "no" ? "off" : "unknown"} for ${userInfo().username}: the gateway stops when you log out. To keep it running, run: loginctl enable-linger`);
	}
	return notes;
}
