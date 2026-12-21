/**
 * neo-pi loads after pi mounted its fullscreen root, as a `/reload` does in a pi process that
 * started before the window code existed. pi sets its root once, at mount, so the windows layer
 * never sees it; neo-pi must take the mounted root at session start. Its own process, because
 * the window state lives on `globalThis`.
 *
 * Run: node tests/test-neo-pi-windows-late.mjs
 */
import { createReporter, jiti, loadExtension, PI, TUI_ENTRY } from "./harness.mjs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
const piTui = await import(TUI_ENTRY);
const themeModule = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
const theme = themeModule.getThemeByName("dark"); themeModule.setThemeInstance(theme);
process.env.PI_CODING_AGENT_DIR = mkdtempSync(`${tmpdir()}/late-`);
const terminal = { columns: 60, rows: 14, write() {}, start() {}, stop() {}, hideCursor() {}, showCursor() {} };
const tui = new piTui.TuiAltScreen(terminal); tui.altScreenActive = true;
const transcript = new piTui.ScrollView(new piTui.Container(), { primary: true, follow: "end" });
const editor = { actionHandlers: new Map(), layoutText: () => [{ text: "p", hasCursor: true }], isShowingAutocomplete: () => false, render: () => ["p"], invalidate() {} };
const root = new piTui.VStack([{ component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 }, { component: editor, basis: "auto", grow: 0, shrink: 1, minSize: 1 }]);
tui.setLayoutRoot(root);        // before neo-pi exists
tui.setFocus(editor);
const handlers = new Map();
const factory = await loadExtension("src/extension/index.ts");
factory({ on: (n, f) => handlers.set(n, f), registerCommand() {}, registerEntryRenderer() {}, appendEntry() {} });
const ctx = { mode: "tui", hasUI: true, ui: { theme, setStatus() {}, setWidget: (_k, v) => typeof v === "function" && v(tui, {}), notify() {}, editor: async () => {}, onTerminalInput: () => () => {} } };
await handlers.get("session_start")({}, ctx);
const api = await jiti.import(new URL("../src/api/index.ts", import.meta.url).pathname);
api.registerContext({ id: "late", modes: { normal: true }, defaultMode: "normal" });
const { check, finish } = createReporter();
check("a layout opens when pi mounted its root before neo-pi loaded", () => {
	const a = api.createBuf({ context: "late", render: () => ["a"] });
	const b = api.createBuf({ context: "late", render: () => ["b"] });
	const layout = api.openLayout({ dir: "row", children: [{ buf: a }, { buf: b }] });
	if (layout.wins().length !== 2) throw new Error("expected two windows");
	layout.close();
});
finish("neo-pi windows late load");
