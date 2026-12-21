/**
 * The state every copy of the live-glyph modules shares, on `globalThis`; see
 * docs/architecture.md, "State on globalThis".
 */

import { sharedState } from "../core/global.ts";
import type { LineResetsInternals } from "../patch/targets.ts";

/** A place on screen whose text changes without the component's lines changing. */
export interface LiveSlot {
	/** The slot's text at `now`. Keep its visible width stable. */
	text(now: number): string;
	/** Re-renders the owner, so a width change is laid out again. */
	invalidate(): void;
}

/** Where a slot landed on screen, from pi's last frame. */
export interface Placed {
	id: string;
	row: number;
	col: number;
	width: number;
	/** Every SGR code before the slot on its line, replayed so a write keeps the line's colours. */
	sgr: string;
	/** The plain text pi's frame put in the slot. */
	text: string;
}

export interface LiveState {
	/** True while `installLive` holds the layer: `live()` marks its text only then. */
	installed: boolean;
	/**
	 * pi's renderer, as the proxy extensions get, so its `mode` is the live renderer's. `live()` marks
	 * its text only in fullscreen: pi-tui ≥ 1.10 draws regular mode without `applyLineResets`, so
	 * nothing would strip a marker there.
	 */
	screen?: { readonly mode: string };
	slots: Map<string, LiveSlot>;
	/** The plain text each slot last rendered, to recognise it on screen. */
	rendered: Map<string, string>;
	placed: Placed[];
	/** What the terminal shows in each placed slot: pi's last frame, or the timer's last write. */
	shown: Map<string, string>;
	/** Slots on screen that cannot be written in place. Their owners re-render instead. */
	fallback: Set<string>;
	renderer?: LineResetsInternals;
	timer?: ReturnType<typeof setInterval>;
	lastFallback: number;
}

const KEY = Symbol.for("pi.live-glyphs.v3");

export const state: LiveState = sharedState<LiveState>(KEY, () => ({
	installed: false,
	slots: new Map(),
	rendered: new Map(),
	placed: [],
	shown: new Map(),
	fallback: new Set(),
	lastFallback: 0,
}));

/** For tests: the slots the last fullscreen frame placed. */
export function placedSlots(): ReadonlyArray<Readonly<Placed>> {
	return state.placed;
}

/** For tests: the slots the last frame left to re-render. */
export function fallbackSlots(): ReadonlySet<string> {
	return state.fallback;
}

/** For tests: whether the timer runs. */
export function timerRunning(): boolean {
	return state.timer !== undefined;
}
