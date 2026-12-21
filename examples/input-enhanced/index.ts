/**
 * input-enhanced — replaces pi's input editor with a rounded frame that carries
 * the session's live metrics in its borders, and hides the stock footer and
 * working indicator that would otherwise duplicate that information.
 *
 * Everything is rendered by ./editor.ts; this file only wires up state that has
 * to come from extension events:
 *
 *   tool_execution_start/end → the name shown on the activity line
 *   thinking_level_select    → the thinking-level segment
 *   model_select             → repaint so the model segment updates immediately
 *
 * The git branch and the statuses other extensions publish with
 * ctx.ui.setStatus() come from pi's footer data, which pi hands only to a
 * footer factory. The footer installed below exists for that provider alone: it
 * renders nothing, and the frame draws both values itself.
 *
 * Other extensions add segments to the frame's borders through ./api.ts. One segment comes
 * from neo-pi's published mode: ./mode.ts draws it and keeps neo-pi's status entry empty while
 * the frame shows it.
 *
 * Remove or rename this directory to get the stock input back; nothing here
 * writes to settings.
 */

import type { ExtensionAPI, ReadonlyFooterDataProvider } from "@earendil-works/pi-coding-agent";

import { deferStockChrome } from "./early-mount";
import FramedEditor from "./editor";
import { installModeSegment } from "./mode";

export default function (pi: ExtensionAPI): void {
	deferStockChrome();

	// Loaded once: the segment outlives the frame, which mounts and unmounts with each session.
	installModeSegment();

	let editor: FramedEditor | undefined;
	let footerData: ReadonlyFooterDataProvider | undefined;
	let thinkingLevel = "off";
	let activeTool: string | undefined;

	const repaint = () => editor?.requestRender();

	pi.on("session_start", (_event, ctx) => {
		editor?.dispose();
		editor = undefined;
		footerData = undefined;

		try {
			thinkingLevel = pi.getThinkingLevel();
		} catch {
			thinkingLevel = "off";
		}

		// Custom editor components only exist in the terminal UI.
		if (ctx.mode !== "tui") return;

		// The frame reports activity and cost itself, so drop pi's own chrome.
		ctx.ui.setWorkingVisible(false);

		// pi releases footerData only here, so this footer stays mounted for it.
		// pi repaints on every setStatus(); a branch change repaints through onBranchChange.
		ctx.ui.setFooter((_tui, _theme, data) => {
			footerData = data;
			return {
				render: () => [],
				invalidate: () => {},
				dispose: data.onBranchChange(repaint),
			};
		});

		ctx.ui.setEditorComponent((tui, theme, keybindings) => {
			editor?.dispose();
			editor = new FramedEditor(tui, theme, keybindings, {
				ctx,
				getThinkingLevel: () => thinkingLevel,
				getActiveTool: () => activeTool,
				getFooterData: () => footerData,
			});
			return editor;
		});
	});

	pi.on("session_shutdown", () => {
		editor?.dispose();
		editor = undefined;
		footerData = undefined;
	});

	pi.on("tool_execution_start", (event) => {
		activeTool = event.toolName;
	});

	pi.on("tool_execution_end", () => {
		activeTool = undefined;
	});

	pi.on("thinking_level_select", (event) => {
		thinkingLevel = typeof event.level === "string" ? event.level : "off";
		repaint();
	});

	pi.on("model_select", () => {
		repaint();
	});
}
