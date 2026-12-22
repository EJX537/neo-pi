/**
 * Copying and highlighting a fullscreen selection from source text instead of screen rows. pi
 * copies the rows it drew, so soft wraps become newlines and chrome such as gutters comes along.
 * This is the one pipeline behind pi's mouse drag, the highlight that shows it, and neo-pi's `y`:
 * a copy maps each selected content row to the innermost component that drew it, and that
 * component answers through `neo-pi/copy`'s protocol. Rows no component answers for copy as drawn.
 *
 * The walk starts at the scroll view's document and goes down through each `Container`'s record of
 * its last render (`childLines`), and stops where a row no longer matches its parent's or a
 * component keeps no record. A wrapper that draws a frame of its own (a rail, padding) declares
 * the child each row came from instead, and the walk keeps going inside it. Consecutive rows of
 * one component go to it together; pieces join with newlines, in row order.
 *
 * The row sources of pi's own components (its `Markdown`, its user message) cannot be declared on
 * a class pi defines: `installCopy` puts a method under the protocol's symbol on each prototype,
 * and the walk reads an inherited method as the component's own.
 */

import { type Component, MouseRegion, sliceByColumn, stripTerminalSequences, type TuiAltScreen, visibleWidth } from "@earendil-works/pi-tui";
import {
	charAt,
	COPY_SELECTION,
	type ColumnsSourced,
	type ContentColumns,
	type CopyMode,
	copyRows,
	insideMargin,
	type LaidRow,
	layRows,
	type OffsetSourced,
	type RowOffset,
	type RowPlaces,
	type RowsSourced,
	SELECTION_COLUMNS,
	SELECTION_OFFSET,
	SELECTION_ROWS,
	type SelectedLine,
	type SelectionSourced,
	sameLine,
	type Unit,
	undecorated,
} from "./protocol/index.ts";
import { childLinesOf, childOutput, childParts } from "../patch/children.ts";
import { patch } from "../patch/patch.ts";
import {
	selectionTargets,
	tuiRender,
	tuiSelectionPaint,
	type LayoutBoxInternals,
	type SelectionBounds,
	type SelectionInternals,
	type SelectionPoint,
} from "../patch/targets.ts";
import { linesWithin, spanWithin } from "../host/locate.ts";
import { settings } from "./settings.ts";

type Screen = SelectionInternals & { getPrimaryScrollView?: () => object | undefined };

const OWNER = "neo-pi.copy";
/** Inside the table layer, which handles rectangles and in-cell drags itself. */
const ORDER = -10;

/** The row places a component declares for its own output; undefined when it keeps none. */
function placesOf(component: Component, rendered: readonly string[]): RowPlaces | undefined {
	const own = (component as unknown as Partial<RowsSourced>)[SELECTION_ROWS];
	return typeof own === "function" ? own.call(component, rendered) : undefined;
}

/** Laid rows by a component's rendered output: one layout serves the copy, the columns and the caret. */
const laid = new WeakMap<readonly string[], (LaidRow | undefined)[] | undefined>();

/**
 * The component's rows placed in their logical lines, or undefined when it keeps no layout. A row
 * left undefined is chrome and holds no text.
 */
export function laidRows(component: Component, rendered: readonly string[]): (LaidRow | undefined)[] | undefined {
	if (laid.has(rendered)) return laid.get(rendered);
	const places = placesOf(component, rendered);
	const rows = places && layRows(rendered, places);
	laid.set(rendered, rows);
	return rows;
}

/** Source text for the selected lines of `component`, or undefined when it declares none. */
function sourceText(component: Component, lines: readonly SelectedLine[], rendered: readonly string[], mode: CopyMode): string | undefined {
	const own = (component as unknown as Partial<SelectionSourced>)[COPY_SELECTION];
	if (typeof own === "function") return own.call(component, lines, rendered, mode);
	const rows = laidRows(component, rendered);
	return rows && copyRows(rows, lines, mode);
}

/**
 * Content columns of a component's line: the method it declares (own or inherited), else its
 * `paddingX` (pi's `Markdown`, `Text` and `Box`), else where its rows were placed: a container that
 * redraws its child behind chrome of its own (a boxed user message) holds content from where the
 * text was found.
 *
 * An answer is always in the component's own columns; the walk shifts it by the columns the
 * wrappers above the component added.
 */
function columnsAt(declaration: Declaration, component: Component, line: number, rendered: readonly string[]): ContentColumns | undefined {
	const declared = declaration.columns?.call(component, line, rendered);
	if (declared) return declared;
	const row = rendered[line] ?? "";
	const padding = declaration.paddingX;
	if (typeof padding === "number") {
		// A component pads a blank row of its own to its full width, so that row holds no content.
		if (stripTerminalSequences(row).trim() === "") return { first: padding, end: padding };
		return insideMargin(padding, row);
	}
	const places = declaration.places;
	if (!places) return undefined;
	const width = visibleWidth(row);
	const place = places[line];
	// A row the component laid out but left without a place is chrome: a bar, a border, a spacer.
	if (!place) return { first: width, end: width };
	return { first: place.col, end: Math.max(place.col, width) };
}

