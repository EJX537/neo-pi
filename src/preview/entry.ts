/**
 * One session entry, drawn the way pi draws it in the session log.
 *
 * Each message is drawn by the component `InteractiveMode.addMessageToChat` builds for it, with the
 * same arguments, taken from `PiRender` (`cells.ts`): `UserMessageComponent`,
 * `SkillInvocationMessageComponent`, `ToolExecutionComponent`, `BashExecutionComponent`,
 * `CompactionSummaryMessageComponent`, `BranchSummaryMessageComponent` and
 * `CustomMessageComponent` with the renderer its extension registered. An assistant message is
 * drawn one element at a time, each by `AssistantMessageComponent`, so that a caller's hook can
 * draw each element its own way.
 *
 * pi's log opens a blank row above a user message, a skill invocation and a summary. That row is
 * part of the element's own rows, so a hook can drop it, and it is a margin: the entry's range
 * leaves it out.
 *
 * A tool call is drawn by the definition pi resolves for it, which is how the log draws it. Every
 * cell is drawn with `still()`: no live slot is left behind, and the cell is given an id of its own,
 * so a renderer that names its slot or its one-shot state by the call's id cannot take it from the
 * log's own cell. Three tools attach to the live session while they draw (`NEEDS_LOG`) and keep
 * pi's plain drawing instead.
 *
 * A tool's result arrives as an entry of its own, after the call, and pi draws it inside the
 * call's cell. So the cells' offsets are reported along with the rows: the entry holding the
 * result says where its rows are.
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ThinkingContent, ToolCall, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import {
	AssistantMessageComponent,
	BashExecutionComponent,
	BranchSummaryMessageComponent,
	CompactionSummaryMessageComponent,
	CustomMessageComponent,
	parseSkillBlock,
	type SessionEntry,
	sessionEntryToContextMessages,
	SkillInvocationMessageComponent,
	ToolExecutionComponent,
	type TruncationResult,
	UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { NO_PAINT } from "./cells.ts";
import { still } from "./still.ts";
import type { DrawContext, ElementContext, ElementDraw, ElementKind, ElementOf, EntryRange } from "./types.ts";

/** A tool's result, by the id of the call it answers. */
export type ToolResults = ReadonlyMap<string, ToolResultMessage>;

/** An entry's rows, and where each tool call's cell sits among them. */
export interface EntryDrawn {
	readonly lines: readonly string[];
	/** Cell offsets from the first row, by call id, for the entry that holds the result. */
	readonly cells: ReadonlyMap<string, EntryRange>;
}

/**
 * Tools whose renderer cannot be drawn outside the log, because while it draws it attaches to the
 * live session: `agent` and `resolve_subagent` start the ticker that redraws the cells of running
 * agents, and `workflow` subscribes to the changes of a run. The attachment would outlive the
 * cell a preview throws away, and would hold a timer for it. These keep pi's plain drawing.
 */
const NEEDS_LOG = new Set(["agent", "resolve_subagent", "workflow"]);

/** The tool result of every call in `entries`, by call id. */
export function toolResults(entries: readonly SessionEntry[]): ToolResults {
	const results = new Map<string, ToolResultMessage>();
	for (const entry of entries) {
		if (entry.type !== "message" || entry.message.role !== "toolResult") continue;
		results.set(entry.message.toolCallId, entry.message);
	}
	return results;
}

/** The call an entry answers, when it holds a tool's result. */
export function answeredCall(entry: SessionEntry): string | undefined {
	return entry.type === "message" && entry.message.role === "toolResult" ? entry.message.toolCallId : undefined;
}

/** The tool calls an entry makes, in the order its content lists them. */
export function toolCalls(entry: SessionEntry): readonly ToolCall[] {
	if (entry.type !== "message" || entry.message.role !== "assistant") return [];
	return entry.message.content.filter((block): block is ToolCall => block.type === "toolCall");
}

/** The custom message types an entry draws, whose renderers its block depends on. */
export function customTypes(entry: SessionEntry): readonly string[] {
	return entry.type === "custom_message" && entry.display ? [entry.customType] : [];
}

