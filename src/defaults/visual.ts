/**
 * The visual modes, entered from normal. What they select follows the context:
 *
 * | Key | Mode          | Context           | Selects                                | Acts with                    |
 * |-----|---------------|-------------------|----------------------------------------|------------------------------|
 * | `v` | `visual`      | `session.message` | characters, from the caret             | y copy                       |
 * | `v` | `visual`      | `input`           | characters of the prompt               | y copy, d/x delete, c change |
 * | `V` | `visualCells` | `session`         | a range of cells, from the cell cursor | y copy                       |
 * | `v` | `visual`      | `session`         | enters the message, then as above      |                              |
 *
 * Escape (or the key that entered) leaves for normal, or for the prompt's insert mode when a config
 * layer switched normal off. Whatever leaves a visual mode, its selection goes with it: the host
 * drops cell anchors on a mode change, and a subscriber below ends the prompt's.
 *
 * `y` copies without a selection too: the cell under the cursor in `session`, the whole message in
 * `session.message`, the prompt's text in `input:normal`. Every copy flashes the region it took (the
 * cells, the message, or the characters a visual range held) and names what it took in pi's flash,
 * or warns that it took nothing.
 */

import { copyToClipboard } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import type { Command, LayerBindings, PiHost } from "../api/index.ts";
import { subscribe } from "../api/index.ts";
import { cellText } from "../copy/index.ts";
import { cellMotionKeys, ensureCursor, SESSION } from "./cells.ts";
import { INPUT, INSERT, NORMAL, VISUAL } from "./ids.ts";
import {
	currentMessage,
	endVisual,
	enterMessage,
	leaveMessage,
	MESSAGE,
	messageMotionKeys,
	end as endMessage,
	selectedRows as messageRows,
	selectedText as messageText,
	startVisual,
} from "./message.ts";
import { promptMotionKeys } from "./prompt.ts";
import { deleteSelection, endPromptSelection, flashPromptRange, promptSelection, selectedText, startPromptSelection } from "./prompt-visual.ts";
import { sharedState } from "../core/global.ts";

export const VISUAL_CELLS = "visualCells";

/**
 * Writes copied text. Shared on globalThis (every module copy uses the same one) and replaceable,
 * so tests never touch the real clipboard.
 */
const CLIPBOARD = Symbol.for("pi.neo-pi.clipboard.v1");
export const clipboard = sharedState<{ write(text: string): Promise<void> }>(CLIPBOARD, () => ({
	write: (text: string) => copyToClipboard(text),
}));

/** How long a copied region keeps the flash tint. */
export const FLASH_TINT_MS = 300;
/** How long pi's flash names the copy. */
const FLASH_MS = 2000;

/** What the flash says a copy took: its lines, or its characters when it is one line. */
export function copyLabel(text: string): string {
	const lines = text.split("\n").length;
	if (lines > 1) return `Copied ${lines} lines`;
	const chars = [...text].length;
	return `Copied ${chars} ${chars === 1 ? "char" : "chars"}`;
}

/**
 * Write `text` to the clipboard, flash the region it came from (`flash`) and name the copy in pi's
 * flash. An empty copy says so and leaves the frame alone.
 */
async function copy(h: PiHost, text: string, flash: () => void): Promise<void> {
	if (text === "") return h.pi.ui.notify("neo-pi: nothing selected", "warning");
	await clipboard.write(text);
	flash();
	(h.tui as unknown as { flash?: (message: string, durationMs?: number) => void }).flash?.(copyLabel(text), FLASH_MS);
}

/**
 * What a cell copies: its source text, from the same copy layer a drag or `y` in the message uses,
 * so a code block gives its code and not its language rule and line numbers. A cell that declares
 * no source copies the rows pi drew.
 */
function cellSource(h: PiHost, cell: Component): string {
	const span = h.modes.contentSpan(cell);
	return (span && cellText(h.tui, span)) ?? h.modes.textOf(cell);
}

/** Copy `cells` as `V`+`y` over them does: their source text, blank-line separated. */
async function copyCells(h: PiHost, cells: readonly Component[]): Promise<void> {
	await copy(
		h,
		cells
			.map((cell) => cellSource(h, cell))
			.filter((text) => text !== "")
			.join("\n\n"),
		() => h.modes.flash(cells, FLASH_TINT_MS),
	);
}

/** Leave a visual mode for normal, or for the prompt's insert mode when a config layer switched it off. */
const leave = (h: PiHost) => h.modes.enter(h.modes.isOn(NORMAL) ? NORMAL : INSERT);

