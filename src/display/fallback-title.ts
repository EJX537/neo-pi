/**
 * pi draws a tool without a `renderCall` from its raw name (`vcc_recall`). This shows the name as
 * `toolLabel` formats it (`VCC Recall`), with the glyph column the tools that draw their own title
 * have. Display only: the name is pi's again as soon as the title is built, so the tool's own
 * definition, schema and prompt text are untouched.
 *
 * The switch is read as the title is built, so `/neo-pi reload` turns it off without a reload of pi.
 */

import { patch } from "../patch/patch.ts";
import { toolCallFallback } from "../patch/targets.ts";
import { toolGlyphChar } from "../ui/tool-glyph.ts";
import { toolLabel } from "../ui/tool-name.ts";
import { displaySettings } from "./settings.ts";

const OWNER = "neo-pi.display.fallback-title";

/** Install the title; false when pi's component no longer has the method. */
export function installFallbackTitle(): boolean {
	const dispose = patch(toolCallFallback, {
		owner: OWNER,
		around(next) {
			if (!displaySettings().fallbackTitle) return next();
			const name = this.toolName;
			this.toolName = `${toolGlyphChar(name)} ${toolLabel(name)}`;
			try {
				return next();
			} finally {
				this.toolName = name;
			}
		},
	});
	return dispose !== undefined;
}
