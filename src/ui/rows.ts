/**
 * Small layout components: a row with a right-hand part, a clipped child and an indented child.
 */

import { type Component, visibleWidth } from "@earendil-works/pi-tui";
import { truncate } from "./ansi.ts";

/** Narrowest `left` part a `Row` keeps before it drops `right`. */
const MIN_LEFT = 20;

/** `left` with `right` flush to the edge. `left` is cut first, and `right` goes when `left` would get under 20 columns. */
export class Row implements Component {
	constructor(
		private readonly left: string,
		private readonly right = "",
	) {}

	render(width: number): string[] {
		const right = visibleWidth(this.right) > 0 && width - visibleWidth(this.right) > MIN_LEFT ? this.right : "";
		const room = Math.max(1, width - visibleWidth(right) - (right ? 2 : 0));
		const left = truncate(this.left, room);
		if (!right) return [left];
		return [left + " ".repeat(Math.max(2, width - visibleWidth(left) - visibleWidth(right))) + right];
	}

	invalidate(): void {}
}

/** `child` cut to `max` lines, with a last line from `hint` saying how many it hides. No `max` shows every line. */
export class Clipped implements Component {
	constructor(
		private readonly child: Component,
		private readonly max: number | undefined,
		private readonly hint: (hidden: number) => string,
	) {}

	render(width: number): readonly string[] {
		const lines = this.child.render(width);
		if (this.max === undefined || lines.length <= this.max) return lines;
		return [...lines.slice(0, this.max), truncate(this.hint(lines.length - this.max), width)];
	}

	invalidate(): void {
		this.child.invalidate();
	}
}

/** `child` drawn `columns` narrower and shifted right by them. */
export class Indent implements Component {
	constructor(
		private readonly child: Component,
		private readonly columns = 2,
	) {}

	render(width: number): string[] {
		const pad = " ".repeat(this.columns);
		return this.child.render(Math.max(1, width - this.columns)).map((line) => pad + line);
	}

	invalidate(): void {
		this.child.invalidate();
	}
}
