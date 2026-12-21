/**
 * What neo-pi adds to pi's own drawing: the readable title on a tool that has no `renderCall`, and
 * the `Thinking:` label on reasoning blocks. Both change the display only; the agent sees and does
 * exactly what it does without neo-pi, and each is switched in the `display` section of
 * `neo-pi.json` (`settings.ts`).
 *
 * `installDisplay` installs both at load. Their switches are read as the text is drawn, so a
 * `/neo-pi reload` flips one without a reload of pi.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installFallbackTitle } from "./fallback-title.ts";
import { installThinkingLabel } from "./thinking-label.ts";

export { installFallbackTitle } from "./fallback-title.ts";
export { type DisplaySettings, displaySettings, readDisplay } from "./settings.ts";
export { installThinkingLabel } from "./thinking-label.ts";

/** Install both features; the caller has read the switches first (`loadDisplaySettings`). */
export function installDisplay(pi: ExtensionAPI): void {
	installFallbackTitle();
	installThinkingLabel(pi);
}
