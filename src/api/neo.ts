/**
 * The api as neo-pi holds it: one object, `neo`, built from neo-pi's own modules. Only neo-pi's
 * factory evaluates it, through `installApi()` (`./install.ts`), which stores it in the slot
 * (`./slot.ts`). A consumer imports `neo-pi` (`./client.ts`), which forwards to it.
 *
 * The namespaces follow the areas of the library: `keys`, `cells`, `copy`, `patch`,
 * `defaults`, `ui`, `windows`, `live`, `preview`.
 */

import { EXTENSION_PRIORITY, NATIVE_PRIORITY } from "./priority.ts";
import { activeHolds, holdReload } from "./reload.ts";
import { runAction, runSlash } from "./run.ts";
import { registerCodeRenderer } from "../blocks/code.ts";
import { markdownFields } from "../blocks/markdown.ts";
import { registerBlockSplitter } from "../blocks/registry.ts";
import { cellActions, registerCellAction } from "../cells/actions.ts";
import { copyPngToClipboard } from "../cells/clipboard.ts";
import { cellTypeOf, registerCell } from "../cells/registry.ts";
import { COPY_SELECTION, insideMargin, SELECTION_COLUMNS, SELECTION_OFFSET, SELECTION_ROWS } from "../copy/protocol/selection.ts";
import { registerCommand, registerContext, registerMode, setLayer } from "../core/registry.ts";
import { ANY } from "../core/types.ts";
import { PICKER, RESUME, TREE } from "../defaults/pickers.ts";
import { claimIndicator, formatMode, onIndicatorClaim } from "../host/indicator.ts";
import { editsText, isMainEditor, isPaste } from "../host/keys.ts";
import { frameRect } from "../host/locate.ts";
import { getModes, onCommand, registerFocusProvider, registerSurface, subscribe } from "../host/surfaces.ts";
import { Tint, tintRow } from "../host/tint.ts";
import { interactiveMode, toolDefinition } from "../patch/interactive.ts";
import { original, patch } from "../patch/patch.ts";
import { componentHandleMouse, componentRender, handleSessionCommand, interactiveInit, sessionBuildIndex, sessionPreparePrompt, sessionRewriteFile, sessionSystemPrompt, showModelSelector, showScopedModelsSelector, showSessionSelector, showThinkingSelector, showTreeSelector, terminalWrite, tuiPrepareKitty } from "../patch/targets.ts";
import { captureTui } from "../patch/tui.ts";
import { notify } from "../notices/notify.ts";
import { registerUserCellRenderer } from "../user/cell.ts";
import { dropLive, elapsed, live, spinner } from "../live/index.ts";
import { isCell, messageOf } from "../defaults/cells.ts";
import { focusTints } from "../host/focus.ts";
import { drawPreview, livePiRender, toolRow } from "../preview/index.ts";
import { band, keepBackground, reopenBackground, truncate } from "../ui/ansi.ts";
import { earlierLines, expandKey, formatDuration, liveWord, moreCount, moreLines } from "../ui/cell-chrome.ts";
import { activeChip, inactiveChip } from "../ui/chips.ts";
import { fit } from "../ui/fit.ts";
import { FoldList } from "../ui/folds.ts";
import { frame } from "../ui/frame.ts";
import { glass, installGlass } from "../ui/glass.ts";
import { BandedLines, CutLines, Lines } from "../ui/lines.ts";
import { NERD_FONTS } from "../ui/nerd-fonts.ts";
import { outputPad } from "../ui/output-pad.ts";
import { contains, onPointer } from "../ui/pointer.ts";
import { Clipped, Indent, Row } from "../ui/rows.ts";
import { oneLine, trimBlank } from "../ui/text.ts";
import { toolBox } from "../ui/tool-box.ts";
import { rail, registerRail } from "../ui/rail.ts";
import { frameContentColumns, frameInner, frameLines, toneOf, TONES } from "../ui/tool-frame.ts";
import { toolGlyph, toolGlyphChar } from "../ui/tool-glyph.ts";
import { registerTool } from "../ui/tool-style.ts";
import { SPINNER, SPINNER_FRAME_MS, spinnerFrame } from "../ui/spinner.ts";
import { toolLabel } from "../ui/tool-name.ts";
import { requestRepaint } from "../ui/view-repaint.ts";
import { bufDelete, bufRedraw, createBuf, footerBuf, listBufs, promptBuf, sessionBuf, statusBuf } from "../windows/buffers.ts";
import { on } from "../windows/events.ts";
import { openLayout } from "../windows/layout.ts";
import { editorFocused, holdPrompt } from "../windows/mount.ts";
import { sessionCell } from "../actions/target.ts";
import { entryOf } from "../cells/entries.ts";
import { attachBelow, attachments } from "../host/attach.ts";
import { getCurrentWin, listWins, openWin, rectOf, setCurrentWin, winClose, winMove, winScroll, winSetBuf, winSetConfig } from "../windows/windows.ts";

/**
 * The api's types, re-exported from the module that declares each one, for `client.ts` to pass on.
 * Classes come as types too: a consumer constructs one through `neo.ui`.
 */
