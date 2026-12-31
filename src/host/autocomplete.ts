/**
 * Keeps pi's autocomplete menu in step with the prompt, in the two places where pi leaves it open.
 *
 * Another context takes the keys: the menu keeps drawing under the prompt after escape takes them
 * to the session, and a request still in flight opens it there. Its keys (enter, tab, arrows) then
 * go to the session, not the menu, while the menu stays open over text that neo-pi's normal-mode
 * edits change. pi closes the menu on its own escape; `closeAutocomplete` does the same when neo-pi
 * moves the keys away.
 *
 * A key deletes more than one character: pi asks for new items after a typed or deleted character,
 * but not after a deleted word or line, a yank or an undo, so the menu stays open over text that is
 * gone. `installAutocompleteRefresh` asks after those too, as pi does for a character.
 */

import type { Editor } from "@earendil-works/pi-tui";
import { patch } from "../patch/patch.ts";
import { editorHandleInput } from "../patch/targets.ts";

/** Private `Editor` member: aborts a request in flight and clears the menu. */
interface AutocompleteInternals {
	cancelAutocomplete?: () => void;
}

export function closeAutocomplete(editor: Editor): void {
	(editor as unknown as AutocompleteInternals).cancelAutocomplete?.();
}

/** Patched on the prototype, at load: it reaches the prompt, an extension's editor and pi's dialogs, in both TUI modes. */
export function installAutocompleteRefresh(): void {
	patch(editorHandleInput, {
		owner: "neo-pi.autocomplete",
		around(next, data) {
			if (!this.autocompleteState) return next.call(this, data);
			const before = this.getText();
			next.call(this, data);
			// After a key that pi asked for itself, this request replaces that one before it reaches the provider.
			if (this.autocompleteState && this.getText() !== before) this.updateAutocomplete();
		},
	});
}
