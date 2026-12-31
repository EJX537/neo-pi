/**
 * The neovim model: a buffer holds content, a window is a view of one buffer with its own scroll
 * position, and windows tile their area in a tree of splits that nest.
 *
 * Buffers and windows are plain handles; every operation on them is a function (`openWin`,
 * `winClose`), so one style runs through the whole api.
 */

import type { Component, HStack, OverlayAnchor, OverlayMargin, SizeValue, TuiMouseEvent, VStack } from "@earendil-works/pi-tui";
import type { Pane } from "./pane.ts";
import type { Separator } from "./separator.ts";

/** neo-pi's session context (`defaults/cells.ts`), which the session buffer's keys belong to. */
export const SESSION_CONTEXT = "session";

/** neo-pi's prompt context (`defaults/index.ts`): pi's main editor is current in it, and only there. */
export const PROMPT_CONTEXT = "input";

/** The contexts of the status and footer buffers (`defaults/index.ts`): the dock's rows above and below the prompt. */
export const STATUS_CONTEXT = "status";
export const FOOTER_CONTEXT = "footer";

/** The context of the `msg` buffer, the notices window above the dock. */
export const MSG_CONTEXT = "msg";

/**
 * A buffer: lines a renderer draws for each window (`LineBuf`), or one live pi-tui component
 * (`ComponentBuf`). The four built-in buffers are component buffers that pi owns.
 */
export type Buf = LineBuf | ComponentBuf;

interface BufBase {
	/** Buffer ids count from 1: 1 is the session buffer, 2 the status, 3 the prompt and 4 the footer. */
	readonly id: number;
	/** The neo-pi context whose keys apply while a window showing this buffer is current. */
	readonly context: string;
	/**
	 * Who owns the buffer's content. `"pi"` for the built-in buffers, whose components pi creates and
	 * replaces on every mount: those cannot be deleted. `"caller"` for every buffer `createBuf` makes.
	 */
	readonly owner: "pi" | "caller";
}

/** A buffer drawn as lines: each window showing it asks `render` for its rows, so it may show in many. */
export interface LineBuf extends BufBase {
	readonly kind: "lines";
	/**
	 * Draw the buffer: one string per row, for a window `height` rows tall and `width` columns
	 * wide. Return `height` rows to fill the window; more is clipped by it.
	 */
	render(width: number, height: number): readonly string[];
	/**
	 * Take a mouse event over a window showing this buffer. Return `true` when the buffer used it,
	 * which stops pi from using it too, and a press it takes makes its window current. Return
	 * `{ current: false }` to use it and leave the current window where it is, as a button that acts
	 * on another window does. Return `false` to leave it to pi. Without this hook, pi gets every
	 * event, as it does without neo-pi.
	 */
	mouse?(event: BufMouseEvent): boolean | { readonly current: false };
	/** Drop cached layout when pi-tui invalidates a window showing this buffer, such as after a theme change. */
	invalidate?(): void;
}

/**
 * A buffer whose content is one live pi-tui component. A component has one parent, so the buffer
 * shows in at most one window: a second window on it throws. In a split the component is the
 * window's own layout child, so pi-tui sizes, clips and routes the mouse to it as it does for its
 * own views; in a float it draws inside the float's overlay, which hands it the overlay's mouse
 * events. Keys reach it through the buffer's neo-pi context, as for a line buffer.
 */
export interface ComponentBuf extends BufBase {
	readonly kind: "component";
	/**
	 * The component the window shows. A caller's buffer keeps the one it was created with. A
	 * built-in buffer gets pi's on every mount and has none outside fullscreen.
	 */
	component: Component | undefined;
}

/**
 * A mouse event in a line buffer's window, in the window's cells: `x` and `y` count from the
 * window's top-left, and `width` and
 * `height` are the window's, whatever the buffer drew. `row` is the row of what `render` returned
 * under the pointer: `y` plus the window's scroll, which is not 0 only when `render` returned more
 * rows than the window has.
 */
