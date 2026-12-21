/**
 * One icon per tool kind, drawn in a two-cell column before the tool's title so every label
 * starts at the same column. The icons are Nerd Font glyphs, the same ones the subagents panel
 * and input-enhanced's status line use, so a tool looks alike everywhere; `PI_NERD_FONTS=0`
 * swaps in plain Unicode for a font without them. One space follows each icon.
 *
 * The table holds pi's own tools and the shared kinds (a command's category or language, as
 * input-enhanced and the bash cell name them). An extension that adds a tool registers its
 * glyph with `registerTool` (`tool-style.ts`), which wins over this table; a name in neither
 * draws the wrench.
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import { NERD_FONTS } from "./nerd-fonts.ts";
import { type ToolGlyph, toolStyle } from "./tool-style.ts";

const GLYPHS: Record<string, ToolGlyph> = {
	read: { nerd: "\uF016", plain: "▤", color: "mdListBullet" },
	ls: { nerd: "\uF115", plain: "▤", color: "mdListBullet" },
	edit: { nerd: "\uF040", plain: "✎", color: "accent" },
	write: { nerd: "\uF0F6", plain: "✎", color: "accent" },
	grep: { nerd: "\uF002", plain: "⌕", color: "mdListBullet" },
	find: { nerd: "\uF002", plain: "⌕", color: "mdListBullet" },
	bash: { nerd: "\uF120", plain: "$", color: "syntaxNumber" },
	codemode: { nerd: "\uF121", plain: "λ", color: "accent" },
	ssh: { nerd: "\u{F08C0}", plain: "⇄", color: "mdLink" },
	git: { nerd: "\uE702", plain: "±", color: "syntaxNumber" },
	gh: { nerd: "\uF09B", plain: "±", color: "text" },
	search: { nerd: "\uF002", plain: "⌕", color: "mdListBullet" },
	build: { nerd: "\uF0E3", plain: "⚒", color: "accent" },
	test: { nerd: "\uF0C3", plain: "✓", color: "success" },
	process: { nerd: "\uF2DB", plain: "⚙", color: "syntaxNumber" },
	service: { nerd: "\uF013", plain: "❖", color: "accent" },
	wait: { nerd: "\uF017", plain: "⏱", color: "muted" },
	// Languages, for a command that runs inline code: the devicon of each, in the language's own hue
	// where the theme has one close to it.
	python: { nerd: "\uE73C", plain: "λ", color: "syntaxType" },
	node: { nerd: "\uE718", plain: "λ", color: "success" },
	javascript: { nerd: "\uE781", plain: "λ", color: "warning" },
	typescript: { nerd: "\uE8CA", plain: "λ", color: "syntaxType" },
	deno: { nerd: "\uE7C0", plain: "λ", color: "text" },
	bun: { nerd: "\uE76F", plain: "λ", color: "text" },
	ruby: { nerd: "\uE739", plain: "λ", color: "error" },
	perl: { nerd: "\uE769", plain: "λ", color: "syntaxType" },
	php: { nerd: "\uE73D", plain: "λ", color: "syntaxKeyword" },
	lua: { nerd: "\uE826", plain: "λ", color: "syntaxType" },
	applescript: { nerd: "\uE711", plain: "λ", color: "text" },
	sql: { nerd: "\uE706", plain: "▦", color: "syntaxNumber" },
	sqlite: { nerd: "\uE7C4", plain: "▦", color: "syntaxType" },
	postgres: { nerd: "\uE76E", plain: "▦", color: "syntaxType" },
	mysql: { nerd: "\uE704", plain: "▦", color: "syntaxNumber" },
};
const OTHER: ToolGlyph = { nerd: "\uF0AD", plain: "•", color: "dim" };

const pick = (g: ToolGlyph) => (NERD_FONTS ? g.nerd : g.plain);

/** The glyph of `name`: the one an extension registered, the built-in one, or the wrench. */
function glyphOf(name: string): ToolGlyph {
	return toolStyle(name)?.glyph ?? GLYPHS[name] ?? OTHER;
}

/** The icon a tool shows: its own, or a wrench for a tool without one. */
export function toolGlyphChar(name: string): string {
	return pick(glyphOf(name));
}

/** The coloured icon and a space, to put before the tool's title. */
export function toolGlyph(name: string, theme: Pick<Theme, "fg">): string {
	const g = glyphOf(name);
	return theme.fg(g.color, pick(g)) + " ";
}
