/**
 * Sizes, as `openWin` and a layout take them: cells, or a percentage of the parent along its axis,
 * such as `"36%"`. A percentage is resolved to cells from the painted frame, since pi's layout
 * engine takes cell counts only: before a frame has measured the parent there is nothing to take a
 * share of, and the child shares what is left evenly instead.
 */

import type { Size } from "./types.ts";

const PERCENTAGE = /^(\d+(?:\.\d+)?)%$/;

/** Throw unless `size` is a positive cell count or a percentage of at most 100. */
export function requireSize(size: Size, where = "a size"): void {
	if (typeof size === "number" && Number.isInteger(size) && size > 0) return;
	if (typeof size === "string" && PERCENTAGE.test(size)) {
		const share = Number.parseFloat(size);
		if (share > 0 && share <= 100) return;
	}
	throw new Error(
		`neo-pi windows: ${where} is a positive number of cells or a percentage like "36%", got ${JSON.stringify(size)}`,
	);
}

/**
 * `size` in cells: itself, or the share of `extent` it names. Undefined when the size is a
 * percentage and no frame has measured `extent` yet.
 */
export function sizeIn(size: Size, extent: number | undefined): number | undefined {
	if (typeof size === "number") return Math.max(1, Math.floor(size));
	const share = Number.parseFloat(size) / 100;
	return extent === undefined ? undefined : Math.max(1, Math.floor(extent * share));
}

/** The cells one of `count` children gets from `total`, never less than one. */
export function perChild(total: number, count: number): number {
	return Math.max(1, Math.floor(total / count));
}
