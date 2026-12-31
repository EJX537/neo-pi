/**
 * Windows: open one, close it, move between them, move them about, resize them, and change the
 * buffer a window shows. The split tree (`tree.ts`) gives each window its area and pi's layout
 * engine does the arithmetic; sizes and neighbours are read back from the last painted frame, so a
 * resize moves exactly the cells asked for and `ctrl+w h` finds the window really on the left.
 *
 * The current window decides the current context: `setCurrentWin` gives its buffer's context
 * pi's focus through neo-pi's host, and the surface that comes with it keeps it there while pi's
 * own focus stays in the prompt.
 */

import { ScrollView, type Component } from "@earendil-works/pi-tui";
import { registry } from "../core/registry.ts";
import { isMainEditor } from "../host/keys.ts";
import { getModes } from "../host/surfaces.ts";
import { emit } from "./events.ts";
import { Pane } from "./pane.ts";
import { perChild, requireSize, sizeIn } from "./size.ts";
import { detachFloats, dropFloat, floatRect, focusFloat, openFloat, rebuildFloatView, requireFloatConfig, unfocusFloat } from "./floats.ts";
import { floatOf, isAuxBuf, isBodyBuf, isDockBuf, isFloat, type Mount, type Rect, state } from "./state.ts";
import { ensureSurface } from "./surfaces.ts";
import { auto, drawn, fixed, isAuto, isEdge, leaves, regrow, resync, separatorCells, separatorsOf, shared, splitNode, syncStack, winNode } from "./tree.ts";
import type { Buf, Dir, FloatConfig, MoveConfig, Node, OpenConfig, Side, SplitConfig, SplitNode, Win, WinConfig, Window, WinNode } from "./types.ts";

/**
 * The windows: the tree's in layout order (left to right, top to bottom), then the floats in the
 * order they were opened. The last float draws on top.
 */
export function listWins(): Win[] {
	const s = state();
	const tree = s.tree;
	const wins: Win[] = tree
		? leaves(tree).map((node) => node.win)
		: s.sessionWin
			? [s.sessionWin as Win]
			: [];
	return [...wins, ...s.floats.map((entry) => entry.win)];
}

export function getCurrentWin(): Win | undefined {
	return state().current;
}

/**
 * Open `buf` in a new window: beside `config.win` (the current window by default) as a split, or
 * on its own as a float. The new window becomes current when `enter`. Splits nest: two windows of
 * the same axis share a split, and a split across the axis becomes a split inside the target's
 * place. A split throws outside fullscreen; a float needs no mount and draws only while one exists.
 */
export function openWin(buf: Buf, enter = true, config: OpenConfig): Win {
	const s = state();
	requireBuf(buf);
	requireContext(buf);
	if (isFloatOpen(config)) {
		requireFloatable(buf);
		requireUnshown(buf, undefined);
		return openFloat(buf, enter, config.float);
	}
	const mount = requireMount();
	if (!config?.split) throw new Error("neo-pi windows: openWin needs a split: left, right, above or below, or a float");
	if (config.size === "auto") {
		if (config.split === "left" || config.split === "right") throw new Error('neo-pi windows: openWin\'s size is "auto" for above and below only');
	} else if (config.size !== undefined) requireSize(config.size, "openWin's size");
	if (config.focusable !== undefined && typeof config.focusable !== "boolean") {
		throw new Error("neo-pi windows: openWin's focusable is true or false");
	}
	if (config.separator !== undefined && typeof config.separator !== "boolean") {
		throw new Error("neo-pi windows: openWin's separator is true or false");
	}
	const target = config.win ? requireWin(config.win) : (s.current ?? s.sessionWin);
	if (!target) throw new Error("neo-pi windows: there is no window to split");
	const targetNode = nodeOf(target);
	if (!targetNode) throw new Error(`neo-pi windows: window ${target.id} is not in the layout`);

	const win = createWindow(buf, heightHint(target, config));
	win.focusable = config.focusable ?? true;
	win.bare = config.separator === false;
	win.hugs = config.size === "auto";
	seat(winNode(win), targetNode, config);
	refresh();
	if (enter) setCurrentWin(win);
	return win;
}

/** Whether `config` names a float: `{ float: FloatConfig }`, rather than a split's options. */
function isFloatOpen(config: OpenConfig): config is { float: FloatConfig } {
	return typeof config === "object" && config !== null && (config as { float?: unknown }).float !== undefined;
}

/**
 * Seat `node` on the side `config.split` names of `targetNode`, the way neovim splits a window:
 * it takes half of the target's place, or the cells `config.size` names. `openWin` seats a window
 * it just made, `winMove` one that is already open.
 */