interface Located {
	/** The innermost component that declares a source, when one did. */
	found?: Rung;
	/** The innermost component the walk reached, and the row as it drew it. */
	stop: Rung;
	/** Content columns of the row, in the columns the content rows are drawn in. */
	columns?: ContentColumns;
}

/** A component on the way down to a row, and where in its own output the walk meets it. */
interface Rung {
	component: Component;
	rendered: readonly string[];
	/** The row of this component's own output at the content row `at`. */
	line: number;
	/** That content row. */
	at: number;
	/** Columns the wrappers above added in front of this component's rows. */
	left: number;
	/** The wrapper above drew these rows as frame, so nothing below them holds content. */
	frame?: true;
}

type ColumnsMethod = (this: Component, line: number, rendered: readonly string[]) => ContentColumns | undefined;

type OffsetMethod = (this: Component, line: number, rendered: readonly string[]) => RowOffset | undefined;

/**
 * What a component declares about its rows, read once for a copy. Reading it per row costs a walk
 * of the prototype chain and, for a component that keeps row places, its whole layout.
 */
interface Declaration {
	/** It answers for these rows: a selection source, or the row places it found for the frame. */
	source: boolean;
	/** Where its rows sit in its text, when it keeps row places. */
	places: RowPlaces | undefined;
	/** The content columns it declares. */
	columns?: ColumnsMethod;
	/** Its `paddingX`, when it declares one. */
	paddingX?: unknown;
	/** The row offset it declares. */
	offset?: OffsetMethod;
}

/** One copy's walk down the transcript: what each component declared, and where its rows land. */
interface Walk {
	/** The content row the results start at. */
	base: number;
	/** What the components met so far declared, so each is read once per copy. */
	declared: Map<Component, Declaration>;
	/** Takes the components that drew rows the walk goes no further into. */
	reach(chain: readonly Rung[], from: number, to: number): void;
}

/** What `component` declares about its rows, once per copy. */
function declare(walk: Walk, rung: Rung): Declaration {
	const known = walk.declared.get(rung.component);
	if (known) return known;
	const component = rung.component;
	const selection = (component as unknown as Partial<SelectionSourced>)[COPY_SELECTION];
	const columns = (component as unknown as Partial<ColumnsSourced>)[SELECTION_COLUMNS];
	const offset = (component as unknown as Partial<OffsetSourced>)[SELECTION_OFFSET];
	const places = placesOf(component, rung.rendered);
	const declaration: Declaration = {
		source: typeof selection === "function" || places !== undefined,
		places,
		columns: typeof columns === "function" ? columns : undefined,
		paddingX: (component as { paddingX?: unknown }).paddingX,
		offset: typeof offset === "function" ? offset : undefined,
	};
	walk.declared.set(component, declaration);
	return declaration;
}

/** The row of `rung`'s own output that content row `row` is drawn on. */
function lineAt(rung: Rung, row: number): number {
	return rung.line + (row - rung.at);
}

/** The rows a wrapper's record holds for `child`: what it drew in the child's own columns. */
function childRows(wrapper: Component, child: Component): readonly string[] | undefined {
	const record = childLinesOf(wrapper);
	const index = record ? record.children.indexOf(child) : -1;
	return record === undefined || index < 0 ? undefined : childParts(record)[index];
}

/** Where the rows of a component go: down into `child`, or no further than the component itself. */
interface Piece {
	from: number;
	to: number;
	child?: Rung;
}

/** The rows `from..to` of `rung` split by where each one goes, as runs of consecutive rows. */
function piecesOf(walk: Walk, rung: Rung, from: number, to: number): Piece[] {
	// A MouseRegion draws its child's lines as they are.
	if (rung.component instanceof MouseRegion) {
		const child = (rung.component as unknown as { child: Component }).child;
		return [{ from, to, child: { component: child, rendered: rung.rendered, line: rung.line, at: rung.at, left: rung.left } }];
	}
	const declaration = declare(walk, rung);
	if (declaration.offset) return offsetPieces(rung, declaration.offset, from, to);
	return containerPieces(rung, from, to);
}

/**
 * The rows of a wrapper that declares their offset: the child that drew each, and the row inside it.
 * A row the wrapper drew itself is frame, and nothing below it holds content.
 */
