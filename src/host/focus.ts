/**
 * Focus inside contexts: each context keeps a path of focused elements, outermost first (a
 * transcript cell, then a code block inside it). Providers (surfaces.ts) say what is focusable
 * at each level. The innermost element of the current context gets a background tint; the
 * component a whole context covers can get one too, off by default.
 *
 * The tint is painted on pi's finished fullscreen frame, after the transcript search highlight
 * and before overlays (pi-patch target `tuiSearchHighlights`), so it works for any component,
 * native or not, without touching how the component renders. That target is on the class, so the
 * tint follows the renderer pi builds when `/settings` changes the TUI mode.
 *
 * The transcript cell under the mouse pointer gets a lighter tint than the focus, whatever context
 * is current. The part of it there (a fold's item, a block drawn inside a reply) gets that
 * tint once more, also on the cursor's cell. It is read from the pointer's place on every frame, so a scroll moves it too.
 *
 * A copy flashes the region it took: the same painting, in a stronger tint, for a few hundred
 * milliseconds. The region is whole elements (`flash`) or a character range of the transcript
 * (`flashText`). One timer ends it and asks for the frame that puts it back.
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Component, TuiAltScreen } from "@earendil-works/pi-tui";
import { patch } from "../patch/patch.ts";
import { overlayMouseDispatch, scrollViewUpdateLayout, tuiRender, tuiSearchHighlights, type LayoutBoxInternals } from "../patch/targets.ts";
import { type Color, colorToOklch, oklchColor, rgbColor } from "@earendil-works/pi-tui";
import { childHeight } from "../patch/children.ts";
import { childLinesOf, findScrollBox, indexSpans, layoutRootOf, linesWithin, locate, type Located, locateAll, paint, plainText, type Span } from "./locate.ts";
import { type CellPart, cellPartAt } from "../cells/parts.ts";
import { liveAttachments, type Attachment } from "./attach.ts";
import { Tint } from "./tint.ts";
import { focusProviders, type PiHost } from "./surfaces.ts";
import { requestRepaint } from "../ui/view-repaint.ts";

const OWNER = "neo-pi.focus";

/** One row of a character range in the transcript's scroll content: display columns `start` to `end`. */
export interface ContentRow {
	row: number;
	start: number;
	end: number;
}

interface ScrollViewInternals {
	scrollTop: number;
	isFollowingEnd: boolean;
	viewportHeight: number;
	scrollTo(top: number, options?: { disableFollow?: boolean }): void;
	child?: Component;
}

/** The transcript cell under the pointer and the part of it there, each with its place on screen. */
interface Hover {
	cell: Component;
	at: Located;
	part: CellPart | undefined;
	partAt: Located | undefined;
}

export class Focus {
	private readonly paths = new Map<string, Component[]>();
	/** Per context: where a selection started (a focus path), and the mode it belongs to. */
	private readonly anchors = new Map<string, { path: Component[]; mode: string }>();
	private regions = false;
	private disposePaint: (() => void) | undefined;
	private disposeSettle: (() => void) | undefined;
	private disposeLayout: (() => void) | undefined;
	private disposePointer: (() => void) | undefined;
	/** The pointer's screen cell while no overlay is under it, and what the last frame showed there. */
	private pointer: { x: number; y: number } | undefined;
	private hovered: Hover | undefined;
	/** True while the layout settles an attachment's scroll, so its render request is suppressed. */
	private settling = false;
	/** What a copy flashes, and the timer that ends it. */
	private flashing:
		| { elements: readonly Component[]; rows: readonly ContentRow[]; timer: ReturnType<typeof setTimeout> }
		| undefined;

	constructor(
		private readonly tui: TuiAltScreen,
		private readonly theme: Theme,
		/** What is painted: the current context, its selected elements, and its region component. */
		private readonly current: () => { context: string; selected: readonly Component[]; region: Component | undefined },
		/** The transcript cells the pointer can highlight. */
		private readonly hoverable: () => readonly Component[],
		private readonly onError: (message: string) => void,
	) {}