function seat(node: WinNode, targetNode: WinNode, config: SplitConfig): void {
	const s = state();
	const dir: Dir = config.split === "left" || config.split === "right" ? "row" : "col";
	prepare(node, dir);
	const before = config.split === "left" || config.split === "above";
	const area = extent(targetNode, dir);
	// A percentage takes its share of the target, which only a painted frame measures.
	const size = config.size === undefined || config.size === "auto" ? undefined : sizeIn(config.size, area);
	const parent = targetNode.parent;

	if (parent && parent.dir === dir) {
		const at = parent.children.indexOf(targetNode);
		if (isEdge(targetNode, parent) || docked(node, dir)) {
			// A dock window takes the rows its content draws, and a target that does has no cells of
			// its own to halve: the new window shares the other windows' cells instead.
			parent.children.splice(at + (before ? 0 : 1), 0, node);
			node.parent = parent;
			if (!fitSizing(node)) {
				node.sizing = size === undefined ? shared() : fixed(size);
				if (size === undefined) s.pending.add(parent);
			}
			syncStack(parent);
			return;
		}
		// Neovim adds a sibling: the new window takes the space next to the target, and the
		// target gives up half of it, with the separator the new window brings. Sizes come from
		// the painted frame, so they are exact. A dock window's cells are its own, and stay so.
		const sizes = parent.children.map((child) => (isEdge(child, parent) ? 0 : extent(child, dir)));
		if (sizes.every((each) => each !== undefined)) {
			const targetSize = sizes[at] as number;
			const { fresh, rest } = pairCells(targetSize, size, separatorsOf(parent) && !node.win.bare ? 1 : 0);
			(sizes as number[])[at] = rest;
			const insertAt = at + (before ? 0 : 1);
			parent.children.splice(insertAt, 0, node);
			node.parent = parent;
			(sizes as number[]).splice(insertAt, 0, fresh);
			materialize(parent, sizes as number[]);
			if (size !== undefined && node.sizing.grow > 0) {
				// A named size is the new window's, as across the axis: the target absorbs a resize.
				node.sizing = fixed(fresh);
				targetNode.sizing = shared();
				syncStack(parent);
			}
		} else {
			// Nothing has painted the split yet. A requested size still holds; without one the
			// split is evened out once a frame has measured it.
			node.sizing = size === undefined ? shared() : fixed(size);
			parent.children.splice(at + (before ? 0 : 1), 0, node);
			node.parent = parent;
			syncStack(parent);
			if (size === undefined) s.pending.add(parent);
		}
	} else {
		// Across the target's axis: the new split takes the target's place and holds both.
		const inherited = targetNode.sizing;
		const at = parent ? parent.children.indexOf(targetNode) : -1;
		const split = splitNode(dir, before ? [node, targetNode] : [targetNode, node], inherited);
		split.parent = parent;
		// A requested size holds unmeasured: the target keeps the cell that grows and absorbs the
		// rest. Without one the split is evened out once a frame has measured it.
		if (area === undefined) {
			node.sizing = size === undefined ? shared() : fixed(size);
			targetNode.sizing = shared();
		} else {
			// A named size is the new window's and the target takes the rest; without one each keeps
			// half. Whichever takes the rest absorbs a rounding, a dock and a resize.
			const { fresh, rest } = pairCells(area, size, separatorCells(split));
			// A content-sized window holds no cells, so the target is the one that grows.
			const sized = size !== undefined || before || node.win.hugs === true;
			node.sizing = sized ? fixed(fresh) : shared();
			targetNode.sizing = sized ? shared() : fixed(fresh);
		}
		// A dock window in a column takes the rows its content draws, whatever the halves were.
		fitSizing(node);
		fitSizing(targetNode);
		// The stack was built before the children knew their cells.
		syncStack(split);
		if (parent) {
			parent.children[at] = split;
			syncStack(parent);
		} else {
			s.tree = split;
		}
		if (area === undefined && size === undefined) s.pending.add(split);
	}
}

/** A `size` clamped so the window it comes from keeps at least one row or column. */
function clampSize(size: number, most: number): number {
	return Math.max(1, Math.min(Math.floor(size), Math.max(1, most)));
}

/** The new window's cells and the target's, for a split of `area` cells with `gap` separators. */
function pairCells(area: number, size: number | undefined, gap: number): { fresh: number; rest: number } {
	const fresh = clampSize(size ?? perChild(area, 2), area - 1 - gap);
	return { fresh, rest: Math.max(1, area - fresh - gap) };
}

/**
 * Give every child of `split` the cells in `sizes`: the last one keeps its own and takes what the
 * split has beyond them, a rounding or a terminal resize alike. An edge (`isEdge`), a dock window
 * in a column, keeps its sizing, and its entry in `sizes` is not read. The last child that is not a
 * dock window takes the rest, so a resized prompt keeps its rows when the terminal grows.
 */
function materialize(split: SplitNode, sizes: number[]): void {
	const body = split.children.filter((child) => !isEdge(child, split));
	const grower = body.findLast((child) => !isDockNode(child)) ?? body.at(-1);
	split.children.forEach((child, index) => {
		if (isEdge(child, split)) return;
		child.sizing = child === grower ? shared() : fixed(sizes[index] as number);
	});
	syncStack(split);
}

/**
 * Size a window about to join a split along `dir`: a dock window in a column takes its content's
 * rows, and a window that did so before takes an even share elsewhere, until its split sizes it.
 */
function prepare(node: WinNode, dir: Dir): void {
	if (docked(node, dir)) node.sizing = auto(dockMinSize(node.win.buf));
	else if (isAuto(node)) node.sizing = shared();
}

/** Whether `node` is a window that shows one of the dock's buffers. */
function isDockNode(node: Node): boolean {
	return node.kind === "win" && isDockBuf(node.win.buf);
}

/** Whether a split along `dir` sizes `node` to its content: a dock window or a `size: "auto"` one in a column. */
function docked(node: Node, dir: Dir): boolean {
	return dir === "col" && (isDockNode(node) || (node.kind === "win" && node.win.hugs === true));
}

/** The rows a dock buffer's window keeps at least: pi's own minimum for the prompt, none for the others. */
function dockMinSize(buf: Buf): number {
	return buf === state().prompt ? (state().mount?.promptMinSize ?? 1) : 0;
}

/**
 * Give `node` the sizing its place calls for: a dock window in a column is sized to its content, and
 * any other node that was sizes as its siblings do. True when `node` is sized to its content now.
 */
function fitSizing(node: Node): boolean {
	const parent = node.parent;
	if (node.kind === "win" && parent !== undefined && docked(node, parent.dir)) {
		node.sizing = auto(dockMinSize(node.win.buf));
		return true;
	}
	if (isAuto(node)) {
		node.sizing = shared();
		if (parent) state().pending.add(parent);
	}
	return false;
}

/**
 * Close a window. Its buffer stays, hidden, until it is shown again or deleted. False for the
 * last window, which never closes, and the session buffer's scroll view stays ready for the next
 * window that shows it.
 */
