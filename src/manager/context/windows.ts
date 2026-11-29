// Context windows for sessions whose bridge is gone. pi's own model catalog is the only source;
// an unknown model stays unknown, never a substitute window.
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";

/**
 * pi's model runtime costs far more memory than the windows it yields (about 80 MB against a
 * few thousand numbers), so a short-lived child process reads the catalog and only the windows
 * stay in this process.
 */
function readCatalog(): Promise<Map<string, number>> {
	return new Promise((resolve, reject) => {
		// The child's output is not ours to draw: pi-dash owns the terminal.
		const child = fork(fileURLToPath(new URL("./catalog-process.ts", import.meta.url)), { stdio: ["ignore", "ignore", "ignore", "ipc"] });
		child.once("message", (windows) => {
			resolve(new Map(Object.entries(windows as Record<string, number>)));
			child.disconnect();
		});
		child.once("error", reject);
		// The child waits for the disconnect above, so an exit before its message is a failure.
		child.once("exit", () => reject(new Error("pi's model catalog could not be read")));
	});
}

export class ContextWindows {
	/** `provider/model` → context window. */
	private catalog?: ReadonlyMap<string, number>;
	private loading?: Promise<void>;

	/** Load the read-only catalog once; no network refresh, so this cannot block on a provider. */
	async load(): Promise<void> {
		if (this.catalog) return;
		if (!this.loading) {
			this.loading = readCatalog()
				.then((catalog) => {
					this.catalog = catalog;
				}, () => {})
				.finally(() => {
					this.loading = undefined;
				});
		}
		await this.loading;
	}

	/** `provider/model` (the usage index's key) → context window, or null while unloaded or unknown. */
	window(model: string): number | null {
		return this.catalog?.get(model) ?? null;
	}
}