	start(): void {
		// Ask once; until the reply (or without one) a guess derived from the theme stands in.
		const query = (this.tui as Partial<Pick<TuiAltScreen, "queryTerminalColors">>).queryTerminalColors;
		query
			?.call(this.tui, { timeoutMs: 500 })
			.then(({ background }) => {
				if (!background) return;
				this.terminalBackground = rgbColor(background.r, background.g, background.b);
				this.tui.requestRender();
			})
			.catch(() => {});
		this.disposePaint = patch(tuiSearchHighlights, {
			owner: OWNER,
			around: (next, screen, layout) => this.paintFrame(next(screen, layout), layout.root),
		});
		if (!this.disposePaint) this.onError("pi-tui's TuiAltScreen has no applySearchHighlights: the focus tint is off");
		const focus = this;
		this.disposeSettle = patch(tuiRender, {
			owner: OWNER,
			order: -20,
			around(next) {
				const renderer = this as unknown as { requestViewRender?: () => void };
				const request = renderer.requestViewRender;
				if (typeof request !== "function") {
					next();
					return;
				}
				const own = Object.getOwnPropertyDescriptor(renderer, "requestViewRender");
				renderer.requestViewRender = () => {
					if (!focus.settling) request.call(renderer);
				};
				try {
					next();
				} finally {
					if (own !== undefined) Object.defineProperty(renderer, "requestViewRender", own);
					else delete renderer.requestViewRender;
				}
			},
		});
		if (!this.disposeSettle) this.onError("pi-tui's TuiAltScreen has no doRender: attached rows do not scroll into view");
		this.disposeLayout = patch(scrollViewUpdateLayout, {
			owner: OWNER,
			around(next, contentHeight, viewportHeight, requestRender) {
				next(contentHeight, viewportHeight, requestRender);
				if (!this.primary) return;
				focus.settling = true;
				try {
					focus.settleAttachments(this as unknown as ScrollViewInternals);
				} finally {
					focus.settling = false;
				}
			},
		});
		this.disposePointer = patch(overlayMouseDispatch, {
			owner: OWNER,
			around(next, event) {
				const overlay = next(event) as { hit: boolean };
				focus.pointAt(overlay.hit ? undefined : { x: event.screenX, y: event.screenY });
				return overlay;
			},
		});
		if (!this.disposePointer) this.onError("pi-tui's TuiBase has no dispatchMouseToOverlay: the cell under the pointer is not highlighted");
	}

	stop(): void {
		this.disposePointer?.();
		this.disposePointer = undefined;
		this.pointer = undefined;
		this.hovered = undefined;
		this.disposePaint?.();
		this.disposePaint = undefined;
		this.disposeSettle?.();
		this.disposeSettle = undefined;
		this.disposeLayout?.();
		this.disposeLayout = undefined;
		this.spans = undefined;
		this.endFlash();
	}

	path(context: string): readonly Component[] {
		return this.paths.get(context) ?? [];
	}

	target(context: string): Component | undefined {
		return this.path(context).at(-1);
	}

	focusables(parent: Component | undefined, context: string, host: PiHost): Component[] {
		for (const provider of focusProviders()) {
			let found: Component[] | undefined;
			try {
				found = provider.children(parent, context, host);
			} catch (error) {
				// A broken provider must not take every focus key down with it: skip it, say so once.
				this.reportOnce(provider.id, error);
				continue;
			}
			if (found !== undefined) return found;
		}
		return [];
	}

	private readonly broken = new Set<string>();

	private reportOnce(id: string, error: unknown): void {
		if (this.broken.has(id)) return;
		this.broken.add(id);
		this.onError(`focus provider "${id}" threw: ${error instanceof Error ? error.message : String(error)}`);
	}

	/** Set the focus path, scroll its innermost element into view and repaint. */
	setPath(path: readonly Component[], context: string, host: PiHost): void {
		this.store(path, context, host);
		const target = path.at(-1);
		if (target) this.reveal(target);
		this.tui.requestRender();
	}

	/** Set the focus path while a frame is painted: it neither scrolls nor asks for another frame. */
	setPathInFrame(path: readonly Component[], context: string, host: PiHost): void {
		this.store(path, context, host);
	}

