/**
 * Which part of an image the viewer shows, and in which cells: the source rectangle and the cell
 * box of one kitty placement. Pure numbers; a zoom of 1 fits the whole image into the area.
 */

export interface Size {
	width: number;
	height: number;
}

/** A point of the image, in its own pixels. */
export interface Point {
	x: number;
	y: number;
}

/** What one placement draws: the source rectangle in image pixels, and its cells inside the area. */
export interface Placement {
	x: number;
	y: number;
	w: number;
	h: number;
	columns: number;
	rows: number;
	left: number;
	top: number;
}

export interface Frame {
	image: Size;
	/** The area the image may cover, in cells. */
	area: { columns: number; rows: number };
	/** The size of one cell, in pixels. */
	cell: Size;
}

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

/** Screen pixels per image pixel at zoom 1. */
export function fitScale({ image, area, cell }: Frame): number {
	return Math.min((area.columns * cell.width) / image.width, (area.rows * cell.height) / image.height);
}

/** At least eight times the fit, and far enough for one image pixel to reach 16 screen pixels. */
export function maxZoom(frame: Frame): number {
	return Math.max(8, 16 / fitScale(frame));
}

/** One axis: an image that fits shows whole, one that does not fills the area with a part of itself. */
function axis(length: number, cells: number, cell: number, scale: number, center: number): { start: number; size: number; cells: number; offset: number } {
	// The tolerance keeps the fitted axis whole when the division does not come out even.
	const cropped = length * scale > cells * cell + 0.5;
	const size = cropped ? clamp(Math.round((cells * cell) / scale), 1, length) : length;
	const used = cropped ? cells : clamp(Math.round((length * scale) / cell), 1, cells);
	return { start: clamp(Math.round(center - size / 2), 0, length - size), size, cells: used, offset: Math.floor((cells - used) / 2) };
}

/** The placement that shows `center` at `zoom`, moved inwards where it would leave the image. */
export function place(frame: Frame, zoom: number, center: Point): Placement {
	const scale = fitScale(frame) * zoom;
	const across = axis(frame.image.width, frame.area.columns, frame.cell.width, scale, center.x);
	const down = axis(frame.image.height, frame.area.rows, frame.cell.height, scale, center.y);
	return { x: across.start, y: down.start, w: across.size, h: down.size, columns: across.cells, rows: down.cells, left: across.offset, top: down.offset };
}

/** The middle of what a placement shows. A pan starts here, so it never has to undo a clamp first. */
export function centerOf(placement: Placement): Point {
	return { x: placement.x + placement.w / 2, y: placement.y + placement.h / 2 };
}

/** The center that keeps the image point under the cell `at` (in area cells) there across a zoom. */
export function zoomAround(frame: Frame, from: number, to: number, center: Point, at: Point): Point {
	const before = place(frame, from, center);
	const after = place(frame, to, center);
	const keep = (start: number, size: number, cells: number, offset: number, nextSize: number, nextCells: number, nextOffset: number, pointer: number): number => {
		const point = start + clamp((pointer + 0.5 - offset) / cells, 0, 1) * size;
		return point - clamp((pointer + 0.5 - nextOffset) / nextCells, 0, 1) * nextSize + nextSize / 2;
	};
	return {
		x: keep(before.x, before.w, before.columns, before.left, after.w, after.columns, after.left, at.x),
		y: keep(before.y, before.h, before.rows, before.top, after.h, after.rows, after.top, at.y),
	};
}
