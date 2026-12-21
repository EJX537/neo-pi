/**
 * Foldable items inside a cell: the `FoldList` heads a reader opens one at a time. A key and a
 * click reach the same `toggleAt`, so the two always agree.
 *
 * The rows are read from the containers' record of their last render, the same one the copy layer
 * walks, so a nested cell (a bash outline inside pi's tool cell) is measured without a layout.
 */

import type { Component } from "@earendil-works/pi-tui";
import { indexSpans } from "../host/locate.ts";
import { isFoldTarget } from "../ui/folds.ts";

/**
 * Toggle the foldable item on `row` of `component`, counted in the component's own rows. The
 * outermost component that holds the row and has a head there answers, so an owner keeps the state
 * it keeps on a click. False when no item is on that row.
 */
export function toggleFoldAt(component: Component, row: number): boolean {
	for (const [nested, span] of indexSpans(component)) {
		if (!isFoldTarget(nested) || row < span.top || row >= span.top + span.height) continue;
		if (nested.toggleAt(row - span.top)) return true;
	}
	return false;
}