function offsetPieces(rung: Rung, offset: OffsetMethod, from: number, to: number): Piece[] {
	const pieces: Piece[] = [];
	let drawnFor: Component | undefined;
	let drawn: readonly string[] | undefined;
	let piece: Piece | undefined;
	for (let at = from; at <= to; at++) {
		const line = lineAt(rung, at);
		const declared = offset.call(rung.component, line, rung.rendered);
		if (!declared) {
			pieces.push({ from: at, to: at, child: { ...rung, line, at, frame: true } });
			piece = undefined;
			continue;
		}
		if (drawnFor !== declared.child) {
			drawnFor = declared.child;
			drawn = childRows(rung.component, declared.child);
		}
		if (!drawn || declared.row < 0 || declared.row >= drawn.length) {
			pieces.push({ from: at, to: at });
			piece = undefined;
			continue;
		}
		// One run per child, as long as its rows follow one another.
		if (piece?.child && piece.child.component === declared.child && piece.child.left === rung.left + declared.left && lineAt(piece.child, at) === declared.row) {
			piece.to = at;
			continue;
		}
		piece = {
			from: at,
			to: at,
			child: { component: declared.child, rendered: undecorated(drawn), line: declared.row, at, left: rung.left + declared.left },
		};
		pieces.push(piece);
	}
	return pieces;
}

/**
 * The rows of a container split by the child that drew each. A container that decorates its
 * children's lines (padding, a frame) can't be walked into: its rows end the walk.
 */
function containerPieces(rung: Rung, from: number, to: number): Piece[] {
	const record = childLinesOf(rung.component);
	if (!record) return [{ from, to }];
	const lines = childOutput(record);
	if (lines.length !== rung.rendered.length) return [{ from, to }];
	const parts = childParts(record);
	// A container draws its children's rows as they are: array identity says so for every row at
	// once, and only a row that is another line has its escape sequences compared.
	const unchanged = lines === rung.rendered;
	const pieces: Piece[] = [];
	let index = 0;
	let top = 0;
	let piece: Piece | undefined;
	let child = -1;
	for (let at = from; at <= to; at++) {
		const line = lineAt(rung, at);
		if (!unchanged && !sameLine(rung.rendered[line] ?? "", lines[line] ?? "")) {
			pieces.push({ from: at, to: at });
			piece = undefined;
			continue;
		}
		while (index < parts.length && line >= top + parts[index].length) {
			top += parts[index].length;
			index += 1;
		}
		const drawn = parts[index];
		if (!drawn || !record.children[index]) {
			pieces.push({ from: at, to: at });
			piece = undefined;
			continue;
		}
		if (piece && child === index) piece.to = at;
		else {
			piece = {
				from: at,
				to: at,
				child: { component: record.children[index], rendered: undecorated(drawn), line: line - top, at, left: rung.left },
			};
			pieces.push(piece);
			child = index;
		}
	}
	return pieces;
}

/** Walks `first..last` of the content down to where each row stops, reporting each run it leaves. */
function walkRows(walk: Walk, root: Rung, first: number, last: number): void {
	const chain: Rung[] = [];
	const into = (rung: Rung, from: number, to: number): void => {
		chain.push(rung);
		// A row the wrapper drew itself holds no content, and nothing below it can be walked.
		if (rung.frame) walk.reach(chain, from, to);
		else {
			for (const piece of piecesOf(walk, rung, from, to)) {
				if (piece.child) into(piece.child, piece.from, piece.to);
				else walk.reach(chain, piece.from, piece.to);
			}
		}
		chain.pop();
	};
	if (last >= first) into(root, first, last);
}

/** Fills in the rows of a range where the walk goes no deeper than the last component of `chain`. */
function resolveRows(walk: Walk, out: Located[], chain: readonly Rung[], from: number, to: number): void {
	const declarations = chain.map((rung) => declare(walk, rung));
	const deepest = chain[chain.length - 1];
	for (let row = from; row <= to; row++) {
		let found: Rung | undefined;
		let columns: ContentColumns | undefined;
		// From the innermost component out: the deepest answer is the one the row is drawn with.
		for (let at = chain.length - 1; at >= 0; at--) {
			const rung = chain[at];
			const line = lineAt(rung, row);
			if (!found && declarations[at].source) found = { ...rung, line, at: row };
			if (columns) continue;
			const own = columnsAt(declarations[at], rung.component, line, rung.rendered);
			if (own) columns = { first: own.first + rung.left, end: own.end + rung.left };
			// A row the wrapper drew itself is frame: it holds no content unless its own answer says where.
			else if (rung.frame) columns = { first: rung.left, end: rung.left };
		}
		const located: Located = { stop: { ...deepest, line: lineAt(deepest, row), at: row } };
		if (found) located.found = found;
		if (columns) located.columns = columns;
		out[row - walk.base] = located;
	}
}

/**
 * Rows located in a content array: pi asks for the columns of every selected row of every frame it
 * paints, and a copy asks again for the same rows, so each row is walked once per frame's content.
 * A rewrap hands over a new array, and the old walks go with it.
 *
 * The walks also go with each frame: pi keeps a content array when a block below it was replaced by
 * one that draws the same rows, and a walk from before would name the block it replaced.
 */
