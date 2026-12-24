/**
 * Where a component sits on the last fullscreen frame, and how to tint it.
 *
 * pi-tui lays out only components with a layout node (stacks, scroll views); a plain
 * `Container` such as the transcript is one layout box whose rows are its children's rows
 * stacked. So below a leaf box this walks `Container.childLines`, the per-child output pi-tui
 * keeps for mouse dispatch, and sums the children's heights. That field is private:
 * without it a component inside a leaf box cannot be located, and nothing is drawn.
 *
 * `childLines` holds the children's rows unpadded, so a container that pads them (`Box`, which
 * pi draws tool output in) adds its padding to the row and the column of everything inside it.
 */

import { type Component, compositeTuiLine, sliceByColumn, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { childLinesOf, childParts } from "../patch/children.ts";
import type { LayoutBoxInternals } from "../patch/targets.ts";
import { withoutImages } from "../ui/images.ts";
import { state as windowState } from "../windows/state.ts";
import { backgroundAfter, shiftBackgrounds, type Tint } from "./tint.ts";

export interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** Screen rows and columns of a component, and the part of the screen it may draw in. */
export interface Located {
	rect: Rect;
	clip: Rect;
}

/** The rows a container drew last, and the children it drew them from. */
export { childLinesOf } from "../patch/children.ts";

/**
 * Whether `component` is `target` or wraps it: a single-child wrapper (pi's `MouseRegion`) draws
 * exactly its child's rows, so both have the same span.
 */
function isOrWraps(component: Component, target: Component): boolean {
	for (let c: Component | undefined = component; c !== undefined; c = wrappedChild(c)) {
		if (c === target) return true;
	}
	return false;
}

/** The single child a wrapper draws (`MouseRegion`); undefined for a component with `children`. */
function wrappedChild(component: Component): Component | undefined {
	return (component as { children?: unknown }).children === undefined ? (component as { child?: Component }).child : undefined;
}

/** What a walk reports of one child: its span in screen rows, and the rows it drew. */
type Visit = (child: Component, span: Span, rows: readonly string[]) => boolean;

/**
 * One depth-first walk of a container's last render. `visit` gets each child with its span and
 * rows, and stops the walk by returning true. A container that drew nothing has nothing to report.
 */
function walkChildren(container: Component, top: number, inset: number, visit: Visit): boolean {
	const record = childLinesOf(container);
	if (!record) return false;
	const parts = childParts(record);
	if (record.children.length !== parts.length) return false;
	const padding = paddingOf(container);
	let y = top + padding.y;
	const x = inset + padding.x;
	for (let index = 0; index < record.children.length; index++) {
		const child = record.children[index];
		const rows = parts[index];
		const span = { top: y, height: rows.length, inset: x };
		if (visit(child, span, rows) || walkChildren(child, y, x, visit)) return true;
		y += span.height;
	}
	return false;
}

/** pi's layout of the last frame, which `locate` walks; undefined before the first frame and outside fullscreen. */
export function layoutRootOf(tui: object): LayoutBoxInternals | undefined {
	return (tui as { currentLayout?: { root: LayoutBoxInternals } }).currentLayout?.root;
}

/**
 * Where `component` drew on the frame being drawn: the layout neo-pi recorded before pi composites
 * its overlays, else pi's `currentLayout` of the last completed frame. Pass the live `tui` when the
 * caller has one, since a mode with no mount has no recorded frame. The rect is not clipped to the
 * visible area: a component inside a scroll view reports its screen row even when scrolled partly
 * out of view, and the caller checks the clip.
 */
export function frameRect(component: Component, tui?: object): Rect | undefined {
	const root = windowState().mount?.frameRoot ?? (tui === undefined ? undefined : layoutRootOf(tui));
	return root ? locate(root, component)?.rect : undefined;
}

export function locate(root: LayoutBoxInternals | undefined, target: Component): Located | undefined {
	if (!root) return undefined;
	const stack = [root];
	while (stack.length > 0) {
		const box = stack.pop()!;
		if (box.component === target) return { rect: box.rect, clip: box.clip };
		if (box.children.length > 0) {
			stack.push(...box.children);
			continue;
		}
		const found = spanWithin(box.component, target, box.rect.y - (box.lineOffset ?? 0));
		if (found) return placeOf(box, found);
	}
	return undefined;
}

/**
 * Where each of `targets` sits on the last frame: one walk of the layout, then one span index per
 * leaf box. A range of cells (a selection, the flash of a whole-session copy) is located in one
 * pass of the transcript instead of one pass per cell, which costs its square.
 */
export function locateAll(root: LayoutBoxInternals | undefined, targets: readonly Component[]): Map<Component, Located> {
	const found = new Map<Component, Located>();
	if (!root) return found;
	const remaining = new Set(targets);
	const boxes = [root];
	const indexes = new Map<Component, Map<Component, Span>>();
	while (boxes.length > 0 && remaining.size > 0) {
		const box = boxes.pop()!;
		if (remaining.delete(box.component)) found.set(box.component, { rect: box.rect, clip: box.clip });
		if (box.children.length > 0) {
			boxes.push(...box.children);
			continue;
		}
		const top = box.rect.y - (box.lineOffset ?? 0);
		let index = indexes.get(box.component);
		if (index === undefined) {
			index = indexSpans(box.component, top);
			indexes.set(box.component, index);
		}
		for (const target of [...remaining]) {
			const span = index.get(target);
			if (span === undefined) continue;
			found.set(target, placeOf(box, span));
			remaining.delete(target);
		}
	}
	return found;
}

/** The screen place of a span in a leaf box: `span` is in screen rows, as both walks report it. */
function placeOf(box: LayoutBoxInternals, span: Span): Located {
	return {
		rect: { x: box.rect.x + span.inset, y: span.top, width: Math.max(0, box.rect.width - span.inset * 2), height: span.height },
		clip: box.clip,
	};
}

/** Rows of a container and the columns it pads on each side. */
export interface Span {
	top: number;
	height: number;
	/** Columns the container's padding adds on each side of the component. */
	inset: number;
}

/** Where `target` starts below `component`'s first row (at `top`) and how tall it is, from the last render. */
export function spanWithin(component: Component, target: Component, top: number, inset = 0): Span | undefined {
	let found: Span | undefined;
	walkChildren(component, top, inset, (child, span) => {
		if (!isOrWraps(child, target)) return false;
		found = span;
		return true;
	});
	return found;
}

/**
 * The span of every component under `container`, in one walk of the last render, from the row
 * `top` on. Looking one up per component costs the square of the transcript's size, so a frame
 * that asks for many indexes them once and reuses the index until its next render.
 */
export function indexSpans(container: Component, top = 0): Map<Component, Span> {
	const spans = new Map<Component, Span>();
	walkChildren(container, top, 0, (child, span) => {
		// A wrapper draws its child's rows, so both have the same span.
		for (let wrapper: Component | undefined = child; wrapper !== undefined; wrapper = wrappedChild(wrapper)) spans.set(wrapper, span);
		return false;
	});
	return spans;
}

/** The rows and columns a container adds around its children; pi-tui's `Box` pads by both. */
function paddingOf(component: Component): { x: number; y: number } {
	const box = component as { paddingX?: number; paddingY?: number };
	return { x: box.paddingX ?? 0, y: box.paddingY ?? 0 };
}

/** The rows `target` drew below `component`, from the last render. */
export function linesWithin(component: Component, target: Component): readonly string[] | undefined {
	let found: readonly string[] | undefined;
	walkChildren(component, 0, 0, (child, _span, rows) => {
		if (!isOrWraps(child, target)) return false;
		found = rows;
		return true;
	});
	return found;
}

/** Rows as plain text: no escapes, no trailing blanks, no blank rows at the edges, common indent removed. */
export function plainText(rows: readonly string[]): string {
	const lines = rows.map((row) => stripTerminalSequences(row).trimEnd());
	while (lines.length > 0 && lines[0] === "") lines.shift();
	while (lines.length > 0 && lines.at(-1) === "") lines.pop();
	const indent = Math.min(...lines.filter((line) => line !== "").map((line) => line.length - line.trimStart().length));
	return lines.map((line) => line.slice(Number.isFinite(indent) ? indent : 0)).join("\n");
}

const IMAGE = /\x1b_G|\x1b\]1337;File=/;

