/**
 * The message history pager: a buffer listing the history ring, newest last, opened full screen
 * with `g<` in the session context or `/neo-pi messages`. `q` or escape closes it, and the
 * usual scroll keys move through a longer history.
 */

import { truncateToWidth } from "@earendil-works/pi-tui";
import { sharedState } from "../core/global.ts";
import type { Command } from "../core/index.ts";
import type { PiHost } from "../host/surfaces.ts";
import { bufRedraw, createBuf, listBufs } from "../windows/buffers.ts";
import { openLayout } from "../windows/layout.ts";
import { getCurrentWin, setCurrentWin, winScroll } from "../windows/windows.ts";
import type { Buf, Layout } from "../windows/types.ts";
import { noticeHistory, noticeState } from "./state.ts";
import { cleanNoticeText, noticeTheme, paintNotice } from "./render.ts";

/** The neo-pi context the pager buffer's keys belong to. */
export const PAGER_CONTEXT = "messages.pager";

interface PagerState {
	buf?: Buf;
	layout?: Layout;
}

const PAGER = Symbol.for("neo-pi.notices.pager.v1");

function pagerState(): PagerState {
	return sharedState<PagerState>(PAGER, () => ({}));
}

const pad = (value: number): string => String(value).padStart(2, "0");

function stamp(at: number): string {
	const date = new Date(at);
	return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function pagerLines(width: number): string[] {
	const history = noticeHistory();
	const theme = noticeTheme();
	if (history.length === 0) {
		const empty = "(no messages)";
		return [theme ? theme.fg("dim", empty) : empty];
	}
	const columns = Math.max(1, width);
	return history.flatMap((entry) => {
		const prefix = `${stamp(entry.at)} ${entry.kind.padEnd(8)} `;
		const indent = " ".repeat(prefix.length);
		return String(entry.message)
			.split(/\r?\n/)
			.map((part, index) => {
				const raw = (index === 0 ? prefix : indent) + cleanNoticeText(part);
				return paintNotice(entry.kind, truncateToWidth(raw, columns, "…"), theme);
			});
	});
}

function ensurePagerBuf(): Buf {
	const s = pagerState();
	if (s.buf !== undefined && listBufs().includes(s.buf)) return s.buf;
	s.buf = createBuf({ context: PAGER_CONTEXT, render: (width) => pagerLines(width) });
	return s.buf;
}

/** Open the pager over the whole screen, or focus its window when it is already open. False outside fullscreen. */
export function openPager(): boolean {
	const s = pagerState();
	const buf = ensurePagerBuf();
	if (s.layout !== undefined) {
		const win = s.layout.wins().find((each) => each.buf === buf);
		if (win !== undefined) {
			setCurrentWin(win);
			return true;
		}
		s.layout = undefined;
	}
	try {
		const layout = openLayout({ buf }, { cover: "screen" });
		s.layout = layout;
		const [win] = layout.wins();
		if (win !== undefined) setCurrentWin(win);
		bufRedraw(buf);
		// The cover change fired inside `openLayout`, before the layout was stored: sync again so
		// the float sees the pager and hides.
		noticeState().sync?.();
		return true;
	} catch {
		return false;
	}
}

/** Close the pager and put pi's layout back. */
export function closePager(): void {
	const s = pagerState();
	const layout = s.layout;
	s.layout = undefined;
	try {
		layout?.close();
	} catch {
		// Leaving fullscreen already dropped the layout, and the log came back with it.
	}
}

/** Whether the pager shows: its layout is open and one of its windows still holds the buffer. */
export function pagerOpen(): boolean {
	const s = pagerState();
	if (s.buf === undefined || s.layout === undefined || !listBufs().includes(s.buf)) return false;
	return s.layout.wins().some((win) => win.buf === s.buf);
}

/** Redraw the pager when a notice arrives or expires while it is open. */
export function redrawPager(): void {
	const s = pagerState();
	if (pagerOpen() && s.buf !== undefined) bufRedraw(s.buf);
}

function scroll(lines: number): (host: PiHost) => void {
	return (host) => {
		const win = getCurrentWin();
		if (!win || win.buf.context !== PAGER_CONTEXT) return;
		winScroll(win, lines);
		host.tui.requestRender();
	};
}

const halfPage = (direction: 1 | -1): ((host: PiHost) => void) => (host) =>
	scroll(direction * Math.max(1, Math.floor(host.tui.terminal.rows / 2)))(host);

export const pagerKeys: Record<string, string> = {
	j: "notices.pager.down",
	down: "notices.pager.down",
	k: "notices.pager.up",
	up: "notices.pager.up",
	"ctrl+d": "notices.pager.halfDown",
	"ctrl+u": "notices.pager.halfUp",
	"g g": "notices.pager.top",
	home: "notices.pager.top",
	G: "notices.pager.bottom",
	end: "notices.pager.bottom",
	q: "notices.pager.close",
	escape: "notices.pager.close",
};

export const pagerCommands: Record<string, Command<PiHost>> = {
	"notices.pager": {
		description: "Message history",
		run: (host) => {
			if (!openPager()) host.pi.ui.notify("neo-pi: message history needs fullscreen mode", "warning");
		},
	},
	"notices.pager.close": { description: "Close message history", run: () => closePager() },
	"notices.pager.down": { description: "Scroll down", run: scroll(1) },
	"notices.pager.up": { description: "Scroll up", run: scroll(-1) },
	"notices.pager.halfDown": { description: "Half page down", run: halfPage(1) },
	"notices.pager.halfUp": { description: "Half page up", run: halfPage(-1) },
	"notices.pager.top": { description: "Top", run: scroll(-1_000_000) },
	"notices.pager.bottom": { description: "Bottom", run: scroll(1_000_000) },
};
