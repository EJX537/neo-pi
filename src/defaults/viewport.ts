/**
 * Transcript navigation on pi's fullscreen viewport. Scrolling is public on `TuiAltScreen`;
 * prompt jumps and search are private methods that pi binds to its own keys
 * (`tui.altScreen.previousPrompt`, `tui.altScreen.search`), so they are checked before use.
 */

import type { TuiAltScreen } from "@earendil-works/pi-tui";

interface ViewportInternals {
	scrollToPrompt(direction: 1 | -1): void;
	toggleSearch(): void;
	getPrimaryScrollView(): { viewportHeight: number };
}

function internals(tui: TuiAltScreen): ViewportInternals {
	const t = tui as unknown as Partial<ViewportInternals>;
	if (typeof t.scrollToPrompt !== "function" || typeof t.toggleSearch !== "function" || typeof t.getPrimaryScrollView !== "function") {
		throw new Error("neo-pi: TuiAltScreen no longer has scrollToPrompt/toggleSearch/getPrimaryScrollView");
	}
	return t as ViewportInternals;
}

export function scrollHalfPage(tui: TuiAltScreen, direction: 1 | -1): void {
	const height = internals(tui).getPrimaryScrollView().viewportHeight;
	tui.scrollBy(direction * Math.max(1, Math.floor(height / 2)));
}

export const scrollToPrompt = (tui: TuiAltScreen, direction: 1 | -1) => internals(tui).scrollToPrompt(direction);
export const toggleSearch = (tui: TuiAltScreen) => internals(tui).toggleSearch();