const locatedRows = new WeakMap<readonly string[], { frame: number; rows: Map<number, Located> }>();
/** Counts the frames pi paints, so the walks of one frame are not read in the next. */
let frames = 0;

/** The rows located in `content` so far; empty for a content array this frame has not walked. */
function locatedIn(content: Content): Map<number, Located> {
	let located = locatedRows.get(content.lines);
	if (located?.frame !== frames) {
		located = { frame: frames, rows: new Map() };
		locatedRows.set(content.lines, located);
	}
	return located.rows;
}

/**
 * The components that drew rows `first..last` of one walk from the root: for each row the innermost
 * component that drew it, the innermost one that declares a source, and its content columns. Rows
 * that go no deeper than a wrapper are resolved there, so a container costs one pass over its
 * children instead of one pass per row.
 */
function walkRange(content: Content, first: number, last: number): Located[] {
	if (last < first) return [];
	const out: Located[] = new Array(last - first + 1);
	const walk: Walk = { base: first, declared: new Map(), reach: (chain, from, to) => resolveRows(walk, out, chain, from, to) };
	walkRows(walk, { component: content.document, rendered: undecorated(content.lines), line: first, at: first, left: 0 }, first, last);
	return out;
}

/**
 * The components that drew rows `first..last` of the content, walking only the rows whose layout
 * this frame has not read yet. Rows are laid out once per content array, so a copy and the
 * highlight of its selection share one walk per row.
 */
function locateRange(content: Content, first: number, last: number): Located[] {
	if (last < first) return [];
	const known = locatedIn(content);
	const out: Located[] = new Array(last - first + 1);
	let row = first;
	while (row <= last) {
		const hit = known.get(row);
		if (hit) {
			out[row - first] = hit;
			row++;
			continue;
		}
		// The run of rows this frame has not located, walked together.
		let end = row;
		while (end < last && !known.has(end + 1)) end++;
		const walked = walkRange(content, row, end);
		for (let at = row; at <= end; at++) {
			known.set(at, walked[at - row]);
			out[at - first] = walked[at - row];
		}
		row = end + 1;
	}
	return out;
}

/** The innermost component that drew content row `row`, and the content columns of the row. */
function locateAt(content: Content, row: number): Located {
	return locateRange(content, row, row)[0];
}

/** The components that drew content row `row`, from the content down to the innermost. */
function chainAt(content: Content, row: number): Rung[] {
	let chain: Rung[] = [];
	const walk: Walk = {
		base: row,
		declared: new Map(),
		reach: (found) => {
			chain = [...found];
		},
	};
	walkRows(walk, { component: content.document, rendered: undecorated(content.lines), line: row, at: row, left: 0 }, row, row);
	return chain;
}

/** The box a frame's layout draws `scrollView` in, found once per frame: a frame's layout is one tree. */
const scrollBoxes = new WeakMap<object, Map<object, LayoutBoxInternals | undefined>>();

function findScrollBox(root: LayoutBoxInternals, scrollView: object): LayoutBoxInternals | undefined {
	let found = scrollBoxes.get(root);
	if (!found) {
		found = new Map();
		scrollBoxes.set(root, found);
	}
	if (found.has(scrollView)) return found.get(scrollView);
	const box = searchBoxes(root, scrollView);
	found.set(scrollView, box);
	return box;
}

function searchBoxes(box: LayoutBoxInternals, scrollView: object): LayoutBoxInternals | undefined {
	if (box.scrollView === scrollView) return box;
	for (const child of box.children) {
		const found = searchBoxes(child, scrollView);
		if (found) return found;
	}
	return undefined;
}

interface Content {
	lines: readonly string[];
	document: Component;
	/** The width the rows were laid out at; undefined for a layout built without one. */
	width: number | undefined;
}

/**
 * The layout of the frame being painted, while pi paints a selection onto it. `doRender` hands
 * `applySelection` the layout it just built and assigns `currentLayout` only once the frame is
 * done, so `currentLayout` during that call still describes the frame before: its content rows and
 * the components' last renders disagree, and a walk from it stops at the document.
 */
let painted: { root: LayoutBoxInternals } | undefined;

/** The layout the frame being drawn comes from: the one being painted, else the last one pi kept. */
function layoutOf(screen: SelectionInternals): { root: LayoutBoxInternals } | undefined {
	return painted ?? screen.currentLayout;
}

/** The rendered content rows of `scrollView`, the component that drew them, and their width. */
function contentOf(screen: SelectionInternals, scrollView: object | undefined): Content | undefined {
	const layout = layoutOf(screen);
	const box = scrollView && layout && findScrollBox(layout.root, scrollView);
	const lines = box?.scrollContentLines;
	const child = box?.children[0];
	return lines && child?.component ? { lines, document: child.component, width: child.rect?.width } : undefined;
}