export const visualCommands: Record<string, Command<PiHost>> = {
	"visual.enter": {
		description: "Visual",
		run: (h) => {
			const { context } = h.position;
			if (context === SESSION) {
				// Text is selected in a message: go down to the caret and anchor there.
				if (!enterMessage(h)) return false;
				startVisual(h);
			} else if (context === MESSAGE) {
				startVisual(h);
			} else if (context === INPUT) {
				if (!h.editor) return false;
				h.modes.enter(VISUAL);
				startPromptSelection(h.editor, h.pi.ui.theme.getBgAnsi("selectedBg"), () => h.tui.requestRender());
			} else return false;
		},
	},
	"visual.cells.enter": {
		description: "Visual cells",
		run: (h) => {
			// `h.position` is a snapshot from before the key: read the context after leaving.
			if (h.position.context === MESSAGE) leaveMessage(h);
			else if (h.position.context !== SESSION) return false;
			if (!ensureCursor(h)) return false;
			h.modes.enter(VISUAL_CELLS);
			h.modes.setAnchor();
		},
	},
	"visual.leave": {
		description: "Leave visual",
		run: (h) => (h.position.context === MESSAGE ? endVisual(h) : leave(h)),
	},

	// session, normal: the cell under the cursor
	"session.copy": {
		description: "Copy cell",
		run: async (h) => {
			if (!ensureCursor(h)) return;
			await copyCells(h, h.modes.selection());
		},
	},

	// session.message, normal: the whole message
	"message.copy": {
		description: "Copy message",
		run: async (h) => {
			const message = currentMessage();
			if (!message) return;
			await copy(h, cellSource(h, message), () => h.modes.flash([message], FLASH_TINT_MS));
		},
	},

	// input, normal: the prompt's text
	"prompt.copy": {
		description: "Copy prompt",
		run: async (h) => {
			const editor = h.editor;
			await copy(h, editor?.getText() ?? "", () => editor && h.modes.flash([editor], FLASH_TINT_MS));
		},
	},

	// session.message: characters, from the caret
	"visual.message.copy": {
		description: "Copy",
		run: async (h) => {
			// Read the range before leaving visual: leaving takes pi's selection back to the caret.
			const text = messageText(h);
			const rows = messageRows(h);
			endVisual(h);
			await copy(h, text, () => h.modes.flashText(rows, FLASH_TINT_MS));
		},
	},

	// session, visualCells: a range of cells
	"visual.cells.copy": {
		description: "Copy",
		run: async (h) => {
			const cells = h.modes.selection();
			leave(h);
			await copyCells(h, cells);
		},
	},

	// input: characters
	"visual.prompt.copy": {
		description: "Copy",
		run: async (h) => {
			const editor = h.editor;
			const text = editor ? selectedText(editor) : "";
			const range = promptSelection(editor);
			leave(h);
			await copy(h, text, () => {
				if (editor && range) flashPromptRange(editor, range, h.modes.flashBackground(), FLASH_TINT_MS, () => h.tui.requestRender());
			});
		},
	},
	"visual.prompt.delete": {
		description: "Delete",
		run: (h) => {
			if (h.editor) deleteSelection(h.editor);
			leave(h);
			h.tui.requestRender();
		},
	},
	"visual.prompt.change": {
		description: "Change",
		run: (h) => {
			if (h.editor) deleteSelection(h.editor);
			h.modes.enter(INSERT);
			h.tui.requestRender();
		},
	},
};

export const visualBindings: LayerBindings = {
	[`${SESSION}:${NORMAL}`]: { v: "visual.enter", V: "visual.cells.enter", y: "session.copy" },
	[`${MESSAGE}:${NORMAL}`]: { v: "visual.enter", V: "visual.cells.enter", y: "message.copy" },
	[`${INPUT}:${NORMAL}`]: { v: "visual.enter", y: "prompt.copy" },
	// Common to every visual mode; each context's own visual scope below wins over these.
	[`*:${VISUAL}`]: { escape: "visual.leave", v: "visual.leave" },
	[`*:${VISUAL_CELLS}`]: { escape: "visual.leave", V: "visual.leave" },
	// Characters in the message: the caret's motions extend the range.
	[`${MESSAGE}:${VISUAL}`]: {
		...messageMotionKeys,
		o: "message.swap",
		escape: "visual.leave",
		v: "visual.leave",
		V: "visual.cells.enter",
		y: "visual.message.copy",
	},
	// A range of cells: the cell motions the session's normal mode binds, and `y` copies the range.
	[`${SESSION}:${VISUAL_CELLS}`]: {
		...cellMotionKeys,
		y: "visual.cells.copy",
	},
	[`${INPUT}:${VISUAL}`]: {
		...promptMotionKeys,
		// `input:*` binds escape too, and comes before `*:visual` in the lookup: bind it here.
		escape: "visual.leave",
		v: "visual.leave",
		y: "visual.prompt.copy",
		d: "visual.prompt.delete",
		x: "visual.prompt.delete",
		c: "visual.prompt.change",
	},
};

/** End each text selection when its context leaves visual mode by any path (escape, focus, a command). */
export function endSelectionsOnLeave(): () => void {
	return subscribe((state) => {
		const visualIn = state?.position.mode === VISUAL ? state.position.context : undefined;
		if (visualIn !== INPUT) endPromptSelection();
		// The caret lives only in the message context; leaving it any way (a focus command, pi
		// moving focus) ends it.
		if (state?.position.context !== MESSAGE) endMessage();
	});
}
