/**
 * Float windows: a window outside the tiled tree, shown as one pi-tui overlay on the fullscreen
 * mount's renderer, as `nvim_open_win` makes a float. The open floats sit in an ordered list in the
 * window state and the last one draws on top. A float is a `Window` with an id, a buffer and a
 * view: the overlay component is its view, and it has one only while a mount exists. The overlay
 * draws a line buffer's rows, or a component buffer's component inside it. Leaving
 * fullscreen detaches every float and the next mount attaches it again.
 *
 * The placement is read every frame through the float's `layout` callback, so a resize, a hidden
 * float and a widget that follows the pointer need only a frame. The view draws the window's buffer
 * through the fitting rules a pane uses, and hands pi's mouse events to the buffer's hook in the
 * float's own cells.
 */

import type { Component, OverlayHandle, OverlayOptions, TuiAltScreen, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { isMainEditor } from "../host/keys.ts";
import { capture } from "../log/index.ts";
import { installGlass } from "../ui/glass.ts";
import { fit } from "./pane.ts";
import { requireSize } from "./size.ts";
import { type FloatEntry, floatOf, type Rect, state } from "./state.ts";
import type { Buf, BufMouseEvent, FloatConfig, FloatPlacement, Win, Window } from "./types.ts";
import { setCurrentWin, windowOf } from "./windows.ts";

const ANCHORS = new Set([
	"center",
	"top-left",
	"top-right",
	"bottom-left",
	"bottom-right",
	"top-center",
	"bottom-center",
	"left-center",
	"right-center",
]);

const PERCENTAGE = /^(\d+(?:\.\d+)?)%$/;

/** Throw unless `config` is a float's options: the placement fields, the boolean switches and a layout callback. */
export function requireFloatConfig(config: FloatConfig): void {
	if (typeof config !== "object" || config === null) throw new Error("neo-pi windows: a float's config is an object");
	if (config.anchor !== undefined && !ANCHORS.has(config.anchor)) {
		throw new Error(`neo-pi windows: a float's anchor is one of pi-tui's overlay anchors, got ${JSON.stringify(config.anchor)}`);
	}
	if (config.width !== undefined) requireSize(config.width, "a float's width");
	if (config.height !== undefined && config.height !== "auto") requireSize(config.height, "a float's height");
	if (config.focusable !== undefined && typeof config.focusable !== "boolean") {
		throw new Error("neo-pi windows: a float's focusable is true or false");
	}
	if (config.glass !== undefined && typeof config.glass !== "boolean") {
		throw new Error("neo-pi windows: a float's glass is true or false");
	}
	if (config.layout !== undefined && typeof config.layout !== "function") {
		throw new Error("neo-pi windows: a float's layout is a function");
	}
}

/** The rows a placement's `height` names, capped to the terminal; undefined for `"auto"`, where the buffer draws its own. */
function rowsOf(height: FloatConfig["height"], rows: number): number | undefined {
	if (height === undefined || height === "auto") return undefined;
	const wanted = typeof height === "number" ? height : Math.floor((rows * Number.parseFloat(PERCENTAGE.exec(height)?.[1] ?? "100")) / 100);
	return Math.max(1, Math.min(Math.floor(wanted), Math.max(1, rows)));
}

/** A float's placement for this frame: the config, overridden by its `layout` callback; false hides it. */
function placed(entry: FloatEntry, columns: number, rows: number): FloatPlacement | false {
	const { config } = entry;
	const layout = config.layout;
	if (layout === undefined) return config;
	// A float's layout is the caller's code: a throw hides the float rather than stopping the frame.
	const got = capture<FloatPlacement | false>("windows", `float ${entry.win.id} threw while placing itself`, false, () => layout(columns, rows));
	return got === false ? false : { ...config, ...got };
}

/**
 * The float's view: pi-tui's overlay component for the window's buffer. It draws the rows the
 * buffer returns for the float's width and height, cut and line-broken as a pane cuts its own. A
 * line buffer's `mouse` hook gets the events pi routes to the overlay, in the float's cells; a
 * component buffer's component gets them through its own `handleMouse`.
 */
export class FloatView implements Component {
	constructor(private readonly entry: FloatEntry) {}

	render(width: number): readonly string[] {
		const tui = this.entry.tui;
		const mount = state().mount;
		if (!tui || mount?.tui !== tui) return [];
		const columns = Math.max(1, Math.floor(width));
		const rows = Math.max(1, tui.terminal.rows);
		const placement = placed(this.entry, tui.terminal.columns, rows);
		if (placement === false) return [];
		const height = rowsOf(placement.height, rows);
		const buf = this.entry.win.buf;
		// A float of its own height draws that many rows; one whose height is "auto" may draw what
		// fits on the terminal. A component is drawn at the width alone, as pi-tui draws one.
		const what = `buffer ${buf.id} threw while drawing float ${this.entry.win.id}`;
		return capture<string[]>("windows", what, [], () => {
			const lines = buf.kind === "component" ? (buf.component?.render(columns) ?? []) : buf.render(columns, height ?? rows);
			return fit(lines, columns).slice(0, height ?? rows);
		});
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		const win = this.entry.win;
		const buf = win.buf;
		if (buf.kind === "component" ? buf.component?.handleMouse === undefined : buf.mouse === undefined) return undefined;
		// A dialog holds the keys: a press here would make the float current and take them from it.
		const focused = this.entry.tui?.getFocusedComponent();
		if (focused !== null && focused !== undefined && !isMainEditor(focused) && windowOf(focused) === undefined) {
			return event.type === "move" ? undefined : { handled: true };
		}
		if (buf.kind === "component") return this.componentMouse(event);
		const mouse = buf.mouse;
		if (mouse === undefined) return undefined;
		// pi hands an overlay the cells of its own rectangle, so `y` and `row` agree: a float does not scroll.
		const inWindow: BufMouseEvent = { ...event, row: event.y };
		const what = `buffer ${buf.id} threw on a mouse event in float ${win.id}`;
		const used = capture<ReturnType<typeof mouse> | undefined>("windows", what, undefined, () => mouse.call(buf, inWindow));
		if (used === undefined) return undefined;
		if (used !== true && (typeof used !== "object" || used === null)) return undefined;
		// A float that `ctrl+w` passes over never becomes current, whatever the buffer returned.
		if (used === true && event.type === "press" && win.focusable) enter(win);
		return { handled: true };
	}

	/**
	 * A component buffer's mouse: the component takes the event in the float's cells, which are its
	 * own, and pi-tui reads its result as the overlay's. A press it takes makes the float current.
	 */
	private componentMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		const win = this.entry.win;
		const component = win.buf.kind === "component" ? win.buf.component : undefined;
		const what = `buffer ${win.buf.id} threw on a mouse event in float ${win.id}`;
		const result = capture<TuiMouseEventResult | undefined>("windows", what, undefined, () => component?.handleMouse?.(event));
		if (result === undefined) return undefined;
		if (result === undefined) return undefined;
		if (event.type === "press" && win.focusable) enter(win);
		return result;
	}

	invalidate(): void {
		const buf = this.entry.win.buf;
		const invalidate = buf.kind === "component" ? buf.component?.invalidate.bind(buf.component) : buf.invalidate?.bind(buf);
		if (invalidate === undefined) return;
		capture("windows", `buffer ${buf.id} threw while invalidating float ${this.entry.win.id}`, undefined, () => invalidate());
	}
}