/** The transcript's content in the frame being laid out; undefined when there is none to read. */
function primaryContent(tui: TuiAltScreen): Content | undefined {
	const screen = tui as unknown as Screen;
	return contentOf(screen, screen.getPrimaryScrollView?.());
}

/** The content columns of content row `row`, from the innermost component that drew it and knows them. */
function columnsIn(content: Content, row: number): ContentColumns | undefined {
	if (row < 0 || row >= content.lines.length) return undefined;
	return locateAt(content, row).columns;
}

/** The content columns of a content row, for the caret. */
export function contentColumnsAt(tui: TuiAltScreen, row: number): ContentColumns | undefined {
	const content = primaryContent(tui);
	return content && columnsIn(content, row);
}

/**
 * The content rows of one logical line: `row` and the rows its line wraps onto. Just `row` when
 * its component keeps no layout, so a motion stops on the row pi drew.
 */
export function logicalSpan(tui: TuiAltScreen, row: number): { first: number; last: number } {
	const content = primaryContent(tui);
	const found = content && locateAt(content, row).found;
	if (!found) return { first: row, last: row };
	const rows = laidRows(found.component, found.rendered);
	const unit = rows?.[found.line]?.unit;
	if (!rows || !unit) return { first: row, last: row };
	let first = found.line;
	let last = first;
	while (first > 0 && rows[first - 1]?.unit === unit) first--;
	while (last < rows.length - 1 && rows[last + 1]?.unit === unit) last++;
	// The component's rows are the content rows it drew, shifted.
	const offset = row - found.line;
	return { first: first + offset, last: last + offset };
}

/** A place in a component's source text: the component, the ordinal of its logical line, and the character offset in it. */
export interface TextPlace {
	component: Component;
	unit: number;
	offset: number;
}

/**
 * A place kept in the rows a component drew, for one that lays out no logical line there: a table
 * block keeps cell rows and not text, so a point inside it moves with the rows the block draws.
 */
export interface RowPlace {
	component: Component;
	line: number;
	col: number;
}

/** Where a point sits in the component that drew it, so a rewrap can move it with that component. */
export type Place = TextPlace | RowPlace;

/** Rows of one logical line, in the order the component drew them. */
interface UnitRun {
	unit: Unit;
	rows: { at: number; row: LaidRow }[];
}

/** The logical lines a component's laid-out rows hold, in order. Chrome rows belong to none. */
function unitRuns(rows: readonly (LaidRow | undefined)[]): UnitRun[] {
	const runs: UnitRun[] = [];
	for (let at = 0; at < rows.length; at++) {
		const row = rows[at];
		if (!row) continue;
		const last = runs.at(-1);
		if (last?.unit === row.unit) last.rows.push({ at, row });
		else runs.push({ unit: row.unit, rows: [{ at, row }] });
	}
	return runs;
}

/**
 * Where content row `row`, display column `col` sits in the component that drew it: in its text when
 * it lays that row out as a logical line, else in the row itself, which moves with the component.
 * The column comes in the columns the content rows are drawn in; a wrapper's frame shifts it back
 * to the component's own.
 */
function placeIn(content: Content, row: number, col: number): Place | undefined {
	const { found } = locateAt(content, row);
	if (!found) return undefined;
	const local = col - found.left;
	const rows = laidRows(found.component, found.rendered);
	const place = rows?.[found.line];
	const unit = place && rows ? unitRuns(rows).findIndex((run) => run.rows.some(({ at }) => at === found.line)) : -1;
	if (!place || !rows || unit < 0) return { component: found.component, line: found.line, col };
	return { component: found.component, unit, offset: place.start + charAt(place.text, Math.max(0, local - place.col)) };
}

/** Columns the wrappers above `component` add in front of its rows, as content row `row` is drawn. */
function leftAt(content: Content, row: number, component: Component): number {
	return chainAt(content, row).find((rung) => rung.component === component)?.left ?? 0;
}

/** The rows a component drew in the frame being laid out, and the content row of its first one. */
function drawnIn(content: Content, component: Component): { top: number; lines: readonly string[] } | undefined {
	if (component === content.document) return { top: 0, lines: content.lines };
	const span = spanWithin(content.document, component, 0);
	const lines = linesWithin(content.document, component);
	return span && lines && lines.length === span.height ? { top: span.top, lines: undecorated(lines) } : undefined;
}

/**
 * The rows a component drew, and the content row of its first one, from the walk down to `near`: a
 * content row this component drew, which is where a place in it was last taken. The walk visits the
 * rows of the components above it and no others, so a place late in a long transcript costs its own
 * rows instead of a search of the whole document. Undefined when another component drew that row.
 */
function drawnAt(content: Content, component: Component, near: number): { top: number; lines: readonly string[] } | undefined {
	if (near < 0 || near >= content.lines.length) return undefined;
	const rung = chainAt(content, near).find((at) => at.component === component);
	// The component's own first row sits at the content row its rung reports for its own row 0.
	return rung && { top: rung.at - rung.line, lines: rung.rendered };
}

