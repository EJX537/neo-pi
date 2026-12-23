/**
 * Rows a reader opens one item at a time with a click. A closed item is one row; an open item
 * keeps its head and draws its body under it, and a click on either closes it.
 *
 *   ▸ f3    :8   return x + 3 → return x * 3   ±1
 *   ▾ f20   :59  2 changed rows                 +2 −1
 *       58 │ def f20(x):
 *       59 │     return x + 20
 *
 * The caller builds the head and the body, so the component knows nothing about what a row
 * means. The caller also owns the open set, so it can keep it in pi's render state and the open
 * items survive the rebuild pi does whenever a tool result changes.
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import {
	type Component,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	visibleWidth,
} from "@earendil-works/pi-tui";
import type { ContentColumns } from "../copy/protocol/index.ts";

/** Columns a head row spends on its caret before the head text: the caret and a space. */
export const FOLD_MARK_WIDTH = 2;

/**
 * One row a fold draws under its head: its text, and the columns of that text that hold content.
 * A row that holds none (a bar, a hint) leaves `content` out, and a copy takes nothing from it.
 */
export interface FoldRow {
	text: string;
	content?: ContentColumns;
}

/** One row an item is folded into, and the rows it opens to. */
export interface FoldItem {
	/** Identity of the item in the caller's open set. */
	key: string;
	/** The row the item shows closed, built at the content width. */
	head(width: number): string;
	/** The rows the item shows open, built at the content width on first open; a row is its text or the text with its columns. */
	body(width: number): readonly (string | FoldRow)[];
}

/**
 * A component that opens and closes the foldable items it draws, one row at a time. A click and a
 * key both come here, so the two always agree; an owner that keeps its open set (a bash outline)
 * implements it too, and shifts the row into its list.
 */
interface FoldTarget {
	/** Toggle the item on `row`, counted in this component's own rows. True when an item was there. */
	toggleAt(row: number): boolean;
	/** The rows of the item drawn on `row`, its head and its open body. Without it, no item lights under the pointer. */
	itemAt?(row: number): FoldRows | undefined;
}

/** The rows one item takes, counted in the component's own rows. */
export interface FoldRows {
	top: number;
	height: number;
}

/** Whether `component` toggles its foldable items itself. */
export function isFoldTarget(component: Component): component is Component & FoldTarget {
	return typeof (component as Partial<FoldTarget>).toggleAt === "function";
}

/**
 * A list of foldable items. Body rows sit two columns in, under the caret, so an open item reads
 * as belonging to its head. Head and body rows are given the width left after those columns.
 */
export class FoldList implements Component, FoldTarget {
	private cachedWidth: number | undefined;
	private cachedLines: string[] | undefined;
	/** Row of each head, to the index of its item. */
	private headRows = new Map<number, number>();
	/** Row of each body row, to its item and its row in that item's body. */
	private bodyRows = new Map<number, { item: number; row: number }>();
	private bodies = new Map<number, readonly FoldRow[]>();
	private bodiesWidth: number | undefined;

	constructor(
		private readonly items: readonly FoldItem[],
		private readonly open: Set<string>,
		private readonly theme: Pick<Theme, "fg">,
	) {}

	render(width: number): string[] {
		if (this.cachedLines && this.cachedWidth === width) return this.cachedLines;
		const contentWidth = width - FOLD_MARK_WIDTH;
		const lines: string[] = [];
		const headRows = new Map<number, number>();
		const bodyRows = new Map<number, { item: number; row: number }>();
		if (contentWidth > 0) {
			for (const [index, item] of this.items.entries()) {
				const open = this.open.has(item.key);
				headRows.set(lines.length, index);
				lines.push(`${this.theme.fg("dim", open ? "▾" : "▸")} ${item.head(contentWidth)}`);
				if (open) {
					for (const [row, folded] of this.bodyOf(item, index, contentWidth).entries()) {
						bodyRows.set(lines.length, { item: index, row });
						lines.push(`${" ".repeat(FOLD_MARK_WIDTH)}${folded.text}`);
					}
				}
			}
		}
		this.cachedWidth = width;
		this.cachedLines = lines;
		this.headRows = headRows;
		this.bodyRows = bodyRows;
		return lines;
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.type !== "click" || event.button !== "left") return undefined;
		return this.toggleAt(event.y) ? { handled: true } : undefined;
	}

	/** The rows of the item last drawn on `row`: its head, and its body while it is open. */
	itemAt(row: number): FoldRows | undefined {
		const item = this.indexAt(row);
		if (item === undefined) return undefined;
		// Heads are recorded in row order, so the item ends where the next head starts.
		let top = 0;
		for (const [head, index] of this.headRows) {
			if (index === item) top = head;
			else if (index > item) return { top, height: head - top };
		}
		return { top, height: (this.cachedLines?.length ?? top) - top };
	}

	/** The index of the item last drawn on `row`, by its head or by a row of its body. */
	private indexAt(row: number): number | undefined {
		return this.headRows.get(row) ?? this.bodyRows.get(row)?.item;
	}

	/** Flip the item drawn on `row`, so a row of an open body closes it. False on a row that holds no item. */
	toggleAt(row: number): boolean {
		const index = this.indexAt(row);
		const key = index === undefined ? undefined : this.items[index]?.key;
		if (key === undefined) return false;
		if (!this.open.delete(key)) this.open.add(key);
		this.invalidate();
		return true;
	}

	invalidate(): void {
		this.cachedWidth = undefined;
		this.cachedLines = undefined;
		this.headRows.clear();
		this.bodyRows.clear();
		this.bodies.clear();
		this.bodiesWidth = undefined;
	}

	/**
	 * The columns of the row last drawn at `row` that hold content: the head's text past the
	 * caret that opens it, or a body row's own columns past the fold's indent. Undefined on a row
	 * the list holds no content for.
	 */
	columns(row: number): ContentColumns | undefined {
		const line = this.cachedLines?.[row];
		if (line === undefined) return undefined;
		if (this.headRows.has(row)) return { first: FOLD_MARK_WIDTH, end: visibleWidth(line) };
		const place = this.bodyRows.get(row);
		const content = place && this.bodies.get(place.item)?.[place.row]?.content;
		if (!content) return undefined;
		return { first: FOLD_MARK_WIDTH + content.first, end: FOLD_MARK_WIDTH + content.end };
	}

	/** Bodies belong to one width, so a width change drops the ones built for the last. */
	private bodyOf(item: FoldItem, index: number, width: number): readonly FoldRow[] {
		if (this.bodiesWidth !== width) {
			this.bodies.clear();
			this.bodiesWidth = width;
		}
		const built = this.bodies.get(index);
		if (built) return built;
		const body = item.body(width).map((row) => (typeof row === "string" ? { text: row } : row));
		this.bodies.set(index, body);
		return body;
	}
}
