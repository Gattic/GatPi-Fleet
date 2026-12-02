// How the bridge bounds the text it publishes.

/** Characters of a tool call's one-line argument summary. */
const DETAIL_LIMIT = 80;

/** One line: whitespace collapsed, and cut with "…" beyond `limit`. */
export function clip(text: string, limit: number): string {
	const line = text.replace(/\s+/g, " ").trim();
	return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}

/** Truncates without rewriting the text, so displayed tool input and output stay as written. */
export function truncate(text: string, limit: number): string {
	return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

/** What a tool was called with, in one line: its command, path or query, else its first text argument. */
export function toolDetail(args: unknown): string {
	if (!args || typeof args !== "object") return "";
	const record = args as Record<string, unknown>;
	for (const key of ["command", "path", "file", "pattern", "query", "operation", "task"]) {
		if (typeof record[key] === "string" && record[key]) return clip(record[key] as string, DETAIL_LIMIT);
	}
	const firstString = Object.values(record).find((value) => typeof value === "string" && value);
	return typeof firstString === "string" ? clip(firstString, DETAIL_LIMIT) : "";
}
