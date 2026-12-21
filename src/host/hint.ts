/**
 * The which-key hint for a pending sequence: a non-focusable float window at the right edge, so
 * showing it never shifts the layout. It takes no focus; the router keeps routing keys.
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { frame } from "../ui/frame.ts";
import { bufDelete, bufRedraw, createBuf, listBufs } from "../windows/buffers.ts";
import type { Buf, Win } from "../windows/types.ts";
import { listWins, openWin, winClose } from "../windows/windows.ts";

const KEY_COLUMN = 6;
const MAX_WIDTH = 40;

/** The context of the hint's buffer. No key ever reaches it: the window is not focusable. */
export const HINT_CONTEXT = "hint";

export class Hint {
	/** The framed rows the hint's buffer draws, at `width`. */
	private lines: string[] = [];
	private width = MAX_WIDTH;
	private buf: Buf | undefined;
	private win: Win | undefined;

	constructor(private readonly theme: Theme) {}

	show(seq: string, next: Map<string, string>): void {
		const { theme } = this;
		const rows = [...next]
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([key, description]) => ` ${theme.fg("accent", key.padEnd(KEY_COLUMN))}${description} `);
		const title = theme.fg("muted", seq);
		const inner = Math.max(visibleWidth(title) + 4, ...rows.map(visibleWidth));
		this.width = Math.min(MAX_WIDTH, inner + 2);
		this.lines = frame({ top: { left: title }, sections: [rows], bottom: {} }, this.width, (s) => theme.fg("border", s));
		if (this.buf === undefined || !listBufs().includes(this.buf)) {
			this.buf = createBuf({ context: HINT_CONTEXT, render: () => this.lines });
		}
		if (this.win === undefined || !listWins().includes(this.win)) {
			this.win = openWin(this.buf, false, {
				float: {
					anchor: "right-center",
					margin: { right: 2 },
					focusable: false,
					height: "auto",
					// The widest row plus the frame, which changes with the keys the sequence offers.
					layout: () => ({ width: this.width }),
				},
			});
		}
		bufRedraw(this.buf);
	}

	hide(): void {
		const win = this.win;
		this.win = undefined;
		if (win !== undefined && listWins().includes(win)) winClose(win);
		const buf = this.buf;
		this.buf = undefined;
		if (buf !== undefined && listBufs().includes(buf)) bufDelete(buf);
	}
}
