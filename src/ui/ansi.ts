/**
 * Line helpers for cells that sit on a background.
 *
 * pi-tui's `truncateToWidth` ends every cut, and its ellipsis, with a full
 * reset (`ESC[0m`). Inside a tinted row that reset also clears the tint, so
 * the ellipsis and the rest of the line fall back to the terminal's colours.
 * These helpers keep the background through the cut.
 */

import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

/** Every text attribute and the foreground off, the background left alone. */
const KEEP_BACKGROUND = "\x1b[22;23;24;25;27;28;29;39m";

const FULL_RESETS = /\x1b\[0?m/g;
const BACKGROUND_RESETS = /\x1b\[(?:0|49)?m/g;

/** `line` with its full resets narrowed so they no longer clear the background. */
export function keepBackground(line: string): string {
	return line.replace(FULL_RESETS, KEEP_BACKGROUND);
}

/** `text` cut to `width` columns, keeping whatever background it is drawn on. */
export function truncate(text: string, width: number, ellipsis?: string): string {
	return keepBackground(truncateToWidth(text, width, ellipsis));
}

/** `line` with `background` (an SGR string) opened again after every reset that clears it. */
export function reopenBackground(line: string, background: string): string {
	return line.replace(BACKGROUND_RESETS, (reset) => reset + background);
}

/**
 * `text` cut or padded to exactly `width` columns on `background` (an SGR
 * string), which is opened again after every reset inside it. The row ends in
 * a full reset, so the background does not bleed into the next one.
 */
export function band(background: string, text: string, width: number): string {
	const fitted = truncateToWidth(text, width);
	const tail = " ".repeat(Math.max(0, width - visibleWidth(fitted)));
	return background + reopenBackground(fitted, background) + tail + "\x1b[0m";
}
