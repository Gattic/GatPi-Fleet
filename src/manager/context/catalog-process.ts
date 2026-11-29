// Child process of ContextWindows: reads pi's model catalog, sends each chat model's context
// window to the parent and exits, taking pi's model runtime with it.
import { ModelRuntime } from "@earendil-works/pi-coding-agent";

if (!process.send) throw new Error("catalog-process must run as a child process with an IPC channel");
// The parent disconnects once it has the windows; this process never outlives it either.
process.once("disconnect", () => process.exit());

const runtime = await ModelRuntime.create({ refreshOnCreate: false, allowModelNetwork: false });
const windows: Record<string, number> = {};
for (const model of runtime.getModels()) {
	// Several models may share an id; the first is the one a lookup by provider and id returns.
	windows[`${model.provider}/${model.id}`] ??= model.contextWindow;
}
process.send(windows);
