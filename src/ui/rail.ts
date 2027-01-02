/**
 * The rail hook: one extension paints the first column of framed cells. neo-pi lays that column out
 * and puts the cell's background behind it, and draws nothing in it itself. Without a painter the
 * column is blank, so a cell has the same layout either way.
 *
 * The hook lives on `globalThis`; see docs/architecture.md, "State on globalThis". One painter at a
 * time: registering again replaces it. After a `/reload` the new copy of neo-pi drops the painter
 * before it replays the queued registrations, so only an extension that still registers one paints.
 */

import { sharedState } from "../core/global.ts";
import type { FrameTheme, FrameTone } from "./tool-frame.ts";

/**
 * Paints the rail column of one row: exactly one column wide, in `tone.rail`. neo-pi adds the
 * background. It runs on every draw of a framed cell, so keep it cheap.
 */
export type RailPainter = (theme: FrameTheme, tone: FrameTone) => string;

const HOOK = Symbol.for("neo-pi.rail.painter");

const hook = (): { painter?: RailPainter } => sharedState(HOOK, () => ({}));

/**
 * Paint the rail column with `painter` from now on. Call it in the factory, on every load. The
 * returned function clears the hook while `painter` is still the one set.
 */
export function registerRail(painter: RailPainter): () => void {
	const shared = hook();
	shared.painter = painter;
	return () => {
		if (shared.painter === painter) shared.painter = undefined;
	};
}

/** Forget the painter of the load before a `/reload`. */
export function dropRailPainter(): void {
	hook().painter = undefined;
}

/** The rail column without a background: what the painter draws, or one blank. */
export function railColumn(theme: FrameTheme, tone: FrameTone): string {
	return hook().painter?.(theme, tone) ?? " ";
}

/**
 * The rail column on the cell's background, one column wide, for a cell that puts it in front of
 * rows it lays out itself. `frameLines` already includes it.
 */
export function rail(theme: FrameTheme, tone: FrameTone): string {
	return theme.bg(tone.bg, railColumn(theme, tone));
}
