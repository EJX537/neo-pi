/**
 * The `msg` window: a buffer in the window tree above pi's dock, sized to its content. It takes 0
 * rows while no notice shows or while the pager is open, like the `status` and `footer` windows,
 * and stays visible while a covering layout hides the dock.
 */

import { bufDelete, bufRedraw, createBuf, listBufs } from "../windows/buffers.ts";
import { MSG_CONTEXT } from "../windows/types.ts";
import type { Buf } from "../windows/types.ts";
import { setAutoBuffer } from "../windows/windows.ts";
import { pagerOpen } from "./pager.ts";
import { noticeLines } from "./render.ts";
import { noticeState } from "./state.ts";
import type { NoticeView } from "./types.ts";

function createMsgBuf(): Buf {
	return createBuf({
		context: MSG_CONTEXT,
		render: (width) => (pagerOpen() ? [] : noticeLines(width)),
	});
}

/** Create, attach or remove the `msg` window according to the view setting. */
export function syncMsgWindow(view: NoticeView): void {
	const s = noticeState();
	if (view !== "window" && view !== "both") {
		setAutoBuffer(undefined);
		if (s.msgBuf !== undefined) {
			const old = s.msgBuf;
			s.msgBuf = undefined;
			if (listBufs().includes(old)) bufDelete(old);
		}
		return;
	}
	if (s.msgBuf === undefined || !listBufs().includes(s.msgBuf)) {
		s.msgBuf = createMsgBuf();
	}
	setAutoBuffer(s.msgBuf);
	bufRedraw(s.msgBuf);
}