/**
 * The content row and display column of `place` in the frame being laid out. A component that shrank
 * keeps the selection inside the rows it still draws: the logical line, the row and the offset are
 * clamped to what is there. `near` is a content row `place` is drawn at now, when the caller knows
 * one: the rows are then read from the walk to it, else from a search of the document's components.
 */
function placeOut(content: Content, place: Place, near?: number): { row: number; col: number } | undefined {
	const drawn = (near === undefined ? undefined : drawnAt(content, place.component, near)) ?? drawnIn(content, place.component);
	if (!drawn) return undefined;
	if (!("unit" in place)) return { row: drawn.top + Math.min(place.line, drawn.lines.length - 1), col: place.col };
	const rows = laidRows(place.component, drawn.lines);
	const runs = rows && unitRuns(rows);
	if (!runs || runs.length === 0) return { row: drawn.top, col: 0 };
	const run = runs[Math.min(place.unit, runs.length - 1)]!;
	let pick = run.rows[0]!;
	for (const candidate of run.rows) if (candidate.row.start <= place.offset) pick = candidate;
	const { at, row } = pick;
	const offset = Math.max(row.start, Math.min(place.offset, row.start + row.text.length));
	const top = drawn.top + at;
	// The component's rows start where its wrappers' frames put them.
	return { row: top, col: leftAt(content, top, place.component) + row.col + visibleWidth(row.unit.text.slice(row.start, offset)) };
}

/** The place of content row `row`, display column `col` in the transcript's source text. */
export function textPlaceAt(tui: TuiAltScreen, row: number, col: number): Place | undefined {
	const content = primaryContent(tui);
	return content ? placeIn(content, row, col) : undefined;
}

/**
 * The content row and display column of `place` in the transcript as it is drawn now. `near` is a
 * content row the place is drawn at, when the caller knows one, which spares the search for the
 * component that holds it.
 */
export function contentPlaceAt(tui: TuiAltScreen, place: Place, near?: number): { row: number; col: number } | undefined {
	const content = primaryContent(tui);
	return content ? placeOut(content, place, near) : undefined;
}

/** The content row where `component` starts in `scrollView`'s content, from the frame being laid out. */
export function contentTopAt(tui: TuiAltScreen, scrollView: object, component: Component): number | undefined {
	const screen = tui as unknown as Screen;
	const content = contentOf(screen, scrollView);
	return content && drawnIn(content, component)?.top;
}

/**
 * Whether the frame being laid out describes `scrollView`'s content, so a row read from it is the
 * row this frame draws: a component that `contentTopAt` cannot find is absent, not unreadable.
 */
export function contentIsLaidOut(tui: TuiAltScreen, scrollView: object): boolean {
	const screen = tui as unknown as Screen;
	return contentOf(screen, scrollView) !== undefined;
}

/**
 * Whether the frame pi holds was laid out at the size the transcript draws at now. False between a
 * terminal resize and the frame that repaints it, when the components have re-rendered at the new
 * width and the layout still describes the old one.
 */
export function contentIsCurrent(tui: TuiAltScreen): boolean {
	const content = primaryContent(tui);
	if (!content) return false;
	const drawn = childLinesOf(content.document)?.width;
	return drawn === undefined || content.width === undefined || drawn === content.width;
}

interface Places {
	anchor?: Place;
	focus?: Place;
}

/** Both ends of pi's selection as places in their text, or undefined when the content is unreadable. */
function selectionPlaces(screen: Screen, scrollView: object): Places | undefined {
	const content = contentOf(screen, scrollView);
	const { selectionAnchor: anchor, selectionFocus: focus } = screen;
	if (!content || !anchor || !focus) return undefined;
	return { anchor: placeIn(content, anchor.row, anchor.col), focus: placeIn(content, focus.row, focus.col) };
}

/**
 * Puts the selection back on its text after the frame was laid out at another width. An end whose
 * component is gone keeps its start and clamps the row it had into the content that is left, so the
 * selection is never dropped and never jumps to another component.
 */
function putBack(screen: Screen, scrollView: object, places: Places): void {
	const content = contentOf(screen, scrollView);
	const { selectionAnchor: anchor, selectionFocus: focus } = screen;
	if (!content || !anchor || !focus) return;
	const clamp = (point: SelectionPoint): SelectionPoint => ({ ...point, row: Math.max(0, Math.min(content.lines.length - 1, point.row)) });
	const start = places.anchor && placeOut(content, places.anchor);
	const end = places.focus && placeOut(content, places.focus);
	if (start) screen.selectionAnchor = moved(anchor, start);
	else if (end) screen.selectionAnchor = moved(anchor, clamp(anchor));
	if (end) screen.selectionFocus = moved(focus, end);
	else if (start) screen.selectionFocus = moved(focus, clamp(focus));
}

