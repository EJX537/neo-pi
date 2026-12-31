/**
 * Buffers, windows and the mounted layout tree, on `globalThis` under a `Symbol.for` key: pi
 * re-evaluates every module on `/reload`, so a fresh copy must find the tree the old one mounted
 * rather than build a second one.
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Component, OverlayHandle, TuiAltScreen } from "@earendil-works/pi-tui";
import type { Surface } from "../host/surfaces.ts";
import type { LayoutBoxInternals } from "../patch/targets.ts";
import { FOOTER_CONTEXT, PROMPT_CONTEXT, SESSION_CONTEXT, STATUS_CONTEXT, type Buf, type ComponentBuf, type Dir, type Events, type EventName, type FloatConfig, type Node, type SplitNode, type Win, type Window } from "./types.ts";
import { sharedState } from "../core/global.ts";

/** Where a component landed on screen, from the last painted frame. */
export interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** Where a separator landed on the last painted frame, and which way it runs. */
export interface SeparatorRect extends Rect {
	dir: Dir;
}

/** Which dock windows draw: all three, the prompt's alone, or none. */
export type DockShown = "all" | "prompt" | "none";

/** pi's fullscreen layout, with the window tree as its root. */
export interface Mount {
	tui: TuiAltScreen;
	/** pi's own root, as pi set it: the key `refresh` hands pi, which the layer swaps for the tree. */
	root: Component;
	/** The rows the prompt's view keeps at least, from pi's own entry for it. */
	promptMinSize: number;
	/** Every root neo-pi handed pi, so pi handing one back is recognised as neo-pi's. */
	built: WeakSet<Component>;
	/** The root last handed pi: the tree's component, and the prompt's view below it when `below`. */
	shown?: { body: Component; below: boolean; root: Component };
	/** Whether the root handed pi last held the prompt's view below the tree. */
	below?: boolean;
	/** The dock windows the last frame drew, so a change asks for another frame. */
	dockDrawn: DockShown;
	/** The dock windows to draw now: under a covering layout, only what the user needs. */
	dock: () => DockShown;
	/** Whether a prompt hold hides the prompt's own rows now, while keeping a dialog in its slot. */
	promptHidden: () => boolean;
	/** Where each component landed on the last painted frame. */
	rects: Map<Component, Rect>;
	/**
	 * The layout of the frame being drawn, recorded before pi composites its overlays. pi assigns
	 * `currentLayout` only after that, so an overlay reading it mid-frame sees the frame before.
	 */
	frameRoot?: LayoutBoxInternals;
	/** The separators of that frame, which a separator cell reads to find the one across its axis. */
	separators: SeparatorRect[];
	/** The dock entry under the transcript, and the separators it drew on through its blank row. */
	ran?: { above: Component; columns: string };
}

type Listeners = { [K in EventName]: Set<(target: Events[K]) => void> };

/**
 * One open float: its window, its options, and pi-tui's overlay while a mount draws it. A float
 * lives outside the tree and outlives a mount: leaving fullscreen drops the overlay and keeps the
 * window, and the next mount attaches it again.
 */
export interface FloatEntry {
	win: Window;
	config: FloatConfig;
	/** pi-tui's overlay handle while the float is on the mount's renderer. */
	handle?: OverlayHandle;
	/** The renderer that handle sits on. */
	tui?: TuiAltScreen;
	/** Whether the float is the current window and waits for its layout to show it, to take pi-tui focus. */
	wantsFocus?: boolean;
	/** Whether the float's layout hid it on the last frame. */
	hidden?: boolean;
}

/**
 * A layout's hold on the whole screen: how to close it, and what closing it takes away and puts back.
 * The next covering layout checks itself against these before it closes this one.
 */
export interface CoverEntry {
	close(): void;
	/** The windows its close closes, as `closingOf` finds them: its panes but the one it keeps, and
	 * the ones the last-window guards keep open count as staying. */
	leaving(): Window[];
	/**
	 * The buffer its close puts back, and the window it puts it in, read when asked: closing a pane
	 * moves that place. No window when the close opens a new one. Unset for a hold stored before it
	 * named these.
	 */
	restores?(): { win: Window | undefined; buf: Buf };
}

