/**
 * What the cell menu and its mouse press share: the live UI (its theme), the innermost cell that
 * saw the right-button press being dispatched, and the menu that is open.
 *
 * On globalThis because pi-patch layers are process-wide: every module copy (after `/reload`,
 * or loaded by an in-process child session) re-registers them, and they must all read the one UI
 * session's state rather than a copy that never saw `session_start`.
 */

import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { sharedState } from "../core/global.ts";

/** The open cell menu: what a key in the `menu.cell` context acts on. */
export interface OpenMenu {
	/** Move the selection by one chip, wrapping at the ends. */
	next(): void;
	previous(): void;
	/** Run the selected action and close the menu. */
	pick(): void;
	/** Close without running anything. */
	close(): void;
}

export interface State {
	ui: ExtensionUIContext | undefined;
	/** The fullscreen renderer that dispatched the last pointer event, for the cell's place on screen. */
	tui: object | undefined;
	/** Innermost registered cell that saw the right-button press being dispatched. */
	pressed: Component | undefined;
	/** The open cell menu; undefined when none is open. */
	menu: OpenMenu | undefined;
	/** Close the open cell menu; undefined when none is open. */
	closeMenu: (() => void) | undefined;
}

const STATE = Symbol.for("pi-neo-pi/actions-state");

export const state: State = sharedState<State>(STATE, () => ({
	ui: undefined,
	tui: undefined,
	pressed: undefined,
	menu: undefined,
	closeMenu: undefined,
}));