export type { Tint } from "../host/tint.ts";
export type { FoldList } from "../ui/folds.ts";
export type { BandedLines, CutLines, Lines } from "../ui/lines.ts";
export type { Clipped, Indent, Row } from "../ui/rows.ts";
export type { ReloadHold, ReloadStop } from "./reload.ts";
export type { CodeBlockSource, CodeBlockView, CodeRenderer } from "../blocks/code.ts";
export type { MarkdownFields } from "../blocks/markdown.ts";
export type { BlockRequest, BlockSplitter } from "../blocks/registry.ts";
export type { CellAction, CellType } from "../cells/registry.ts";
export type { RowPlace, RowPlaces, Unit } from "../copy/protocol/rows.ts";
export type { ColumnsSourced, ContentColumns, RowOffset, RowsSourced, SelectedLine, SelectionSourced } from "../copy/protocol/selection.ts";
export type { HelpNode } from "../core/help.ts";
export type { Command, ContextDef, Diagnostic, Layer, LayerBindings, ModeDef, Position } from "../core/types.ts";
export type { Config } from "../host/code-config.ts";
export type { CommandRun, FocusProvider, KeyEvent, ModeState, ModesApi, PiHost, Surface } from "../host/surfaces.ts";
export type { LiveSlot } from "../live/state.ts";
export type { MessageSettings, Notice, NoticeHistoryEntry, NoticeKind, NoticeShow, NoticeView, NotifyOptions } from "../notices/types.ts";
export type { AltScreenInternals, ContainerInternals, PromptOptions, SessionManagerInternals } from "../patch/targets.ts";
export type { PiRender } from "../preview/cells.ts";
export type {
	ElementContext,
	ElementDraw,
	ElementKind,
	ElementOf,
	EntryRange,
	PreviewDraw,
	PreviewElement,
	PreviewOptions,
	SessionPreview,
} from "../preview/types.ts";
export type { KeyHints } from "../ui/cell-chrome.ts";
export type { FoldItem } from "../ui/folds.ts";
export type { FrameEdge } from "../ui/frame.ts";
export type { RailPainter } from "../ui/rail.ts";
export type { FrameTheme, FrameTone } from "../ui/tool-frame.ts";
export type { ToolGlyph, ToolStyle } from "../ui/tool-style.ts";
export type { Rect } from "../host/locate.ts";
export type { AttachedRows, AttachHandle, AttachOptions } from "../host/attach.ts";
export type { UserCellDraw, UserCellRenderer } from "../user/cell.ts";
export type { Buf, BufMouseEvent, ComponentBuf, FloatConfig, FloatOpenConfig, FloatPlacement, Layout, LayoutLeaf, LayoutOptions, LayoutSpec, LayoutSplit, LineBuf, MoveConfig, OpenConfig, Size, SplitConfig, Win, WinConfig } from "../windows/types.ts";


/** The api. */
export const neo = {
	notify,
	keys: { ANY, EXTENSION_PRIORITY, NATIVE_PRIORITY, Tint, activeHolds, claimIndicator, editsText, editorFocused, focusTints, formatMode, getModes, holdReload, isMainEditor, isPaste, onCommand, onIndicatorClaim, registerCommand, registerContext, registerFocusProvider, registerMode, registerSurface, runAction, runSlash, setLayer, subscribe, tintRow },
	cells: { cellActions, cellTypeOf, copyPngToClipboard, entryOf, markdownFields, registerBlockSplitter, registerCell, registerCellAction, registerCodeRenderer, registerUserCellRenderer, sessionCell },
	copy: { COPY_SELECTION, SELECTION_COLUMNS, SELECTION_OFFSET, SELECTION_ROWS, insideMargin },
	patch: { captureTui, componentHandleMouse, componentRender, handleSessionCommand, interactiveInit, interactiveMode, original, patch, sessionBuildIndex, sessionPreparePrompt, sessionRewriteFile, sessionSystemPrompt, showModelSelector, showScopedModelsSelector, showSessionSelector, showThinkingSelector, showTreeSelector, terminalWrite, toolDefinition, tuiPrepareKitty },
	defaults: { PICKER, RESUME, TREE, isCell, messageOf },
	ui: { BandedLines, Clipped, CutLines, FoldList, Indent, Lines, NERD_FONTS, Row, SPINNER, SPINNER_FRAME_MS, TONES, activeChip, attachBelow, attachments, band, contains, earlierLines, expandKey, fit, formatDuration, frame, frameContentColumns, frameInner, frameLines, frameRect, glass, inactiveChip, installGlass, keepBackground, liveWord, moreCount, moreLines, onPointer, oneLine, outputPad, rail, registerRail, registerTool, reopenBackground, requestRepaint, spinnerFrame, toneOf, toolBox, toolGlyph, toolGlyphChar, toolLabel, trimBlank, truncate },
	windows: { bufDelete, bufRedraw, createBuf, footerBuf, getCurrentWin, holdPrompt, listBufs, listWins, on, openLayout, openWin, promptBuf, rectOf, sessionBuf, setCurrentWin, statusBuf, winClose, winMove, winScroll, winSetBuf, winSetConfig },
	live: { dropLive, elapsed, live, spinner },
	preview: { drawPreview, livePiRender, toolRow },
};

/** The api's type, to pass `neo` around or stand in for it in a test. */
export type NeoPi = typeof neo;
