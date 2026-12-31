/**
 * Draws an inline image with no more pixels than the cells it covers. pi sends a kitty terminal
 * the source image, which the terminal decodes and then shrinks into those cells: a large
 * screenshot costs that upload again each time the terminal has dropped it, and scrolling stalls.
 * Display only: the session and the model keep the source.
 *
 * The first frame draws pi's own image and queues a resize. The layer then invalidates the image,
 * and from there on lends it the small PNG for the length of pi's `render`. The image's own fields
 * are the source's again afterwards, so a new width or the switch going off needs nothing undone.
 *
 * It also keeps what pi drew while an image's columns stay the same. pi gives a new drawing a new
 * upload, and it draws a cell at a second width on every mouse event over it, so without this a
 * wheel scroll with the pointer on a screenshot sends the whole image at each step.
 *
 * Fullscreen and the kitty protocol only. A terminal that never reported its cell size keeps pi's
 * image: the default size is a guess, and resizing to it would blur the image.
 */

import { convertToPng, resizeImage } from "@earendil-works/pi-coding-agent";
import { getCapabilities, getCellDimensions, type TUI } from "@earendil-works/pi-tui";
import { sharedState } from "../core/global.ts";
import { record } from "../log/index.ts";
import { patch } from "../patch/patch.ts";
import { type ImageInternals, imageRender } from "../patch/targets.ts";
import { displaySettings } from "./settings.ts";

const OWNER = "neo-pi.display.image-downscale";
/** The column limit pi-tui's `Image` uses when its caller sets none. */
const DEFAULT_COLUMNS = 60;
/** Resized images kept for the components pi builds again from the same source. */
const KEPT = 64;

interface Small {
	data: string;
	widthPx: number;
	heightPx: number;
}

interface Entry {
	/** The columns and rows pi drew the source in: the small image has to take the same. */
	readonly cells: string;
	/** Undefined while the resize waits or runs, null when the source is the one to draw. */
	small?: Small | null;
	/** Components to draw again when the resize ends. */
	readonly waiting: Set<ImageInternals>;
}

interface State {
	/** pi's proxy over the live renderer, so it outlives a `/reload` and a TUI-mode switch. */
	tui?: TUI;
	/** By box and source data, least recently used first. */
	readonly entries: Map<string, Entry>;
	/** The end of the queue: pi's resize workers must not overlap. */
	tail: Promise<void>;
}

const STATE = Symbol.for("neo-pi.display.image-downscale");

function state(): State {
	return sharedState<State>(STATE, () => ({ entries: new Map(), tail: Promise.resolve() }));
}

/**
 * Downscale the images of this UI session. The returned function drops the resized images and
 * what is still queued; a `/reload` leaves them for the copy it loads.
 */
export function startImageDownscale(tui: TUI): () => void {
	state().tui = tui;
	return () => state().entries.clear();
}

/** Install the layer; false when pi-tui's `Image` no longer has the method. */
export function installImageDownscale(): boolean {
	const dispose = patch(imageRender, {
		owner: OWNER,
		around(next, width) {
			// A cached frame draws nothing, so there is nothing to lend.
			if (this.cachedLines && this.cachedWidth === width) return next(width);
			if (!active()) return next(width);
			if (this.cachedLines && this.cachedWidth !== undefined && cellsOf(this.cachedLines) && columnsOf(this, this.cachedWidth) === columnsOf(this, width)) {
				this.cachedWidth = width;
				return next(width);
			}
			const box = boxOf(this, width);
			if (!box) return next(width);
			const key = `${box.width}x${box.height}:${this.base64Data}`;
			const { entries } = state();
			const entry = entries.get(key);
			if (entry) {
				entries.delete(key);
				entries.set(key, entry);
				if (entry.small) {
					const lines = drawSmall(this, entry.small, () => next(width));
					if (cellsOf(lines) === entry.cells) return lines;
					// Rounding moved a row or a column: keep pi's image, so the transcript does not shift.
					entry.small = null;
					this.invalidate();
					return next(width);
				}
				if (entry.small === undefined) entry.waiting.add(this);
				return next(width);
			}
			const lines = next(width);
			// No sequence means pi drew its text fallback: the converter for a JPEG is not loaded yet.
			const cells = cellsOf(lines);
			if (cells) queue(key, { cells, waiting: new Set([this]) }, this.base64Data, this.mimeType, box);
			return lines;
		},
	});
	return dispose !== undefined;
}

