/**
 * Mounting the window tree in pi's fullscreen layout.
 *
 * pi builds `VStack([transcript, dock])` and hands it to `tui.setLayoutRoot` when it mounts the
 * TUI; it clears the root when it leaves fullscreen. This wraps that call: the tree becomes pi's
 * whole root. The session window holds pi's transcript scroll view, so scrolling, prompt jumps,
 * search, the cell cursor, images and the scrollbar keep working there. Each of pi's views is the
 * component of a built-in buffer that pi owns. pi's dock is split into three views, one per buffer: the entries above the prompt's (`status`), the entry that is
 * pi's `editorContainer` (`prompt`), and the entries below it (`footer`), each with pi's own
 * options. Their windows sit below the session window and take the rows their content draws, so the
 * default tree lays out as pi's own root does. Where each component landed is read from the painted
 * frame (`applySearchHighlights`): a resize moves the cells asked for, and `ctrl+w h` finds the
 * window that is really on the left.
 *
 * A layout that covers the screen hides the dock windows, and the tree gets every row. They come
 * back while the user types into the prompt, and the prompt's window alone while a dialog has its place.
 * Each frame decides whether that is the case, through the `visible` predicate of the dock windows'
 * stack entries, so pi's next paint shows it: nothing pi does has to call in. A prompt the user needs
 * while no window shows it is mounted below the tree, so a dialog stays answerable.
 */

import { isViewportTUI, ScrollView, sliceByColumn, type StackEntry, visibleWidth, VStack } from "@earendil-works/pi-tui";
import type { Component, TUI, TuiAltScreen, TuiMouseEvent } from "@earendil-works/pi-tui";
import { isMainEditor } from "../host/keys.ts";
import { record as logFailure } from "../log/index.ts";
import { onRendererStart } from "../host/renderer.ts";
import { getModes, type ModesApi } from "../host/surfaces.ts";
import { interactiveMode } from "../patch/interactive.ts";
import { patch } from "../patch/patch.ts";
import { componentRender, interactiveSwitchTuiMode, layoutMouseDispatch, overlayComposite, tuiRefreshSearch, tuiSearchHighlights, tuiSetLayoutRoot, type LayoutBoxInternals, type LayoutRootInternals, type StackInternals } from "../patch/targets.ts";
import { leftOfColumn, withoutImages } from "../ui/images.ts";
import { attachFloats, detachFloats } from "./floats.ts";
import { endingAt, runDown } from "./separator.ts";
import { type CoverEntry, type DockShown, isFloat, type Mount, type Rect, type SeparatorRect, state } from "./state.ts";
import { auto, componentOf, leaves, shared, splits, staleSeparators } from "./tree.ts";
import { PROMPT_CONTEXT, SESSION_CONTEXT } from "./types.ts";
import type { Window } from "./types.ts";
import { createSessionWindow, defaultTree, dropTree, setCurrentWin, settle, settlePanes, windowOf } from "./windows.ts";

const OWNER = "neo-pi.windows";

/**
 * Take pi's layout root so windows can live in it. Returns the disposer, which also lets go of
 * the tree's placement: pi keeps the root it had and the extension stops wrapping it.
 */
export function installWindows(): () => void {
	const disposers = [
		patch(tuiSetLayoutRoot, {
			owner: OWNER,
			around(next, component) {
				return next(compose(this as unknown as TuiAltScreen, component));
			},
		}),
		patch(tuiRefreshSearch, {
			owner: OWNER,
			around(this: unknown, next, layout) {
				const searched = next(layout);
				return refit(this as TuiAltScreen, layout) || searched;
			},
		}),
		patch(tuiSearchHighlights, {
			owner: OWNER,
			around(this: unknown, next, screen, layout) {
				record(this as TuiAltScreen, layout.root);
				return next(besideImages(screen, layout.root), layout);
			},
		}),
		// pi draws no overlay on the row that holds an image's sequence. One on the image's right can be.
		patch(overlayComposite, {
			owner: OWNER,
			order: 1,
			around(next, base, overlay, x, width, columns) {
				const image = base.indexOf(KITTY_IMAGE);
				if (image < 0 || visibleWidth(base.slice(0, image)) >= x) return next(base, overlay, x, width, columns);
				const row = next(withoutImages(base), overlay, x, width, columns);
				return `${leftOfColumn(base, x, STYLE_RESET)}${sliceByColumn(row, x, columns - x, true)}${STYLE_RESET}`;
			},
		}),
		// pi refuses a TUI mode switch while any overlay sits in its renderer's stack, non-capturing
		// ones included: every float overlay comes off before the switch and goes back on after it,
		// on the renderer there is now. Another overlay would refuse the switch, so leave the floats
		// where they are and keep their order.
		patch(interactiveSwitchTuiMode, {
			owner: OWNER,
			around(next, ...args) {
				const renderer = (this as unknown as { renderer?: SwitchRenderer }).renderer;
				if (renderer?.mode === args[0] || otherOverlay(renderer)) return next(...args);
				detachFloats();
				const switched = next(...args);
				attachFloats();
				return switched;
			},
		}),
		patch(layoutMouseDispatch, {
			owner: OWNER,
			around(next, event) {
				return componentPress(event, next);
			},
		}),
		onRendererStart(adoptStarted),
	];
	return () => {
		for (const dispose of disposers) dispose?.();
	};
}

