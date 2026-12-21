/**
 * Running pi's own commands from a key: a slash command, as the prompt would submit it, and an app
 * action, as its key would. Both take the editor, which holds pi's handlers, and both report
 * whether pi had one.
 */

import type { AppKeybinding } from "@earendil-works/pi-coding-agent";
import type { Editor } from "@earendil-works/pi-tui";

/**
 * Run one of pi's slash commands (`/reload`, `/scoped-models`) as if submitted from the prompt,
 * keeping whatever the prompt held: pi clears it while handling the command. False when the
 * editor has no submit handler yet.
 */
export function runSlash(editor: Editor | undefined, command: string): boolean {
	const submit = (editor as (Editor & { onSubmit?: (text: string) => unknown }) | undefined)?.onSubmit;
	if (!editor || typeof submit !== "function") return false;
	const draft = editor.getText();
	const cursor = editor.getCursor();
	const restore = () => {
		if (draft === "" || editor.getText() !== "") return;
		editor.setText(draft);
		const internals = editor as unknown as { state?: { cursorLine: number; cursorCol: number } };
		if (internals.state) Object.assign(internals.state, { cursorLine: cursor.line, cursorCol: cursor.col });
	};
	const result = submit.call(editor, command);
	restore(); // pi clears the prompt synchronously before its first await
	if (result instanceof Promise) void result.finally(restore);
	return true;
}

/** Run a pi app action, such as `app.session.tree`, as its key would. False when pi has no handler for it. */
export function runAction(editor: Editor | undefined, action: AppKeybinding): boolean {
	// pi copies its app handlers onto every CustomEditor (interactive-mode.js, setEditorComponent).
	// Interrupt prefers the dynamic `onEscape`, which pi swaps during retries and compaction.
	const app = editor as (Editor & { onEscape?: () => void; actionHandlers?: Map<string, () => void> }) | undefined;
	const handler = action === "app.interrupt" ? (app?.onEscape ?? app?.actionHandlers?.get(action)) : app?.actionHandlers?.get(action);
	handler?.();
	return handler !== undefined;
}
