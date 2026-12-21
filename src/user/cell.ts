/**
 * The user-cell renderer hook: one extension supplies the rows a user message draws, and neo-pi
 * owns the one patch on pi's `UserMessageComponent.render` that calls it.
 *
 * neo-pi owns that one layer: it calls the renderer, or pi's own `render` when no renderer is
 * registered, and the actions layer draws nothing on the cell. A renderer thus controls the
 * cell's rows, and with none registered pi draws user messages as it always has.
 *
 * The hook lives on `globalThis`; see docs/architecture.md, "State on globalThis". One renderer
 * at a time: registering again replaces it.
 */

import type { Theme, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import type { ContentColumns } from "../copy/protocol/index.ts";
import { sharedState } from "../core/global.ts";

/** What a renderer draws for one user message, and the columns its text sits in. */
export interface UserCellDraw {
	/** The rows, as `render` returns them. */
	readonly rows: readonly string[];
	/**
	 * The display columns of row `line` that hold the message, in the shape the copy protocol uses
	 * (`SELECTION_COLUMNS` in `neo-pi/copy`): a selection neither highlights nor copies the frame
	 * outside them. `rendered` is the whole frame as drawn. Left out, or undefined for a row,
	 * neo-pi answers from where the message's text was drawn.
	 */
	columns?(line: number, rendered: readonly string[]): ContentColumns | undefined;
}

/**
 * Draws one user message. `theme` is the UI session's theme, undefined before a session starts.
 * Return undefined to leave that message to pi.
 */
export type UserCellRenderer = (cell: UserMessageComponent, width: number, theme: Theme | undefined) => UserCellDraw | undefined;

interface Hook {
	renderer?: UserCellRenderer;
	/** The UI session's theme, captured at `session_start`: the layer outlives the session. */
	theme?: Theme;
}

const HOOK = Symbol.for("neo-pi.user-cell.renderer");

function hook(): Hook {
	return sharedState<Hook>(HOOK, () => ({}));
}

/**
 * Draw user messages with `renderer` from now on. The returned function clears the hook while
 * `renderer` is still the one set, which puts pi's own drawing back.
 */
export function registerUserCellRenderer(renderer: UserCellRenderer): () => void {
	const shared = hook();
	shared.renderer = renderer;
	return () => dropUserCellRenderer(renderer);
}

/** The registered renderer; undefined means pi draws user messages itself. */
export function userCellRenderer(): UserCellRenderer | undefined {
	return hook().renderer;
}

/** Remove `renderer`, unless a newer registration replaced it. */
export function dropUserCellRenderer(renderer: UserCellRenderer): void {
	const shared = hook();
	if (shared.renderer === renderer) shared.renderer = undefined;
}

/** The theme a renderer draws in: the last UI session's, shared by every module copy. */
export function userCellTheme(): Theme | undefined {
	return hook().theme;
}

export function setUserCellTheme(theme: Theme | undefined): void {
	hook().theme = theme;
}