	/** Check the path against the focusables at each level, then keep it. */
	private store(path: readonly Component[], context: string, host: PiHost): void {
		path.forEach((element, depth) => {
			if (!this.focusables(path[depth - 1], context, host).includes(element)) {
				throw new Error(`neo-pi: element ${depth} of the focus path is not focusable there`);
			}
		});
		if (path.length === 0) this.paths.delete(context);
		else this.paths.set(context, [...path]);
	}

	/** Drop elements that are no longer focusable (the transcript was cleared, a cell went away). */
	prune(context: string, host: PiHost): readonly Component[] {
		const path = this.path(context);
		// Between a forced redraw and its frame there is no layout to tell: keep the path.
		if (path.length === 0 || !this.hasLayout()) return path;
		let valid = 0;
		while (valid < path.length && this.focusables(path[valid - 1], context, host).includes(path[valid])) valid++;
		if (valid < path.length) {
			if (valid === 0) this.paths.delete(context);
			else this.paths.set(context, path.slice(0, valid));
		}
		return this.path(context);
	}

	/** Start a selection at the focus path of `context`; it lasts while the context stays in `mode`. */
	setAnchor(context: string, mode: string): void {
		const path = this.path(context);
		if (path.length === 0) throw new Error("neo-pi: nothing is focused to anchor a selection at");
		this.anchors.set(context, { path: [...path], mode });
		this.tui.requestRender();
	}

	clearAnchor(context: string): void {
		if (this.anchors.delete(context)) this.tui.requestRender();
	}

	/** A selection ends when its context leaves the mode it started in. */
	dropStaleAnchors(modeOf: (context: string) => string | undefined): void {
		for (const [context, anchor] of this.anchors) if (modeOf(context) !== anchor.mode) this.clearAnchor(context);
	}

	/**
	 * The selected elements of `context` in `mode`, in screen order: the siblings from the anchor to
	 * the focused element, or the focused element alone without an anchor at the same level.
	 */
	selection(context: string, mode: string, host: PiHost): Component[] {
		const path = this.prune(context, host);
		const target = path.at(-1);
		if (!target) return [];
		const anchor = this.anchors.get(context);
		const sameLevel =
			anchor !== undefined &&
			anchor.mode === mode &&
			anchor.path.length === path.length &&
			anchor.path.slice(0, -1).every((element, index) => element === path[index]);
		if (!sameLevel) return [target];
		const siblings = this.focusables(path.at(-2), context, host);
		const from = siblings.indexOf(anchor.path.at(-1)!);
		const to = siblings.indexOf(target);
		if (from < 0 || to < 0) return [target];
		return siblings.slice(Math.min(from, to), Math.max(from, to) + 1);
	}

	/** The plain text of `element`: a provider's, else the rows it drew last frame. */
	text(element: Component, context: string, host: PiHost): string {
		for (const provider of focusProviders()) {
			if (!provider.text) continue;
			try {
				const text = provider.text(element, context, host);
				if (text !== undefined) return text;
			} catch (error) {
				this.reportOnce(provider.id, error);
			}
		}
		const view = this.scrollView();
		const rows = (view?.child && linesWithin(view.child, element)) ?? renderSafely(element, this.tui.terminal.columns);
		return plainText(rows);
	}

	highlightRegions(on: boolean): void {
		this.regions = on;
		this.tui.requestRender();
	}

	/**
	 * Paint `elements` in the flash tint for `ms`, then return the frame to its usual tint. One
	 * timer asks for the frame that ends it; nothing runs while it lasts.
	 */
	flash(elements: readonly Component[], ms: number): void {
		if (elements.length > 0) this.startFlash([...elements], [], ms);
	}

	/** Paint the transcript's content `rows` in the flash tint for `ms`, as `flash` does for elements. */
	flashText(rows: readonly ContentRow[], ms: number): void {
		const lit = rows.filter((row) => row.end > row.start);
		if (lit.length > 0) this.startFlash([], lit, ms);
	}

	/** The background SGR a copy flashes the terminal's background in. */
	flashBackground(): string {
		return this.tints().flash.ansi(undefined);
	}

