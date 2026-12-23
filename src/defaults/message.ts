/**
 * The message context, `session.message`: a character caret inside one message. `l` on a cell
 * in the session enters it, at the caret's last place in that message when it is inside the
 * cell, else at the cell's first text in view. `esc` returns to the session, on the cell under
 * the caret. Motions keep the caret inside the message, so a selection never spills into the next.
 *
 * In normal mode the caret is a one-character selection; `v` anchors a range at the caret
 * (visual), `y` copies it. Both are drawn and read by pi-tui's own fullscreen text selection,
 * the one a mouse drag makes. It lives in private `TuiAltScreen` fields (`selectionAnchor`,
 * `selectionFocus`, in the transcript's scroll-content rows), checked before use. What that
 * selection holds is the copy layer's business (`../copy/`), the same one pi's drag uses: the
 * caret works inside a row's content columns, and `0`/`$` act on the whole logical line.
 */

import { type Component, stripTerminalSequences, type TuiAltScreen, visibleWidth } from "@earendil-works/pi-tui";
import type { Command, PiHost } from "../api/index.ts";
import { contentColumnsAt, contentIsCurrent, contentPlaceAt, logicalSpan, type Place, textPlaceAt } from "../copy/index.ts";
import { graphemes, type Grapheme } from "../copy/protocol/rows.ts";
import { ensureCursor, messageOf, placeCursor, SESSION, transcript } from "./cells.ts";
import { NORMAL, VISUAL } from "./ids.ts";
import { sharedState } from "../core/global.ts";

export const MESSAGE = "session.message";

interface Point {
	row: number;
	col: number;
	boundary?: boolean;
	scrollView?: object;
}

interface ScrollViewInternals {
	scrollTop: number;
	viewportHeight: number;
	scrollTo(top: number, options?: { disableFollow?: boolean }): void;
}

interface Children {
	children?: Component[];
	child?: Component;
}

interface SelectionInternals {
	selectionAnchor?: Point;
	selectionFocus?: Point;
	selectionGranularity?: string;
	clearTextSelection(): void;
	getActiveSelectionText(): string | undefined;
	getSelectionBounds(): { start: Point; end: Point } | undefined;
	getSelectionColumns(line: string, row: number, selection: { start: Point; end: Point }): { start: number; end: number };
	getSelectionSourceLine(point: Point): string;
	getPrimaryScrollView(): ScrollViewInternals | undefined;
	requestRender(): void;
}

/** A caret as a place in its message's text, and the row and column it was last taken at. */
interface Mark {
	place: Place;
	row: number;
	col: number;
}

/** A place in a message: rows count from the message's first row, so it survives growth above. */
interface Caret {
	row: number;
	col: number;
}

interface State {
	tui?: TuiAltScreen;
	message?: Component;
	caret?: Caret;
	/** Where the caret sits in the message's text, so a rewrap keeps it on the same character. */
	caretMark?: Mark;
	/** Set in visual mode before its mode is entered: the other end of the range. */
	anchor?: Caret;
	anchorMark?: Mark;
	/** Where the caret was in each message, for the next visit. */
	remembered: WeakMap<Component, Caret>;
	/** The document the message was entered in, to tell a message that left from one with no layout. */
	transcript?: Component;
}

// On globalThis, like the rest of the neo-pi state: a reload or a second module copy shares it.
const STATE = Symbol.for("pi.neo-pi.message.v1");
const shared = sharedState<State>(STATE, () => ({ remembered: new WeakMap() }));

function internals(tui: TuiAltScreen): SelectionInternals {
	const t = tui as unknown as Partial<SelectionInternals>;
	for (const name of [
		"clearTextSelection",
		"getActiveSelectionText",
		"getSelectionBounds",
		"getSelectionColumns",
		"getSelectionSourceLine",
		"getPrimaryScrollView",
	] as const) {
		if (typeof t[name] !== "function") throw new Error(`pi-tui's TuiAltScreen no longer has ${name}`);
	}
	return t as SelectionInternals;
}