/**
 * pi-tui hands a component buffer's component its mouse events itself, since the component is the
 * window's layout child. Two rules a pane keeps for a line buffer apply here too. While a dialog of
 * pi's holds the focus, the component gets no event. A press the component takes makes its window
 * current. pi's own buffers keep pi's routing.
 */
function componentPress(event: TuiMouseEvent, next: (event: TuiMouseEvent) => unknown): unknown {
	const win = componentWinAt(event.screenX, event.screenY);
	if (win === undefined) return next(event);
	const rect = state().mount?.rects.get(win.view as Component);
	const focused = state().mount?.tui.getFocusedComponent();
	if (rect && focused !== null && focused !== undefined && !isMainEditor(focused) && windowOf(focused) === undefined) {
		if (event.type === "move") return undefined;
		// pi-tui sends the rest of the gesture to the press's target: the sink, not the component.
		return { handled: true, target: { component: SINK, originX: rect.x, originY: rect.y, width: rect.width, height: rect.height } };
	}
	const result = next(event);
	if (result !== undefined && event.type === "press" && state().wins.get(win.id) === win) setCurrentWin(win);
	return result;
}

/** Takes the mouse events of a gesture that starts while a dialog of pi's holds the focus, and does nothing. */
const SINK: Component = {
	render: () => [],
	invalidate() {},
	handleMouse: () => ({ handled: true }),
};

/** The tree window of a caller's component buffer under a screen cell on the last painted frame. */
function componentWinAt(x: number, y: number): Window | undefined {
	const s = state();
	const rects = s.mount?.rects;
	if (!rects) return undefined;
	for (const win of s.wins.values()) {
		if (win.buf.kind !== "component" || win.buf.owner !== "caller" || win.view === undefined || isFloat(win)) continue;
		const rect = rects.get(win.view);
		if (rect && x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height) return win;
	}
	return undefined;
}

/** The renderer fields the TUI mode switch layer reads. */
interface SwitchRenderer {
	mode?: string;
	overlayStack?: readonly { component?: unknown }[];
}

/** Whether the renderer holds an overlay that is not one of our floats: pi refuses a switch while one is open. */
function otherOverlay(renderer: SwitchRenderer | undefined): boolean {
	const stack = renderer?.overlayStack ?? (state().mount?.tui as unknown as SwitchRenderer | undefined)?.overlayStack;
	if (!Array.isArray(stack)) return false;
	const views = new Set<unknown>();
	for (const entry of state().floats) if (entry.win.view !== undefined) views.add(entry.win.view);
	return stack.some((entry) => !views.has(entry.component));
}

/** The root to hand pi: the tree, whichever root of pi's or neo-pi's asks for it. */
function compose(tui: TuiAltScreen, component: Component | undefined): Component | undefined {
	const mount = state().mount;
	if (component === undefined) {
		leave();
		return undefined;
	}
	if (mount && (component === mount.root || mount.built.has(component))) {
		return shown(mount);
	}
	// pi built another root: /settings switched the TUI mode.
	adopt(tui, component);
	const mounted = state().mount;
	return mounted ? shown(mounted) : component;
}