export function winClose(win: Win): boolean {
	const s = state();
	const closing = requireWin(win);
	// A float always closes: the guards below are about the tree, which a float is not part of.
	if (!isFloat(closing)) {
		// The tree keeps its last window: a float does not stand in for it.
		if (treeWins().length <= 1) return false;
		if (!nodeOf(closing)) return false;
		// The dock and auto-sized windows do not count: the last window of the body stays, so the log has a place.
		if (isBodyBuf(closing.buf) && bodyWins().length <= 1) return false;
	}
	const at = listWins().indexOf(closing);
	dropWin(closing);
	// The cursor stays where the window was, as in neovim: the window before it takes its place,
	// and the one after it when it came first. A listener may have closed those too.
	// A window `ctrl+w` passes over is not one to land on either, unless no other is left.
	// Only open windows can take it: a tree that is gone falls back to the session window, which
	// another path may have closed.
	const open = () => listWins().filter((win) => s.wins.get(win.id) === win);
	const before = open().slice(0, Math.max(0, at)).reverse();
	const heir =
		before.find((win) => win.focusable) ??
		open().find((win) => win.focusable) ??
		open()[Math.max(0, at - 1)] ??
		open()[0];
	if (!s.current && heir) setCurrentWin(heir);
	refresh();
	return true;
}

/**
 * The windows that show body buffers (not the dock's, not the auto-sized one, and no float): the
 * last of them never closes, and a float never stands in for it.
 */
export function bodyWins(): Win[] {
	return listWins().filter((win) => !isFloat(win) && isBodyBuf(win.buf));
}

/** The windows in the tree, in layout order: every open window but the floats. */
function treeWins(): Win[] {
	return listWins().filter((win) => !isFloat(win));
}

/**
 * The windows of `wins` that closing them in that order closes: `winClose` keeps the last window
 * in the tree and the last body window, and the counts it reads go down with each one it closes.
 * For a caller that must know beforehand what closing leaves on screen (`openLayout`).
 */
export function closingOf(wins: readonly Window[]): Window[] {
	let tree = treeWins().length;
	let body = bodyWins().length;
	const closes: Window[] = [];
	for (const win of wins) {
		if (isFloat(win)) {
			closes.push(win);
			continue;
		}
		const isBody = isBodyBuf(win.buf);
		if (tree <= 1 || !nodeOf(win) || (isBody && body <= 1)) continue;
		closes.push(win);
		tree--;
		if (isBody) body--;
	}
	return closes;
}

/**
 * Take `closing` out of the tree and out of the open set, past the last-window guard: leaving
 * fullscreen closes the session window even when it is the only one left. Its buffer stays.
 */
function dropWin(closing: Window): void {
	const s = state();
	if (s.current === closing) {
		emit("WinLeave", closing);
		s.current = undefined;
	}
	const node = nodeOf(closing);
	if (node) unseat(node);
	const float = floatOf(closing);
	if (float) dropFloat(float);
	s.wins.delete(closing.id);
	closing.view = undefined;
	closing.pane = undefined;
	emit("WinClosed", closing);
}

/** Show `buf` in `win`, replacing the buffer it showed. The old buffer stays, hidden. */
export function winSetBuf(win: Win, buf: Buf): void {
	const s = state();
	const shown = requireWin(win);
	const float = floatOf(shown);
	if (!float) requireMount();
	requireBuf(buf);
	requireContext(buf);
	if (shown.buf === buf) return;
	if (float) {
		requireFloatable(buf);
		requireUnshown(buf, shown);
		shown.buf = buf;
		rebuildFloatView(float);
	} else {
		// Work out the new view first: it can refuse, and a window that then kept neither buffer
		// would be worse than the throw.
		const view = viewFor(shown, buf, rectOf(shown)?.height ?? 1);
		shown.buf = buf;
		shown.view = view;
		const node = nodeOf(shown);
		if (node) fitSizing(node);
		if (node?.parent) syncStack(node.parent);
	}
	refresh();
	if (s.current !== shown) return;
	// The current window's buffer decides the context, as in `setCurrentWin`: a layout that closes
	// puts the log back in a window still current on one of its panes.
	assertContext(buf.context);
	focusFloat(shown);
	emit("BufEnter", buf);
}

/**
 * Make `win` current: its buffer's context becomes neo-pi's, and pi's focus goes there. The last
 * window cannot be unset; closing the current window moves the cursor to another one.
 */
export function setCurrentWin(win: Win): void {
	const s = state();
	const next = requireWin(win);
	requireContext(next.buf);
	// The window's buffer decides the context even when the window is already current: a reload
	// starts a host in the session context, and naming the window puts the buffer's back.
	if (s.current === next) {
		assertContext(next.buf.context);
		focusFloat(next);
		return;
	}
	const previous = s.current;
	if (previous) {
		// A float's overlay holds pi-tui's focus; leaving it gives the focus back to the surface's.
		unfocusFloat(previous);
		emit("WinLeave", previous);
	}
	s.current = next;
	assertContext(next.buf.context);
	focusFloat(next);
	emit("WinEnter", next);
	if (previous?.buf !== next.buf) emit("BufEnter", next.buf);
	s.mount?.tui.requestRender();
}

/**
 * Change a window's options, as `nvim_win_set_config` does: `focusable: false` makes `ctrl+w`
 * movement and cycling pass over it, while `setCurrentWin` still reaches it. Throws for a window that
 * is not open.
 */
export function winSetConfig(win: Win, config: WinConfig): void {
	const shown = requireWin(win);
	const entry = floatOf(shown);
	if (config?.focusable !== undefined && typeof config.focusable !== "boolean") {
		throw new Error("neo-pi windows: winSetConfig's focusable is true or false");
	}
	if (config?.float !== undefined) {
		if (!entry) throw new Error(`neo-pi windows: window ${shown.id} is not a float`);
		requireFloatConfig(config.float);
		const merged: FloatConfig = { ...entry.config, ...config.float };
		if (config.focusable !== undefined) merged.focusable = config.focusable;
		requireFloatConfig(merged);
		entry.config = merged;
		shown.focusable = merged.focusable ?? true;
		refresh();
	} else if (config?.focusable !== undefined) {
		shown.focusable = config.focusable;
		if (entry) entry.config = { ...entry.config, focusable: config.focusable };
	}
	if (entry && state().current === shown && !shown.focusable) unfocusFloat(shown);
}

