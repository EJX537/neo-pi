/**
 * The `display` section of `neo-pi.json`: the places neo-pi changes pi's own drawing, and
 * nothing about the agent. All are on unless the file turns one off.
 *
 * The switches are read when the extension loads, because the drawing runs in regular mode too,
 * and again when `neo-pi.json` loads for a fullscreen session, so `/neo-pi reload` flips one
 * without a reload of pi. Every feature reads its switch as it draws, so nothing is patched twice.
 *
 * The file is the user's, so it is validated here rather than trusted: a value that is not a
 * boolean leaves its feature on and is reported, and an unknown key is reported and left out.
 *
 * The switches live on globalThis under a `Symbol.for` key, so a module copy that `/reload` or an
 * in-process child session loads reads the switches this copy applied.
 */

import type { Diagnostic } from "../core/index.ts";
import { sharedState } from "../core/global.ts";

/** One switch per display feature. */
export interface DisplaySettings {
	/** The label and glyph on a tool pi draws a title for from its raw name. */
	fallbackTitle: boolean;
	/** The `Thinking:` label in front of reasoning blocks. */
	thinkingLabel: boolean;
	/** Inline images sent at the size of their cells, in fullscreen. */
	imageDownscale: boolean;
}

export const DISPLAY_KEYS = ["fallbackTitle", "thinkingLabel", "imageDownscale"] as const;

/** All on: what neo-pi draws when `neo-pi.json` has no `display` section. */
const allOn = (): DisplaySettings => ({ fallbackTitle: true, thinkingLabel: true, imageDownscale: true });

interface State {
	settings: DisplaySettings;
}

const STATE = Symbol.for("neo-pi.display.settings");

function state(): State {
	return sharedState<State>(STATE, () => ({ settings: allOn() }));
}

/** The switches in force; all on until a config says otherwise. */
export function displaySettings(): DisplaySettings {
	return state().settings;
}

/** Apply switches from a config; a reload replaces them as a whole. */
export function setDisplaySettings(settings: DisplaySettings): void {
	state().settings = { ...settings };
}

/** The switches one `display` section holds, and what is wrong with it; every problem leaves its feature on. */
export function readDisplay(raw: unknown, source: string): { settings: DisplaySettings; diagnostics: Diagnostic[] } {
	const settings = allOn();
	const diagnostics: Diagnostic[] = [];
	if (raw === undefined) return { settings, diagnostics };
	if (!isRecord(raw)) {
		diagnostics.push({ level: "error", message: `${source}: display must be an object with true or false per feature` });
		return { settings, diagnostics };
	}
	for (const key of Object.keys(raw)) {
		if (!(DISPLAY_KEYS as readonly string[]).includes(key)) {
			diagnostics.push({ level: "warning", message: `${source}: unknown key "display.${key}"` });
		} else if (typeof raw[key] !== "boolean") {
			diagnostics.push({ level: "error", message: `${source}: display.${key} must be true or false` });
		} else {
			settings[key as keyof DisplaySettings] = raw[key] as boolean;
		}
	}
	return { settings, diagnostics };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