/**
 * What pi gets as its root: the tree's own stack, or a window's view in a stack of its own when the
 * tree is one window. The prompt's view goes below it while the user needs a prompt no window shows.
 */
function shown(mount: Mount): Component {
	const tree = state().tree;
	const body = tree ? componentOf(tree) : undefined;
	if (!tree || !body) return mount.root;
	const below = promptBelow(mount);
	mount.below = below;
	if (mount.shown?.body === body && mount.shown.below === below) return mount.shown.root;
	let root: Component = body;
	if (tree.kind === "win" || below) {
		const entries = [{ component: body, ...shared() }];
		const prompt = state().prompt.component;
		if (below && prompt) entries.push({ component: prompt, ...auto(mount.promptMinSize) });
		root = new VStack(entries);
	}
	mount.built.add(root);
	mount.shown = { body, below, root };
	return root;
}

/** Whether the prompt's view goes below the tree: the user needs the prompt, and no window shows it. */
function promptBelow(mount: Mount): boolean {
	const tree = state().tree;
	if (!tree || leaves(tree).some((leaf) => leaf.win.buf === state().prompt)) return false;
	if (mount.promptHidden()) return false;
	return promptNeeded();
}

/**
 * Hold the prompt's rows out of the dock while a consumer draws pi's main editor somewhere else,
 * such as inline in the transcript. `owner` names the holder: a second call with the same owner
 * keeps one hold, and holds from different owners stack. While any hold exists, the prompt window
 * draws no rows in fullscreen, in every context including `input`, and the `status` and `footer`
 * windows keep drawing. pi's main editor stays in `editorContainer` and keeps pi-tui's focus, and
 * a dialog that takes the prompt's slot still draws. Outside fullscreen the hold changes nothing.
 *
 * The returned release removes the owner's hold and is idempotent. The holds live in the shared
 * windows state, so they survive a `/reload` like the window tree does: a consumer that holds
 * again under the same owner keeps one hold instead of leaking one per load, and a release taken
 * before a reload still removes its owner's hold after it. Call the release on teardown.
 */
export function holdPrompt(owner: string): () => void {
	const holds = state().promptHolds;
	holds.add(owner);
	state().mount?.tui.requestRender();
	let released = false;
	return () => {
		if (released) return;
		released = true;
		if (holds.delete(owner)) state().mount?.tui.requestRender();
	};
}

/** Whether a layout took the whole screen and pi's dock with it. */
function covering(): boolean {
	return state().covers.size > 0;
}

/**
 * Take pi's whole screen for a layout: the tree gets the dock's rows too, until the token comes
 * back to `releaseScreen`. The hold's `close` closes the layout that holds it: the screen holds
 * one covering layout, so the next one to take it closes the last.
 */
export function takeScreen(hold: CoverEntry): object {
	const token = {};
	state().covers.set(token, hold);
	coverChanged();
	return token;
}

/** Call `listener` when a covering layout takes or gives back the screen; returns the unsubscribe. */
export function onCoverChange(listener: () => void): () => void {
	const listeners = state().coverListeners;
	listeners.add(listener);
	return () => listeners.delete(listener);
}

function coverChanged(): void {
	for (const listener of state().coverListeners) {
		try {
			listener();
		} catch (error) {
			logFailure("error", "windows", "a cover listener threw", error);
		}
	}
}

/** Close every layout that holds the screen, before another one takes it. */
export function closeCovering(): void {
	for (const hold of [...state().covers.values()]) hold.close();
}

/** Give the screen back: false when this layout had already given it, as leaving fullscreen does. */
export function releaseScreen(token: object): boolean {
	const released = state().covers.delete(token);
	if (released) coverChanged();
	return released;
}

/**
 * The dock windows that draw now. While a layout covers the screen, a dialog brings back the
 * prompt's window alone: pi draws `select`, `confirm`, `input` and `editor` in the editor's slot,
 * and the status and footer rows around it belong to the log the layout covers. The user typing into
 * the prompt brings back all three. A status line, a queued message or a widget brings back none.
 */
function dockShown(): DockShown {
	if (!covering()) return "all";
	if (dialogOpen()) return "prompt";
	return typingPrompt() ? "all" : "none";
}

/**
 * Whether the user needs the prompt's view: a dialog has its slot, or the user is typing into it.
 */
function promptNeeded(): boolean {
	return dialogOpen() || typingPrompt();
}

