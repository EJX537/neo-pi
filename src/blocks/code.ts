/**
 * The code renderer hook: the extension that draws code blocks supplies the block, neo-pi finds
 * the fence and the place in the message where it goes.
 *
 * neo-pi splits top-level fences out of pi's `Markdown` itself, so a fence becomes a cell of its
 * own only while an extension draws it. With no renderer registered the fences stay inside pi's
 * `Markdown`, and pi draws them as it always has.
 *
 * The hook lives on `globalThis`; see docs/architecture.md, "State on globalThis".
 */

import type { Component } from "@earendil-works/pi-tui";
import { sharedState } from "../core/global.ts";
import type { MarkdownFields } from "./markdown.ts";

/** One code fence as the splitter found it. */
export interface CodeBlockSource {
	/** The code, with a partial closing fence removed. */
	code: string;
	/** The info string, as written. */
	lang: string;
	/** The `Markdown` fields of the child the fence came from: its padding, theme and options. */
	fields: MarkdownFields;
}

/**
 * The block that draws one fence. neo-pi keeps it for the lifetime of the `Markdown` child, so a
 * block keeps its state as the message streams, and calls `update` with the fence as it grows.
 */
export interface CodeBlockView extends Component {
	update(source: CodeBlockSource): void;
}

/** Draws one code fence as a block of its own. */
export type CodeRenderer = (source: CodeBlockSource) => CodeBlockView;

interface Hook {
	renderer?: CodeRenderer;
}

const HOOK = Symbol.for("neo-pi.blocks.code-renderer");

function hook(): Hook {
	return sharedState<Hook>(HOOK, () => ({}));
}

/**
 * Draw code fences with the blocks `renderer` makes, from now on. The returned function clears the
 * hook while `renderer` is still the one set.
 */
export function registerCodeRenderer(renderer: CodeRenderer): () => void {
	const shared = hook();
	shared.renderer = renderer;
	return () => {
		if (shared.renderer === renderer) shared.renderer = undefined;
	};
}

/** The registered code renderer; undefined means pi draws the fences inside its `Markdown`. */
export function codeRenderer(): CodeRenderer | undefined {
	return hook().renderer;
}
