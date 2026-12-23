/**
 * One window's view of a line buffer: a scroll view over a renderer that is told the window's size, so
 * a buffer can fill its window and keeps its scroll position to itself.
 *
 * The height comes from the last layout pass, since a component is rendered with its width only:
 * the first pass uses the hint `openWin` derives from the window it split, and when a pass gives the
 * pane another height, `refit` (`mount.ts`) lays the same frame out again.
 *
 * The pane owns its window's edge: whatever a buffer returns is cut at the width it was drawn for,
 * so a buffer that draws past it cannot reach the window beside it.
 */

import { capture } from "../log/index.ts";
import { type Component, ScrollView, type TuiMouseEvent, type TuiMouseEventResult, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { BufMouseEvent, LineBuf } from "./types.ts";

/** A line break inside a row: `visibleWidth` counts it as no cell, and a terminal moves on it. */
const BREAK = /\r\n|\r|\n/g;

/**
 * The buffer's rows as a window holds them: a row wider than the window is cut at its edge, and
 * every line break inside a row becomes a space, so nothing a buffer returns draws in the window
 * beside it. Other control characters stay as they are: an escape sequence the buffer draws with
 * carries its own. A float's view fits its rows the same way.
 */
export function fit(lines: readonly string[], width: number): string[] {
	return lines.map((line) => {
		const held = line.replace(BREAK, " ");
		return visibleWidth(held) <= width ? held : truncateToWidth(held, width, "");
	});
}

export class Pane implements Component {
	/** The scroll view the split lays out: this pane's window. */
	readonly view: ScrollView;
	/** The rows the buffer was last drawn at. */
	private height: number;
	/** Whether a frame has measured this window's view yet. */
	private unmeasured = false;

	constructor(
		private buf: LineBuf,
		/** Rows for the first frame, before a layout pass has measured the window. */
		hint: number,
		private readonly repaint: () => void,
		/** Make this pane's window current: a press its buffer takes does. */
		private readonly enter: () => void,
		/**
		 * Whether something of pi's other than the prompt and the windows has its focus: a dialog such
		 * as `ctx.ui.select`. The mouse is not the buffer's then.
		 */
		private readonly blocked: () => boolean,
	) {
		this.height = Math.max(1, Math.floor(hint));
		this.view = new ScrollView(this, { follow: "none", overscroll: "contain", scrollbar: "hidden" });
	}

	/**
	 * Take the height the last layout pass gave this window. True when it changed, so the caller
	 * can ask for the frame that draws the buffer at it: the layout does not re-render a child
	 * because its viewport changed.
	 */
	settleHeight(): boolean {
		const measured = this.view.viewportHeight;
		if (measured <= 0 || measured === this.height) return false;
		this.height = measured;
		return true;
	}

	render(width: number): readonly string[] {
		// The height of this frame comes from the layout pass before it, so a window that is new
		// or was just resized asks for the frame that draws it at the size it now has.
		const measured = this.view.viewportHeight;
		if (measured === 0) {
			if (!this.unmeasured) {
				this.unmeasured = true;
				this.repaint();
			}
		} else {
			this.unmeasured = false;
			if (measured !== this.height) {
				this.height = measured;
				this.repaint();
			}
		}
		const columns = Math.max(1, Math.floor(width));
		// A buffer's render is the caller's code: a throw leaves the window empty, so one extension's
		// bug cannot stop pi from drawing a frame.
		return capture("windows", `buffer ${this.buf.id} threw while drawing`, [], () => fit(this.buf.render(columns, this.height), columns));
	}

	/**
	 * The buffer's mouse hook, when it has one, in the window's cells. pi hands the pane cells of
	 * its content, which a scrolled window shifts up by its scroll, so the scroll is taken off `y`
	 * and kept in `row`. A buffer that throws is reported once, like a render, and the event goes
	 * to pi.
	 */
	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		const mouse = this.buf.mouse;
		if (mouse === undefined) return undefined;
		// A dialog holds the keys: a press here would make the window current and take them from it,
		// and the dialog would stay drawn with nothing to answer it. The click does nothing instead.
		if (this.blocked()) return event.type === "move" ? undefined : { handled: true };
		const scroll = this.view.scrollTop;
		const inWindow: BufMouseEvent = { ...event, y: event.y - scroll, height: this.view.viewportHeight, row: event.y };
		const used = capture<ReturnType<typeof mouse> | undefined>("windows", `buffer ${this.buf.id} threw on a mouse event`, undefined, () => mouse.call(this.buf, inWindow));
		if (used === undefined) return undefined;
		if (used !== true && (typeof used !== "object" || used === null)) return undefined;
		if (used === true && event.type === "press") this.enter();
		return { handled: true };
	}

	invalidate(): void {}
}
