/**
 * The part of a cell under one of its rows, for the pointer's highlight. A fold's item is one: its
 * head, and its body while it is open. So is a registered cell drawn inside this one (the code block of a one-block reply), since a
 * right-click opens its menu.
 */

import type { Component } from "@earendil-works/pi-tui";
import { indexSpans, type Span } from "../host/locate.ts";
import { isFoldTarget } from "../ui/folds.ts";
import { foldRoot } from "./folds.ts";
import { cellTypeOf } from "./registry.ts";

/** A part of a cell: its component, and its place in the cell's own rows and columns. */
export interface CellPart extends Span {
	component: Component;
}

/** The part on `row` of `cell`: a fold's item, else the innermost registered cell inside it. */
export function cellPartAt(cell: Component, row: number): CellPart | undefined {
	const holds = (span: Span) => row >= span.top && row < span.top + span.height;
	const { root, top } = foldRoot(cell);
	for (const [component, span] of indexSpans(root, top)) {
		const item = holds(span) && isFoldTarget(component) ? component.itemAt?.(row - span.top) : undefined;
		if (item) return { component, top: span.top + item.top, height: item.height, inset: span.inset };
	}
	let part: CellPart | undefined;
	// The walk goes from the outside in, so the last match is the innermost.
	for (const [component, span] of indexSpans(cell)) {
		if (component !== cell && holds(span) && cellTypeOf(component) !== undefined) part = { component, ...span };
	}
	return part;
}