	private startFlash(elements: readonly Component[], rows: readonly ContentRow[], ms: number): void {
		this.endFlash();
		const timer = setTimeout(() => {
			this.flashing = undefined;
			this.tui.requestRender();
		}, Math.max(0, ms));
		timer.unref?.();
		this.flashing = { elements, rows, timer };
		this.tui.requestRender();
	}

	private endFlash(): void {
		if (this.flashing) clearTimeout(this.flashing.timer);
		this.flashing = undefined;
	}

	/** Where `element` starts and how tall it is in the transcript's scroll content, from its last render. */
	contentSpan(element: Component): { top: number; height: number } | undefined {
		const span = this.transcriptSpans().get(element);
		return span && { top: span.top, height: span.height };
	}

	/**
	 * The transcript's spans from its last render, indexed on first use and kept while those rows
	 * are the ones it was read from. Each cell asks for its own, and walking the transcript again
	 * per cell costs the square of its size.
	 *
	 * pi keeps a container's `childLines` when a child below it was replaced by one that draws the
	 * same rows, so the root's alone does not say the index is current. Every container that drew
	 * gets a new `childLines` when its children change, so the index is kept while each one it read
	 * still holds the object it had. Rows change only when pi renders, so that check runs once per
	 * frame: every cell asks for its span, and checking per ask would cost the square of the size.
	 */
	private transcriptSpans(): ReadonlyMap<Component, Span> {
		const root = this.scrollView()?.child;
		if (root === undefined) return NO_SPANS;
		const spans = this.spans;
		if (spans?.root === root && (spans.checked || spans.stamps.every(([container, lines]) => childLinesOf(container) === lines))) {
			spans.checked = true;
			return spans.index;
		}
		const index = indexSpans(root);
		const stamps: [Component, unknown][] = [[root, childLinesOf(root)]];
		for (const element of index.keys()) {
			const lines = childLinesOf(element);
			if (lines !== undefined) stamps.push([element, lines]);
		}
		this.spans = { root, stamps, index, checked: true };
		return index;
	}

	private spans: { root: Component; stamps: [Component, unknown][]; index: Map<Component, Span>; checked: boolean } | undefined;

	/** The transcript's visible content rows. */
	viewport(): { top: number; height: number } | undefined {
		const view = this.scrollView();
		return view ? { top: view.scrollTop, height: view.viewportHeight } : undefined;
	}

	/**
	 * Scroll the transcript so `element` is in view: its top, and as much of it as fits. An element
	 * that reaches the end of a view following the end (a reply streaming in) is left to pi's
	 * follow, so focusing it does not stop the auto-scroll. A cell with attached rows also reveals
	 * them, except rows attached with `reveal: false`: their bottom edge is what the reader must see as they grow.
	 */
	private reveal(element: Component): void {
		this.revealElement(element);
		for (const attachment of liveAttachments()) if (attachment.cell === element && attachment.reveal !== false) this.revealAttachment(attachment);
	}

	private revealElement(element: Component): void {
		const view = this.scrollView();
		const span = this.contentSpan(element);
		if (!view || !span) return;
		const { scrollTop, viewportHeight } = view;
		const contentEnd = view.child ? (spanEnd(view.child) ?? 0) : 0;
		// Within the last screenful: go to the very end and follow it again, so trailing rows that
		// cannot take focus (a status line after a reload) are shown and pi's "jump to latest" goes.
		if (span.top >= contentEnd - viewportHeight) {
			if (!view.isFollowingEnd) view.scrollTo(contentEnd);
			return;
		}
		const bottom = span.top + Math.min(span.height, viewportHeight);
		if (span.top < scrollTop) view.scrollTo(span.top, { disableFollow: true });
		else if (bottom > scrollTop + viewportHeight) view.scrollTo(bottom - viewportHeight, { disableFollow: true });
	}

