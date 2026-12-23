/**
 * The layout tree: leaves are windows, and a split holds its children along one axis. Every split
 * is a pi `VStack` or `HStack`, so pi's own layout engine sizes the windows; this module only keeps
 * the tree and each node's options in step with its stack.
 *
 * A split that draws separators also holds one between each two children: a fixed one-cell child,
 * so the cells come off the windows' area and pi sizes the windows around them. A boundary next to
 * an edge (`isEdge`), a dock window in a column or a child sized to its content, holds none: pi's
 * dock draws no line above the prompt either.
 *
 * The dock's windows are hidden while a covering layout does not need them (`Mount.hidden`): their
 * entries carry pi's `visible` predicate, so a frame decides it without a new root.
 */

import { HStack, VStack, type Component } from "@earendil-works/pi-tui";
import { Separator } from "./separator.ts";
import { isDockBuf, state } from "./state.ts";
import type { Dir, Node, Sizing, SplitNode, Window, WinNode } from "./types.ts";

/** A child that shares its split evenly with its siblings. */
export const shared = (): Sizing => ({ basis: 0, grow: 1, shrink: 1, minSize: 1 });

/**
 * A child exactly `size` rows or columns long: resizing the split leaves it alone, and the rest of
 * the split goes to the child that grows.
 */
export const fixed = (size: number): Sizing => ({ basis: Math.max(1, Math.floor(size)), grow: 0, shrink: 0, minSize: 1 });

/** A child `size` long that takes whatever its siblings leave, and gives it back when they need it. */
export const growing = (size: number): Sizing => ({ basis: Math.max(1, Math.floor(size)), grow: 1, shrink: 1, minSize: 1 });

/**
 * A child as long as its content draws, and never shorter than `minSize`: pi's dock entries. It gives
 * rows back only when the split has too few; it never takes what its siblings leave.
 */
export const auto = (minSize: number): Sizing => ({ basis: "auto", grow: 0, shrink: 1, minSize });

/** Whether a node sizes itself to its content, so cells are spread among its siblings only. */
export const isAuto = (node: Node): boolean => node.sizing.basis === "auto";

/**
 * Whether `node` is an edge of `split` rather than part of its body: a child sized to its content, or
 * a dock window in a column, which stays a dock window when the user resized it to fixed cells. An
 * edge keeps its own cells and draws no separator, and no window lands between it and the screen's edge.
 */
export function isEdge(node: Node, split: SplitNode): boolean {
	return isAuto(node) || (split.dir === "col" && node.kind === "win" && isDockBuf(node.win.buf));
}

/**
 * Make the last child of `split` that is not an edge take whatever the split has left, when no
 * child grows: a close or a move can take away the one that did, and leave rows blank.
 */
export function regrow(split: SplitNode): void {
	const body = split.children.filter((child) => !isEdge(child, split));
	const last = body.at(-1);
	if (last === undefined || body.some((child) => child.sizing.grow > 0)) return;
	const basis = typeof last.sizing.basis === "number" ? last.sizing.basis : 1;
	last.sizing = growing(basis);
}

export function winNode(win: Window, sizing: Sizing = shared()): WinNode {
	return { kind: "win", win, sizing };
}

export function splitNode(dir: Dir, children: Node[], sizing: Sizing = shared()): SplitNode {
	const node: SplitNode = { kind: "split", dir, stack: dir === "row" ? new HStack() : new VStack(), children, sizing };
	for (const child of children) child.parent = node;
	syncStack(node);
	return node;
}

/** The component a node draws: a window's view, or a split's stack. */
export function componentOf(node: Node): Component | undefined {
	return node.kind === "split" ? node.stack : node.win.view;
}

/**
 * Whether `split` draws separators between its children: the nearest setting up its parents, which
 * `openLayout` gives a whole layout, else the user's own answer.
 */
export function separatorsOf(split: SplitNode): boolean {
	for (let at: SplitNode | undefined = split; at !== undefined; at = at.parent) {
		if (at.separators !== undefined) return at.separators;
	}
	return state().separators;
}

/** Whether a node is a window that opened with no separator beside it. */
const isBare = (node: Node): boolean => node.kind === "win" && node.win.bare === true;

/** Whether the boundary before child `index` of `split` holds a separator: neither side is an edge or bare. */
function separated(split: SplitNode, index: number): boolean {
	const before = split.children[index - 1];
	const after = split.children[index];
	return before !== undefined && after !== undefined && !isEdge(before, split) && !isEdge(after, split) && !isBare(before) && !isBare(after);
}

/** The cells a split gives up to the separators between its children. */
export function separatorCells(split: SplitNode): number {
	if (!separatorsOf(split)) return 0;
	let cells = 0;
	for (let index = 1; index < split.children.length; index++) if (separated(split, index)) cells++;
	return cells;
}

/**
 * Whether a node draws on this frame: a dock window is hidden while `Mount.hidden` says so, and the
 * prompt's window while `Mount.promptHidden` says so. Read at layout time, through pi's `visible`
 * predicate, so the window's buffer is the one it has then.
 */
export function drawn(node: Node): boolean {
	if (node.kind !== "win" || !isDockBuf(node.win.buf)) return true;
	const mount = state().mount;
	if (mount?.hidden() === true) return false;
	return !(node.win.buf === state().prompt && mount?.promptHidden() === true);
}

/** Rebuild a split's stack from its children, after the tree, a view or the separators changed. */
export function syncStack(split: SplitNode): void {
	split.stack.clear();
	const separators = separatorsOf(split) ? separatorsFor(split) : [];
	split.children.forEach((child, index) => {
		child.parent = split;
		const separator = separators[index - 1];
		if (separator !== undefined && separated(split, index)) {
			const before = split.children[index - 1] as Node;
			split.stack.addChild(separator, { ...fixed(1), visible: () => drawn(before) && drawn(child) });
		}
		const component = componentOf(child);
		if (component) split.stack.addChild(component, { ...child.sizing, visible: () => drawn(child) });
	});
}

/**
 * The separators of a split, one per boundary: kept from one layout to the next, so a frame keeps its
 * place. A boundary next to an `auto` child keeps its separator unused, so the others keep theirs.
 */
function separatorsFor(split: SplitNode): Separator[] {
	const count = Math.max(0, split.children.length - 1);
	const seps = (split.seps ??= []);
	while (seps.length < count) seps.push(new Separator(split));
	seps.length = count;
	return seps;
}

/** The window nodes of a subtree, in layout order. */
export function leaves(node: Node): WinNode[] {
	return node.kind === "win" ? [node] : node.children.flatMap(leaves);
}

/** The split nodes of a subtree, outermost first. */
export function splits(node: Node): SplitNode[] {
	return node.kind === "win" ? [] : [node, ...node.children.flatMap(splits)];
}

/** Lay every split of a subtree out again, separators included. */
export function resync(node: Node): void {
	for (const split of splits(node)) syncStack(split);
}

/** The separators whose last frame drew another extent than the layout has for them now. */
export function staleSeparators(node: Node): Component[] {
	return splits(node).flatMap((split) => split.seps?.filter((separator) => separator.stale()) ?? []);
}
