/**
 * Shared ANSI/RGB colour math for the framed input editor.
 *
 * Every helper parses an existing ANSI foreground escape, works in RGB, then
 * re-emits in the *same* terminal mode it found (truecolor or 256-colour), so
 * animations are never silently a no-op on a 256-colour terminal and never
 * emit truecolor escapes to a palette terminal.
 *
 * No colour is defined here: every value is derived from an escape the caller
 * read off the active theme.
 */

/** xterm 6×6×6 colour-cube ramp levels. */
const CUBE_LEVELS = [0, 95, 135, 175, 215, 255];

/** The 16 xterm system colours, approximated in RGB. */
const SYSTEM_RGB: Array<[number, number, number]> = [
	[0, 0, 0],
	[128, 0, 0],
	[0, 128, 0],
	[128, 128, 0],
	[0, 0, 128],
	[128, 0, 128],
	[0, 128, 128],
	[192, 192, 192],
	[128, 128, 128],
	[255, 0, 0],
	[0, 255, 0],
	[255, 255, 0],
	[0, 0, 255],
	[255, 0, 255],
	[0, 255, 255],
	[255, 255, 255],
];

export type ColorMode = "truecolor" | "256";
export type Rgb = [number, number, number];

/** Reset foreground only (keeps background/bold intact). */
export const FG_RESET = "\x1b[39m";

/** Build a truecolor foreground escape. */
export function fgTruecolor(r: number, g: number, b: number): string {
	return `\x1b[38;2;${r};${g};${b}m`;
}

function palette256ToRgb(index: number): Rgb {
	if (index < 16) return SYSTEM_RGB[index];
	if (index >= 232) {
		const level = 8 + (index - 232) * 10;
		return [level, level, level];
	}
	const cube = index - 16;
	return [
		CUBE_LEVELS[Math.floor(cube / 36) % 6],
		CUBE_LEVELS[Math.floor(cube / 6) % 6],
		CUBE_LEVELS[cube % 6],
	];
}

function nearestCubeLevel(value: number): number {
	let best = 0;
	let bestDistance = Number.POSITIVE_INFINITY;
	for (let i = 0; i < CUBE_LEVELS.length; i++) {
		const distance = Math.abs(CUBE_LEVELS[i] - value);
		if (distance < bestDistance) {
			bestDistance = distance;
			best = i;
		}
	}
	return best;
}

function rgbToPalette256(r: number, g: number, b: number): number {
	const spread = Math.max(r, g, b) - Math.min(r, g, b);
	if (spread < 10) {
		const gray = Math.round(((r + g + b) / 3 - 8) / 10);
		return 232 + Math.max(0, Math.min(23, gray));
	}
	return 16 + 36 * nearestCubeLevel(r) + 6 * nearestCubeLevel(g) + nearestCubeLevel(b);
}

/** Parse a foreground escape into RGB plus the mode it was written in. */
export function parseFg(ansi: string): { rgb: Rgb; mode: ColorMode } | undefined {
	const truecolor = ansi.match(/\x1b\[38;2;(\d+);(\d+);(\d+)m/);
	if (truecolor) {
		return { rgb: [Number(truecolor[1]), Number(truecolor[2]), Number(truecolor[3])], mode: "truecolor" };
	}
	const palette = ansi.match(/\x1b\[38;5;(\d+)m/);
	if (palette) return { rgb: palette256ToRgb(Number(palette[1])), mode: "256" };
	return undefined;
}

/** Re-emit an RGB triple in the given mode. */
export function emitFg(rgb: Rgb, mode: ColorMode): string {
	const [r, g, b] = rgb.map((c) => Math.max(0, Math.min(255, Math.round(c)))) as Rgb;
	return mode === "truecolor" ? fgTruecolor(r, g, b) : `\x1b[38;5;${rgbToPalette256(r, g, b)}m`;
}

/**
 * Interpolate `baseAnsi` toward `targetAnsi` by `t` (0 = base, 1 = target) and
 * paint `text`. Both endpoints come from the active theme, so highlights stay on
 * the palette instead of washing out to pure white. The emitted escape keeps the
 * mode `baseAnsi` was written in.
 */
export function towardColor(baseAnsi: string, targetAnsi: string, t: number, text: string): string {
	const base = parseFg(baseAnsi);
	if (!base) return `${baseAnsi}${text}${FG_RESET}`;
	const target = parseFg(targetAnsi)?.rgb ?? [255, 255, 255];
	const k = Math.max(0, Math.min(1, t));
	const mixed = base.rgb.map((channel, i) => channel + (target[i] - channel) * k) as Rgb;
	return `${emitFg(mixed, base.mode)}${text}${FG_RESET}`;
}

/**
 * Paint each significant character of `text` with the next colour of `palette`.
 *
 * `palette` holds ANSI foreground escapes, normally pulled from theme roles, so
 * the cycle follows whatever theme is active rather than a baked-in ramp.
 */
export function cyclePalette(text: string, palette: readonly string[]): string {
	if (palette.length === 0) return text;
	let step = 0;
	let out = "";
	for (const ch of text) {
		if (ch === " " || ch === ":") {
			out += ch;
			continue;
		}
		out += `${palette[step % palette.length]}${ch}${FG_RESET}`;
		step++;
	}
	return out;
}
