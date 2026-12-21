/**
 * Visual mode in the prompt: a character range from where `v` was pressed to the cursor, both
 * ends included, as in vim. Motions are the normal-mode ones; `y` copies, `d`/`x` delete, `c`
 * deletes and starts inserting.
 *
 * The range is drawn by wrapping the editor's `layoutText` while it is active: each layout row
 * maps to an entry of pi-tui's visual line map (same wrapping), and the selected part of the row
 * gets a background. pi's editor and input-enhanced's frame both draw from `layoutText`.
 */

import type { Editor } from "@earendil-works/pi-tui";
import type { EditorInternals, LayoutLine } from "./editor.ts";
import { sharedState } from "../core/global.ts";

interface Point {
	line: number;
	col: number;
}

interface Anchor {
	editor: Editor;
	at: Point;
	restore: () => void;
}

/** A copied range, drawn on the flash background until its timer ends it. */
interface Flash {
	timer: ReturnType<typeof setTimeout>;
	restore: () => void;
}

// On globalThis, like the rest of the neo-pi state: a reload or a second module copy shares it,
// so a stale copy cannot keep a highlight wrapped around the editor.
const STATE = Symbol.for("pi.neo-pi.prompt-visual.v1");
const shared = sharedState<{ anchor?: Anchor; flash?: Flash }>(STATE, () => ({}));

const internals = (editor: Editor) => editor as unknown as EditorInternals;

/**
 * Anchor a selection at the cursor; `background` is the SGR the selected text is drawn on.
 * `repaint` redraws the editor: pi caches rendered output, and its `invalidate` does nothing.
 */
export function startPromptSelection(editor: Editor, background: string, repaint: () => void): void {
	endPromptSelection();
	const e = internals(editor);
	const restore = highlight(editor, background, () => promptSelection(editor));
	shared.anchor = {
		editor,
		at: { line: e.state.cursorLine, col: e.state.cursorCol },
		restore: () => {
			restore();
			repaint();
		},
	};
	repaint();
}

export function endPromptSelection(): void {
	shared.anchor?.restore();
	shared.anchor = undefined;
}

/**
 * Draw `range` on `background` for `ms`, then repaint without it: the flash of a copy. A new
 * flash ends the one before it.
 */
export function flashPromptRange(editor: Editor, range: { start: Point; end: Point }, background: string, ms: number, repaint: () => void): void {
	endPromptFlash();
	const restore = highlight(editor, background, () => range);
	const timer = setTimeout(endPromptFlash, Math.max(0, ms));
	timer.unref?.();
	shared.flash = {
		timer,
		restore: () => {
			restore();
			repaint();
		},
	};
	repaint();
}

function endPromptFlash(): void {
	const flash = shared.flash;
	shared.flash = undefined;
	if (!flash) return;
	clearTimeout(flash.timer);
	flash.restore();
}

