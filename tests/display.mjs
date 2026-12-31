/**
 * neo-pi's display features: the readable title on a tool pi draws from its raw name, and the
 * `Thinking:` label on rendered reasoning blocks. Both change the display only, both are switched
 * in the `display` section of `neo-pi.json`, and both are on by default.
 *
 * Run: npm run test:neo-pi
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createReporter, jiti, PI } from "./harness.mjs";

// Load the theme before pointing pi at an empty agent dir, where no custom theme exists.
const themeModule = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.theme;
themeModule.setThemeInstance?.(theme);
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "neo-pi-display-"));

const agent = await import(`${PI}/@earendil-works/pi-coding-agent/dist/index.js`);
const { check, finish } = createReporter();

const load = (path) => jiti.import(new URL(path, import.meta.url).pathname);
const display = await load("../src/display/index.ts");
const settings = await load("../src/display/settings.ts");
const userConfig = await load("../src/host/user-config.ts");

const strip = (text) => text.replace(/\x1b\[[0-9;]*m/g, "");
/** Write the `display` section into this run's `neo-pi.json`. */
const writeConfig = (section) => writeFileSync(join(process.env.PI_CODING_AGENT_DIR, "neo-pi.json"), JSON.stringify({ display: section }));
const both = (fallbackTitle, thinkingLabel) => settings.setDisplaySettings({ fallbackTitle, thinkingLabel, imageDownscale: true });

console.log("\nthe config file");

check("the shipped schema documents every switch, on by default", () => {
	const schema = JSON.parse(readFileSync(new URL("../neo-pi.schema.json", import.meta.url), "utf8"));
	const section = schema.properties.display;
	assert.deepEqual(Object.keys(section.properties).sort(), [...settings.DISPLAY_KEYS].sort(), "one switch per feature, and nothing else");
	for (const key of settings.DISPLAY_KEYS) assert.equal(section.properties[key].default, true, `${key} ships on`);
});

check("with no neo-pi.json every switch is on", () => {
	userConfig.loadDisplaySettings();
	assert.deepEqual(settings.displaySettings(), { fallbackTitle: true, thinkingLabel: true, imageDownscale: true });
});

check("the file turns one switch off and leaves the others on", () => {
	writeConfig({ fallbackTitle: false });
	userConfig.loadDisplaySettings();
	assert.deepEqual(settings.displaySettings(), { fallbackTitle: false, thinkingLabel: true, imageDownscale: true });
	writeConfig({ thinkingLabel: false });
	userConfig.loadDisplaySettings();
	assert.deepEqual(settings.displaySettings(), { fallbackTitle: true, thinkingLabel: false, imageDownscale: true });
	writeConfig({});
	userConfig.loadDisplaySettings();
	assert.deepEqual(settings.displaySettings(), { fallbackTitle: true, thinkingLabel: true, imageDownscale: true }, "an empty section is all on");
});

check("a broken display section is reported, and its feature stays on", () => {
	const read = (section) => settings.readDisplay(section, "neo-pi.json");
	assert.deepEqual(read(undefined).diagnostics, [], "no section is no problem");
	assert.deepEqual(read({ fallbackTitle: false }).diagnostics, []);
	const value = read({ thinkingLabel: "off" });
	assert.match(value.diagnostics[0].message, /display\.thinkingLabel must be true or false/);
	assert.equal(value.settings.thinkingLabel, true, "a value that is not a boolean leaves the feature on");
	assert.match(read({ shiny: true }).diagnostics[0].message, /unknown key "display\.shiny"/);
	assert.match(read(true).diagnostics[0].message, /display must be an object/);
});

check("a session reads the section too, so /neo-pi reload applies it", () => {
	writeConfig({ thinkingLabel: false });
	const config = userConfig.loadUserConfig();
	assert.deepEqual(config.diagnostics, [], `the display section is not an unknown key: ${config.diagnostics.map((each) => each.message).join("; ")}`);
	assert.equal(settings.displaySettings().thinkingLabel, false, "the session's read applies the switches");
	config.dispose();
});

console.log("\nthe tool title");

// Installed once: the layer stays for the process and reads the switch as the title is built.
display.installFallbackTitle();
const tool = (name = "acme_find") => new agent.ToolExecutionComponent(name, "call-1", { query: "needle" }, undefined, undefined, { requestRender() {} }, process.cwd());
const title = (component) => strip(component.createCallFallback().render(60).join("\n")).trim();

