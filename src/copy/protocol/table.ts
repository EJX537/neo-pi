/**
 * The parts of a table block that are shared between the component that draws it and the
 * selection that copies it: its geometry, the cell text it exposes, and the press it reports so a
 * drag can start inside a cell. The selection pipeline is installed and replaced with the copy
 * layer, so a block reports the press through a hook on globalThis rather than by importing it.
 */

import { sliceByColumn, stripTerminalSequences, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { graphemes } from "./rows.ts";

/** Where a rendered line sits in the table: its row (0 is the header) and line within that row. */
export interface LinePlace {
	row: number;
	line: number;
}

/** One cell as drawn: its text as pi renders it before wrapping, and its wrapped lines. */
export interface DrawnCell {
	source: string;
	lines: string[];
	/** Ranges of `source` that are `<br>` tags; pi draws them as text, a copy turns them into newlines. */
	breaks: [start: number, end: number][];
}

/** A table block, as the selection reads it. */
export interface CopyTable {
	/** Table row and line within it for a rendered line; undefined for borders and padding. */
	placeOf(line: number): LinePlace | undefined;
	/** First and last rendered line of table row `row`. */
	linesOf(row: number): { first: number; last: number };
	/** Display columns of the table's `│` borders, from its header line. */
	borders(): number[];
	/** Table row at `line`, or the row above it on a separator; clamped to the table's rows. */
	rowAt(line: number): number;
	lineCount(): number;
	renderedLine(line: number): string | undefined;
	/** The cell at `row` and `column` as last drawn, or undefined if it isn't there. */
	cell(row: number, column: number): DrawnCell | undefined;
}

export const BORDER = "│";
/** pi's Markdown pads each table cell with one space a side. */
export const PADDING = 1;

/** Display columns of every `│` on a plain line. */
export function borderColumns(text: string): number[] {
	const columns: number[] = [];
	for (const grapheme of graphemes(text)) if (grapheme.text === BORDER) columns.push(grapheme.col);
	return columns;
}

/** TSV has no quoting; spreadsheets paste a tab or newline inside a field as a new cell. */
export function tsvField(text: string): string {
	return text.replace(/[\t\n]/g, " ");
}

/** Border columns either side of `col` on `line`, or undefined when `col` is not inside a cell. */
export function cellAround(line: string, col: number): { left: number; right: number } | undefined {
	const borders = borderColumns(stripTerminalSequences(line));
	const right = borders.findIndex((x) => x > col);
	return right > 0 && borders[right - 1] < col ? { left: borders[right - 1], right: borders[right] } : undefined;
}

/** Whether `col` of `line` is a cell border. */
export function isBorderAt(line: string, col: number): boolean {
	return stripTerminalSequences(sliceByColumn(line, col, 1, true)) === BORDER;
}

/** Called when a left press lands in a table cell, in case it starts a selection. */
export type TablePress = (table: CopyTable, event: TuiMouseEvent) => void;

const PRESS = Symbol.for("pi-copy/table-press");

/** The live module's press hook, for a block's `handleMouse`; on globalThis so blocks outlive a reload. */
export function tablePress(): TablePress | undefined {
	return (globalThis as typeof globalThis & { [PRESS]?: TablePress })[PRESS];
}

export function setTablePress(press: TablePress | undefined): void {
	const host = globalThis as typeof globalThis & { [PRESS]?: TablePress };
	if (press) host[PRESS] = press;
	else delete host[PRESS];
}