/** Make `context` neo-pi's, with the surface that keeps it current while its window is. */
function assertContext(context: string): void {
	ensureSurface(context);
	getModes()?.focus(context);
}

/** Scroll `win` by `lines`, negative for up. Each window keeps its own scroll position. */
export function winScroll(win: Win, lines: number): void {
	const mount = requireMount();
	const view = requireWin(win).view;
	if (!(view instanceof ScrollView)) return;
	view.scrollBy(lines);
	mount.tui.requestRender();
}

/** The window showing `component`, for surfaces that need to know which context a view belongs to. */
export function windowOf(component: Component): Window | undefined {
	for (const win of state().wins.values()) if (win.view === component) return win;
	return undefined;
}

/** Move the cursor to the window nearest `side`; nothing happens when there is none. */
export function moveWin(side: Side): Win | undefined {
	const from = state().current;
	if (!from) return undefined;
	const rect = rectOf(from);
	if (!rect) {
		const fell = nodeMove(from, side);
		if (fell) setCurrentWin(fell);
		return fell;
	}
	const candidates = listWins().flatMap((win) => {
		// `ctrl+w h`, `j`, `k` and `l` move between the tree's windows and pass a float over.
		if (win === from || !win.focusable || isFloat(win)) return [];
		const other = rectOf(win);
		const offset = other ? offsetTo(rect, other, side) : undefined;
		return offset ? [{ win, ...offset }] : [];
	});
	// Windows that share rows (or columns) with the current one come first, as in vim.
	const aligned = candidates.filter((candidate) => candidate.aligned);
	const pool = (aligned.length > 0 ? aligned : candidates).sort((a, b) => a.away - b.away || a.across - b.across);
	const next = pool[0]?.win ?? nodeMove(from, side);
	if (next) setCurrentWin(next);
	return next;
}

/** The neighbour a split gives in `side`, for a frame that has not been painted since a change. */
function nodeMove(from: Win, side: Side): Win | undefined {
	const dir: Dir = side === "left" || side === "right" ? "row" : "col";
	const forward = side === "right" || side === "below";
	let child: Node | undefined = nodeOf(from);
	for (let parent = child?.parent; parent !== undefined && child !== undefined; parent = parent.parent) {
		if (parent.dir === dir) {
			const step = forward ? 1 : -1;
			for (let at = parent.children.indexOf(child) + step; at >= 0 && at < parent.children.length; at += step) {
				const inside = leaves(parent.children[at] as Node);
				const leaf = (forward ? inside : inside.reverse()).find((each) => each.win.focusable);
				if (leaf) return leaf.win;
			}
		}
		child = parent;
	}
	return undefined;
}

/** Move the cursor to the next focusable window in layout order, wrapping, as `ctrl+w w` does. */
export function cycleWin(): Win | undefined {
	const wins = listWins();
	const current = state().current;
	if (wins.length < 2 || !current) return undefined;
	const at = wins.indexOf(current);
	for (let step = 1; step < wins.length; step++) {
		const next = wins[(at + step) % wins.length] as Win;
		if (!next.focusable) continue;
		setCurrentWin(next);
		return next;
	}
	return undefined;
}

/**
 * Move `win` to a side of another window, as `nvim_win_set_config` takes `split`: it keeps its
 * buffer and its scroll position, and no window closes. With `config.win` it takes a share of that
 * window's place, as a new split does; without one it goes to the far edge of the screen at full
 * height or width, as `ctrl+w H`, `J`, `K` and `L` do. Throws outside fullscreen, for a window
 * that is not open, and for a window moved next to itself or inside itself.
 */
export function winMove(win: Win, config: MoveConfig): Win {
	const s = state();
	requireMount();
	const moving = requireWin(win);
	if (isFloat(moving)) throw new Error(`neo-pi windows: window ${moving.id} is a float, which has no place in the tree`);
	if (!config?.split) throw new Error("neo-pi windows: winMove needs a split: left, right, above or below");
	const node = nodeOf(moving);
	if (!node) throw new Error(`neo-pi windows: window ${moving.id} is not in the layout`);
	const target = config.win ? requireWin(config.win) : undefined;
	const targetNode = target ? nodeOf(target) : undefined;
	if (target === moving) throw new Error("neo-pi windows: a window cannot move next to itself");
	if (target && !targetNode) throw new Error(`neo-pi windows: window ${target.id} is not in the layout`);
	if (targetNode && isInside(node, targetNode)) {
		throw new Error(`neo-pi windows: window ${moving.id} holds window ${target?.id}`);
	}
	if (targetNode) {
		unseat(node);
		seat(node, targetNode, { split: config.split });
		refresh();
		return moving;
	}
	// To the far edge of the screen the window shares it with the others: alone in the tree it has
	// nothing to share with, and a float is no place in the tree. Moving it would leave no tree.
	if (treeWins().length < 2) return moving;
	const root = s.tree;
	const column =
		root !== undefined && root.kind === "split" && root.dir === "col" && root === node.parent && !isEdge(node, root)
			? root
			: undefined;
	const slot =
		column !== undefined && !column.children.some((child) => child !== node && !isEdge(child, column))
			? column.children.indexOf(node)
			: undefined;
	if (column !== undefined && slot !== undefined) {
		// Take the window out but leave the column: with no other body window in it, collapsing it
		// would lose which dock windows sit at the head and which at the tail.
		column.children.splice(slot, 1);
		node.parent = undefined;
	} else {
		unseat(node);
	}
	seatAtEdge(node, config.split, slot);
	refresh();
	return moving;
}

