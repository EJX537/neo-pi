/**
 * The protocol between a transcript component that knows its own text and the copy pipeline that
 * reads it. pi copies the rows it drew, so soft wraps become newlines and chrome such as gutters
 * comes along; a component that declares itself here is copied from its source instead.
 *
 * `COPY_SELECTION` gives the text of selected lines. `SELECTION_COLUMNS` gives the columns of a
 * row that hold content, so a selection neither highlights nor copies a margin or a bar.
 * `SELECTION_ROWS` gives where each drawn row sits in its logical line, so the caret can act on
 * a whole line. `SELECTION_OFFSET` lets a wrapper that adds a frame say which child drew one of
 * its rows and how many columns it put in front, so the walk reaches the component behind a
 * frame instead of stopping at it. The symbols, not imports, carry the protocol: a renderer
 * (neo-pi-code-cell's code blocks, neo-pi's tables) and the pipeline never import each other,
 * and every module copy reads the same key.
 */

import type { Component } from "@earendil-works/pi-tui";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { RowPlaces } from "./rows.ts";
import { COPY_SELECTION, SELECTION_COLUMNS, SELECTION_OFFSET, SELECTION_ROWS } from "./keys.ts";

export { COPY_SELECTION, SELECTION_COLUMNS, SELECTION_OFFSET, SELECTION_ROWS };

/** Selected display columns `start..end` (end exclusive) of a component's own rendered line `line`. */
export interface SelectedLine {
	line: number;
	start: number;
	end: number;
}

/** What a copy takes from Markdown: the text as drawn, or the Markdown it came from. */
export type CopyMode = "rendered" | "source";

/**
 * Source text for the selected lines of a component, in order and contiguous. Lines and columns
 * are those of `rendered`, the component's output in the frame being copied. Undefined copies
 * those lines as drawn.
 */
export type SelectionSource<T = unknown> = (component: T, lines: readonly SelectedLine[], rendered: readonly string[]) => string | undefined;

/** A component's own selection source, as a method under `COPY_SELECTION`. */
export interface SelectionSourced {
	[COPY_SELECTION](lines: readonly SelectedLine[], rendered: readonly string[], mode: CopyMode): string | undefined;
}

/**
 * Under `SELECTION_ROWS`: where each drawn row sits in its logical line, its place, or undefined
 * for a row that is chrome. Undefined copies the rows as drawn and keeps the caret on its screen row.
 */
export interface RowsSourced {
	[SELECTION_ROWS](rendered: readonly string[]): RowPlaces | undefined;
}

/**
 * Display columns `first..end` (end exclusive) of a rendered line that hold content: no margin and
 * no chrome such as a bar or gutter. A selection neither highlights nor copies columns outside them.
 */
export interface ContentColumns {
	first: number;
	end: number;
}

/** A component's own content columns, as a method under `SELECTION_COLUMNS`. */
export interface ColumnsSourced {
	[SELECTION_COLUMNS](line: number, rendered: readonly string[]): ContentColumns | undefined;
}

/**
 * Where a wrapper's drawn row sits: `child` drew it, `row` is the row in that child's last render,
 * and `left` is the number of columns the wrapper added in front of the child's own.
 */
export interface RowOffset {
	child: Component;
	row: number;
	left: number;
}

/**
 * A wrapper's own offset for each of its rows, as a method under `SELECTION_OFFSET`. Undefined
 * means the wrapper drew the row itself as frame, with no content in it.
 */
export interface OffsetSourced {
	[SELECTION_OFFSET](line: number, rendered: readonly string[]): RowOffset | undefined;
}

/** Content columns inside `margin` blank columns either side of a line. */
export function insideMargin(margin: number, line: string): ContentColumns | undefined {
	if (margin <= 0) return undefined;
	return { first: margin, end: Math.max(margin, visibleWidth(line) - margin) };
}

/** Decorated output (a cell with something drawn over its rows) to the lines its component rendered. */
const DECORATED = Symbol.for("pi-copy/decorated-lines");

function decorations(): WeakMap<readonly string[], readonly string[]> {
	return ((globalThis as typeof globalThis & { [DECORATED]?: WeakMap<readonly string[], readonly string[]> })[DECORATED] ??= new WeakMap());
}

/**
 * Record that `decorated` is `own`, a component's output, with something drawn over it. Sources
 * then get `own`, so they see their component's lines and not the decoration.
 */
export function noteDecorated(decorated: readonly string[], own: readonly string[]): void {
	decorations().set(decorated, own);
}

export function undecorated(lines: readonly string[]): readonly string[] {
	return decorations().get(lines) ?? lines;
}
