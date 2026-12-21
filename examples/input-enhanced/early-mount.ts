/**
 * Keeps pi's stock editor and footer off screen until session_start has run.
 *
 * pi paints its first frame (ui.start() in InteractiveMode.init) before it
 * binds extensions, so the stock editor flashes for ~140 ms before
 * session_start swaps in the framed one. Extension factories run before
 * InteractiveMode is constructed, so a layer on init added here empties both
 * slots before that first paint. setEditorComponent / setFooter refill them.
 *
 * If no extension refilled a slot by the time init finishes, the stock
 * component goes back in, so a failing session_start never leaves pi without
 * an input.
 */

import { neo } from "neo-pi";

export function deferStockChrome(): void {
	neo.patch.patch(neo.patch.interactiveInit, {
		owner: "input-enhanced.early-mount",
		async around(next) {
			this.editorContainer.clear();
			this.footerContainer.clear();
			try {
				await next();
			} finally {
				if (this.editorContainer.children.length === 0) this.editorContainer.addChild(this.editor);
				if (this.footerContainer.children.length === 0) this.footerContainer.addChild(this.footer);
				this.ui.requestRender();
			}
		},
	});
}
