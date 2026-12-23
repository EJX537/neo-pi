/**
 * Separators between windows, as neovim draws them: a `│` where two windows sit side by side, a
 * `─` where they stack, and a box-drawing join (`┬`, `┴`, `├`, `┤` or `┼`) where a separator
 * meets one across the other axis. The cells along the current window's edge take the accent
 * colour, so the user sees which pane is current; every other cell is muted.
 *
 * A separator is a fixed one-cell child of its split's stack (`tree.ts`), so pi's own layout
 * engine gives it its cells and takes them from the windows' area. Where a cell landed comes from
 * the last painted frame, as a window's place does: a frame that measured a separator elsewhere
 * asks for the frame that draws it right (`stale`), rather than read a size it cannot know.
 */

import { type Component, type TuiMouseEvent, type TuiMouseEventResult, visibleWidth } from "@earendil-works/pi-tui";
import { type Rect, state } from "./state.ts";
import type { Dir, SplitNode } from "./types.ts";

/** The line a separator of a `row` split draws (it runs down), and of a `col` split (across). */
const LINE: Record<Dir, string> = { row: "│", col: "─" };

/** What a cell becomes when a separator of the other axis reaches it: a line with a stub. */
const JOIN: Record<Dir, { before: string; after: string; both: string }> = {
	row: { before: "┤", after: "├", both: "┼" },
	col: { before: "┴", after: "┬", both: "┼" },
};

export class Separator implements Component {
	/** The cells this separator drew last, so a frame that measured it elsewhere asks for another. */
	private drawn: { width: number; height: number } | undefined;

	/** `split` is the split this stands in, between one of its children and the one before it. */
	constructor(readonly split: SplitNode) {}

	render(width: number): readonly string[] {
		const rect = this.rect();
		if (this.split.dir === "col") {
			// The split is as wide as this frame draws it, so its one row needs no measuring.
			const across = Math.max(1, Math.floor(width));
			this.drawn = { width: across, height: 1 };
			const row = rect?.y;
			const cells: string[] = [];
			for (let column = 0; column < across; column++) cells.push(cell("col", rect === undefined ? undefined : rect.x + column, row));
			return [cells.join("")];
		}
		// A column's height comes from the layout pass before this one: a row split stretches its
		// children to it, so the frame that measured this separator is the frame that sized it.
		const height = Math.max(1, rect?.height ?? 1);
		this.drawn = { width: 1, height };
		const column = rect?.x;
		const rows: string[] = [];
		for (let row = 0; row < height; row++) rows.push(cell("row", column, rect === undefined ? undefined : rect.y + row));
		return rows;
	}

	/**
	 * A separator is furniture: a press on it belongs to no window and to no text, so nothing
	 * happens. The wheel still reaches pi, which scrolls the transcript under it.
	 */
	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		return event.type === "wheel" ? undefined : { handled: true };
	}

	invalidate(): void {}

	/**
	 * Whether the last frame drew another extent than the one the layout has now. A separator the
	 * layout gave no cells is not stale: there is nothing to draw, and asking again would not end.
	 */
	stale(): boolean {
		const rect = this.rect();
		if (rect === undefined || this.drawn === undefined || rect.width === 0 || rect.height === 0) return false;
		return this.drawn.width !== rect.width || this.drawn.height !== rect.height;
	}

	private rect(): Rect | undefined {
		return state().mount?.rects.get(this);
	}
}

/** The columns of the vertical separators that end right above the row `y`, from the left. */
export function endingAt(y: number | undefined): number[] {
	const ending = (state().mount?.separators ?? []).filter((rect) => rect.dir === "row" && rect.height > 0 && rect.y + rect.height === y);
	return ending.map((rect) => rect.x).sort((a, b) => a - b);
}

/**
 * `lines` with the vertical separators that end above them drawn on through the first one, when it
 * is blank. pi keeps a blank row between the transcript and what is below it, and a separator that
 * stops short of it hangs in the air.
 */
export function runDown(lines: readonly string[], rect: Rect | undefined): readonly string[] {
	const [first, ...rest] = lines;
	const columns = rect === undefined ? [] : endingAt(rect.y);
	if (rect === undefined || first === undefined || columns.length === 0 || first.trim() !== "") return lines;
	let row = "";
	for (const x of columns) {
		const theme = state().theme;
		const colour = bordersCurrent(x, rect.y - 1) ? "accent" : "muted";
		row += " ".repeat(Math.max(0, x - rect.x - visibleWidth(row))) + (theme === undefined ? LINE.row : theme.fg(colour, LINE.row));
	}
	return [row, ...rest];
}

/** One cell of a `dir` separator at screen (`x`, `y`): its glyph, in the colour of what it borders. */
function cell(dir: Dir, x: number | undefined, y: number | undefined): string {
	const theme = state().theme;
	const glyph = x === undefined || y === undefined ? LINE[dir] : joined(dir, x, y);
	const accent = x !== undefined && y !== undefined && bordersCurrent(x, y);
	return theme === undefined ? glyph : theme.fg(accent ? "accent" : "muted", glyph);
}

/** The glyph for (`x`, `y`): the line, joined with a separator that reaches it across the axis. */
function joined(dir: Dir, x: number, y: number): string {
	const across: Dir = dir === "row" ? "col" : "row";
	const rows = dir === "row";
	const before = separatorAt(rows ? x - 1 : x, rows ? y : y - 1) === across;
	const after = separatorAt(rows ? x + 1 : x, rows ? y : y + 1) === across;
	if (before && after) return JOIN[dir].both;
	if (before) return JOIN[dir].before;
	if (after) return JOIN[dir].after;
	return LINE[dir];
}

/**
 * The direction of the separator that covers (`x`, `y`) on the last painted frame, if one does.
 * The frame's own list is what says where the separators are: `pi` re-evaluates this module on
 * `/reload`, so a class check would miss the separators an earlier copy built.
 */
function separatorAt(x: number, y: number): Dir | undefined {
	for (const rect of state().mount?.separators ?? []) {
		if (x < rect.x || x >= rect.x + rect.width || y < rect.y || y >= rect.y + rect.height) continue;
		return rect.dir;
	}
	return undefined;
}

/** Whether (`x`, `y`) is a cell along the current window's edge, which takes the accent colour. */
function bordersCurrent(x: number, y: number): boolean {
	const view = state().current?.view;
	const rect = view === undefined ? undefined : state().mount?.rects.get(view);
	if (rect === undefined) return false;
	const alongRows = y >= rect.y && y < rect.y + rect.height;
	const alongColumns = x >= rect.x && x < rect.x + rect.width;
	return (alongRows && (x === rect.x - 1 || x === rect.x + rect.width)) || (alongColumns && (y === rect.y - 1 || y === rect.y + rect.height));
}
