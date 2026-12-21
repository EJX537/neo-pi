/**
 * A session's entries drawn the way pi draws its session log, at a width, as lines.
 *
 * The `/tree` and `/resume` views show a preview in a buffer of its own: the conversation on one
 * branch, or a session's latest exchange. Both must read like pi's own log, so the rows come from
 * pi's components, built with pi's live render inputs (`cells.ts`), and a tool call is drawn by
 * the renderers pi resolves for it (`entry.ts`). What this module adds is the assembly: which
 * entries draw, where each one's rows are, and a cache that keeps a redraw on every cursor move
 * cheap.
 *
 * A range is the entry's content, not the margin it is drawn with: the blank row pi's log opens
 * above a message, and the blank rows pi pads a cell with, stay in the rows, since the preview
 * reads as pi's log, but stay out of the range, which is where a caller anchors and highlights.
 * The same goes for the drawing's own edges: a preview starts at its first row with content, since
 * the row above it is margin, not something to show at the top of the pane.
 */

import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { cachedEntry } from "./cache.ts";
import { livePiRender, type PiRender } from "./cells.ts";
import { compactCall } from "./compact.ts";
import { answeredCall, contentOf, customTypes, entryKinds, entryLines, toolCalls, toolResults, type ToolResults } from "./entry.ts";
import type { DrawContext, ElementKind, EntryRange, PreviewDraw, PreviewOptions, SessionPreview } from "./types.ts";

export { livePiRender } from "./cells.ts";
export type { PiRender } from "./cells.ts";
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
} from "./types.ts";

/**
 * A tool call as one row of `width` columns: its icon, label, main argument and outcome, on the
 * rail and background of a tool cell. A `toolCall` hook returns it in place of pi's cell.
 */
export const toolRow = compactCall;

/**
 * Draw a branch's entries at `width` columns. The entries are given in the order the log shows
 * them; tool results are matched to their calls by call id, so a list cut mid-turn still draws.
 */
export function drawPreview(entries: readonly SessionEntry[], width: number, options: PreviewOptions): SessionPreview {
	const columns = Math.max(1, Math.floor(width));
	const pi = options.pi ?? livePiRender();
	const draw = options.draw ?? {};
	const ctx: DrawContext = { width: columns, theme: options.theme, cwd: options.cwd ?? process.cwd(), pi, draw };
	// The values a block depends on go in the slot; the objects and functions are compared by
	// identity, with the entry's own inputs.
	const slot = [columns, options.theme.name ?? "", pi.outputPad, pi.hideThinkingBlock, pi.hiddenThinkingLabel, pi.toolOutputExpanded, options.key ?? "", ctx.cwd].join("|");
	const shared = [pi.markdownTheme, pi.markdownTransformers, pi.toolDefinition, pi.messageRenderer];
	const results = toolResults(entries);
	const lines: string[] = [];
	const ranges = new Map<string, EntryRange>();
	/** Cells drawn so far, by call id, in absolute rows: where a later result entry points. */
	const cells = new Map<string, EntryRange>();
	for (const entry of entries) {
		const call = answeredCall(entry);
		const cell = call === undefined ? undefined : cells.get(call);
		if (cell !== undefined) {
			// pi draws a tool's result inside its call's cell, so that cell is the result's range.
			ranges.set(entry.id, cell);
			continue;
		}
		const redraw = () => entryLines(entry, results, ctx);
		const drawn = uncached(entryKinds(entry), draw, options.key) ? redraw() : cachedEntry(entry, slot, [...shared, ...entryInputs(entry, results, pi)], redraw);
		const content = contentOf(drawn.lines);
		for (const [callId, at] of drawn.cells) cells.set(callId, { start: lines.length + at.start, lines: at.lines });
		ranges.set(entry.id, { start: lines.length + content.start, lines: content.lines });
		lines.push(...drawn.lines);
	}
	// The drawing starts on the margin of its first element: the blank row pi opens above a message
	// or the top pad of a cell. The preview starts at its first row with content, and the ranges
	// move up with it.
	const lead = contentOf(lines).start;
	if (lead > 0) {
		lines.splice(0, lead);
		for (const [id, range] of ranges) ranges.set(id, { start: Math.max(0, range.start - lead), lines: range.lines });
	}
	return { lines, ranges };
}

/** Whether the entry holds a kind with a hook and the caller gave no key, so its block cannot be kept. */
function uncached(kinds: ReadonlySet<ElementKind>, draw: PreviewDraw, key: string | undefined): boolean {
	if (key !== undefined) return false;
	for (const kind of kinds) if (draw[kind] !== undefined) return true;
	return false;
}

/**
 * What one entry's kept block was drawn from beyond the shared inputs: the result of each of its
 * calls and the version of the renderers that draw it, so a tool registered late, or one replaced
 * by a reload, is drawn again, and the renderer of each custom message it shows.
 */
function entryInputs(entry: SessionEntry, results: ToolResults, pi: PiRender): readonly unknown[] {
	const inputs: unknown[] = [];
	for (const each of toolCalls(entry)) inputs.push(results.get(each.id), pi.version(each.name));
	for (const type of customTypes(entry)) inputs.push(pi.messageRenderer(type));
	return inputs;
}
