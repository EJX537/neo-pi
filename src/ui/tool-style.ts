/**
 * A tool's look by name: the glyph before its title and the label the transcript shows.
 * neo-pi keeps the defaults for pi's own tools and the shared kinds (`tool-glyph.ts`,
 * `tool-name.ts`); an extension that adds a tool registers its own at load through
 * `neo.ui.registerTool`, so every surface that holds only the name draws it the same.
 * The registry is on `globalThis`: a `/reload` re-evaluates neo-pi's modules and the
 * extension's, and both read the same map.
 */

import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import { sharedState } from "../core/global.ts";

/** One icon: the Nerd Font glyph, its plain stand-in, and the theme colour of the glyph. */
export interface ToolGlyph {
	nerd: string;
	plain: string;
	color: ThemeColor;
}

export interface ToolStyle {
	/** The name as the transcript shows it, when splitting it on `_` and `-` reads wrong. */
	label?: string;
	/** The icon drawn before the title. */
	glyph?: ToolGlyph;
	/**
	 * `plain` draws the tool's calls in a session preview with pi's own cell. Set it for a renderer
	 * that attaches to the live session while it draws, such as one that starts a timer: the
	 * attachment would outlive the cell a preview throws away.
	 */
	preview?: "plain";
}

const STYLES = Symbol.for("neo-pi.tools.v1");

const styles = (): Map<string, ToolStyle> => sharedState(STYLES, () => new Map());

/**
 * Register the look of one tool; a later call with the same name replaces it, and a `/reload`
 * calls again. Returns a disposer that drops the entry while it is still this one.
 */
export function registerTool(name: string, style: ToolStyle): () => void {
	styles().set(name, style);
	return () => {
		if (styles().get(name) === style) styles().delete(name);
	};
}

/** The look an extension registered for `name`, if any. */
export function toolStyle(name: string): ToolStyle | undefined {
	return styles().get(name);
}
