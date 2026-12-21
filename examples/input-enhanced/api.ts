/**
 * The contract other extensions use to put segments on the input frame's borders, beside the
 * frame's own (model, path, branch, context meter, turn totals).
 *
 *   ╭─ [top-left] π · model · … ─────────────────── … [top-right] ─╮
 *   │  prompt                                                          │
 *   ╰─ [bottom-left] statuses … ────────────────── … [bottom-right] ─╯
 *
 * A segment is a render function, called on every frame with the theme; return undefined to
 * show nothing. Segments in one slot sort by `order` (lower first, the frame's own at 0) and drop
 * from the end when the border runs out of room, so a low order keeps a segment visible.
 *
 * The registry lives on globalThis under a `Symbol.for` key, so a consumer may register before
 * or after input-enhanced loads, and a reloaded consumer replaces its segment by id instead of
 * stacking. Importing this file has no side effects.
 */

import type { Theme } from "@earendil-works/pi-coding-agent";

export type Slot = "top-left" | "top-right" | "bottom-left" | "bottom-right";

export interface Segment {
	/** Identifies the segment; registering the same id again replaces it. */
	id: string;
	slot: Slot;
	/** Lower sorts first and survives longer when space runs out. The frame's own segments are at 0. */
	order: number;
	/** One line of styled text, or undefined to show nothing this frame. Newlines and tabs are flattened. */
	render(theme: Theme): string | undefined;
}

interface Registry {
	segments: Map<string, Segment>;
	/** Set while a frame is mounted; asks it to repaint. */
	repaint?: () => void;
	/** Told when a frame mounts or unmounts. */
	mountListeners: Set<(mounted: boolean) => void>;
}

const REGISTRY = Symbol.for("pi.input-enhanced.segments.v1");

/** For input-enhanced. Consumers use the functions below. */
export function segmentRegistry(): Registry {
	const root = globalThis as typeof globalThis & { [REGISTRY]?: Registry };
	const reg = (root[REGISTRY] ??= { segments: new Map(), mountListeners: new Set() });
	reg.mountListeners ??= new Set(); // a registry created by an older copy of this file
	return reg;
}

/** For input-enhanced's frame: mount (with its repaint) or unmount (with the repaint it set). */
export function setFrameMounted(repaint: (() => void) | undefined, previous?: () => void): void {
	const reg = segmentRegistry();
	if (repaint === undefined && reg.repaint !== previous) return; // a newer frame already took over
	const was = reg.repaint !== undefined;
	reg.repaint = repaint;
	const now = repaint !== undefined;
	if (was === now) return;
	for (const listener of reg.mountListeners) {
		try {
			listener(now);
		} catch (error) {
			console.warn("input-enhanced: a mount listener threw", error);
		}
	}
}

/** Be told when a frame mounts or unmounts, to move information between the frame and elsewhere. */
export function onFrameMount(listener: (mounted: boolean) => void): () => void {
	const reg = segmentRegistry();
	reg.mountListeners.add(listener);
	return () => {
		reg.mountListeners.delete(listener);
	};
}

/** Add a segment to the frame. The returned function removes it, if it is still the registered one. */
export function registerSegment(segment: Segment): () => void {
	const reg = segmentRegistry();
	reg.segments.set(segment.id, segment);
	reg.repaint?.();
	return () => {
		if (reg.segments.get(segment.id) !== segment) return;
		reg.segments.delete(segment.id);
		reg.repaint?.();
	};
}

/** Whether a frame is mounted to show segments; when false, show the information some other way. */
export function isFrameMounted(): boolean {
	return segmentRegistry().repaint !== undefined;
}

/** Ask the frame to repaint after a segment's content changed. No-op while no frame is mounted. */
export function repaintFrame(): void {
	segmentRegistry().repaint?.();
}
