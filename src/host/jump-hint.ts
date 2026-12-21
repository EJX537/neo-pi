/**
 * pi's "↓ Jump to latest message · Ctrl+End" pill names pi's own key, which modal keys replace.
 * While the host runs, the pill names the keys bound to `cell.last` in session normal mode
 * instead (from the effective keymap, so `neo-pi.json` changes show), or no key when none is bound.
 * The pill is drawn from a private field of pi-tui's `TuiAltScreen`; without it nothing changes.
 *
 * The field belongs to one renderer, and pi builds a new one when `/settings` changes the TUI
 * mode, so the host replaces it again on each renderer pi starts.
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import type { TuiAltScreen } from "@earendil-works/pi-tui";
import type { HelpNode } from "../core/index.ts";
import type { ModesApi } from "./surfaces.ts";

interface IndicatorInternals {
	scrollToEndIndicator?: () => string;
}

/** Replace the label on `tui`; undefined when pi-tui has no `scrollToEndIndicator` field. */
export function replaceJumpHint(tui: TuiAltScreen, theme: Theme, modes: ModesApi, command: string): (() => void) | undefined {
	const internals = tui as unknown as IndicatorInternals;
	const original = internals.scrollToEndIndicator;
	if (typeof original !== "function") return undefined;
	const replacement = () => {
		const keys = keysFor(modes.help({ context: "session", mode: "normal" }), command);
		const label = ` ↓ Jump to latest message${keys.length > 0 ? ` · ${keys.join(" / ")}` : ""} `;
		return theme.bg("selectedBg", theme.fg("text", label));
	};
	internals.scrollToEndIndicator = replacement;
	return () => {
		if (internals.scrollToEndIndicator === replacement) internals.scrollToEndIndicator = original;
	};
}

/** The key sequences bound to `command`: printable keys (vim style) before named keys such as `end`. */
function keysFor(nodes: HelpNode[], command: string, prefix = ""): string[] {
	const out: string[] = [];
	for (const node of nodes) {
		const keys = prefix ? `${prefix} ${node.key}` : node.key;
		if (node.command === command) out.push(keys);
		if (node.children) out.push(...keysFor(node.children, command, keys));
	}
	const named = (keys: string) => keys.split(" ").some((key) => key.length > 1);
	return out.sort((a, b) => Number(named(a)) - Number(named(b)) || a.length - b.length);
}
