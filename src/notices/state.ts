/**
 * Visible notices, their expiry timers, the history ring, the current `messages` settings and the
 * `msg` buffer, all on `globalThis` under a `Symbol.for` key: `/reload` re-evaluates every
 * module and must find the notices and their timers.
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import { sharedState } from "../core/global.ts";
import { record } from "../log/index.ts";
import type { Buf } from "../windows/types.ts";
import { DEFAULT_MESSAGES } from "./config.ts";
import type { MessageSettings, Notice, NoticeHistoryEntry, NoticeKind, NotifyOptions } from "./types.ts";

interface VisibleNotice extends Notice {
	/** Distinguishes a replacement from the notice a running timer was set for. */
	readonly seq: number;
	timer?: ReturnType<typeof setTimeout>;
	/** The history entry this notice owns, which a replacement may update in place. */
	history?: NoticeHistoryEntry;
}

export interface NoticeSharedState {
	settings: MessageSettings;
	visible: VisibleNotice[];
	history: NoticeHistoryEntry[];
	nextId: number;
	nextSeq: number;
	theme?: Theme;
	/** The view's sync function, replaced on every load. */
	sync?: () => void;
	/** Ends the previous copy's cover subscription before the next subscribes. */
	coverOff?: () => void;
	/** The buffer the `msg` window shows, when the config includes the window view. */
	msgBuf?: Buf;
	/** The id of the visible notice that follows pi's current `showStatus` line. */
	statusId?: string;
}

const STATE = Symbol.for("neo-pi.notices.v1");

export function noticeState(): NoticeSharedState {
	return sharedState<NoticeSharedState>(STATE, () => ({
		settings: { ...DEFAULT_MESSAGES },
		visible: [],
		history: [],
		nextId: 1,
		nextSeq: 1,
	}));
}

export function noticeSettings(): MessageSettings {
	return noticeState().settings;
}

/** Apply a `messages` section; a reload replaces it as a whole and trims the history ring. */
export function setNoticeSettings(settings: MessageSettings): void {
	const s = noticeState();
	s.settings = { ...settings };
	trimHistory(s);
	changed();
}

/** Keep the history ring at the configured size, newest last. */
function trimHistory(s: NoticeSharedState): void {
	const cap = Math.max(0, Math.floor(s.settings.history));
	if (s.history.length > cap) s.history.splice(0, s.history.length - cap);
}

export function setNoticeTheme(theme: Theme | undefined): void {
	noticeState().theme = theme;
}

export function setNoticesSync(sync: (() => void) | undefined): void {
	noticeState().sync = sync;
}

const KINDS: readonly NoticeKind[] = ["error", "warning", "info", "progress"];

function asKind(value: unknown): NoticeKind {
	return KINDS.includes(value as NoticeKind) ? (value as NoticeKind) : "info";
}

function timeoutOf(s: NoticeSharedState, kind: NoticeKind, requested: number | undefined): number {
	const configured = kind === "error" ? s.settings.errorTimeout : s.settings.timeout;
	const timeout = requested ?? configured;
	return Number.isNaN(timeout) ? configured : timeout;
}

function startTimer(notice: VisibleNotice, id: string, timeout: number): void {
	if (!Number.isFinite(timeout) || timeout <= 0) return;
	const timer = setTimeout(() => expire(id, notice.seq), timeout);
	timer.unref?.();
	notice.timer = timer;
}


function entryOf(id: string, message: string, kind: NoticeKind): NoticeHistoryEntry {
	return { id, message, kind, at: Date.now() };
}

/**
 * Record a notice from pi or an extension. A notice with the same `id` replaces the earlier one in
 * place and restarts its timeout; its history entry is updated in place while it is still the
 * newest entry in the ring, so the ring stays newest last. A timeout of 0 (or less) or `Infinity` keeps it until replaced; a
 * `NaN` timeout uses the configured default.
 */
export function recordNotice(message: string, options: NotifyOptions | null = {}): Notice {
	const s = noticeState();
	const opts = options ?? {};
	const kind = asKind(opts.kind);
	const text = String(message);
	const id = opts.id ?? `notice:${s.nextId++}`;
	const seq = s.nextSeq++;
	const timeout = timeoutOf(s, kind, opts.timeout);
	const index = s.visible.findIndex((notice) => notice.id === id);
	const previous = index >= 0 ? s.visible[index] : undefined;
	if (previous?.timer !== undefined) clearTimeout(previous.timer);
	const notice: VisibleNotice = { id, message: text, kind, seq };
	if (index >= 0) s.visible[index] = notice;
	else s.visible.push(notice);
	startTimer(notice, id, timeout);
	const entry = entryOf(id, text, kind);
	const last = s.history.length - 1;
	if (previous?.history !== undefined && last >= 0 && s.history[last] === previous.history) {
		s.history[last] = entry;
	} else {
		s.history.push(entry);
	}
	notice.history = entry;
	trimHistory(s);
	changed();
	return { id, message: text, kind };
}

/**
 * Record pi's `showStatus` line. pi replaces its previous status line when it runs twice in a row
 * with nothing else added to the transcript. `replaced` says it did, so the visible notice replaces
 * the previous status notice in place while the history keeps both lines.
 */
export function recordStatusNotice(message: string, replaced: boolean): void {
	const s = noticeState();
	const text = String(message);
	const existing = s.statusId === undefined ? -1 : s.visible.findIndex((notice) => notice.id === s.statusId);
	if (!replaced || existing < 0) {
		s.statusId = recordNotice(text, { kind: "info" }).id;
		return;
	}
	const previous = s.visible[existing];
	if (previous.timer !== undefined) clearTimeout(previous.timer);
	const id = previous.id;
	const seq = s.nextSeq++;
	const notice: VisibleNotice = { id, message: text, kind: "info", seq };
	s.visible[existing] = notice;
	startTimer(notice, id, timeoutOf(s, "info", undefined));
	const entry = entryOf(id, text, "info");
	s.history.push(entry);
	notice.history = entry;
	trimHistory(s);
	changed();
}

function expire(id: string, seq: number): void {
	const s = noticeState();
	const index = s.visible.findIndex((notice) => notice.id === id && notice.seq === seq);
	if (index < 0) return;
	s.visible.splice(index, 1);
	changed();
}

/** The notices currently visible, oldest first. */
export function visibleNotices(): readonly Notice[] {
	return noticeState().visible;
}

/** The history ring, oldest first (newest last). */
export function noticeHistory(): readonly NoticeHistoryEntry[] {
	return noticeState().history;
}

/** Forget the visible notices and the history; timers are cleared. */
export function clearNotices(): void {
	const s = noticeState();
	for (const notice of s.visible) if (notice.timer !== undefined) clearTimeout(notice.timer);
	s.visible.length = 0;
	s.history.length = 0;
	s.statusId = undefined;
	changed();
}

function changed(): void {
	try {
		noticeState().sync?.();
	} catch (error) {
		record("error", "notices", "the notice view failed to update", error);
	}
}
