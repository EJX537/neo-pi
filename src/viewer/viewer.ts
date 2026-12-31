/**
 * The image viewer: one image of the session branch over the whole screen, with zoom and pan.
 *
 * Each image is uploaded to the terminal once, as its source PNG. A zoom or a pan only rewrites the
 * source rectangle and cell box in the image's line, which pi turns into a placement (`a=p`) as
 * long as the upload's registered generation stays. So `renderImage`, which registers a new one,
 * runs once per image, never per step. Closing deletes the uploads.
 */

import { convertToPng, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { allocateImageId, deleteKittyImage, getCapabilities, getCellDimensions, getPngDimensions, renderImage, truncateToWidth, type TuiAltScreen } from "@earendil-works/pi-tui";
import { sharedState } from "../core/global.ts";
import type { Command } from "../core/index.ts";
import { getModes, type PiHost } from "../host/surfaces.ts";
import { record } from "../log/index.ts";
import type { AltScreenInternals } from "../patch/targets.ts";
import { bufDelete, bufRedraw, createBuf, listBufs } from "../windows/buffers.ts";
import { on } from "../windows/events.ts";
import { openLayout } from "../windows/layout.ts";
import { listWins } from "../windows/windows.ts";
import type { BufMouseEvent, Layout, LineBuf } from "../windows/types.ts";
import { centerOf, fitScale, type Frame, maxZoom, place, type Point, zoomAround } from "./geometry.ts";
import { firstImageOf, type SessionImage, sessionImages } from "./images.ts";

/** The neo-pi context the viewer's keys belong to. */
export const IMAGE_CONTEXT = "images.viewer";

/** Zoom per key press or wheel notch. */
const STEP = 1.25;
/** A pan key moves this share of what is visible. */
const PAN = 1 / 8;

const PREVIOUS = "‹ (p)rev";
const NEXT = "(n)ext ›";
/** The footer's columns of the two controls. */
const PREVIOUS_AT = 1;
const NEXT_AT = PREVIOUS_AT + PREVIOUS.length + 3;

/** An image the terminal can be sent: the controls of its transmission, and what follows them. */
interface Upload {
	id: number;
	controls: string[];
	tail: string;
	width: number;
	height: number;
}

interface View {
	readonly buf: LineBuf;
	layout: Layout;
	readonly tui: TuiAltScreen;
	images: SessionImage[];
	index: number;
	zoom: number;
	center: Point;
	/** By index into `images`: null while it converts, "failed" when it cannot become a PNG. */
	readonly uploads: Map<number, Upload | "failed" | null>;
	/** The area of the last frame drawn, which keys and the mouse act on. */
	area: { columns: number; rows: number };
	drag?: { x: number; y: number; center: Point };
	/** The last image line, so an unchanged view returns the same string. */
	line?: { key: string; text: string };
	/** Where the cursor was, to return there. */
	from?: { context: string; mode: string };
	unwatch: () => void;
}

interface State {
	ctx?: ExtensionContext;
	view?: View;
}

const STATE = Symbol.for("neo-pi.viewer.v1");

export function viewerState(): State {
	return sharedState<State>(STATE, () => ({}));
}

/** Let the viewer read this UI session's images. The returned function closes it and lets go. */
export function startImageViewer(ctx: ExtensionContext): () => void {
	viewerState().ctx = ctx;
	return () => {
		closeViewer();
		viewerState().ctx = undefined;
	};
}

/** Show image `index` of `images` over the whole screen. */
export function openViewer(tui: TuiAltScreen, images: SessionImage[], index: number): void {
	closeViewer();
	const shared = viewerState();
	const position = getModes()?.current();
	const buf = createBuf({ context: IMAGE_CONTEXT, render: (width, height) => draw(width, height), mouse: (event) => mouse(event) });
	let layout: Layout;
	try {
		layout = openLayout({ buf }, { cover: "screen" });
	} catch (error) {
		bufDelete(buf);
		throw error;
	}
	const view: View = {
		buf,
		layout,
		tui,
		images,
		index,
		zoom: 1,
		center: { x: 0, y: 0 },
		uploads: new Map(),
		area: { columns: tui.terminal.columns, rows: Math.max(1, tui.terminal.rows - 2) },
		from: position && { context: position.context, mode: position.mode },
		unwatch: () => {},
	};
	shared.view = view;
	// Another layout that covers the screen, or a closed window, takes the pane without asking.
	const gone = () => {
		if (shared.view === view && !listWins().some((win) => win.buf === buf)) discard(view);
	};
	const off = [on("BufEnter", gone), on("WinClosed", gone)];
	view.unwatch = () => {
		for (const dispose of off) dispose();
	};
	show(view, index);
}

/** Open the viewer on the first image `cell` draws; false when it draws none or cannot be shown. */
export function openViewerOnCell(tui: TuiAltScreen, cell: object): boolean {
	const { ctx } = viewerState();
	if (!ctx || getCapabilities().images !== "kitty") return false;
	const found = firstImageOf(cell, ctx);
	if (!found) return false;
	openViewer(tui, found.images, found.index);
	return true;
}

/** Close the viewer, put the log back and return the cursor to where it was. */
export function closeViewer(): void {
	const view = viewerState().view;
	if (!view) return;
	view.unwatch();
	try {
		view.layout.close();
	} catch (error) {
		record("warning", "viewer", "the image viewer's layout did not close", error);
	}
	discard(view);
	const modes = getModes();
	if (view.from && modes) {
		try {
			modes.focus(view.from.context, view.from.mode);
		} catch {
			// The context or the mode went with a reload: the log's own stands.
		}
	}
}

/** Drop the viewer's buffer and delete what it uploaded. */
function discard(view: View): void {
	view.unwatch();
	viewerState().view = undefined;
	const uploaded = (view.tui as unknown as AltScreenInternals).uploadedKittyImages;
	for (const upload of view.uploads.values()) {
		if (!upload || upload === "failed") continue;
		view.tui.terminal.write(deleteKittyImage(upload.id));
		uploaded.delete(upload.id);
	}
	view.uploads.clear();
	if (listBufs().includes(view.buf)) bufDelete(view.buf);
}

/** Show image `index`, fitted. */
function show(view: View, index: number): void {
	view.index = Math.min(view.images.length - 1, Math.max(0, index));
	view.zoom = 1;
	view.center = { x: 0, y: 0 };
	view.drag = undefined;
	prepare(view, view.index);
	recenter(view);
	bufRedraw(view.buf);
}

/** Look at the middle of the image, once its size is known. */
function recenter(view: View): void {
	const image = current(view);
	if (image) view.center = { x: image.width / 2, y: image.height / 2 };
}

function navigate(view: View, by: number): void {
	const ctx = viewerState().ctx;
	// Read again: the agent may have added images since the viewer opened. They come after these.
	if (ctx) view.images = sessionImages(ctx);
	const next = Math.min(view.images.length - 1, Math.max(0, view.index + by));
	if (next !== view.index) show(view, next);
}

/** Make image `index` ready to send, converting it to PNG first when it is none. */
function prepare(view: View, index: number): void {
	if (view.uploads.has(index)) return;
	const image = view.images[index];
	if (!image) return;
	if (image.mimeType === "image/png") {
		view.uploads.set(index, upload(image.data) ?? "failed");
		return;
	}
	view.uploads.set(index, null);
	const settle = (data: string | undefined) => {
		if (viewerState().view !== view) return;
		view.uploads.set(index, (data && upload(data)) || "failed");
		if (view.index === index) recenter(view);
		bufRedraw(view.buf);
	};
	convertToPng(image.data, image.mimeType).then(
		(png) => settle(png?.data),
		(error) => {
			record("warning", "viewer", "an image did not convert to PNG", error);
			settle(undefined);
		},
	);
}

/** The one registration and transmission of an image. */
function upload(data: string): Upload | undefined {
	const size = getPngDimensions(data);
	if (!size || getCapabilities().images !== "kitty") return undefined;
	const id = allocateImageId();
	// One registered row: pi crops an image line by the registered rows, which would overwrite the
	// source rectangle of a zoomed one. The line's own `r` says how many rows it covers.
	const sequence = renderImage(data, size, { maxWidthCells: 1, maxHeightCells: 1, imageId: id, moveCursor: false })?.sequence;
	const match = sequence && /^\x1b_G([^;]*);/.exec(sequence);
	if (!match) return undefined;
	return {
		id,
		controls: match[1].split(",").filter((control) => !/^[cr]=/.test(control)),
		tail: sequence.slice(match[0].length - 1),
		width: size.widthPx,
		height: size.heightPx,
	};
}

function current(view: View): Upload | undefined {
	const upload = view.uploads.get(view.index);
	return upload && upload !== "failed" ? upload : undefined;
}

function frameOf(view: View, image: Upload): Frame {
	const cell = getCellDimensions();
	return { image: { width: image.width, height: image.height }, area: view.area, cell: { width: cell.widthPx, height: cell.heightPx } };
}

function draw(width: number, height: number): string[] {
	const view = viewerState().view;
	if (!view) return [];
	const theme = viewerState().ctx?.ui.theme;
	const dim = (text: string) => (theme ? theme.fg("dim", text) : text);
	const rows = Math.max(0, height - 2);
	view.area = { columns: width, rows: Math.max(1, rows) };
	const image = current(view);
	const position = `${view.index + 1}/${view.images.length}`;
	let header = position;
	const body = Array.from({ length: rows }, () => "");
	if (image && rows > 0) {
		const frame = frameOf(view, image);
		const at = place(frame, view.zoom, view.center);
		view.center = centerOf(at);
		const percent = `${Math.round(fitScale(frame) * view.zoom * 100)}%`;
		header = `${position}  ${image.width}×${image.height} px  ${view.zoom === 1 ? `fit (${percent})` : percent}`;
		const controls = [...image.controls, `c=${at.columns}`, `r=${at.rows}`, `x=${at.x}`, `y=${at.y}`, `w=${at.w}`, `h=${at.h}`].join(",");
		const key = `${at.left}:${controls}`;
		if (view.line?.key !== key) view.line = { key, text: `${" ".repeat(at.left)}\x1b_G${controls}${image.tail}` };
		body[at.top] = view.line.text;
	} else if (rows > 0) {
		body[0] = dim(view.uploads.get(view.index) === "failed" ? " This image cannot be shown." : " Loading…");
	}
	const paint = (text: string, live: boolean) => (live ? (theme ? theme.fg("accent", text) : text) : dim(text));
	const footer = [
		" ".repeat(PREVIOUS_AT),
		paint(PREVIOUS, view.index > 0),
		" ".repeat(NEXT_AT - PREVIOUS_AT - PREVIOUS.length),
		paint(NEXT, view.index < view.images.length - 1),
		dim("   hjkl pan · +/- zoom · 0 fit · q close"),
	].join("");
	const lines = [truncateToWidth(` ${header}`, width, ""), ...body];
	if (height > 1) lines.push(truncateToWidth(footer, width, ""));
	return lines;
}

/** Zoom by `factor`, keeping the image under `at` (area cells) in place; the middle without one. */
function zoomBy(view: View, factor: number, at?: Point): void {
	const image = current(view);
	if (!image) return;
	const frame = frameOf(view, image);
	const zoom = Math.min(maxZoom(frame), Math.max(1, view.zoom * factor));
	// Repeated steps must land on the fit again, not a rounding error beside it.
	const next = Math.abs(zoom - 1) < 1e-6 ? 1 : zoom;
	if (next === view.zoom) return;
	if (at) view.center = zoomAround(frame, view.zoom, next, view.center, at);
	view.zoom = next;
	view.center = centerOf(place(frame, view.zoom, view.center));
	bufRedraw(view.buf);
}

/** Move the view by `x` and `y` steps of what is visible. */
function pan(view: View, x: number, y: number): void {
	const image = current(view);
	if (!image) return;
	const frame = frameOf(view, image);
	const at = place(frame, view.zoom, view.center);
	const center = centerOf(at);
	const step = (size: number) => Math.max(1, Math.round(size * PAN));
	view.center = centerOf(place(frame, view.zoom, { x: center.x + x * step(at.w), y: center.y + y * step(at.h) }));
	bufRedraw(view.buf);
}

function mouse(event: BufMouseEvent): boolean {
	const view = viewerState().view;
	if (!view) return false;
	// The header is row 0 and the footer the last row.
	const inImage = event.y >= 1 && event.y < event.height - 1;
	const at = { x: event.x, y: event.y - 1 };
	if (event.type === "wheel") {
		const delta = event.wheelDelta ?? 0;
		if (inImage && delta !== 0) zoomBy(view, delta < 0 ? STEP : 1 / STEP, at);
		return true;
	}
	if (event.type === "move" || event.button !== "left") return false;
	if (event.type === "press") {
		view.drag = inImage ? { ...at, center: view.center } : undefined;
		return true;
	}
	const image = current(view);
	if (event.type === "drag" && view.drag && image) {
		// From the press, so rounding does not add up over the steps of one drag.
		const frame = frameOf(view, image);
		const shown = place(frame, view.zoom, view.drag.center);
		const center = {
			x: view.drag.center.x - ((at.x - view.drag.x) * shown.w) / shown.columns,
			y: view.drag.center.y - ((at.y - view.drag.y) * shown.h) / shown.rows,
		};
		view.center = centerOf(place(frame, view.zoom, center));
		bufRedraw(view.buf);
	}
	if (event.type === "release") view.drag = undefined;
	if (event.type === "click" && event.y === event.height - 1) {
		if (event.x >= PREVIOUS_AT && event.x < PREVIOUS_AT + PREVIOUS.length) navigate(view, -1);
		else if (event.x >= NEXT_AT && event.x < NEXT_AT + NEXT.length) navigate(view, 1);
	}
	return true;
}

/** A command on the open viewer; it declines while none is open. */
function onView(description: string, run: (view: View, count: number) => void): Command<PiHost> {
	return {
		description,
		run: (_host, count = 1) => {
			const view = viewerState().view;
			if (!view) return false;
			run(view, count);
		},
	};
}

export const viewerCommands: Record<string, Command<PiHost>> = {
	"images.left": onView("Pan left", (view, count) => pan(view, -count, 0)),
	"images.down": onView("Pan down", (view, count) => pan(view, 0, count)),
	"images.up": onView("Pan up", (view, count) => pan(view, 0, -count)),
	"images.right": onView("Pan right", (view, count) => pan(view, count, 0)),
	"images.zoomIn": onView("Zoom in", (view, count) => zoomBy(view, STEP ** count)),
	"images.zoomOut": onView("Zoom out", (view, count) => zoomBy(view, STEP ** -count)),
	"images.fit": onView("Fit image", (view) => show(view, view.index)),
	"images.next": onView("Next image", (view, count) => navigate(view, count)),
	"images.previous": onView("Previous image", (view, count) => navigate(view, -count)),
	"images.close": onView("Close image viewer", () => closeViewer()),
};

export const viewerKeys: Record<string, string> = {
	h: "images.left",
	left: "images.left",
	j: "images.down",
	down: "images.down",
	k: "images.up",
	up: "images.up",
	l: "images.right",
	right: "images.right",
	"+": "images.zoomIn",
	"=": "images.zoomIn",
	"-": "images.zoomOut",
	"0": "images.fit",
	n: "images.next",
	p: "images.previous",
	q: "images.close",
	escape: "images.close",
};
