/**
 * Rounded-frame border rendering.
 *
 * `frameLine` fits a left-aligned and a right-aligned label into one horizontal
 * border, truncating the labels (right first, then left) when the terminal is
 * too narrow.
 */

import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

/** Minimum number of ─ characters kept between the two labels. */
const MIN_GAP = 3;

export interface FrameLineOptions {
	/** Already-styled left label, including its own surrounding spaces. */
	left?: string;
	/** Already-styled right label, including its own surrounding spaces. */
	right?: string;
	/** Total line width in cells. */
	width: number;
	/** Paints border glyphs (corners + fill). */
	paint: (text: string) => string;
	/** `true` → ╭ ╮, `false` → ╰ ╯. */
	top: boolean;
	/** ─ padding between the corner and the label. */
	pad?: number;
}

/**
 * Join as many leading segments as fit into `budget` cells, dropping whole
 * segments from the tail rather than letting `frameLine` cut one in half.
 * Returns a label with its surrounding spaces, or "" when nothing fits.
 */
export function fitSegments(segments: string[], separator: string, budget: number): string {
	if (budget <= 2) return "";
	const room = budget - 2; // the label's leading and trailing space
	const separatorWidth = visibleWidth(separator);
	const kept: string[] = [];
	let used = 0;

	for (const segment of segments) {
		const cost = visibleWidth(segment) + (kept.length > 0 ? separatorWidth : 0);
		if (used + cost > room) break;
		kept.push(segment);
		used += cost;
	}

	return kept.length > 0 ? ` ${kept.join(separator)} ` : "";
}

export function frameLine({ left = "", right = "", width, paint, top, pad = 1 }: FrameLineOptions): string {
	if (width <= 0) return "";
	const leftCorner = top ? "╭" : "╰";
	const rightCorner = top ? "╮" : "╯";
	if (width === 1) return paint(leftCorner);
	if (width === 2) return paint(leftCorner + rightCorner);

	const padWidth = Math.max(0, Math.min(pad, Math.floor((width - 2) / 2)));
	const fixed = 2 + padWidth * 2;

	let leftLabel = left;
	let rightLabel = right;
	const overflows = () => fixed + visibleWidth(leftLabel) + visibleWidth(rightLabel) + MIN_GAP > width;

	while (overflows() && visibleWidth(rightLabel) > 0) {
		rightLabel = truncateToWidth(rightLabel, Math.max(0, visibleWidth(rightLabel) - 1), "");
	}
	while (overflows() && visibleWidth(leftLabel) > 0) {
		leftLabel = truncateToWidth(leftLabel, Math.max(0, visibleWidth(leftLabel) - 1), "");
	}

	const gap = Math.max(0, width - fixed - visibleWidth(leftLabel) - visibleWidth(rightLabel));
	const padding = paint("─".repeat(padWidth));

	return (
		paint(leftCorner) + padding + leftLabel + paint("─".repeat(gap)) + rightLabel + padding + paint(rightCorner)
	);
}

/** A content row: `│ … │`, padded to the frame's inner width. */
export function frameRow(
	content: string,
	contentWidth: number,
	innerWidth: number,
	paddingX: number,
	paint: (text: string) => string,
): string {
	const filler = " ".repeat(Math.max(0, innerWidth - paddingX * 2 - contentWidth));
	const side = " ".repeat(paddingX);
	return `${paint("│")}${side}${content}${filler}${side}${paint("│")}`;
}
