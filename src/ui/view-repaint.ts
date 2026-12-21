/**
 * Repaints one component without re-rendering the rest of pi's screen.
 *
 * `tui.requestRender()` marks every component dirty, so each animation frame re-renders
 * the whole transcript (on a 6 MB session, ~1.2 ms of a ~2.3 ms frame). pi's fullscreen
 * renderer (`TuiAltScreen`) also has the protected `requestViewRender()`, which reuses
 * the last frame's `currentLayout.renderCache`. Dropping the entry that holds the
 * component from that cache first makes the next frame draw that component again and reuse
 * every other entry's lines.
 *
 * Use it only for a change confined to the component's own output, such as an animation
 * tick. Outside fullscreen it is a plain `requestRender()`.
 *
 * Reads private `pi-tui` 1.9.0 fields (`contentChanged`, `currentLayout.renderCache`,
 * `requestViewRender`). If any goes away, or no entry holds the component, this falls back
 * to `requestRender()`: a cheap frame that reused the stale entry would show nothing.
 */

import type { TUI } from "@earendil-works/pi-tui";

interface RendererInternals {
	contentChanged?: boolean;
	currentLayout?: { renderCache?: Map<unknown, unknown> };
	requestViewRender?: () => void;
}

/**
 * The cache maps a component to the lines it drew at each width (pi-tui's `renderCached`), and
 * its keys are the components the layout renders itself: the transcript's document container, and
 * the plain `Container`s pi mounts in its fullscreen dock (`editorContainer`,
 * `widgetContainerAbove`, …). A component that draws inline sits one or two levels inside one of
 * them, so dropping that entry draws the container's whole subtree again with it.
 */
const MAX_DEPTH = 2;

function holds(node: unknown, component: object, depth: number): boolean {
	if (node === component) return true;
	if (depth === 0) return false;
	const children = (node as { children?: unknown } | null)?.children;
	return Array.isArray(children) && children.some((child) => holds(child, component, depth - 1));
}

/**
 * Schedules a frame that re-renders `component` and reuses every other component's lines.
 * Omit `component` for an overlay: overlays render on every frame regardless of the cache.
 *
 * `tui` may be pi's renderer proxy, which forwards to the current renderer, so `mode` is
 * read per call and a `/tui` switch is picked up.
 */
export function requestRepaint(tui: TUI, component?: object): void {
	const renderer = tui as unknown as RendererInternals;
	if (tui.mode !== "fullscreen" || typeof renderer.requestViewRender !== "function") {
		tui.requestRender();
		return;
	}
	// A pending content change re-renders everything anyway.
	if (component && renderer.contentChanged !== true) {
		const cache = renderer.currentLayout?.renderCache;
		let dropped = false;
		if (cache instanceof Map) {
			for (const node of cache.keys()) {
				if (holds(node, component, MAX_DEPTH)) dropped = cache.delete(node) || dropped;
			}
		}
		// No cache, a changed shape, or a component mounted deeper than MAX_DEPTH.
		if (!dropped) {
			tui.requestRender();
			return;
		}
	}
	renderer.requestViewRender();
}
