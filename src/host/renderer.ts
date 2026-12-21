/**
 * Follows pi's renderer. pi hands extensions one proxy over whichever renderer is live
 * (`createInteractiveTuiReference`) and builds a new one when `/settings` changes the TUI mode
 * (`InteractiveMode.switchTuiMode`). What a patch or a field write installs through the proxy
 * stays on the renderer that was live at the time, and no session event marks the switch.
 *
 * `onRendererStart` reports each renderer pi starts, before its first frame: the host starts on
 * the first fullscreen one, which is how it starts when pi ran in regular mode at session start,
 * and moves the jump-to-latest label onto every later one.
 */

import type { TuiAltScreen } from "@earendil-works/pi-tui";
import { patch } from "../patch/patch.ts";
import { tuiStart } from "../patch/targets.ts";

const OWNER = "neo-pi.renderer";

/** One layer per owner, so the listeners share it: adding one must not replace another. */
const listeners = new Set<(tui: TuiAltScreen) => void>();
let installed: (() => void) | undefined;

/** Call `listener` with each fullscreen renderer pi starts; the returned function stops it. */
export function onRendererStart(listener: (tui: TuiAltScreen) => void): () => void {
	listeners.add(listener);
	installed ??= patch(tuiStart, {
		owner: OWNER,
		around(next) {
			// Regular mode has no transcript viewport, so nothing modal runs there.
			if (this.mode === "fullscreen") for (const each of [...listeners]) each(this as unknown as TuiAltScreen);
			return next();
		},
	});
	return () => {
		listeners.delete(listener);
		if (listeners.size > 0) return;
		installed?.();
		installed = undefined;
	};
}