/** Make `win` current from a press its buffer took, when it is still open. */
function enter(win: Win): void {
	if (state().wins.get(win.id) === win) setCurrentWin(win);
}

/**
 * The overlay options of a float: its placement read fresh every frame, so `layout` and a terminal
 * resize take effect on the next one, and `nonCapturing` for a float that does not hold pi-tui's
 * focus.
 */
function overlayOptions(entry: FloatEntry, tui: TuiAltScreen): OverlayOptions {
	const field = <K extends keyof FloatPlacement>(key: K): FloatPlacement[K] | undefined => {
		const got = placed(entry, tui.terminal.columns, tui.terminal.rows);
		return got === false ? undefined : got[key];
	};
	return {
		get anchor() {
			return field("anchor");
		},
		get row() {
			return field("row");
		},
		get col() {
			return field("col");
		},
		get width() {
			return field("width");
		},
		get margin() {
			return field("margin");
		},
		visible: () => {
			const shown = placed(entry, tui.terminal.columns, tui.terminal.rows) !== false;
			const current = state().current === entry.win;
			if (shown) {
				const wasHidden = entry.hidden === true;
				entry.hidden = false;
				// A float that layout hid takes the focus again on the frame it shows.
				if (current && (wasHidden || entry.wantsFocus === true)) {
					entry.wantsFocus = false;
					if (entry.win.focusable) entry.handle?.focus();
					else entry.handle?.unfocus();
				}
			} else if (entry.hidden !== true) {
				entry.hidden = true;
				if (current) {
					// A hidden float must not keep pi-tui's focus on its invisible overlay.
					unfocusFloat(entry.win);
					if (entry.win.focusable) entry.wantsFocus = true;
				}
			}
			return shown;
		},
		// Read again whenever pi-tui asks, so `winSetConfig` can turn `ctrl+w` cycling on and off. A
		// float that is not the current window never takes pi-tui's focus either: when another overlay
		// that held it closes (the transcript search), pi-tui hands the focus to the topmost capturing
		// overlay, and a float the user did not enter must not be that one.
		get nonCapturing() {
			return entry.win.focusable === false || state().current !== entry.win;
		},
	};
}

