/**
 * Buffers hold content and outlive the windows that show them. The caller owns a buffer's
 * lifetime: neo-pi closes a window freely but never deletes a buffer on its own. The built-in
 * buffers, pi's transcript and its dock's status, prompt and footer, hold components pi owns, so
 * they cannot be deleted at all.
 */

import type { Component } from "@earendil-works/pi-tui";

import { emit } from "./events.ts";
import { isAuxBuf, isFloat, state } from "./state.ts";
import type { Buf, ComponentBuf, LineBuf } from "./types.ts";
import { bodyWins, listWins, requireBuf, winClose, winSetBuf } from "./windows.ts";

/** What `createBuf` takes for a line buffer. */
export type LineBufSpec = Pick<LineBuf, "context" | "render" | "mouse" | "invalidate">;

/** What `createBuf` takes for a component buffer. */
export interface ComponentBufSpec {
	context: string;
	component: Component;
}

/**
 * Create a buffer. `context` is the neo-pi context whose keys apply while a window showing this
 * buffer is current; it must be registered before a window opens on the buffer.
 *
 * A line buffer gives `render`, which draws one line per row at the window's width and height,
 * and may show in many windows. `mouse`, when given, takes the mouse events over its windows, in
 * each window's cells (`LineBuf.mouse`, `BufMouseEvent`).
 *
 * A component buffer gives `component`, a live pi-tui component that the caller keeps owning. It
 * shows in one window at a time and takes its mouse events through its own `handleMouse`.
 */
export function createBuf(spec: LineBufSpec): LineBuf;
export function createBuf(spec: ComponentBufSpec): ComponentBuf;
export function createBuf(spec: LineBufSpec | ComponentBufSpec): Buf {
	if (typeof spec?.context !== "string" || spec.context === "") {
		throw new Error("neo-pi windows: a buffer names the context its keys belong to");
	}
	const s = state();
	if ("component" in spec) {
		if ("render" in spec) throw new Error("neo-pi windows: a buffer holds a component or a render function, not both");
		if (typeof spec.component?.render !== "function") throw new Error("neo-pi windows: a component buffer needs a pi-tui component");
		const buf: ComponentBuf = { id: s.nextBuf++, kind: "component", owner: "caller", context: spec.context, component: spec.component };
		s.bufs.set(buf.id, buf);
		return buf;
	}
	if (typeof spec.render !== "function") throw new Error("neo-pi windows: a buffer needs a render(width, height) function");
	if (spec.mouse !== undefined && typeof spec.mouse !== "function") throw new Error("neo-pi windows: a buffer's mouse hook must be a function");
	if (spec.invalidate !== undefined && typeof spec.invalidate !== "function") {
		throw new Error("neo-pi windows: a buffer's invalidate hook must be a function");
	}
	const buf: LineBuf = {
		id: s.nextBuf++,
		kind: "lines",
		owner: "caller",
		context: spec.context,
		render: spec.render,
		mouse: spec.mouse,
		invalidate: spec.invalidate,
	};
	s.bufs.set(buf.id, buf);
	return buf;
}

/** Every buffer: the built-in ones first (session, status, prompt, footer), then in the order they were created. */
export function listBufs(): Buf[] {
	return [...state().bufs.values()];
}

/**
 * Redraw `buf` in every window that shows it. A buffer whose content changed, as a tree gains an
 * entry, asks for its frame this way: without it the next frame draws it, whenever something else
 * asks for one. Nothing to redraw outside fullscreen, where no window is open.
 */
export function bufRedraw(buf: Buf): void {
	const s = state();
	requireBuf(buf);
	for (const win of s.wins.values()) if (win.buf === buf) win.view?.invalidate();
	s.mount?.tui.requestRender();
}

/** pi's transcript: window 1's buffer, shown through pi's own scroll view, and never deleted. */
export function sessionBuf(): ComponentBuf {
	return state().session;
}

/** pi's dock above the prompt (queued messages, the status line, widgets above): buffer 2, never deleted. */
export function statusBuf(): ComponentBuf {
	return state().status;
}

/** pi's prompt slot, where its main editor and its dialogs are drawn: buffer 3, never deleted. */
export function promptBuf(): ComponentBuf {
	return state().prompt;
}

/** pi's dock below the prompt (widgets below, the footer): buffer 4, never deleted. */
export function footerBuf(): ComponentBuf {
	return state().footer;
}

/**
 * Delete `buf` and close every window that shows it: every float on it closes, and a window in the
 * tree that would be the last one outside the dock stays and shows the session buffer instead.
 * Throws for a buffer pi owns: the built-in ones.
 */
export function bufDelete(buf: Buf): void {
	const s = state();
	requireBuf(buf);
	if (buf.owner === "pi") throw new Error(`neo-pi windows: pi owns buffer ${buf.id}, which cannot be deleted`);
	const showing = () => listWins().filter((win) => win.buf === buf);
	for (let win = showing()[0]; win !== undefined; win = showing()[0]) {
		// A float closes, as it always does. The dock windows show built-in buffers, so every other
		// window here is one of the body's or the extra auto-sized one: only a body buffer's last
		// window falls back to the session log.
		if (isFloat(win) || isAuxBuf(buf) || bodyWins().length !== 1) winClose(win);
		else winSetBuf(win, s.session);
	}
	s.bufs.delete(buf.id);
	if (isAuxBuf(buf)) state().autoBuf = undefined;
	emit("BufDelete", buf);
}
