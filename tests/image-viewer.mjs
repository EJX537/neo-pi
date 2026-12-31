/**
 * A click on an inline image opens the viewer on it: zoom and pan only rewrite the source rectangle
 * of the one upload, and closing deletes the uploads and puts the log back.
 *
 * Run: node scripts/test.mjs image-viewer
 */
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { crc32, deflateSync } from "node:zlib";

import { createReporter } from "./harness.mjs";
import { agent, api, chat, ctx, frame, modes, piTui, plain, press, terminal, tui } from "./support/windows.mjs";

const { check, finish } = createReporter();

/** A truecolour PNG: flat, or noise. */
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
		if (noise) for (let x = 0; x < width * 3; x++) pixels[y * (width * 3 + 1) + 1 + x] = seed = (seed * 75) % 65537;
	}
	return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))]).toString("base64");
}

piTui.setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
piTui.setCellDimensions({ widthPx: 10, heightPx: 20 });
tui.imageProtocol = "kitty";
terminal.columns = 80;
terminal.rows = 30;

const jpeg = await agent.resizeImage(Buffer.from(png(900, 600, { noise: true }), "base64"), "image/png", { maxWidth: 800, maxHeight: 800 });
assert.equal(jpeg.mimeType, "image/jpeg", "the fixture is a JPEG");

const image = (data, mimeType = "image/png") => ({ type: "image", data, mimeType });
const pasted = png(100, 60, { shade: 1 });
const wide = png(1000, 500, { shade: 2 });
const results = [
	["call-a", image(wide)],
	["call-b", image(jpeg.data, jpeg.mimeType)],
	// The same bytes as the first result: only the tool call tells them apart.
	["call-c", image(wide)],
];
const messages = [
	{ role: "user", content: [{ type: "text", text: "look" }, image(pasted)] },
	...results.map(([toolCallId, block]) => ({ role: "toolResult", toolCallId, content: [block] })),
];
ctx.sessionManager = { getBranch: () => messages.map((message) => ({ type: "message", message })) };

const tools = results.map(([toolCallId, block]) => {
	const tool = new agent.ToolExecutionComponent("shot", toolCallId, {}, { imageWidthCells: 20 }, undefined, tui, process.cwd());
	tool.updateResult({ content: [block], isError: false }, false);
	chat.addChild(tool);
	return tool;
});

/** Everything written to the terminal since the last call, after a frame. */
function sent() {
	frame();
	const out = terminal.out.join("");
	terminal.out.length = 0;
	return out;
}
/** The graphics commands in `out`, each with its control keys. */
const commands = (out) => [...out.matchAll(/\x1b_G([^;\x1b]*)(?:;[^\x1b]*)?\x1b\\/g)].map((match) => Object.fromEntries(match[1].split(",").map((pair) => pair.split("="))));
const uploads = (out) => commands(out).filter((keys) => keys.a === "T");
/** The source rectangles and cell boxes drawn in `out`. */
const placements = (out) =>
	commands(out)
		.filter((keys) => (keys.a === "T" || keys.a === "p") && keys.w !== undefined)
		.map((keys) => Object.fromEntries(["i", "x", "y", "w", "h", "c", "r"].map((key) => [key, Number(keys[key])])));
const inside = (rect, width, height) => rect.x >= 0 && rect.y >= 0 && rect.w >= 1 && rect.h >= 1 && rect.x + rect.w <= width && rect.y + rect.h <= height;

const header = () => plain(frame()[0]).trim();
const viewerOpen = () => api.listWins().some((win) => win.buf.context === "images.viewer");
const sgr = (button, x, y, release = false) => {
	tui.handleViewportInput(`\x1b[<${button};${x + 1};${y + 1}${release ? "m" : "M"}`);
};
const click = (x, y) => {
	sgr(0, x, y);
	sgr(0, x, y, true);
	frame();
};
const drag = (from, to) => {
	sgr(0, ...from);
	sgr(32, ...to);
	sgr(0, ...to, true);
	frame();
};
/** A cell of the inline image `tool` drew. */
function spotOf(tool) {
	const screen = frame();
	const id = tool.imageComponents[0].getImageId();
	for (let row = 0; row < screen.length; row++) {
		const at = screen[row].indexOf("\x1b_G");
		if (at >= 0 && new RegExp(`[,G]i=${id}[,;]`).test(screen[row])) return [piTui.visibleWidth(screen[row].slice(0, at)) + 2, row + 1];
	}
	throw new Error(`image ${id} is not on screen`);
}