/**
 * Open a window on `buf` at the top of the body, inside the dock windows at the head: where a layout
 * puts the session log back when no body window is left to hold it.
 */
export function openAtBodyTop(buf: Buf): Win | undefined {
	const s = state();
	if (!s.mount || !s.tree) return undefined;
	const win = createWindow(buf, 0);
	const node = winNode(win);
	const root = s.tree;
	const column = root.kind === "split" && root.dir === "col" ? root : undefined;
	// With only dock windows left, the empty body sits after the ones at the head.
	const slot = column && !column.children.some((child) => !isEdge(child, column)) ? leadingEdges(column) : undefined;
	seatAtEdge(node, "above", slot);
	refresh();
	return win;
}

/** How many dock windows sit at the head of `column`: the prompt above the log counts, the status line does not. */
function leadingEdges(column: SplitNode): number {
	const trailing = (child: WinNode | SplitNode) =>
		child.kind === "win" && (child.win.buf === state().status || child.win.buf === state().footer || child.win.buf === state().autoBuf);
	const first = column.children.findIndex(trailing);
	return first < 0 ? column.children.length : first;
}

/**
 * Put `node` at the far edge of the screen, as `ctrl+w H`, `J`, `K` and `L` do: it spans the full
 * height (or width) there, and the windows it leaves behind share the rest evenly, as closing the
 * window and splitting the screen again would do.
 */
function seatAtEdge(node: WinNode, side: Side, slot?: number): void {
	const s = state();
	const rest = s.tree;
	if (!rest) return;
	const dir: Dir = side === "left" || side === "right" ? "row" : "col";
	const first = side === "left" || side === "above";
	prepare(node, dir);
	// The dock windows at the top and the bottom of the screen's column are its edges: a window
	// taken to the far edge lands inside them, and they keep the screen's full width. With no
	// other body window left, `slot` is the empty body's place between the head and tail edges.
	if (rest.kind === "split" && rest.dir === "col") {
		const lead = slot ?? rest.children.findIndex((child) => !isEdge(child, rest));
		const trail =
			slot !== undefined
				? rest.children.length - slot
				: rest.children.length - 1 - rest.children.findLastIndex((child) => !isEdge(child, rest));
		if (lead >= 0 && (slot !== undefined || lead + trail > 0)) {
			if (dir === "col") {
				rest.children.splice(first ? lead : rest.children.length - trail, 0, node);
				node.parent = rest;
				// Measured with the moved window back in, from its place on the last frame: the body
				// spans the rows it had before the move.
				spread(rest, bodyExtent(rest));
			} else {
				const body = rest.children.slice(lead, rest.children.length - trail);
				if (body.length === 0) {
					// The moved window is the whole body: the dock windows keep the screen's width.
					rest.children.splice(lead, 0, node);
					node.parent = rest;
					spread(rest, bodyExtent(rest));
				} else {
					seatBeside(rest, body, node, first);
				}
			}
			return;
		}
	}
	const split = rest.kind === "split" && rest.dir === dir ? rest : splitNode(dir, [rest]);
	node.parent = split;
	if (first) split.children.unshift(node);
	else split.children.push(node);
	if (rest !== split) {
		rest.sizing = shared();
		s.tree = split;
	}
	// The screen's extent along the axis, with the moved window back in from its last frame.
	spread(split, extent(split, dir));
}

/**
 * Seat `node` at the far left or right of `body`, the windows of `column` between its dock edges:
 * they become one row with `node`, in their place in the column, and the dock keeps its full width.
 */
function seatBeside(column: SplitNode, body: Node[], node: WinNode, first: boolean): void {
	const at = column.children.indexOf(body[0] as Node);
	const one = body.length === 1 ? (body[0] as Node) : undefined;
	const inner = one ?? splitNode("col", body);
	const total = extent(inner, "row");
	// The row is the column's whole body now, so it takes what the dock leaves.
	const row = inner.kind === "split" && inner.dir === "row" ? inner : splitNode("row", [inner]);
	row.sizing = shared();
	if (row !== inner) inner.sizing = shared();
	node.parent = row;
	if (first) row.children.unshift(node);
	else row.children.push(node);
	column.children.splice(at, body.length, row);
	row.parent = column;
	spread(row, total);
	syncStack(column);
}

/** The cells of `split` that are not its dock windows': what its other children share. */
function bodyExtent(split: SplitNode): number | undefined {
	const total = extent(split, split.dir);
	if (total === undefined) return undefined;
	let docked = 0;
	for (const child of split.children) {
		if (!isEdge(child, split)) continue;
		const cells = extent(child, split.dir);
		if (cells === undefined) return undefined;
		docked += cells;
	}
	return total - docked;
}

/**
 * Give the children of `split` that are not sized to their content an even share of `total`, its
 * cells less the dock windows': later, once a frame has measured it, when `total` is unknown.
 */
function spread(split: SplitNode, total: number | undefined): void {
	if (total === undefined) {
		// Nothing has painted the screen's extent: the split evens out once a frame measures it.
		state().pending.add(split);
		syncStack(split);
		return;
	}
	// The separators between the windows are cells of the screen's extent too.
	const room = Math.max(1, total - separatorCells(split));
	const count = split.children.filter((child) => !isEdge(child, split)).length;
	materialize(
		split,
		split.children.map(() => perChild(room, Math.max(1, count))),
	);
}

/**
 * Rotate the windows of the current split, as `ctrl+w r` does: each window takes the next one's
 * place and the last takes the first's, with its size and its scroll position, and the current
 * window stays current.
 */
export function rotateWin(): void {
	arrange((children) => [children[children.length - 1] as Node, ...children.slice(0, -1)]);
}

