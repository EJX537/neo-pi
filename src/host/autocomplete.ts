/**
 * Closes pi's autocomplete menu when the prompt loses the keys to another context.
 *
 * The menu keeps drawing under the prompt after escape takes the keys to the session, and a
 * request still in flight opens it there. Its keys (enter, tab, arrows) then go to the session,
 * not the menu, while the menu stays open over text that neo-pi's normal-mode edits change. pi
 * closes the menu on its own escape; this does the same when neo-pi moves the keys away.
 */

import type { Editor } from "@earendil-works/pi-tui";

/** Private `Editor` member: aborts a request in flight and clears the menu. */
interface AutocompleteInternals {
	cancelAutocomplete?: () => void;
}

export function closeAutocomplete(editor: Editor): void {
	(editor as unknown as AutocompleteInternals).cancelAutocomplete?.();
}
