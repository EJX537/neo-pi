/**
 * Draw with the live glyphs standing still.
 *
 * A live slot names a place on pi's screen that a timer writes into. A preview's rows are thrown
 * away once drawn, so a cell that registers a slot there would animate a place that is not on
 * screen, and its marker chars would ride along in the rows. So `live()` returns its plain text
 * while a preview draws, and every slot the draw registers or drops is rolled back: drawing a
 * cell must leave the session log's own cells reading exactly what they read before.
 */

import { state } from "../live/state.ts";

/** `draw` with live glyphs off, and the live state as it was afterwards. */
export function still<T>(draw: () => T): T {
	const saved = {
		installed: state.installed,
		slots: new Map(state.slots),
		rendered: new Map(state.rendered),
		shown: new Map(state.shown),
	};
	state.installed = false;
	try {
		return draw();
	} finally {
		state.installed = saved.installed;
		state.slots = saved.slots;
		state.rendered = saved.rendered;
		state.shown = saved.shown;
	}
}
