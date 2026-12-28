/**
 * Attached rows below a transcript cell.
 *
 * `attachBelow(cell, component)` inserts a component's rows directly after the cell's rows in
 * the transcript's scroll content. It patches `Container`'s line assembly
 * (`Container[RENDER_CHILD_LINES]`, pi-tui 1.11) so the chat container's `children` stay pi's
 * own: pi's indexes, the cell cursor (`defaults/cells.ts`), `isCell` and the cell walk never see
 * the attached component, while the transcript's kept child lines give it its own entry and span.
 *
 * One attachment exists per cell and slot; attaching a second component to the same cell and slot
 * replaces the first, and the earlier handle's `close` then does nothing. Rows without a slot come
 * first below the cell, then the slots by name, so attaching again keeps the order. Attachments on
 * different cells coexist. `close` removes the rows and does nothing twice. An attachment also ends when its cell
 * leaves the transcript, such as after a branch rebuilds the chat. Outside fullscreen,
 * `attachBelow` does nothing and returns a handle whose `close` does nothing.
 *
 * The registry and the active host live on `globalThis` so a `/reload` finds them; see
 * docs/architecture.md, "State on globalThis".
 */

import type { Component, Container, TuiAltScreen } from "@earendil-works/pi-tui";
import { sharedState } from "../core/global.ts";
import type { ChildLinesEntry, ChildLinesRecord } from "../patch/children.ts";
import { patch } from "../patch/patch.ts";
import { containerRenderChildLines } from "../patch/targets.ts";

/** The handle `attachBelow` returns: `close` removes the attached rows and is harmless twice. */
export interface AttachHandle {
	close(): void;
}

export interface AttachOptions {
	/** Names rows that stand beside the ones another extension attaches to the same cell. */
	slot?: string;
	/** Whether new or grown rows scroll into view. Default true. */
	reveal?: boolean;
}

/** Rows attached below a cell now, as `attachments` lists them. */
export interface AttachedRows {
	readonly cell: Component;
	readonly component: Component;
	readonly slot?: string;
}

/** One live attachment. Focus reads `needsReveal` to keep growing rows in the scroll view. */
export interface Attachment {
	readonly cell: Component;
	readonly component: Component;
	readonly slot?: string;
	/** False for rows that never scroll the view. */
	readonly reveal?: boolean;
	/** The container that holds the cell, set on its first render. */
	container?: Container;
	/** Height of the component's last render; undefined until it renders once. */
	height?: number;
	/** Set when the rows are new or grew since the last frame. */
	needsReveal: boolean;
	/** True once closed or ended by its cell leaving the transcript. */
	ended: boolean;
}

/** The live fullscreen TUI that draws the attachments. */
export interface AttachHost {
	readonly tui: TuiAltScreen;
}

/** One attached row set inserted into a container's child lines. */
interface Row {
	index: number;
	attachment: Attachment;
	lines: readonly string[];
}

/** The wrapped record last returned for a container, and the inputs it was built from. */
interface Wrapped {
	base: ChildLinesRecord;
	rows: readonly Row[];
	record: ChildLinesRecord;
}

interface AttachState {
	/** By cell, or by the attachment itself for one in a slot. */
	attachments: Map<object, Attachment>;
	/** Each container's own child lines, before attachment rows were inserted. */
	base: WeakMap<object, ChildLinesRecord>;
	/** The wrapped record last returned for each container. */
	wrapped: WeakMap<object, Wrapped>;
	host?: { owner: object; attach: AttachHost };
}

const STATE = Symbol.for("neo-pi.attach.v1");

function state(): AttachState {
	return sharedState<AttachState>(STATE, () => ({ attachments: new Map(), base: new WeakMap(), wrapped: new WeakMap() }));
}

/** For Host: register the running fullscreen TUI and its reveal callback. */
export function setAttachHost(owner: object, attach: AttachHost): void {
	state().host = { owner, attach };
}

/** For Host: remove the registration on stop, when it is still this host's. */
export function clearAttachHost(owner: object): void {
	const shared = state();
	if (shared.host?.owner !== owner) return;
	shared.host = undefined;
	for (const attachment of shared.attachments.values()) attachment.ended = true;
	shared.attachments.clear();
}

/** Every live attachment, for Focus to reveal the ones whose rows grew. */
export function liveAttachments(): readonly Attachment[] {
	return [...state().attachments.values()].filter((attachment) => !attachment.ended);
}

/**
 * Every set of rows attached to a cell now, whichever extension attached it. Ask before taking a cell
 * out of the transcript: that ends what is attached to it.
 */
export function attachments(): readonly AttachedRows[] {
	return liveAttachments().map(({ cell, component, slot }) => ({ cell, component, slot }));
}

const NOOP_HANDLE: AttachHandle = { close() {} };

/**
 * Draw `component`'s rows directly below `cell` in the transcript, at the transcript's width.
 * Returns a handle whose `close` removes the rows; closing twice does nothing. Attaching to the
 * same cell and slot again replaces the earlier attachment, and its handle's `close` then does nothing.
 * Attachments on different cells coexist. The attachment ends when `cell` leaves the transcript.
 * Outside fullscreen this does nothing.
 */
