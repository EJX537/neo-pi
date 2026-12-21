import type { Component, Editor } from "@earendil-works/pi-tui";
import { decodePrintableKey, getKeybindings, type Keybinding, parseKey } from "@earendil-works/pi-tui";

const PASTE_START = "\x1b[200~";

/** pi's editor actions that change the prompt's text, as opposed to moving its cursor. */
const EDITING_ACTIONS: Keybinding[] = [
	"tui.editor.deleteCharBackward",
	"tui.editor.deleteCharForward",
	"tui.editor.deleteWordBackward",
	"tui.editor.deleteWordForward",
	"tui.editor.deleteToLineStart",
	"tui.editor.deleteToLineEnd",
	"tui.editor.yank",
	"tui.editor.yankPop",
	"tui.editor.undo",
	"tui.input.newLine",
	"tui.input.submit",
	"tui.input.tab",
];

export const isPaste = (data: string) => data.startsWith(PASTE_START);

/**
 * The key id bindings are written in, or undefined for input pi cannot name as one key.
 * A printable key is its character, so `G` and `?` match however the terminal encodes them:
 * Kitty sends shift+g where a legacy terminal sends `G`. The space bar stays `space`.
 */
export function keyOf(data: string): string | undefined {
	const printable = decodePrintableKey(data);
	if (printable !== undefined && printable !== " ") return printable;
	return parseKey(data) ?? (data.length === 1 && data >= " " ? data : undefined);
}

/**
 * Whether input would change the prompt's text if pi's editor got it: printable input (including
 * shift+space) or a key bound to one of pi's editing actions under the user's keybindings.
 */
export function editsText(data: string): boolean {
	if (decodePrintableKey(data) !== undefined || (data.length === 1 && data >= " " && data !== "\x7f")) return true;
	const keybindings = getKeybindings();
	return EDITING_ACTIONS.some((action) => keybindings.matches(data, action));
}

/** pi copies its app handlers onto the main editor, which a dialog's editor lacks. */
export function isMainEditor(component: Component | null | undefined): component is Editor {
	return (component as { actionHandlers?: unknown } | null | undefined)?.actionHandlers instanceof Map;
}
