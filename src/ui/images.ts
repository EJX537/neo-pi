/**
 * Rows that hold an inline image. An image is a zero-width sequence with its whole file in it, often
 * megabytes, and pi-tui's column functions step through a row character by character. A frame that
 * measures such a row takes its sequences out first.
 */

import { sliceByColumn, visibleWidth } from "@earendil-works/pi-tui";

const SEQUENCES = /\x1b_G[^\x1b]*\x1b\\|\x1b\]1337;File=[^\x07\x1b]*(?:\x07|\x1b\\)/g;

/** `line` with its text and styles, and no image. */
export function withoutImages(line: string): string {
	return line.replace(SEQUENCES, "");
}

/** The first `columns` columns of `line`, padded with blanks to that width, with the images that start in them. */
export function leftOfColumn(line: string, columns: number, reset: string): string {
	let out = "";
	let width = 0;
	let last = 0;
	const take = (text: string): boolean => {
		const part = sliceByColumn(text, 0, columns - width, true);
		out += part;
		const fits = visibleWidth(text) < columns - width;
		width += visibleWidth(part);
		return fits;
	};
	let open = true;
	for (const match of line.matchAll(SEQUENCES)) {
		open = take(line.slice(last, match.index));
		if (!open) break;
		out += match[0];
		last = match.index + match[0].length;
	}
	if (open) take(line.slice(last));
	return `${out}${reset}${" ".repeat(Math.max(0, columns - width))}`;
}
