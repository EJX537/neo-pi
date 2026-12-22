/**
 * Gives a key neo-pi consumed the frame pi gives a key that reaches the focused component.
 *
 * pi-tui renders right after input that reaches the focused component (`requestImmediateRender`).
 * neo-pi consumes its keys in an input listener, before that point, so the frame a binding asks
 * for with `requestRender()` waits for the throttle. Since pi-tui 1.11 the throttle spaces content
 * frames by their recent cost (up to 100 ms), so held or quick keys lag while frames are costly.
 *
 * Only a pending content frame is promoted: a view-only frame (`requestRepaint`) keeps pi's
 * render cache, and a key that asked for nothing renders nothing.
 */

import type { TuiAltScreen } from "@earendil-works/pi-tui";

/** Private `TuiBase` state; every field is optional, so a pi without them leaves the frame as it is. */
interface ImmediateInternals {
	renderRequested?: boolean;
	contentChanged?: boolean;
	requestImmediateRender?: () => void;
}

export function renderConsumedKey(tui: TuiAltScreen): void {
	const renderer = tui as unknown as ImmediateInternals;
	if (renderer.renderRequested !== true || renderer.contentChanged !== true) return;
	renderer.requestImmediateRender?.();
}