/** Whether a dialog, an input or pi's own picker took the main editor out of the prompt's view. */
function dialogOpen(): boolean {
	const prompt = state().prompt.component;
	return prompt !== undefined && !holdsPrompt(prompt);
}

function typingPrompt(): boolean {
	return getModes()?.current().context === PROMPT_CONTEXT;
}

/**
 * Whether a prompt hold hides the prompt's view now: held, and no dialog has taken the prompt's
 * slot. A dialog such as `ctx.ui.select` replaces pi's main editor in the entry the prompt window
 * shows, so the dialog still draws.
 */
function hidesPrompt(): boolean {
	if (state().promptHolds.size === 0) return false;
	const prompt = state().prompt.component;
	return !prompt || holdsPrompt(prompt);
}

/** Whether pi's main prompt is somewhere inside `component`, which a dialog replaces while one is open. */
function holdsPrompt(component: Component): boolean {
	if (isMainEditor(component)) return true;
	return childrenOf(component).some(holdsPrompt);
}

/** The components inside one: a container's children, or a stack's entries. */
function childrenOf(component: Component): readonly Component[] {
	const held = component as unknown as { children?: readonly Component[]; entries?: StackEntry[] };
	return [...(held.children ?? []), ...(held.entries ?? []).map((entry) => entry.component)];
}

/**
 * Take pi's root: the session window shows pi's transcript scroll view, as window 1, and fresh
 * status, prompt and footer windows show pi's dock below it. A root on another renderer leaves the
 * old renderer's tree behind, so it goes first, as when fullscreen ends.
 */
function adopt(tui: TuiAltScreen, root: Component): void {
	if (state().mount) leave();
	const entries = entriesOf(root);
	const transcript = entries?.find((entry) => entry.component instanceof ScrollView && entry.component.primary)?.component;
	if (!entries || !(transcript instanceof ScrollView)) {
		warnOnce("pi's fullscreen layout root no longer wraps the transcript's scroll view: windows are off");
		return;
	}
	const s = state();
	// pi's root is its transcript above its dock: the dock is the entry the transcript is not in.
	const dock = [...entries].reverse().find((entry) => entry.component !== transcript)?.component;
	const { views, promptMinSize } = splitDock(dock ?? root);
	s.session.component = transcript;
	s.status.component = views.status;
	s.prompt.component = views.prompt;
	s.footer.component = views.footer;
	const session = s.sessionWin ?? createSessionWindow();
	session.buf = s.session;
	session.view = transcript;
	session.focusable = true;
	s.wins.set(session.id, session);
	const mount: Mount = {
		tui,
		root,
		promptMinSize,
		built: new WeakSet(),
		dockDrawn: "all",
		dock: dockShown,
		promptHidden: () => hidesPrompt(),
		rects: new Map(),
		separators: [],
	};
	// The dock windows' views come from the mount, so it is in place before they open.
	s.mount = mount;
	s.tree = defaultTree(session);
	s.current = session;
	attachFloats();
}

/**
 * The views of pi's dock: the entries before the prompt's, the prompt's entry, and the entries after
 * it, each with pi's own options. A dock with no prompt entry is the prompt's view whole, with
 * nothing above or below it.
 */
function splitDock(dock: Component): { views: { status: Component; prompt: Component; footer: Component }; promptMinSize: number } {
	const entries = entriesOf(dock);
	const at = entries === undefined ? -1 : promptEntry(entries);
	if (entries === undefined || at < 0) {
		if (!holdsPrompt(dock)) warnOnce("no entry of pi's dock holds the prompt: the whole dock is the prompt buffer's view");
		return { views: { status: new VStack(), prompt: dock, footer: new VStack() }, promptMinSize: 1 };
	}
	const prompt = entries[at] as StackEntry;
	// The entry with pi's blank row under the transcript: the separators above it run through that row.
	const above = entries[at - 1]?.component;
	if (above) {
		patch(componentRender(above), {
			owner: OWNER,
			around(next, width) {
				const mount = state().mount;
				const rect = mount?.rects.get(this);
				if (mount) mount.ran = { above: this, columns: endingAt(rect?.y).join() };
				return runDown(next(width), rect) as string[];
			},
		});
	}
	return {
		views: { status: new VStack(entries.slice(0, at)), prompt: prompt.component, footer: new VStack(entries.slice(at + 1)) },
		promptMinSize: prompt.minSize ?? 1,
	};
}

