/**
 * An inline image larger than its cells goes to a kitty terminal at their size: pi's own image
 * first, then the small PNG under the same id, with the component's source left as it was.
 *
 * Run: npm run test:neo-pi
 */
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { crc32, deflateSync } from "node:zlib";

import { createReporter, jiti, TUI_ENTRY } from "./harness.mjs";

const piTui = await import(TUI_ENTRY);
const load = (path) => jiti.import(new URL(`../src/${path}`, import.meta.url).pathname);
const downscale = await load("display/image-downscale.ts");
const settings = await load("display/settings.ts");
const { check, finish } = createReporter();

/** A truecolour PNG: flat, or noise, which pi's resize returns as a JPEG. */
function png(width, height, { noise = false, shade = 0 } = {}) {
	const chunk = (type, data) => {
		const body = Buffer.concat([Buffer.from(type), data]);
		const out = Buffer.alloc(body.length + 8);
		out.writeUInt32BE(data.length, 0);
		body.copy(out, 4);
		out.writeUInt32BE(crc32(body), body.length + 4);
		return out;
	};
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header.set([8, 2], 8);
	const pixels = Buffer.alloc((width * 3 + 1) * height, shade);
	for (let y = 0, seed = 1; y < height; y++) {
		pixels[y * (width * 3 + 1)] = 0;
		if (!noise) continue;
		for (let x = 0; x < width * 3; x++) pixels[y * (width * 3 + 1) + 1 + x] = seed = (seed * 75) % 65537;
	}
	return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))]).toString("base64");
}

piTui.setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
downscale.installImageDownscale();

/** One image alone in a fullscreen renderer over a terminal that records what it is sent. */
function show(data, { cell = { widthPx: 10, heightPx: 20 }, mode } = {}) {
	piTui.setCellDimensions(cell);
	let out = "";
	const terminal = { columns: 80, rows: 40, write: (text) => (out += text), start() {}, stop() {}, hideCursor() {}, showCursor() {} };
	const tui = new piTui.TuiAltScreen(terminal, false);
	tui.altScreenActive = true;
	tui.imageProtocol = "kitty";
	const image = new piTui.Image(data, "image/png", { fallbackColor: (text) => text }, { maxWidthCells: 20 });
	const doc = new piTui.Container();
	doc.addChild(image);
	tui.setLayoutRoot(new piTui.ScrollView(doc, { primary: true }));
	const stop = downscale.startImageDownscale(mode ? { mode, requestRender() {} } : tui);
	/**
	 * Draw, and return the last image upload since the call before: its keys and the pixels of the
	 * PNG it carries. A render the layer asked for may have sent it already.
	 */
	const frame = () => {
		tui.requestRender();
		tui.doRender();
		const chunks = [...out.matchAll(/\x1b_G([^;\x1b]*);([^\x1b]*)\x1b\\/g)];
		out = "";
		const first = chunks.findLastIndex((chunk) => chunk[1].startsWith("a=T"));
		if (first === -1) return undefined;
		const keys = Object.fromEntries(chunks[first][1].split(",").map((pair) => pair.split("=")));
		const bytes = Buffer.from(chunks.slice(first).map((chunk) => chunk[2]).join(""), "base64");
		return { id: keys.i, cells: `${keys.c}x${keys.r}`, width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
	};
	return { image, tui, frame, stop };
}

/** Frames until one uploads again, or undefined when the resize sends nothing. */
async function redrawn(view, wait = 8000) {
	for (const until = Date.now() + wait; Date.now() < until; await sleep(50)) {
		const upload = view.frame();
		if (upload) return upload;
	}
	return undefined;
}

/** Long enough for a resize of these images to have run, when one was queued. */
const QUIET = 800;

const large = png(1000, 500);
const first = show(large);
const before = first.frame();
const after = await redrawn(first);

check("pi's own image draws first, then the size of its cells under the same id and in the same cells", () => {
	assert.equal(before.width, 1000, "the source is drawn while the resize runs");
	assert.equal(after?.width, 200, "20 columns of 10 pixels");
	assert.equal(after.height, 100);
	assert.equal(after.id, before.id);
	assert.equal(after.cells, before.cells);
});

check("the component keeps its source", () => {
	assert.equal(first.image.base64Data, large);
	assert.deepEqual(first.image.dimensions, { widthPx: 1000, heightPx: 500 });
});

check("another component of the same source draws small at once", () => {
	assert.equal(show(large).frame().width, 200);
});

check("switched off, pi's image is drawn", () => {
	settings.setDisplaySettings({ fallbackTitle: true, thinkingLabel: true, imageDownscale: false });
	first.image.invalidate();
	assert.equal(first.frame().width, 1000);
	settings.setDisplaySettings({ fallbackTitle: true, thinkingLabel: true, imageDownscale: true });
});

const noisy = show(png(1000, 500, { noise: true }));
noisy.frame();
const converted = await redrawn(noisy);
check("a resize pi returns as a JPEG goes out as a PNG", () => {
	assert.equal(converted?.width, 200);
});

for (const [name, data, options] of [
	["regular mode keeps pi's image", png(1000, 500, { shade: 1 }), { mode: "regular" }],
	["a terminal that never reported its cell size keeps pi's image", png(1000, 500, { shade: 2 }), { cell: { widthPx: 9, heightPx: 18 } }],
	["an image no larger than its cells is left alone", png(100, 50), {}],
]) {
	const view = show(data, options);
	const source = view.frame();
	const resized = await redrawn(view, QUIET);
	check(name, () => {
		assert.equal(source?.width, Buffer.from(data, "base64").readUInt32BE(16));
		assert.equal(resized, undefined, "nothing is sent again");
	});
}

const flapping = show(large);
flapping.frame();
check("a second width with the same columns sends nothing again", () => {
	const lines = flapping.image.render(80);
	assert.equal(flapping.image.render(79), lines, "the same drawing");
	assert.equal(flapping.frame(), undefined);
	assert.notEqual(flapping.image.render(15), lines, "fewer columns draw again");
});

first.stop();
check("the session's end drops the resized images", () => {
	assert.equal(show(large).frame().width, 1000);
});

finish("neo-pi image downscale");
