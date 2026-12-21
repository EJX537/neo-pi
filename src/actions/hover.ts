/**
 * The pointer: a right-button press on a cell opens that cell's menu at the pointer, in the
 * cell menu's float window. The menu follows the cell: it keeps the pointer's row inside the
 * cell, so a scroll moves it with the cell and closes it once that row is out of view.
 *
 * pi has no decorator API for built-in transcript components, so this patches `handleMouse` on
 * the exported component prototypes. Cells are dispatched outer-first and their wrappers call
 * `next` before checking their own actions, so the innermost registered cell under the pointer
 * wins. That cell's claim is recorded in `state.pressed`, and a cell with no actions leaves the
 * press alone, so the cell above it does not open its menu instead.
 *
 * `TuiAltScreen.dispatchMouseToLayout` closes an open menu on a press and clears the press
 * claim around the dispatch. Mouse input only reaches components in fullscreen mode, so in
 * regular mode the patches are inert.
 */

import { TuiAltScreen } from "@earendil-works/pi-tui";
import type { TUI } from "@earendil-works/pi-tui";
import { patch } from "../patch/patch.ts";
import { componentHandleMouse, layoutMouseDispatch } from "../patch/targets.ts";
import type { CellType } from "../cells/index.ts";
import { cellContentSpot, cellRowSpot } from "./target.ts";
import { openMenu } from "./menu.ts";
import { state } from "./state.ts";

const OWNER = "neo-pi.actions";

/** The menu press on one cell prototype. The layer stays; neo-pi/patch replaces it by owner. */
export function patchCell(proto: object, type: CellType): void {
	patch(componentHandleMouse(proto), {
		owner: OWNER,
		around(next, event) {
			if (event.type !== "press" || event.button !== "right") return next(event);
			const result = next(event);
			if (result) return result;
			if (state.pressed === undefined) state.pressed = this;
			// No UI (between sessions) opens no menu, so the press goes on to pi.
			if (state.pressed !== this || !state.ui || type.actions(this).length === 0) return undefined;
			const cell = this;
			// The row of the cell the pointer is on, fixed where the menu opens: every frame reads only where that row is now.
			const content = state.tui && cellContentSpot(state.tui as TuiAltScreen, cell);
			const rowInCell = content ? content.rowInCell + Math.max(0, event.screenY - content.row) : undefined;
			const follow =
				rowInCell === undefined
					? undefined
					: (tui: TUI) => {
							const at = cellRowSpot(tui as TuiAltScreen, cell, rowInCell);
							return at && { row: at.row, left: event.screenX };
						};
			openMenu(type, cell, { row: event.screenY, left: event.screenX }, follow);
			return { handled: true };
		},
	});
}

/** Close the open menu on a press outside it, and clear the right-press claim around the dispatch. */
export function patchMouseDispatch(): void {
	patch(layoutMouseDispatch, {
		owner: OWNER,
		around(next, event) {
			if (this instanceof TuiAltScreen) state.tui = this;
			if (event.type === "press") state.closeMenu?.();
			if (event.type !== "press" || event.button !== "right") return next(event);
			state.pressed = undefined;
			try {
				return next(event);
			} finally {
				state.pressed = undefined;
			}
		},
	});
}
