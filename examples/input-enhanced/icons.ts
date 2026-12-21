/**
 * Nerd Font icon set with an ASCII fallback.
 *
 * Nerd Fonts are assumed; set PI_NERD_FONTS=0 to force the ASCII set.
 */

import { NERD_FONTS } from "neo-pi";

const NERD = {
	model: "\uEC19", // nf-md-chip
	thinking: "\u{F09D1}", // nf-md-brain
	folder: "\uF115", // nf-fa-folder_open
	branch: "\uF126", // nf-fa-code_fork
	tokens: "\uE26B", // nf-seti-html
	context: "\uE70F", // nf-dev-database
	cost: "\uF155", // nf-fa-dollar
	cacheHit: "\uF1C0", // nf-fa-database
	cacheMiss: "\uF090", // nf-fa-sign_in
} as const;

const ASCII: Record<keyof typeof NERD, string> = {
	model: "",
	thinking: "think:",
	folder: "",
	branch: "git",
	tokens: "out",
	context: "ctx",
	cost: "$",
	cacheHit: "hit",
	cacheMiss: "miss",
};

export type IconSet = Record<keyof typeof NERD, string>;

/**
 * Nerd Font icons, with an ASCII fallback kept only for the case where the
 * glyphs genuinely are not available — e.g. attaching from a host whose font
 * lacks them. Set PI_NERD_FONTS=0 there.
 *
 * This config runs on Ghostty and VS Code, both of which resolve every
 * codepoint above, so Nerd Fonts are assumed. There is deliberately no
 * terminal allow-list: it could only ever fail by omission, which is exactly
 * how VS Code (TERM_PROGRAM=vscode) silently fell back to ASCII.
 *
 * `NERD_FONTS` is a named export, not a member of `neo.ui`, so this reads it while the module
 * loads: `neo.ui` is a late namespace and would not exist yet.
 */
export const icons: IconSet = NERD_FONTS ? { ...NERD } : { ...ASCII };

/** `icon text`, or just `text` when the icon is empty in the ASCII set. */
export function withIcon(icon: string, text: string): string {
	return icon ? `${icon} ${text}` : text;
}
