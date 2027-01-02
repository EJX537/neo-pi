/**
 * Every pi internal that extensions patch, in one place.
 *
 * An entry notes the private state its layers rely on, which `npm run check:patches` cannot
 * see, and who layers on it.
 */

import {
	AgentSession,
	AssistantMessageComponent,
	type ExtensionRunner,
	InteractiveMode,
	type MarkdownTransformer,
	type FileEntry,
	SessionManager,
	ToolExecutionComponent,
	type ToolRenderers,
	UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import type { Component, Container, MarkdownTheme, StackEntry, TUI, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { Container as PiContainer, Editor, Image, ScrollView, TuiAltScreen } from "@earendil-works/pi-tui";
import type { ChildLinesRecord } from "./children.ts";
import { type Target, target } from "./patch.ts";

// ── pi-coding-agent ──────────────────────────────────────────────────────────

/** The private `ToolExecutionComponent` state that a toggle reads. Not patched: pi's cell keeps it. */
export interface ToolExecutionInternals {
	expanded: boolean;
	setExpanded(expanded: boolean): void;
	/** Rows the renderer drew when it draws its own frame (`renderShell: "self"`), else 0. */
	selfRenderHeight: number;
	/** Holds that renderer's component; pi's cell draws one blank row above it. */
	selfRenderContainer: Container;
}

/** The private `CustomMessageComponent` state that a toggle reads. Not patched. */
export interface CustomMessageInternals {
	_expanded: boolean;
	setExpanded(expanded: boolean): void;
}

/** The private `AssistantMessageComponent` state that `updateContent` layers read. */
export interface AssistantInternals {
	/** One child per content block; assistant text is a direct `Markdown` child. */
	contentContainer: Container;
	isStreaming: boolean;
}

/**
 * Rebuilds an assistant message's children from its content. `neo-pi.blocks` owns this target
 * and runs the splitters registered through `registerBlockSplitter` after `next`; the boundary
 * test refuses any other layer.
 */
export const assistantUpdateContent = target<AssistantInternals, [message: unknown, isStreaming?: boolean], void>({
	id: "AssistantMessageComponent.updateContent",
	host: () => AssistantMessageComponent.prototype,
	key: "updateContent",
});

/** `neo-pi.user-cell` (0) draws the user message through the renderer an extension registers. */
export const userMessageRender = target<Component, [width: number], string[]>({
	id: "UserMessageComponent.render",
	host: () => UserMessageComponent.prototype,
	key: "render",
});

/** Titles a tool that has no `renderCall`; `display.fallbackTitle` swaps in a readable name. */
export const toolCallFallback = target<{ toolName: string }, [], unknown>({
	id: "ToolExecutionComponent.createCallFallback",
	host: () => ToolExecutionComponent.prototype,
	key: "createCallFallback",
});

/** The system-prompt options `AgentSession` keeps privately. */
export interface PromptOptions {
	customPrompt?: string;
	forceSystemPrompt?: string;
}

/** The system message `_preparePromptAndToolLoadout` returns: what pi persists and sends. */
interface SystemMessageUpdate {
	role: "system";
	content: string;
	sections?: Record<string, string | null>;
	timestamp: number;
}

/** The private `AgentSession` state that prompt layers read. */
interface SessionInternals {
	agent: { state: { messages: unknown[] } };
	_runSystemPromptOptions?: PromptOptions;
	_baseSystemPromptOptions: PromptOptions;
}

/**
 * Diffs the prompt sections it builds against the transcript and returns undefined when nothing
 * changed.
 */
export const sessionPreparePrompt = target<SessionInternals, [options: PromptOptions, messages?: unknown[]], SystemMessageUpdate | undefined>({
	id: "AgentSession._preparePromptAndToolLoadout",
	host: () => AgentSession.prototype,
	key: "_preparePromptAndToolLoadout",
});

/** The getter behind `ctx.getSystemPrompt()`. */
export const sessionSystemPrompt = target<SessionInternals, [], string>({
	id: "AgentSession.systemPrompt (getter)",
	host: () => AgentSession.prototype,
	key: "systemPrompt",
	accessor: "get",
});

/** What `reload` is called with: a hook pi runs once the new runtime is built, before `session_start`. */
interface SessionReloadOptions {
	beforeSessionStart?: () => void | Promise<void>;
}

/**
 * Restarts every extension, and answers `ctx.reload()` in print and rpc mode. It already throws
 * while pi streams or compacts, so a layer refuses with a rejected promise, never with a throw.
 * `neo-pi.reload-hold` refuses while a hold is active.
 */
export const sessionReload = target<unknown, [options?: SessionReloadOptions], Promise<void>>({
	id: "AgentSession.reload",
	host: () => AgentSession.prototype,
	key: "reload",
});

/**
 * The private `SessionManager` state that removing entries reads and writes. pi's public API
 * only appends; these are the only way to take entries out of a session.
 */
export interface SessionManagerInternals {
	/** The header and every entry, in file order. */
	fileEntries: FileEntry[];
	leafId: string | null;
	/** Whether the session file exists. Until it does, `_persist` creates it with `wx`, so it must not be written early. */
	flushed: boolean;
}

/**
 * Rebuilds `byId`, the labels and `leafId` from `fileEntries`, and sets `leafId` to the last
 * entry: a caller restores the leaf after it. Read only: call it through `original`,
 * after a change to `fileEntries`.
 */
export const sessionBuildIndex = target<SessionManagerInternals, [], void>({
	id: "SessionManager._buildIndex",
	host: () => SessionManager.prototype as object,
	key: "_buildIndex",
});

/** Writes `fileEntries` over the session file, synchronously, when the session persists. Read only. */
export const sessionRewriteFile = target<SessionManagerInternals, [], void>({
	id: "SessionManager._rewriteFile",
	host: () => SessionManager.prototype as object,
	key: "_rewriteFile",
});

/** The private `InteractiveMode` state that `init` layers read. */
interface InteractiveInternals {
	editorContainer: Container;
	footerContainer: Container;
	editor: Component;
	footer: Component;
	ui: { requestRender(): void };
}

/**
 * Paints the first frame before extensions bind. An extension that replaces pi's
 * editor or footer empties its slot around it, so pi's own does not flash.
 */
export const interactiveInit = target<InteractiveInternals, [], Promise<void>>({
	id: "InteractiveMode.init",
	host: () => InteractiveMode.prototype,
	key: "init",
});

/** The private `InteractiveMode` state that a preview reads: the inputs `addMessageToChat` builds its components with. */
export interface InteractiveToolInternals {
	/** pi builds one before the mode, but a caller may ask before it exists. */
	session?: { readonly extensionRunner: ExtensionRunner };
	/** From the `outputPad` setting. */
	outputPad: number;
	/** pi's own TUI, not the proxy extensions get. */
	ui: TUI;
	/** pi's prompt slot in its dock: holds the main editor, or a dialog in its place. */
	editorContainer: Container;
	/** From the `hideThinkingBlock` setting, toggled by `app.thinking.toggle`. */
	hideThinkingBlock: boolean;
	/** The row a hidden run of thinking draws; an extension may set it. */
	hiddenThinkingLabel: string;
	/** Toggled by `app.tools.expand`. */
	toolOutputExpanded: boolean;
	getRegisteredToolDefinition(toolName: string): ToolRenderers | undefined;
	/** pi's Markdown theme with the code block indent of its settings. Reads the session. */
	getMarkdownThemeWithSettings(): MarkdownTheme;
	/** pi's Mermaid transformer and every extension's. Reads the session. */
	getMarkdownTransformers(): MarkdownTransformer[];
}

/** The private `InteractiveMode` state a layer on `addMessageToChat` reads. */
export interface InteractiveChatInternals {
	/** The chat transcript container; a message component is appended here. */
	chatContainer: Container;
}

/** The message fields entry resolution reads, whichever pi message role carries them. */
export interface ChatMessageInternals {
	role?: string;
	content?: unknown;
	customType?: string;
	display?: boolean;
	details?: unknown;
	summary?: string;
	tokensBefore?: number;
	command?: string;
}

/**
 * Builds pi's component for one message and appends it to the chat. A layer records the message
 * object for each component the call adds; pi sets `messageId` only on a rebuild from the session.
 * `neo-pi.messages` owns this target.
 */
export const interactiveAddMessageToChat = target<InteractiveChatInternals, [message: ChatMessageInternals, options?: { messageId?: string; timestamp?: string }], void>({
	id: "InteractiveMode.addMessageToChat",
	host: () => InteractiveMode.prototype,
	key: "addMessageToChat",
});

/**
 * The renderers the session log draws a tool call with, registered resolvers included.
 * `neo-pi.preview` calls `original` on the instance the `init` layer keeps, so a preview draws a
 * tool cell the way the log draws it.
 */
export const interactiveToolDefinition = target<InteractiveToolInternals, [toolName: string], ToolRenderers | undefined>({
	id: "InteractiveMode.getRegisteredToolDefinition",
	host: () => InteractiveMode.prototype,
	key: "getRegisteredToolDefinition",
});

/** The private `InteractiveMode` state that a layer replacing a picker reads. */
interface InteractivePickerInternals {
	/** Holds pi's prompt, or the picker in its place while one is open. */
	editorContainer: Container;
	editor: Component;
	/** pi's live session: the tree picker lists its transcript, the session picker its files. */
	session: unknown;
	ui: TUI;
}

/** pi's tree picker: `/tree`, the `app.session.tree` key and the double `escape`. An extension may replace it. */
export const showTreeSelector = target<InteractivePickerInternals, [initialSelectedId?: string], void>({
	id: "InteractiveMode.showTreeSelector",
	host: () => InteractiveMode.prototype,
	key: "showTreeSelector",
});

/** pi's session picker: `/resume` and the `app.session.resume` key. An extension may replace it. */
export const showSessionSelector = target<InteractivePickerInternals, [], void>({
	id: "InteractiveMode.showSessionSelector",
	host: () => InteractiveMode.prototype,
	key: "showSessionSelector",
});

/**
 * pi's model selector: `/model` with no search term, `/model <term>` with no exact match, and the
 * `app.model.select` key. An extension may replace it.
 */
export const showModelSelector = target<InteractivePickerInternals, [initialSearchInput?: string], void>({
	id: "InteractiveMode.showModelSelector",
	host: () => InteractiveMode.prototype,
	key: "showModelSelector",
});

/** pi's scoped models screen: `/scoped-models`. An extension may replace it. */
export const showScopedModelsSelector = target<InteractivePickerInternals, [], void>({
	id: "InteractiveMode.showModelsSelector",
	host: () => InteractiveMode.prototype,
	key: "showModelsSelector",
});

/** pi's thinking level picker: `/thinking` with no level. An extension may replace it. */
export const showThinkingSelector = target<InteractivePickerInternals, [], void>({
	id: "InteractiveMode.showThinkingSelector",
	host: () => InteractiveMode.prototype,
	key: "showThinkingSelector",
});

/**
 * pi's `/session`: it adds the session's info to the chat. An extension may show it elsewhere:
 * `original` runs on an object that stands in for the mode's chat.
 */
export const handleSessionCommand = target<InteractivePickerInternals, [], void>({
	id: "InteractiveMode.handleSessionCommand",
	host: () => InteractiveMode.prototype,
	key: "handleSessionCommand",
});

/** The private `InteractiveMode` state that a reload layer reads. */
export interface InteractiveReloadInternals {
	/** pi's one-line notice above the prompt: the same slot its own refusals use. */
	showWarning(message: string): void;
}

/** The interactive reload: `/reload`, its keys, and an extension command's `ctx.reload()`. */
export const interactiveReloadCommand = target<InteractiveReloadInternals, [], Promise<void>>({
	id: "InteractiveMode.handleReloadCommand",
	host: () => InteractiveMode.prototype as object,
	key: "handleReloadCommand",
});

/**
 * The private `InteractiveMode` state that pi's three ephemeral transcript lines write: the chat
 * container, the output padding and the render request.
 */
export interface InteractiveNoticeInternals {
	chatContainer: Container;
	outputPad: number;
	ui: { requestRender(): void };
}

/**
 * pi's ephemeral lines: `showError`, `showWarning` and `showStatus` append a line to the chat
 * transcript, and `ctx.ui.notify` reaches the same three through `showExtensionNotify`. A layer
 * records the notice and always calls `next`, so pi's transcript behaviour does not change.
 */
export const interactiveShowError = target<InteractiveNoticeInternals, [message: string], void>({
	id: "InteractiveMode.showError",
	host: () => InteractiveMode.prototype,
	key: "showError",
});

export const interactiveShowWarning = target<InteractiveNoticeInternals, [message: string], void>({
	id: "InteractiveMode.showWarning",
	host: () => InteractiveMode.prototype,
	key: "showWarning",
});

export const interactiveShowStatus = target<InteractiveNoticeInternals, [message: string], void>({
	id: "InteractiveMode.showStatus",
	host: () => InteractiveMode.prototype,
	key: "showStatus",
});

/**
 * pi's TUI mode switch: refuses while any overlay is in its renderer's stack, including a
 * non-capturing one. `neo-pi.windows` detaches every float window's overlay before the switch and
 * attaches the floats again after it, on the renderer there is then.
 */
export const interactiveSwitchTuiMode = target<unknown, [mode: string, restoreProgress?: boolean, startRenderer?: boolean], boolean>({
	id: "InteractiveMode.switchTuiMode",
	host: () => InteractiveMode.prototype as object,
	key: "switchTuiMode",
});

// ── pi-tui ───────────────────────────────────────────────────────────────────

// pi hands extensions a proxy over the renderer that is live, and builds a new one when
// `/settings` changes the TUI mode. A wrapper on that instance stops at the switch; one on the
// prototype reaches every renderer pi builds, and its layers see the real one as `this`.

/** The private `Editor` state that `neo-pi.autocomplete` reads. */
interface EditorMenuInternals {
	/** Null while no menu is open. */
	autocompleteState: "regular" | "force" | null;
	getText(): string;
	/** Asks the provider again for the open menu, and closes it when there is nothing to list. */
	updateAutocomplete(): void;
}

/**
 * One key in a prompt or a dialog's text field, after `CustomEditor` took pi's app keys.
 * `neo-pi.autocomplete` refreshes an open menu after a key that changed the text.
 */
export const editorHandleInput = target<EditorMenuInternals, [data: string], void>({
	id: "Editor.handleInput",
	host: () => Editor.prototype,
	key: "handleInput",
});

/** pi-tui's unexported `TuiBase`, the parent of `TuiAltScreen`. */
const tuiBase = () => Object.getPrototypeOf(TuiAltScreen.prototype) as object;

/** Only fullscreen mode receives mouse input. `neo-pi/src/ui/pointer.ts` reports moves and presses, and `neo-pi.focus` finds the cell under the pointer. */
export const overlayMouseDispatch = target<unknown, [event: TuiMouseEvent], unknown>({
	id: "TuiBase.dispatchMouseToOverlay",
	host: tuiBase,
	key: "dispatchMouseToOverlay",
});

/** `neo-pi/src/ui/glass.ts` blends the rows marked as glass. */
export const overlayComposite = target<unknown, [baseLine: string, overlayLine: string, startCol: number, overlayWidth: number, totalWidth: number], string>({
	id: "TuiBase.compositeLineAt",
	host: tuiBase,
	key: "compositeLineAt",
});

/**
 * pi-tui's SGR mouse parser. `neo-pi.wheel` drops the wheel codes that its wheel parser passes
 * over, so a horizontal scroll is not read as a press.
 */
export const sgrMouseParse = target<unknown, [data: string], { button: number; x: number; y: number; release: boolean } | undefined>({
	id: "TuiAltScreen.parseSgrMouseEvent",
	host: () => TuiAltScreen.prototype,
	key: "parseSgrMouseEvent",
});

/** A right-press resolves inside it: a cell claims the press while it runs, and the innermost claim wins. */
export const layoutMouseDispatch = target<{ requestRender(): void }, [event: TuiMouseEvent], unknown>({
	id: "TuiAltScreen.dispatchMouseToLayout",
	host: () => TuiAltScreen.prototype,
	key: "dispatchMouseToLayout",
});

/** The parts of the live TUI that `neo-pi.live` reads; the optional fields exist in fullscreen only. */
export interface LineResetsInternals {
	mode: string;
	stopped: boolean;
	terminal: { columns: number; rows: number; write(data: string): void };
	requestRender(): void;
	/** False once the exit transcript is being written. */
	altScreenActive?: boolean;
	getSelectionBounds?(): unknown;
	activeSearch?: unknown;
}

/**
 * Finishes a frame's lines just before the diff, and the exit transcript. `neo-pi.live` strips
 * its markers here and records where they land on screen.
 */
export const tuiApplyLineResets = target<LineResetsInternals, [lines: string[]], string[]>({
	id: "TuiBase.applyLineResets",
	host: tuiBase,
	key: "applyLineResets",
});

/**
 * Readies one text line for the terminal. Every line a `TuiMainScreen` writes passes through it,
 * among them the transcript pi prints while the external editor runs; `neo-pi.live` strips its
 * markers there too, since that output skips `applyLineResets`.
 */
export const tuiPrepareTextLine = target<unknown, [line: string], string>({
	id: "TuiBase.prepareTextLine",
	host: tuiBase,
	key: "prepareTextLine",
});

/**
 * Runs on every renderer pi builds, and again after a suspend or the external editor.
 * `neo-pi.renderer` starts the modal-keys host on the first fullscreen one and moves the
 * jump-to-latest label onto each new one.
 */
export const tuiStart = target<{ mode: string }, [], void>({
	id: "TuiBase.start",
	host: tuiBase,
	key: "start",
});

/**
 * Every chunk of terminal input, before pi's listeners and the focused component see it.
 * `neo-pi.resize` renders the cells a resize put off, so a key or a click reads real rows.
 */
export const tuiTerminalInput = target<unknown, [data: string], void>({
	id: "TuiBase.handleTerminalInput",
	host: tuiBase,
	key: "handleTerminalInput",
});

/** A point of pi's fullscreen selection, in screen or scroll-content coordinates. */
export interface SelectionPoint {
	row: number;
	col: number;
	boundary?: boolean;
	/** Set when the point is in a scroll view's content coordinates. */
	scrollView?: object;
}

export interface SelectionBounds {
	start: SelectionPoint;
	end: SelectionPoint;
}

/** A box of pi's private layout frame; scroll views keep their rendered content lines. */
export interface LayoutBoxInternals {
	component: Component;
	/** Screen position and size; `clip` is the part of the screen the box may draw in. */
	rect: { x: number; y: number; width: number; height: number };
	clip: { x: number; y: number; width: number; height: number };
	children: LayoutBoxInternals[];
	/** What a leaf box draws. */
	lines?: readonly string[];
	/** Rows of a leaf box's output scrolled out above its rect (an editor keeping its cursor in view). */
	lineOffset?: number;
	scrollView?: object;
	scrollContentLines?: readonly string[];
}

/**
 * pi-tui 1.11's private symbol on `Container` that renders the children into their kept child
 * lines. `neo-pi.attach` layers on it to insert attached rows between the kept entries, leaving
 * the container's own `children` untouched.
 */
const containerChildLinesKey: PropertyKey =
	Object.getOwnPropertySymbols(PiContainer.prototype).find((symbol) => symbol.description === "renderChildLines") ?? Symbol("renderChildLines");

/**
 * A container's line assembly: `Container[RENDER_CHILD_LINES](width)` returns the kept child
 * lines. The layer returns a record with the attached rows added after their cell's entry.
 */
export const containerRenderChildLines = target<Container, [width: number], ChildLinesRecord>({
	id: "Container.renderChildLines",
	host: () => PiContainer.prototype,
	key: containerChildLinesKey,
	since: "1.11.0",
});

/**
 * A scroll view's layout update, after it measured the content and viewport and before the frame
 * paints. `neo-pi.focus` layers on it to scroll new or grown attached rows into view.
 */
export const scrollViewUpdateLayout = target<ScrollView, [contentHeight: number, viewportHeight: number, requestRender: () => void], void>({
	id: "ScrollView.updateLayout",
	host: () => ScrollView.prototype,
	key: "updateLayout",
});

/**
 * A `Container`'s private record of its last render, which `neo-pi.copy` walks to find the
 * component behind a content row. pi-tui ≤1.10 keeps each child's rows in `parts` and the joined
 * output in `lines`; 1.11 keeps entries and joins through `joinLines()`.
 */
export interface ContainerInternals {
	childLines?: ChildLinesRecord;
}

/**
 * A `VStack`'s or `HStack`'s private entries. `neo-pi.windows` rebuilds pi's root entry by
 * entry, so every slot but its own keeps pi's options (the dock keeps `basis: "auto"`).
 */
export interface StackInternals {
	entries: StackEntry[];
}

/** The private `TuiAltScreen` frame state that `neo-pi.copy`'s rewrap layer reads. */
interface RenderInternals extends SelectionInternals {
	terminal: { columns: number; rows: number };
}

/** The private `TuiAltScreen` selection state that `neo-pi.copy`'s selection layers read. */
export interface SelectionInternals {
	currentLayout?: { root: LayoutBoxInternals };
	selectionAnchor?: SelectionPoint;
	selectionFocus?: SelectionPoint;
	/** What a double- or triple-click selected, while a drag after it can extend it. */
	selectionInitialRange?: SelectionBounds;
	lastClick?: { timestamp: number };
	getSelectionBounds(): SelectionBounds | undefined;
	getSelectionSourceLine(point: SelectionPoint): string;
	/** Selected display columns of `line`, after every layer on `getSelectionColumns`. */
	getSelectionColumns(line: string, row: number, selection: SelectionBounds): { start: number; end: number };
}

/** The raw SGR mouse event pi's selection handles. */
interface RawMouseEvent {
	x: number;
	y: number;
	button: number;
	release: boolean;
}

const selection = <Args extends unknown[], R>(key: string) =>
	target<SelectionInternals, Args, R>({ id: `TuiAltScreen.${key}`, host: () => TuiAltScreen.prototype, key });

/**
 * pi's fullscreen selection. `neo-pi.copy.table` layers on every one of them and patches none
 * unless all resolve; `neo-pi.copy` layers on `getSelectionColumns` and
 * `getActiveSelectionText`.
 */
export const selectionTargets = {
	getWordSelection: selection<[point: SelectionPoint], SelectionBounds | undefined>("getWordSelection"),
	getLineSelection: selection<[point: SelectionPoint], SelectionBounds>("getLineSelection"),
	getClickCount: selection<[point: SelectionPoint, word: SelectionBounds | undefined], number>("getClickCount"),
	getSelectionBounds: selection<[], SelectionBounds | undefined>("getSelectionBounds"),
	handleSelectionMouseEvent: selection<[event: RawMouseEvent], void>("handleSelectionMouseEvent"),
	getActiveSelectionText: selection<[], string | undefined>("getActiveSelectionText"),
	getSelectionColumns: selection<
		[line: string, row: number, selection: SelectionBounds, minColumn?: number, maxColumn?: number],
		{ start: number; end: number }
	>("getSelectionColumns"),
};

/** The private `TuiAltScreen` layout state that the `setLayoutRoot` layer reads. */
export interface LayoutRootInternals {
	/** The root pi set, or the one `neo-pi.windows` composed around it; undefined outside fullscreen. */
	layoutRoot?: Component;
}

/**
 * Installs pi's fullscreen layout root, and clears it on leaving fullscreen. `neo-pi.windows`
 * wraps the call: its window tree holds the transcript's scroll view, and the root of a window
 * showing the transcript passes untouched.
 */
export const tuiSetLayoutRoot = target<LayoutRootInternals, [component: Component | undefined], void>({
	id: "TuiAltScreen.setLayoutRoot",
	host: () => TuiAltScreen.prototype,
	key: "setLayoutRoot",
});

/** The private `TuiBase` overlay state that `hasOverlay` layers read. */
interface OverlayInternals {
	overlayStack: { component?: Component; options?: { nonCapturing?: boolean } }[];
	isOverlayVisible(entry: unknown): boolean;
}

/**
 * Whether any overlay is visible, non-capturing ones included: a selection press anchors in
 * screen rows instead of the transcript's scroll content when it does. `neo-pi.copy.table`
 * counts only capturing overlays during that press, and a float window only where it is drawn.
 */
export const tuiHasOverlay = target<OverlayInternals, [], boolean>({
	id: "TuiBase.hasOverlay",
	host: tuiBase,
	key: "hasOverlay",
});

/** The private parts of a `TuiAltScreen` that its renderer layers read. */
export interface AltScreenInternals {
	previousScreen: string[];
	previousScreenWidth: number;
	previousScreenHeight: number;
	altScreenActive: boolean;
	stopped: boolean;
	uploadedKittyImages: Map<number, unknown>;
	terminal: { columns: number; rows: number; write(data: string): void };
	wheelScroll?: object;
}

/** The private renderer state that `neo-pi.resize` reads. */
export interface ResizeInternals {
	previousScreen: string[];
	previousScreenWidth: number;
	stopped: boolean;
	/** True makes the next frame render its components instead of reusing the last frame's rows. */
	contentChanged: boolean;
	currentLayout?: unknown;
	activeSearch?: unknown;
	/** Undefined when nothing is selected, as after a plain click. */
	getSelectionBounds(): SelectionBounds | undefined;
	getPrimaryScrollView(): unknown;
	/** Draws a frame before it returns. */
	renderNow(): void;
}

/**
 * Paints one frame: `neo-pi.copy` reads a selection's text before pi lays it out and writes the
 * points back after, so a resize keeps it on the same text. `neo-pi.resize` puts off the cells off
 * screen when the width changed.
 */
export const tuiRender = target<RenderInternals, [], void>({
	id: "TuiAltScreen.doRender",
	host: () => TuiAltScreen.prototype,
	key: "doRender",
});

/**
 * Runs right after pi laid a frame out. True lays the same frame out once more before it is painted,
 * with `renderCache` standing in for the render of every component it still holds.
 */
export const tuiRefreshSearch = target<unknown, [layout: { root: LayoutBoxInternals; renderCache: Map<Component, unknown> }], boolean>({
	id: "TuiAltScreen.refreshSearch",
	host: () => TuiAltScreen.prototype,
	key: "refreshSearch",
});

/** The one step that sees both the screen rows and the layout; `neo-pi.focus` paints its tint after it. */
export const tuiSearchHighlights = target<unknown, [screen: string[], layout: { root: LayoutBoxInternals }], string[]>({
	id: "TuiAltScreen.applySearchHighlights",
	host: () => TuiAltScreen.prototype,
	key: "applySearchHighlights",
});

/** Styles the selected part of one row, right after `getSelectionColumns` answered for that row. */
export const tuiSelectionHighlight = target<unknown, [text: string], string>({
	id: "TuiAltScreen.applySelectionHighlight",
	host: () => TuiAltScreen.prototype,
	key: "applySelectionHighlight",
});

/**
 * Paints the selection on a frame. `doRender` assigns `currentLayout` only after this call, so
 * during it `currentLayout` is the previous frame.
 */
export const tuiSelectionPaint = target<unknown, [screen: string[], layout?: { root: LayoutBoxInternals }], string[]>({
	id: "TuiAltScreen.applySelection",
	host: () => TuiAltScreen.prototype,
	key: "applySelection",
});

/**
 * Uploads new kitty images and re-places known ones by id from `uploadedKittyImages`.
 */
export const tuiPrepareKitty = target<AltScreenInternals, [screen: string[]], unknown>({
	id: "TuiAltScreen.prepareKittyScreen",
	host: () => TuiAltScreen.prototype,
	key: "prepareKittyScreen",
});

/**
 * Writes to the live terminal. The one renderer target left
 * on an instance, and it keeps running across a switch on its own: pi hands the new renderer the
 * same terminal.
 */
export const terminalWrite = (tui: TUI) =>
	target<unknown, [data: string], void>({ id: "Terminal.write (instance)", host: () => tui.terminal, key: "write" });

/** The private state of pi-tui's unexported `WheelScrollAccelerator`. */
export interface WheelScrollInternals {
	lines: number | "auto";
	accelerate: boolean;
	lastTime: number;
	lastDirection: number;
	averageGap: number | undefined;
	carry: number;
}

/**
 * Reached through the live TUI's `wheelScroll`, since the class is unexported: patching the
 * prototype covers every accelerator. `neo-pi.wheel` wraps it so a terminal that reports one
 * event per notch keeps this curve.
 */
export const wheelScrollNext = (tui: TUI) =>
	target<WheelScrollInternals, [direction: number, now: number], number>({
		id: "WheelScrollAccelerator.next",
		host: () => {
			const accelerator = (tui as unknown as AltScreenInternals).wheelScroll;
			return accelerator && "accelerate" in accelerator ? (Object.getPrototypeOf(accelerator) as object) : undefined;
		},
		key: "next",
	});

/** The private state of pi-tui's `Image` that `neo-pi.display.image-downscale` reads and lends. */
export interface ImageInternals {
	base64Data: string;
	mimeType: string;
	dimensions: { widthPx: number; heightPx: number };
	options: { maxWidthCells?: number; maxHeightCells?: number };
	pngData?: string;
	cachedLines?: string[];
	cachedWidth?: number;
	invalidate(): void;
}

/** `neo-pi.display.image-downscale` (0) draws an image at the size of its cells. */
export const imageRender = target<ImageInternals, [width: number], string[]>({
	id: "Image.render",
	host: () => Image.prototype,
	key: "render",
});

// ── components registered at runtime ─────────────────────────────────────────

const name = (proto: object) => (proto as { constructor?: { name?: string } }).constructor?.name || "Component";

/** A registered cell's `render`, for extensions that draw on a cell kind. */
export const componentRender = (proto: object) =>
	target<Component, [width: number], string[]>({ id: `${name(proto)}.render`, host: () => proto, key: "render" });

/** Components without one get a no-op to layer on. `neo-pi.actions` opens the cell menu on a right-press here. */
export const componentHandleMouse = (proto: object) =>
	target<Component, [event: TuiMouseEvent], TuiMouseEventResult | undefined>({
		id: `${name(proto)}.handleMouse`,
		host: () => proto,
		key: "handleMouse",
		fallback: () => undefined,
	});

// ── for `npm run check:patches` ──────────────────────────────────────────────

/** The targets that exist without a running TUI. */
export const staticTargets: Target<any, any, any>[] = [
	assistantUpdateContent,
	userMessageRender,
	toolCallFallback,
	imageRender,
	sessionPreparePrompt,
	sessionSystemPrompt,
	sessionReload,
	interactiveInit,
	interactiveAddMessageToChat,
	interactiveToolDefinition,
	showTreeSelector,
	showSessionSelector,
	showModelSelector,
	showScopedModelsSelector,
	showThinkingSelector,
	handleSessionCommand,
	interactiveReloadCommand,
	interactiveShowError,
	interactiveShowWarning,
	interactiveShowStatus,
	interactiveSwitchTuiMode,
	sessionBuildIndex,
	sessionRewriteFile,
	editorHandleInput,
	overlayMouseDispatch,
	overlayComposite,
	layoutMouseDispatch,
	sgrMouseParse,
	tuiApplyLineResets,
	containerRenderChildLines,
	scrollViewUpdateLayout,
	tuiPrepareTextLine,
	tuiStart,
	tuiTerminalInput,
	tuiSetLayoutRoot,
	tuiRefreshSearch,
	tuiSearchHighlights,
	tuiSelectionPaint,
	tuiSelectionHighlight,
	tuiRender,
	...Object.values(selectionTargets),
	tuiHasOverlay,
];

/** The targets on a live TUI. */
export const tuiTargets = (tui: TUI): Target<any, any, any>[] => [tuiPrepareKitty, terminalWrite(tui), wheelScrollNext(tui)];
