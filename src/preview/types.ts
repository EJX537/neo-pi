/**
 * What a caller of the session preview passes and gets back: the entries, the width, pi's render
 * inputs, the hooks that draw a kind of element, and the rows with the place each entry holds.
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, TextContent, ThinkingContent, ToolCall, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import type { ParsedSkillBlock, SessionEntry, Theme } from "@earendil-works/pi-coding-agent";
import type { PiRender } from "./cells.ts";

// pi declares these on `AgentMessage` and does not export them by name.
type CustomMessage = Extract<AgentMessage, { role: "custom" }>;
type CompactionSummaryMessage = Extract<AgentMessage, { role: "compactionSummary" }>;
type BranchSummaryMessage = Extract<AgentMessage, { role: "branchSummary" }>;
type BashExecutionMessage = Extract<AgentMessage, { role: "bashExecution" }>;

/**
 * One thing the log draws, as the preview hands it to a caller's `draw` hook. An assistant message
 * is several: its text blocks, its runs of thinking and its tool calls, each drawn on its own.
 */
export type PreviewElement =
	/** A user message, or the message typed after a skill invocation, which pi draws as one. */
	| { readonly kind: "user"; readonly text: string; readonly message: UserMessage }
	/** A user message that invokes a skill, as `parseSkillBlock` reads it. */
	| { readonly kind: "skill"; readonly block: ParsedSkillBlock; readonly message: UserMessage }
	| { readonly kind: "text"; readonly block: TextContent; readonly message: AssistantMessage }
	/** Consecutive thinking blocks, which pi draws as one run. */
	| { readonly kind: "thinking"; readonly blocks: readonly ThinkingContent[]; readonly message: AssistantMessage }
	/**
	 * `result` is what pi's cell shows: the call's result, or, when the message was aborted or failed,
	 * the error pi puts in its place.
	 */
	| { readonly kind: "toolCall"; readonly call: ToolCall; readonly result: ToolResultMessage | undefined }
	/** Also handed over when `display` is false, though pi's own drawing of it is then empty. */
	| { readonly kind: "custom"; readonly message: CustomMessage }
	| { readonly kind: "compaction"; readonly message: CompactionSummaryMessage }
	| { readonly kind: "branch"; readonly message: BranchSummaryMessage }
	/** A `!` or `!!` command the user ran. */
	| { readonly kind: "bash"; readonly message: BashExecutionMessage };

export type ElementKind = PreviewElement["kind"];
export type ElementOf<K extends ElementKind> = Extract<PreviewElement, { kind: K }>;

/** What a `draw` hook gets besides the element. */
export interface ElementContext {
	readonly width: number;
	readonly theme: Theme;
	readonly cwd: string;
	/** The entry the element came from. */
	readonly entry: SessionEntry;
	/** The render inputs pi's components are drawn with. */
	readonly pi: PiRender;
}

/**
 * The element's rows, in place of pi's. `own` returns pi's rows for the element, drawn with the
 * `pi` inputs, so a hook can wrap, trim or replace them. Return `[]` to draw nothing.
 *
 * pi's log opens a blank row above a user message, a skill invocation, a compaction summary and a
 * branch summary. That row is the first row `own` returns for those kinds, so `own().slice(1)`
 * drops it.
 */
export type ElementDraw<K extends ElementKind> = (element: ElementOf<K>, ctx: ElementContext, own: () => readonly string[]) => readonly string[];

/** A hook per kind. A kind left out draws as pi's log draws it. */
export type PreviewDraw = { readonly [K in ElementKind]?: ElementDraw<K> };

export interface PreviewOptions {
	/** The colours the preview's own rows are drawn in; pi's components use pi's live theme. */
	theme: Theme;
	/** The directory a tool's arguments are shortened against. Defaults to the process's. */
	cwd?: string;
	/**
	 * The inputs pi's components are drawn with. Defaults to `livePiRender()`, which reads them from
	 * pi's live interactive mode. Override one by spreading: `{ ...livePiRender(), hideThinkingBlock: true }`.
	 */
	pi?: PiRender;
	/** Hooks that draw a kind of element in place of pi. */
	draw?: PreviewDraw;
	/**
	 * What the `draw` hooks' output depends on beyond the element, the width and `pi`, as a string.
	 * Blocks are cached by it, so change it when a hook would draw differently. Without a key, an
	 * entry that holds a kind with a hook is never cached.
	 */
	key?: string;
}

/** Where the rows an entry carries something in are: its content, not the margin it is drawn with. */
export interface EntryRange {
	/** First line of the entry that shows anything. */
	start: number;
	/**
	 * Rows the entry drew, without the blank rows at its edges: the blank row pi opens above a
	 * message and the blank rows pi pads a cell with. Zero for an entry the log does not show, such
	 * as a label or a model change, whose range marks where it would have been.
	 */
	lines: number;
}

export interface SessionPreview {
	/** One line per row at the width asked for. */
	readonly lines: readonly string[];
	/** Every entry's rows by entry id, iterable in the order the entries were given. */
	readonly ranges: ReadonlyMap<string, EntryRange>;
}

/** What the preview's width and options mean to one entry's drawing. */
export interface DrawContext {
	readonly width: number;
	readonly theme: Theme;
	readonly cwd: string;
	readonly pi: PiRender;
	readonly draw: PreviewDraw;
}
