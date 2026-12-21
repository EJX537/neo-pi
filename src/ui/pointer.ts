/**
 * pointer.ts — where the pointer moves and presses, for overlays that react to
 * hover and to presses outside themselves.
 *
 * pi-tui sends an overlay `move` events only while the pointer is over it, and
 * has no leave event; extension input listeners never see mouse input, since
 * the fullscreen TUI consumes it first. `dispatchMouseToOverlay` runs for every
 * pointer event that isn't captured by a press, so it is patched to report
 * each move and press to the listeners, which compare it against their own
 * bounds.
 *
 * One layer serves every extension: the listeners live on `globalThis`, so
 * every overlay that imports this file, and a `/reload`, share it.
 *
 * Private API: see `overlayMouseDispatch` in neo-pi/src/patch/targets.ts.
 * If pi-tui renames it, nothing is ever hovered.
 */

import type { OverlayBounds, TuiMouseEvent } from "@earendil-works/pi-tui";
import { patch } from "../patch/patch.ts";
import { overlayMouseDispatch } from "../patch/targets.ts";
import { sharedState } from "../core/global.ts";
import { record } from "../log/index.ts";

/** Receives every pointer move and press, at its screen column and row. */
type PointerListener = (event: TuiMouseEvent) => void;

const LISTENERS = Symbol.for("pi.hover.listeners");
const listeners = sharedState(LISTENERS, () => new Set<PointerListener>());
let installed = false;

/** Call `listener` on every pointer move and press; returns the unsubscribe. */
export function onPointer(listener: PointerListener): () => void {
	if (!installed) installed = install();
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** Whether screen cell `x`, `y` lies inside `bounds` (an overlay handle's `getBounds()`). */
export function contains(bounds: OverlayBounds | undefined, x: number, y: number): bounds is OverlayBounds {
	return !!bounds && x >= bounds.col && x < bounds.col + bounds.width && y >= bounds.row && y < bounds.row + bounds.height;
}

function install(): boolean {
	const dispose = patch(overlayMouseDispatch, {
		owner: "tui.pointer",
		around(next, event) {
			if (event.type === "move" || event.type === "press") {
				for (const listener of listeners) {
					// One overlay's throw is not the layer's: a throw here drops it for the process.
					try {
						listener(event);
					} catch (error) {
						record("error", "pointer", "a pointer listener threw", error);
					}
				}
			}
			return next(event);
		},
	});
	return dispose !== undefined;
}