export interface BufMouseEvent extends TuiMouseEvent {
	readonly row: number;
}

export interface Win {
	/** Window ids count from 1; 1 is the first window, which shows the session buffer. */
	readonly id: number;
	/** The buffer this window shows; `winSetBuf` changes it. */
	buf: Buf;
	/** Whether `ctrl+w` movement and cycling stop at this window; `winSetConfig` changes it. */
	readonly focusable: boolean;
}

/** A window's options, as `nvim_win_set_config` takes them. */
export interface WinConfig {
	/** Whether `ctrl+w` movement and cycling stop at the window. `setCurrentWin` reaches it either way. */
	focusable?: boolean;
	/** New options for a float window; throws for a window in the tree. */
	float?: FloatConfig;
}

/** Where `openWin` puts a new window, as in `nvim_open_win`'s `split`. */
export type Side = "left" | "right" | "above" | "below";

/** A window's extent along its split's axis: cells, or a percentage of the parent such as `"36%"`. */
export type Size = number | `${number}%`;

/** `row` windows sit side by side, `col` windows stack: the axis a split divides. */
export type Dir = "row" | "col";

/** Where `openWin` puts a new window: beside another as a split, or on the screen as a float. */
export type OpenConfig = SplitConfig | FloatOpenConfig;

/** A split in the tree, as `nvim_open_win` takes a `split`. */
export interface SplitConfig {
	/** Which side of `win` the new window takes. */
	split: Side;
	/** The window to split. The current window by default; its buffer stays where it is. */
	win?: Win;
	/**
	 * Columns for `left`/`right`, rows for `above`/`below`, as cells or a percentage of the
	 * target. Half the target without one; a percentage needs a painted frame to take its share of.
	 * `"auto"`, for `above`/`below` only, takes the rows the buffer draws, none when it draws none:
	 * the window draws no separator, `ctrl+w =` leaves it alone, and it is no body window.
	 */
	size?: Size | "auto";
	/** Whether `ctrl+w` movement and cycling stop at the new window; `true` without one. */
	focusable?: boolean;
	/** `false` draws no separator beside the new window, for one a cell or so wide. The user's setting without one. */
	separator?: boolean;
}

/** A window outside the tree, shown as one pi-tui overlay over the fullscreen mount. */
export interface FloatOpenConfig {
	float: FloatConfig;
}

/**
 * Where a float sits on the screen for one frame: the fields `FloatConfig.layout` may change,
 * named as pi-tui's `OverlayOptions` take them.
 */
export interface FloatPlacement {
	/** One of pi-tui's overlay anchors. `"center"` without one. */
	anchor?: OverlayAnchor;
	/** Row and column on the terminal, or a percentage of it. */
	row?: SizeValue;
	col?: SizeValue;
	/** Columns wide, or a percentage of the terminal's width. */
	width?: SizeValue;
	/** Rows tall, or a percentage of the terminal's height; `"auto"` takes the rows the buffer draws. */
	height?: SizeValue | "auto";
	/** Margin from the terminal's edges. A number applies to all four sides. */
	margin?: OverlayMargin | number;
}

/**
 * A float window's options, as `nvim_open_win` takes `relative`, `anchor`, `row`, `col`,
 * `width` and `height`. A float is one pi-tui overlay over the fullscreen mount, outside the tree.
 */
export interface FloatConfig extends FloatPlacement {
	/** Whether `ctrl+w` cycling, a click and pi-tui's keyboard focus stop at the float; `true` by default. */
	focusable?: boolean;
	/** Install neo-pi's glass compositor for this float: rows the buffer marks with `glass` blend what is behind them. */
	glass?: boolean;
	/**
	 * Runs every frame before the float is placed: the placement fields to use for this frame, or
	 * `false` to hide the float for this frame.
	 */
	layout?: (columns: number, rows: number) => FloatPlacement | false;
}

/** Where `winMove` puts a window, as `nvim_win_set_config` takes `split`. */
export interface MoveConfig {
	/** Which side of the target the window takes. */
	split: Side;
	/**
	 * The window whose place the moved window shares. Without one it goes to the far edge of the
	 * screen at full height or width, as `ctrl+w H`, `J`, `K` and `L` do.
	 */
	win?: Win;
}