// The log changed, so the next frame renders it again.
tui.requestRender();
const spotA = spotOf(tools[0]);

drag(spotA, [spotA[0] + 4, spotA[1] + 1]);
check("a click that drags selects, and opens nothing", () => {
	assert.equal(viewerOpen(), false);
	assert.equal(tui.hasActiveSelection(), true);
});
tui.resetTextSelection();

click(1, 0);
check("a click beside the images opens nothing", () => assert.equal(viewerOpen(), false));

modes.focus("input", "insert");
sent();
click(...spotA);
const opened = sent();
const first = placements(opened).at(-1);
check("a click opens the viewer on the clicked image, though a later one has the same bytes", () => {
	assert.equal(viewerOpen(), true);
	assert.match(header(), /^2\/4 +1000×500 px +fit \(80%\)/);
	assert.equal(modes.current().context, "images.viewer");
});
check("the source is uploaded once, whole and fitted", () => {
	assert.equal(uploads(opened).length, 1);
	assert.deepEqual([first.x, first.y, first.w, first.h, first.c, first.r], [0, 0, 1000, 500, 80, 20]);
});

/** Send keys or mouse input, and check what one step sends. */
function step(act) {
	act();
	const out = sent();
	assert.equal(uploads(out).length, 0, "nothing is uploaded again");
	for (const rect of placements(out)) assert.ok(inside(rect, 1000, 500), `outside the image: ${JSON.stringify(rect)}`);
	return placements(out).at(-1);
}

check("zoom and pan place the upload again, inside the image", () => {
	const zoomed = step(() => press("+"));
	assert.ok(zoomed.w < 1000 && zoomed.h <= 500);
	assert.equal(zoomed.i, first.i);
	const right = step(() => press("l"));
	assert.ok(right.x > zoomed.x);
	assert.ok(step(() => press("h")).x < right.x);
	for (let i = 0; i < 12; i++) step(() => press("+"));
	for (const key of ["l", "j"]) for (let i = 0; i < 60; i++) step(() => press(key));
	const corner = step(() => press("-"));
	assert.ok(corner.x + corner.w <= 1000 && corner.y + corner.h <= 500);
	const back = step(() => press("h"));
	assert.ok(back.x < corner.x, "a pan after a clamp moves at once");
	for (const key of ["h", "k"]) for (let i = 0; i < 80; i++) step(() => press(key));
	const fitted = step(() => press("0"));
	assert.deepEqual([fitted.x, fitted.y, fitted.w, fitted.h], [0, 0, 1000, 500]);
});

check("the wheel zooms around the pointer, and a drag pans", () => {
	// Cell (60, 8) of the screen: its image point before and after.
	const under = (rect) => {
		const left = Math.floor((80 - rect.c) / 2);
		const top = 1 + Math.floor((28 - rect.r) / 2);
		return [rect.x + ((60 - left + 0.5) / rect.c) * rect.w, rect.y + ((8 - top + 0.5) / rect.r) * rect.h];
	};
	// The first notch overflows the width only, the second the height too: from there both axes hold.
	const zoomed = step(() => sgr(64, 60, 8));
	assert.ok(zoomed.w < 1000);
	const second = step(() => sgr(64, 60, 8));
	assert.ok(Math.abs(under(zoomed)[0] - under(second)[0]) < 15, `x ${under(zoomed)[0]} -> ${under(second)[0]}`);
	const further = step(() => sgr(64, 60, 8));
	const [ax, ay] = under(second);
	const [bx, by] = under(further);
	assert.ok(Math.abs(ax - bx) < 15, `x ${ax} -> ${bx}`);
	assert.ok(Math.abs(ay - by) < 25, `y ${ay} -> ${by}`);
	const dragged = step(() => drag([40, 12], [30, 12]));
	assert.ok(dragged.x > further.x, "the image follows the pointer");
	assert.equal(tui.hasActiveSelection(), false);
	assert.ok(step(() => sgr(65, 60, 8)).w > dragged.w);
	step(() => press("0"));
});

