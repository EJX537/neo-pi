/**
 * Spreadsheet-style selection in tables. A drag that starts inside a table cell selects text
 * within that cell while the pointer stays in it. Once the pointer moves into another cell, the
 * selection becomes the rectangle of whole cells between the start cell and the cell under the
 * pointer; past the table's edge it stops at the last row or column. A double-click selects one
 * whole cell and a triple-click one whole table row; a drag after either extends by cells or rows.
 * A drag that starts outside a cell is left alone.
 *
 * All of it rides on pi's fullscreen selection (private `TuiAltScreen` methods):
 * - `getWordSelection` answers with the cell, so double-click and word-wise drags use cells;
 *   `getLineSelection` answers with the table row, for triple-click.
 * - `getSelectionBounds` widens a rectangle to whole table rows, so pi visits every line of it.
 * - `getSelectionColumns` cuts each line to the cell (in-cell) or the rectangle; pi calls it in
 *   content coordinates for copying and screen coordinates for drawing, and the two differ by the
 *   offset between `selection` and the bounds.
 * - `getActiveSelectionText` copies cell source text, not wrapped lines: within a cell, soft
 *   wraps keep the source's spaces, broken words come back whole and `<br>` (drawn as text)
 *   becomes a newline; a rectangle copies as TSV.
 * Anything that can't be mapped falls back to pi's on-screen text.
 */