/** The display cells of a plain line, one entry per grapheme. */
const graphemeCells = (line: string): Grapheme[] => [...graphemes(line)];

const isSpace = (cell: Grapheme) => /\s/.test(cell.text);

/** pi's selection as the copy layer reads it: the same object, under its own view of pi's fields. */
const screenOf = (t: SelectionInternals) => t as unknown as TuiAltScreen;

/** pi drops its layout between a forced redraw and the frame that repaints it: no rows then. */
const laidOut = (tui: TuiAltScreen) => (tui as unknown as { currentLayout?: unknown }).currentLayout !== undefined;

/**
 * Whether the caret's message is still under the transcript. The component tree answers this
 * without a layout: between an invalidate and the next render there is none to ask.
 */
function inTranscript(component: Component): boolean {
	const root = shared.transcript;
	const walk = (node: Component): boolean => {
		if (node === component) return true;
		const children = (node as Children).children ?? [];
		const child = (node as Children).child;
		return children.some(walk) || (child !== undefined && walk(child));
	};
	return root === undefined || walk(root);
}

/**
 * The plain text of content row `row`, with everything that is not content (padding, a gutter,
 * a bar, a code block's language row) blanked to spaces, so columns stay where they are drawn.
 * The caret, its motions and the blank-row skipping then see content only.
 */
function lineAt(t: SelectionInternals, row: number): string {
	const line = stripTerminalSequences(t.getSelectionSourceLine({ row, col: 0, scrollView: t.getPrimaryScrollView() as object | undefined }));
	const columns = contentColumnsAt(screenOf(t), row);
	if (!columns) return line;
	if (columns.end <= columns.first) return "";
	return graphemeCells(line)
		.map((cell) => (cell.col >= columns.first && cell.col < columns.end ? cell.text : " ".repeat(cell.width)))
		.join("");
}

/** The column just past the grapheme at `col`, so a selection over it keeps the whole character. */
function graphemeEnd(line: string, col: number): number {
	const cell = graphemeCells(line).find((candidate) => col >= candidate.col && col < candidate.col + candidate.width);
	return cell ? cell.col + cell.width : col + 1;
}

/** The start column of the line's last grapheme: a double-width character is never split. */
const lastCol = (line: string) => graphemeCells(line.trimEnd()).at(-1)?.col ?? 0;
const firstCol = (line: string) => {
	const m = /\S/.exec(line);
	return m ? visibleWidth(line.slice(0, m.index)) : 0;
};

/** The content rows of `component` that hold text: its blank padding rows are left out. */
function textRows(h: PiHost, t: SelectionInternals, component: Component): { first: number; last: number } | undefined {
	const span = h.modes.contentSpan(component);
	if (!span || span.height === 0) return undefined;
	let first = span.top;
	let last = span.top + span.height - 1;
	while (first < last && lineAt(t, first).trim() === "") first++;
	while (last > first && lineAt(t, last).trim() === "") last--;
	return { first, last };
}

/** The message the caret is in: what a copy of the whole message reads and flashes. Undefined outside one. */
export const currentMessage = (): Component | undefined => shared.message;

/** The caret's place: the message it is in and its row in that message, or undefined outside one. */
export function caretOf(): { message: Component; row: number } | undefined {
	return shared.message && shared.caret ? { message: shared.message, row: shared.caret.row } : undefined;
}

/** Move the caret `rows` up in its message; the next frame puts it on that row's content. */
export function raiseCaret(rows: number): void {
	if (!shared.caret) return;
	shared.caret = { ...shared.caret, row: shared.caret.row - rows };
	shared.caretMark = undefined;
}

/** Which end of pi's selection the caret is, and whether that selection is a visual range. */
export function caretEnd(): { end: "start" | "end"; range: boolean } | undefined {
	const { caret, anchor } = shared;
	if (!caret || !shared.message) return undefined;
	const range = anchor !== undefined;
	return { end: anchor && anchorIsFirst(anchor, caret) ? "end" : "start", range };
}

const anchorIsFirst = (anchor: Caret, caret: Caret) => anchor.row < caret.row || (anchor.row === caret.row && anchor.col <= caret.col);

