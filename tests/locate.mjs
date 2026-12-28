/**
 * `frameRect`: where a component drew on the last frame, inside a container and a scroll view.
 */

import assert from "node:assert/strict";
import { createReporter, jiti, src } from "./harness.mjs";
import { piTui, winState } from "./support/windows.mjs";

const { check, finish } = createReporter();

const { neo } = await jiti.import(src("src/api/neo.ts"));
/** A component that draws `count` rows of `label`. */
const locateRows = (label, count) => ({
	render: (width) => Array.from({ length: count }, (_, row) => `${label} ${row}`.padEnd(width)),
	invalidate() {},
});
/** A separate renderer: a container with a marker below one lead row, above a scroll view. */
function locateFixture() {
	const terminal = { columns: 20, rows: 8, write() {}, start() {}, stop() {}, hideCursor() {}, showCursor() {} };
	const view = new piTui.TuiAltScreen(terminal);
	view.altScreenActive = true;
	const container = new piTui.Container();
	container.addChild(locateRows("lead", 1));
	const marker = locateRows("marker", 2);
	container.addChild(marker);
	const tall = locateRows("tall", 10);
	const doc = new piTui.Container();
	doc.addChild(tall);
	const transcript = new piTui.ScrollView(doc, { primary: true });
	const layoutRoot = new piTui.VStack([
		{ component: container, basis: 3, grow: 0, shrink: 1, minSize: 0 },
		{ component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
	]);
	// Assign the root directly: the patched setLayoutRoot would adopt it as a neo-pi mount.
	view.layoutRoot = layoutRoot;
	view.doRender();
	return { view, marker, tall, transcript };
}
/** Run `fn` with no mount, so `frameRect` reads a renderer's completed frame. */
function withoutMount(fn) {
	const saved = winState().mount;
	winState().mount = undefined;
	try {
		return fn();
	} finally {
		winState().mount = saved;
	}
}

check("frameRect reports a component inside a container on its screen rows", () => {
	withoutMount(() => {
		const { view, marker } = locateFixture();
		assert.deepEqual(neo.ui.frameRect(marker, view), { x: 0, y: 1, width: 20, height: 2 }, "frameRect missed the marker's span inside the container");
	});
});

check("frameRect reports a component scrolled partly out of a scroll view at its screen row", () => {
	withoutMount(() => {
		const { view, tall, transcript } = locateFixture();
		transcript.scrollTo(4);
		view.doRender();
		const rect = neo.ui.frameRect(tall, view);
		assert.ok(rect, "frameRect lost the scrolled component");
		assert.equal(rect.y, -1, "frameRect clipped the scrolled component instead of reporting its screen row");
		assert.equal(rect.height, 10, "frameRect cut the scrolled component's height to the viewport");
	});
});

check("frameRect returns undefined without a layout", () => {
	withoutMount(() => {
		const terminal = { columns: 20, rows: 8, write() {}, start() {}, stop() {}, hideCursor() {}, showCursor() {} };
		const bare = new piTui.TuiAltScreen(terminal);
		const marker = locateRows("marker", 1);
		assert.equal(neo.ui.frameRect(marker, bare), undefined, "frameRect found a rect with no layout");
		assert.equal(neo.ui.frameRect(marker), undefined, "frameRect found a rect with no layout and no renderer");
	});
});

check("frameRect reads the frame being drawn over a stale currentLayout", () => {
	const saved = winState().mount;
	try {
		const { view, tall, transcript } = locateFixture();
		const staleRoot = view.currentLayout.root;
		transcript.scrollTo(4);
		view.doRender();
		const frameRoot = view.currentLayout.root;
		view.currentLayout = { root: staleRoot };
		winState().mount = { frameRoot };
		const rect = neo.ui.frameRect(tall, view);
		assert.ok(rect, "frameRect lost the component");
		assert.equal(rect.y, -1, "frameRect read the stale currentLayout instead of the frame being drawn");
	} finally {
		winState().mount = saved;
	}
});

finish("neo-pi locate");
