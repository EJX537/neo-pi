/**
 * pi's `outputPad` setting for code that pi doesn't hand it to: widgets and entry renderers.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

/** Widgets ask on every frame, so the settings file is read at most this often. */
const TTL_MS = 1000;
let cached: { at: number; pad: number } | undefined;

/** The columns tool cells keep free on each side: `outputPad` in the global settings, or pi's default of 1. */
export function outputPad(): number {
	const now = Date.now();
	if (cached && now - cached.at < TTL_MS) return cached.pad;
	cached = { at: now, pad: readOutputPad() };
	return cached.pad;
}

function readOutputPad(): number {
	try {
		const pad = JSON.parse(readFileSync(join(getAgentDir(), "settings.json"), "utf-8")).outputPad;
		return typeof pad === "number" ? pad : 1;
	} catch {
		return 1;
	}
}