/** Enter the message of the session's cursor cell. False when there is none. */
export function enterMessage(h: PiHost): boolean {
	if (!ensureCursor(h)) return false;
	const cell = h.modes.target(SESSION);
	if (!cell) return false;
	const t = internals(h.tui);
	const message = messageOf(cell, h);
	const top = h.modes.contentSpan(message)?.top;
	const rows = textRows(h, t, cell);
	if (top === undefined || !rows) return false;
	// The remembered caret when it is in this cell; else the cell's first text row in view.
	const remembered = shared.remembered.get(message);
	let caret: Caret;
	if (remembered && top + remembered.row >= rows.first && top + remembered.row <= rows.last) caret = { ...remembered };
	else {
		const view = h.modes.viewport();
		let row = view ? Math.max(rows.first, Math.min(view.top, rows.last)) : rows.first;
		while (row < rows.last && lineAt(t, row).trim() === "") row++;
		caret = { row: row - top, col: firstCol(lineAt(t, row)) };
	}
	shared.tui = h.tui;
	shared.message = message;
	shared.caret = caret;
	shared.anchor = undefined;
	shared.transcript = transcript(h);
	h.modes.focus(MESSAGE, NORMAL);
	apply(h);
	return true;
}

/** Back to the session, on the cell under the caret. */
export function leaveMessage(h: PiHost): void {
	const { message, caret } = shared;
	const top = message ? h.modes.contentSpan(message)?.top : undefined;
	end();
	// A config layer can switch normal off in the session: it then opens in the mode it had last.
	h.modes.focus(SESSION, h.modes.isOn(NORMAL, SESSION) ? NORMAL : undefined);
	if (top === undefined || !caret) return;
	const row = top + caret.row;
	const cell = h.modes.focusables(undefined, SESSION).find((c) => {
		const span = h.modes.contentSpan(c);
		return span !== undefined && row >= span.top && row < span.top + span.height;
	});
	if (cell) placeCursor(h, cell);
}

/** Forget the caret and clear pi's selection; the caret is remembered for the next visit. */
export function end(): void {
	const { tui, message, caret } = shared;
	if (message && caret) shared.remembered.set(message, caret);
	shared.message = undefined;
	shared.caret = undefined;
	shared.caretMark = undefined;
	shared.anchor = undefined;
	shared.anchorMark = undefined;
	shared.tui = undefined;
	shared.transcript = undefined;
	if (!tui) return;
	try {
		internals(tui).clearTextSelection();
	} catch {
		// The TUI went away with a reload: nothing left to clear.
	}
	tui.requestRender();
}

export function startVisual(h: PiHost): boolean {
	if (!shared.caret) return false;
	shared.anchor = { ...shared.caret };
	shared.anchorMark = shared.caretMark;
	h.modes.enter(VISUAL);
	apply(h);
	return true;
}

/** Visual back to normal: the range goes, the caret stays. */
export function endVisual(h: PiHost): void {
	shared.anchor = undefined;
	// A config layer can switch normal off; the caret then leaves for the session, whose mode is on.
	if (h.modes.isOn(NORMAL)) h.modes.enter(NORMAL);
	else leaveMessage(h);
	apply(h);
}

/**
 * Each motion, the description its command shows, and whether a count repeats it: the others go to
 * one place however many times they run.
 */
const MOTIONS = [
	["left", "Left", true],
	["right", "Right", true],
	["up", "Up", true],
	["down", "Down", true],
	["wordForward", "Next word", true],
	["wordBackward", "Previous word", true],
	["lineStart", "Line start", false],
	["lineEnd", "Line end", false],
	["top", "Message start", false],
	["bottom", "Message end", false],
	["swap", "Other end", false],
] as const;

type Motion = (typeof MOTIONS)[number][0];

/**
 * The caret a place is drawn at now, for a caret that has not moved since its mark: a frame drawn
 * at another width rewraps the message, and the same row and column then hold other text. The place
 * is read from the row the caret is on, which holds it while the message's rows do not change.
 */
