/**
 * The `Thinking:` label in front of rendered reasoning blocks. Display only: pi hands the
 * transformer a copy of the Markdown, so session entries and the model's context keep the
 * provider's original thinking text.
 *
 * The theme comes from the UI session, and lives on globalThis so a module copy loaded by an
 * in-process child session draws in the parent's theme. The switch is read as the text is
 * transformed, so `/neo-pi reload` turns the label off without a reload of pi.
 */

import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import { displaySettings } from "./settings.ts";
import { sharedState } from "../core/global.ts";

const THINKING_LABEL = "Thinking:";
const ANSI_PATTERN = /\x1b\[[0-9;]*m/g;
const LEGACY_LABEL_PATTERN = /^(?:\s*thinking:\s*)+/i;

interface Hook {
	/** The UI session's theme; undefined before a session starts. */
	theme?: Theme;
}

const HOOK = Symbol.for("neo-pi.display.thinking-label");

function hook(): Hook {
	return sharedState<Hook>(HOOK, () => ({}));
}

// Earlier versions wrote the themed label into the session's thinking blocks. Strip it at render
// time so restored sessions don't show it twice.
function stripLegacyLabel(markdown: string): string {
	const plain = markdown.replace(ANSI_PATTERN, "");
	const withoutLabel = plain.replace(LEGACY_LABEL_PATTERN, "");
	return withoutLabel === plain ? markdown : withoutLabel;
}

/** Register the transformer for reasoning blocks. A pi without the hook keeps its own rendering. */
export function installThinkingLabel(pi: ExtensionAPI): void {
	pi.on("session_start", (_event, ctx) => {
		if (ctx.hasUI) hook().theme = ctx.ui.theme;
	});
	const register = pi.registerMarkdownTransformer;
	if (typeof register !== "function") return;
	register.call(pi, (markdown) => {
		if (!displaySettings().thinkingLabel) return markdown;
		const body = stripLegacyLabel(markdown).trimStart();
		if (!body) return markdown;
		const theme = hook().theme;
		if (!theme) return `${THINKING_LABEL} ${body}`;
		// `fg()` ends with a default-foreground reset, which would cancel the gray pi's `Markdown`
		// applies to the rest of the paragraph. Reopen it.
		const label = theme.fg("accent", THINKING_LABEL) + theme.getFgAnsi("thinkingText");
		return `${label} ${body}`;
	}, { messageTypes: ["assistant-thinking"] });
}
