/**
 * Expanding and collapsing one cell: `enter` on the session's cursor cell, and `enter` inside a
 * message on the row the caret is on. A cell that folds items (an outline, a diff's places)
 * opens the item under the caret; it toggles the whole cell otherwise, and `shift+enter` always
 * toggles the whole cell. An item closed from inside its body leaves the caret on its head.
 *
 * Each kind decides through `CellType.toggle` what toggling means for it, and pi's own kinds flip
 * the same `expanded` flag a left click flips. The session's cursor stays where it is.
 *
 * On the session's cursor, `enter` on a cell that draws an image opens the image viewer instead.
 */

import type { Component, TuiAltScreen } from "@earendil-works/pi-tui";
import type { PiHost } from "../api/index.ts";
import { foldRoot, toggleFoldAt } from "../cells/folds.ts";
import { cellPartAt } from "../cells/parts.ts";
import { type CellKind, cellTypeOf } from "../cells/index.ts";
import type { CustomMessageInternals, ToolExecutionInternals } from "../patch/targets.ts";
import { SESSION } from "../defaults/cells.ts";
import { caretOf, raiseCaret } from "../defaults/message.ts";
import { openViewerOnCell } from "../viewer/viewer.ts";
import { cursorToggle, innermost } from "./target.ts";

/** The toggle a kind's cells offer, or none. */
export type Toggle = (cell: Component, row?: number) => boolean;

/**
 * pi's tool cell: the foldable rows its renderer drew, else the cell's own expansion, which is what
 * a click on its result region flips.
 */
function toggleTool(cell: Component, row?: number): boolean {
	const tool = cell as unknown as ToolExecutionInternals;
	const { root, top } = foldRoot(cell);
	if (row !== undefined && row >= top && toggleFoldAt(root, row - top)) return true;
	tool.setExpanded(!tool.expanded);
	return false;
}

/** A custom message: the flag its renderer draws expanded, and the folds a renderer may put in it. */
function toggleCustom(cell: Component, row?: number): boolean {
	const message = cell as unknown as CustomMessageInternals;
	if (row !== undefined && toggleFoldAt(cell, row)) return true;
	message.setExpanded(!message._expanded);
	return false;
}

/** What each built-in kind toggles. A kind missing here has no fold, so the key says so. */
export const TOGGLES: Partial<Record<CellKind, Toggle>> = { tool: toggleTool, custom: toggleCustom };

/** The innermost cell under the caret inside a message, and the row inside that cell. */
export function caretPlace(host: PiHost): { cell: Component; row: number } | undefined {
	const caret = caretOf();
	if (!caret) return undefined;
	const top = host.modes.contentSpan(caret.message)?.top;
	if (top === undefined) return undefined;
	const row = top + caret.row;
	// The block drawn inside a one-block reply is a cell of its own, and the one being read.
	const holds = (component: Component) => {
		const span = host.modes.contentSpan(component);
		return cellTypeOf(component) !== undefined && span !== undefined && row >= span.top && row < span.top + span.height;
	};
	for (const cell of host.modes.focusables(undefined, SESSION)) {
		const span = host.modes.contentSpan(cell);
		if (!span || row < span.top || row >= span.top + span.height) continue;
		const found = innermost(cell, holds) ?? cell;
		return { cell: found, row: row - (host.modes.contentSpan(found)?.top ?? span.top) };
	}
	return undefined;
}

/**
 * Toggle the cell under the cursor, or with `whole` the one the caret is in without its items. The
 * cursor stays where it is and the frame is asked for: a cell that grew below the view is followed
 * the way `j`/`k` follow the cursor.
 */
export function toggleAtCursor(host: PiHost, whole: boolean): void {
	const place = whole ? undefined : caretPlace(host);
	// `enter` on the session's cursor opens a cell's image; `toggleWhole` still expands that cell.
	const target = host.modes.target(SESSION);
	if (!whole && !place && target && openViewerOnCell(host.tui as TuiAltScreen, target)) return;
	const cell = place?.cell ?? cursorToggle(host.modes.target(SESSION));
	if (!cell) {
		host.pi.ui.notify("No cell under the cursor", "info");
		return;
	}
	const type = cellTypeOf(cell);
	if (!type?.toggle) {
		host.pi.ui.notify(type ? `No toggle for this ${type.kind} cell` : "No toggle for this cell", "info");
		return;
	}
	const item = place && cellPartAt(cell, place.row);
	if (type.toggle(cell, place?.row) && item) raiseCaret(place.row - item.top);
	const path = host.modes.path(SESSION);
	if (path.length > 0) host.modes.setPath(path, SESSION);
	else host.tui.requestRender();
}
