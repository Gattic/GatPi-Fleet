// A page of the dashboard: it owns its state (cursor, scope, folds) and its keys. Drawing stays a
// function of the view context, the terminal size and that state.
import type { SelectItem, TuiMouseEvent } from "@earendil-works/pi-tui";
import type { MemoryChange, MemoryDraft } from "../../manager/memory/change.ts";
import type { MemoryTarget } from "../../manager/memory/monitor.ts";
import type { MemoryRow } from "../../manager/memory/query.ts";
import type { SessionRow } from "../../manager/model/store.ts";
import type { Command } from "../../protocol/index.ts";
import type { ViewContext, ViewName } from "./views/shared.ts";

/** What a page may ask of the app. */
export interface PageHost {
	context(): ViewContext;
	/** The terminal's columns and rows. */
	size(): { width: number; height: number };
	select(row: SessionRow): void;
	open(view: ViewName): void;
	/** Everything known about a machine of the fleet (this one when `host` is undefined), in a popup whose top left corner is at `at` on the screen, or as near as it fits. */
	machine(host: string | undefined, at: { row: number; col: number }): void;
	/** Plain text full screen: a tool's output, a job's log. With `follow`, it opens at its end. */
	read(title: string, text: () => string, follow?: boolean): void;
	/** A line of text from the user, given to `onSubmit` once it is entered; `action` names what Enter does with it. */
	prompt(title: string, initial: string, action: string, onSubmit: (text: string) => void): void;
	/** One of `items`, from a list the user narrows by typing. */
	pick(title: string, items: SelectItem[], onSelect: (item: SelectItem) => void): void;
	/** A yes or no; `onYes` runs once it is confirmed. */
	confirm(title: string, message: string, onYes: () => void): void;
	/** The form to write or rewrite a memory, starting from `draft`. It closes once `save` resolves; a rejection is shown in it. */
	editMemory(title: string, draft: MemoryDraft, save: (draft: MemoryDraft) => Promise<void>): void;
	/** Changes what the harness remembers about a project, on its host: the memory as it will be listed, null for a removal. */
	changeMemory(target: MemoryTarget, change: MemoryChange): Promise<MemoryRow | null>;
	/** Run a session command (by its key) on the selected session. */
	command(key: string): void;
	/** Send a typed command to the selected session: resolves to its receipt, or undefined after the app reports a failure. */
	send(command: Command, success: string): Promise<unknown | undefined>;
	notify(text: string, error?: boolean): void;
}

export interface Page {
	readonly name: ViewName;
	/** Footer hints of the page's own keys and of the session commands worth showing beside them. */
	readonly keys: readonly (readonly [string, string])[];
	/** Whether the session commands (prompt, abort, close, …) act on the selected session here. */
	readonly sessionCommands: boolean;
	/** The whole frame above the footer: at most `height - 1` lines of at most `width` columns. */
	render(ctx: ViewContext, width: number, height: number): string[];
	/** True when the key was the page's own. */
	handleInput(data: string, host: PageHost): boolean;
	/** True when the event was the page's own. `y` is the frame line. */
	handleMouse?(event: TuiMouseEvent, host: PageHost): boolean;
	/** The page becomes the current one. */
	enter?(host: PageHost): void;
	/** Called about once a second while the page is the current one. */
	tick?(host: PageHost): void;
}
