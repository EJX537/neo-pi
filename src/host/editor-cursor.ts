/**
 * One cursor on screen: pi's prompt keeps focus in every context, so it would draw its cursor
 * even while the session log is where keys go. While `shown()` is false, the editor's layout rows
 * lose their cursor position, which pi's editor, and an extension that draws its rows
 * elsewhere, draw the cursor from. `hasCursor` stays, so the editor still scrolls to the cursor's row.
 *
 * Wraps the editor's private layout methods as own properties. Returns undefined when the
 * editor has none, so the caller can report that the cursor is not gated.
 */

import type { Editor } from "@earendil-works/pi-tui";
import { wrapEditorLayout } from "./editor-layout.ts";

/**
 * Hide `editor`'s cursor while `shown()` is false. The returned function removes the wrapper;
 * undefined when pi-tui's `Editor` exposes no layout to wrap.
 */
export function gateEditorCursor(editor: Editor, shown: () => boolean): (() => void) | undefined {
	return wrapEditorLayout(editor, (rows) =>
		shown() ? rows : rows.map((row) => (row.cursorPos === undefined ? row : { ...row, cursorPos: undefined })),
	);
}
