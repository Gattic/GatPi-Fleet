// A selection in a scrolling list: the cursor, the rows in view, and where they were last drawn.
import type { TuiMouseEvent } from "@earendil-works/pi-tui";

export interface ListWindow {
	/** First row in view. */
	start: number;
	/** One past the last row in view. */
	end: number;
}

export class Cursor {
	/** The selected row; `view` keeps it inside the list. */
	index = 0;
	private first = 0;
	private rows = 1;
	private drawn = 0;
	private line = -1;
	private centering = false;

	move(delta: number, count: number): void {
		this.index = Math.max(0, Math.min(count - 1, this.index + delta));
	}

	/** Rows a page key moves by: those last drawn, less one of context. */
	get stride(): number {
		return Math.max(1, this.rows - 1);
	}

	page(direction: -1 | 1, count: number): void {
		this.move(direction * this.stride, count);
	}

	/** Select `index`; with `center`, the next view scrolls it to the middle. */
	to(index: number, center = false): void {
		this.index = Math.max(0, index);
		this.centering ||= center;
	}

	/**
	 * The rows of a list of `count` to draw in `rows` lines, scrolled no further than the selection needs.
	 * `line` is the screen line the first of them is drawn on, for the mouse.
	 */
	view(count: number, rows: number, line = -1): ListWindow {
		this.rows = Math.max(1, rows);
		this.line = line;
		this.index = Math.max(0, Math.min(this.index, count - 1));
		if (this.centering) this.first = this.index - Math.floor(this.rows / 2);
		this.centering = false;
		if (this.index < this.first) this.first = this.index;
		if (this.index >= this.first + this.rows) this.first = this.index - this.rows + 1;
		this.first = Math.max(0, Math.min(this.first, count - this.rows));
		this.drawn = Math.min(count, this.first + this.rows) - this.first;
		return { start: this.first, end: this.first + this.drawn };
	}

	/** The row last drawn on screen line `y`, if the list was drawn there. */
	rowAt(y: number): number | undefined {
		return this.line >= 0 && y >= this.line && y < this.line + this.drawn ? this.first + y - this.line : undefined;
	}
}

/**
 * A left press or click on a drawn row of `cursor`'s list. The press has to be claimed for its
 * release to arrive as a click, so both are reported; only `released` acts.
 */
export function listClick(event: TuiMouseEvent, cursor: Cursor): { row: number; released: boolean } | undefined {
	if (event.button !== "left" || (event.type !== "press" && event.type !== "click")) return undefined;
	const row = cursor.rowAt(event.y);
	return row === undefined ? undefined : { row, released: event.type === "click" };
}

/** A scroll position in text that has no selection. */
export class Scroll {
	private offset = 0;
	private rows = 1;

	by(lines: number): void {
		this.offset = Math.max(0, this.offset + lines);
	}

	page(direction: -1 | 1): void {
		this.by(direction * Math.max(1, this.rows - 1));
	}

	to(position: "top" | "end"): void {
		this.offset = position === "top" ? 0 : Number.MAX_SAFE_INTEGER;
	}

	/** The lines of `count` to draw in `rows`. */
	view(count: number, rows: number): ListWindow {
		this.rows = Math.max(1, rows);
		this.offset = Math.max(0, Math.min(this.offset, count - this.rows));
		return { start: this.offset, end: Math.min(count, this.offset + this.rows) };
	}
}
