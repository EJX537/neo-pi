/**
 * Layouts: a tree of panes opened in one call, in place of the session log, and the log back again
 * when the view closes. A leaf names a buffer, a node splits its place among its children, and a
 * size is in cells or a percentage of the parent.
 *
 * The windows it opens are ordinary windows: `ctrl+w` moves and resizes them afterwards, and the
 * buffers stay the caller's. The layout takes the session window's place, so the window 1 that
 * showed the log shows the first leaf meanwhile, and the log comes back when the layout closes.
 *
 * `cover: "screen"` takes pi's dock as well: the tree gets every row, and the dock comes back only
 * while the user types into the prompt, or its prompt window alone for a dialog in its slot. A covering layout measures the screen rather than the place it
 * takes, so the dock's rows never reach the tree as surplus. Closing gives the screen back with the
 * log, and so does any other path that takes the layout's panes away, such as `bufDelete`.
 */

import { record } from "../log/index.ts";
import { listBufs } from "./buffers.ts";
import { on } from "./events.ts";
import { closeCovering, releaseScreen, takeScreen } from "./mount.ts";
import { perChild, requireSize, sizeIn } from "./size.ts";
import { isBodyBuf, isFloat, type Mount, state } from "./state.ts";
import { fixed, resync, shared, splitNode, syncStack, winNode } from "./tree.ts";
import type {
	Buf,
	Dir,
	Layout,
	LayoutLeaf,
	LayoutOptions,
	LayoutSpec,
	Node,
	Win,
	Window,
} from "./types.ts";
import { closingOf, createWindow, nodeOf, openAtBodyTop, rectOf, refresh, requireBuf, requireContext, requireMount, requireWin, setCurrentWin, winClose, winSetBuf } from "./windows.ts";

/** The cells a pane fills: known once a frame has measured the window it replaces. */
interface Box {
	width?: number;
	height?: number;
}

/**
 * Open `spec` in place of `options.win` (the session window, the session log, by default), and
 * return its handle: the layout's windows, the pane showing a buffer, and the way to close it all
 * again. A size on the spec's own root does nothing: the layout takes the whole of that place.
 * Throws outside fullscreen, and for a spec with a buffer that is not open, a buffer whose context
 * is not registered, a bad size, or a node without children.
 */
