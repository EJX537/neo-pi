/**
 * What neo-pi changes in pi's own drawing: the readable title on a tool that has no `renderCall`,
 * the `Thinking:` label on reasoning blocks, and inline images sent at the size of their cells.
 * All change the display only; the agent sees and does
 * exactly what it does without neo-pi, and each is switched in the `display` section of
 * `neo-pi.json` (`settings.ts`).
 *
 * `installDisplay` installs them at load. Their switches are read as they draw, so a
 * `/neo-pi reload` flips one without a reload of pi.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installFallbackTitle } from "./fallback-title.ts";
import { installImageDownscale } from "./image-downscale.ts";
import { installThinkingLabel } from "./thinking-label.ts";

export { installFallbackTitle } from "./fallback-title.ts";
export { installImageDownscale, startImageDownscale } from "./image-downscale.ts";
export { type DisplaySettings, displaySettings, readDisplay } from "./settings.ts";
export { installThinkingLabel } from "./thinking-label.ts";

/** Install the features; the caller has read the switches first (`loadDisplaySettings`). */
export function installDisplay(pi: ExtensionAPI): void {
	installFallbackTitle();
	installThinkingLabel(pi);
	installImageDownscale();
}