/** Open a float window on `buf` in the state's list, and attach its overlay when a mount exists. */
export function openFloat(buf: Buf, enterIt: boolean, config: FloatConfig): Window {
	const s = state();
	requireFloatConfig(config);
	const win: Window = { id: s.nextWin++, buf, focusable: config.focusable ?? true };
	const entry: FloatEntry = { win, config: { ...config } };
	s.wins.set(win.id, win);
	s.floats.push(entry);
	if (enterIt) setCurrentWin(win);
	attachFloat(entry);
	return win;
}

/** Attach `entry`'s overlay to the mount's renderer, when it has none and a mount exists. */
export function attachFloat(entry: FloatEntry): void {
	const mount = state().mount;
	if (!mount || entry.handle !== undefined) return;
	if (entry.config.glass) installGlass();
	const view = new FloatView(entry);
	entry.tui = mount.tui;
	entry.win.view = view;
	entry.handle = mount.tui.showOverlay(view, overlayOptions(entry, mount.tui));
	if (state().current === entry.win) focusFloat(entry.win);
	// A capturing overlay takes pi-tui's focus as it shows: only the current window may hold it.
	else entry.handle.unfocus();
}

/** Put every open float on the live mount, if one exists. */
export function attachFloats(): void {
	for (const entry of [...state().floats]) attachFloat(entry);
}

/** Take a float's overlay off its renderer, keeping the window and its buffer. */
export function detachFloat(entry: FloatEntry): void {
	const handle: OverlayHandle | undefined = entry.handle;
	entry.handle = undefined;
	entry.tui = undefined;
	entry.win.view = undefined;
	handle?.hide();
}

/** Take every float's overlay off its renderer, keeping the windows: leaving fullscreen, and a TUI mode switch. */
export function detachFloats(): void {
	for (const entry of [...state().floats]) detachFloat(entry);
}

/** Take a float out of the open list, detaching its overlay: a close, and leaving fullscreen of the tree. */
export function dropFloat(entry: FloatEntry): void {
	detachFloat(entry);
	const floats = state().floats;
	const at = floats.indexOf(entry);
	if (at >= 0) floats.splice(at, 1);
}

/** Give a float's view a new buffer: the overlay component is built for one buffer, so it is built again. */
export function rebuildFloatView(entry: FloatEntry): void {
	detachFloat(entry);
	attachFloat(entry);
}

/** Where a float drew on the last painted frame: its overlay's bounds, undefined while it is not drawn. */
export function floatRect(entry: FloatEntry): Rect | undefined {
	const bounds = entry.handle?.getBounds();
	return bounds ? { x: bounds.col, y: bounds.row, width: bounds.width, height: bounds.height } : undefined;
}

/**
 * Give pi-tui's focus to a focusable float's overlay, as entering the window does. A float whose
 * "layout" hides it on this frame waits for the frame that shows it.
 */
export function focusFloat(win: Win): void {
	const entry = floatOf(win);
	if (!entry || !win.focusable || entry.handle === undefined) return;
	const tui = entry.tui;
	if (tui && placed(entry, tui.terminal.columns, tui.terminal.rows) === false) {
		entry.wantsFocus = true;
		return;
	}
	entry.wantsFocus = false;
	entry.handle.focus();
}

/** Take pi-tui's focus off a float's overlay, as leaving it for another window does. */
export function unfocusFloat(win: Win): void {
	const entry = floatOf(win);
	if (!entry) return;
	entry.wantsFocus = false;
	entry.handle?.unfocus();
}
