import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";

/**
 * Renews one stored login so the usage probes can use it; rejects when Pi cannot. It takes no
 * AbortSignal on purpose: once Pi's refresh starts, the provider may already have rotated the
 * refresh token, and abandoning the call before it is persisted would destroy the login.
 */
export type RenewLogin = (authFile: string, provider: string) => Promise<void>;

/**
 * Pi owns OAuth. Resolving a provider's auth through Pi's own runtime refreshes an expired token
 * under auth.json's lock, re-checks inside that lock and persists the rotated refresh token, so
 * Pi sessions and other dashboards cannot race this refresh. Pi bounds the lock wait (30 s) and the
 * token request (15 s) itself. The runtime loads no extensions, so providers an extension registers
 * (the multi-login `anthropic-account-N` aliases) are unknown to it, resolve to nothing and stay
 * expired; Pi renews those when a session uses the account.
 *
 * The runtime runs in a child process (renew-process.ts) that ends with the renewal: loaded here it
 * would stay for good, at several times the memory of the rest of pi-dash. The child ignores the
 * signals that stop pi-dash and nothing here ends it, so a started refresh still completes.
 */
export const renewLoginWithPi: RenewLogin = (authFile, provider) =>
	new Promise((resolve, reject) => {
		// The child's output is discarded: a refresh failure can embed a provider response body.
		const child = fork(fileURLToPath(new URL("./renew-process.ts", import.meta.url)), [authFile, provider], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
		child.once("error", reject);
		child.once("exit", (code) => (code === 0 ? resolve() : reject(new Error("Pi could not renew the login"))));
	});