function follow(t: SelectionInternals, mark: Mark | undefined, place: Caret, top: number): { caret: Caret; mark?: Mark } {
	const here = { row: top + place.row, col: place.col };
	const at = mark && mark.row === place.row && mark.col === place.col ? contentPlaceAt(screenOf(t), mark.place, here.row) : undefined;
	const moved = at && (at.row !== here.row || at.col !== here.col) ? { row: at.row - top, col: at.col } : place;
	return { caret: moved, mark: markAt(t, moved, top) };
}

/** The mark of `place` in the message that starts at content row `top`. */
function markAt(t: SelectionInternals, place: Caret, top: number): Mark | undefined {
	const found = textPlaceAt(screenOf(t), top + place.row, place.col);
	return found && { place: found, row: place.row, col: place.col };
}

/** The motions a count repeats. */
const REPEATED = new Set<Motion>(MOTIONS.filter(([, , repeats]) => repeats).map(([motion]) => motion));

/** Move the caret `count` times (once for a motion that goes to one place), keeping it in view. */
function move(h: PiHost, motion: Motion, count = 1): void {
	const { message, caret } = shared;
	if (!message || !caret) return;
	const t = internals(h.tui);
	const top = h.modes.contentSpan(message)?.top;
	const rows = top === undefined || !laidOut(h.tui) ? undefined : textRows(h, t, message);
	// The message went away: back to the cells. With no layout for this frame there is nothing to
	// move on, and the caret waits for the next one.
	if (top === undefined || !rows) {
		if (!inTranscript(message)) leaveMessage(h);
		return;
	}
	const { first, last } = rows;
	// Work in content rows; store relative to the message.
	const c = { row: Math.max(first, Math.min(last, top + caret.row)), col: caret.col };
	const line = () => lineAt(t, c.row);
	const times = REPEATED.has(motion) ? count : 1;
	for (let done = 0; done < times; done++) {
		const before = { row: c.row, col: c.col };
		switch (motion) {
			case "left":
				c.col = previousCol(line(), c.col);
				break;
			case "right":
				c.col = nextCol(line(), c.col);
				break;
			case "up":
			case "down": {
				// Skip blank rows (the gap between blocks); keep the column, inside the line's text.
				const step = motion === "down" ? 1 : -1;
				let row = c.row + step;
				while (row > first && row < last && lineAt(t, row).trim() === "") row += step;
				if (row < first || row > last) break;
				c.row = row;
				const text = line();
				c.col = Math.max(firstCol(text), Math.min(c.col, lastCol(text)));
				break;
			}
			case "lineStart": {
				// The whole logical line, as in vim: a wrapped paragraph starts on its first row, at the
				// first text, since the message's padding is not content.
				const span = logicalSpan(screenOf(t), c.row);
				c.row = span.first;
				c.col = firstCol(lineAt(t, span.first));
				break;
			}
			case "lineEnd": {
				const span = logicalSpan(screenOf(t), c.row);
				c.row = span.last;
				c.col = lastCol(lineAt(t, span.last));
				break;
			}
			case "top":
				c.row = first;
				c.col = firstCol(line());
				break;
			case "bottom":
				c.row = last;
				c.col = firstCol(line());
				break;
			case "wordForward":
				wordForward(c, last, (row) => lineAt(t, row));
				break;
			case "wordBackward":
				wordBackward(c, first, (row) => lineAt(t, row));
				break;
			case "swap": {
				// A config may bind `message.swap` outside visual mode, where there is no anchor.
				if (!shared.anchor) return;
				const anchor = shared.anchor;
				shared.anchor = { ...caret };
				c.row = top + anchor.row;
				c.col = anchor.col;
				break;
			}
		}
		// At the message's edge further steps change nothing.
		if (c.row === before.row && c.col === before.col) break;
	}
	shared.caret = { row: c.row - top, col: c.col };
	reveal(t, c.row);
	apply(h);
}

/** The first cell of the grapheme after the one at `col`; it stays put at the line's last one. */
function nextCol(line: string, col: number): number {
	const cells = graphemeCells(line);
	const index = cells.findIndex((cell) => cell.col + cell.width > col);
	const next = index < 0 ? undefined : cells[index + 1];
	// After the last character there is the line's padding, not another place for the caret.
	return next && next.col <= lastCol(line) ? next.col : Math.min(col, lastCol(line));
}

