/**
 * The top-level code fences and tables a reply holds, found with the lexer pi's `Markdown` uses,
 * so a block is split out at the same place pi would have drawn it.
 *
 * `splitFences` gives the prose, the fences and the tables in document order. Mermaid fences are
 * left for an extension that draws diagrams, and a fence nested in a list or blockquote stays inside its
 * prose: splitting it out would break the surrounding block.
 */

import { Marked, type Tokens } from "@earendil-works/pi-tui";
import { type TableData, tableData } from "./table.ts";

/** A piece of a reply: prose Markdown, one top-level code fence, or one table. */
export type FenceSegment =
	| { kind: "markdown"; text: string }
	| { kind: "code"; code: string; lang: string; raw: string }
	| { kind: "table"; data: TableData };

interface Token {
	type: string;
	raw: string;
	lang?: string;
	text?: string;
}

const lexer = new Marked();
type TokensList = ReturnType<typeof lexer.lexer>;

function isSplitFence(token: Token): boolean {
	if (token.type !== "code" || !/^ {0,3}(`{3,}|~{3,})/.test(token.raw)) return false;
	return token.lang?.trim().split(/\s+/, 1)[0]?.toLowerCase() !== "mermaid";
}

/**
 * marked's block pass over `markdown`, without the inline pass that takes most of a full lex: a
 * reply is split again on every streamed update. Only table cells get inline tokens, which copying
 * a selection inside a cell reads.
 */
function lexBlocks(markdown: string): TokensList {
	const lex = new lexer.Lexer(lexer.defaults);
	// lex() normalizes line endings before its block pass; blockTokens() does not.
	lex.blockTokens(markdown.replace(/\r\n?/g, "\n"), lex.tokens);
	const cells = new Set<unknown>();
	for (const token of lex.tokens) {
		if (token.type !== "table") continue;
		const table = token as Tokens.Table;
		for (const row of [table.header, ...table.rows]) for (const cell of row) cells.add(cell.tokens);
	}
	if (cells.size > 0) for (const { src, tokens } of lex.inlineQueue) if (cells.has(tokens)) lex.inlineTokens(src, tokens);
	return lex.tokens;
}

/** A fence opener, or a table delimiter row such as `|---|---|` or `--- | :---:`. */
const SPLIT_CANDIDATE = /^ {0,3}(```|~~~)|^[ \t]*\|?[ \t]*:?-+:?[ \t]*\|/m;

/**
 * Split Markdown into prose, top-level code fences and top-level tables. Joining prose texts
 * and block raws in order gives back the input, except that whitespace-only prose is dropped.
 */
export function splitFences(markdown: string): FenceSegment[] {
	if (!SPLIT_CANDIDATE.test(markdown)) return [{ kind: "markdown", text: markdown }];

	const segments: FenceSegment[] = [];
	let pending = "";
	const flush = () => {
		if (pending.trim() !== "") segments.push({ kind: "markdown", text: pending });
		pending = "";
	};
	const tokens = lexBlocks(markdown);
	for (const token of tokens as Token[]) {
		if (token.type === "table") {
			flush();
			segments.push({ kind: "table", data: tableData(token) });
			continue;
		}
		if (!isSplitFence(token)) {
			pending += token.raw;
			continue;
		}
		flush();
		segments.push({ kind: "code", code: withoutPartialFence(token), lang: token.lang?.trim() ?? "", raw: token.raw });
	}
	flush();
	return withLinkDefinitions(segments, tokens.links);
}

/**
 * `splitFences` with every code fence folded back into the prose around it, for a session that
 * draws no code blocks: pi's `Markdown` renders those fences as it always has.
 */
export function mergeCode(segments: readonly FenceSegment[]): FenceSegment[] {
	const merged: FenceSegment[] = [];
	let pending = "";
	const flush = () => {
		if (pending.trim() !== "") merged.push({ kind: "markdown", text: pending });
		pending = "";
	};
	for (const segment of segments) {
		if (segment.kind === "markdown") pending += segment.text;
		else if (segment.kind === "code") pending += segment.raw;
		else {
			flush();
			merged.push(segment);
		}
	}
	flush();
	return merged;
}

/**
 * Same trim as pi's Markdown: while streaming, a closing fence arrives a character at a time
 * and marked keeps the partial fence as code, which would make the block flicker.
 */
function withoutPartialFence(token: Token): string {
	const code = token.text ?? "";
	const marker = /^ {0,3}(`{3,}|~{3,})/.exec(token.raw)?.[1];
	const lastLine = token.raw.split("\n").pop();
	if (!marker || !lastLine || lastLine.length >= marker.length || lastLine !== marker[0].repeat(lastLine.length)) return code;
	return code.slice(0, -lastLine.length).replace(/\n$/, "");
}

/** Reference-style links resolve document-wide; give every prose segment all definitions. */
function withLinkDefinitions(segments: FenceSegment[], links: Record<string, { href: string | null; title?: string | null }>): FenceSegment[] {
	const labels = Object.keys(links);
	if (labels.length === 0 || segments.length < 2) return segments;
	const definitions = labels
		.map((label) => {
			const { href, title } = links[label];
			return `[${label}]: <${href ?? ""}>${title ? ` "${title.replace(/"/g, '\\"')}"` : ""}`;
		})
		.join("\n");
	return segments.map((segment) =>
		// Leading, one per line, with no blank line after: a trailing block or blank line would
		// render as extra spacing, while definitions directly before a paragraph produce no tokens.
		segment.kind === "markdown" ? { kind: "markdown", text: `${definitions}\n${segment.text.replace(/^(?:[ \t]*\n)+/, "")}` } : segment,
	);
}
