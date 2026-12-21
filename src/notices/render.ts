/**
 * What the notice views draw, and when they show. The float and the `msg` window share these rows;
 * `show: "covered"` shows them only while a `cover: "screen"` layout holds the screen.
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import { replaceControlCharacters, stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { frame } from "../ui/frame.ts";
import { state as windowState } from "../windows/state.ts";
import { noticeState, noticeSettings, visibleNotices } from "./state.ts";
import type { Notice, NoticeKind } from "./types.ts";

/** Whether a notice view draws now: always, or only under a covering layout. */
export function noticesVisible(): boolean {
	return noticeSettings().show === "always" || windowState().covers.size > 0;
}

/** pi's theme, as the host last saw it; the captured session theme before the host runs. */
export function noticeTheme(): Theme | undefined {
	return windowState().theme ?? noticeState().theme;
}

/**
 * A notice's message without terminal escape sequences or control characters, so no view can
 * move the cursor, clear the screen or break a row. Kind colours are added after this by
 * `paintNotice`.
 */
export function cleanNoticeText(text: string): string {
	return replaceControlCharacters(stripTerminalSequences(text));
}

function prefixOf(kind: NoticeKind): string {
	if (kind === "error") return "Error: ";
	if (kind === "warning") return "Warning: ";
	return "";
}

/** Paint a notice row in its kind's colour, when a theme is available. */
export function paintNotice(kind: NoticeKind, text: string, theme: Theme | undefined = noticeTheme()): string {
	if (!theme) return text;
	if (kind === "error") return theme.fg("error", text);
	if (kind === "warning") return theme.fg("warning", text);
	if (kind === "progress") return theme.fg("accent", text);
	return theme.fg("dim", text);
}

function noticeRows(notice: Notice, width: number, theme: Theme | undefined): string[] {
	const prefix = prefixOf(notice.kind);
	const indent = " ".repeat(prefix.length);
	return String(notice.message)
		.split(/\r?\n/)
		.map((part, index) => {
			const clean = cleanNoticeText(part);
			const raw = truncateToWidth((index === 0 ? prefix : indent) + clean, Math.max(1, width), "…");
			return paintNotice(notice.kind, raw, theme);
		});
}

/** The rows the window view and the float share, clipped to `width` columns. */
export function noticeLines(width: number): string[] {
	if (!noticesVisible()) return [];
	const theme = noticeTheme();
	return visibleNotices().flatMap((notice) => noticeRows(notice, width, theme));
}

/** The float's rows, framed; empty while nothing shows. */
export function floatLines(width: number): string[] {
	if (width < 8) return [];
	const rows = noticeLines(width - 2);
	if (rows.length === 0) return [];
	const theme = noticeTheme();
	const paint = (text: string) => (theme ? theme.fg("border", text) : text);
	return frame({ top: { left: "messages", right: String(visibleNotices().length) }, sections: [rows], bottom: {} }, width, paint);
}

/** The float's width: its widest row plus the frame, capped to 60 columns and the terminal. */
export function floatWidth(columns: number): number {
	const rows = noticeLines(200);
	const content = rows.reduce((widest, row) => Math.max(widest, visibleWidth(row)), 0);
	const wanted = Math.max(12, content + 2);
	return Math.max(8, Math.min(wanted, 60, Math.max(8, columns - 2)));
}
