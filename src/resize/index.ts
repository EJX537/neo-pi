/**
 * A terminal resize that draws the cells on screen first.
 *
 * A new width misses the one width every cell caches, so pi wraps the whole transcript again
 * before it paints. While the transcript follows its end, only the last cells are on screen: the
 * first frame at a new width renders those and keeps the rows the others drew at the old width.
 * Once the width holds still, the others render between frames, a slice at a time, and one last
 * frame, which finds them all cached, takes their rows.
 *
 * The kept rows are off screen, and only the content height shows it. Whatever could reach them
 * gets pi's full render first: terminal input settles the transcript before anyone reads it, and a
 * transcript that is scrolled up, selected, searched or has attached rows never defers.
 *
 * The cells are mixed in `Container`'s line assembly (pi-tui 1.11), under the attached rows. An
 * older pi has no such method, and renders everything as before.
 */

import type { Component, Container, ScrollView, TuiAltScreen } from "@earendil-works/pi-tui";
import { Container as PiContainer } from "@earendil-works/pi-tui";
import { sharedState } from "../core/global.ts";
import { liveAttachments } from "../host/attach.ts";
import { type ChildLinesEntry, type ChildLinesRecord, childHeight, childLinesOf } from "../patch/children.ts";
import { patch } from "../patch/patch.ts";
import { containerRenderChildLines, type ResizeInternals, tuiRender, tuiTerminalInput } from "../patch/targets.ts";

const OWNER = "neo-pi.resize";

/** How long the width holds still before the cells off screen render. */
const QUIET_MS = 120;
/** Milliseconds of rendering between two turns of the event loop. */
const SLICE_MS = 8;
/** Screens of rows rendered at once: one is on screen, the other covers a dock that shrinks. */
const SCREENS = 2;

type Renderer = ResizeInternals & Pick<TuiAltScreen, "terminal" | "requestRender">;
/** `child` and `currentScrollTop` are private to `ScrollView`. */
type View = Pick<ScrollView, "isFollowingEnd" | "scrollTop"> & { child: Component; currentScrollTop: number };

/** A transcript whose cells off screen still show the rows of an earlier width. */
interface Deferral {
	readonly tui: Renderer;
	readonly view: View;
	/** The container that holds the cells. */
	readonly container: Container;
	/** The width of the last frame; undefined until one drew the container. */
	width?: number;
	/** Cells whose rows in the container's record are from another width. */
	stale: Set<Component>;
	/** One frame drew the container at two widths, as two windows on the transcript do. */
	split: boolean;
	timer?: NodeJS.Timeout;
}

const state = () => sharedState<{ active?: Deferral }>(Symbol.for("neo-pi.resize.v1"), () => ({}));

type Assemble = (width: number) => ChildLinesRecord;
const assemble = (container: Container, width: number): ChildLinesRecord =>
	(container as unknown as Record<PropertyKey, Assemble>)[containerRenderChildLines.key](width);

/** One child's entry as pi's own assembly makes it: a plain container stays nested. */
function entryOf(child: Component, width: number): ChildLinesEntry {
	const parent = new PiContainer();
	parent.children.push(child);
	return (assemble(parent, width).entries as readonly ChildLinesEntry[])[0];
}

const heightOf = (entry: ChildLinesEntry): number => (entry.kind === "lines" ? entry.lines.length : childHeight(entry.childLines));

const rowsOf = (entry: ChildLinesEntry): object => (entry.kind === "lines" ? entry.lines : entry.childLines);

/** The document's child that holds the cells: the one with the most children. */
function cellContainer(document: Component): Container | undefined {
	let found: Container | undefined;
	for (const child of (document as Partial<Container>).children ?? []) {
		if (!(child instanceof PiContainer) || child.render !== PiContainer.prototype.render) continue;
		if (child.children.length > (found?.children.length ?? 0)) found = child;
	}
	return found;
}

/** Whether nothing but the end of the transcript is on screen or can be read. */
function onlyEndShows(tui: Renderer, view: View): boolean {
	return view.isFollowingEnd && !tui.getSelectionBounds() && !tui.activeSearch && liveAttachments().length === 0;
}

function begin(tui: Renderer): Deferral | undefined {
	if (!tui.currentLayout) return undefined;
	const view = tui.getPrimaryScrollView() as View;
	if (!onlyEndShows(tui, view)) return undefined;
	const container = cellContainer(view.child);
	if (!container || !childLinesOf(container)?.entries) return undefined;
	return { tui, view, container, stale: new Set(), split: false };
}

function end(deferral: Deferral): void {
	clearTimeout(deferral.timer);
	if (state().active === deferral) state().active = undefined;
}

