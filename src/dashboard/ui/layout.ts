// Placing blocks of lines: side by side in columns, and chips flowing into rows.
import { visibleWidth } from "@earendil-works/pi-tui";
import { fit } from "./format.ts";
import { theme } from "./theme.ts";

export interface Column {
	lines: readonly string[];
	width: number;
}

/** Columns taken between two columns: a space, the rule and a space. */
const SEPARATOR = 3;

/** Widths of `count` columns that share `width` with their separators; the last one takes the remainder. */
export function columnWidths(width: number, count: number): number[] {
	const each = Math.floor((width - SEPARATOR * (count - 1)) / count);
	return Array.from({ length: count }, (_, index) => (index === count - 1 ? width - SEPARATOR * (count - 1) - each * (count - 1) : each));
}

/** `parts` side by side with a faint rule between them, as tall as the tallest (or `rows`, when it is fewer). */
export function columns(parts: readonly Column[], rows = Number.POSITIVE_INFINITY): string[] {
	const count = Math.min(rows, Math.max(0, ...parts.map((part) => part.lines.length)));
	const lines: string[] = [];
	for (let index = 0; index < count; index++) lines.push(parts.map((part) => fit(part.lines[index] ?? "", part.width)).join(` ${theme.faint("│")} `));
	return lines;
}

/** Where a chip is put: its row, and its first column there. */
export interface Place {
	row: number;
	start: number;
}

/** Chips of `sizes` columns in order, `gap` spaces apart, in as many rows of `width` as they need. A chip wider than a row has one to itself. */
export function flowPlaces(sizes: readonly number[], width: number, gap: number): Place[] {
	let row = 0;
	let used = 0;
	return sizes.map((size) => {
		if (used > 0 && used + gap + size > width) {
			row++;
			used = 0;
		}
		const start = used > 0 ? used + gap : 0;
		used = start + size;
		return { row, start };
	});
}

/** `chips` drawn where `flowPlaces` puts them. */
export function flow(chips: readonly string[], width: number, gap: number): string[] {
	const rows: string[] = [];
	flowPlaces(chips.map(visibleWidth), width, gap).forEach((place, index) => {
		rows[place.row] = `${rows[place.row] ?? ""}${place.start > 0 ? " ".repeat(gap) : ""}${chips[index]}`;
	});
	return rows;
}
