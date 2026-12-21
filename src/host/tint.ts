/**
 * The focus tint, built the way catppuccin's nvim theme builds its highlight backgrounds
 * (`Search` is sky blended 30% over the base, `DiffChange` blue at 7%): every background under
 * the element is blended a little toward one colour in sRGB. The element's own structure (a box
 * on the page, a header band) still shows, the hue moves only toward the chosen colour, and a
 * small amount keeps the tint dark on a dark theme. Rows with no background of their own blend
 * the terminal's background.
 */

import { backgroundAnsi, type Color, indexedColor, mixColors, rgbColor, type TerminalColorMode, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

export class Tint {
	private readonly cache = new Map<string, string>();

	constructor(
		/** The colour backgrounds blend toward. */
		private readonly color: Color,
		/** How far, 0–1. */
		private readonly amount: number,
		private readonly mode: TerminalColorMode,
		/** The terminal's background, for cells drawn on it. */
		private readonly base: Color,
	) {}

	/** The background SGR replacing `color` (undefined: the terminal's background). */
	ansi(color: Color | undefined): string {
		const key = color ? JSON.stringify(color) : "base";
		let out = this.cache.get(key);
		if (out === undefined) {
			out = backgroundAnsi(mixColors(color ?? this.base, this.color, this.amount, "srgb"), this.mode);
			this.cache.set(key, out);
		}
		return out;
	}
}

const SGR = /\x1b\[([0-9;:]*)m/g;

/**
 * `text` with every background blended by `tint`. `start` is the background in effect where
 * `text` begins. Foregrounds and attributes are kept; resets reopen the blended base.
 */
export function shiftBackgrounds(text: string, tint: Tint, start: Color | undefined): string {
	let current = start;
	let out = tint.ansi(current);
	let last = 0;
	for (const match of text.matchAll(SGR)) {
		out += text.slice(last, match.index);
		last = match.index! + match[0].length;
		const { kept, background } = splitParams(match[1]);
		if (background !== NO_CHANGE) current = background;
		if (kept !== undefined) out += `\x1b[${kept}m`;
		out += tint.ansi(current);
	}
	return out + text.slice(last);
}

/**
 * One row of a focus band: `line` at `width` columns, on the tint where it has no background of
 * its own, with every background it does have blended by `tint`. Foregrounds and attributes stay,
 * so a box or a rail under the band still reads. The row ends reset, so no background runs on.
 */
export function tintRow(line: string, width: number, tint: Tint): string {
	const padded = truncateToWidth(line, width, "") + " ".repeat(Math.max(0, width - visibleWidth(line)));
	return shiftBackgrounds(padded, tint, undefined) + "\x1b[0m";
}

/** The background in effect at the end of `text`, starting from `start`. */
export function backgroundAfter(text: string, start: Color | undefined): Color | undefined {
	let current = start;
	for (const match of text.matchAll(SGR)) {
		const { background } = splitParams(match[1]);
		if (background !== NO_CHANGE) current = background;
	}
	return current;
}

const NO_CHANGE = Symbol("no change");

/** SGR parameters without background ones, and the background they set (undefined: reset to the terminal's). */
function splitParams(params: string): { kept: string | undefined; background: Color | undefined | typeof NO_CHANGE } {
	const tokens = params === "" ? ["0"] : params.split(/[;:]/);
	const kept: string[] = [];
	let background: Color | undefined | typeof NO_CHANGE = NO_CHANGE;
	for (let index = 0; index < tokens.length; index++) {
		const code = Number(tokens[index] || "0");
		if (code === 38 || code === 48 || code === 58) {
			const kind = tokens[index + 1];
			const length = kind === "5" ? 3 : kind === "2" ? 5 : 2;
			const args = tokens.slice(index, index + length);
			if (code === 48) background = kind === "5" ? indexedColor(Number(args[2])) : rgbColor(Number(args[2]), Number(args[3]), Number(args[4]));
			else kept.push(...args);
			index += length - 1;
			continue;
		}
		if (code === 0) {
			background = undefined;
			kept.push("0");
		} else if (code === 49) background = undefined;
		else if (code >= 40 && code <= 47) background = indexedColor(code - 40);
		else if (code >= 100 && code <= 107) background = indexedColor(code - 100 + 8);
		else kept.push(String(code));
	}
	return { kept: kept.length > 0 ? kept.join(";") : undefined, background };
}
