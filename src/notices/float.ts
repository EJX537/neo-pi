/**
 * The notices float: the same rows as the `msg` window, in a non-focusable float window anchored
 * bottom right. A float is a window in neo-pi's window state, drawn as a pi-tui overlay on pi's
 * fullscreen renderer, so it shows in fullscreen only and draws nothing in regular mode.
 *
 * Its `layout` decides every frame whether it shows: the open pager lists every notice it would
 * show, so it hides over it, and a terminal too narrow to draw a single row hides it too. The
 * buffer and the window live on `globalThis`, so a reload finds the float a previous copy opened.
 * Leaving fullscreen detaches its overlay, the next mount attaches it again, and the window layer
 * carries it across pi's TUI mode switch.
 */

import { sharedState } from "../core/global.ts";
import { registry } from "../core/registry.ts";
import { bufDelete, bufRedraw, createBuf, listBufs } from "../windows/buffers.ts";
import type { Buf, Win } from "../windows/types.ts";
import { MSG_CONTEXT } from "../windows/types.ts";
import { listWins, openWin } from "../windows/windows.ts";
import { pagerOpen } from "./pager.ts";
import { floatLines, floatWidth, noticesVisible } from "./render.ts";
import { visibleNotices } from "./state.ts";
import type { NoticeView } from "./types.ts";

interface FloatSlot {
	/** The buffer the float window shows, while the float view is configured. */
	buf?: Buf;
	/** The float window on that buffer. */
	win?: Win;
}

const FLOAT = Symbol.for("neo-pi.notices.float.v2");

function slot(): FloatSlot {
	return sharedState<FloatSlot>(FLOAT, () => ({}));
}

/** The width pi-tui gives the overlay at `columns`: its width clamped to the terminal minus one column. */
function drawnWidth(columns: number): number {
	return Math.max(1, Math.min(floatWidth(columns), Math.max(1, columns - 1)));
}

/** The width the float draws at now, or undefined while it shows nothing. */
function shownAt(columns: number): number | undefined {
	if (!noticesVisible() || visibleNotices().length === 0 || pagerOpen()) return undefined;
	const width = drawnWidth(columns);
	return floatLines(width).length === 0 ? undefined : width;
}

/** Delete the float's buffer: `bufDelete` closes the float window that shows it. */
function close(current: FloatSlot): void {
	current.win = undefined;
	const buf = current.buf;
	current.buf = undefined;
	if (buf !== undefined && listBufs().includes(buf)) bufDelete(buf);
}

/** Open the float window on its buffer, or keep the one a previous copy opened, and ask for a frame. */
function open(current: FloatSlot): void {
	// At load the native set has not registered the buffer's context yet: the window opens on the
	// first sync after it, before any frame draws.
	if (!registry().contexts.has(MSG_CONTEXT)) return;
	if (current.buf === undefined || !listBufs().includes(current.buf)) {
		current.buf = createBuf({
			context: MSG_CONTEXT,
			render: (width) => (noticesVisible() && !pagerOpen() ? floatLines(width) : []),
		});
	}
	if (current.win !== undefined && !listWins().includes(current.win)) current.win = undefined;
	current.win ??= openWin(current.buf, false, {
		float: {
			anchor: "bottom-right",
			margin: { right: 1, bottom: 1 },
			focusable: false,
			height: "auto",
			// The live terminal width every frame: a resize resizes the float, and a narrow terminal
			// hides it until it widens again.
			layout: (columns) => {
				const width = shownAt(columns);
				return width === undefined ? false : { width };
			},
		},
	});
	bufRedraw(current.buf);
}

/**
 * Show or close the float according to the view setting and the notices: the window exists while
 * there is a notice to show and the pager is not covering it. A terminal too narrow for a single
 * row still has the window, and its `layout` hides it until it widens again.
 */
export function syncFloat(view: NoticeView): void {
	const current = slot();
	if (view !== "float" && view !== "both") {
		close(current);
		return;
	}
	if (!noticesVisible() || visibleNotices().length === 0 || pagerOpen()) {
		close(current);
		return;
	}
	open(current);
}
