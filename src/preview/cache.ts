/**
 * The block each entry drew, kept per width and drawing mode.
 *
 * A preview redraws on every cursor move, so most entries are drawn again and again at the same
 * width. A block is kept until what it was drawn from changes: the entry itself (pi appends a new
 * message object while streaming) or a tool result one of its cells shows.
 *
 * Blocks hang off the entry object, so a caller that drops its entries drops their rows with
 * them, and two sessions previewed at the same width cannot read each other's blocks.
 */

import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { EntryDrawn } from "./entry.ts";

/** Slots kept per entry: each pane's width and mode, and the width a resize came from. */
const KEEP = 4;

interface Kept {
	/** The inputs beyond the entry the block was drawn from, compared by identity. */
	readonly inputs: readonly unknown[];
	readonly drawn: EntryDrawn;
}

/** Entry → slot → the block that slot last drew. */
const blocks = new WeakMap<SessionEntry, Map<string, Kept>>();

/**
 * The block `draw` produced for `entry` in `slot`, drawn only when `inputs` no longer match what
 * the kept block was drawn from. `inputs` is compared element by element, by identity.
 */
export function cachedEntry(entry: SessionEntry, slot: string, inputs: readonly unknown[], draw: () => EntryDrawn): EntryDrawn {
	let kept = blocks.get(entry);
	if (kept === undefined) {
		kept = new Map();
		blocks.set(entry, kept);
	}
	const previous = kept.get(slot);
	if (previous !== undefined && sameInputs(previous.inputs, inputs)) return previous.drawn;
	const drawn = draw();
	kept.set(slot, { inputs, drawn });
	const oldest = kept.keys().next();
	if (kept.size > KEEP && !oldest.done) kept.delete(oldest.value);
	return drawn;
}

function sameInputs(a: readonly unknown[], b: readonly unknown[]): boolean {
	return a.length === b.length && a.every((value, index) => value === b[index]);
}