/** End the deferral, so the next frame renders every cell. A view that left the end keeps its text. */
function settle(deferral: Deferral): void {
	end(deferral);
	const { tui, view, container, width } = deferral;
	tui.contentChanged = true;
	const before = childLinesOf(container);
	if (view.isFollowingEnd || view.scrollTop === 0 || width === undefined || !before) return;
	const height = childHeight(before);
	view.currentScrollTop = Math.max(0, view.scrollTop + childHeight(assemble(container, width)) - height);
}

/** Render the stale cells into their own caches, the nearest to the screen first, then settle. */
function renderStale(deferral: Deferral): void {
	const cells = [...deferral.stale];
	const { tui, width } = deferral;
	const slice = () => {
		if (state().active !== deferral) return;
		if (tui.stopped || width === undefined) return end(deferral);
		const until = performance.now() + SLICE_MS;
		while (cells.length > 0 && performance.now() < until) entryOf(cells.pop() as Component, width);
		if (cells.length > 0) {
			deferral.timer = setTimeout(slice, 0);
			return;
		}
		settle(deferral);
		tui.requestRender();
	};
	slice();
}

/** The container's record: the last cells at `width`, and the kept rows of the stale ones above. */
function drawEnd(deferral: Deferral, previous: ChildLinesRecord, width: number): ChildLinesRecord {
	const { container } = deferral;
	const children = container.children.slice();
	const kept = new Map(previous.children.map((child, index) => [child, (previous.entries as readonly ChildLinesEntry[])[index]]));
	const isStale = (child: Component) => kept.has(child) && (previous.width !== width || deferral.stale.has(child));
	const stale: Component[] = [];
	const entries = new Array<ChildLinesEntry>(children.length);
	let missing = deferral.tui.terminal.rows * SCREENS;
	for (let index = children.length - 1; index >= 0; index--) {
		const child = children[index];
		if (missing <= 0 && isStale(child)) {
			stale.push(child);
			entries[index] = kept.get(child) as ChildLinesEntry;
		} else entries[index] = entryOf(child, width);
		missing -= heightOf(entries[index]);
	}
	deferral.stale = new Set(stale.reverse());
	// pi and neo-pi both take the same record to mean that nothing under it changed.
	const same =
		previous.width === width &&
		previous.children.length === children.length &&
		children.every((child, index) => previous.children[index] === child && rowsOf(entries[index]) === rowsOf(kept.get(child) as ChildLinesEntry));
	if (same) return previous;
	const Record = previous.constructor as new (width: number, children: readonly Component[], entries: readonly ChildLinesEntry[]) => ChildLinesRecord;
	return new Record(width, children, entries);
}

/** Install the layers, at load. Nothing is patched when pi has no line assembly to layer on. */
export function installResize(): void {
	const assembly = patch(containerRenderChildLines, {
		owner: OWNER,
		// Inside `neo-pi.attach`, which adds its rows to the record this returns.
		order: -10,
		around(next, width) {
			const deferral = state().active;
			if (deferral?.container !== this) return next(width);
			const previous = childLinesOf(this);
			if (!previous?.entries || deferral.split) return next(width);
			if (deferral.width !== undefined && deferral.width !== width) {
				deferral.split = true;
				return next(width);
			}
			deferral.width = width;
			const record = drawEnd(deferral, previous, width);
			(this as unknown as { childLines: ChildLinesRecord }).childLines = record;
			return record;
		},
	});
	if (!assembly) return;

	patch(tuiRender, {
		owner: OWNER,
		// Outside the copy and focus layers, which read the layout this may settle.
		order: 20,
		around(next) {
			const tui = this as unknown as Renderer;
			const shared = state();
			const active = shared.active?.tui === tui ? shared.active : undefined;
			if (active && !onlyEndShows(tui, active.view)) settle(active);
			const resized = tui.previousScreen.length > 0 && tui.previousScreenWidth !== tui.terminal.columns;
			if (resized && !shared.active) shared.active = begin(tui);
			const deferral = shared.active?.tui === tui ? shared.active : undefined;
			if (deferral && resized) deferral.width = undefined;
			next();
			if (!deferral) return;
			if (deferral.split) {
				settle(deferral);
				tui.requestRender();
			} else if (deferral.stale.size === 0) end(deferral);
			else if (resized) {
				clearTimeout(deferral.timer);
				deferral.timer = setTimeout(() => renderStale(deferral), QUIET_MS);
			}
		},
	});

	patch(tuiTerminalInput, {
		owner: OWNER,
		around(next, data) {
			const deferral = state().active;
			if (deferral && deferral.tui === (this as unknown)) {
				settle(deferral);
				deferral.tui.renderNow();
			}
			next(data);
		},
	});
}
