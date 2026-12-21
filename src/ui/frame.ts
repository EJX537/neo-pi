/**
 * A rounded frame for full screens and panes:
 *
 *   ╭─ title ───────────────────── status ─╮
 *   │ a row                                │
 *   ├──────────────────────────────────────┤
 *   │ another section                      │
 *   ╰─ key hints ─────────────── 12–40/84 ─╯
 *
 * Each edge carries a label on the left and one on the right. The left one is cut first, so the
 * right one (a status, a scroll position) survives on narrow terminals.
 */

import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

/** Colours the frame's own glyphs, for example `(text) => theme.fg("borderAccent", text)`. */
type Paint = (text: string) => string;

export interface FrameEdge {
	left?: string;
	right?: string;
}

interface FrameLayout {
	top: FrameEdge;
	/** Groups of rows, with a rule between each group. */
	sections: readonly (readonly string[])[];
	bottom: FrameEdge;
}

/** Narrowest frame that still shows something between its edges. */
const MIN_WIDTH = 8;

/** `╭─ left ───── right ─╮` (or the bottom corners) in exactly `width` columns. */
function frameEdge(open: string, close: string, edge: FrameEdge, width: number, paint: Paint): string {
	const right = edge.right && visibleWidth(edge.right) > 0 ? ` ${edge.right} ` : "";
	const room = width - 6 - visibleWidth(right);
	const left = edge.left && room > 2 ? ` ${truncateToWidth(edge.left, room - 2)} ` : "";
	const fill = Math.max(0, width - 4 - visibleWidth(left) - visibleWidth(right));
	return paint(`${open}─`) + left + paint("─".repeat(fill)) + right + paint(`─${close}`);
}

/** `│text│`, with `text` cut with "…" or padded to the inner width. */
function frameRow(text: string, width: number, paint: Paint): string {
	const edge = paint("│");
	return `${edge}${truncateToWidth(text, width - 2, "…", true)}${edge}`;
}

/** `├────┤` across `width` columns. */
function frameRule(width: number, paint: Paint): string {
	return paint(`├${"─".repeat(Math.max(0, width - 2))}┤`);
}

/** The whole frame, or no lines when `width` is under 8 columns. */
export function frame(layout: FrameLayout, width: number, paint: Paint): string[] {
	if (width < MIN_WIDTH) return [];
	const lines = [frameEdge("╭", "╮", layout.top, width, paint)];
	layout.sections.forEach((section, index) => {
		if (index > 0) lines.push(frameRule(width, paint));
		for (const row of section) lines.push(frameRow(row, width, paint));
	});
	lines.push(frameEdge("╰", "╯", layout.bottom, width, paint));
	return lines;
}