/**
 * The dock entry that holds the prompt: pi's own `editorContainer`, or the entry that holds pi's
 * main editor. The container names the entry even while its slot is empty, which it is at pi's
 * first frame when an extension holds the stock editor back, and while a dialog takes its place.
 */
function promptEntry(entries: readonly StackEntry[]): number {
	const slot = interactiveMode()?.editorContainer;
	const at = slot === undefined ? -1 : entries.findIndex((entry) => entry.component === slot);
	return at >= 0 ? at : entries.findIndex((entry) => holdsPrompt(entry.component));
}

/**
 * pi left fullscreen: close every window but the session window, and keep every buffer. The tree
 * goes whichever renderer asks: the mounted one, or the one pi is about to replace it with.
 */
function leave(): void {
	const s = state();
	if (!s.mount) return;
	s.mount = undefined;
	// The screen went with the mount, and a layout cannot take it back across one.
	const hadCovers = s.covers.size > 0;
	s.covers.clear();
	if (hadCovers) coverChanged();
	dropTree();
	// pi's views went with its renderer: the next mount hands the built-in buffers new ones.
	for (const buf of [s.session, s.status, s.prompt, s.footer]) buf.component = undefined;
}

/**
 * pi started a renderer: adopt the root it set if the layer never saw the call, as when the
 * extension loads after the TUI mounted, or pi built a new renderer for another TUI mode.
 */
function adoptStarted(tui: TuiAltScreen): void {
	const root = (tui as unknown as LayoutRootInternals).layoutRoot;
	const mount = state().mount;
	if (!root || root === mount?.root || mount?.built.has(root)) return;
	// Set it again through the layer, which takes the root in and composes it.
	if (!mount) adopt(tui, root);
	tui.setLayoutRoot(root);
}

/**
 * Take the root pi already mounted, when the layer never saw pi set it: neo-pi loaded into a pi
 * whose TUI was up first, as a `/reload` does in a process that started before windows existed.
 * pi sets its root once, at mount, so nothing else would hand it over. Setting it again goes
 * through the layer with pi's real renderer as `this`, which is the one the frame layer sees.
 */
export function adoptMounted(tui: TUI): void {
	if (state().mount || !isViewportTUI(tui)) return;
	const root = (tui as unknown as LayoutRootInternals).layoutRoot;
	if (root) tui.setLayoutRoot(root);
}

/**
 * Whether pi's main editor holds pi-tui's focus now, or nothing does: the keys go to the prompt.
 * A focusable float or a pi dialog holds focus on its own component instead, so `false`.
 */
export function editorFocused(): boolean {
	const tui = state().mount?.tui;
	if (!tui) return true;
	const focused = tui.getFocusedComponent();
	return focused === null || isMainEditor(focused);
}

const KITTY_IMAGE = "\x1b_G";
const STYLE_RESET = "\x1b[0m\x1b]8;;\x07";

/**
 * `screen` with what is on the right of an image back on the row that holds its sequence. pi paints
 * that row as the image's line alone, so a separator and a window beside it would miss one row.
 */
function besideImages(screen: string[], root: LayoutBoxInternals): string[] {
	if (!screen.some((line) => line.includes(KITTY_IMAGE))) return screen;
	const leaves: LayoutBoxInternals[] = [];
	const collect = (box: LayoutBoxInternals): void => {
		if (box.lines && box.rect.x > 0) leaves.push(box);
		box.children.forEach(collect);
	};
	collect(root);
	leaves.sort((a, b) => a.rect.x - b.rect.x);
	return screen.map((line, row) => {
		if (!line.includes(KITTY_IMAGE)) return line;
		let out = line;
		for (const { rect, clip, lines, lineOffset = 0 } of leaves) {
			const content = lines?.[lineOffset + row - rect.y];
			if (content === undefined || row < clip.y || row >= clip.y + clip.height || content.includes(KITTY_IMAGE)) continue;
			// pi filled the row with blanks to the screen's edge.
			out = `${leftOfColumn(out, rect.x, STYLE_RESET)}${sliceByColumn(content, 0, rect.width, true)}${STYLE_RESET}`;
		}
		return out;
	});
}

