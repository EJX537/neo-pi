/**
 * A left click on an inline image in the transcript opens the viewer on it.
 *
 * The layer sits on the layout's mouse dispatch and takes a `click` only. pi sends one there after a
 * press and a release on the same cell that no component claimed, so a drag selects as before, and a
 * component that claims the press keeps its own click.
 */

import { getCapabilities, type TuiAltScreen } from "@earendil-works/pi-tui";
import { record } from "../log/index.ts";
import { patch } from "../patch/patch.ts";
import { type LayoutBoxInternals, layoutMouseDispatch } from "../patch/targets.ts";
import { editorFocused } from "../windows/mount.ts";
import { imageIdAt, imageIndexOf, sessionImages } from "./images.ts";
import { openViewer, viewerState } from "./viewer.ts";

const OWNER = "neo-pi.viewer";

/** The private frame state the layer reads. */
interface FrameInternals {
	previousScreen: string[];
	currentLayout?: { root: LayoutBoxInternals };
}

/** Install the layer; false when pi-tui no longer has the method. */
export function installImageViewerClick(): boolean {
	const dispose = patch(layoutMouseDispatch, {
		owner: OWNER,
		around(next, event) {
			const { ctx } = viewerState();
			// The open viewer's own image belongs to no component, so a click on it passes through below.
			if (event.type !== "click" || event.button !== "left" || !ctx) return next(event);
			// A dialog of pi's holds the keys, and the viewer would take them from it.
			if (getCapabilities().images !== "kitty" || !editorFocused()) return next(event);
			const tui = this as unknown as FrameInternals;
			const id = imageIdAt(tui.previousScreen, event.screenX, event.screenY);
			if (id === undefined || !tui.currentLayout) return next(event);
			const images = sessionImages(ctx);
			const index = imageIndexOf(tui.currentLayout.root, id, images);
			if (index === undefined) return next(event);
			try {
				openViewer(this as unknown as TuiAltScreen, images, index);
			} catch (error) {
				// Kept out of the layer's own failure: a refused layout must not drop it for good.
				record("warning", "viewer", `the image viewer did not open: ${error instanceof Error ? error.message : String(error)}`, error);
				return next(event);
			}
			return { handled: true, target: { component: tui.currentLayout.root.component } };
		},
	});
	return dispose !== undefined;
}
