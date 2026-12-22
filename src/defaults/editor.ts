/**
 * The private `Editor` members neo-pi's prompt motions and prompt visual mode read. pi-tui's
 * `Editor` keeps them out of its types because they serve its own keys, so `prompt.ts` checks
 * them before use and `prompt-visual.ts` draws the range only when they are there.
 */

import type { EditorLayoutInternals, LayoutLine } from "../host/editor-layout.ts";

export type { LayoutLine } from "../host/editor-layout.ts";

export interface EditorInternals extends EditorLayoutInternals {
	state: { lines: string[]; cursorLine: number; cursorCol: number };
	lastAction?: string | null;
	onChange?: (text: string) => void;
	getText(): string;
	exitHistoryBrowsing(): void;
	pushUndoSnapshot(): void;
	moveCursor(deltaLine: number, deltaCol: number): void;
	moveWordForwards(): void;
	moveWordBackwards(): void;
	moveToLineStart(): void;
	moveToLineEnd(): void;
	deleteToEndOfLine(): void;
	undo(): void;
	segment(text: string, mode: "grapheme"): Iterable<{ segment: string; index: number }>;
	setCursorCol?(col: number): void;
}
