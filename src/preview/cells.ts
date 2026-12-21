/**
 * The inputs pi's session log draws its components with, read from pi's live interactive mode.
 *
 * `InteractiveMode.addMessageToChat` builds each message's component with the Markdown theme of
 * pi's settings, the `outputPad` setting, the Markdown transformers of pi and its extensions, the
 * thinking visibility and label, and whether tool output is expanded. A custom message gets the
 * renderer its extension registered, and a tool call the definition pi resolves for it. A preview
 * that reads the same inputs draws the same rows (`patch/interactive.ts` keeps the mode).
 *
 * Outside interactive mode — print mode, a test — the inputs are the defaults of pi's component
 * constructors, and no tool definition resolves, so every tool is drawn pi's plain way.
 *
 * The cache compares the object and function inputs by identity, so the same live state must give
 * the same objects. pi builds a fresh Markdown theme and a fresh transformer list on every call,
 * so the last ones are kept while what they are built from stays the same. The functions are
 * module-level and read the live mode when called.
 */

import type { MarkdownTransformer, MessageRenderer, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import type { MarkdownTheme, TUI } from "@earendil-works/pi-tui";
import { interactiveMode, toolDefinition } from "../patch/interactive.ts";

/** What pi's log draws its components with, as `addMessageToChat` reads it from the mode. */
export interface PiRender {
	/** pi's Markdown theme with the settings applied: `getMarkdownThemeWithSettings()`. */
	readonly markdownTheme: MarkdownTheme;
	/** Horizontal padding of messages and cells, from the `outputPad` setting. */
	readonly outputPad: number;
	/** pi's Mermaid transformer and every extension's: `getMarkdownTransformers()`. */
	readonly markdownTransformers: readonly MarkdownTransformer[];
	/** Whether a run of thinking draws as `hiddenThinkingLabel`. */
	readonly hideThinkingBlock: boolean;
	/** The row a hidden run of thinking draws. An empty one draws nothing. */
	readonly hiddenThinkingLabel: string;
	/** Whether tool cells, summaries, custom messages, skills and `!` commands draw expanded. */
	readonly toolOutputExpanded: boolean;
	/** The renderer an extension registered for a custom message type. */
	messageRenderer(customType: string): MessageRenderer | undefined;
	/** The renderers pi resolves for a tool, or undefined to draw the tool pi's plain way. */
	toolDefinition(name: string): ToolRenderers | undefined;
	/** A number that changes when `name`'s renderers do. Cache input, nothing else. */
	version(name: string): number;
	/** The TUI a tool cell asks to repaint on. pi's own, so a renderer's `invalidate` asks for a frame. */
	readonly ui: TUI;
}

/**
 * The TUI a tool cell asks to repaint when there is no host to take pi's. A preview has no frame
 * of its own, so the request is dropped rather than scheduling a repaint for every cell a redraw
 * builds.
 */
export const NO_PAINT = { requestRender() {} } as unknown as TUI;

const NO_TRANSFORMERS: readonly MarkdownTransformer[] = [];

let defaultTheme: MarkdownTheme | undefined;
/** The last theme pi built from its settings, kept while the code block indent stays the same. */
let keptTheme: MarkdownTheme | undefined;
/** The last transformer list, kept while the mode, the extension runner and the count stay the same. */
let keptTransformers: { mode: object; runner: object; list: readonly MarkdownTransformer[] } | undefined;

/** The renderers each tool name last resolved to, by identity, and the version that names them. */
const seen = new Map<string, { renderers: readonly unknown[]; version: number }>();
let versions = 0;

function liveVersion(name: string): number {
	const current = toolDefinition(name);
	const parts = [current?.renderCall, current?.renderResult, current?.renderShell];
	const known = seen.get(name);
	if (known !== undefined && known.renderers.every((part, index) => part === parts[index])) return known.version;
	seen.set(name, { renderers: parts, version: ++versions });
	return versions;
}

function liveMessageRenderer(customType: string): MessageRenderer | undefined {
	return interactiveMode()?.session?.extensionRunner.getMessageRenderer(customType);
}

function markdownThemeOf(fresh: MarkdownTheme): MarkdownTheme {
	if (keptTheme === undefined || keptTheme.codeBlockIndent !== fresh.codeBlockIndent) keptTheme = fresh;
	return keptTheme;
}

function transformersOf(mode: object, runner: object, fresh: readonly MarkdownTransformer[]): readonly MarkdownTransformer[] {
	const kept = keptTransformers;
	if (kept !== undefined && kept.mode === mode && kept.runner === runner && kept.list.length === fresh.length) return kept.list;
	keptTransformers = { mode, runner, list: fresh };
	return fresh;
}

function defaults(): PiRender {
	defaultTheme ??= getMarkdownTheme();
	return {
		markdownTheme: defaultTheme,
		outputPad: 1,
		markdownTransformers: NO_TRANSFORMERS,
		hideThinkingBlock: false,
		hiddenThinkingLabel: "Thinking...",
		toolOutputExpanded: false,
		messageRenderer: noRenderer,
		toolDefinition: noDefinition,
		version: noVersion,
		ui: NO_PAINT,
	};
}

const noRenderer = (): undefined => undefined;
const noDefinition = (): undefined => undefined;
const noVersion = (): number => 0;

/**
 * pi's render inputs, read from the live interactive mode as `addMessageToChat` reads them, or
 * the defaults of pi's component constructors outside interactive mode. Before pi has a session,
 * the inputs that pi reads through the session keep their defaults.
 */
export function livePiRender(): PiRender {
	const mode = interactiveMode();
	if (mode === undefined) return defaults();
	const base = defaults();
	const session = mode.session;
	return {
		markdownTheme: session === undefined ? base.markdownTheme : markdownThemeOf(mode.getMarkdownThemeWithSettings()),
		outputPad: mode.outputPad,
		markdownTransformers: session === undefined ? NO_TRANSFORMERS : transformersOf(mode, session.extensionRunner, mode.getMarkdownTransformers()),
		hideThinkingBlock: mode.hideThinkingBlock,
		hiddenThinkingLabel: mode.hiddenThinkingLabel,
		toolOutputExpanded: mode.toolOutputExpanded,
		messageRenderer: liveMessageRenderer,
		toolDefinition,
		version: liveVersion,
		ui: mode.ui,
	};
}
