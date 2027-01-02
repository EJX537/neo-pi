/**
 * The frame a self-drawn tool cell uses: a one-column rail, then the content on the state's
 * background, with a blank row above and below. In this drawing `r` is the rail column:
 *
 *   r
 *   r λ Codemode  script · 3 lines
 *   r 2 calls · 0.4s
 *   r
 *
 * The frame names the rail's colour, which carries the outcome (accent while running, green done,
 * red failed), and the extension that registered a painter (`rail.ts`) draws it. Without one the
 * column is blank. Cells that use the frame set `renderShell: "self"`, else pi's own
 * box would draw a second background around it.
 */

import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { ContentColumns } from "../copy/protocol/index.ts";
import { reopenBackground } from "./ansi.ts";
import { railColumn } from "./rail.ts";

/** Columns the frame takes from each row: the rail, one space before the content and one after. */
const CHROME = 3;

/** The theme methods a frame draws with; pi's `Theme` fits. */
export interface FrameTheme {
	fg(color: string, text: string): string;
	bg(color: string, text: string): string;
}

/** A rail colour and a background, both theme colour names. */
export interface FrameTone {
	rail: string;
	bg: string;
}

export const TONES = {
	running: { rail: "accent", bg: "toolPendingBg" },
	ok: { rail: "success", bg: "toolSuccessBg" },
	error: { rail: "error", bg: "toolErrorBg" },
	/** Ended without a result: timed out or aborted. */
	stopped: { rail: "warning", bg: "toolErrorBg" },
	background: { rail: "customMessageLabel", bg: "toolPendingBg" },
} satisfies Record<string, FrameTone>;

/** The tone for pi's two result flags. */
export function toneOf(isPartial: boolean, isError: boolean): FrameTone {
	return isPartial ? TONES.running : isError ? TONES.error : TONES.ok;
}

/** The width content gets inside a frame of `width` columns. */
export function frameInner(width: number): number {
	return Math.max(1, width - CHROME);
}

/**
 * The columns of a framed row that hold content: past the rail and the space after it, and short of
 * the blank column on the right. A cell that draws its own frame declares this as its
 * `SELECTION_COLUMNS` (`neo-pi/copy`), so a copy leaves the rail out and the caret starts on
 * content rather than on the frame.
 */
export function frameContentColumns(line: number, rendered: readonly string[]): ContentColumns {
	const first = CHROME - 1;
	return { first, end: Math.max(first, visibleWidth(rendered[line] ?? "") - 1) };
}

/**
 * `lines` framed to exactly `width` columns. `top` and `bottom` add the blank padding rows, so a
 * cell drawn as two components (call, then result) pads only its outer edges.
 */
export function frameLines(lines: string[], width: number, theme: FrameTheme, tone: FrameTone, pad: { top?: boolean; bottom?: boolean } = {}): string[] {
	const rows = [...(pad.top ? [""] : []), ...lines, ...(pad.bottom ? [""] : [])];
	const inner = Math.max(1, width - 1);
	// One blank column on the right, matching the space after the rail.
	const content = Math.max(1, inner - 1);
	const open = theme.bg(tone.bg, "").replace(/\x1b\[49m$/, "");
	const rail = railColumn(theme, tone);
	return rows.map((line) => {
		const fitted = truncateToWidth(` ${line}`, content);
		const padded = fitted + " ".repeat(Math.max(0, inner - visibleWidth(fitted)));
		// The rail sits on the cell's background, so it reads as the cell's left edge.
		return theme.bg(tone.bg, rail + reopenBackground(padded, open));
	});
}
