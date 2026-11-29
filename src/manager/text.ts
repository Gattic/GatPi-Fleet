// Text that came from a process, a record file or a publisher is drawn in a terminal, so it loses its
// control sequences before it reaches a view. The one sanitizer for records, logs, tool text and roadmaps.
import { stripVTControlCharacters } from "node:util";

/**
 * Strings a terminal acts on instead of showing: an operating system command (window title, clipboard,
 * hyperlink) up to its bell or string terminator, and device control, application, privacy and
 * start-of-string sequences up to theirs. Their text goes with them.
 */
const STRING_SEQUENCES = /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|[P_^X][^\x1b]*\x1b\\)/g;

const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/;

/** `value` without terminal control sequences; any control character left becomes a space. Tabs and newlines stay. */
export function safeText(value: string): string {
	// Nearly all text has nothing to remove, and a frame sanitizes every line it draws.
	if (!CONTROL.test(value)) return value;
	return stripVTControlCharacters(value.replace(STRING_SEQUENCES, "")).replace(new RegExp(CONTROL, "g"), " ");
}

/** `value` as one sanitized line: runs of whitespace become one space. */
export function safeLine(value: string): string {
	return safeText(value).replace(/\s+/g, " ").trim();
}
