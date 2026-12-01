// The form a memory is written or rewritten in: its kind, title, text, tags, how well founded it is
// and how confident. Tab walks the fields; nothing is kept until it is saved, and a save that is
// refused leaves the form open with what was typed.
import { Container, Editor, type Focusable, Input, Key, matchesKey, type TUI } from "@earendil-works/pi-tui";
import { MEMORY_VERIFICATIONS, type MemoryDraft } from "../../manager/memory/change.ts";
import { MEMORY_TYPES } from "../../manager/memory/entries.ts";
import { MEMORY_CONTENT_LIMIT, MEMORY_TITLE_LIMIT } from "../../manager/memory/query.ts";
import { fit } from "./format.ts";
import { editorTheme, frame, frameInner } from "./overlays.ts";
import { keyHints, theme } from "./theme.ts";
import { chips, plainLines } from "./views/shared.ts";

export interface MemoryFormOptions {
	title: string;
	draft: MemoryDraft;
	/** Keeps the memory. A rejection is shown in the form, which stays open with what was typed. */
	save: (draft: MemoryDraft) => Promise<void>;
	onCancel: () => void;
}

const FIELDS = ["type", "title", "content", "tags", "verification", "confidence"] as const;
type Field = (typeof FIELDS)[number];
const LABELS: Record<Field, string> = { type: "KIND", title: "TITLE", content: "TEXT", tags: "TAGS", verification: "FOUNDED", confidence: "CONFIDENCE" };
const GUTTER = 12;
/** Lines of the text shown while another field is being written. */
const TEXT_ROWS = 6;

export class MemoryForm extends Container implements Focusable {
	private readonly options: MemoryFormOptions;
	private readonly title = new Input({ prompt: theme.accent("› ") });
	private readonly tags = new Input({ prompt: theme.accent("› "), placeholder: "words, each once", placeholderStyle: theme.dim });
	private readonly confidence = new Input({ prompt: theme.accent("› ") });
	private readonly content: Editor;
	/** What a person may choose, and what the memory already says when that is something else. */
	private readonly verifications: string[];
	private type: MemoryDraft["type"];
	private verification: string;
	private field: Field;
	private error = "";
	private saving = false;
	private _focused = false;

	constructor(tui: TUI, options: MemoryFormOptions) {
		super();
		this.options = options;
		const draft = options.draft;
		this.type = draft.type;
		this.verification = draft.verification;
		this.verifications = MEMORY_VERIFICATIONS.includes(draft.verification as (typeof MEMORY_VERIFICATIONS)[number]) ? [...MEMORY_VERIFICATIONS] : [...MEMORY_VERIFICATIONS, draft.verification];
		this.title.setValue(draft.title);
		this.tags.setValue(draft.tags.join(" "));
		this.confidence.setValue(draft.confidence.toFixed(2));
		this.content = new Editor(tui, editorTheme);
		// Enter is a new line of the text here; the form is saved by its own key.
		this.content.disableSubmit = true;
		this.content.setText(draft.content);
		for (const input of [this.title, this.tags, this.confidence]) input.onSubmit = () => this.move(1);
		// A new memory starts at its title; one being rewritten at its text.
		this.field = draft.title ? "content" : "title";
	}

	get focused(): boolean {
		return this._focused;
	}

	set focused(value: boolean) {
		this._focused = value;
		this.title.focused = value && this.field === "title";
		this.tags.focused = value && this.field === "tags";
		this.confidence.focused = value && this.field === "confidence";
		this.content.focused = value && this.field === "content";
	}

	private move(by: number): void {
		this.field = FIELDS[(FIELDS.indexOf(this.field) + by + FIELDS.length) % FIELDS.length];
		this.focused = this._focused;
	}

	/** What the form says now. Text that is no number is not a confidence. */
	private draft(): MemoryDraft | string {
		const confidence = Number(this.confidence.getValue().trim().replace(",", "."));
		if (this.confidence.getValue().trim() === "" || !Number.isFinite(confidence)) return "Confidence is a number from 0 to 1";
		return { type: this.type, title: this.title.getValue(), content: this.content.getExpandedText(), tags: this.tags.getValue().split(/[\s,]+/).filter(Boolean), verification: this.verification, confidence };
	}

