/**
 * The blocks neo-pi splits out of an assistant reply: top-level code fences, drawn by the
 * registered code renderer, and top-level GFM tables, drawn by `TableBlock`. Each is a cell of its
 * own, so the extensions that work on cells pick them up: neo-pi opens its action menu on them, copies them (its `copy/` layer, from the source text, row layout and content
 * columns a block declares through `neo-pi/copy`), and dynamic-bash-cell supplies the run action a shell
 * block offers.
 *
 * A fence is a cell only while an extension draws it (`registerCodeRenderer`). With no renderer,
 * the fences stay inside pi's `Markdown` and pi draws them as it always has; tables still split.
 */

import { type Component, Markdown } from "@earendil-works/pi-tui";
import { cellActions, type CellType, registerCell } from "../cells/index.ts";
import { codeRenderer, type CodeBlockView } from "./code.ts";
import { mergeCode, splitFences } from "./fences.ts";
import { markdownFields, type MarkdownFields } from "./markdown.ts";
import { registerBlockSplitter } from "./registry.ts";
import { TableBlock } from "./table.ts";

const TABLE_CELL: CellType = { kind: "table", actions: (cell) => cellActions("table", cell) };

/**
 * Split top-level fences and tables out of assistant messages, and give the table block its cell.
 * The returned function removes the splitter, leaving tables to pi's `Markdown` again.
 */
export function installBlockCells(): () => void {
	registerCell(TableBlock.prototype, TABLE_CELL);
	return registerBlockSplitter({
		id: "neo-pi.blocks.cells",
		// Before mermaid, whose prose children are rebuilt on every update: the blocks here are keyed
		// on pi's own children, which keep their identity.
		priority: 10,
		split: ({ markdown }) => splitCells(markdown),
	});
}

/**
 * Children one `Markdown` child's split produced, by ordinal, so they survive the message's
 * streamed updates: code blocks keep their expanded state, prose keeps Markdown's render and
 * per-block caches. pi reuses the child across updates, so it is the key; the padding, theme and
 * options a block was built from come from it.
 */
interface Owned {
	code: CodeBlockView[];
	prose: { text: string; markdown: Markdown }[];
	tables: TableBlock[];
}

const owned = new WeakMap<Markdown, Owned>();

/** The blocks that draw `markdown`, or undefined when it holds none of them. */
function splitCells(markdown: Markdown): Component[] | undefined {
	const fields = markdownFields(markdown);
	const renderer = codeRenderer();
	const found = splitFences(fields.text);
	const segments = renderer ? found : mergeCode(found);
	if (segments.length === 1 && segments[0].kind === "markdown") return undefined;

	const own = owned.get(markdown) ?? { code: [], prose: [], tables: [] };
	let codeOrdinal = 0;
	let proseOrdinal = 0;
	let tableOrdinal = 0;
	const children: Component[] = [];

	for (const segment of segments) {
		if (segment.kind === "markdown") {
			children.push(prose(own, proseOrdinal++, segment.text, fields));
			continue;
		}
		if (segment.kind === "table") {
			const block = (own.tables[tableOrdinal++] ??= new TableBlock(
				new Markdown("", fields.paddingX, fields.paddingY, fields.theme, fields.defaultTextStyle, fields.options),
			));
			block.update(segment.data);
			children.push(block);
			continue;
		}
		// Without a renderer, `mergeCode` folded every fence back into the prose, so a code
		// segment here always has one.
		const source = { code: segment.code, lang: segment.lang, fields };
		const block = (own.code[codeOrdinal++] ??= renderer!(source));
		block.update(source);
		children.push(block);
	}

	own.code.length = codeOrdinal;
	own.prose.length = proseOrdinal;
	own.tables.length = tableOrdinal;
	owned.set(markdown, own);
	return children;
}

/** The prose child at `ordinal`, re-texted in place so its render cache survives an unchanged text. */
function prose(own: Owned, ordinal: number, text: string, fields: MarkdownFields): Markdown {
	// Segment edges carry the blank lines between blocks; the hook's Spacer provides them instead.
	const trimmed = text.replace(/^(?:[ \t]*\n)+/, "").trimEnd();
	const slot = (own.prose[ordinal] ??= {
		text: trimmed,
		markdown: new Markdown(trimmed, fields.paddingX, fields.paddingY, fields.theme, fields.defaultTextStyle, fields.options),
	});
	// setText drops the render cache even for the same text.
	if (slot.text !== trimmed) {
		slot.markdown.setText(trimmed);
		slot.text = trimmed;
	}
	return slot.markdown;
}