/** Read where each component of a layout landed. */
function measure(mount: Mount, root: LayoutBoxInternals): void {
	mount.frameRoot = root;
	const { rects } = mount;
	rects.clear();
	const collect = (box: LayoutBoxInternals) => {
		rects.set(box.component, box.rect);
		for (const child of box.children) collect(child);
	};
	collect(root);
	mount.separators = separatorRects(rects);
}

/** The row the separators run on through, when it drew them at other columns than they end at now. */
function staleRun({ ran, rects }: Mount): Component | undefined {
	return ran !== undefined && ran.columns !== endingAt(rects.get(ran.above)?.y).join() ? ran.above : undefined;
}

/**
 * Whether the frame must be laid out again before it is painted. A pane and a separator draw at the
 * height the layout before gave them, so a frame that changes it, as a row that comes or goes above
 * the prompt does, would show them at the old height until the next one. Only they, and what
 * measures them, draw again.
 */
function refit(tui: TuiAltScreen, layout: { root: LayoutBoxInternals; renderCache: Map<Component, unknown> }): boolean {
	const { mount, tree } = state();
	if (!mount || mount.tui !== tui || tree === undefined) return false;
	measure(mount, layout.root);
	const ran = staleRun(mount);
	const stale = new Set<Component>([...settlePanes(), ...staleSeparators(tree), ...(ran ? [ran] : [])]);
	if (stale.size === 0) return false;
	const drop = (box: LayoutBoxInternals): boolean => {
		let holds = stale.has(box.component);
		for (const child of box.children) if (drop(child)) holds = true;
		if (holds) layout.renderCache.delete(box.component);
		return holds;
	};
	drop(layout.root);
	return true;
}

/** Where each component of the frame landed, for movement and resizing. */
function record(tui: TuiAltScreen, root: LayoutBoxInternals): void {
	const mount = state().mount;
	if (!mount || mount.tui !== tui) return;
	followHost();
	measure(mount, root);
	const { rects } = mount;
	const tree = state().tree;
	// The dock windows were hidden or shown since the last frame: the next frame lays the tree out
	// again, and the panes learn the rows they now have.
	const dock = dockShown();
	if (dock !== mount.dockDrawn) {
		mount.dockDrawn = dock;
		mount.tui.requestRender();
	}
	// A prompt the user needs while no window shows it goes below the tree, which is another root.
	if (tree !== undefined && promptBelow(mount) !== mount.below) mount.tui.setLayoutRoot(mount.root);
	// A split built before a frame measured it evens out now, which the next frame draws. `refit`
	// gave panes and separators their height already, unless the second layout moved them again.
	if (settle() || settlePanes().length > 0 || staleRun(mount) !== undefined || (tree !== undefined && staleSeparators(tree).length > 0)) mount.tui.requestRender();
}

/** The host whose context the tree last followed; a reload or a new session builds another. */
let host: ModesApi | undefined;

/**
 * A new host starts in the session context, whatever the current window shows: `/reload` builds
 * one, and a new session keeps the windows. The first frame after it puts the context back on the
 * current window's buffer, which decides it. A key pressed first decides it instead.
 */
function followHost(): void {
	const api = getModes();
	if (!api || api === host) return;
	host = api;
	const context = state().current?.buf.context;
	if (context === undefined || context === SESSION_CONTEXT) return;
	if (api.current().context !== SESSION_CONTEXT || api.modeOf(context) === undefined) return;
	api.focus(context);
}

/** Where each separator of the tree landed, so a cell knows which of its neighbours is one. */
function separatorRects(rects: Map<Component, Rect>): SeparatorRect[] {
	const tree = state().tree;
	if (tree === undefined) return [];
	const found: SeparatorRect[] = [];
	for (const split of splits(tree)) {
		for (const separator of split.seps ?? []) {
			const rect = rects.get(separator);
			if (rect !== undefined) found.push({ ...rect, dir: split.dir });
		}
	}
	return found;
}

function entriesOf(root: Component): StackEntry[] | undefined {
	const entries = (root as unknown as Partial<StackInternals>).entries;
	return Array.isArray(entries) ? entries : undefined;
}

let warned = false;

function warnOnce(message: string): void {
	if (warned) return;
	warned = true;
	logFailure("warning", "windows", message);
}
