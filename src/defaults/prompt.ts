/**
 * Motions and edits on pi's prompt editor for normal mode in the input context. The private
 * `Editor` members they read are in `editor.ts`.
 *
 * pi-tui's horizontal moves and forward deletes wrap across lines at the line's ends; the
 * guards below keep them on the line, as vi does. The cursor is an insertion point, so in
 * normal mode it may sit just past the last character.
 */

import type { Editor } from "@earendil-works/pi-tui";
import type { EditorInternals } from "./editor.ts";

const METHODS: (keyof EditorInternals)[] = [
	"moveCursor",
	"moveWordForwards",
	"moveWordBackwards",
	"moveToLineStart",
	"moveToLineEnd",
	"deleteToEndOfLine",
	"undo",
	"getText",
	"exitHistoryBrowsing",
	"pushUndoSnapshot",
	"segment",
];

function internals(editor: Editor | undefined): EditorInternals {
	if (!editor) throw new Error("the prompt editor has not had focus yet");
	const e = editor as unknown as Partial<EditorInternals>;
	const missing: string[] = METHODS.filter((m) => typeof e[m] !== "function");
	if (!Array.isArray(e.state?.lines) || typeof e.state?.cursorCol !== "number") missing.push("state");
	if (missing.length > 0) throw new Error(`pi-tui's Editor no longer has ${missing.join(", ")}`);
	return e as EditorInternals;
}

const atLineStart = (e: EditorInternals) => e.state.cursorCol === 0;
const atLineEnd = (e: EditorInternals) => e.state.cursorCol >= (e.state.lines[e.state.cursorLine] ?? "").length;

/** Within the line: one left, one right, delete to the line end. */
export const left = (e: EditorInternals) => atLineStart(e) || e.moveCursor(0, -1);
export const right = (e: EditorInternals) => atLineEnd(e) || e.moveCursor(0, 1);

/**
 * Delete `count` characters from the cursor, within the line, as one undoable step: `3x` is undone
 * by one `u`, as in vim. pi's forward delete snapshots each character on its own.
 */
export function deleteChars(e: EditorInternals, count: number): void {
	const line = e.state.lines[e.state.cursorLine] ?? "";
	const col = e.state.cursorCol;
	if (col >= line.length) return;
	let end = col;
	let taken = 0;
	for (const { segment } of e.segment(line.slice(col), "grapheme")) {
		if (taken++ === count) break;
		end += segment.length;
	}
	// As pi's own edits do: leave history browsing, snapshot, and end typing coalescing, so the
	// next typed word is its own undo step.
	e.exitHistoryBrowsing();
	e.pushUndoSnapshot();
	e.lastAction = null;
	e.state.lines[e.state.cursorLine] = line.slice(0, col) + line.slice(end);
	e.onChange?.(e.getText());
}

export const deleteToLineEnd = (e: EditorInternals) => atLineEnd(e) || e.deleteToEndOfLine();

/** The prompt motions in normal mode, shared with the prompt's visual mode (`visual.ts`). */
export const promptMotionKeys: Record<string, string> = {
	h: "prompt.left",
	left: "prompt.left",
	l: "prompt.right",
	right: "prompt.right",
	k: "prompt.up",
	up: "prompt.up",
	j: "prompt.down",
	down: "prompt.down",
	w: "prompt.wordForward",
	b: "prompt.wordBackward",
	"0": "prompt.lineStart",
	$: "prompt.lineEnd",
};

/** `op` run `count` times. */
export const times =
	<T>(op: (arg: T) => unknown) =>
	(arg: T, count = 1): void => {
		for (let done = 0; done < count; done++) op(arg);
	};

/** Run one editor operation and repaint. */
export function onPrompt(editor: Editor | undefined, op: (e: EditorInternals, count?: number) => void, requestRender: () => void, count?: number): void {
	op(internals(editor), count);
	requestRender();
}