/**
 * Exchange the current window with the next one in its split, as `ctrl+w x` does: each keeps its
 * buffer and its scroll position and takes the other's place. The last window in a split exchanges
 * with the first.
 */
export function exchangeWin(): void {
	arrange((children, at) => {
		const next = (at + 1) % children.length;
		const swapped = [...children];
		swapped[at] = children[next] as Node;
		swapped[next] = children[at] as Node;
		return swapped;
	});
}

/** Reorder the current window's split, when it has siblings, and lay the tree out again. */
function arrange(reorder: (children: Node[], at: number) => Node[]): void {
	const current = state().current;
	const node = current && nodeOf(current);
	const parent = node?.parent;
	if (!node || !parent || parent.children.length < 2) return;
	const at = parent.children.indexOf(node);
	parent.children = reorder(parent.children, at);
	syncStack(parent);
	refresh();
}

/** Close every window but the current one, the dock windows, the auto-sized one and the floats, as `ctrl+w o` does. */
export function closeOtherWins(): void {
	const current = state().current;
	if (!current) return;
	for (const win of listWins()) if (win !== current && !isFloat(win) && isBodyBuf(win.buf)) winClose(win);
}

/** Give every split's children the same share of their axis, as `ctrl+w =` does. */
export function equalize(): void {
	const tree = state().tree;
	if (!tree) return;
	walk(tree, (node) => {
		if (node.kind === "split" && !evenOut(node)) state().pending.add(node);
	});
	refresh();
}

/**
 * Give a split's children equal cells, from the painted frame's sizes; false when a frame has not
 * measured it yet, in which case it stays pending until one has.
 */
function evenOut(split: SplitNode): boolean {
	// A dock window keeps the rows its content draws: the other children share the rest.
	const body = split.children.filter((child) => !isEdge(child, split));
	if (body.length === 0) return true;
	const sizes = body.map((child) => extent(child, split.dir));
	if (sizes.some((size) => size === undefined)) return false;
	const total = (sizes as number[]).reduce((sum, size) => sum + size, 0);
	const each = perChild(total, body.length);
	materialize(split, split.children.map(() => each));
	return true;
}

/** Give every pane the height of the window the frame just laid out; the panes whose height changed. */
export function settlePanes(): Component[] {
	return [...state().wins.values()].flatMap(({ pane }) => (pane?.settleHeight() ? [pane] : []));
}

/**
 * Whether a split draws separators between its children, as the user's `neo-pi.json` says. Every
 * split of the tree lays itself out again around them. A caller that wants one layout without
 * them gives `openLayout` its own answer instead.
 */
export function setWindowSeparators(on: boolean): void {
	const s = state();
	if (s.separators === on) return;
	s.separators = on;
	if (s.tree) resync(s.tree);
	refresh();
}

/** Even out the splits a frame had not measured when they were built; true when one changed. */
export function settle(): boolean {
	const pending = state().pending;
	if (pending.size === 0) return false;
	const inTree = new Set<Node>();
	const tree = state().tree;
	if (tree) walk(tree, (node) => inTree.add(node));
	let changed = false;
	for (const split of [...pending]) {
		// A split that left the tree is never measured again, so it waits no longer.
		if (!inTree.has(split)) {
			pending.delete(split);
			continue;
		}
		if (!evenOut(split)) continue;
		pending.delete(split);
		changed = true;
	}
	return changed;
}

/**
 * Grow (`amount` > 0) or shrink the current window along `axis` by that many cells, taking them
 * from the neighbouring window in the nearest split of the same axis. Nothing happens without one.
 * The resize keys run this.
 */
export function resizeCurrent(axis: Dir, amount: number): void {
	if (amount === 0) return;
	const current = state().current;
	const node = current && nodeOf(current);
	if (!node) return;
	let split = node.parent;
	while (split && split.dir !== axis) split = split.parent;
	if (!split || split.children.length < 2) return;
	const own = split.children.findIndex((child) => child === node || isInside(child, node));
	// The cells come from the nearest neighbour that has cells of its own: a dock window sized to
	// its content gives none.
	const neighbour = (step: number) => {
		for (let at = own + step; at >= 0 && at < split.children.length; at += step) {
			if (!isEdge(split.children[at] as Node, split)) return at;
		}
		return -1;
	};
	const other = neighbour(1) >= 0 ? neighbour(1) : neighbour(-1);
	if (other < 0) return;
	// `materialize` reads no size for an edge but the one being resized.
	const sizes = split.children.map((child, index) => (index === own || !isEdge(child, split) ? extent(child, axis) : 0));
	if (sizes.some((size) => size === undefined)) return;
	const first = sizes[own] as number;
	const second = sizes[other] as number;
	const wanted = Math.max(1, first + amount);
	const given = second - (wanted - first);
	const nextFirst = given < 1 ? first + (second - 1) : wanted;
	if (nextFirst === first || nextFirst < 1) return;
	(sizes as number[])[own] = nextFirst;
	(sizes as number[])[other] = second - (nextFirst - first);
	// A dock window the user resizes keeps the cells asked for, as any window does, and stays an
	// edge: `materialize` leaves it alone, so its cells are set here.
	const resized = split.children[own] as Node;
	if (isEdge(resized, split)) resized.sizing = fixed(nextFirst);
	materialize(split, sizes as number[]);
	refresh();
}

/** Lay the tree out again: pi reads the root it set, and the mount wraps it around the tree. */
export function refresh(): void {
	const mount = state().mount;
	if (!mount) return;
	mount.tui.setLayoutRoot(mount.root);
	mount.tui.requestRender();
}

/**
 * Throw the tree away, keeping the session window and every buffer: what leaving fullscreen does.
 * The next mount reattaches pi's new transcript scroll view to the session window.
 */