/**
 * The options a node adds itself to its parent split with. A `basis` of `"auto"` takes the rows its
 * content draws, as pi's dock does: the other children share what it leaves.
 */
export interface Sizing {
	basis: number | "auto";
	grow: number;
	shrink: number;
	minSize: number;
}

export interface WinNode {
	kind: "win";
	win: Window;
	sizing: Sizing;
	parent?: SplitNode;
}

export interface SplitNode {
	kind: "split";
	dir: Dir;
	stack: VStack | HStack;
	children: Node[];
	sizing: Sizing;
	parent?: SplitNode;
	/** Whether separators draw between this split's children; unset follows the parent, then the user's setting. */
	separators?: boolean;
	/** One separator per boundary, kept so a frame drawn twice puts each in the same cells. */
	seps?: Separator[];
}

export type Node = WinNode | SplitNode;

/** A window and the component that draws it. Callers hold the handle, which has `id`, `buf` and `focusable`. */
export interface Window extends Win {
	focusable: boolean;
	/**
	 * pi's transcript scroll view, a view of pi's dock, the pane of the window's own buffer or a
	 * float's overlay component; undefined outside a mount, and for a float no mount draws.
	 */
	view?: Component;
	/** Whether its boundaries hold no separator, whatever its split draws. */
	bare?: boolean;
	/** Opened with `size: "auto"`: as tall as its content in a column, and no body window. */
	hugs?: boolean;
	/** The pane behind `view` when the window shows a line buffer. */
	pane?: Pane;
}

/** What callers subscribe to, named after neovim's autocmds. */
export interface Events {
	/** A window became current. */
	WinEnter: Win;
	/** A window stopped being current. */
	WinLeave: Win;
	/** A window closed. Its buffer stays, hidden, until `bufDelete`. */
	WinClosed: Win;
	/** A buffer became the current window's. */
	BufEnter: Buf;
	/** A buffer was deleted; the windows that showed it closed first. */
	BufDelete: Buf;
}

export type EventName = keyof Events;

/** A pane of a layout: a buffer, and how much of the parent's axis it takes. */
export interface LayoutLeaf {
	buf: Buf;
	size?: Size;
}

/** A layout node: its children side by side (`row`) or stacked (`col`). */
export interface LayoutSplit {
	dir: Dir;
	children: LayoutSpec[];
	/** The share of this node's place in its parent, as a leaf's `size` is. */
	size?: Size;
}

/**
 * The tree `openLayout` opens: a leaf names a buffer, a node splits its place among its children.
 * A size is in cells, or a percentage of the parent along its axis, such as `"36%"`.
 */
export type LayoutSpec = LayoutLeaf | LayoutSplit;

export interface LayoutOptions {
	/** The window whose place the layout takes. The session window, the session log, by default. */
	win?: Win;
	/**
	 * Whether the layout's splits draw separators between their panes, one cell of the layout each.
	 * The user's setting, on unless it is turned off, by default.
	 */
	separators?: boolean;
	/**
	 * `"screen"` measures the layout against the whole screen and hides the windows of the status,
	 * prompt and footer buffers: the tree gets every row. They come back while the user types into
	 * the prompt, and the prompt's alone for a dialog in its slot. The tree gives up the rows they take. Without it, they stay below the windows.
	 */
	cover?: "screen";
}

/** What `openLayout` hands back: the panes of one layout. */
export interface Layout {
	/** The layout's windows that are still open, in the order the spec names them. */
	wins(): Win[];
	/** Make the window showing `buf` current. Throws when this layout shows no such window. */
	focus(buf: Buf): Win;
	/**
	 * Close the layout: its windows close, its buffers stay open, and the buffer the place had comes
	 * back in the window whose place it took, or in a window of the layout when that one had already
	 * closed. Closing twice changes nothing.
	 */
	close(): void;
}
