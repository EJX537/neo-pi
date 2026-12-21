/**
 * Buffers and windows, modelled on neovim: a buffer holds content that a component draws at the
 * window's width and height, and windows split their area in a tree that nests. Buffers and
 * windows are handles (`{ id, buf }`) and every operation is a function.
 *
 * The model, the calls, the events, the separators and the layouts are in
 * [`docs/windows.md`](../../docs/windows.md).
 */

export { bufDelete, bufRedraw, createBuf, footerBuf, listBufs, promptBuf, sessionBuf, statusBuf } from "./buffers.ts";
export { on } from "./events.ts";
export { windowBindings, windowCommands } from "./keys.ts";
export { openLayout } from "./layout.ts";
export { adoptMounted, editorFocused, installWindows } from "./mount.ts";
export type {
	Buf,
	BufMouseEvent,
	ComponentBuf,
	FloatConfig,
	FloatOpenConfig,
	FloatPlacement,
	Layout,
	LayoutLeaf,
	LayoutOptions,
	LayoutSpec,
	LayoutSplit,
	LineBuf,
	MoveConfig,
	OpenConfig,
	Size,
	SplitConfig,
	Win,
	WinConfig,
} from "./types.ts";
export { getCurrentWin, listWins, openWin, rectOf, setCurrentWin, winClose, winMove, winScroll, winSetBuf, winSetConfig } from "./windows.ts";