export function dropTree(): void {
	const s = state();
	const session = s.sessionWin;
	// The splits waiting for a frame are the tree's, and the tree goes with this call.
	s.pending.clear();
	// A float outlives the tree: its overlay comes off with the mount, and the next mount attaches it again.
	for (const win of [...s.wins.values()]) if (win !== session && !isFloat(win)) dropWin(win);
	detachFloats();
	if (!session) return;
	session.buf = s.session;
	session.view = undefined;
	s.wins.set(session.id, session);
	s.tree = winNode(session);
	// The session window is current again, and its context with it. A torn-down extension no longer
	// registers the context, and then no host is left to move inside it.
	if (registry().contexts.has(session.buf.context)) setCurrentWin(session);
	else s.current = session;
}

/** The window id 1: created with the first mount, and kept across them as every other window closes. */
export function createSessionWindow(): Window {
	const s = state();
	const win: Window = { id: s.nextWin++, buf: s.session, focusable: true };
	s.wins.set(win.id, win);
	s.sessionWin = win;
	return win;
}

/** pi's fullscreen layout, or a throw: layout.ts refuses a spec outside it too. */
export function requireMount(): Mount {
	const mount = state().mount;
	if (!mount) throw new Error("neo-pi windows: pi is not in fullscreen mode, where windows live");
	return mount;
}

/** `win` as the open window it is, or a throw. */
export function requireWin(win: Win): Window {
	const found = state().wins.get(win?.id ?? -1);
	if (!found || found !== win) throw new Error(`neo-pi windows: window ${win?.id} is not open`);
	return found;
}

/**
 * `buf` as the open buffer it is, or a throw. `where` names what named the buffer, for a spec that
 * walks a tree: the error then points at the leaf that named it.
 */
export function requireBuf(buf: Buf, where?: string): void {
	if (state().bufs.has(buf?.id ?? -1) && state().bufs.get(buf.id) === buf) return;
	const at = where === undefined ? `buffer ${buf?.id} is not open` : `${where} names buffer ${buf?.id}, which is not open`;
	throw new Error(`neo-pi windows: ${at}`);
}

/**
 * `buf` as the buffer whose context is registered, or a throw. `where` says the same as in `requireBuf`.
 * pi's own buffers always pass: at `session_shutdown` their contexts go before the extensions that load
 * after neo-pi close their views, and the log must still come back.
 */
export function requireContext(buf: Buf, where?: string): void {
	if (buf.owner === "pi" || registry().contexts.has(buf.context)) return;
	const at =
		where === undefined
			? `buffer ${buf.id} names context "${buf.context}", which is not registered`
			: `${where} names buffer ${buf.id} in context "${buf.context}", which is not registered`;
	throw new Error(`neo-pi windows: ${at}`);
}

/** A window showing `buf` with no place in the tree yet; openLayout adds its own nodes. */
export function createWindow(buf: Buf, hint: number): Window {
	const s = state();
	// Build the view first, as `winSetBuf` does: it can refuse, and a window registered before
	// then would stay open with no place in the tree.
	const win: Window = { id: s.nextWin, buf, focusable: true };
	win.view = viewFor(win, buf, hint);
	s.nextWin++;
	s.wins.set(win.id, win);
	return win;
}

/**
 * A window's view of `buf` in the tree: a component buffer's own component, which pi-tui lays out
 * as the window's child, or a pane of the window's own for a line buffer.
 */
function viewFor(win: Window, buf: Buf, hint: number): Component | undefined {
	const mount = state().mount;
	if (!mount) return undefined;
	if (buf.kind === "component") {
		requireUnshown(buf, win);
		win.pane = undefined;
		return buf.component;
	}
	const pane = new Pane(
		buf,
		hint,
		() => mount.tui.requestRender(),
		() => {
			if (state().wins.get(win.id) === win) setCurrentWin(win);
		},
		() => {
			const focused = mount.tui.getFocusedComponent();
			return focused !== null && focused !== undefined && !isMainEditor(focused) && windowOf(focused) === undefined;
		},
	);
	win.pane = pane;
	return pane.view;
}

/**
 * Throw when a component buffer is already shown in a window other than `win`: a component has one
 * parent, so it draws in one window at a time. A line buffer shows in any number of windows.
 */
function requireUnshown(buf: Buf, win: Window | undefined): void {
	if (buf.kind !== "component") return;
	const shown = [...state().wins.values()].find((other) => other !== win && other.buf === buf);
	if (shown) throw new Error(`neo-pi windows: buffer ${buf.id} holds a component, which is already shown in window ${shown.id}`);
}

/**
 * Throw for a buffer pi owns in a float: pi's views are layout nodes (a scroll view, the dock's
 * stacks) that only the tree lays out, and an overlay draws its component without a layout pass.
 */
function requireFloatable(buf: Buf): void {
	if (buf.owner === "pi") throw new Error(`neo-pi windows: pi owns buffer ${buf.id}, whose view only the tree lays out, not a float`);
}

/**
 * The tree a mount starts with: the session window above the status, prompt and footer windows, as
 * pi's root has its transcript above its dock. An extra auto-sized buffer, when set, sits above the
 * dock. The dock windows are new on every mount, and only the prompt's takes `ctrl+w` movement.
 */
export function defaultTree(session: Window): Node {
	const s = state();
	const dock = [s.status, s.prompt, s.footer].map((buf) => {
		const win = createWindow(buf, 1);
		win.focusable = buf === s.prompt;
		return winNode(win, auto(dockMinSize(buf)));
	});
	const children: Node[] = [winNode(session, shared())];
	if (s.autoBuf !== undefined) children.push(autoWinNode(s.autoBuf));
	children.push(...dock);
	return splitNode("col", children);
}

/** A window for the extra auto-sized buffer: content-sized, no rows when empty, skipped by `ctrl+w`. */
function autoWinNode(buf: Buf): WinNode {
	const win = createWindow(buf, 1);
	win.focusable = false;
	return winNode(win, auto(0));
}

