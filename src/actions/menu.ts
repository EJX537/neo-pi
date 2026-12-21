/**
 * The action menu: a strip of action chips for one cell, opened from a right-click on the cell or
 * from `.`, in a focusable float window. Picking one runs the same `CellAction` a key runs, and
 * its answer is flashed.
 *
 * The menu belongs to its cell: the float's `layout` reads the cell's place every frame, so it
 * moves with the transcript when that scrolls. Once the cell's anchor row is out of view the
 * menu closes after that frame. Its keys belong to the `menu.cell` context, and a press outside
 * closes it through the mouse dispatch layer.
 */

import { TuiAltScreen } from "@earendil-works/pi-tui";
import type { Component, TUI } from "@earendil-works/pi-tui";
import type { CellAction, CellType } from "../cells/index.ts";
import { record } from "../log/index.ts";
import { ActionStrip } from "../ui/action-strip.ts";
import { bufDelete, bufRedraw, createBuf, listBufs } from "../windows/buffers.ts";
import { on } from "../windows/events.ts";
import { state as windowState } from "../windows/state.ts";
import type { ComponentBuf, FloatPlacement, Win } from "../windows/types.ts";
import { getCurrentWin, listWins, openWin, setCurrentWin, winClose } from "../windows/windows.ts";
import { type OpenMenu, state } from "./state.ts";

/** Rows the action strip takes: chips, then the rule. */
const MENU_HEIGHT = 2;

/** The context of the menu's float window: its keys run the menu commands. */
export const MENU_CONTEXT = "menu.cell";

/**
 * Where the menu anchors on the last frame. `.` gives the cell's first row with content and the
 * column past its right edge, so the menu ends there. A right-click gives the pointer's row and
 * column, so the menu starts there, shifted left when it would run off the screen.
 */
export type Anchor = { row: number; right: number } | { row: number; left: number };

/** Where the menu goes on the frame it is drawn on; undefined when its cell is out of view. */
export type Follow = (tui: TUI) => Anchor | undefined;

/** Open the menu for `cell` at `at`, above or below it as the cell asks; centered when nothing located it. */
export function openMenu(type: CellType, cell: Component, at: Anchor | undefined, follow?: Follow): void {
	const ui = state.ui;
	if (!ui) return;
	// One menu at a time: a second open closes the first, as a new press does.
	if (state.closeMenu) state.closeMenu();
	const { kind, actions: actionsOf, menu } = type;
	const actions = actionsOf(cell);
	if (actions.length === 0) {
		ui.notify(`No actions for this ${kind} cell`, "info");
		return;
	}
	const previous = getCurrentWin();
	const tui = windowState().mount?.tui ?? (state.tui as TuiAltScreen | undefined);
	let buf: ComponentBuf | undefined;
	let win: Win | undefined;
	let offClosed: (() => void) | undefined;
	let closed = false;
	let closing = false;

	const flash = (message: string) => {
		const target = windowState().mount?.tui ?? tui;
		if (target instanceof TuiAltScreen) target.flash(message);
		else ui.notify(message, "info");
	};

	const close = () => {
		if (closed) return;
		closed = true;
		const stop = offClosed;
		offClosed = undefined;
		stop?.();
		if (state.closeMenu === close) {
			state.closeMenu = undefined;
			state.menu = undefined;
		}
		const currentWin = win;
		win = undefined;
		if (currentWin !== undefined && listWins().includes(currentWin)) winClose(currentWin);
		const currentBuf = buf;
		buf = undefined;
		if (currentBuf !== undefined && listBufs().includes(currentBuf)) bufDelete(currentBuf);
		// The window that was current before the menu was opened comes back.
		if (previous !== undefined && previous !== currentWin && listWins().includes(previous) && getCurrentWin() !== previous) {
			setCurrentWin(previous);
		}
	};

	/** Close after the frame that asked, as the float's `layout` may hide the menu mid-frame. */
	const closeLater = () => {
		if (closing) return;
		closing = true;
		queueMicrotask(close);
	};

	const choose = (action: CellAction | undefined) => {
		if (closed) return;
		close();
		if (!action) return;
		void Promise.resolve()
			.then(() => action.run())
			.then(
				(message) => message && flash(message),
				(error: unknown) => record("error", "actions", error instanceof Error ? error.message : String(error), error),
			);
	};

	const strip = new ActionStrip(actions, `${kind} cell`, ui.theme, choose);
	const redraw = () => {
		if (buf !== undefined && listBufs().includes(buf)) bufRedraw(buf);
	};
	buf = createBuf({ context: MENU_CONTEXT, component: strip });
	const placed = (columns: number): FloatPlacement | false => {
		const anchor = follow && tui ? follow(tui) : at;
		if (anchor === undefined) {
			if (follow) {
				closeLater();
				return false;
			}
			return { width: strip.width, height: MENU_HEIGHT };
		}
		const row = menu === "above" && anchor.row >= MENU_HEIGHT ? anchor.row - MENU_HEIGHT : anchor.row + 1;
		const col =
			"left" in anchor ? Math.max(0, Math.min(anchor.left, columns - strip.width)) : Math.max(0, anchor.right - strip.width);
		return { row, col, width: strip.width, height: MENU_HEIGHT };
	};
	win = openWin(buf, true, {
		float: { focusable: true, height: MENU_HEIGHT, layout: (columns) => placed(columns) },
	});
	offClosed = on("WinClosed", (closedWin) => {
		if (closedWin === win) close();
	});
	const opened: OpenMenu = {
		next: () => {
			strip.move(1);
			redraw();
		},
		previous: () => {
			strip.move(-1);
			redraw();
		},
		pick: () => strip.pick(),
		close: () => strip.cancel(),
	};
	state.menu = opened;
	state.closeMenu = close;
}
