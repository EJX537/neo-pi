/**
 * The `messages` section of `neo-pi.json`. Read by `host/user-config.ts` the way the `windows`
 * and `display` sections are: an invalid field reports a diagnostic and keeps its default.
 */

import { type Diagnostic, isRecord, MILLIS_EXPECTED, millisOf } from "../core/index.ts";
import type { MessageSettings, NoticeShow, NoticeView } from "./types.ts";

/** The values when `neo-pi.json` has no `messages` section. */
export const DEFAULT_MESSAGES: MessageSettings = {
	view: "float",
	show: "covered",
	timeout: 4000,
	errorTimeout: 8000,
	history: 500,
};

const VIEWS: readonly NoticeView[] = ["float", "window", "both"];
const SHOWS: readonly NoticeShow[] = ["covered", "always"];
const KEYS = ["view", "show", "timeout", "errorTimeout", "history"] as const;

/** The settings one `messages` section holds, and what is wrong with it. */
export function readMessages(raw: unknown, source: string): { settings: MessageSettings; diagnostics: Diagnostic[] } {
	const settings: MessageSettings = { ...DEFAULT_MESSAGES };
	const diagnostics: Diagnostic[] = [];
	if (!isRecord(raw)) {
		diagnostics.push({ level: "error", message: `${source}: messages must be an object` });
		return { settings, diagnostics };
	}
	for (const key of Object.keys(raw)) {
		if (!(KEYS as readonly string[]).includes(key)) {
			diagnostics.push({ level: "warning", message: `${source}: unknown key "messages.${key}"` });
		}
	}
	if (raw.view !== undefined) {
		if (VIEWS.includes(raw.view as NoticeView)) settings.view = raw.view as NoticeView;
		else diagnostics.push({ level: "error", message: `${source}: messages.view must be "float", "window" or "both"` });
	}
	if (raw.show !== undefined) {
		if (SHOWS.includes(raw.show as NoticeShow)) settings.show = raw.show as NoticeShow;
		else diagnostics.push({ level: "error", message: `${source}: messages.show must be "covered" or "always"` });
	}
	for (const key of ["timeout", "errorTimeout"] as const) {
		if (raw[key] === undefined) continue;
		const wait = millisOf(raw[key]);
		if (wait === undefined) diagnostics.push({ level: "error", message: `${source}: messages.${key} ${MILLIS_EXPECTED}` });
		else settings[key] = wait;
	}
	if (raw.history !== undefined) {
		const value = raw.history;
		if (typeof value === "number" && Number.isInteger(value) && value >= 0) settings.history = value;
		else diagnostics.push({ level: "error", message: `${source}: messages.history must be a whole number, 0 or more` });
	}
	return { settings, diagnostics };
}