/**
 * Points a rewrap wrote, by the point they were rewritten from. A layer that follows one selection
 * (a table that answers only the press's selection) reads the origin: a rewrap moves an end, it
 * does not start another selection.
 */
const rewrapped = new WeakMap<SelectionPoint, SelectionPoint>();

/** The point `origin` becomes at `place`, remembered as a rewrap of the point it started as. */
function moved(origin: SelectionPoint, place: { row: number; col: number }): SelectionPoint {
	const point = { ...origin, ...place };
	rewrapped.set(point, rewrapped.get(origin) ?? origin);
	return point;
}

/** The point a rewrap rewrote `point` from, or undefined when this layer did not write it. */
export function rewrappedFrom(point: SelectionPoint): SelectionPoint | undefined {
	return rewrapped.get(point);
}

interface Run {
	component: Component | undefined;
	rendered: readonly string[];
	rows: { line: number; start: number; end: number; plain: string }[];
	/** Whether its text came from the component's own source, rather than from its drawn rows. */
	sourced: boolean;
}

/** The display columns a copy takes from one row, in that row's own coordinates. */
type RowColumns = (line: string, row: number, located: Located) => { start: number; end: number };

/**
 * Source text for a selection in a scroll view, or undefined when that view's content is not at
 * hand. `rowColumns` answers the columns a row contributes: pi's range for the selection on screen,
 * or the row's own content columns, which the walk has already found for every row.
 */
function sourceSelection(screen: SelectionInternals, bounds: SelectionBounds, rowColumns: RowColumns): string | undefined {
	const content = contentOf(screen, bounds.start.scrollView);
	if (!content) return undefined;
	const mode = settings().copyMarkdown;

	const first = bounds.start.row;
	const last = bounds.end.row;
	const located = locateRange(content, first, last);
	const runs: Run[] = [];
	/** The entry of each selected row, and the run it went to, in row order. */
	const entries: Run["rows"] = new Array(last - first + 1);
	const owners: Run[] = new Array(last - first + 1);
	for (let row = first; row <= last; row++) {
		const line = content.lines[row] ?? "";
		const at = located[row - first];
		const { start, end } = rowColumns(line, row, at);
		// The text and the columns are read in the coordinates of the component that holds them.
		const where = at.found ?? at.stop;
		const entry = { line: where.line, start: start - where.left, end: end - where.left, plain: where.rendered[where.line] ?? "" };
		entries[row - first] = entry;
		const previous = runs.at(-1);
		if (previous && previous.component === at.found?.component) {
			previous.rows.push(entry);
			owners[row - first] = previous;
		} else {
			const run: Run = { component: at.found?.component, rendered: where.rendered, rows: [entry], sourced: false };
			runs.push(run);
			owners[row - first] = run;
		}
	}
	// A row no component has a source for copies as drawn, in the columns the caller gave.
	const drawn = (rows: Run["rows"]) =>
		rows.map(({ plain, start, end }) => stripTerminalSequences(sliceByColumn(plain, start, Math.max(0, end - start), true)).trimEnd());
	const parts = runs.flatMap((run) => {
		const text = run.component && sourceText(run.component, run.rows, run.rendered, mode);
		run.sourced = text !== undefined;
		return text === undefined ? drawn(run.rows) : [text];
	});
	// A blank line at an edge goes only where a chrome row put it: a frame's padding, a spacer, a
	// bar, a margin. A row that holds content keeps its blank line, so a code block whose first or
	// last source line is empty keeps it. Each edge row answers for its own line: a chrome row of a
	// component may hold none, and must not take a blank line of its neighbour with it.
	const chrome = (row: number): boolean => {
		const at = located[row - first];
		return !at.found || !at.columns || at.columns.end <= at.columns.first;
	};
	/** The line `row` copies on its own; undefined when it holds nothing to copy. */
	const lineOf = (row: number): string | undefined => {
		const entry = entries[row - first];
		const run = owners[row - first];
		if (!run.sourced || !run.component) return drawn([entry])[0];
		return sourceText(run.component, [entry], run.rendered, mode);
	};
	let lead = 0;
	for (let row = first; row <= last && chrome(row); row++) {
		const line = lineOf(row);
		if (line === undefined) continue;
		if (line.trim() !== "") break;
		lead++;
	}
	let trail = 0;
	for (let row = last; row >= first && chrome(row); row--) {
		const line = lineOf(row);
		if (line === undefined) continue;
		if (line.trim() !== "") break;
		trail++;
	}
	const text = withoutBlankEdges(parts.join("\n"), lead, trail);
	return text.length > 0 ? text : undefined;
}