/** The footer's controls: "‹ (p)rev" from column 1, "(n)ext ›" from column 12. */
const footer = terminal.rows - 1;
sent();
click(13, footer);
for (let i = 0; i < 100 && !/900×600|800×533/.test(header()); i++) await sleep(20);
const converted = sent();
check("next shows the following image, a JPEG sent as PNG", () => {
	assert.match(header(), /^3\/4 +800×533 px +fit/);
	assert.equal(uploads(converted).length, 1);
	assert.equal(uploads(converted)[0].f, "100");
});

click(2, footer);
const returned = sent();
check("previous goes back without a second upload", () => {
	assert.match(header(), /^2\/4/);
	assert.equal(uploads(returned).length, 0);
});

press("p");
const oldest = sent();
press("p");
check("p reaches the user message's image and stops there", () => {
	assert.match(header(), /^1\/4 +100×60 px/);
	assert.equal(uploads(oldest).length, 1);
});
press("n");
press("n");
press("n");
press("n");
check("n stops at the newest image", () => assert.match(header(), /^4\/4/));

press("x");
check("an unbound key is swallowed", () => assert.equal(viewerOpen(), true));

terminal.out.length = 0;
press("q");
const closed = sent();
check("q closes, puts the log and the cursor back, and deletes every upload", () => {
	assert.equal(viewerOpen(), false);
	assert.equal(api.listBufs().some((buf) => buf.context === "images.viewer"), false);
	assert.ok(frame().some((line) => plain(line).includes("message 2") || line.includes("\x1b_G")));
	assert.deepEqual([modes.current().context, modes.current().mode], ["input", "insert"]);
	const deleted = commands(closed).filter((keys) => keys.a === "d" && keys.d === "I").map((keys) => Number(keys.i));
	assert.equal(deleted.length, 4);
	assert.ok(deleted.includes(first.i));
	for (const id of deleted) assert.equal(tui.uploadedKittyImages.has(id), false);
});

modes.focus("session");
click(...spotOf(tools[2]));
check("the other call with the same bytes opens its own place", () => assert.match(header(), /^4\/4/));
press("\x1b");
check("escape closes", () => assert.equal(viewerOpen(), false));

click(...spotOf(tools[1]));
const other = api.createBuf({ context: "side", render: () => ["other"] });
const covering = api.openLayout({ buf: other }, { cover: "screen" });
check("another covering layout takes the screen and the viewer goes", () => {
	assert.equal(viewerOpen(), false);
	assert.equal(api.listBufs().some((buf) => buf.context === "images.viewer"), false);
});
covering.close();

// Scroll until the first tool's image starts two rows above the screen: pi crops its line.
tui.requestRender();
const [column, row] = spotOf(tools[0]);
tui.getPrimaryScrollView().scrollTo(0);
const [, fromTop] = spotOf(tools[0]);
tui.getPrimaryScrollView().scrollTo(fromTop - 1 + 2);
const top = frame()[0];
click(column, 0);
check("an image cropped at the top of the log still opens", () => {
	assert.ok(top.includes("\x1b_G"), "the first row is the cropped image");
	assert.match(header(), /^2\/4/);
});
press("q");

modes.focus("session", "normal");
modes.setPath([tools[1]], "session");
press("\r");
frame();
check("enter on the cursor's cell opens its image", () => {
	assert.equal(viewerOpen(), true);
	assert.match(header(), /^3\/4/);
});
press("q");

finish("neo-pi image viewer");
