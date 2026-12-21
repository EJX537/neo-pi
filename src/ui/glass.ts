/**
 * glass.ts — see-through compositing for overlay rows that opt in.
 *
 * pi-tui composites every overlay row through `compositeLineAt`, which paints
 * the overlay's whole rectangle over the line below. Rows that start with
 * `GLASS_MARKER` are blended first: glyphs paint as usual, and runs of two or
 * more blank cells show the line below, stripped to plain text and faint. The
 * blank column next to a glyph stays blank, so text never touches what shows
 * through. Single spaces stay opaque, so words don't pick up stray characters.
 *
 * A row can carry a background (`glass(line, background)`): then every cell of
 * it sits on that background instead of the base's colours, and what shows
 * through is the base's plain text, faint — frosted rather than clear glass.
 *
 * Use: call `installGlass()` once before showing the overlay, then return
 * `glass(row, background)` rows from its `render`. Without the patch the rows
 * reach the terminal with their marker and render opaque.
 *
 * Private API: see `overlayComposite` in neo-pi/src/patch/targets.ts. If pi-tui
 * renames it, `installGlass` patches nothing and glass rows render opaque.
 */

import { sliceByColumn, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { patch } from "../patch/patch.ts";
import { overlayComposite } from "../patch/targets.ts";

/**
 * Zero-width APC prefix that marks a row as glass, optionally followed by
 * `;<background SGR parameters>`, ended by ST. Terminals ignore unknown APC
 * strings, so a marker that reaches one unstripped draws nothing. The payload
 * holds no ESC and the terminator is not BEL: an ESC inside an APC aborts it,
 * which turned a trailing BEL into a bell on every row.
 */
const MARKER = /^\x1b_tui:glass(?:;([0-9;:]*))?\x1b\\/;

/** `line` marked as a glass row, on `background` (an SGR string) when given. */
export function glass(line: string, background?: string): string {
	const params = background ? /^\x1b\[([0-9;:]*)m$/.exec(background)?.[1] : undefined;
	return `\x1b_tui:glass${params ? `;${params}` : ""}\x1b\\${line}`;
}

const RESET = "\x1b[0m";
const FAINT = "\x1b[2m";
/** Bold, faint, italic, underline, blink, inverse, hidden and strikethrough off; colours untouched. */
const ATTRIBUTES_OFF = "\x1b[22;23;24;25;27;28;29m";
/** Full resets in overlay text, after which the base's colours go back on. */
const FULL_RESETS = /\x1b\[0?m/g;
/** Codes in base text that drop the faint attribute. */
const FAINT_RESETS = /\x1b\[(?:0|22)?m/g;

/** Patch pi-tui's overlay compositor so glass rows blend. Idempotent. */
export function installGlass(): void {
	patch(overlayComposite, {
		owner: "tui.glass",
		around(next, baseLine, overlayLine, startCol, overlayWidth, totalWidth) {
			const marker = MARKER.exec(overlayLine);
			const line = marker
				? blendGlass(baseLine, overlayLine.slice(marker[0].length), startCol, overlayWidth, marker[1] ? `\x1b[${marker[1]}m` : undefined)
				: overlayLine;
			return next(baseLine, line, startCol, overlayWidth, totalWidth);
		},
	});
}

/**
 * `overlay` laid over columns `startCol..startCol+width` of `base`, with the
 * base showing through the overlay's blank runs. Returns `width` columns.
 *
 * Every cell keeps the base's colours at its column, so a background (a
 * message box, a code block) runs under the panel unbroken: glass cells show
 * the base text faint, glyph cells draw the overlay's text on the base's colours.
 */
function blendGlass(base: string, overlay: string, startCol: number, width: number, background?: string): string {
	const padded = overlay + " ".repeat(Math.max(0, width - visibleWidth(overlay)));
	// Image rows (kitty graphics, iTerm2 inline, kitty Unicode placeholders) can't be cut into text.
	if (/\x1b_G|\x1b\]1337;|\u{10EEEE}/u.test(base)) return background ? background + padded + RESET : padded;

	const stateAt = (col: number) => background ?? sgrStateAt(base, startCol + col);
	// Zero-width markers (live glyph slots, cursor markers) at a slice's end column fall between
	// `sliceByColumn`'s ranges and would vanish; keep them here at their column.
	const markers = zeroWidthByColumn(padded);
	/** Overlay cells `from..to` on the cell colours, which go back on after any full reset in the overlay text. */
	const glyphs = (from: number, to: number) => {
		if (to <= from) return "";
		const state = stateAt(from) + ATTRIBUTES_OFF;
		const tail = markers.get(to) ?? "";
		return RESET + state + sliceByColumn(padded, from, to - from, true).replace(FULL_RESETS, (reset) => reset + state) + tail;
	};
	const blanks = (from: number, to: number) => (to > from ? RESET + stateAt(from) + " ".repeat(to - from) : "");
	/** Base cells `from..to`, faint: on their own colours, or as plain text on `background`. */
	const seen = (from: number, to: number) => {
		const slice = sliceByColumn(base, startCol + from, to - from, true);
		const pad = " ".repeat(Math.max(0, to - from - visibleWidth(slice)));
		if (background) return RESET + background + FAINT + stripTerminalSequences(slice) + pad;
		// The slice carries the base's own codes; only faint has to survive the resets among them.
		return RESET + FAINT + slice.replace(FAINT_RESETS, (reset) => reset + FAINT) + pad;
	};

	let out = "";
	let cursor = 0;
	for (const [start, end] of blankRuns(stripTerminalSequences(padded), width)) {
		out += glyphs(cursor, start);
		const from = start > 0 ? start + 1 : start;
		const to = end < width ? end - 1 : end;
		/** Cells `a..b` of this run: blank padding next to a glyph, the base seen through between. */
		const piece = (a: number, b: number) => {
			const [x, y] = [Math.max(a, from), Math.min(b, to)];
			return blanks(a, Math.min(b, from)) + (y > x ? seen(x, y) : "") + blanks(Math.max(a, to), b);
		};
		// A marker inside the run (a cursor on a blank cell) is emitted at its column. One at `start`
		// came with the glyphs before it, and one at `end` comes with the glyphs after it.
		let at = start;
		if (start === cursor) out += markers.get(start) ?? "";
		for (const col of [...markers.keys()].filter((c) => c > start && c < end).sort((a, b) => a - b)) {
			out += piece(at, col) + (markers.get(col) ?? "");
			at = col;
		}
		out += piece(at, end);
		if (end === width) out += markers.get(end) ?? "";
		cursor = end;
	}
	return out + glyphs(cursor, width) + RESET;
}

/** APC and OSC sequences in `line` (the zero-width ones pi-tui measures as such), by the visible column they sit at. */
const ZERO_WIDTH = /\x1b[_\]][^\x07\x1b]*(?:\x07|\x1b\\)/g;

function zeroWidthByColumn(line: string): Map<number, string> {
	const codes = new Map<number, string>();
	let col = 0;
	let last = 0;
	for (const match of line.matchAll(ZERO_WIDTH)) {
		const at = match.index ?? 0;
		col += visibleWidth(line.slice(last, at));
		codes.set(col, (codes.get(col) ?? "") + match[0]);
		last = at + match[0].length;
	}
	return codes;
}

/** The SGR codes in effect at column `col` of `line`: everything before its first visible character there. */
function sgrStateAt(line: string, col: number): string {
	const cell = sliceByColumn(line, col, 1);
	const prefix = /^(?:\x1b(?:\[[0-9;:?]*[A-Za-z]|\][^\x07\x1b]*(?:\x07|\x1b\\)|_[^\x07\x1b]*(?:\x07|\x1b\\)))*/.exec(cell)?.[0] ?? "";
	return (prefix.match(/\x1b\[[0-9;:]*m/g) ?? []).join("");
}

/** Column ranges `[start, end)` of runs of two or more spaces in `plain`, within `width`. */
function blankRuns(plain: string, width: number): Array<[number, number]> {
	const runs: Array<[number, number]> = [];
	let col = 0;
	let runStart = -1;
	const close = () => {
		if (runStart >= 0 && col - runStart >= 2) runs.push([runStart, col]);
		runStart = -1;
	};
	for (const ch of plain) {
		if (col >= width) break;
		if (ch === " ") {
			if (runStart < 0) runStart = col;
		} else close();
		col += visibleWidth(ch);
	}
	col = Math.min(col, width);
	close();
	return runs;
}