/** The first cell of the grapheme before the one at `col`, or the line's first text column. */
function previousCol(line: string, col: number): number {
	const cells = graphemeCells(line);
	const index = cells.findLastIndex((cell) => cell.col < col);
	return index < 0 ? firstCol(line) : cells[index].col;
}

/**
 * Next word start: on this line, else the first text of the next line with any. Words are made of
 * whole graphemes, so a double-width word is one word and the caret lands on its first cell.
 */
function wordForward(c: Caret, last: number, lineAt: (row: number) => string): void {
	const cells = graphemeCells(lineAt(c.row));
	let index = cells.findIndex((cell) => cell.col + cell.width > c.col);
	if (index < 0) index = cells.length;
	while (index < cells.length && !isSpace(cells[index])) index++;
	while (index < cells.length && isSpace(cells[index])) index++;
	if (index < cells.length) {
		c.col = cells[index].col;
		return;
	}
	for (let row = c.row + 1; row <= last; row++) {
		if (lineAt(row).trim() !== "") {
			c.row = row;
			c.col = firstCol(lineAt(row));
			return;
		}
	}
	c.col = lastCol(lineAt(c.row));
}

/** Previous word start: on this line, else the last word of the previous line with any. */
function wordBackward(c: Caret, first: number, lineAt: (row: number) => string): void {
	const cells = graphemeCells(lineAt(c.row));
	let index = cells.findLastIndex((cell) => cell.col < c.col);
	while (index >= 0 && isSpace(cells[index])) index--;
	const end = index;
	while (index >= 0 && !isSpace(cells[index])) index--;
	if (end >= 0) {
		c.col = cells[index + 1].col;
		return;
	}
	for (let row = c.row - 1; row >= first; row--) {
		const previous = graphemeCells(lineAt(row));
		let at = previous.findLastIndex((cell) => !isSpace(cell));
		if (at < 0) continue;
		while (at >= 0 && !isSpace(previous[at])) at--;
		c.row = row;
		c.col = previous[at + 1].col;
		return;
	}
}

function reveal(t: SelectionInternals, row: number): void {
	const view = t.getPrimaryScrollView();
	if (!view) return;
	if (row < view.scrollTop) view.scrollTo(row, { disableFollow: true });
	else if (row >= view.scrollTop + view.viewportHeight) view.scrollTo(row - view.viewportHeight + 1, { disableFollow: true });
}

/** Hand the caret (or the range, in visual) to pi's selection, both ends included, and repaint. */
export function apply(h: PiHost): void {
	if (placeCaret(h)) h.tui.requestRender();
}

/**
 * Hand the caret to pi's selection without asking for a frame: a surface's `ensureTarget` calls
 * it before each frame, so a mouse click that cleared the selection, or rows that moved, are put
 * right.
 */
export function ensureCaret(h: PiHost): void {
	placeCaret(h);
}

/**
 * Hand the caret (or the range, in visual) to pi's selection, both ends included. False when it
 * asked for the frame the caret waits for.
 *
 * The caret is clamped to the message every time it is applied: a message that shrank leaves it on
 * its last content row, never on a row below it, where it would select the next message. A message
 * that went away leaves for the session instead. Between a forced redraw (a streaming reply, a new
 * cell above) and the frame that repaints it, pi has no layout and no rows to read: the caret waits
 * there, and the frame asked for below puts it back, clamped.
 */
