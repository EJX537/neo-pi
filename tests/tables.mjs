/**
 * neo-pi's tables, and its fence fallback: top-level GFM tables in assistant messages become
 * `TableBlock` cells whenever neo-pi loads, drawn by pi's `Markdown`. A code fence becomes a cell
 * only while an extension registers a code renderer; with none, the fence stays inside pi's
 * `Markdown` and pi draws it as it always has.
 */
import assert from "node:assert/strict";
import { createReporter, jiti, PI, TUI_ENTRY } from "./harness.mjs";

const tui = await import(TUI_ENTRY);
const agent = await import(`${PI}/@earendil-works/pi-coding-agent/dist/index.js`);
const themeModule = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.theme;
themeModule.setThemeInstance?.(theme);
const { stripTerminalSequences } = tui;
const { check, finish } = createReporter();

const WIDTH = 40;
const TABLE = "| a | b |\n|---|---|\n| one | two |\n";
const FENCE = "```sh\necho hi\n```";

const blocks = await jiti.import(new URL("../src/blocks/index.ts", import.meta.url).pathname);
const { codeRenderer } = await jiti.import(new URL("../src/blocks/code.ts", import.meta.url).pathname);
const { TableBlock } = await jiti.import(new URL("../src/blocks/table.ts", import.meta.url).pathname);
const { splitFences } = await jiti.import(new URL("../src/blocks/fences.ts", import.meta.url).pathname);

/** The block layer watches the session for the UI it reports a failure to; these checks have none. */
blocks.installBlocks();
blocks.installBlockCells();

const mdTheme = () => agent.getMarkdownTheme();
const markdown = (text, paddingX = 1) => new tui.Markdown(text, paddingX, 0, mdTheme());
const tableData = (text) => splitFences(text).find((segment) => segment.kind === "table").data;
const tableBlock = () => {
	const block = new TableBlock(markdown(""));
	block.update(tableData(TABLE));
	return block;
};

const message = (text) => ({ role: "assistant", content: [{ type: "text", text }], stopReason: "stop" });
const assistant = (text) => new agent.AssistantMessageComponent(message(text), false, mdTheme());
const childTypes = (component) => component.contentContainer.children.map((child) => child.constructor.name);
const plain = (lines) => lines.map((line) => stripTerminalSequences(line).trimEnd());

check("a top-level table becomes a TableBlock cell", () => {
	assert.deepEqual(childTypes(assistant(`Rows:\n\n${TABLE}`)), ["Spacer", "Markdown", "Spacer", "TableBlock"]);
});

check("a table block adds nothing to what pi's Markdown draws", () => {
	assert.deepEqual(tableBlock().render(WIDTH), markdown(TABLE).render(WIDTH));
	assert.deepEqual(tableBlock().render(WIDTH)[2], markdown(TABLE).render(WIDTH)[2], "a cell row the selection copies as drawn");
});

check("the table registers as a cell, offering markdown, TSV and CSV copies", () => {
	const types = [...globalThis[Symbol.for("neo-pi.cells.registry")].types.values()];
	const type = types.find((candidate) => candidate.kind === "table");
	assert.ok(type, types.map((candidate) => candidate.kind).join(","));
	assert.deepEqual(type.actions(tableBlock()).map((action) => action.label), ["copy markdown", "copy TSV", "copy CSV"]);
});

check("with no code renderer, a fence stays in pi's own Markdown child", () => {
	assert.equal(codeRenderer(), undefined, "a code renderer is registered");
	const component = assistant(`Intro.\n\n${FENCE}`);
	assert.deepEqual(childTypes(component), ["Spacer", "Markdown"]);
	const child = component.contentContainer.children[1];
	component.updateContent(message(`${FENCE}\n\nMore prose.`), false);
	assert.equal(component.contentContainer.children[1], child, "pi's child was rebuilt");
});

check("with no code renderer, the fence draws as pi's Markdown draws it, and the table still splits", () => {
	const component = assistant(`Intro.\n\n${FENCE}\n\n${TABLE}`);
	assert.deepEqual(childTypes(component), ["Spacer", "Markdown", "Spacer", "TableBlock"]);

	const fence = plain(markdown(FENCE).render(WIDTH));
	const lines = plain(component.render(WIDTH));
	const at = lines.findIndex((_, start) => fence.every((line, offset) => lines[start + offset] === line));
	assert.ok(at >= 0, `the fence is drawn as pi draws it:\n${lines.join("|")}`);
	assert.deepEqual(plain(component.contentContainer.children[3].render(WIDTH)), plain(markdown(TABLE).render(WIDTH)), "the table is its own block");
});

finish("neo-pi tables");