	/**
	 * Keep an attachment's rows in view, preferring its last row when they outgrow the view. Rows at
	 * the end of the transcript follow the end, so output streaming in above or after them shows.
	 */
	private revealAttachment(attachment: Attachment, view = this.scrollView()): void {
		const span = this.contentSpan(attachment.component);
		if (!view || !span) return;
		const { scrollTop, viewportHeight } = view;
		const bottom = span.top + span.height;
		const contentEnd = view.child ? (spanEnd(view.child) ?? 0) : 0;
		if (bottom >= contentEnd) {
			if (!view.isFollowingEnd) view.scrollTo(contentEnd);
			return;
		}
		if (bottom > scrollTop + viewportHeight) view.scrollTo(bottom - viewportHeight, { disableFollow: true });
		else if (span.top < scrollTop) view.scrollTo(span.top, { disableFollow: true });
	}

	/**
	 * Reveal attachments whose rows are new or grew, after the layout measured their new height
	 * and before the frame paints. The doRender layer suppresses the scroll view's render request
	 * while this runs, so one frame paints the settled position once.
	 */
	private settleAttachments(view: ScrollViewInternals): void {
		const attachments = liveAttachments();
		if (attachments.length === 0) return;
		// The layout has drawn new rows; re-read the span index before measuring the rows.
		if (this.spans) this.spans.checked = false;
		for (const attachment of attachments) {
			if (!attachment.needsReveal) continue;
			attachment.needsReveal = false;
			this.revealAttachment(attachment, view);
		}
	}

	/** pi drops its layout on a forced redraw (resume, external editor, reload) until the next frame. */
	private hasLayout(): boolean {
		return layoutRootOf(this.tui) !== undefined;
	}

	private scrollView(): ScrollViewInternals | undefined {
		const get = (this.tui as unknown as { getPrimaryScrollView?: () => ScrollViewInternals | undefined }).getPrimaryScrollView;
		return typeof get === "function" ? get.call(this.tui) : undefined;
	}

	/** Keep the pointer's place, and ask for a frame when it is on another cell or part than the last one showed. */
	private pointAt(pointer: { x: number; y: number } | undefined): void {
		this.pointer = pointer;
		const hover = this.underPointer(layoutRootOf(this.tui));
		const last = this.hovered;
		this.hovered = hover;
		if (hover?.cell === last?.cell && hover?.part?.component === last?.part?.component && hover?.part?.top === last?.part?.top) return;
		// Only the tint changes, so the frame reuses every component's rows.
		requestRepaint(this.tui);
	}

	/** The transcript cell under the pointer in the frame under `root`, and the part of it there. */
	private underPointer(root: LayoutBoxInternals | undefined): Hover | undefined {
		const { pointer } = this;
		const view = pointer && this.scrollView();
		const box = root && view && findScrollBox(root, view);
		if (!pointer || !view || !box) return undefined;
		const { rect, clip } = box;
		if (pointer.x < clip.x || pointer.x >= clip.x + clip.width || pointer.y < clip.y || pointer.y >= clip.y + clip.height) return undefined;
		const top = rect.y - view.scrollTop;
		const row = pointer.y - top;
		const spans = this.transcriptSpans();
		for (const cell of this.hoverable()) {
			const span = spans.get(cell);
			if (!span || row < span.top || row >= span.top + span.height) continue;
			const place = (rows: number, height: number, inset: number): Located => ({
				rect: { x: rect.x + inset, y: top + rows, width: Math.max(0, rect.width - inset * 2), height },
				clip,
			});
			const part = cellPartAt(cell, row - span.top);
			return {
				cell,
				at: place(span.top, span.height, span.inset),
				part,
				partAt: part && place(span.top + part.top, part.height, span.inset + part.inset),
			};
		}
		return undefined;
	}