export function attachBelow(cell: Component, component: Component, options: AttachOptions = {}): AttachHandle {
	const shared = state();
	const host = shared.host?.attach;
	if (!host || host.tui.mode !== "fullscreen") return NOOP_HANDLE;
	// pi-tui before 1.11 has no `renderChildLines`: nothing would draw the rows.
	if (!ensurePatch()) return NOOP_HANDLE;
	const { slot, reveal = true } = options;
	const previous = slot === undefined ? shared.attachments.get(cell) : [...shared.attachments.values()].find((each) => each.cell === cell && each.slot === slot);
	if (previous) end(previous, false);
	const attachment: Attachment = { cell, component, slot, reveal, needsReveal: reveal, ended: false };
	shared.attachments.set(keyOf(attachment), attachment);
	host.tui.requestRender();
	return {
		close() {
			end(attachment, true);
		},
	};
}

const keyOf = (attachment: Attachment): object => (attachment.slot === undefined ? attachment.cell : attachment);

function end(attachment: Attachment, repaint: boolean): void {
	if (attachment.ended) return;
	attachment.ended = true;
	const shared = state();
	const key = keyOf(attachment);
	if (shared.attachments.get(key) === attachment) shared.attachments.delete(key);
	if (repaint) shared.host?.attach.tui.requestRender();
}

/** No slot first, then by name. */
function compareSlots(one = "", other = ""): number {
	return one < other ? -1 : one > other ? 1 : 0;
}

let patched = false;

function ensurePatch(): boolean {
	if (patched) return true;
	patched =
		patch(containerRenderChildLines, {
			owner: "neo-pi.attach",
			order: 0,
			around(next, width) {
				const container = this as Container;
				const shared = state();
				const previousBase = shared.base.get(container);
				if (previousBase !== undefined) setChildLines(container, previousBase);
				const base = next(width);
				if (shared.attachments.size === 0) {
					shared.base.delete(container);
					shared.wrapped.delete(container);
					return base;
				}
				const entries = base.entries;
				if (entries === undefined) return base;
				const rows: Row[] = [];
				for (const attachment of [...shared.attachments.values()]) {
					if (attachment.ended) continue;
					if (attachment.container !== undefined && attachment.container !== container) continue;
					const index = base.children.findIndex((child) => holds(child, attachment.cell));
					if (index < 0) {
						if (attachment.container === container) end(attachment, false);
						continue;
					}
					attachment.container = container;
					const lines = attachment.component.render(width);
					if (lines.length !== attachment.height) attachment.needsReveal = attachment.reveal !== false;
					attachment.height = lines.length;
					rows.push({ index, attachment, lines });
				}
				if (rows.length === 0) {
					shared.base.delete(container);
					shared.wrapped.delete(container);
					return base;
				}
				rows.sort((a, b) => a.index - b.index || compareSlots(a.attachment.slot, b.attachment.slot));
				const cached = shared.wrapped.get(container);
				if (cached !== undefined && cached.base === base && sameRows(cached.rows, rows)) {
					setChildLines(container, cached.record);
					return cached.record;
				}
				const children: Component[] = [];
				const out: ChildLinesEntry[] = [];
				let at = 0;
				for (let index = 0; index < base.children.length; index++) {
					children.push(base.children[index]);
					out.push(entries[index]);
					while (at < rows.length && rows[at].index === index) {
						children.push(rows[at].attachment.component);
						out.push({ kind: "lines", lines: rows[at].lines });
						at++;
					}
				}
				type ChildLinesCtor = new (width: number, children: readonly Component[], entries: readonly ChildLinesEntry[]) => ChildLinesRecord;
				const Ctor = (base as unknown as { constructor: ChildLinesCtor }).constructor;
				const wrapped = new Ctor(width, children, out);
				shared.base.set(container, base);
				shared.wrapped.set(container, { base, rows, record: wrapped });
				setChildLines(container, wrapped);
				return wrapped;
			},
		}) !== undefined;
	return patched;
}

function setChildLines(container: Container, record: ChildLinesRecord): void {
	(container as unknown as { childLines?: ChildLinesRecord }).childLines = record;
}

interface Nested {
	children?: Component[];
	child?: Component;
}

/** The single child a wrapper draws (pi's `MouseRegion`), or undefined for a component with children. */
function wrappedChild(component: Component): Component | undefined {
	const { children, child } = component as Nested;
	return children === undefined ? child : undefined;
}

/** Whether a container entry is `cell` itself or a single-child wrapper that holds it. */
function holds(entry: Component, cell: Component): boolean {
	for (let current: Component | undefined = entry; current !== undefined; current = wrappedChild(current)) {
		if (current === cell) return true;
	}
	return false;
}

/** Whether two row sets insert the same attachments at the same places with the same lines. */
function sameRows(one: readonly Row[], other: readonly Row[]): boolean {
	if (one.length !== other.length) return false;
	for (let index = 0; index < one.length; index++) {
		if (one[index].index !== other[index].index) return false;
		if (one[index].attachment !== other[index].attachment) return false;
		if (one[index].lines !== other[index].lines) return false;
	}
	return true;
}

