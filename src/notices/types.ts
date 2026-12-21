/**
 * The notices surface: ephemeral messages that pi writes into the transcript and extensions send
 * through `neo.notify`. `neo-pi` shows them above a covering layout, as an overlay and/or a
 * `msg` window, and keeps a history ring for the pager.
 */

/** What a notice says, which picks its colour and timeout. */
export type NoticeKind = "error" | "warning" | "info" | "progress";

/** Where a notice is drawn: an overlay, the `msg` window, or both. */
export type NoticeView = "float" | "window" | "both";

/** When the view shows: only under a `cover: "screen"` layout, or always. */
export type NoticeShow = "covered" | "always";

/** What `neo.notify` takes: a kind, an optional id to replace an earlier notice in place, and a timeout. */
export interface NotifyOptions {
	/** Defaults to `"info"`. */
	kind?: NoticeKind;
	/** A notice with the same `id` replaces the earlier one in place. */
	id?: string;
	/** Milliseconds before the notice disappears; overrides the config's `timeout` or `errorTimeout`. */
	timeout?: number;
}

/** A notice as a view draws it. */
export interface Notice {
	readonly id: string;
	readonly message: string;
	readonly kind: NoticeKind;
}

/** One entry of the history ring the pager lists. */
export interface NoticeHistoryEntry extends Notice {
	/** Milliseconds since the epoch when the notice was recorded. */
	readonly at: number;
}

/** The `messages` section of `neo-pi.json`, and the defaults when it is missing. */
export interface MessageSettings {
	view: NoticeView;
	show: NoticeShow;
	/** Milliseconds a notice of any kind but `error` stays visible. 0 or `Infinity` keeps it until replaced. */
	timeout: number;
	/** Milliseconds an `error` notice stays visible. 0 or `Infinity` keeps it until replaced. */
	errorTimeout: number;
	/** How many entries the history ring keeps. */
	history: number;
}