	private paintFrame(screen: string[], root: LayoutBoxInternals): string[] {
		// pi drew new rows: the span index is checked against them again on its next use.
		if (this.spans) this.spans.checked = false;
		const { selected, region } = this.current();
		const columns = this.tui.terminal.columns;
		const tints = this.tints();
		const flashing = this.flashing?.elements ?? [];
		const flashingSet = new Set(flashing);
		// A flashing element takes the flash tint alone: blending the two would compound them.
		const lit = selected.filter((element) => !flashingSet.has(element));
		const targets = [...(this.regions && region ? [region] : []), ...lit, ...flashing];
		// One element is cheaper to walk to; a range of them is cheaper through one span index.
		const found = targets.length > 1 ? locateAll(root, targets) : undefined;
		let out = screen;
		const paintAt = (element: Component, tint: Tint) => {
			const at = found ? found.get(element) : locate(root, element);
			if (at) out = paint(out, at, tint, columns);
		};
		if (this.regions && region) paintAt(region, tints.region);
		const hover = this.underPointer(root);
		this.hovered = hover;
		// The focus and the flash say more than the pointer does, so their tint stands alone.
		if (hover && !selected.includes(hover.cell) && !flashingSet.has(hover.cell)) out = paint(out, hover.at, tints.hover, columns);
		for (const element of lit) paintAt(element, tints.focus);
		if (hover?.partAt && !flashingSet.has(hover.cell)) out = paint(out, hover.partAt, tints.hover, columns);
		for (const element of flashing) paintAt(element, tints.flash);
		const rows = this.flashing?.rows ?? [];
		const view = rows.length > 0 ? this.scrollView() : undefined;
		const box = view && findScrollBox(root, view);
		if (view && box) {
			// Content rows to screen rows, as pi draws its own selection.
			for (const { row, start, end } of rows) {
				const rect = { x: box.rect.x + start, y: box.rect.y + row - view.scrollTop, width: end - start, height: 1 };
				out = paint(out, { rect, clip: box.clip }, tints.flash, columns);
			}
		}
		return out;
	}

	/** Rebuilt when the theme or the terminal's colours change (`/theme`, a light/dark switch). */
	private tints(): FocusTints {
		// `ctx.ui.theme` follows `/theme`; its colours object is replaced whenever they change.
		const theme = this.theme;
		const colors = theme.colors;
		if (this.tintCache?.colors !== colors || this.tintCache.base !== this.terminalBackground) {
			this.tintCache = { colors, base: this.terminalBackground, ...focusTints(theme, this.terminalBackground) };
		}
		return this.tintCache;
	}

	private tintCache: ({ colors: unknown; base: Color | undefined } & FocusTints) | undefined;
	/** The terminal's own background, which rows without a background of their own show. */
	private terminalBackground: Color | undefined;
}

/** The content height of a container, from its last render. */
function spanEnd(container: Component): number | undefined {
	const record = childLinesOf(container);
	return record === undefined ? undefined : childHeight(record);
}

/** A stand-in for the terminal's background: a theme's message background, a step toward the page. */
function darker(color: Color): Color {
	const { l, c, h } = colorToOklch(color);
	return oklchColor(l < 0.5 ? Math.max(0, l - 0.07) : Math.min(1, l + 0.05), c, h);
}

interface FocusTints {
	focus: Tint;
	hover: Tint;
	region: Tint;
	flash: Tint;
}

/**
 * The focus, hover, region and flash tints for `theme`, after catppuccin's nvim highlights: the focus
 * blends backgrounds 15% toward the theme's link colour (blue in catppuccin; nvim's `Search` uses
 * sky at 30%, its `DiffChange` blue at 7%), the cell under the pointer 9%, and the region 5%. The flash is the same blend at 45%,
 * three times the focus, so a copy stands out from the cursor it may sit on. `terminalBackground`
 * is what rows without a background of their own show.
 */
export function focusTints(theme: Theme, terminalBackground?: Color): FocusTints {
	const { colors } = theme;
	const mode = theme.getColorMode();
	const base = terminalBackground ?? darker(colors.userMessageBg);
	return {
		focus: new Tint(colors.mdLink, 0.15, mode, base),
		hover: new Tint(colors.mdLink, 0.09, mode, base),
		region: new Tint(colors.mdLink, 0.05, mode, base),
		flash: new Tint(colors.mdLink, 0.45, mode, base),
	};
}

const NO_SPANS: ReadonlyMap<Component, Span> = new Map();

function renderSafely(element: Component, width: number): readonly string[] {
	try {
		return element.render(Math.max(1, width));
	} catch {
		return [];
	}
}
