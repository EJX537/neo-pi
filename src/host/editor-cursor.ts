/**
 * One cursor on screen: pi's prompt keeps focus in every context, so it would draw its cursor
 * even while the session log is where keys go. While `shown()` is false, the editor's layout rows
 * lose their cursor position, which both pi's editor and input-enhanced's frame draw the cursor
 * from. `hasCursor` stays, so the editor still scrolls to the cursor's row.
 *
 * Wraps the editor's private `layoutText` as an own property. Returns undefined when the
 * editor has none, so the caller can report that the cursor is not gated.
 */

import type { Editor } from "@earendil-works/pi-tui";

interface LayoutLine {
	text: string;
	hasCursor: boolean;
	cursorPos?: number;
}

interface LayoutInternals {
	layoutText?: (width: number) => LayoutLine[];
}

/**
 * Hide `editor`'s cursor while `shown()` is false. The returned function removes the wrapper;
 * undefined when pi-tui's `Editor` has no `layoutText` to wrap.
 */
export function gateEditorCursor(editor: Editor, shown: () => boolean): (() => void) | undefined {
	const e = editor as unknown as LayoutInternals;
	const layout = e.layoutText;
	if (typeof layout !== "function") return undefined;
	const own = Object.hasOwn(e, "layoutText");
	let active = true;
	const wrapped = function (this: LayoutInternals, width: number): LayoutLine[] {
		const rows = layout.call(this, width);
		if (!active || shown()) return rows;
		return rows.map((row) => (row.cursorPos === undefined ? row : { ...row, cursorPos: undefined }));
	};
	e.layoutText = wrapped;
	return () => {
		active = false; // a wrapper installed on top keeps calling this one: make it pass through
		if (e.layoutText !== wrapped) return;
		if (own) e.layoutText = layout;
		else delete e.layoutText;
	};
}
