/**
 * Which transcript components are cells, and what each offers. Any extension can register a
 * component prototype; neo-pi gives its instances the right-click action menu.
 *
 * The registry lives on `globalThis`; see docs/architecture.md, "State on globalThis". Importing
 * this file has no side effects.
 */

import type { Component } from "@earendil-works/pi-tui";
import { sharedState } from "../core/global.ts";

export interface CellAction {
	/**
	 * The action id, which is the last part of the neo-pi command that performs it: `copy`
	 * for `cell.copy`. A key finds the action by it; an action without one is offered in
	 * the menu only.
	 */
	id?: string;
	label: string;
	/** Performs the action and returns the confirmation to flash. */
	run(): Promise<string>;
}

export interface CellType {
	/** Names the cell in the menu caption and the "nothing to do" notice. */
	kind: string;
	/**
	 * Actions for one instance, from what the kind offers: the built-in kinds build them with
	 * `cellActions`, which adds what extensions registered for the kind with `registerCellAction`.
	 * Empty means no menu.
	 */
	actions(cell: Component): CellAction[];
	/**
	 * Where the menu opens relative to its anchor row; default `below`. Use `above` for cells that
	 * draw terminal images under their first row: kitty places images over text, so a menu
	 * drawn on those rows would be hidden. Falls back to below when there is no room above.
	 */
	menu?: "above" | "below";
	/**
	 * Expand or collapse the cell, and what it folds. With `row`, the row inside the cell the
	 * caret is on: the kind toggles the foldable item there, and the cell itself when the row is
	 * on none. Returns whether it toggled an item, so a caller knows the cell stayed as it was.
	 * A key and a click go through the same code, so they always agree.
	 */
	toggle?(cell: Component, row?: number): boolean;
}

type Patch = (proto: object, type: CellType) => void;

interface Registry {
	types: Map<object, CellType>;
	/** Set by neo-pi; absent until it loads. */
	patch?: Patch;
}

const REGISTRY = Symbol.for("neo-pi.cells.registry");

function registry(): Registry {
	return sharedState<Registry>(REGISTRY, () => ({ types: new Map() }));
}

/**
 * Make instances of `proto` cells. Registering the same prototype again replaces its type, so
 * a reloaded extension re-registers rather than stacking. The innermost cell under the pointer or
 * the cursor gets the menu, so cells nested in other cells (a diagram in a message) work as
 * expected.
 */
export function registerCell(proto: object, type: CellType): void {
	const reg = registry();
	reg.types.set(proto, type);
	reg.patch?.(proto, type);
}

/** For neo-pi: patch every registered prototype now, and each one registered later. */
export function onCellRegistered(patch: Patch): void {
	const reg = registry();
	reg.patch = patch;
	for (const [proto, type] of reg.types) patch(proto, type);
}

/** The type registered for `cell`, or for the nearest prototype above it. */
export function cellTypeOf(cell: Component): CellType | undefined {
	const { types } = registry();
	for (let proto = Object.getPrototypeOf(cell); proto; proto = Object.getPrototypeOf(proto)) {
		const type = types.get(proto);
		if (type) return type;
	}
	return undefined;
}
