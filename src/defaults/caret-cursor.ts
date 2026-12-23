/**
 * The terminal's own cursor at the caret of a message (message.ts). pi puts that cursor where a
 * component drew `CURSOR_MARKER`, and only the prompt draws one, so in a message the cursor would
 * stay wherever the last write left it. The marker goes in once pi painted the selection, since
 * the caret is a place in that selection and in no component's output.
 *
 * With pi's `showHardwareCursor` on, the terminal draws the caret, as it does in pi's prompt: the
 * one-character selection behind it is not painted, or the two would invert each other.
 */

import { CURSOR_MARKER, sliceByColumn, stripTerminalSequences, type TuiAltScreen, visibleWidth } from "@earendil-works/pi-tui";
import { graphemes } from "../copy/protocol/rows.ts";
import { findScrollBox } from "../host/locate.ts";
import { patch } from "../patch/patch.ts";
import { type LayoutBoxInternals, type SelectionInternals, tuiSelectionPaint } from "../patch/targets.ts";
import { caretEnd } from "./message.ts";

/** Outside the copy layer, which decides what the selection paints. */
const ORDER = 10;

/** Puts the terminal's cursor on the caret of every painted frame; the returned function stops it. */
export function installCaretCursor(): () => void {
	const dispose = patch(tuiSelectionPaint, {
		owner: "neo-pi.caret-cursor",
		order: ORDER,
		around(this: unknown, next, screen, layout) {
			const tui = this as TuiAltScreen;
			const at = layout && caretOnScreen(tui, layout.root);
			// A dialog or a float drawn over the transcript may place the cursor itself.
			if (!at || screen[at.row] === undefined || screen.some((line) => line.includes(CURSOR_MARKER))) return next(screen, layout);
			const rows = at.range || !tui.getShowHardwareCursor() ? [...next(screen, layout)] : [...screen];
			const line = rows[at.row];
			rows[at.row] = sliceByColumn(line, 0, at.col, true) + CURSOR_MARKER + sliceByColumn(line, at.col, Math.max(0, visibleWidth(line) - at.col), true);
			return rows;
		},
	});
	// Without the target, the terminal's cursor stays hidden and the selection still draws the caret.
	return dispose ?? (() => {});
}

/** The caret's cell on screen, read from pi's selection so both are on the same character; undefined out of view. */
function caretOnScreen(tui: TuiAltScreen, root: LayoutBoxInternals): { row: number; col: number; range: boolean } | undefined {
	const caret = caretEnd();
	if (!caret) return undefined;
	const { selectionAnchor, selectionFocus } = tui as unknown as SelectionInternals;
	const point = caret.end === "start" ? selectionAnchor : selectionFocus;
	const view = point?.scrollView as { scrollTop: number } | undefined;
	const box = view && findScrollBox(root, view);
	if (!point || !view || !box) return undefined;
	// The selection's end is the column past its last character, and the caret is on that character.
	const text = stripTerminalSequences(box.scrollContentLines?.[point.row] ?? "");
	const col = caret.end === "start" ? point.col : ([...graphemes(text)].findLast((cell) => cell.col < point.col)?.col ?? 0);
	const place = { row: box.rect.y + point.row - view.scrollTop, col: box.rect.x + col };
	const { clip } = box;
	const inView = place.row >= clip.y && place.row < clip.y + clip.height && place.col >= clip.x && place.col < clip.x + clip.width;
	return inView ? { ...place, range: caret.range } : undefined;
}
