/**
 * pi's autocomplete menu follows the text: pi's own menus and an extension's, in a real editor,
 * whichever key deletes the text.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReporter, jiti, src, TUI_ENTRY } from "./harness.mjs";

const { CombinedAutocompleteProvider, Editor } = await import(TUI_ENTRY);
const { checkAsync, finish } = createReporter();
const { installAutocompleteRefresh } = await jiti.import(src("src/host/autocomplete.ts"));
installAutocompleteRefresh();
// As a /reload does: the layer replaces itself.
(await jiti.import(src("src/host/autocomplete.ts"))).installAutocompleteRefresh();

const cwd = mkdtempSync(join(tmpdir(), "neo-pi-autocomplete-"));
mkdirSync(join(cwd, "alpha"));
writeFileSync(join(cwd, "alpha", "one.txt"), "");
writeFileSync(join(cwd, "alpine.txt"), "");

const plain = (text) => text;
const theme = { borderColor: plain, selectList: { selectedPrefix: plain, selectedText: plain, description: plain, scrollInfo: plain, noMatch: plain } };
const editor = new Editor({ requestRender() {}, terminal: { rows: 40, columns: 80 } }, theme);
const pi = new CombinedAutocompleteProvider([{ name: "model", description: "" }, { name: "move", description: "" }], cwd, null);
/** An extension's menu on `#`, over pi's. */
let asked = 0;
const provider = {
	triggerCharacters: ["#"],
	async getSuggestions(lines, line, col, options) {
		asked++;
		const word = /(?:^| )(#\w+)$/.exec(lines[line].slice(0, col))?.[1];
		return word ? { prefix: word, items: [{ value: "one", label: "one" }, { value: "two", label: "two" }] } : pi.getSuggestions(lines, line, col, options);
	},
	applyCompletion: (...args) => pi.applyCompletion(...args),
};
editor.setAutocompleteProvider(provider);
const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
const press = async (...keys) => {
	for (const key of keys) editor.handleInput(key);
	await settle();
};
const CTRL_W = "\x17", CTRL_U = "\x15", CTRL_K = "\x0b", CTRL_A = "\x01", UNDO = "\x1f", BACKSPACE = "\x7f";
const deletions = { "ctrl+u": [CTRL_U], "ctrl+a ctrl+k": [CTRL_A, CTRL_K], undo: [UNDO, UNDO, UNDO], backspace: Array(12).fill(BACKSPACE) };

for (const [menu, text] of Object.entries({ "/": "/mo", "an extension's": "go #on" })) {
	for (const [name, keys] of Object.entries(deletions)) {
		await checkAsync(`${menu} menu closes after ${name}`, async () => {
			editor.setText("");
			await press(...text);
			assert.ok(editor.isShowingAutocomplete(), "the menu opened");
			await press(...keys);
			assert.ok(!editor.isShowingAutocomplete(), JSON.stringify(editor.getText()));
		});
	}
}

await checkAsync("a deleted word closes the menu, and one that leaves a menu's text refreshes it", async () => {
	editor.setText("");
	await press(..."go #on");
	await press(CTRL_W);
	assert.ok(!editor.isShowingAutocomplete(), JSON.stringify(editor.getText()));
	editor.setText("");
	await press(..."see alpha/on", "\t");
	assert.equal(editor.getText(), "see alpha/one.txt", "tab completes a single file");
	editor.setText("");
	await press(..."al", "\t");
	assert.ok(editor.isShowingAutocomplete(), "tab lists both");
	const { autocompleteList } = editor;
	await press("p", "i");
	assert.ok(editor.isShowingAutocomplete());
	assert.notEqual(editor.autocompleteList, autocompleteList, "typing narrows it as before");
});

await checkAsync("a typed character asks the provider once, and no menu asks nothing", async () => {
	editor.setText("");
	await press(..."go #o");
	asked = 0;
	await press("n");
	assert.equal(asked, 1);
	editor.setText("");
	await press(..."some words");
	asked = 0;
	await press(CTRL_W);
	assert.equal(asked, 0);
});

await checkAsync("a key that moves in the menu, takes an item or closes it keeps doing that", async () => {
	editor.setText("");
	await press(..."go #o");
	await press("\x1b[B");
	assert.equal(editor.autocompleteList.getSelectedItem().value, "two");
	await press("\t");
	assert.equal(editor.getText(), "go two");
	assert.ok(!editor.isShowingAutocomplete());
	editor.setText("");
	await press(..."go #o");
	await press("\x1b");
	assert.ok(!editor.isShowingAutocomplete());
	assert.equal(editor.getText(), "go #o");
});

rmSync(cwd, { recursive: true });
finish("autocomplete");