export function openLayout(spec: LayoutSpec, options: LayoutOptions = {}): Layout {
	const s = state();
	const mount = requireMount();
	const panes: LayoutLeaf[] = [];
	checkSpec(spec, "the layout spec", panes);
	// A component buffer shows in one window, which the build would find out halfway through.
	const components = panes.map((pane) => pane.buf).filter((buf) => buf.kind === "component");
	const twice = components.find((buf, index) => components.indexOf(buf) !== index);
	if (twice) throw new Error(`neo-pi windows: a layout shows component buffer ${twice.id} in one window`);
	// One layout covers the screen at a time: the last one closes, and the log is back before this
	// one takes its place. Its owner sees the panes go through `WinClosed`. Every check runs before
	// that close, so a refused layout changes nothing, and on the windows the close leaves: the
	// panes it closes are free for this one, and the buffer it puts back counts as shown unless
	// this layout takes the window that holds it.
	const standing = options.cover === "screen" ? [...s.covers.values()] : [];
	const leaving = new Set(standing.flatMap((hold) => hold.leaving()));
	const returning = standing.flatMap((hold) => hold.restores?.() ?? []);
	const place = options.win ? requireWin(options.win) : defaultTarget(returning);
	if (!place) throw new Error("neo-pi windows: there is no window for the layout to take the place of");
	const checkShown = (taken: Window): void => {
		for (const buf of components) {
			const shown = [...s.wins.values()].find((win) => win !== taken && win.buf === buf && !leaving.has(win));
			if (shown) throw new Error(`neo-pi windows: buffer ${buf.id} holds a component, which is already shown in window ${shown.id}`);
		}
	};
	checkShown(place);
	const conflict = returning.find((back) => back.win !== place && components.some((buf) => buf === back.buf));
	if (conflict) {
		const where = conflict.win ? `window ${conflict.win.id}` : "a new window";
		throw new Error(`neo-pi windows: buffer ${conflict.buf.id} holds a component, which the layout covering the screen puts back in ${where}`);
	}
	if (!nodeOf(place) || leaving.has(place)) throw new Error(`neo-pi windows: window ${place.id} is not in the layout`);
	if (options.cover === "screen") closeCovering();
	// A listener the close ran may have left fullscreen or closed the window this layout takes:
	// nothing is built then, so no window or screen token is left behind.
	if (state().mount !== mount) throw new Error("neo-pi windows: pi left fullscreen while the layout opened");
	// The log is back by now, so the default place is read again where the close really put it. A
	// close that leaves no window on the log leaves the place found before it.
	const again = options.win ? undefined : defaultTarget();
	const target = again !== undefined && nodeOf(again) !== undefined ? again : place;
	const targetNode = nodeOf(target);
	if (!targetNode) throw new Error(`neo-pi windows: window ${target.id} is not in the layout`);
	// A listener, or a hold stored before it named its buffer, can leave a component shown elsewhere:
	// check again on the state the standing layouts left, still before the build.
	if (standing.length > 0) checkShown(target);
	// The standing layout put its buffer back in the window this one takes: that is the buffer this
	// layout puts back in turn.
	const restore = target.buf;
	// A covering layout fills pi's root, which is the screen: the dock's rows are part of it, and
	// they come and go without the cells of a fixed pane moving.
	const area = options.cover === "screen" ? screenArea(mount) : rectOf(target);
	const windows: Window[] = [];
	// The layout's own answer first, so every split it builds reserves the separators' cells.
	const seps = options.separators ?? s.separators;

	/** The buffer each window was opened on, so a window another path gave another buffer is no pane. */
	const held = new Map<Window, Buf>();

	/** The window for a leaf: the one whose place the layout takes for the first, new ones after it. */
	const windowFor = (leaf: LayoutLeaf, box: Box): Window => {
		let win = target;
		if (windows.length > 0) win = createWindow(leaf.buf, Math.max(1, box.height ?? 1));
		else if (target.buf !== leaf.buf) winSetBuf(target, leaf.buf);
		windows.push(win);
		held.set(win, leaf.buf);
		return win;
	};

	const build = (pane: LayoutSpec, dir: Dir, box: Box, grows: boolean): Node => {
		const along = dir === "row" ? box.width : box.height;
		// A pane that grows takes what the others leave; one that names its cells keeps them, so a
		// resize of the screen or a dock that comes back moves no cell of it.
		const sizing = along === undefined || grows ? shared() : fixed(along);
		if (!("children" in pane)) return winNode(windowFor(pane, box), sizing);
		const extents = distribute(pane.children, pane.dir === "row" ? box.width : box.height, seps);
		// The last child that names no size takes what the others leave, and the rounding with it;
		// a split whose children all name a size gives both to its last child.
		const grower = growerIndex(pane.children);
		const children = pane.children.map((child, index) =>
			build(
				child,
				pane.dir,
				pane.dir === "row" ? { width: extents[index], height: box.height } : { width: box.width, height: extents[index] },
				index === grower,
			),
		);
		const node = splitNode(pane.dir, children, sizing);
		if (extents.some((extent) => extent === undefined)) s.pending.add(node);
		return node;
	};

	const root = build(spec, "row", { width: area?.width, height: area?.height }, false);
	// The layout stands where the target was, so the split above it keeps its share.
	root.sizing = targetNode.sizing;
	if (root.kind === "split" && options.separators !== undefined) {
		root.separators = options.separators;
		resync(root);
	}
	const parent = targetNode.parent;
	if (parent) {
		parent.children[parent.children.indexOf(targetNode)] = root;
		syncStack(parent);
	} else {
		s.tree = root;
	}
	targetNode.parent = undefined;
	/** The windows `close` closes, but the ones the last-window guards keep. */
	const closingPanes = (): Window[] => closingOf(windows.filter((win) => win !== target && s.wins.get(win.id) === win));
	/** The window the layout's buffer comes back in once `gone` have closed: the one showing it, if any. */
	const homeOf = (gone: ReadonlySet<Window>): Window | undefined => {
		const open = [...s.wins.values()].filter((win) => !gone.has(win));
		const body = (win: Window) => !isFloat(win) && isBodyBuf(win.buf);
		return (
			open.find((win) => win.buf === restore) ??
			open.find((win) => win === target) ??
			windows.find((win) => open.includes(win)) ??
			open.find((win) => win === s.current && body(win)) ??
			open.find(body)
		);
	};
	const cover =
		options.cover === "screen"
			? takeScreen({
					close: () => close(),
					leaving: () => closingPanes(),
					restores: () => ({ win: homeOf(new Set(closingPanes())), buf: restore }),
				})
			: undefined;

	let closed = false;
	let released = false;
	const unwatch: (() => void)[] = [];
	/**
	 * Put the buffer the layout took the place of back in a window, once no window of the layout
	 * still shows a pane it put there. The log comes back in the window that took the layout's
	 * place, or in a window of the layout that outlived it when the first one closed first. A
	 * window the last-window guard kept open may still show a buffer of the layout, so it takes the
	 * log too. Without a window of the layout left, a body window holds it, never a dock window or a
	 * float, and with no body window left either, a new one opens for it at the top of the body. A
	 * buffer deleted while the layout stood has nothing to come back. Leaving fullscreen puts the
	 * session window back itself, so nothing is restored once the mount is gone.
	 */
	const restoreHome = (): void => {
		if (!s.mount || !listBufs().includes(restore)) return;
		const home = homeOf(new Set());
		if (home === undefined) openAtBodyTop(restore);
		else if (home.buf !== restore) winSetBuf(home, restore);
	};

	/** Put the buffer back, and record a failure: it cannot keep the screen or a closing layout. */
	const putBack = (): void => {
		try {
			restoreHome();
		} catch (error) {
			record("error", "windows", "the layout could not put its buffer back", error);
		}
	};

	/**
	 * Give the screen back once no window of the layout still shows a pane it put there: the panes
	 * can go by another path than `close`, and a token left behind keeps pi's dock hidden.
	 */
	const uncover = (): void => {
		if (cover === undefined || released) return;
		// After `close`, a pane that showed the log itself stays, and the screen still goes back.
		if (!closed && windows.some((win) => s.wins.get(win.id) === win && win.buf === held.get(win))) return;
		released = true;
		for (const off of unwatch) off();
		// Another path than `close` took the panes away: the log must not be left out of the tree.
		// A failed restore must not keep the screen: the dock comes back either way.
		putBack();
		// The window that is left may show the log already, so nothing else asks for this frame.
		if (releaseScreen(cover)) refresh();
	};
	if (cover !== undefined) unwatch.push(on("WinClosed", uncover), on("BufDelete", uncover));

	const close = (): void => {
		if (closed) return;
		closed = true;
		for (const off of unwatch) off();
		for (const win of windows) if (win !== target && s.wins.get(win.id) === win) winClose(win);
		putBack();
		// The log keeps the window, so nothing above asked for the frame that gives the dock back.
		uncover();
	};
	// After `close` exists: `setCurrentWin` emits window events and moves focus, and a listener
	// reached from there may close every covering layout, this one included.
	refresh();
	setCurrentWin(windows[0]);

	return {
		wins: () => windows.filter((win) => s.wins.get(win.id) === win),
		focus(buf: Buf): Win {
			const win = windows.find((one) => one.buf === buf && s.wins.get(one.id) === one);
			if (!win) throw new Error(`neo-pi windows: this layout shows no window on buffer ${buf?.id}`);
			setCurrentWin(win);
			return win;
		},
		close,
	};
}

