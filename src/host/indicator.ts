/**
 * Shows where the cursor is: a status entry on pi's status line (`NORMAL · session`, plus the
 * pending keys while a sequence is typed). It only follows the published state, like any other
 * subscriber would.
 *
 * An extension that draws the mode itself, as input-enhanced does on its frame, claims the
 * indicator through the api; neo-pi then leaves the status entry empty, and fills it again when
 * the claim is released. `formatMode` is the text both places show, so they never differ.
 */

import type { ExtensionUIContext, Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { type ModeState, subscribe } from "./surfaces.ts";
import { sharedState } from "../core/global.ts";
import { record } from "../log/index.ts";

const STATUS_KEY = "neo-pi";

interface Indicator {
	/** The extension drawing the mode itself; absent while neo-pi's status entry is the indicator. */
	claim?: object;
	/** Told when the claim comes or goes. */
	listeners: Set<() => void>;
}

const INDICATOR = Symbol.for("pi.neo-pi.indicator.v1");

/** On globalThis, so a claim outlives a host replacement and every module copy reads the one claim. */
function indicator(): Indicator {
	return sharedState<Indicator>(INDICATOR, () => ({ listeners: new Set() }));
}

/**
 * Say that this extension draws the mode itself, so neo-pi keeps its status entry empty. The
 * returned function withdraws the claim, which shows the status entry again when this claim still
 * holds it.
 */
export function claimIndicator(): () => void {
	const shared = indicator();
	const claim = {};
	shared.claim = claim;
	notify();
	return () => {
		if (shared.claim !== claim) return;
		shared.claim = undefined;
		notify();
	};
}

/** Be told when the mode indicator changes hands, so the status entry can go or come back. */
export function onIndicatorClaim(listener: () => void): () => void {
	const shared = indicator();
	shared.listeners.add(listener);
	return () => {
		shared.listeners.delete(listener);
	};
}

function notify(): void {
	for (const listener of indicator().listeners) {
		try {
			listener();
		} catch (error) {
			record("error", "indicator", "an indicator listener threw", error);
		}
	}
}

/** Follow the cursor and keep pi's status entry in step. The returned function removes the entry. */
export function showIndicator(ui: ExtensionUIContext): () => void {
	let state: ModeState | undefined;
	let shown = false;

	const show = () => {
		const value = indicator().claim === undefined && state ? formatMode(state, ui.theme) : undefined;
		if (value === undefined && !shown) return;
		ui.setStatus(STATUS_KEY, value);
		shown = value !== undefined;
	};

	const offState = subscribe((next) => {
		state = next;
		show();
	});
	const offClaim = onIndicatorClaim(show);

	return () => {
		offState();
		offClaim();
		if (shown) ui.setStatus(STATUS_KEY, undefined);
	};
}

/** The indicator text: the mode, the context, and the keys typed so far, styled with `theme`. */
export function formatMode(state: ModeState, theme: Theme): string {
	const color = (isThemeColor(theme, state.modeColor) ? state.modeColor : "accent") as ThemeColor;
	const parts = [theme.bold(theme.fg(color, state.modeLabel)), theme.fg("muted", state.contextLabel)];
	if (state.pending) parts.push(theme.fg("warning", state.pending));
	return parts.join(theme.fg("dim", " · "));
}

function isThemeColor(theme: Theme, name: string | undefined): boolean {
	if (!name) return false;
	try {
		theme.getFgAnsi(name as ThemeColor);
		return true;
	} catch {
		return false;
	}
}
