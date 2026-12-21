/**
 * Loads `neo-pi.json` from pi's agent directory into the user layer, and hands the sections the
 * keymap has no use for to their owners: the window tree (`windows.separators`), the display
 * features (`display.fallbackTitle`, `display.thinkingLabel`) and the notices surface
 * (`messages`).
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { defaultTimeouts, type Diagnostic, isRecord, setLayer, type Timeouts, userLayer } from "../core/index.ts";
import { readDisplay, setDisplaySettings } from "../display/settings.ts";
import { record } from "../log/index.ts";
import { DEFAULT_MESSAGES, readMessages } from "../notices/config.ts";
import { setNoticeSettings } from "../notices/state.ts";
import { setWindowSeparators } from "../windows/windows.ts";

export const USER_SOURCE = "neo-pi.json";
/** Above the native set (0) and extensions (50 by convention). */
const USER_PRIORITY = 100;

export const userConfigPath = () => join(getAgentDir(), USER_SOURCE);

/**
 * Read and install the user layer. A missing file is an empty layer. The returned function removes
 * it. An editor may write a UTF-8 byte-order mark, which `JSON.parse` rejects, so strip it.
 */
export function loadUserConfig(): { dispose: () => void; timeouts: Timeouts; diagnostics: Diagnostic[] } {
	const { data, problem } = readUserConfigFile();
	if (problem !== undefined) {
		setNoticeSettings(DEFAULT_MESSAGES);
		return {
			dispose: () => {},
			timeouts: defaultTimeouts(),
			diagnostics: [{ level: "error", message: problem }],
		};
	}
	const windows = takeWindows(data);
	const display = takeDisplay(windows.rest);
	const messages = takeMessages(display.rest);
	const { layer, timeouts, diagnostics } = userLayer(USER_SOURCE, USER_PRIORITY, messages.rest);
	return { dispose: setLayer(layer), timeouts, diagnostics: [...windows.diagnostics, ...display.diagnostics, ...messages.diagnostics, ...diagnostics] };
}

/**
 * The `display` switches at load. They change pi's own drawing, which runs in regular mode too,
 * where no session reads the file; a fullscreen session reads it again. A problem is reported on
 * the console here, since there is no session UI yet.
 */
export function loadDisplaySettings(): void {
	const { data, problem } = readUserConfigFile();
	if (problem !== undefined) record("warning", "config", problem);
	for (const diagnostic of takeDisplay(data).diagnostics) record(diagnostic.level, "config", diagnostic.message);
}

/** The parsed file, an empty object when it is missing, and what is wrong with a broken one. */
function readUserConfigFile(): { data: unknown; problem?: string } {
	const path = userConfigPath();
	try {
		return { data: JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")) };
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { data: {} };
		return { data: {}, problem: `${path}: ${(error as Error).message}` };
	}
}

/**
 * The `windows` section of the file, taken out before the keymap sees it: the keymap validates the
 * file against its own keys, and this one is the window tree's. A section that says nothing useful
 * leaves the tree as it was, and the rest of the file is the layer as written.
 */
function takeWindows(data: unknown): { rest: unknown; diagnostics: Diagnostic[] } {
	if (!isRecord(data) || data.windows === undefined) return { rest: data, diagnostics: [] };
	const { windows, ...rest } = data;
	if (!isRecord(windows)) return { rest, diagnostics: [{ level: "error", message: `${USER_SOURCE}: windows must be an object` }] };
	const diagnostics: Diagnostic[] = [];
	for (const key of Object.keys(windows)) {
		if (key !== "separators") diagnostics.push({ level: "warning", message: `${USER_SOURCE}: unknown key "windows.${key}"` });
	}
	if (typeof windows.separators === "boolean") setWindowSeparators(windows.separators);
	else if (windows.separators !== undefined) {
		diagnostics.push({ level: "error", message: `${USER_SOURCE}: windows.separators must be true or false` });
	}
	return { rest, diagnostics };
}

/**
 * The `display` section, taken out before the keymap sees it for the same reason. A section that
 * says nothing useful leaves both switches as they are, and the rest of the file is the layer as
 * written.
 */
function takeDisplay(data: unknown): { rest: unknown; diagnostics: Diagnostic[] } {
	if (!isRecord(data) || data.display === undefined) return { rest: data, diagnostics: [] };
	const { display, ...rest } = data;
	const read = readDisplay(display, USER_SOURCE);
	setDisplaySettings(read.settings);
	return { rest, diagnostics: read.diagnostics };
}

/**
 * The `messages` section, taken out before the keymap sees it for the same reason. A field that
 * is wrong keeps its default and is reported; a missing section resets the settings to the
 * defaults; the rest of the file is the layer as written.
 */
function takeMessages(data: unknown): { rest: unknown; diagnostics: Diagnostic[] } {
	if (!isRecord(data) || data.messages === undefined) {
		setNoticeSettings(DEFAULT_MESSAGES);
		return { rest: data, diagnostics: [] };
	}
	const { messages, ...rest } = data;
	const read = readMessages(messages, USER_SOURCE);
	setNoticeSettings(read.settings);
	return { rest, diagnostics: read.diagnostics };
}