function placeCaret(h: PiHost): boolean {
	const { message, caret } = shared;
	if (!message || !caret) return false;
	const t = internals(h.tui);
	const lined = laidOut(h.tui);
	const top = h.modes.contentSpan(message)?.top;
	const rows = top === undefined || !lined ? undefined : textRows(h, t, message);
	if (top === undefined || !rows) {
		// No rows to place the caret on. pi drops its layout between a forced redraw and the frame
		// that repaints it, and there are no rows to read until then: the caret waits, and asks for
		// that frame. A message that is no longer in the transcript leaves for the session instead.
		if (!inTranscript(message)) leaveMessage(h);
		else if (!lined) h.tui.requestRender();
		return false;
	}
	// A frame between a resize and the repaint has components at the new width and a layout at the
	// old one: neither the rows nor the text read from them agree, so the caret waits for the frame
	// that puts the two right. It stays where pi's own selection already is, on its text.
	if (!contentIsCurrent(h.tui)) {
		h.tui.requestRender();
		return false;
	}
	const clamp = (place: Caret): Caret => {
		const row = Math.max(rows.first, Math.min(rows.last, top + place.row));
		const line = lineAt(t, row);
		return { row: row - top, col: Math.max(firstCol(line), Math.min(place.col, lastCol(line))) };
	};
	const cursorAt = follow(t, shared.caretMark, caret, top);
	const anchorAt = shared.anchor && follow(t, shared.anchorMark, shared.anchor, top);
	const cursor = clamp(cursorAt.caret);
	const other = anchorAt && clamp(anchorAt.caret);
	shared.caret = cursor;
	shared.caretMark = cursorAt.mark;
	if (other) {
		shared.anchor = other;
		shared.anchorMark = anchorAt?.mark;
	}
	const a = other ?? cursor;
	const [start, endAt] = anchorIsFirst(a, cursor) ? [a, cursor] : [cursor, a];
	const scrollView = t.getPrimaryScrollView() as object | undefined;
	t.selectionAnchor = { row: top + start.row, col: start.col, scrollView };
	// A selection that ended inside a double-width character would cut it in half on screen.
	const row = top + endAt.row;
	t.selectionFocus = { row, col: graphemeEnd(lineAt(t, row), endAt.col), boundary: true, scrollView };
	t.selectionGranularity = "character";
	return true;
}

export function selectedText(h: PiHost): string {
	if (!shared.message) return "";
	apply(h);
	// The copy layer narrows pi's selection to content columns, so this is already what the
	// highlight shows: no margin to strip, no padding, no chrome.
	return internals(h.tui).getActiveSelectionText() ?? "";
}

/**
 * The content rows and columns pi's selection covers, as its highlight draws them: what a copy of
 * the selection flashes. Empty outside a message.
 */
export function selectedRows(h: PiHost): { row: number; start: number; end: number }[] {
	if (!shared.message) return [];
	apply(h);
	const t = internals(h.tui);
	const bounds = t.getSelectionBounds();
	if (!bounds) return [];
	const rows: { row: number; start: number; end: number }[] = [];
	for (let row = bounds.start.row; row <= bounds.end.row; row++) {
		const line = t.getSelectionSourceLine({ row, col: 0, scrollView: bounds.start.scrollView });
		const { start, end } = t.getSelectionColumns(line, row, bounds);
		// Blank columns past a row's text are not part of the copy.
		const text = Math.min(end, visibleWidth(stripTerminalSequences(line).trimEnd()));
		if (text > start) rows.push({ row, start, end: text });
	}
	return rows;
}

export const messageCommands: Record<string, Command<PiHost>> = {
	"message.enter": { description: "Into the message", run: (h) => (enterMessage(h) ? undefined : false) },
	"message.leave": { description: "Back to the cells", run: (h) => leaveMessage(h) },
	...Object.fromEntries(
		MOTIONS.map(([motion, description]) => [`message.${motion}`, { description, run: (h: PiHost, count?: number) => move(h, motion, count) }]),
	),
};

/** The motion keys, shared by the message's normal and visual modes. */
export const messageMotionKeys: Record<string, string> = {
	h: "message.left",
	left: "message.left",
	l: "message.right",
	right: "message.right",
	k: "message.up",
	up: "message.up",
	j: "message.down",
	down: "message.down",
	w: "message.wordForward",
	b: "message.wordBackward",
	"0": "message.lineStart",
	$: "message.lineEnd",
	"g g": "message.top",
	home: "message.top",
	"G G": "message.bottom",
	end: "message.bottom",
};
