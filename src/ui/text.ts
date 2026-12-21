/**
 * Plain-text helpers for cell content that comes from tools, scripts and files.
 */

/** `text` with every run of whitespace, newlines included, collapsed to one space and trimmed. */
export function oneLine(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

/** `lines` without the blank lines at its start and end. */
export function trimBlank(lines: readonly string[]): string[] {
	let start = 0;
	let end = lines.length;
	while (start < end && lines[start].trim() === "") start++;
	while (end > start && lines[end - 1].trim() === "") end--;
	return lines.slice(start, end);
}
