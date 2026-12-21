/**
 * Live glyphs: animated text that pi's render loop never sees change.
 *
 * A component renders `live(id, spinner(invalidate))` or `live(id, elapsed(startedAt, invalidate))`
 * where it would otherwise render a frame it must re-render to advance. The result is the slot's
 * current text between two zero-width APC markers. `installLive()` starts the layer that strips
 * them and the timer that writes them, and its disposer stops both.
 *
 * The rules a slot keeps, and what runs in regular mode, are in
 * [`docs/cells.md`](../../docs/cells.md#animation).
 */

import { formatDuration } from "../ui/cell-chrome.ts";
import { spinnerFrame } from "../ui/spinner.ts";
import { installLayer, marked, plain, stopTimer } from "./layer.ts";
import { state, type LiveSlot } from "./state.ts";

export type { LiveSlot } from "./state.ts";
export { fallbackSlots, placedSlots, timerRunning } from "./state.ts";

/**
 * Starts the animation on `screen`, pi's renderer proxy: the layer and the timer. `live()` marks
 * its text only while `screen.mode` is fullscreen, and never while `screen` is undefined (pi has
 * no renderer yet, or the session has no interactive UI). The disposer stops the timer, forgets the
 * positions and stops the in-place writes, so `live()` renders plain text again. The layer stays:
 * every frame it passes is stripped of markers whatever the animation is doing.
 */
export function installLive(screen: { readonly mode: string } | undefined): () => void {
	// Without the layer, markers would reach the terminal: every slot stays plain.
	if (!installLayer()) return () => {};
	state.installed = true;
	state.screen = screen;
	return () => {
		state.installed = false;
		state.screen = undefined;
		stopTimer();
		state.placed = [];
		state.fallback = new Set();
		state.renderer = undefined;
	};
}

/**
 * `slot`'s current text, marked so it animates in place, or the plain text while nothing
 * installed the layer or pi draws in regular mode. Call it from `render()`, inside whatever styling the text needs: the
 * timer replays the line's colours before each write.
 */
export function live(id: string, slot: LiveSlot, now = Date.now()): string {
	const text = slot.text(now);
	if (!state.installed || state.screen?.mode !== "fullscreen") return text;
	state.slots.set(id, slot);
	state.rendered.set(id, plain(text));
	return marked(id, text);
}

/** Stops animating `id`. Its last text stays on screen until the owner renders again. */
export function dropLive(id: string): void {
	state.slots.delete(id);
	state.rendered.delete(id);
	state.shown.delete(id);
	state.fallback.delete(id);
}

/** The braille spinner every live cell shows, one column wide. */
export function spinner(invalidate: () => void): LiveSlot {
	return { text: (now) => spinnerFrame(now), invalidate };
}

/** The time since `startedAt`: `103ms`, `4.2s`, `1m 30s`. Its width grows, so it needs `invalidate`. */
export function elapsed(startedAt: number, invalidate: () => void): LiveSlot {
	return { text: (now) => formatDuration(now - startedAt), invalidate };
}