/**
 * `text` without the blank lines its chrome rows add at either edge: at most `lead` lines from the
 * start and `trail` from the end, one per blank line such a row put there. Its edges are read where
 * they are: splitting the whole text to drop a line from each end costs a copy of every row, and a
 * copy of a long body is the one thing this pipeline must keep cheap.
 */
function withoutBlankEdges(text: string, lead: number, trail: number): string {
	let first = 0;
	let last = text.length;
	for (let dropped = 0; dropped < lead; dropped++) {
		const end = text.indexOf("\n", first);
		if (end < 0 || text.slice(first, end).trim() !== "") break;
		first = end + 1;
	}
	for (let dropped = 0; dropped < trail; dropped++) {
		if (last <= first) return "";
		const start = Math.max(first, text.lastIndexOf("\n", last - 1) + 1);
		if (text.slice(start, last).trim() !== "") break;
		last = start - 1;
	}
	return text.slice(first, last);
}

/**
 * Source text for the rows a cell draws, through the same pipeline a drag uses: a whole cell copies
 * as what a selection over its rows would copy. Undefined when no row has a source.
 */
export function cellText(tui: TuiAltScreen, span: { top: number; height: number }): string | undefined {
	const screen = tui as unknown as Screen;
	const scrollView = screen.getPrimaryScrollView?.();
	if (!scrollView || span.height === 0) return undefined;
	// The cell's rows, whatever the screen's selection: narrowing them by the caret's own range
	// would copy a different part of the cell depending on where the caret sits.
	const content: RowColumns = (line, _row, located) =>
		located.columns ? { start: located.columns.first, end: located.columns.end } : { start: 0, end: visibleWidth(line) };
	return sourceSelection(
		screen,
		{
			start: { row: span.top, col: 0, scrollView },
			end: { row: span.top + span.height - 1, col: Number.MAX_SAFE_INTEGER, boundary: true, scrollView },
		},
		content,
	);
}

export function installSelection(): () => void {
	// Both pi's highlight and its copy take their columns from here, so a selection neither shows
	// nor copies a component's margins and chrome. pi passes screen coordinates when it draws and
	// content coordinates when it copies. The shift between `selection` and the stored bounds
	// converts either one to content coordinates. This layer runs outside the table's, which moves
	// `selection` into a cell and would break that shift.
	const columns = patch(selectionTargets.getSelectionColumns, {
		owner: OWNER,
		order: -ORDER,
		around(next, line, row, selection, minColumn = 0, maxColumn = visibleWidth(line)) {
			const bounds = this.getSelectionBounds();
			if (!bounds?.start.scrollView) return next(line, row, selection, minColumn, maxColumn);
			const content = contentOf(this, bounds.start.scrollView);
			// A selection painted with no content to read (a renderer that hands the paint no layout)
			// knows no content columns; painting nothing beats painting every selected row from 0.
			if (!content) return next(line, row, selection, minColumn, minColumn);
			const columns = columnsIn(content, row - (selection.start.row - bounds.start.row));
			if (!columns) return next(line, row, selection, minColumn, maxColumn);
			const shift = selection.start.col - bounds.start.col;
			return next(line, row, selection, Math.max(minColumn, shift + columns.first), Math.min(maxColumn, shift + columns.end));
		},
	});
	const text = patch(selectionTargets.getActiveSelectionText, {
		owner: OWNER,
		order: ORDER,
		around(next) {
			const bounds = this.getSelectionBounds();
			return (bounds && sourceSelection(this, bounds, (line, row) => this.getSelectionColumns(line, row, bounds))) ?? next();
		},
	});
	// A selection is painted onto a frame pi has already laid out, but `currentLayout` is assigned
	// only when the frame ends. Read through the layout being painted, or the rows a selection
	// covers are taken from the frame before and their content columns come back empty.
	const paint = patch(tuiSelectionPaint, {
		owner: OWNER,
		order: ORDER,
		around(next, screen, layout) {
			const outer = painted;
			painted = layout ?? outer;
			try {
				return next(screen, layout);
			} finally {
				painted = outer;
			}
		},
	});
	// A resize rewraps every row, so the rows a selection covers then hold other text. Its ends are
	// read as places in their components' text before pi lays the frame out, and written back as
	// content rows of the frame it laid out after. Only a width change moves text: the same width
	// draws the same rows, and scrolling moves the view over them without moving them.
	const rewrap = patch(tuiRender, {
		owner: OWNER,
		order: ORDER,
		around(next) {
			const screen = this as unknown as Screen;
			const scrollView = screen.selectionAnchor?.scrollView;
			const before = scrollView && contentOf(screen, scrollView);
			const places = before && selectionPlaces(screen, scrollView!);
			frames++;
			next();
			const after = scrollView && contentOf(screen, scrollView);
			if (!places || !before || !after || after.width === before.width) return;
			putBack(screen, scrollView!, places);
		},
	});
	return () => {
		columns?.();
		text?.();
		paint?.();
		rewrap?.();
	};
}
