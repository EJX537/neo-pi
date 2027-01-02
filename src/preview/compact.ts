/**
 * One row per tool call: the rail and background of a tool cell, the tool's icon and label, the
 * argument that says what it did, and how it ended. The `/resume` preview shows a session's last
 * exchange in a few rows, so a call costs one.
 *
 *   <rail> <icon> <label> <main argument>                ✓ 1.2s
 *
 * The rail's colour is the outcome: accent while no result has arrived, green when it finished, red
 * when it failed. The registered painter draws it (`ui/rail.ts`), else its column is blank. A `toolCall` hook returns it as `toolRow`: it is the one place the preview draws
 * a tool call itself, so the row borrows the pieces of neo-pi's tool cells.
 */

import type { ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { formatDuration } from "../ui/cell-chrome.ts";
import { fit } from "../ui/fit.ts";
import { oneLine } from "../ui/text.ts";
import { frameInner, frameLines, toneOf } from "../ui/tool-frame.ts";
import { toolGlyph } from "../ui/tool-glyph.ts";
import { toolLabel } from "../ui/tool-name.ts";

/** The argument that says what a call did. A tool without an entry shows its first string argument. */
const MAIN_ARGUMENT: Record<string, string> = {
	bash: "command",
	read: "path",
	edit: "path",
	write: "path",
	grep: "pattern",
	find: "pattern",
	ls: "path",
	web_fetch: "url",
	web_search: "query",
};

/** The call as one row of `width` columns, in the background and rail colour of its outcome. */
export function compactCall(call: ToolCall, result: ToolResultMessage | undefined, width: number, theme: Theme): readonly string[] {
	const pending = result === undefined;
	const mark = pending ? theme.fg("muted", "…") : result.isError ? theme.fg("error", "✗") : theme.fg("success", "✓");
	const took = result?.durationMs === undefined ? "" : theme.fg("dim", ` ${formatDuration(result.durationMs)}`);
	const head = `${toolGlyph(call.name, theme)}${theme.fg("toolTitle", theme.bold(toolLabel(call.name)))} `;
	const argument = theme.fg("muted", mainArgument(call.arguments, MAIN_ARGUMENT[call.name]));
	return frameLines([fit(head, argument, ` ${mark}${took}`, frameInner(width))], width, theme, toneOf(pending, result?.isError === true));
}

/** The named argument when the call has it as text, else its first string argument, as one line. */
function mainArgument(args: ToolCall["arguments"], named: string | undefined): string {
	if (named !== undefined) {
		const value = args[named];
		if (typeof value === "string") return oneLine(value);
	}
	for (const value of Object.values(args)) {
		if (typeof value === "string" && value.trim() !== "") return oneLine(value);
	}
	return "";
}