/** Whether this is a renderer and a protocol the layer works on, with its switch on. */
function active(): boolean {
	// `!== false`: state a copy from before the switch left behind has no value for it.
	return displaySettings().imageDownscale !== false && state().tui?.mode === "fullscreen" && getCapabilities().images === "kitty";
}

/** The columns pi-tui's `Image.render` gives the image at `width`. */
function columnsOf(image: ImageInternals, width: number): number {
	return Math.max(1, Math.min(width - 2, image.options.maxWidthCells ?? DEFAULT_COLUMNS));
}

/** The pixels the image's cells hold, or undefined when the source is the one to draw. */
function boxOf(image: ImageInternals, width: number): { width: number; height: number } | undefined {
	const cell = getCellDimensions();
	if (cell.widthPx === 9 && cell.heightPx === 18) return undefined;
	const { base64Data, dimensions, options } = image;
	if (typeof base64Data !== "string" || !dimensions || !options) throw new Error("pi-tui's Image no longer holds its source");
	// pi-tui's own limits, from `Image.render`.
	const columns = columnsOf(image, width);
	const rows = options.maxHeightCells ?? Math.max(1, Math.ceil((columns * cell.widthPx) / cell.heightPx));
	const box = { width: Math.round(columns * cell.widthPx), height: Math.round(rows * cell.heightPx) };
	return dimensions.widthPx > box.width || dimensions.heightPx > box.height ? box : undefined;
}

/** `render` with the small PNG in place of the source. */
function drawSmall(image: ImageInternals, small: Small, render: () => string[]): string[] {
	const { base64Data, mimeType, dimensions, pngData } = image;
	image.base64Data = small.data;
	image.mimeType = "image/png";
	image.dimensions = { widthPx: small.widthPx, heightPx: small.heightPx };
	image.pngData = undefined;
	try {
		return render();
	} finally {
		Object.assign(image, { base64Data, mimeType, dimensions, pngData });
	}
}

/** `columns x rows` of the kitty image a render drew, or undefined when it drew none. */
function cellsOf(lines: string[]): string | undefined {
	const controls = /\x1b_G([^;]*);/.exec(lines[0] ?? "")?.[1];
	if (controls === undefined) return undefined;
	return `${/(?:^|,)c=(\d+)/.exec(controls)?.[1]}x${/(?:^|,)r=(\d+)/.exec(controls)?.[1]}`;
}

function queue(key: string, entry: Entry, data: string, mimeType: string, box: { width: number; height: number }): void {
	const shared = state();
	shared.entries.set(key, entry);
	for (const oldest of shared.entries.keys()) {
		if (shared.entries.size <= KEPT) break;
		shared.entries.delete(oldest);
	}
	shared.tail = shared.tail.then(async () => {
		// Dropped while it waited: the session ended, or newer images pushed it out.
		if (shared.entries.get(key) !== entry) return;
		try {
			entry.small = await shrink(data, mimeType, box);
		} catch (error) {
			entry.small = null;
			record("warning", "display", `an image was not resized: ${error instanceof Error ? error.message : String(error)}`, error);
		}
		if (entry.small) {
			for (const image of entry.waiting) image.invalidate();
			shared.tui?.requestRender();
		}
		entry.waiting.clear();
	});
}

/** The source fitted into `box` as a PNG, or null when pi cannot make a smaller one. */
async function shrink(data: string, mimeType: string, box: { width: number; height: number }): Promise<Small | null> {
	// Quality 100 keeps the PNG the smaller format for screenshots, so their text stays sharp.
	const resized = await resizeImage(Buffer.from(data, "base64"), mimeType, { maxWidth: box.width, maxHeight: box.height, jpegQuality: 100 });
	if (!resized?.wasResized) return null;
	// The kitty protocol takes PNG only.
	const png = resized.mimeType === "image/png" ? resized : await convertToPng(resized.data, resized.mimeType);
	return png && { data: png.data, widthPx: resized.width, heightPx: resized.height };
}