/** `screen` with the backgrounds of `located` shifted by `tint`, within its clip. */
export function paint(screen: string[], located: Located, tint: Tint, columns: number): string[] {
	const { rect, clip } = located;
	const top = Math.max(rect.y, clip.y, 0);
	const bottom = Math.min(rect.y + rect.height, clip.y + clip.height, screen.length);
	const left = Math.max(rect.x, clip.x, 0);
	const right = Math.min(rect.x + rect.width, clip.x + clip.width, columns);
	if (top >= bottom || left >= right) return screen;
	// The element's margins (a blank spacer row before a message) are not part of what is focused.
	// Only rows at the element's own edges count: a margin cut off by the clip is not visible anyway.
	let first = top;
	let last = bottom;
	if (first === rect.y) while (first < last && isMargin(screen[first] ?? "", left, right)) first++;
	if (last === rect.y + rect.height) while (last > first && isMargin(screen[last - 1] ?? "", left, right)) last--;
	const out = screen.slice();
	for (let row = first; row < last; row++) {
		const line = out[row] ?? "";
		if (IMAGE.test(line)) continue;
		out[row] = tintColumns(line, left, right - left, tint, columns);
	}
	return out;
}

const BACKGROUND_SGR = /\x1b\[(?:[0-9;:]*;)?(?:4[0-8]|10[0-7])(?:[;:][0-9;:]*)?m/;

/** A row that shows nothing between `left` and `right`: no text and no background of its own. */
export function isMargin(line: string, left = 0, right?: number): boolean {
	const text = withoutImages(line);
	const part = sliceByColumn(text, left, (right ?? visibleWidth(text)) - left, true);
	return stripTerminalSequences(part).trim() === "" && !BACKGROUND_SGR.test(part);
}

function tintColumns(line: string, x: number, width: number, tint: Tint, columns: number): string {
	const before = sliceByColumn(line, 0, x, true);
	const middle = sliceByColumn(line, x, width, true);
	const pad = " ".repeat(Math.max(0, width - visibleWidth(middle)));
	const start = backgroundAfter(before, undefined);
	return compositeTuiLine(line, `${shiftBackgrounds(middle + pad, tint, start)}\x1b[0m`, x, width, columns);
}

/** The layout box of `scrollView` in the frame under `box`. */
export function findScrollBox(box: LayoutBoxInternals, scrollView: object): LayoutBoxInternals | undefined {
	if (box.scrollView === scrollView) return box;
	for (const child of box.children) {
		const found = findScrollBox(child, scrollView);
		if (found) return found;
	}
	return undefined;
}
