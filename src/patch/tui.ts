import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";

/**
 * The live TUI, or undefined when pi did not hand one over.
 *
 * Extensions get no TUI handle outside component factories. A widget factory runs
 * synchronously inside `setWidget`, so mounting one and removing it right away captures the
 * handle without ever rendering. Call it from `session_start` in `tui` mode.
 *
 * This is pi's proxy, not the renderer: a field write lands on the renderer that is live, and
 * `/settings` replaces it. Patch a target declared on `TuiAltScreen.prototype` instead.
 */
export function captureTui(ui: ExtensionUIContext): TUI | undefined {
	const key = "pi-patch.capture-tui";
	let captured: TUI | undefined;
	ui.setWidget(key, (tui) => {
		captured = tui;
		return { render: () => [], invalidate: () => {} };
	});
	ui.setWidget(key, undefined);
	return captured;
}
