// Child process of ContextWindows: reads pi's model catalog, sends each chat model's context
// window to the parent and exits, taking pi's model runtime with it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, ModelRuntime } from "@earendil-works/pi-coding-agent";

if (!process.send) throw new Error("catalog-process must be a child process with an IPC channel");
// The parent disconnects once it has the windows; this process never outlives it either.
process.once("disconnect", () => process.exit());

const runtime = await ModelRuntime.create({ refreshOnCreate: false, allowModelNetwork: false });
const windows: Record<string, number> = {};
for (const model of runtime.getModels()) {
	// Several models may share an id; the first is the one a lookup by provider and id returns.
	windows[`${model.provider}/${model.id}`] ??= model.contextWindow;
}
for (const [key, window] of storedWindows()) windows[key] ??= window;
process.send(windows);

/**
 * The windows of the models an extension published. A fresh runtime's catalog holds the built-in and
 * `models.json` providers only: a provider an extension registers at run time (an ACP server, for
 * example) is absent, while the models it published are kept in pi's store. Those are the windows a
 * session that used such a provider needs, so the store fills whatever the catalog lacks.
 */
function storedWindows(): Map<string, number> {
	const windows = new Map<string, number>();
	let store: Record<string, { models?: { id?: unknown; contextWindow?: unknown }[] }>;
	try {
		store = JSON.parse(readFileSync(join(getAgentDir(), "models-store.json"), "utf8")) as typeof store;
	} catch {
		return windows;
	}
	for (const [provider, entry] of Object.entries(store)) {
		for (const model of entry?.models ?? []) {
			if (typeof model?.id !== "string" || !model.id) continue;
			const window = model.contextWindow;
			if (typeof window !== "number" || !(window > 0)) continue;
			const key = `${provider}/${model.id}`;
			if (!windows.has(key)) windows.set(key, window);
		}
	}
	return windows;
}