export interface State {
	bufs: Map<number, Buf>;
	wins: Map<number, Window>;
	/** The open floats, in the order they were opened. The last one draws on top. */
	floats: FloatEntry[];
	listeners: Listeners;
	/** One wrapper per buffer context, so a later registration is wrapped again, not stacked. */
	surfaces: Map<string, { inner?: Surface; wrapper: Surface }>;
	nextBuf: number;
	nextWin: number;
	/**
	 * pi's transcript scroll view, as a component buffer pi owns. The mount sets its component and
	 * leaving fullscreen clears it.
	 */
	session: ComponentBuf;
	/** The dock's rows above the prompt, the prompt, and the rows below it: built in, like `session`. */
	status: ComponentBuf;
	prompt: ComponentBuf;
	footer: ComponentBuf;
	sessionWin?: Window;
	/** The layout tree; undefined outside fullscreen. */
	tree?: Node;
	/** Splits built before a frame measured them: sized evenly once one has. */
	pending: Set<SplitNode>;
	/** Whether a split draws separators between its children, unless the split or a layout says otherwise. */
	separators: boolean;
	/**
	 * A buffer outside the dock that the default tree places above it, sized to its content and
	 * hidden from `ctrl+w`: neo-pi's `msg` view. It stays drawn under a covering layout.
	 */
	autoBuf?: Buf;
	/** Listeners told when a covering layout takes or gives back the screen. */
	coverListeners: Set<() => void>;
	/**
	 * The layouts that took the whole screen (`cover: "screen"`): each one's token, and its hold. A
	 * new covering layout closes the ones here first.
	 */
	covers: Map<object, CoverEntry>;
	/**
	 * The owners that hold the prompt's rows out of the dock (`holdPrompt`). It lives with the tree,
	 * so it survives a `/reload`: a consumer that holds again under the same owner keeps one hold,
	 * and a release taken before the reload still removes its owner's hold.
	 */
	promptHolds: Set<string>;
	/**
	 * pi's theme, for the separators' colours. `ui.theme` is pi's live proxy, so one capture
	 * follows `/theme`; the host's surfaces hand it over when a window context is current.
	 */
	theme?: Theme;
	current?: Window;
	mount?: Mount;
}

const STATE = Symbol.for("pi.neo-pi.windows.v3");

export function state(): State {
	const s = sharedState(STATE, createState);
	if (s.session.kind === undefined) migrate(s);
	// A state stored before owner holds keeps its tree: give it the set in place.
	if (!(s.promptHolds instanceof Set)) s.promptHolds = new Set<string>();
	// A screen hold stored before it named its windows keeps the close function alone.
	for (const [token, hold] of s.covers) {
		if (typeof hold !== "function") continue;
		const close = hold as unknown as () => void;
		s.covers.set(token, { close, leaving: () => [] });
	}
	return s;
}

/** The fields a state built before component buffers keeps on its mount: pi's views, by name. */
interface LegacyMount {
	transcript?: Component;
	views?: { status?: Component; prompt?: Component; footer?: Component };
}

/**
 * Give a state built before component buffers its `kind` and `owner` fields, in place. A `/reload`
 * keeps the old state, whose tree pi still draws: a state under a new key would adopt that tree as
 * pi's root. The built-ins take pi's views from the old mount; every other buffer drew lines.
 */
function migrate(s: State): void {
	const legacy = s.mount as (Mount & LegacyMount) | undefined;
	const views: [ComponentBuf, Component | undefined][] = [
		[s.session, legacy?.transcript],
		[s.status, legacy?.views?.status],
		[s.prompt, legacy?.views?.prompt],
		[s.footer, legacy?.views?.footer],
	];
	for (const [buf, component] of views) Object.assign(buf, { kind: "component", owner: "pi", component });
	for (const buf of s.bufs.values()) if (buf.kind === undefined) Object.assign(buf, { kind: "lines", owner: "caller" });
}

/** The float `win` is, or undefined for a window in the tree. */
export function floatOf(win: Win): FloatEntry | undefined {
	return state().floats.find((entry) => entry.win === win);
}

/** Whether `win` is a float window: one that lives outside the tree, drawn as a pi-tui overlay. */
export function isFloat(win: Win): boolean {
	return floatOf(win) !== undefined;
}

/** Whether `buf` is one of the dock's buffers, whose windows show pi's own views and auto-size in a column. */
export function isDockBuf(buf: Buf): boolean {
	const s = state();
	return buf === s.status || buf === s.prompt || buf === s.footer;
}

/** Whether `buf` is sized to its content outside the dock: the extra buffer above it, or one a `size: "auto"` window shows. */
export function isAuxBuf(buf: Buf): boolean {
	const s = state();
	return s.autoBuf === buf || [...s.wins.values()].some((win) => win.hugs && win.buf === buf);
}

/** Whether `buf` is a body buffer: not one of the dock's and not a content-sized one. */
export function isBodyBuf(buf: Buf): boolean {
	return !isDockBuf(buf) && !isAuxBuf(buf);
}

function createState(): State {
	// pi creates each of their components, and the mount hands them over (`adopt` in mount.ts).
	const builtIn = (id: number, context: string): ComponentBuf => ({ id, kind: "component", owner: "pi", context, component: undefined });
	const session = builtIn(1, SESSION_CONTEXT);
	const status = builtIn(2, STATUS_CONTEXT);
	const prompt = builtIn(3, PROMPT_CONTEXT);
	const footer = builtIn(4, FOOTER_CONTEXT);
	return {
		bufs: new Map<number, Buf>([session, status, prompt, footer].map((buf) => [buf.id, buf])),
		wins: new Map(),
		floats: [],
		listeners: {
			WinEnter: new Set(),
			WinLeave: new Set(),
			WinClosed: new Set(),
			BufEnter: new Set(),
			BufDelete: new Set(),
		},
		surfaces: new Map(),
		nextBuf: footer.id + 1,
		nextWin: 1,
		session,
		status,
		prompt,
		footer,
		separators: true,
		covers: new Map(),
		promptHolds: new Set(),
		coverListeners: new Set(),
		pending: new Set(),
	};
}