/**
 * The span of `lines` that carries something: where it starts, counted from `lines`' first row, and
 * how many rows it has. pi opens a blank row above some messages and pads a cell at its top and
 * bottom, and those blank rows are margin: a preview keeps them in its rows, since pi's log draws
 * them, but leaves them out of the span it reports, which a pane anchors and highlights on.
 */
export function contentOf(lines: readonly string[]): EntryRange {
	let start = 0;
	let end = lines.length;
	while (start < end && blankRow(lines[start])) start++;
	while (end > start && blankRow(lines[end - 1])) end--;
	return { start, lines: end - start };
}

/** Whether the row shows nothing: no text, whatever background it carries. */
const blankRow = (line: string): boolean => stripTerminalSequences(line).trim() === "";

/** The rows an entry draws at the preview's width; none for an entry pi's log does not show. */
export function entryLines(entry: SessionEntry, results: ToolResults, ctx: DrawContext): EntryDrawn {
	const lines: string[] = [];
	const cells = new Map<string, EntryRange>();
	for (const message of sessionEntryToContextMessages(entry)) drawMessage(entry, message, results, ctx, lines, cells);
	return { lines, cells };
}

/** The kinds of element an entry holds: what decides whether its block can be cached. */
export function entryKinds(entry: SessionEntry): ReadonlySet<ElementKind> {
	const kinds = new Set<ElementKind>();
	for (const message of sessionEntryToContextMessages(entry)) {
		switch (message.role) {
			case "user": {
				const skill = parseSkillBlock(userText(message));
				if (skill === null) kinds.add("user");
				else {
					kinds.add("skill");
					if (skill.userMessage !== undefined) kinds.add("user");
				}
				break;
			}
			case "assistant":
				for (const block of message.content) kinds.add(block.type === "toolCall" ? "toolCall" : block.type);
				break;
			case "custom":
				kinds.add("custom");
				break;
			case "compactionSummary":
				kinds.add("compaction");
				break;
			case "branchSummary":
				kinds.add("branch");
				break;
			case "bashExecution":
				kinds.add("bash");
				break;
		}
	}
	return kinds;
}

/** The blank row pi's log opens above a user message, a skill invocation and a summary. */
const SPACER: readonly string[] = [""];