/**
 * Give the default tree an extra auto-sized window above the dock, or take it away. The `msg`
 * view uses this so it takes 0 rows while empty and stays drawn while a cover hides the dock.
 */
export function setAutoBuffer(buf: Buf | undefined): void {
	const s = state();
	if (buf !== undefined) requireBuf(buf);
	if (s.autoBuf === buf) {
		if (buf !== undefined) ensureAutoWindow(buf);
		return;
	}
	const old = s.autoBuf;
	s.autoBuf = buf;
	if (!s.mount) return;
	if (old !== undefined) {
		for (const win of [...s.wins.values()]) {
			if (win.buf === old) winClose(win);
		}
	}
	if (buf !== undefined) ensureAutoWindow(buf);
	refresh();
}

/** Add the extra window next to the dock windows, wherever they sit in the live tree. */
function ensureAutoWindow(buf: Buf): void {
	const s = state();
	const tree = s.tree;
	if (tree === undefined) return;
	if ([...s.wins.values()].some((win) => win.buf === buf)) return;
	const node = autoWinNode(buf);
	const dock = leaves(tree).find((leaf) => isDockBuf(leaf.win.buf));
	if (dock?.parent !== undefined) {
		const parent = dock.parent;
		parent.children.splice(parent.children.indexOf(dock), 0, node);
		node.parent = parent;
		syncStack(parent);
		return;
	}
	if (tree.kind === "split") {
		tree.children.push(node);
		node.parent = tree;
		syncStack(tree);
		return;
	}
	const split = splitNode("col", [tree, node], tree.sizing);
	s.tree = split;
}

/** Rows for a new window's first frame, from the window it splits. */
function heightHint(target: Win, config: SplitConfig): number {
	const rect = rectOf(target);
	if (!rect) return 1;
	if (config.split === "left" || config.split === "right") return rect.height;
	if (config.size === "auto") return 1;
	const size = config.size === undefined ? undefined : sizeIn(config.size, rect.height);
	return size ?? perChild(rect.height, 2);
}

/**
 * Where `win` was on the last painted frame; layout.ts builds a spec against it. A float's place is
 * its overlay's bounds, from the same frame.
 */
export function rectOf(win: Win): Rect | undefined {
	const float = floatOf(win);
	if (float) return floatRect(float);
	const view = (win as Window).view;
	return view ? state().mount?.rects.get(view) : undefined;
}

/** The node `win` holds in the tree. */
export function nodeOf(win: Win): WinNode | undefined {
	const tree = state().tree;
	return tree ? leaves(tree).find((node) => node.win === win) : undefined;
}

/** How far `to` lies in `side` of `from`, and how far its centre is off the other axis. */
function offsetTo(from: Rect, to: Rect, side: Side): { away: number; across: number; aligned: boolean } | undefined {
	const rowOverlap = to.y < from.y + from.height && from.y < to.y + to.height;
	const colOverlap = to.x < from.x + from.width && from.x < to.x + to.width;
	const across = Math.abs(to.y + to.height / 2 - (from.y + from.height / 2));
	const acrossCol = Math.abs(to.x + to.width / 2 - (from.x + from.width / 2));
	switch (side) {
		case "left": {
			const away = from.x - (to.x + to.width);
			return away < 0 ? undefined : { away, across, aligned: rowOverlap };
		}
		case "right": {
			const away = to.x - (from.x + from.width);
			return away < 0 ? undefined : { away, across, aligned: rowOverlap };
		}
		case "above": {
			const away = from.y - (to.y + to.height);
			return away < 0 ? undefined : { away, across: acrossCol, aligned: colOverlap };
		}
		case "below": {
			const away = to.y - (from.y + from.height);
			return away < 0 ? undefined : { away, across: acrossCol, aligned: colOverlap };
		}
	}
}

/**
 * How many cells a subtree spans along `axis`, from the painted frame. A dock window hidden on this
 * frame spans none, so a subtree of hidden ones spans 0.
 */
function extent(node: Node, axis: Dir): number | undefined {
	const rects = leaves(node)
		.filter((leaf) => drawn(leaf))
		.map((leaf) => rectOf(leaf.win));
	if (rects.length === 0) return 0;
	if (rects.some((rect) => rect === undefined)) return undefined;
	let start = Number.POSITIVE_INFINITY;
	let end = Number.NEGATIVE_INFINITY;
	for (const rect of rects as Rect[]) {
		const from = axis === "row" ? rect.x : rect.y;
		const to = from + (axis === "row" ? rect.width : rect.height);
		start = Math.min(start, from);
		end = Math.max(end, to);
	}
	return end - start;
}

function isInside(node: Node, of: Node): boolean {
	return node === of || (node.kind === "split" && node.children.some((child) => isInside(child, of)));
}

function walk(node: Node, visit: (node: Node) => void): void {
	visit(node);
	if (node.kind === "split") for (const child of node.children) walk(child, visit);
}

/** Take `node` out of the tree with its window still open: the split it leaves collapses. */
function unseat(node: WinNode): void {
	const parent = node.parent;
	node.parent = undefined;
	if (!parent) {
		// The window was the whole tree: nothing is left to lay out until it is seated again.
		state().tree = undefined;
		return;
	}
	parent.children.splice(parent.children.indexOf(node), 1);
	collapse(parent);
}

/**
 * A split left with one child is that child: neovim collapses it too, so closing a window never
 * leaves a split that divides nothing.
 */
function collapse(split: SplitNode): void {
	if (split.children.length !== 1) {
		regrow(split);
		syncStack(split);
		return;
	}
	const parent = split.parent;
	const at = parent ? parent.children.indexOf(split) : -1;
	const only = split.children[0] as Node;
	only.sizing = split.sizing;
	only.parent = parent;
	split.children = [];
	if (parent) {
		parent.children[at] = only;
		fitSizing(only);
		regrow(parent);
		syncStack(parent);
	} else {
		state().tree = only;
	}
}