import { type Component, sliceByColumn, stripTerminalSequences, type TuiAltScreen, type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import { contentIsLaidOut, contentTopAt, rewrappedFrom } from "./selection.ts";
import {
	BORDER,
	borderColumns,
	type CopyTable,
	type DrawnCell,
	cellAround,
	charAt,
	isBorderAt,
	lineStarts,
	PADDING,
	setTablePress,
	tablePress,
	tsvField,
} from "./protocol/index.ts";
import { original, patch, type Target } from "../patch/patch.ts";
import {
	type SelectionBounds as Bounds,
	type SelectionInternals as PiSelection,
	type SelectionPoint as Point,
	selectionTargets,
	tuiHasOverlay,
	tuiSelectionHighlight,
} from "../patch/targets.ts";
import { sharedState } from "../core/global.ts";
import { contains } from "../ui/pointer.ts";
import { state as windowState } from "../windows/state.ts";

/** pi's selection, plus the column cut this file layers on and calls back into. */
type SelectionInternals = PiSelection & {
	getSelectionColumns(line: string, row: number, selection: Bounds, minColumn?: number, maxColumn?: number): Columns;
};

interface Columns {
	start: number;
	end: number;
}

const OWNER = "neo-pi.copy.table";
/** Longest gap between clicks of a double- or triple-click; pi's own is 500 ms. */
const MULTI_CLICK_MS = 650;
const PI_MULTI_CLICK_MS = 500;

interface Shared {
	/** The press being dispatched, if it landed on a table cell; lives until the dispatch returns. */
	press?: {
		block: CopyTable;
		/** Block line, block column and table cell of the press. */
		line: number;
		x: number;
		row: number;
		column: number;
		screenX: number;
		screenY: number;
		/** Set once pi turns the press into a selection point (see `cellSelection`). */
		place?: Placement;
	};
	/**
	 * The table the active selection started on, the cell it started in, and its scroll view, with
	 * the points pi may anchor that selection at: only a selection anchored at one is this table's.
	 * A drag after a double- or triple-click anchors at either end of the range the click selected,
	 * whichever is away from the pointer.
	 */
	anchored?: Placement & { block: CopyTable; row: number; column: number; scrollView: object; anchors: readonly Point[] };
}

/** Where a block sits in scroll content: the content row of its first line and its column offset. */
interface Placement {
	top: number;
	left: number;
}

/** A selection of whole cells: table rows `rows[0]..rows[1]` and columns `columns[0]..columns[1]`. */
interface Rectangle {
	rows: [number, number];
	columns: [number, number];
}

/**
 * On globalThis so every module copy shares it: after `/reload`, blocks rendered before it still
 * report through the hook, while the patches are the new module's.
 */
const SHARED = Symbol.for("neo-pi/copy-table-state");
const shared = sharedState<Shared>(SHARED, () => ({}));
/**
 * The `│` between the selected columns of the row pi asked about last, in columns of its selected
 * text. pi highlights that row next.
 */
let innerBorders: readonly number[] = [];

/** The press pi's selection handler is on, in screen cells; read by the `hasOverlay` layer. */
let pressing: { x: number; y: number } | undefined;

/**
 * Whether `overlay` is one of neo-pi's float windows and the press is outside it. A focusable float
 * is a capturing overlay to pi, but it is no dialog: one can stay open beside the transcript, as a
 * timeline on its edge does.
 */
function isFloatAside(overlay: Component | undefined, { x, y }: { x: number; y: number }): boolean {
	const float = overlay && windowState().floats.find((entry) => entry.win.view === overlay);
	return float !== undefined && !contains(float.handle?.getBounds(), x, y);
}

/**
 * For a table block's `handleMouse`: a left press landed on `line` of `block`. pi dispatches the
 * press to components and then, synchronously, to its selection handler if none took it, which
 * claims the note. The note is dropped after the current task so a press that some component
 * handled can't leak into a later one.
 */
function notePress(block: CopyTable, event: TuiMouseEvent): void {
	const place = block.placeOf(event.y);
	const borders = borderColumns(stripTerminalSequences(block.renderedLine(event.y) ?? ""));
	const column = borders.findIndex((x) => x > event.x) - 1;
	if (!place || column < 0) return;
	const press = { block, line: event.y, x: event.x, row: place.row, column, screenX: event.screenX, screenY: event.screenY };
	shared.press = press;
	queueMicrotask(() => {
		if (shared.press === press) shared.press = undefined;
	});
}

/** `source` from `from` to `to`, with each `<br>` in it as a newline and whitespace around lines trimmed. */
function cellText({ source, breaks }: DrawnCell, from: number, to: number): string {
	let text = "";
	let at = from;
	for (const [start, end] of breaks) {
		if (end <= from || start >= to) continue;
		text += `${source.slice(at, Math.max(at, start))}\n`;
		at = Math.min(to, end);
	}
	text += source.slice(at, to);
	return text
		.split("\n")
		.map((line) => line.trim())
		.join("\n")
		.trim();
}

interface CellSpan {
	row: number;
	/** First and last selected wrapped line, with their selected display columns. */
	from: { line: number; col: number };
	to: { line: number; col: number };
}

/**
 * The whole table cell under `point`, as a selection range, for a double-click or a drag after
 * one. Undefined when the point is not inside a cell of the table the press landed on.
 */
function cellSelection(screen: SelectionInternals, point: Point): Bounds | undefined {
	const target = tableAt(screen, point);
	if (!target) return undefined;
	const { block, top } = target;
	const place = block.placeOf(point.row - top);
	const cell = place && cellAround(screen.getSelectionSourceLine(point), point.col);
	if (!place || !cell) return undefined;
	const lines = block.linesOf(place.row);
	return {
		start: { ...point, row: top + lines.first, col: cell.left + PADDING + 1 },
		end: { ...point, row: top + lines.last, col: cell.right - PADDING, boundary: true },
	};
}

/**
 * Where the table the selection started on sits now. A rewrap above it, or a cell that grew, moves
 * it in the scroll content, so its content row is read from the frame being drawn.
 *
 * Only the selection the press started is this table's, and only while the block is drawn: a caret
 * or a key selection sets pi's anchor itself, and a block that left the transcript answers nothing.
 */
function placement(screen: SelectionInternals): (Placement & { block: CopyTable }) | undefined {
	const { anchored } = shared;
	if (!anchored) return undefined;
	const anchor = screen.selectionAnchor;
	// A rewrap moves the press's anchor; it does not start another selection.
	if (!anchor || !anchored.anchors.includes(rewrappedFrom(anchor) ?? anchor)) {
		shared.anchored = undefined;
		return undefined;
	}
	const tui = screen as unknown as TuiAltScreen;
	// The block that reports these places is the component that drew them.
	const top = contentTopAt(tui, anchored.scrollView, anchored.block as unknown as Component);
	if (top === undefined && contentIsLaidOut(tui, anchored.scrollView)) {
		// The block is gone from a frame that describes the content, so its selection went with it.
		// A frame that can't be read yet keeps the place the press found.
		shared.anchored = undefined;
		return undefined;
	}
	return { block: anchored.block, top: top ?? anchored.top, left: anchored.left };
}

/** The cell a selection's anchor sits in, read once per anchor point: a rewrap hands over a new one. */
const anchorCells = new WeakMap<Point, { left: number; right: number } | null>();

/** The cell around a selection's `anchor`, or undefined when it does not sit in one. */
function cellUnder(screen: SelectionInternals, anchor: Point): { left: number; right: number } | undefined {
	let cell = anchorCells.get(anchor);
	if (cell === undefined) {
		cell = cellAround(screen.getSelectionSourceLine(anchor), anchor.col) ?? null;
		anchorCells.set(anchor, cell);
	}
	return cell ?? undefined;
}

/** The table the current press or selection is on, placed in scroll content. */
function tableAt(screen: SelectionInternals, point: Point): (Placement & { block: CopyTable }) | undefined {
	const { press } = shared;
	if (!point.scrollView) return undefined;
	// pi looks up the word under every press before setting the anchor, so this point is the press
	// point; it ties the block's own coordinates to the scroll content's.
	if (press && !press.place) press.place = { top: point.row - press.line, left: point.col - press.x };
	return press?.place ? { block: press.block, ...press.place } : placement(screen);
}

/** The whole table row under `point`, for a triple-click or a drag after one. */
function rowSelection(screen: SelectionInternals, point: Point): Bounds | undefined {
	const target = tableAt(screen, point);
	if (!target) return undefined;
	const { block, top, left } = target;
	const place = block.placeOf(point.row - top);
	if (!place) return undefined;
	const borders = block.borders();
	const lines = block.linesOf(place.row);
	return {
		start: { ...point, row: top + lines.first, col: left + borders[0] + PADDING + 1 },
		end: { ...point, row: top + lines.last, col: left + borders[borders.length - 1] - PADDING, boundary: true },
	};
}

/** The table row and column under `point`, clamped to the table, placed as the frame draws it. */
function cellAt({ block, top, left }: Placement & { block: CopyTable }, point: Point): { row: number; column: number } {
	const borders = block.borders();
	const x = point.col - left;
	const column = Math.min(Math.max(0, borders.findLastIndex((border) => border < x)), borders.length - 2);
	return { row: block.rowAt(point.row - top), column };
}

/** The selection's rectangle of cells, or undefined while it stays in its first cell. */
function rectangle(screen: SelectionInternals, placed: Placement & { block: CopyTable }): Rectangle | undefined {
	const anchor = screen.selectionAnchor;
	const focus = screen.selectionFocus;
	if (!anchor || !focus || focus.scrollView !== anchor.scrollView) return undefined;
	// pi moves the anchor to the edge of a double- or triple-click's range, so both ends are read
	// from the points rather than from the press.
	const from = cellAt(placed, anchor);
	const to = cellAt(placed, focus);
	if (from.row === to.row && from.column === to.column) return undefined;
	return {
		rows: [Math.min(from.row, to.row), Math.max(from.row, to.row)],
		columns: [Math.min(from.column, to.column), Math.max(from.column, to.column)],
	};
}

/** A rectangle as TSV, one table row per line, each cell from its source text. */
function rectangleText(block: CopyTable, { rows, columns }: Rectangle): string | undefined {
	const lines: string[] = [];
	for (let row = rows[0]; row <= rows[1]; row++) {
		const cells: string[] = [];
		for (let column = columns[0]; column <= columns[1]; column++) {
			const drawn = block.cell(row, column);
			if (!drawn) return undefined;
			cells.push(tsvField(cellText(drawn, 0, drawn.source.length)));
		}
		lines.push(cells.join("\t"));
	}
	return lines.join("\n");
}

/** Source text for a selection that started in a table cell, or undefined to fall back. */
function sourceSelection(screen: SelectionInternals): string | undefined {
	const bounds = screen.getSelectionBounds();
	const anchor = screen.selectionAnchor;
	const { anchored } = shared;
	const placed = placement(screen);
	if (!anchored || !bounds || !anchor?.scrollView || !placed) return undefined;
	const rect = rectangle(screen, placed);
	if (rect) return rectangleText(placed.block, rect);
	const cell = cellAround(screen.getSelectionSourceLine(anchor), anchor.col);
	if (!cell) return undefined;
	const { block, top } = placed;
	const { column } = anchored;
	const first = cell.left + PADDING + 1;

	const spans: CellSpan[] = [];
	for (let row = bounds.start.row; row <= bounds.end.row; row++) {
		// Past the table's edge the on-screen text is all there is.
		if (row < top || row - top >= block.lineCount()) return undefined;
		const place = block.placeOf(row - top);
		if (!place) continue;
		const line = screen.getSelectionSourceLine({ row, col: 0, scrollView: anchor.scrollView });
		const { start, end } = screen.getSelectionColumns(line, row, bounds);
		if (end <= start) continue;
		const from = { line: place.line, col: start - first };
		const to = { line: place.line, col: end - first };
		const last = spans.at(-1);
		if (last?.row === place.row) last.to = to;
		else spans.push({ row: place.row, from, to });
	}

	const parts: string[] = [];
	for (const span of spans) {
		const drawn = block.cell(span.row, column);
		const starts = drawn && lineStarts(drawn.source, drawn.lines);
		if (!drawn || !starts) return undefined;
		const from = starts[span.from.line] + charAt(drawn.lines[span.from.line], span.from.col);
		const to = starts[span.to.line] + charAt(drawn.lines[span.to.line], span.to.col);
		parts.push(cellText(drawn, from, to));
	}
	const text = parts.join("\n");
	return text.length > 0 ? text : undefined;
}

export function installTableSelection(): () => void {
	setTablePress(notePress);
	// A copy of this module from before a `/reload` may have kept another shape here.
	shared.anchored = undefined;

	// pi anchors a press in screen rows while any overlay shows, non-capturing ones included (the
	// subagent card, hover overlays). Such a selection has no scroll view, so tables ignore it, and
	// it stays on its screen rows while streamed output scrolls the transcript under it. During the
	// press only capturing overlays count, and a float only where it is drawn; a modal overlay still
	// keeps selection on the screen.
	const disposers = [
		patch(tuiHasOverlay, {
			owner: OWNER,
			around(next) {
				const press = pressing;
				if (!press) return next();
				return this.overlayStack.some(
					(entry) => !entry.options?.nonCapturing && this.isOverlayVisible(entry) && !isFloatAside(entry.component, press),
				);
			},
		}),
	];

	const t = selectionTargets;
	// Private API: a pi-tui update that renames any of these leaves selection to pi, because the
	// layers read each other: the copy and the columns take the bounds this file widens.
	if ((Object.values(t) as Target<any, any, any>[]).every((target) => original(target))) {
		const layer = <Args extends unknown[], R>(
			target: Target<PiSelection, Args, R>,
			around: (this: SelectionInternals, next: (...args: Args) => R, ...args: Args) => R,
		) => patch(target, { owner: OWNER, around: around as (this: PiSelection, next: (...args: Args) => R, ...args: Args) => R });

		// pi's double-click selects the word, and a drag after it extends word by word. In a table the
		// "word" is the whole cell. pi also uses the word to count clicks, which still works: a second
		// click on the same cell yields the same range.
		disposers.push(
			layer(t.getWordSelection, function (next, point) {
				return cellSelection(this, point) ?? next(point);
			}),
		);

		// pi's click interval is a module constant, so a click on a table cell that comes after it but
		// within ours is made to look recent; pi still checks that it hit the same word (or cell).
		// Everywhere else pi's own interval stands.
		disposers.push(
			layer(t.getClickCount, function (next, point, word) {
				const previous = shared.press ? this.lastClick : undefined;
				if (previous) {
					const elapsed = Date.now() - previous.timestamp;
					if (elapsed > PI_MULTI_CLICK_MS && elapsed <= MULTI_CLICK_MS) previous.timestamp = Date.now();
				}
				return next(point, word);
			}),
		);

		// pi's triple-click selects the line; in a table it selects the table row.
		disposers.push(
			layer(t.getLineSelection, function (next, point) {
				return rowSelection(this, point) ?? next(point);
			}),
		);

		// A rectangle spans whole table rows, whatever lines the anchor and focus are on.
		disposers.push(
			layer(t.getSelectionBounds, function (next) {
				const bounds = next();
				const placed = placement(this);
				const rect = placed && bounds && rectangle(this, placed);
				if (!bounds || !rect || !placed) return bounds;
				const { block, top } = placed;
				return {
					start: { ...bounds.start, row: top + block.linesOf(rect.rows[0]).first, col: 0 },
					end: { ...bounds.end, row: top + block.linesOf(rect.rows[1]).last, col: 0, boundary: true },
				};
			}),
		);

		disposers.push(
			layer(t.handleSelectionMouseEvent, function (next, event) {
				const isPress = !event.release && (event.button & 32) === 0 && (event.button & 3) === 0;
				// A new press starts a new selection; the last one's table must not answer its word lookup.
				if (isPress) shared.anchored = undefined;
				pressing = isPress ? event : undefined;
				try {
					next(event);
				} finally {
					pressing = undefined;
				}
				if (!isPress) return;
				const anchor = this.selectionAnchor;
				const range = this.selectionInitialRange;
				const { press } = shared;
				shared.anchored =
					press?.place && anchor?.scrollView && press.screenX === event.x && press.screenY === event.y
						? { block: press.block, ...press.place, row: press.row, column: press.column, scrollView: anchor.scrollView, anchors: range ? [range.start, range.end] : [anchor] }
						: undefined;
			}),
		);

		disposers.push(
			layer(t.getActiveSelectionText, function (next) {
				return sourceSelection(this) ?? next();
			}),
		);

		disposers.push(
			layer(t.getSelectionColumns, function (next, line, row, selection, minColumn = 0, maxColumn = visibleWidth(line)) {
				innerBorders = [];
				const anchor = this.selectionAnchor;
				const bounds = this.getSelectionBounds();
				const placed = placement(this);
				const rect = placed && bounds && rectangle(this, placed);
				if (placed && bounds && rect) {
					// From the first column's left border to the last column's right border. The highlight
					// leaves out the borders between them, as it does the lines between the rows.
					const borders = placed.block.borders();
					const shift = selection.start.col - bounds.start.col + placed.left;
					const start = Math.max(minColumn, shift + borders[rect.columns[0]] + 1);
					innerBorders = borders.slice(rect.columns[0] + 1, rect.columns[1] + 1).map((border) => shift + border - start);
					return { start, end: Math.min(maxColumn, shift + borders[rect.columns[1] + 1]) };
				}
				const cell = anchor && bounds ? cellUnder(this, anchor) : undefined;
				if (!cell || !bounds) return next(line, row, selection, minColumn, maxColumn);

				const offset = selection.start.col - bounds.start.col;
				const left = cell.left + offset;
				const right = cell.right + offset;
				if (!isBorderAt(line, left) || !isBorderAt(line, right)) return { start: 0, end: 0 };

				const first = left + PADDING + 1;
				const end = right - PADDING;
				// A point left or right of the content snaps to that edge as a boundary, so a focus
				// beside the cell selects up to its edge and nothing past it.
				const clamp = (point: Point): Point =>
					point.col < first ? { ...point, col: first, boundary: true }
					: point.col >= end ? { ...point, col: end, boundary: true }
					: point;
				return next(
					line,
					row,
					{ start: clamp(selection.start), end: clamp(selection.end) },
					Math.max(minColumn, first),
					Math.min(maxColumn, end),
				);
			}),
		);
	}

	disposers.push(
		patch(tuiSelectionHighlight, {
			owner: OWNER,
			around(next, text) {
				const borders = innerBorders.filter((border) => isBorderAt(text, border));
				innerBorders = [];
				if (borders.length === 0) return next(text);
				let out = "";
				let from = 0;
				for (const border of borders) {
					out += next(sliceByColumn(text, from, border - from, true)) + sliceByColumn(text, border, 1, true);
					from = border + 1;
				}
				return out + next(sliceByColumn(text, from, Math.max(0, visibleWidth(text) - from), true));
			},
		}),
	);

	return () => {
		for (const dispose of disposers) dispose?.();
		// Another install may own the hook by now: only this one's is cleared.
		if (tablePress() === notePress) setTablePress(undefined);
	};
}