function drawMessage(entry: SessionEntry, message: AgentMessage, results: ToolResults, ctx: DrawContext, lines: string[], cells: Map<string, EntryRange>): void {
	const el: ElementContext = { width: ctx.width, theme: ctx.theme, cwd: ctx.cwd, entry, pi: ctx.pi };
	const pi = ctx.pi;
	const id = entry.id;
	const stamp = entry.timestamp;
	switch (message.role) {
		case "user": {
			const text = userText(message);
			if (text === "") return;
			const skill = parseSkillBlock(text);
			if (skill === null) {
				lines.push(...element(ctx, { kind: "user", text, message }, el, () => userLines(text, entry, ctx)));
				return;
			}
			lines.push(
				...element(ctx, { kind: "skill", block: skill, message }, el, () => {
					const component = new SkillInvocationMessageComponent(skill, pi.markdownTheme, pi.outputPad, pi.markdownTransformers, id, stamp);
					component.setExpanded(pi.toolOutputExpanded);
					return [...SPACER, ...component.render(ctx.width)];
				}),
			);
			const after = skill.userMessage;
			if (after !== undefined) lines.push(...element(ctx, { kind: "user", text: after, message }, el, () => userLines(after, entry, ctx)));
			return;
		}
		case "assistant": {
			lines.push(...assistantLines(message, entry, ctx, el));
			const failed = failedResult(message);
			for (const block of message.content) {
				if (block.type !== "toolCall") continue;
				const result = failed === undefined ? results.get(block.id) : { ...failed, toolCallId: block.id, toolName: block.name };
				const rows = element(ctx, { kind: "toolCall", call: block, result }, el, () => callLines(block, result, ctx));
				const content = contentOf(rows);
				cells.set(block.id, { start: lines.length + content.start, lines: content.lines });
				lines.push(...rows);
			}
			return;
		}
		case "custom":
			lines.push(
				...element(ctx, { kind: "custom", message }, el, () => {
					if (!message.display) return [];
					const renderer = pi.messageRenderer(message.customType);
					// An extension's renderer may reach for live slots, as a tool's may.
					return still(() => {
						const component = new CustomMessageComponent(message, renderer, pi.markdownTheme, pi.outputPad, pi.markdownTransformers, id, stamp);
						component.setExpanded(pi.toolOutputExpanded);
						return component.render(ctx.width);
					});
				}),
			);
			return;
		case "compactionSummary":
			lines.push(
				...element(ctx, { kind: "compaction", message }, el, () => {
					const component = new CompactionSummaryMessageComponent(message, pi.markdownTheme, pi.outputPad, pi.markdownTransformers, id, stamp);
					component.setExpanded(pi.toolOutputExpanded);
					return [...SPACER, ...component.render(ctx.width)];
				}),
			);
			return;
		case "branchSummary":
			lines.push(
				...element(ctx, { kind: "branch", message }, el, () => {
					const component = new BranchSummaryMessageComponent(message, pi.markdownTheme, pi.outputPad, pi.markdownTransformers, id, stamp);
					component.setExpanded(pi.toolOutputExpanded);
					return [...SPACER, ...component.render(ctx.width)];
				}),
			);
			return;
		case "bashExecution":
			lines.push(
				...element(ctx, { kind: "bash", message }, el, () => {
					// The TUI only drives the running spinner, which `setComplete` stops, so the rows do not
					// depend on it, and a repaint request per draw would be wasted. pi passes the same partial
					// truncation result.
					const component = new BashExecutionComponent(message.command, NO_PAINT, message.excludeFromContext, pi.outputPad);
					if (message.output) component.appendOutput(message.output);
					component.setComplete(message.exitCode, message.cancelled, message.truncated ? ({ truncated: true } as TruncationResult) : undefined, message.fullOutputPath, message.fullOutputError);
					component.setExpanded(pi.toolOutputExpanded);
					return component.render(ctx.width);
				}),
			);
			return;
		default:
			// System messages and tool results: pi draws a result inside its call's cell.
			return;
	}
}

/** An element's rows: the caller's hook, handed pi's drawing, or pi's drawing alone. */
function element<K extends ElementKind>(ctx: DrawContext, item: ElementOf<K>, el: ElementContext, own: () => readonly string[]): readonly string[] {
	const draw = ctx.draw[item.kind] as ElementDraw<K> | undefined;
	return draw === undefined ? own() : draw(item, el, own);
}

/** pi's rows for a user message, with the blank row pi opens above it. */
function userLines(text: string, entry: SessionEntry, ctx: DrawContext): readonly string[] {
	const pi = ctx.pi;
	return [...SPACER, ...new UserMessageComponent(text, pi.markdownTheme, pi.outputPad, pi.markdownTransformers, entry.id, entry.timestamp).render(ctx.width)];
}

/**
 * What pi's log puts in a tool cell when the message that made the call was aborted or failed:
 * the result it would have had is dropped, and the cell shows the error instead.
 */
function failedResult(message: AssistantMessage): ToolResultMessage | undefined {
	if (message.stopReason !== "aborted" && message.stopReason !== "error") return undefined;
	// pi names the retries of the live session in an abort; a preview has no live retry to name.
	const text = message.stopReason === "aborted" ? "Operation aborted" : message.errorMessage || "Error";
	return { role: "toolResult", toolCallId: "", toolName: "", content: [{ type: "text", text }], isError: true, timestamp: message.timestamp };
}

/**
 * An assistant message's text and thinking, one element per text block and per run of thinking.
 * Each element's own rows are pi's `AssistantMessageComponent` drawing a message that holds just
 * that element, so pi's Markdown, colours and hidden-thinking label are its. What this adds is the
 * spacing between elements, as `updateContent` puts it: a blank row above the first one that
 * draws, and one after each run of thinking that more content follows. An element that draws no
 * rows takes no spacing. Tool calls are drawn after, as pi's log draws them as cells of their own.
 */
