/**
 * pi-tui's `Editor` draws its prompt from private layout methods it does not expose in its types.
 * Up to 1.10 the editor builds every row with `layoutText(width)` and maps them with
 * `buildVisualLineMap(width)`; 1.11 keeps the layout in `getVisualLayout(width)` and returns the
 * visible rows through `layoutRows(layout, start, end, cursorRow)`. Both paths are wrapped here so
 * the cursor gate and the prompt's visual range work on either.
 */

import type { Editor } from "@earendil-works/pi-tui";

export interface LayoutLine {
	text: string;
	hasCursor: boolean;
	cursorPos?: number;
}

export interface VisualRow {
	logicalLine: number;
	startCol: number;
	length: number;
}

export interface VisualLayout {
	rows: readonly VisualRow[];
}

export type RowTransform = (rows: LayoutLine[], map: readonly VisualRow[] | undefined) => LayoutLine[];

/** The private layout members the editor has in one of pi-tui's versions. */
export interface EditorLayoutInternals {
	layoutText?: (width: number) => LayoutLine[];
	buildVisualLineMap?: (width: number) => readonly VisualRow[];
	getVisualLayout?: (width: number) => VisualLayout;
	layoutRows?: (layout: VisualLayout, start: number, end: number, cursorRow: number) => LayoutLine[];
}

/**
 * Wrap the editor's layout output with `transform`. The wrapper is an own property, like the
 * editor's own fields, and unwinds only when it is still the outermost wrapper; a wrapper below a
 * stale one becomes inert instead of restoring over it. Returns undefined when the editor exposes
 * neither layout method.
 */
export function wrapEditorLayout(editor: Editor, transform: RowTransform): (() => void) | undefined {
	const e = editor as unknown as EditorLayoutInternals;

	if (typeof e.layoutRows === "function") {
		const layoutRows = e.layoutRows;
		const own = Object.hasOwn(e, "layoutRows");
		let active = true;
		const wrapped = function (this: EditorLayoutInternals, layout: VisualLayout, start: number, end: number, cursorRow: number): LayoutLine[] {
			const rows = layoutRows.call(this, layout, start, end, cursorRow);
			if (!active) return rows;
			const map = layout.rows.slice(start, Math.min(end, layout.rows.length));
			return transform(rows, map);
		};
		e.layoutRows = wrapped;
		return () => {
			active = false;
			if (e.layoutRows !== wrapped) return;
			if (own) e.layoutRows = layoutRows;
			else delete e.layoutRows;
		};
	}

	if (typeof e.layoutText !== "function") return undefined;
	const layout = e.layoutText;
	const lineMap = e.buildVisualLineMap;
	const own = Object.hasOwn(e, "layoutText");
	let active = true;
	const wrapped = function (this: EditorLayoutInternals, width: number): LayoutLine[] {
		const rows = layout.call(this, width);
		if (!active) return rows;
		const map = typeof lineMap === "function" ? lineMap.call(this, width) : undefined;
		return transform(rows, map);
	};
	e.layoutText = wrapped;
	return () => {
		active = false;
		if (e.layoutText !== wrapped) return;
		if (own) e.layoutText = layout;
		else delete e.layoutText;
	};
}