/** Throw unless every leaf names an open buffer in a registered context, and every size is one. */
function checkSpec(spec: LayoutSpec, where: string, panes: LayoutLeaf[]): void {
	if (typeof spec !== "object" || spec === null) {
		throw new Error(`neo-pi windows: ${where} is a leaf naming a buffer or a node with children`);
	}
	if (spec.size !== undefined) requireSize(spec.size, `${where}.size`);
	if ("children" in spec) {
		if (spec.dir !== "row" && spec.dir !== "col") {
			throw new Error(`neo-pi windows: ${where}.dir is "row" or "col", got ${JSON.stringify(spec.dir)}`);
		}
		if (!Array.isArray(spec.children) || spec.children.length === 0) {
			throw new Error(`neo-pi windows: ${where} needs a non-empty children array`);
		}
		spec.children.forEach((child, index) => checkSpec(child, `${where}.children[${index}]`, panes));
		return;
	}
	requireBuf(spec.buf, where);
	requireContext(spec.buf, where);
	panes.push(spec);
}

/**
 * The cells each child of a split takes along its axis: its own size, a share of the parent it
 * names, or an even share of what is left. The separators between the children are cells of the
 * split too, so they come off what the children share. The last child that names no size takes the
 * rounding of its share; a split whose children all name a size gives the rounding to the last one,
 * so no gap is left where the layout stands. Undefined until a frame has measured the split.
 */
function distribute(children: readonly LayoutSpec[], along: number | undefined, seps: boolean): (number | undefined)[] {
	const sizes = children.map((child) => (child.size === undefined ? undefined : sizeIn(child.size, along)));
	if (along === undefined) return sizes;
	const room = Math.max(1, along - (seps ? children.length - 1 : 0));
	const named = sizes.reduce<number>((sum, size) => sum + (size ?? 0), 0);
	const rest = sizes.filter((size) => size === undefined).length;
	if (rest === 0) {
		if (sizes.length > 0) sizes[sizes.length - 1] = Math.max(1, room - named + (sizes[sizes.length - 1] as number));
		return sizes;
	}
	const share = perChild(Math.max(0, room - named), rest);
	const cells = sizes.map((size) => size ?? share);
	const last = growerIndex(children);
	const others = cells.reduce<number>((sum, size, index) => sum + (index === last ? 0 : size), 0);
	cells[last] = Math.max(1, room - others);
	return cells;
}

/** The child that takes what the others leave: the last one with no size, else the last child. */
function growerIndex(children: readonly LayoutSpec[]): number {
	const open = children.findLastIndex((child) => child.size === undefined);
	return open < 0 ? children.length - 1 : open;
}

/**
 * The window a layout takes the place of: the session window, else a live window on the session
 * log, when the session window closed and another window took the log back.
 */
function defaultTarget(returning: readonly { win: Window | undefined; buf: Buf }[] = []): Window | undefined {
	const s = state();
	if (s.sessionWin !== undefined && nodeOf(s.sessionWin) !== undefined) return s.sessionWin;
	const back = returning.find((each) => each.buf === s.session)?.win;
	if (back !== undefined) return back;
	return [...s.wins.values()].find((win) => win.buf === s.session && nodeOf(win) !== undefined) ?? s.sessionWin;
}

/** The cells a frame gets from pi's terminal: what a layout that covers the screen fills. */
function screenArea(mount: Mount): Box {
	return { width: Math.max(1, mount.tui.terminal.columns), height: Math.max(1, mount.tui.terminal.rows) };
}