const { neo } = await jiti.import(new URL("../src/api/client.ts", import.meta.url).pathname);
const looks = await jiti.import(new URL("../src/api/neo.ts", import.meta.url).pathname).then((api) => api.neo.ui);
const toolGlyphChar = (name) => looks.toolGlyphChar(name);
const toolLabel = (name) => looks.toolLabel(name);
const LABEL = "ACME Find";

check("on, a tool pi has no renderCall for draws its label behind its glyph", () => {
	both(true, true);
	const component = tool();
	const drawn = title(component);
	assert.match(drawn, /Acme Find/, `the name split on the underscore: ${drawn}`);
	assert.ok(!drawn.includes("acme_find"), `the raw name is gone: ${drawn}`);
	assert.match(drawn, /^\S+ Acme Find/, `a glyph column leads the label: ${drawn}`);
	assert.equal(component.toolName, "acme_find", "the tool's name is pi's again after the title");
});

check("off, pi's raw name is left alone", () => {
	both(false, true);
	const component = tool();
	const drawn = title(component);
	assert.match(drawn, /acme_find/, `pi's own title: ${drawn}`);
	assert.ok(!drawn.includes("Acme Find"), drawn);
	assert.equal(component.toolName, "acme_find");
});

console.log("\ntool looks");

check("a built-in tool keeps its own glyph, and a name in no table draws the wrench", () => {
	both(true, true);
	assert.equal(toolGlyphChar("read"), "\uF016", "pi's read tool is built in");
	assert.equal(toolLabel("read"), "Read");
	assert.equal(toolGlyphChar("no_such_tool"), "\uF0AD", "the wrench for a name in no table");
	assert.equal(toolLabel("no_such_tool"), "No Such Tool", "split on the underscore");
});

check("a registered look supplies the label and the glyph, for the title and by name", () => {
	both(true, true);
	const off = neo.ui.registerTool("acme_find", { label: LABEL, glyph: { nerd: "\uF1DA", plain: "↺", color: "muted" } });
	assert.equal(toolLabel("acme_find"), LABEL);
	assert.equal(toolGlyphChar("acme_find"), "\uF1DA");
	const drawn = title(tool());
	assert.match(drawn, /^\uF1DA ACME Find/, `the registered look leads the title: ${drawn}`);
	assert.ok(!drawn.includes("Acme Find"), `the split label is replaced: ${drawn}`);
	off();
});

check("a disposer drops its own entry only, and the defaults show again", () => {
	assert.equal(toolLabel("acme_find"), "Acme Find");
	const first = neo.ui.registerTool("acme_find", { label: "First" });
	const second = neo.ui.registerTool("acme_find", { label: "Second" });
	first();
	assert.equal(toolLabel("acme_find"), "Second", "the earlier disposer leaves the later entry");
	second();
	assert.equal(toolLabel("acme_find"), "Acme Find");
});

console.log("\nthe thinking label");

const registered = [];
const handlers = new Map();
display.installThinkingLabel({
	on: (name, handler) => {
		handlers.set(name, [...(handlers.get(name) ?? []), handler]);
		return () => handlers.set(name, (handlers.get(name) ?? []).filter((each) => each !== handler));
	},
	registerMarkdownTransformer: (transformer, options) => registered.push({ transformer, options }),
});
const transform = (markdown) => registered.at(-1).transformer(markdown, { messageType: "assistant-thinking" });

check("the label is registered for reasoning blocks only", () => {
	assert.equal(registered.length, 1);
	assert.deepEqual(registered[0].options?.messageTypes, ["assistant-thinking"]);
});

check("on, the label leads the thinking text, in the theme's colour once a session starts", () => {
	both(true, true);
	assert.equal(transform("weighing it"), "Thinking: weighing it", "no theme yet: a plain label");
	for (const handler of handlers.get("session_start") ?? []) handler({}, { hasUI: true, ui: { theme } });
	const themed = transform("weighing it");
	assert.notEqual(themed, "Thinking: weighing it", "the label takes the theme's colour");
	assert.equal(strip(themed), "Thinking: weighing it");
});

check("off, the thinking text is left exactly as it is", () => {
	both(true, false);
	assert.equal(transform("weighing it"), "weighing it");
});

check("a label an earlier version wrote into the session is not doubled", () => {
	both(true, true);
	assert.equal(strip(transform("Thinking: weighing it")), "Thinking: weighing it");
	assert.equal(strip(transform("thinking: weighing it")), "Thinking: weighing it", "any case, and any indent");
});

check("a body with nothing left in it keeps the text as pi handed it over", () => {
	both(true, true);
	assert.equal(transform("   "), "   ");
});

finish("neo-pi display");
