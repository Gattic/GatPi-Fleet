// Everything that differs between operating systems, in one place: where pi-dash keeps its state,
// how a bridge endpoint is named and discovered, and how a process is identified.
//
// POSIX keeps a unix socket per bridged pi in a directory, private by mode. Windows has no unix
// sockets on a filesystem path; Node listens on a named pipe instead, which lives in a namespace
// rather than a directory, is listed by reading `\\.\pipe\`, and is private through the default
// DACL of the creating process (owner, SYSTEM and Administrators).
import { homedir, tmpdir } from "node:os";
import { join, posix } from "node:path";

export const WINDOWS = process.platform === "win32";

/** A path another machine reported: POSIX rules, whatever this machine uses. */
export const hostPath = posix;

/** Every endpoint of this user starts with this, so the pipe namespace can be filtered. */
const PIPE_PREFIX = "pi-dash-";

/** A path-safe token for this user: named pipes of one user share it. */
function userToken(env: NodeJS.ProcessEnv = process.env): string {
	const name = env.USERNAME || env.USER || "user";
	return name.replace(/[^A-Za-z0-9_.-]+/g, "_");
}

/** The home directory the given environment names, which tests and remote hosts set explicitly. */
function homeDir(env: NodeJS.ProcessEnv): string {
	return env.HOME || env.USERPROFILE || homedir();
}

/** Runtime state: sockets or pipes, dismissals, launch reservations. */
export function runtimeDir(env: NodeJS.ProcessEnv = process.env): string {
	if (env.XDG_RUNTIME_DIR) return join(env.XDG_RUNTIME_DIR, "pi-dash");
	if (WINDOWS) return join(env.LOCALAPPDATA || join(homeDir(env), "AppData", "Local"), "pi-dash", "runtime");
	return join(tmpdir(), `pi-dash-${process.getuid?.() ?? "user"}`);
}

/** Derived, disposable data: the usage index, and where assistant responses are in the session logs. */
export function cacheDir(env: NodeJS.ProcessEnv = process.env): string {
	if (WINDOWS) return join(env.LOCALAPPDATA || join(homeDir(env), "AppData", "Local"), "pi-dash", "cache");
	return join(env.XDG_CACHE_HOME || join(homeDir(env), ".cache"), "pi-dash");
}

/** User configuration: hosts.json and the screenrc override. */
export function configDir(env: NodeJS.ProcessEnv = process.env): string {
	if (WINDOWS) return join(env.APPDATA || join(homeDir(env), "AppData", "Roaming"), "pi-dash");
	return join(env.XDG_CONFIG_HOME || join(homeDir(env), ".config"), "pi-dash");
}

/** Endpoint of one bridged pi process: `<dir>/<pid>.sock`, or `\\.\pipe\pi-dash-<user>-<pid>`. */
export function endpointPath(pid: number, dir: string = runtimeDir()): string {
	return WINDOWS ? `\\\\.\\pipe\\${PIPE_PREFIX}${userToken()}-${pid}` : join(dir, `${pid}.sock`);
}

/** What `scan` lists: the endpoint directory on POSIX, the named-pipe namespace on Windows. */
export function endpointRoot(dir: string = runtimeDir()): string {
	return WINDOWS ? "\\\\.\\pipe\\" : dir;
}

/** Whether an entry of [endpointRoot] belongs to this user, and the pid it names. */
export function pidFromEndpoint(name: string): number | undefined {
	const match = (WINDOWS ? /^pi-dash-(.+)-(\d+)$/ : /^(\d+)\.sock$/).exec(name);
	if (!match) return undefined;
	if (WINDOWS && match[1] !== userToken()) return undefined;
	return Number(match[WINDOWS ? 2 : 1]);
}

/** Whether an endpoint's entry can be removed after its process died. A named pipe goes with its server. */
export function endpointIsFile(): boolean {
	return !WINDOWS;
}
