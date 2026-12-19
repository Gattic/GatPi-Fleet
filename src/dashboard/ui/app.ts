// Root component: owns the current view, selection, overlays and user actions.
import { existsSync, statSync, unlinkSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { hostPath, WINDOWS } from "../../platform/index.ts";
import { type Component, Key, matchesKey, type OverlayHandle, type OverlayOptions, type SelectItem, stripTerminalSequences, type TUI, type TuiMouseEvent, type TuiMouseEventResult, visibleWidth } from "@earendil-works/pi-tui";
import { type Command, THINKING_LEVELS, type DeliverAs } from "../../protocol/index.ts";
import { COMMIT_REVIEW_PROMPT, gitDirtySummary, gitHeadLabel, type GitBranch, type GitOperationResult, type GitService, type GitSummary, isGitSummaryClean } from "../../manager/actions/git.ts";
import { attachSession } from "../actions/screen.ts";
import { type DirectoryListing, folderName, listDirectories } from "../../manager/actions/directories.ts";
import { type LaunchOptions, launchSession, resumeBlocked } from "../../manager/actions/launch.ts";
import { readHardcopy, requestHardcopy } from "../../manager/actions/peek.ts";
import { listProjects, listSessions, type Project, type SessionSummary } from "../../manager/actions/sessions.ts";
import type { GpuMonitor } from "../../manager/collectors/gpu.ts";
import type { MachineInfo } from "../../manager/collectors/machine.ts";
import type { ContextWindows } from "../../manager/context/windows.ts";
import { buildHermesSnapshot, feedbackFor, type HermesAdviceCard, type HermesAdvisorClient, type HermesCardAction } from "../hermes/advisor.ts";
import type { QuotaMonitor } from "../../manager/collectors/quota.ts";
import { isAlert } from "../../manager/model/status.ts";
import { hostRows, openCwds, rowCwd, rowIncarnation, rowLabel, rowSty, rowWindow, type SessionRow, type Store } from "../../manager/model/store.ts";
import type { Network } from "../../manager/network.ts";
import type { InterruptedSession } from "../../manager/recovery.ts";
import { RemoteGit } from "../../manager/remote/git.ts";
import type { UsageIndex } from "../../manager/usage/usage-index.ts";
import type { WorkMonitor } from "../../manager/jobs/monitor.ts";
import type { MemoryChange } from "../../manager/memory/change.ts";
import type { MemoryMonitor, MemoryTarget } from "../../manager/memory/monitor.ts";
import type { MemoryRow } from "../../manager/memory/query.ts";
import type { RelayOp, RelayOps } from "../../relay/protocol.ts";
import { fit, fmtCost, fmtDuration, fmtTokens, shortPath } from "./format.ts";
import { AskView, Composer, Confirm, Help, HermesAdviceView, Panel, Peek, Picker, Reader, TextPrompt } from "./overlays.ts";
import { MemoryForm } from "./memory-form.ts";
import type { Page, PageHost } from "./page.ts";
import { keyHints, theme } from "./theme.ts";
import { GitView } from "./git-view.ts";
import { workspaceHarness, workspaceText } from "../../manager/remote/workspace.ts";
import { SessionMenu } from "./session-menu.ts";
import { ContextPage } from "./views/context.ts";
import { DetailPage } from "./views/detail.ts";
import { hostInfo, hostStatusText, hostsTable } from "./views/hosts.ts";
import { JobsPage } from "./views/jobs.ts";
import { MemoriesPage } from "./views/memories.ts";
import { OverviewPage } from "./views/overview.ts";
import { RoadmapPage } from "./views/roadmap.ts";
import { SwarmPage } from "./views/swarm.ts";
import { background, SPINNER, statusCell, TABS, tabAt, type ViewContext, type ViewName } from "./views/shared.ts";
import { UsagePage } from "./views/usage.ts";

export interface Services {
	tui: TUI;
	store: Store;
	/** Sends commands to sessions on this machine and on the remote hosts. */
	network: Network;
	usage: UsageIndex;
	windows: ContextWindows;
	quota: QuotaMonitor;
	gpu: GpuMonitor;
	/** What this machine is. */
	machine: MachineInfo;
	work: WorkMonitor;
	memories: MemoryMonitor;
	/** Changes what the harness remembers about a project, on the project's host. */
	changeMemory: (target: MemoryTarget, change: MemoryChange) => Promise<MemoryRow | null>;
	advisor: HermesAdvisorClient;
	git: GitService;
	/** Removes an exited session's row, also from the gateway (and so the phone). */
	dismiss: (row: SessionRow) => Promise<void>;
	/** Gracefully closes the session and resumes its same saved conversation on its host. */
	restart: (row: SessionRow) => Promise<void>;
	interruptedSessions: () => InterruptedSession[];
	resumeInterrupted: (entry: InterruptedSession) => Promise<string>;
	dismissInterrupted: (entry: InterruptedSession) => Promise<void>;
	sessionRoot: string;
	/** Private runtime directory for transient files (peek captures). */
	runtimeDir: string;
	quit: () => void;
}

const FLASH_MS = 5000;
/** This machine among the hosts: its name without the domain. */
const LOCAL_NAME = hostname().split(".")[0];
const PEEK_REFRESH_MS = 1000;
const GIT_MESSAGE_LIMIT = 500;
/** Columns of a machine's popup: its system and its models on a line each. */
const MACHINE_POPUP_WIDTH = 64;

/** Keys that run a command on the selected session. */
const SESSION_KEYS = "gmpixsvacCSRrdMTZLN";

export class App implements Component {
	private view: ViewName = "overview";
	private selectedKey?: string;
	// A recycled or resumed session replaces its row in the same slot; selection follows it.
	private selectedSlot?: number;
	private flash?: { text: string; error: boolean; until: number };
	// A view's key hints at a width never change, and fitting them costs more than any other line of a frame.
	private hints?: { view: ViewName; width: number; line: string };
	private spinnerIndex = 0;
	private readonly pages: Record<ViewName, Page> = { overview: new OverviewPage(), detail: new DetailPage(), jobs: new JobsPage(), usage: new UsagePage(), context: new ContextPage(), roadmap: new RoadmapPage(), swarm: new SwarmPage(), memories: new MemoriesPage() };
	/** Lines the frame put above the page (the interrupted-sessions banner), for the mouse. */
	private bannerRows = 0;
	private overlay?: OverlayHandle;
	/** The overlay that last showed a machine: while it is the one shown, a click beside it is not lost on it. */
	private machinePopup?: OverlayHandle;
	private peekTimer?: NodeJS.Timeout;
	private peekFile?: string;
	private readonly recycles = new Map<string, { host?: string; cwd: string; label: string }>();
	// Asks sent from here that are still answering (row key → ask id), and the session whose ask view is open.
	private readonly awaitingAnswer = new Map<string, number>();
	private askViewKey?: string;
	private attached = false;
	private readonly services: Services;
	/** What the pages may ask of the app. */
	private readonly host: PageHost;

	constructor(services: Services) {
		this.services = services;
		this.host = {
			context: () => this.viewContext(),
			size: () => ({ width: services.tui.terminal.columns, height: services.tui.terminal.rows }),
			select: (row) => this.select(row),
			open: (view) => this.open(view),
			machine: (host, at) => this.showMachine(host, at),
			read: (title, text, follow) => this.read(title, text, follow),
			prompt: (title, initial, action, onSubmit) =>
				this.show(
					new TextPrompt(title, initial, action, (text) => {
						this.closeOverlay();
						onSubmit(text);
					}, () => this.closeOverlay()),
				),
			pick: (title, items, onSelect) =>
				this.show(
					new Picker({
						title,
						items,
						onSelect: (item) => {
							this.closeOverlay();
							onSelect(item);
						},
						onCancel: () => this.closeOverlay(),
					}),
				),
			confirm: (title, message, onYes) => this.confirm(title, message, onYes),
			editMemory: (title, draft, save) => {
				const form = new MemoryForm(services.tui, {
					title,
					draft,
					save: async (written) => {
						await save(written);
						// Another dialog may have taken the form's place while the change was on its way.
						if (shown === this.overlay) this.closeOverlay();
					},
					onCancel: () => this.closeOverlay(),
				});
				this.show(form, { width: "80%", minWidth: 72 });
				const shown = this.overlay;
			},
			changeMemory: (target, change) => services.changeMemory(target, change),
			command: (key) => {
				const row = this.selected();
				if (row) this.rowAction(row, key);
			},
			send: (command, success) => {
				const row = this.selected();
				if (!row) {
					this.notify("No session selected", true);
					return Promise.resolve(undefined);
				}
				return this.send(row, command, success);
			},
			notify: (text, error) => this.notify(text, error),
		};
	}

	invalidate(): void {}

	get isAttached(): boolean {
		return this.attached;
	}

	/** Advance spinners; returns true when something is animating. */
	advanceSpinner(): boolean {
		this.spinnerIndex = (this.spinnerIndex + 1) % SPINNER.length;
		return this.services.store.ordered().some((row) => row.status.kind === "working");
	}

	/** Periodic housekeeping: launch replacement sessions for closed recycles; report answers that arrive unseen. */
	onTick(): void {
		this.pages[this.view].tick?.(this.host);
		for (const [key, recycle] of this.recycles) {
			const row = this.services.store.rows.get(key);
			if (row && row.exitedAt === undefined) continue;
			this.recycles.delete(key);
			this.launch(recycle.host, { cwd: recycle.cwd, label: recycle.label }, row);
		}
		for (const [key, id] of this.awaitingAnswer) {
			const row = this.services.store.rows.get(key);
			const ask = row?.bridge?.asks.find((run) => run.id === id);
			if (ask?.status === "answering") continue;
			this.awaitingAnswer.delete(key);
			if (!row || !ask || this.askViewKey === key) continue;
			if (ask.status === "answered") this.notify(`${rowLabel(row)} answered your question (i to read it)`);
			else this.notify(`${rowLabel(row)} could not answer: ${ask.error ?? "failed"}`, true);
		}
	}

	private selected(): SessionRow | undefined {
		const rows = this.services.store.ordered();
		const current = rows.find((row) => row.key === this.selectedKey) ?? rows.find((row) => row.slot !== undefined && row.slot === this.selectedSlot) ?? rows[0];
		this.selectedKey = current?.key;
		this.selectedSlot = current?.slot;
		return current;
	}

	private select(row: SessionRow | undefined): void {
		if (!row) return;
		this.selectedKey = row.key;
		this.selectedSlot = row.slot;
		this.services.store.acknowledge(row.key);
	}

	private viewContext(now = Date.now()): ViewContext {
		return {
			store: this.services.store,
			remotes: this.services.network.remotes,
			usage: this.services.usage,
			windows: this.services.windows,
			quota: this.services.quota,
			gpu: this.services.gpu,
			work: this.services.work,
			memories: this.services.memories,
			localName: LOCAL_NAME,
			localMachine: this.services.machine,
			now,
			spinner: SPINNER[this.spinnerIndex],
			selected: this.selected(),
		};
	}

	render(width: number): string[] {
		const height = Math.max(5, this.services.tui.terminal.rows);
		const now = Date.now();
		const ctx = this.viewContext(now);
		const interrupted = this.services.interruptedSessions().length;
		this.bannerRows = Number(this.view === "overview" && interrupted > 0);
		const body = this.pages[this.view].render(ctx, width, height - this.bannerRows);
		if (this.bannerRows) body.splice(1, 0, fit(theme.waiting(` ! ${interrupted} interrupted session${interrupted === 1 ? "" : "s"} · e to review / resume`), width));
		while (body.length < height - 1) body.push("");
		const lines = [...body, this.footer(width, now)];
		// Dialogs sit on a dimmed copy of the view.
		return this.overlay ? lines.map((line) => theme.faint(stripTerminalSequences(line))) : lines;
	}

	private footer(width: number, now: number): string {
		if (this.flash && this.flash.until > now) {
			const text = this.flash.error ? theme.error(`✖ ${this.flash.text}`) : `${theme.working("✓")} ${theme.text(this.flash.text)}`;
			return background(` ${text}`, width, theme.bar);
		}
		if (this.hints?.view !== this.view || this.hints.width !== width) this.hints = { view: this.view, width, line: this.hintLine(width) };
		return this.hints.line;
	}

	private hintLine(width: number): string {
		// Drop hints from the end, but always keep help reachable.
		const keys = this.pages[this.view].keys;
		const help = keys.find(([key]) => key === "?");
		const text = (list: readonly (readonly [string, string])[]) => ` ${keyHints(list)}`;
		let shown = keys;
		while (shown.length > 1 && visibleWidth(text(shown)) > width) {
			shown = [...shown.filter(([key]) => key !== "?").slice(0, -1), ...(help ? [help] : [])];
		}
		return background(text(shown), width, theme.bar);
	}

	private notify(text: string, error = false): void {
		this.flash = { text, error, until: Date.now() + FLASH_MS };
		this.services.tui.requestRender();
	}

	private open(view: ViewName): void {
		this.view = view;
		this.pages[view].enter?.(this.host);
	}

	/** A page's own keys come first; what it leaves is the app's: quit, help, the tabs, session selection and session commands. */
	handleInput(data: string): void {
		if (matchesKey(data, Key.ctrl("c")) || data === "q") return this.requestQuit();
		const page = this.pages[this.view];
		if (!page.handleInput(data, this.host)) this.appInput(data, page);
		this.services.tui.requestRender();
	}

	private appInput(data: string, page: Page): void {
		const tab = TABS.find(([, , key]) => key !== "" && key === data);
		if (data === "?") this.showHelp();
		else if (data === "H") this.openHermes();
		else if (data === "e") this.pickInterrupted();
		else if (data === "h") this.showHosts();
		else if (data === "n") this.newSession();
		else if (data === "W") this.workspaceCopies();
		// A tab's key opens it, and from it returns to the sessions.
		else if (tab) this.open(this.view === tab[0] ? "overview" : tab[0]);
		else if (matchesKey(data, Key.enter)) this.open("detail");
		else if (matchesKey(data, Key.escape)) this.open("overview");
		else if (data === "[" || data === "]") {
			const index = TABS.findIndex(([view]) => view === this.view) + (data === "[" ? -1 : 1);
			this.open(TABS[(index + TABS.length) % TABS.length][0]);
		} else if (/^[1-9]$/.test(data)) this.select(this.services.store.bySlot(Number(data)));
		else if (matchesKey(data, Key.tab)) this.selectNextAttention();
		else if (page.sessionCommands && SESSION_KEYS.includes(data)) {
			const row = this.selected();
			if (row) this.rowAction(row, data);
			else this.notify("No session selected", true);
		}
	}

	/** Sessions that need attention (needs you, error, stalled), longest waiting first; each press selects the next one. */
	private selectNextAttention(): void {
		const candidates = this.services.store
			.ordered()
			.filter((row) => isAlert(row.status.kind))
			.sort((a, b) => (a.status.since ?? Number.POSITIVE_INFINITY) - (b.status.since ?? Number.POSITIVE_INFINITY));
		if (!candidates.length) return this.notify("No session needs you");
		const current = candidates.findIndex((row) => row.key === this.selected()?.key);
		this.select(candidates[(current + 1) % candidates.length]);
	}

	/**
	 * A dialog has the mouse along with the keys. A machine's popup has not: a click beside it closes it and is then the view's,
	 * so a click on another machine shows that one.
	 */
	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (!this.overlay) return this.viewMouse(event);
		if (this.overlay !== this.machinePopup || event.button !== "left") return undefined;
		// The view claims the presses it has a use for, as it does without the popup.
		if (event.type === "press") return this.viewMouse(event);
		if (event.type !== "click") return undefined;
		this.closeOverlay();
		return this.viewMouse(event) ?? { handled: true };
	}

	/** A click on a tab opens it; everything under the title bar is the page's. */
	private viewMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		const press = event.type === "press";
		if (event.y === 0) {
			if (event.button !== "left" || (!press && event.type !== "click")) return undefined;
			const view = tabAt(this.viewContext(), event.width, this.view, event.x);
			if (!view) return undefined;
			// Claiming the press is what makes its release arrive here as a click.
			if (!press) this.open(view);
			return { handled: true, render: !press };
		}
		// The banner sits between the title bar and the page's own second line.
		const y = event.y - this.bannerRows;
		if (y < 1 || !this.pages[this.view].handleMouse?.({ ...event, y }, this.host)) return undefined;
		return { handled: true, render: !press };
	}

	private rowAction(row: SessionRow, key: string): void {
		// An action overlay retains the identity it showed, even if the live row switches.
		row = { ...row };
		const label = rowLabel(row);
		switch (key) {
			case "p":
				return this.compose(row);
			case "i":
				return this.openAsk(row);
			case "g":
				return this.openGit(row);
			case "m":
				return this.openSessionMenu(row);
			case "x":
				if (row.status.kind !== "working" && row.status.kind !== "stalled" && row.status.kind !== "rate-limited") return this.notify(`${label} is not working`, true);
				return this.confirm("Abort", `Abort the current run of ${label}?`, () => this.send(row, { kind: "abort" }, `aborted ${label}`));
			case "s":
				return this.openReader(row);
			case "v":
				return this.openPeek(row);
			case "a":
				void this.attach(row);
				return;
			case "c":
				return this.confirmClose(row, false);
			case "C":
				return this.confirmClose(row, true);
			case "L":
				if (!this.requireIdle(row, "reload")) return;
				return this.confirm("Reload session", `Reload ${label}? pi reloads its extensions, skills, prompts, themes and context files without closing or clearing the conversation. Only available while idle.`, () => this.send(row, { kind: "reload" }, `reloading ${label}`));
			case "N":
				if (!this.requireIdle(row, "start a new conversation")) return;
				return this.confirm("New conversation", `Start a new conversation in ${label}? Like pi's /new: the current context is cleared, and its saved conversation stays in pi's history. Only available while idle.`, () => this.send(row, { kind: "new" }, `starting a new conversation in ${label}`));
			case "S": {
				if (!this.requireIdle(row, "restart")) return;
				if (!row.bridge?.sessionFile) return this.notify(`${label} has no saved conversation to restart`, true);
				return this.confirm("Restart session", `Restart ${label}? Close pi gracefully, then resume this same saved conversation in a new pi process on the same host. Only available while idle. Select the restarted session afterward.`, () => {
					this.services.restart(row).then(
						() => this.notify(`restarting ${label}; select its new instance when it appears`),
						(error: Error) => this.notify(`restart failed: ${error.message}`, true),
					);
				});
			}
			case "R":
				if (!this.requireBridge(row)) return;
				return this.show(
					new TextPrompt(`Rename ${label}`, row.bridge?.name ?? "", "save", (name) => {
						this.closeOverlay();
						this.send(row, { kind: "rename", name }, `renamed to ${name}`);
					}, () => this.closeOverlay()),
				);
			case "r": {
				const interrupted = this.recoveryFor(row);
				return interrupted ? this.confirmRecovery(interrupted) : this.pickSession(row);
			}
			case "d": {
				if (row.exitedAt === undefined) return this.notify("Only exited sessions can be dismissed", true);
				this.services.dismiss(row).then(
					() => this.notify("Exited session dismissed; saved conversation kept"),
					(error: Error) => this.notify(`dismiss failed: ${error.message}`, true),
				);
				return;
			}
			case "M":
				return this.pickModel(row);
			case "T":
				return this.pickThinking(row);
			case "Z": {
				if (!this.requireBridge(row)) return;
				if (row.bridge?.phase === "working") return this.notify(`${label} is working; compact it when it is idle`, true);
				const percent = row.bridge?.context?.percent;
				const full = percent != null ? ` Its context is ${Math.round(percent)}% full.` : "";
				return this.confirm("Compact", `Compact ${label} now?${full} pi summarizes the conversation so far with the session's model.`, () => this.send(row, { kind: "compact" }, `compacting ${label}`));
			}
		}
	}

	private pickModel(row: SessionRow): void {
		if (!this.requireBridge(row)) return;
		const current = row.bridge?.model;
		const items: SelectItem[] = (row.bridge?.models ?? []).map((model) => {
			const slash = model.indexOf("/");
			return { value: model, label: model.slice(slash + 1), description: `${model.slice(0, slash)}${model === current ? " · current" : ""}` };
		});
		if (!items.length) return this.notify(`${rowLabel(row)} reports no models it can switch to`, true);
		this.show(
			new Picker({
				title: `Model for ${rowLabel(row)}`,
				items,
				onSelect: (item) => {
					this.closeOverlay();
					const slash = item.value.indexOf("/");
					this.send(row, { kind: "model", provider: item.value.slice(0, slash), id: item.value.slice(slash + 1) }, `${rowLabel(row)} now uses ${item.label}`);
				},
				onCancel: () => this.closeOverlay(),
			}),
		);
	}

	private pickThinking(row: SessionRow): void {
		if (!this.requireBridge(row)) return;
		const current = row.bridge?.thinking;
		const items: SelectItem[] = THINKING_LEVELS.map((level) => ({ value: level, label: level, description: level === current ? "current" : "" }));
		this.show(
			new Picker({
				title: `Thinking level for ${rowLabel(row)} (pi limits it to what the model supports)`,
				items,
				onSelect: (item) => {
					this.closeOverlay();
					const level = THINKING_LEVELS.find((option) => option === item.value);
					if (level) this.send(row, { kind: "thinking", level }, `thinking level ${level} requested for ${rowLabel(row)}`);
				},
				onCancel: () => this.closeOverlay(),
			}),
		);
	}

	private requireBridge(row: SessionRow): boolean {
		if (row.exitedAt !== undefined) {
			this.notify(`${rowLabel(row)} has exited (r resumes it)`, true);
			return false;
		}
		if (!row.bridge || !this.services.network.isConnected(row)) {
			const remote = row.host === undefined ? undefined : this.services.network.remotes.get(row.host);
			if (remote && remote.status.kind !== "online") this.notify(`${remote.name} is ${remote.status.kind}; ${rowLabel(row)} cannot be reached`, true);
			else this.notify(`${rowLabel(row)} has no bridge connection (started before pi-dash was installed?)`, true);
			return false;
		}
		return true;
	}

	/** Reload, new conversation and restart replace what runs in the session, so nothing may be running in it. */
	private requireIdle(row: SessionRow, action: string): boolean {
		if (!this.requireBridge(row)) return false;
		if (row.bridge?.phase !== "idle") {
			this.notify(`${rowLabel(row)} must be idle to ${action}`, true);
			return false;
		}
		if (row.bridge.asks.some((ask) => ask.status === "answering")) {
			this.notify("A side question is still answering", true);
			return false;
		}
		return true;
	}

	private send(row: SessionRow, command: Command, success: string): Promise<unknown | undefined> {
		return this.services.network.send(row, command).then(
			(receipt) => {
				this.notify(success);
				return receipt;
			},
			(error: Error) => {
				this.notify(`${rowLabel(row)}: ${error.message}`, true);
				return undefined;
			},
		);
	}

	private show(component: Component, options: OverlayOptions = {}): void {
		this.overlay?.hide();
		this.overlay = this.services.tui.showOverlay(component, { width: "70%", minWidth: 60, maxHeight: "85%", anchor: "center", ...options });
		this.services.tui.requestRender();
	}

	private closeOverlay(): void {
		this.overlay?.hide();
		this.overlay = undefined;
		this.askViewKey = undefined;
		if (this.peekTimer) clearInterval(this.peekTimer);
		this.peekTimer = undefined;
		if (this.peekFile) {
			try {
				unlinkSync(this.peekFile);
			} catch {}
			this.peekFile = undefined;
		}
		this.services.tui.setFocus(this);
		this.services.tui.requestRender();
	}

	private showHelp(): void {
		// The dialog takes at most 85% of the terminal's rows; a longer help scrolls inside it.
		this.show(new Help(() => this.closeOverlay(), () => Math.floor(this.services.tui.terminal.rows * 0.85)), { width: "90%", minWidth: 96 });
	}

	private confirm(title: string, message: string, onYes: () => void): void {
		this.show(
			new Confirm(title, message, (yes) => {
				this.closeOverlay();
				if (yes) onYes();
			}),
			{ width: 64 },
		);
	}

	private openSessionMenu(row: SessionRow): void {
		const identity = rowIncarnation(row);
		const label = rowLabel(row);
		// The menu follows the session's state, but never acts on a successor that took over its row.
		const current = () => {
			const live = this.services.store.rows.get(row.key);
			return live && rowIncarnation(live) === identity ? live : undefined;
		};
		this.show(
			new SessionMenu({
				title: `Session · ${label}`,
				state: () => {
					const live = current();
					return live && this.sessionState(live);
				},
				onCommand: (key) => {
					const live = current();
					this.closeOverlay();
					if (!live) return this.notify(`${label} ended or was replaced; select its current instance`, true);
					this.rowAction(live, key);
				},
				onClose: () => this.closeOverlay(),
			}),
			{ width: 80 },
		);
	}

	/** What the session is doing, with the settings its commands change. */
	private sessionState(row: SessionRow): string {
		const bridge = row.bridge;
		const parts = [statusCell(row, this.viewContext())];
		if (bridge?.model) parts.push(`${theme.text(bridge.model)}${bridge.thinking ? theme.muted(` · ${bridge.thinking}`) : ""}`);
		if (bridge?.context?.percent != null) parts.push(theme.muted(`ctx ${Math.round(bridge.context.percent)}%`));
		return parts.join(theme.dim(" · "));
	}

	/** Git runs where the session's project is. */
	private gitFor(row: SessionRow): GitService {
		return row.host === undefined ? this.services.git : new RemoteGit(this.services.network.remote(row.host));
	}

	private openGit(row: SessionRow): void {
		const cwd = rowCwd(row);
		if (!cwd) return this.notify("Unknown project directory", true);
		const git = this.gitFor(row);
		let summary: GitSummary | undefined;
		let loading = false;
		let error: string | undefined;
		const refresh = () => {
			if (loading) return;
			loading = true;
			error = undefined;
			this.services.tui.requestRender();
			git.getSummary(cwd).then(
				(result) => {
					summary = result;
					loading = false;
					this.services.tui.requestRender();
				},
				(failure: Error) => {
					loading = false;
					error = this.gitMessage(failure);
					this.services.tui.requestRender();
				},
			);
		};
		this.show(
			new GitView({
				title: `Git · ${rowLabel(row)}`,
				summary: () => summary,
				loading: () => loading,
				error: () => error,
				height: () => this.services.tui.terminal.rows,
				onPull: () => this.confirmGitPull(git, row, cwd, summary),
				onPush: () => this.confirmGitPush(git, cwd, summary),
				onSwitch: () => void this.pickGitBranch(git, row, cwd, summary),
				onStatus: () => void this.showGitStatus(git, row, cwd),
				onCommitPrompt: () => this.openCommitPrompt(row, summary),
				onRefresh: refresh,
				onClose: () => this.closeOverlay(),
			}),
			{ width: "80%", maxHeight: "85%" },
		);
		refresh();
	}

	private confirmGitPull(git: GitService, row: SessionRow, cwd: string, summary: GitSummary | undefined): void {
		if (!summary) return this.notify("Git status has not loaded yet", true);
		if (!summary.branch) return this.notify("Cannot pull from detached HEAD", true);
		if (!summary.upstream) return this.notify("No upstream is configured; set one in git first", true);
		const dirty = isGitSummaryClean(summary) ? "" : `\n\nWorking tree is ${gitDirtySummary(summary)}; git may refuse if local changes overlap.`;
		const message = `Run git pull --ff-only in ${this.projectPath(row.host, summary.root)} on ${gitHeadLabel(summary)}?${dirty}${this.workingSessionWarning(row.host, cwd)}`;
		this.confirm("Git pull", message, () => this.runGitAction(() => git.pull(cwd), `pulled ${gitHeadLabel(summary)}`));
	}

	private confirmGitPush(git: GitService, cwd: string, summary: GitSummary | undefined): void {
		if (!summary) return this.notify("Git status has not loaded yet", true);
		if (!summary.branch) return this.notify("Cannot push from detached HEAD", true);
		let action: () => Promise<GitOperationResult>;
		let command: string;
		let target: string;
		if (summary.upstream) {
			action = () => git.push(cwd);
			command = "git push";
			target = summary.upstream;
		} else {
			if (summary.remotes.length !== 1) return this.notify("No upstream is configured; set one in git first", true);
			const remote = summary.remotes[0];
			action = () => git.pushSetUpstream(cwd, remote);
			command = `git push -u ${remote} HEAD`;
			target = `${remote}/${summary.branch}`;
		}
		const behind = summary.behind ? `\n\n${gitHeadLabel(summary)} is behind ${summary.upstream ?? target} by ${summary.behind}; push may be rejected until you pull.` : "";
		const ahead = summary.ahead ? ` (${summary.ahead} ahead)` : "";
		this.confirm("Git push", `Run ${command} and publish ${gitHeadLabel(summary)}${ahead} to ${target}?${behind}`, () => this.runGitAction(action, `pushed ${gitHeadLabel(summary)}`));
	}

	private async pickGitBranch(git: GitService, row: SessionRow, cwd: string, summary: GitSummary | undefined): Promise<void> {
		if (!summary) return this.notify("Git status has not loaded yet", true);
		if (!isGitSummaryClean(summary)) return this.notify("Working tree has changes; ask the agent to review, commit, or stash first", true);
		const menu = this.overlay;
		let branches: GitBranch[];
		try {
			branches = await git.listBranches(cwd);
		} catch (error) {
			this.notify(this.gitMessage(error as Error), true);
			return;
		}
		// As with git status: a picker opening late would replace whatever the user moved on to.
		if (this.overlay !== menu) return;
		if (!branches.length) return this.notify("No local branches found", true);
		const items: SelectItem[] = branches.map((branch) => ({
			value: branch.name,
			label: branch.name,
			description: [branch.current ? "current" : undefined, branch.upstream ? `tracks ${branch.upstream}` : undefined].filter(Boolean).join(" · "),
		}));
		this.show(
			new Picker({
				title: `Switch branch in ${this.projectPath(row.host, summary.root)}`,
				items,
				onSelect: (item) => {
					if (item.value === summary.branch) {
						this.notify(`${item.label} is already checked out`);
						return;
					}
					const message = `Switch ${rowLabel(row)} from ${gitHeadLabel(summary)} to ${item.value}?${this.workingSessionWarning(row.host, cwd)}`;
					this.confirm("Switch branch", message, () => this.runGitAction(() => git.switchBranch(cwd, item.value), `switched ${rowLabel(row)} to ${item.value}`));
				},
				onCancel: () => this.closeOverlay(),
			}),
		);
	}

	private async showGitStatus(git: GitService, row: SessionRow, cwd: string): Promise<void> {
		const menu = this.overlay;
		let output: string;
		try {
			output = await git.status(cwd);
		} catch (error) {
			this.notify(this.gitMessage(error as Error), true);
			return;
		}
		// git status can be slow; if the user left the Git menu meanwhile, opening the view would replace
		// whatever they moved on to (a half-typed prompt, a confirmation).
		if (this.overlay !== menu) return;
		this.show(
			new Reader({
				title: `git status · ${rowLabel(row)}`,
				text: () => output,
				plain: true,
				height: () => this.services.tui.terminal.rows,
				keys: [["Esc", "close"]],
				onKey: (data) => {
					if (matchesKey(data, Key.escape) || data === "v" || data === "q") this.closeOverlay();
				},
			}),
			{ width: "100%", maxHeight: "100%" },
		);
	}

	private openCommitPrompt(row: SessionRow, summary: GitSummary | undefined): void {
		if (!summary) return this.notify("Git status has not loaded yet", true);
		if (!this.requireBridge(row)) return;
		this.compose(row, COMMIT_REVIEW_PROMPT, row.bridge?.phase === "working" ? "followUp" : "steer");
	}

	private runGitAction(action: () => Promise<GitOperationResult>, success: string): void {
		action().then(
			(result) => this.notify(this.gitOperationMessage(success, result)),
			(error: Error) => this.notify(this.gitMessage(error), true),
		);
	}

	private gitOperationMessage(success: string, result: GitOperationResult): string {
		const detail = [...result.stderr.split(/\r?\n/), ...result.stdout.split(/\r?\n/)].map((line) => line.trim()).find(Boolean);
		return detail ? this.clipMessage(`${success}: ${detail}`) : success;
	}

	private gitMessage(error: Error): string {
		return this.clipMessage(error.message || "git command failed");
	}

	private clipMessage(message: string): string {
		const compact = message.replace(/\s+/g, " ").trim();
		return compact.length > GIT_MESSAGE_LIMIT ? `${compact.slice(0, GIT_MESSAGE_LIMIT - 1)}…` : compact;
	}

	private workingSessionWarning(host: string | undefined, cwd: string): string {
		const working = hostRows(this.services.store.ordered(), host)
			.filter((row) => row.exitedAt === undefined && rowCwd(row) === cwd && row.bridge?.phase === "working")
			.map((row) => rowLabel(row));
		if (!working.length) return "";
		return `\n\n${working.join(", ")} ${working.length === 1 ? "is" : "are"} working in this project. Let active tools finish before changing repository files or branches.`;
	}

	/** Pending recycles live only in this process, so quitting drops their replacement launch. */
	private requestQuit(): void {
		const pending = [...this.recycles.values()].map((recycle) => recycle.label);
		if (!pending.length) return this.services.quit();
		const message = `Close-and-restart is still pending for ${pending.join(", ")}. If pi-dash quits now, ${pending.length === 1 ? "that session still closes" : "those sessions still close"} but no new session starts. Quit anyway?`;
		this.confirm("Quit", message, () => this.services.quit());
	}

	private compose(row: SessionRow, initialText = "", initialMode: DeliverAs = "steer"): void {
		if (!this.requireBridge(row)) return;
		const store = this.services.store;
		this.show(
			new Composer(this.services.tui, {
				target: `${row.slot ?? "·"} ${rowLabel(row)}`,
				isWorking: () => store.rows.get(row.key)?.bridge?.phase === "working",
				suggestion: () => store.rows.get(row.key)?.bridge?.suggestion,
				requestSuggestion: (direction) => this.send(row, { kind: "suggest", direction }, `requested a suggestion in that direction from ${rowLabel(row)}`),
				initialText,
				initialMode,
				commands: () => store.rows.get(row.key)?.bridge?.slashCommands ?? [],
				models: () => store.rows.get(row.key)?.bridge?.models ?? [],
				onSubmit: (text, deliverAs) => {
					this.closeOverlay();
					const working = store.rows.get(row.key)?.bridge?.phase === "working";
					this.send(row, { kind: "prompt", text, deliverAs: working ? deliverAs : undefined }, working ? `queued as ${deliverAs === "steer" ? "steer" : "follow-up"} for ${rowLabel(row)}` : `sent to ${rowLabel(row)}`);
				},
				onCancel: () => this.closeOverlay(),
			}),
			{ width: "80%", maxHeight: "60%" },
		);
	}

	private openAsk(row: SessionRow): void {
		if (!this.requireBridge(row)) return;
		const { store, network, tui } = this.services;
		this.show(
			new AskView(tui, {
				target: `${row.slot ?? "·"} ${rowLabel(row)}`,
				asks: () => store.rows.get(row.key)?.bridge?.asks ?? [],
				height: () => tui.terminal.rows,
				onAsk: (question) =>
					network
						.send(row, { kind: "ask", question })
						.then(() => {
							// The bridge sends the new ask before its ack.
							const id = store.rows.get(row.key)?.bridge?.asks.at(-1)?.id;
							if (id !== undefined) this.awaitingAnswer.set(row.key, id);
						})
						.finally(() => tui.requestRender()),
				onClose: () => this.closeOverlay(),
			}),
			{ width: "100%", maxHeight: "100%" },
		);
		// After show(), which closes any earlier overlay.
		this.askViewKey = row.key;
	}

	private openHermes(): void {
		let review: Awaited<ReturnType<HermesAdvisorClient["review"]>> | undefined;
		let loading = false;
		let error: string | undefined;
		const refresh = () => {
			if (loading) return;
			loading = true;
			error = undefined;
			this.services.tui.requestRender();
			const snapshot = buildHermesSnapshot(this.services.store);
			this.services.advisor.review(snapshot).then(
				(result) => {
					review = result;
					loading = false;
					error = result.error;
					for (const card of result.cards) void this.services.advisor.recordFeedback(feedbackFor(card, "shown", result.error));
					this.services.tui.requestRender();
				},
				(failure: Error) => {
					loading = false;
					error = failure.message;
					this.services.tui.requestRender();
				},
			);
		};
		this.show(
			new HermesAdviceView({
				review: () => review,
				loading: () => loading,
				error: () => error,
				height: () => this.services.tui.terminal.rows,
				onRefresh: refresh,
				onExecute: (card) => this.confirmHermesAction(card),
				onDismiss: (card) => {
					void this.services.advisor.recordFeedback(feedbackFor(card, "dismissed"));
					if (review) review = { ...review, cards: review.cards.filter((item) => item.id !== card.id) };
					this.services.tui.requestRender();
				},
				onClose: () => this.closeOverlay(),
			}),
			{ width: "90%", maxHeight: "85%" },
		);
		refresh();
	}

	private confirmHermesAction(card: HermesAdviceCard): void {
		if (!card.action) {
			this.notify("Hermes card has no action");
			void this.services.advisor.recordFeedback(feedbackFor(card, "accepted", "no action"));
			return;
		}
		const message = this.hermesActionMessage(card.action);
		this.confirm("Hermes action", `${message}\n\n${card.body}`, () => {
			void this.services.advisor.recordFeedback(feedbackFor(card, "accepted"));
			this.executeHermesAction(card);
		});
	}

	private hermesRow(session: string): SessionRow | undefined {
		return this.services.store.rows.get(session);
	}

	private hermesActionMessage(action: HermesCardAction): string {
		switch (action.kind) {
			case "ask": {
				const row = this.hermesRow(action.session);
				return `Ask ${row ? rowLabel(row) : `session ${action.session}`}: "${action.question}"?`;
			}
			case "prompt": {
				const row = this.hermesRow(action.session);
				return `Send prompt to ${row ? rowLabel(row) : `session ${action.session}`}: "${action.text}"?`;
			}
			case "compact": {
				const row = this.hermesRow(action.session);
				return `Compact ${row ? rowLabel(row) : `session ${action.session}`}?`;
			}
			case "notify":
				return `Show notification: "${action.message}"?`;
			case "memory_proposal":
				return `Record this memory proposal in the Hermes feedback ledger?\n${action.text}`;
			case "skill_proposal":
				return `Record this skill proposal in the Hermes feedback ledger?\n${action.title}`;
		}
	}

	private executeHermesAction(card: HermesAdviceCard): void {
		const action = card.action;
		if (!action) return;
		const succeeded = (detail?: string) => void this.services.advisor.recordFeedback(feedbackFor(card, "executed", detail));
		const failed = (detail: string) => void this.services.advisor.recordFeedback(feedbackFor(card, "failed", detail));
		switch (action.kind) {
			case "ask": {
				const row = this.hermesRow(action.session);
				if (!row || !this.requireBridge(row)) {
					failed("session unavailable");
					return;
				}
				this.services.network.send(row, { kind: "ask", question: action.question }).then(
					() => {
						const id = this.services.store.rows.get(row.key)?.bridge?.asks.at(-1)?.id;
						if (id !== undefined) this.awaitingAnswer.set(row.key, id);
						this.notify(`asked ${rowLabel(row)}`);
						succeeded();
					},
					(error: Error) => {
						this.notify(`${rowLabel(row)}: ${error.message}`, true);
						failed(error.message);
					},
				);
				return;
			}
			case "prompt": {
				const row = this.hermesRow(action.session);
				if (!row || !this.requireBridge(row)) {
					failed("session unavailable");
					return;
				}
				const working = row.bridge?.phase === "working";
				const deliverAs = working ? (action.deliverAs ?? "steer") : undefined;
				this.services.network.send(row, { kind: "prompt", text: action.text, deliverAs }).then(
					() => {
						this.notify(working ? `queued Hermes prompt for ${rowLabel(row)}` : `sent Hermes prompt to ${rowLabel(row)}`);
						succeeded();
					},
					(error: Error) => {
						this.notify(`${rowLabel(row)}: ${error.message}`, true);
						failed(error.message);
					},
				);
				return;
			}
			case "compact": {
				const row = this.hermesRow(action.session);
				if (!row || !this.requireBridge(row)) {
					failed("session unavailable");
					return;
				}
				this.services.network.send(row, { kind: "compact" }).then(
					() => {
						this.notify(`compacting ${rowLabel(row)}`);
						succeeded();
					},
					(error: Error) => {
						this.notify(`${rowLabel(row)}: ${error.message}`, true);
						failed(error.message);
					},
				);
				return;
			}
			case "notify":
				this.notify(action.message);
				succeeded();
				return;
			case "memory_proposal":
				this.notify("Hermes memory proposal recorded for review");
				succeeded(action.text);
				return;
			case "skill_proposal":
				this.notify("Hermes skill proposal recorded for review");
				succeeded(`${action.title}: ${action.body}`);
				return;
		}
	}

	private confirmClose(row: SessionRow, recycle: boolean): void {
		if (!this.requireBridge(row)) return;
		const label = rowLabel(row);
		const cwd = rowCwd(row);
		const working = row.bridge?.phase === "working";
		const message = `${recycle ? "Close and start a fresh session in the same project" : "Close"} ${label}?${working ? " It closes when the current run finishes (x aborts it)." : ""}`;
		this.confirm(recycle ? "Recycle" : "Close", message, () => {
			if (recycle && cwd) this.recycles.set(row.key, { host: row.host, cwd, label: row.host === undefined ? basename(cwd) : hostPath.basename(cwd) });
			this.send(row, { kind: "shutdown" }, recycle ? `closing ${label}; a new session starts when it exits` : `closing ${label}`);
		});
	}

	/** A request to a remote host's relay (rejected, not thrown, for a host that is not configured). */
	private async request<K extends RelayOp>(host: string, op: K, params: RelayOps[K]["params"]): Promise<RelayOps[K]["result"]> {
		return this.services.network.remote(host).request(op, params);
	}

	/** A project directory as the user knows it: `~/…` here, `host:/path` on a remote host. */
	private projectPath(host: string | undefined, path: string): string {
		return host === undefined ? shortPath(path) : `${host}:${path}`;
	}

	/** Starts pi on `host` (this machine when undefined). */
	private launch(host: string | undefined, options: LaunchOptions, replaces?: SessionRow): void {
		const started = (name: string) => {
			this.services.store.expectLaunch(name, replaces?.slot, replaces?.key, host);
			this.notify(`started ${name} in a detached screen (${this.projectPath(host, options.cwd)})`);
		};
		const failed = (error: Error) => this.notify(`launch failed: ${error.message}`, true);
		if (host !== undefined) {
			this.request(host, "launch", options).then(started, failed);
			return;
		}
		try {
			started(launchSession(options, hostRows(this.services.store.ordered(), undefined), this.services.runtimeDir));
		} catch (error) {
			failed(error as Error);
		}
	}

	private workspaceCopies(): void {
		const row = this.selected();
		const cwd = row && !row.host && rowCwd(row);
		if (!cwd) return this.notify("Select a local workspace session first", true);
		let text = "Checking approved copies…";
		this.read("Workspace copies · advisory · refreshes while open", () => text, false, true);
		const opened = this.overlay;
		const refresh = async () => {
			if (this.overlay !== opened) return;
			try {
				text = workspaceText(await workspaceHarness().presence(cwd, AbortSignal.timeout(15000)));
			} catch {
				text = "Workspace unavailable. Check runtime, bindings, selected workspace and grants. Presence unknown.";
			}
			if (this.overlay !== opened) return;
			this.services.tui.requestRender();
			setTimeout(refresh, 15000).unref();
		};
		void refresh();
	}

	/** With remote hosts configured, `n` first asks where the session should run. */
	private newSession(): void {
		const remotes = [...this.services.network.remotes.values()];
		if (!remotes.length) return this.pickProject(undefined);
		const items: SelectItem[] = [
			{ value: "", label: hostname(), description: "this machine" },
			...remotes.map((remote) => ({ value: remote.name, label: remote.name, description: hostStatusText(remote, Date.now()) })),
		];
		this.show(
			new Picker({
				title: "New session on…",
				items,
				onSelect: (item) => {
					this.closeOverlay();
					this.pickProject(item.value || undefined);
				},
				onCancel: () => this.closeOverlay(),
			}),
		);
	}

	private pickProject(host: string | undefined): void {
		const live = openCwds(hostRows(this.services.store.ordered(), host));
		if (host === undefined) return this.showProjects(undefined, listProjects(this.services.sessionRoot, live), live);
		// A picker arriving late must not replace whatever the user opened meanwhile.
		const before = this.overlay;
		this.request(host, "projects", { live }).then(
			(projects) => {
				if (this.overlay === before) this.showProjects(host, projects, live);
			},
			(error: Error) => this.notify(`${host}: ${error.message}`, true),
		);
	}

	private showProjects(host: string | undefined, projects: readonly Project[], live: readonly string[]): void {
		const now = Date.now();
		const items: SelectItem[] = projects.map((project) => ({
			value: project.cwd,
			label: host === undefined ? shortPath(project.cwd) : project.cwd,
			description: `${project.sessions} session${project.sessions === 1 ? "" : "s"} · ${live.includes(project.cwd) ? "open now" : `${fmtDuration(now - project.lastActive)} ago`}`,
		}));
		const newProject: SelectItem = { value: "", label: "New project…", description: "any folder, or a new one" };
		this.show(
			new Picker({
				title: host === undefined ? "New session in…" : `New session on ${host} in…`,
				items,
				// Seen first, with the cursor where it always was: on the project used last.
				actions: [newProject],
				cursor: items.length ? 1 : 0,
				extraItem: (filter) => (host === undefined ? localDirectoryItem(filter, items) : remoteDirectoryItem(host, filter, items)),
				// A project's history is the other way into it: resume one of its saved conversations.
				onOpen: (item) => {
					const project = projects.find((candidate) => candidate.cwd === item.value);
					if (!project) return;
					if (!project.sessions) return this.notify(`No saved conversations in ${this.projectPath(host, project.cwd)}`);
					this.resumeSession(host, project.cwd);
				},
				openLabel: "history",
				onSelect: (item) => {
					if (item === newProject) return this.browseFolders(host, "~");
					this.closeOverlay();
					this.launch(host, { cwd: item.value, label: host === undefined ? basename(item.value) : hostPath.basename(item.value) });
				},
				onCancel: () => this.closeOverlay(),
			}),
		);
	}

	/**
	 * Lists the folders of `path` on `host` to start a project in one. A folder that cannot be listed leaves the
	 * listing it was chosen in (`from`) open with the reason; the first one closes the picker it was asked from.
	 */
	private browseFolders(host: string | undefined, path: string, from?: DirectoryListing): void {
		// An answer arriving late must not replace whatever the user opened meanwhile.
		const before = this.overlay;
		const listed = (listing: DirectoryListing) => {
			if (this.overlay === before) this.showFolders(host, listing);
		};
		const failed = (error: Error) => {
			if (this.overlay === before && from) return this.showFolders(host, from, error.message);
			if (this.overlay === before) this.closeOverlay();
			this.notify(`${host === undefined ? "" : `${host}: `}${error.message}`, true);
		};
		if (host !== undefined) return void this.request(host, "directories", { path }).then(listed, failed);
		let listing: DirectoryListing;
		try {
			listing = listDirectories(path);
		} catch (error) {
			return failed(error as Error);
		}
		listed(listing);
	}

	/** One folder of `host`: open pi in it, make a new folder in it, or go to another. `problem` says why the last step failed. */
	private showFolders(host: string | undefined, listing: DirectoryListing, problem?: string): void {
		const paths = host === undefined ? { basename, join } : hostPath;
		const here = this.projectPath(host, listing.path);
		const open: SelectItem = { value: "open", label: "Open pi here", description: here };
		const create: SelectItem = { value: "create", label: "New folder…", description: "create it and open pi" };
		const up: SelectItem | undefined = listing.parent === null ? undefined : { value: "up", label: "..", description: this.projectPath(host, listing.parent) };
		const note = problem ? theme.error(`✖ ${problem}`) : listing.truncated ? theme.dim(`the first ${listing.directories.length} folders; type a path to go to another`) : undefined;
		this.show(
			new Picker({
				title: `New project in ${here}`,
				items: listing.directories.map((name) => ({ value: paths.join(listing.path, name), label: `${name}/` })),
				actions: up ? [open, create, up] : [open, create],
				note,
				extraItem: (filter) => (typedPath(host, filter) ? { value: filter, label: `go to ${filter}`, description: host === undefined ? "directory" : `directory on ${host}` } : undefined),
				onSelect: (item) => {
					if (item === open) {
						this.closeOverlay();
						this.launch(host, { cwd: listing.path, label: paths.basename(listing.path) });
					} else if (item === create) this.newFolder(host, listing);
					else this.browseFolders(host, item === up ? listing.parent! : item.value, listing);
				},
				onCancel: () => this.closeOverlay(),
			}),
		);
	}

	/** Asks for the name of a new folder in `listing`'s directory and starts pi in it; Esc returns to the listing. */
	private newFolder(host: string | undefined, listing: DirectoryListing): void {
		this.show(
			new TextPrompt(`New folder in ${this.projectPath(host, listing.path)}`, "", "create and open", (name) => {
				let folder: string;
				try {
					folder = folderName(name);
				} catch (error) {
					return this.showFolders(host, listing, (error as Error).message);
				}
				this.closeOverlay();
				this.launch(host, { cwd: (host === undefined ? join : hostPath.join)(listing.path, folder), label: folder, create: true });
			}, () => this.showFolders(host, listing)),
		);
	}

	private recoveryFor(row: SessionRow): InterruptedSession | undefined {
		return this.services.interruptedSessions().find((entry) => entry.host === row.host && entry.instanceId === row.bridge?.instanceId);
	}

	private pickInterrupted(): void {
		const entries = this.services.interruptedSessions();
		if (!entries.length) return this.notify("No interrupted sessions recorded on connected hosts");
		this.show(new Picker({
			title: "Interrupted sessions · no graceful shutdown recorded",
			items: entries.map((entry, index) => ({ value: String(index), label: `${entry.name || (entry.host === undefined ? basename(entry.cwd) : hostPath.basename(entry.cwd))} · ${entry.sessionId}`, description: this.projectPath(entry.host, entry.cwd) })),
			onSelect: (item) => {
				const entry = entries[Number(item.value)];
				this.show(new Picker({
					title: `${entry.name || (entry.host === undefined ? basename(entry.cwd) : hostPath.basename(entry.cwd))} · ${this.projectPath(entry.host, entry.cwd)}`,
					items: [
						{ value: "resume", label: "Resume interrupted session", description: `pi --session ${entry.sessionFile}` },
						{ value: "dismiss", label: "Dismiss recovery suggestion", description: "Keeps the saved conversation" },
					],
					onSelect: (action) => {
						this.closeOverlay();
						if (action.value === "resume") this.confirmRecovery(entry);
						else this.confirm("Dismiss recovery", `Dismiss ${entry.name || entry.sessionId}? The saved conversation is not deleted.`, () => this.dismissRecovery(entry));
					},
					onCancel: () => this.closeOverlay(),
				}));
			},
			onCancel: () => this.closeOverlay(),
		}));
	}

	private confirmRecovery(entry: InterruptedSession): void {
		this.confirm("Resume interrupted session", `No graceful shutdown was recorded for ${entry.name || entry.sessionId} in ${this.projectPath(entry.host, entry.cwd)}. Resume with pi --session ${entry.sessionFile}?`, () => {
			const rows = hostRows(this.services.store.ordered(), entry.host);
			const blocked = resumeBlocked(rows, entry.cwd, entry.sessionFile);
			if (blocked) return this.notify(blocked, true);
			this.services.resumeInterrupted(entry).then((name) => {
				const replaces = rows.find((row) => row.exitedAt !== undefined && row.bridge?.instanceId === entry.instanceId);
				this.services.store.expectLaunch(name, replaces?.slot, replaces?.key, entry.host);
				this.notify(`started ${name}; recovery clears when pi reconnects (a to attach)`);
			}, (error: Error) => this.notify(`recovery failed: ${error.message}`, true));
		});
	}

	private dismissRecovery(entry: InterruptedSession): void {
		this.services.dismissInterrupted(entry).then(
			() => this.notify("Recovery suggestion dismissed; saved conversation kept"),
			(error: Error) => this.notify(`dismiss failed: ${error.message}`, true),
		);
	}

	private pickSession(row: SessionRow): void {
		const cwd = rowCwd(row);
		if (!cwd) return this.notify("Unknown project directory", true);
		this.resumeSession(row.host, cwd, row.exitedAt !== undefined ? row : undefined);
	}

	/** `cwd`'s saved conversations on `host`, to resume one; `replaces` is the exited row it takes over, if any. */
	private resumeSession(host: string | undefined, cwd: string, replaces?: SessionRow): void {
		if (host === undefined) return this.showSessions(host, cwd, listSessions(this.services.sessionRoot, cwd, this.services.usage), replaces);
		// A picker arriving late must not replace whatever the user opened meanwhile.
		const before = this.overlay;
		this.request(host, "sessions", { cwd }).then(
			(sessions) => {
				if (this.overlay === before) this.showSessions(host, cwd, sessions, replaces);
			},
			(error: Error) => this.notify(`${host}: ${error.message}`, true),
		);
	}

	private showSessions(host: string | undefined, cwd: string, sessions: readonly SessionSummary[], replaces?: SessionRow): void {
		// Session files are paths on the session's host.
		const open = new Map<string, SessionRow>();
		for (const other of hostRows(this.services.store.ordered(), host)) {
			if (other.exitedAt !== undefined) continue;
			if (other.bridge?.sessionFile) open.set(other.bridge.sessionFile, other);
		}
		const now = Date.now();
		const items: SelectItem[] = sessions.map((session) => {
			const holder = open.get(session.path);
			const usage = session.cost !== undefined ? ` · ${fmtTokens(session.tokens ?? 0)} tok · $${fmtCost(session.cost)} (30d)` : "";
			return {
				value: session.path,
				label: session.title,
				description: holder ? `open in slot ${holder.slot ?? "·"}` : `${fmtDuration(now - session.lastActive)} ago${usage}`,
			};
		});
		// Resuming the exited row's own session is the common case: put it first.
		const own = replaces?.bridge?.sessionFile;
		if (own) items.sort((a, b) => Number(b.value === own) - Number(a.value === own));
		this.show(
			new Picker({
				title: `Resume in ${this.projectPath(host, cwd)}`,
				items,
				onSelect: (item) => {
					if (open.has(item.value)) {
						this.notify("That session is already open; select its row instead", true);
						return;
					}
					this.closeOverlay();
					const rows = hostRows(this.services.store.ordered(), host);
					const blocked = resumeBlocked(rows, cwd, item.value);
					if (blocked) return this.notify(blocked, true);
					// An exited row that was running this conversation gives way to the pi resuming it, here as from `r`.
					const replaced = replaces ?? rows.find((row) => row.exitedAt !== undefined && row.bridge?.sessionFile === item.value);
					this.launch(host, { cwd, label: host === undefined ? basename(cwd) : hostPath.basename(cwd), sessionFile: item.value }, replaced);
				},
				onCancel: () => this.closeOverlay(),
			}),
		);
	}

	private openPeek(row: SessionRow): void {
		const sty = rowSty(row);
		if (!sty || row.exitedAt !== undefined) return this.notify(this.noScreenReason(row), true);
		const window = rowWindow(row);
		let lines: string[] | undefined;
		let refresh: () => void;
		if (row.host === undefined) {
			const file = join(this.services.runtimeDir, `peek-${row.pid}.txt`);
			this.peekFile = file;
			refresh = () => {
				lines = readHardcopy(file) ?? lines;
				requestHardcopy(sty, window, file);
				this.services.tui.requestRender();
			};
		} else {
			const host = row.host;
			let waiting = false;
			refresh = () => {
				if (waiting) return;
				waiting = true;
				this.request(host, "peek", { pid: row.pid, sty, window })
					.then(
						(capture) => {
							lines = capture ?? lines;
							this.services.tui.requestRender();
						},
						// The peek keeps the last capture; the host's status line tells why it stopped.
						() => {},
					)
					.finally(() => {
						waiting = false;
					});
			};
		}
		refresh();
		this.peekTimer = setInterval(refresh, PEEK_REFRESH_MS);
		this.peekTimer.unref();
		this.show(
			new Peek({
				title: `peek · ${rowLabel(row)} · screen ${sty}`,
				lines: () => lines,
				height: () => Math.floor(this.services.tui.terminal.rows * 0.85),
				onKey: (data) => {
					if (matchesKey(data, Key.escape) || data === "v" || data === "q") this.closeOverlay();
					else if (data === "p") {
						this.closeOverlay();
						this.compose(row);
					} else if (data === "a") {
						this.closeOverlay();
						void this.attach(row);
					} else if (data === "x") {
						this.closeOverlay();
						this.rowAction(row, "x");
					}
				},
			}),
			{ width: "90%", maxHeight: "85%" },
		);
	}

	/** One machine with everything known about it, in a popup at `at`: under its cell among the hosts. It follows the machine as the grid does. */
	private showMachine(host: string | undefined, at: { row: number; col: number }): void {
		this.show(
			new Panel({
				title: `Host · ${host ?? LOCAL_NAME}`,
				body: (width) => hostInfo(this.viewContext(), host, width),
				keys: [["Esc", "close"]],
				onKey: (data) => {
					if (matchesKey(data, Key.escape) || data === "q") this.closeOverlay();
				},
			}),
			{ width: MACHINE_POPUP_WIDTH, ...at },
		);
		this.machinePopup = this.overlay;
	}

	/** Every machine with everything known about it. */
	private showHosts(): void {
		this.show(
			new Panel({
				title: "Hosts",
				body: (width) => hostsTable(this.viewContext(), width),
				keys: [["Esc", "close"]],
				onKey: (data) => {
					if (matchesKey(data, Key.escape) || data === "h" || data === "q") this.closeOverlay();
				},
			}),
			{ width: "90%", minWidth: 100 },
		);
	}

	/** Plain text full screen, read again on every render: a tool's output, a job's log. */
	private read(title: string, text: () => string, follow = false, fit = false): void {
		this.show(
			new Reader({
				title,
				text,
				plain: true,
				keepPosition: true,
				follow,
				fit,
				height: () => this.services.tui.terminal.rows,
				keys: [["Home/End", "top/end"], ["Esc", "close"]],
				onKey: (data) => {
					if (matchesKey(data, Key.escape) || data === "q") this.closeOverlay();
				},
			}),
			{ width: "100%", maxHeight: "100%" },
		);
	}

	private openReader(row: SessionRow): void {
		if (!row.bridge?.lastSaid) return this.notify(`${rowLabel(row)} has not replied yet`, true);
		const store = this.services.store;
		this.show(
			new Reader({
				title: `said · ${rowLabel(row)}`,
				text: () => store.rows.get(row.key)?.bridge?.lastSaid ?? "",
				height: () => this.services.tui.terminal.rows,
				keys: [["p", "prompt"], ["Esc", "close"]],
				onKey: (data) => {
					if (matchesKey(data, Key.escape) || data === "s" || data === "q") this.closeOverlay();
					else if (data === "p") {
						this.closeOverlay();
						this.compose(row);
					}
				},
			}),
			{ width: "100%", maxHeight: "100%" },
		);
	}

	/** Why a local session cannot be attached or peeked at, in this machine's own terms. */
	private noScreenReason(row: SessionRow): string {
		if (row.host === undefined && WINDOWS) return `${rowLabel(row)} runs in a Windows Terminal tab; attaching and peeking need GNU screen, which Windows does not have`;
		return `${rowLabel(row)} is not running inside screen`;
	}

	private async attach(row: SessionRow): Promise<void> {
		const sty = rowSty(row);
		if (!sty || row.exitedAt !== undefined) return this.notify(this.noScreenReason(row), true);
		const tui = this.services.tui;
		this.attached = true;
		tui.stop({ preserveScreen: true });
		process.stdout.write(`\x1b[2J\x1b[H[pi-dash] attaching to ${sty}${row.host === undefined ? "" : ` on ${row.host}`} — press Ctrl-a d to return\n`);
		try {
			await attachSession(sty, rowWindow(row), row.host);
		} finally {
			this.attached = false;
			tui.start();
			// Renders requested while stopped are dropped; force a full redraw.
			tui.requestRender(true);
		}
	}
}

/** A typed directory on this machine that the project list does not have. */
function localDirectoryItem(filter: string, items: readonly SelectItem[]): SelectItem | undefined {
	const expanded = filter.startsWith("~") ? join(homedir(), filter.slice(1)) : filter;
	if (!isAbsolute(expanded) || items.some((item) => item.value === expanded)) return undefined;
	const path = resolve(expanded);
	try {
		return existsSync(path) && statSync(path).isDirectory() ? { value: path, label: `open ${shortPath(path)}`, description: "directory" } : undefined;
	} catch {
		return undefined;
	}
}

/** Whether typed text names a directory of `host` outright: an absolute path, or one under its home (`~`). */
function typedPath(host: string | undefined, text: string): boolean {
	return /^~([/\\]|$)/.test(text) || (host === undefined ? isAbsolute(text) : hostPath.isAbsolute(text));
}

/** A typed directory on a remote host; the host checks it when the session starts (`~` is its home). */
function remoteDirectoryItem(host: string, filter: string, items: readonly SelectItem[]): SelectItem | undefined {
	if (!/^(\/|~(\/|$))/.test(filter) || items.some((item) => item.value === filter)) return undefined;
	return { value: filter, label: `open ${filter}`, description: `directory on ${host}` };
}