/** Wrap the editor's layout so the part of each row inside `selected()` is drawn on `background`. */
function highlight(editor: Editor, background: string, selected: () => { start: Point; end: Point } | undefined): () => void {
	const e = internals(editor);
	const layout = e.layoutText;
	const lineMap = e.buildVisualLineMap;
	if (typeof layout !== "function" || typeof lineMap !== "function") return () => {};
	const own = Object.hasOwn(e, "layoutText");
	let active = true;
	const wrapped = function (this: EditorInternals, width: number): LayoutLine[] {
		const rows = layout.call(this, width);
		if (!active) return rows;
		const range = selected();
		const map = lineMap.call(this, width);
		if (!range || map.length !== rows.length) return rows;
		return rows.map((row, index) => {
			const { logicalLine, startCol, length } = map[index];
			const from = logicalLine === range.start.line ? range.start.col : logicalLine > range.start.line ? 0 : Number.POSITIVE_INFINITY;
			const to = logicalLine === range.end.line ? range.end.col : logicalLine < range.end.line ? Number.POSITIVE_INFINITY : -1;
			const start = Math.max(0, from - startCol);
			const end = Math.min(length, to - startCol);
			if (end <= start) return row;
			// Each selected grapheme carries its own background, so whatever the renderer inserts
			// between them (a fake cursor that ends in a full reset) cannot cut the range short.
			// The cursor's index moves by the escapes inserted before it, and lands on its grapheme
			// after that grapheme's own open: the fake cursor wraps the text at the index, and an
			// index on the escape would split it into visible text.
			const open = background;
			const close = "\x1b[49m";
			let text = row.text.slice(0, start);
			let cursorPos = row.cursorPos;
			let at = start;
			for (const { segment } of graphemes(editor, row.text.slice(start, end))) {
				if (cursorPos !== undefined && row.cursorPos! >= at) cursorPos += open.length;
				if (cursorPos !== undefined && row.cursorPos! > at) cursorPos += close.length;
				text += open + segment + close;
				at += segment.length;
			}
			text += row.text.slice(end);
			return { ...row, text, cursorPos };
		});
	};
	e.layoutText = wrapped;
	return () => {
		// Another wrapper (the one-cursor gate) may sit on top and keep calling this one: pass through.
		active = false;
		if (e.layoutText !== wrapped) return;
		if (own) e.layoutText = layout;
		else delete e.layoutText;
	};
}

/** The selected range as [start, end) in logical positions, or undefined without a selection. */
export function promptSelection(editor: Editor | undefined): { start: Point; end: Point } | undefined {
	const anchor = shared.anchor;
	if (!editor || anchor?.editor !== editor) return undefined;
	const { state } = internals(editor);
	const cursor = { line: state.cursorLine, col: state.cursorCol };
	const [first, last] = before(anchor.at, cursor) ? [anchor.at, cursor] : [cursor, anchor.at];
	// Inclusive of the last character, as in vim: the end moves past one grapheme on its line.
	const line = state.lines[last.line] ?? "";
	const end = { line: last.line, col: Math.min(line.length, last.col + graphemeLength(editor, line, last.col)) };
	return { start: { ...first }, end };
}

export function selectedText(editor: Editor): string {
	const range = promptSelection(editor);
	if (!range) return "";
	const { lines } = internals(editor).state;
	if (range.start.line === range.end.line) return (lines[range.start.line] ?? "").slice(range.start.col, range.end.col);
	return [
		(lines[range.start.line] ?? "").slice(range.start.col),
		...lines.slice(range.start.line + 1, range.end.line),
		(lines[range.end.line] ?? "").slice(0, range.end.col),
	].join("\n");
}

/** Delete the selection as one undoable step; the cursor lands where it started. */
export function deleteSelection(editor: Editor): void {
	const range = promptSelection(editor);
	if (!range) return;
	const e = internals(editor);
	e.exitHistoryBrowsing?.();
	e.pushUndoSnapshot?.();
	e.lastAction = null;
	const { lines } = e.state;
	const head = (lines[range.start.line] ?? "").slice(0, range.start.col);
	const tail = (lines[range.end.line] ?? "").slice(range.end.col);
	lines.splice(range.start.line, range.end.line - range.start.line + 1, head + tail);
	e.state.cursorLine = range.start.line;
	if (e.setCursorCol) e.setCursorCol(range.start.col);
	else e.state.cursorCol = range.start.col;
	e.onChange?.(editor.getText());
	endPromptSelection();
}

function before(a: Point, b: Point): boolean {
	return a.line < b.line || (a.line === b.line && a.col <= b.col);
}

function graphemes(editor: Editor, text: string): Iterable<{ segment: string }> {
	const { segment } = internals(editor);
	return typeof segment === "function" ? segment.call(editor, text, "grapheme") : [...text].map((c) => ({ segment: c }));
}

function graphemeLength(editor: Editor, line: string, col: number): number {
	if (col >= line.length) return 0;
	const { segment } = internals(editor);
	if (typeof segment !== "function") return 1;
	for (const part of segment.call(editor, line.slice(col), "grapheme")) return part.segment.length;
	return 1;
}