	private save(): void {
		const draft = this.draft();
		if (typeof draft === "string") {
			this.error = draft;
			return;
		}
		this.error = "";
		this.saving = true;
		this.options.save(draft).then(
			() => {
				this.saving = false;
			},
			(error: Error) => {
				this.saving = false;
				this.error = error.message;
			},
		);
	}

	handleInput(data: string): void {
		if (matchesKey(data, Key.escape)) return this.options.onCancel();
		// The change is on its way: what is typed meanwhile would not be part of it.
		if (this.saving) return;
		if (matchesKey(data, Key.ctrl("s"))) return this.save();
		if (matchesKey(data, Key.tab)) return this.move(1);
		if (matchesKey(data, Key.shift("tab"))) return this.move(-1);
		this.error = "";
		switch (this.field) {
			case "type":
			case "verification": {
				const options: readonly string[] = this.field === "type" ? MEMORY_TYPES : this.verifications;
				const step = matchesKey(data, Key.left) ? -1 : matchesKey(data, Key.right) || data === " " ? 1 : 0;
				if (matchesKey(data, Key.enter) || matchesKey(data, Key.down)) this.move(1);
				else if (matchesKey(data, Key.up)) this.move(-1);
				else if (step) {
					const next = options[(options.indexOf(this.field === "type" ? this.type : this.verification) + step + options.length) % options.length];
					if (this.field === "type") this.type = next as MemoryDraft["type"];
					else this.verification = next;
				}
				return;
			}
			case "content":
				if (matchesKey(data, Key.enter)) this.content.insertTextAtCursor("\n");
				else this.content.handleInput(data);
				return;
			default:
				this[this.field].handleInput(data);
		}
	}

	render(width: number): string[] {
		const inner = frameInner(width);
		const room = Math.max(1, inner - GUTTER);
		const label = (field: Field) => (field === this.field ? theme.bold(theme.accent(fit(LABELS[field], GUTTER))) : theme.dim(fit(LABELS[field], GUTTER)));
		const row = (field: Field, lines: readonly string[]) => lines.map((line, index) => `${index === 0 ? label(field) : " ".repeat(GUTTER)}${line}`);
		const text = this.content.getExpandedText();
		// Only the field being written draws its cursor: the others show what they hold.
		const line = (field: "title" | "tags" | "confidence", empty = "") => {
			if (field === this.field) return this[field].render(room);
			const value = this[field].getValue();
			return [fit(`${theme.dim("› ")}${value ? theme.text(value) : theme.dim(empty)}`, room)];
		};
		const written = plainLines(text, room);
		const shown = this.field === "content" ? this.content.render(room)
			: !text.trim() ? [theme.dim("—")]
			: written.length > TEXT_ROWS ? [...written.slice(0, TEXT_ROWS - 1), theme.dim(`… ${written.length - TEXT_ROWS + 1} more lines`)] : written;
		const body = [
			...row("type", [chips(MEMORY_TYPES, this.type)]),
			...row("title", line("title")),
			...row("content", shown),
			...row("tags", line("tags", "words, each once")),
			...row("verification", [chips(this.verifications, this.verification)]),
			...row("confidence", line("confidence")),
		];
		const sizes = `${this.title.getValue().length}/${MEMORY_TITLE_LIMIT} · ${text.length.toLocaleString("en-US")}/${MEMORY_CONTENT_LIMIT.toLocaleString("en-US")}`;
		body.push(this.error ? theme.error(`✖ ${this.error}`) : this.saving ? theme.dim("saving…") : theme.dim(`${" ".repeat(GUTTER)}title and text: ${sizes} characters`));
		const choosing = this.field === "type" || this.field === "verification";
		return frame(this.options.title, body, width, keyHints([["Tab", "next field"], choosing ? ["←→", "choose"] : this.field === "content" ? ["⏎", "new line"] : ["⏎", "next field"], ["Ctrl+S", "save"], ["Esc", "cancel"]]));
	}
}
