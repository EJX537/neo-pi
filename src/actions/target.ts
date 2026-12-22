/**
 * Which cell opens its menu, and where that menu anchors on screen: the innermost registered
 * cell under the input, when it offers an action. The pointer checks its own (`hover.ts`), and
 * the cursor's comes from the mode state neo-pi publishes (`index.ts`).
 *
 * A cursor stops at a cell, not at everything drawn inside it: a reply that is one block is one
 * cell, so the block that draws its code fence has to be found by walking into it. The innermost
 * registered cell wins, as the pointer's does during dispatch.
 */

import type { Component, TuiAltScreen } from "@earendil-works/pi-tui";
import { cellTypeOf } from "../cells/index.ts";
import { SESSION } from "../defaults/cells.ts";
import { isMargin, layoutRootOf, locate } from "../host/locate.ts";
import { getModes } from "../host/surfaces.ts";
import { state as windowState } from "../windows/state.ts";
import type { Anchor } from "./menu.ts";

interface Nested {
	children?: Component[];
	child?: Component;
}

/** The components a component draws: its children, or the single one it wraps. */
function drawn(component: Component): Component[] {
	const { children, child } = component as Nested;
	if (children && children.length > 0) return children;
	return child ? [child] : [];
}

/** Whether `cell`'s kind expands and collapses it. */
function toggling(cell: Component): Component | undefined {
	return cellTypeOf(cell)?.toggle ? cell : undefined;
}

/**
 * The innermost component at or below `component` that `matches`. A component's children are
 * checked before the component itself, so a block inside a reply wins over the reply.
 */
export function innermost(component: Component, matches: (component: Component) => boolean): Component | undefined {
	for (const child of drawn(component)) {
		const found = innermost(child, matches);
		if (found) return found;
	}
	return matches(component) ? component : undefined;
}

/** Whether a cell kind is registered for the component. */
const registered = (component: Component) => cellTypeOf(component) !== undefined;

/**
 * The menu cell for a candidate: the cell itself when it offers an action, undefined when it
 * offers none, since a cell with no actions has no menu.
 */
export function menuCell(cell: Component | undefined): Component | undefined {
	const type = cell && cellTypeOf(cell);
	return cell && type && type.actions(cell).length > 0 ? cell : undefined;
}

/**
 * The menu cell for the cursor's target: the innermost registered cell at or below it, when that
 * one offers anything. A cell nested in the cursor's own cell (a code block in a one-block reply)
 * is what the cursor is looking at, so it takes the menu.
 */
export function cursorCell(target: Component | undefined): Component | undefined {
	if (!target) return undefined;
	for (const child of drawn(target)) {
		const found = innermost(child, registered);
		if (found) return menuCell(found);
	}
	return menuCell(target);
}

/**
 * The transcript cell under the session cursor: the innermost registered cell below the focused
 * target when one exists, else the target itself, which is a cell the cursor can rest on even when
 * no kind is registered for it. Undefined outside fullscreen, or when the session cursor rests on
 * no cell. `keys.subscribe` reports each move while the session context is current.
 */
export function sessionCell(): Component | undefined {
	const target = getModes()?.target(SESSION);
	if (!target) return undefined;
	for (const child of drawn(target)) {
		const found = innermost(child, registered);
		if (found) return found;
	}
	return target;
}

/**
 * The cell a toggle acts on when the caret is not in a message: the innermost registered cell at or
 * below `target` when that one expands, else the target's own cell, which is what a menu on a
 * plain reply would leave the reader looking at.
 */
export function cursorToggle(target: Component | undefined): Component | undefined {
	if (!target) return undefined;
	for (const child of drawn(target)) {
		const found = innermost(child, registered);
		if (found) return toggling(found) ?? target;
	}
	return target;
}

/** The row the menu anchors on: the first row with content, or 0 when every row is blank. */
function contentRow(lines: readonly string[]): number {
	const row = lines.findIndex((line) => !isMargin(line));
	return row < 0 ? 0 : row;
}

/**
 * Where a row of `cell` is on the frame being drawn: its screen row and its right edge, with the
 * row it is inside the cell. Undefined when pi has not laid the cell out, or when the row is
 * outside the area the cell may draw in.
 */
export interface CellSpot {
	row: number;
	right: number;
	rowInCell: number;
}

/** The layout of the frame being drawn, when the window layer recorded it; else the last completed frame. */
const frameRootOf = (tui: TuiAltScreen) => windowState().mount?.frameRoot ?? layoutRootOf(tui);

/** Where `rowInCell` of `cell` fell on the frame being drawn; undefined when out of view. */
export function cellRowSpot(tui: TuiAltScreen, cell: Component, rowInCell: number): CellSpot | undefined {
	const root = frameRootOf(tui);
	const at = root && locate(root, cell);
	if (!at) return undefined;
	const row = at.rect.y + rowInCell;
	const top = at.clip.y;
	const bottom = at.clip.y + at.clip.height;
	if (row < top || row >= bottom) return undefined;
	return { row, right: at.rect.x + at.rect.width, rowInCell };
}

/**
 * The row of `cell`'s first content plus `offset`, as a row inside the cell and as a screen row on
 * the frame being drawn. No view check: a tall cell scrolled part way out still has a content row
 * above the screen, and a caller measuring from it needs that row.
 */
export function cellContentSpot(tui: TuiAltScreen, cell: Component, offset = 0): CellSpot | undefined {
	const root = frameRootOf(tui);
	const at = root && locate(root, cell);
	if (!at) return undefined;
	// The content row is read once, where the menu opens, so the spot stays on the same row of the cell.
	const rowInCell = contentRow(cell.render(at.rect.width)) + offset;
	return { row: at.rect.y + rowInCell, right: at.rect.x + at.rect.width, rowInCell };
}

/**
 * Where `cell`'s menu anchors on the frame being drawn, `offset` rows under its first content row.
 * A menu whose anchor is out of view has nothing to point at and closes.
 */
export function cellSpot(tui: TuiAltScreen, cell: Component, offset = 0): CellSpot | undefined {
	const content = cellContentSpot(tui, cell, offset);
	return content && cellRowSpot(tui, cell, content.rowInCell);
}

/** The anchor of `cell`'s menu: its first content row plus `offset`. */
export function cellAnchor(tui: TuiAltScreen, cell: Component, offset = 0): Anchor | undefined {
	const spot = cellSpot(tui, cell, offset);
	return spot && { row: spot.row, right: spot.right };
}
