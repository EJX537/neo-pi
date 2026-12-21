/**
 * The private `Markdown` fields a splitter rebuilds a segment from. Reading them is what a pi
 * upgrade can break, so `markdownFields` checks their shape and throws when one is missing.
 */

import type { DefaultTextStyle, Markdown, MarkdownOptions, MarkdownTheme } from "@earendil-works/pi-tui";

/** The private `Markdown` state a replacement segment is built from. */
export interface MarkdownFields {
	text: string;
	paddingX: number;
	paddingY: number;
	theme: MarkdownTheme;
	defaultTextStyle?: DefaultTextStyle;
	options: MarkdownOptions;
}

/** `markdown`'s private fields. Throws when a pi upgrade renamed one. */
export function markdownFields(markdown: Markdown): MarkdownFields {
	const fields = markdown as unknown as MarkdownFields;
	if (
		typeof fields.text !== "string" ||
		typeof fields.paddingX !== "number" ||
		typeof fields.paddingY !== "number" ||
		typeof fields.theme !== "object" ||
		typeof fields.options !== "object"
	) {
		throw new Error("Markdown internals changed");
	}
	return fields;
}