function assistantLines(message: AssistantMessage, entry: SessionEntry, ctx: DrawContext, el: ElementContext): readonly string[] {
	const lines: string[] = [];
	let spacer = true;
	const add = (rows: readonly string[]): boolean => {
		if (rows.length === 0) return false;
		if (spacer) lines.push("");
		spacer = false;
		lines.push(...rows);
		return true;
	};
	const content = message.content;
	for (let at = 0; at < content.length; at++) {
		const block = content[at];
		if (block.type === "text") {
			if (block.text.trim() !== "") add(element(ctx, { kind: "text", block, message }, el, () => piBlocks(message, [block], entry, ctx)));
			continue;
		}
		if (block.type !== "thinking") continue;
		const run: ThinkingContent[] = [];
		for (; at < content.length && content[at].type === "thinking"; at++) run.push(content[at] as ThinkingContent);
		at--;
		if (run.every((each) => each.thinking.trim() === "")) continue;
		if (add(element(ctx, { kind: "thinking", blocks: run, message }, el, () => piBlocks(message, run, entry, ctx)))) spacer = true;
	}
	lines.push(...stopLines(message, entry, ctx));
	return lines;
}

/**
 * pi's rows for `blocks` of `message`, without the blank row pi opens above a message's first
 * block, which `assistantLines` places itself. The stop reason is cleared, so pi's note under a
 * message that stopped early is drawn once, by `stopLines`.
 */
function piBlocks(message: AssistantMessage, blocks: AssistantMessage["content"], entry: SessionEntry, ctx: DrawContext): readonly string[] {
	const rows = piAssistant({ ...message, content: blocks, stopReason: "stop" }, entry, ctx);
	return rows.length > 0 && blankRow(rows[0]) ? rows.slice(1) : rows;
}

/**
 * pi's note under a message that stopped early: truncated, aborted or failed. pi draws it from
 * the stop reason and whether the message calls a tool, so the message keeps its tool calls,
 * which pi's component does not draw, and no text or thinking.
 */
function stopLines(message: AssistantMessage, entry: SessionEntry, ctx: DrawContext): readonly string[] {
	return piAssistant({ ...message, content: message.content.filter((block) => block.type === "toolCall") }, entry, ctx);
}

/**
 * pi's component for an assistant message, as plain rows. pi wraps a message without tool calls
 * in the shell's OSC 133 zone marks; a piece of a message is not a whole one, so they are dropped.
 */
function piAssistant(message: AssistantMessage, entry: SessionEntry, ctx: DrawContext): readonly string[] {
	const pi = ctx.pi;
	const component = new AssistantMessageComponent(message, pi.hideThinkingBlock, pi.markdownTheme, pi.hiddenThinkingLabel, pi.outputPad, pi.markdownTransformers, entry.id, entry.timestamp);
	return component.render(ctx.width).map((row) => row.replace(ZONE_MARK, ""));
}

const ZONE_MARK = /\x1b\]133;[ABC]\x07/g;

/**
 * The id a preview's cell draws with. A renderer names its live slot, its ticker and its one-shot
 * hand-offs by the tool call's id, so a second cell drawing the same call needs an id of its own.
 */
const previewId = (call: ToolCall): string => `${call.id}:preview`;

/** One tool call: pi's cell, with the result pi shows in it. */
function callLines(call: ToolCall, result: ToolResultMessage | undefined, ctx: DrawContext): readonly string[] {
	const pi = ctx.pi;
	const definition = NEEDS_LOG.has(call.name) ? undefined : pi.toolDefinition(call.name);
	return still(() => {
		const cell = new ToolExecutionComponent(call.name, previewId(call), call.arguments, { showImages: false, outputPad: pi.outputPad }, definition, pi.ui, ctx.cwd);
		cell.setExpanded(pi.toolOutputExpanded);
		if (result !== undefined) cell.updateResult(result);
		return cell.render(ctx.width);
	});
}

/** The text of a user message, as pi reads it for its own box. */
function userText(message: UserMessage): string {
	if (typeof message.content === "string") return message.content;
	return message.content
		.filter((block) => block.type === "text")
		.map((block) => block.text)
		.join("");
}
