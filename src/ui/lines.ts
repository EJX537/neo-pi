/**
 * Components that draw a list of lines once per width.
 *
 * pi re-renders the whole transcript on every frame any component requests, and one cell's
 * output can wrap to thousands of lines, so each of these keeps its lines until the width
 * changes or pi invalidates it.
 */

import { type Component, truncateToWidth } from "@earendil-works/pi-tui";
import { reopenBackground, truncate } from "./ansi.ts";

type DrawLines = (width: number) => string[];

/** Lines drawn by `draw`, kept per width. Rows wider than the width are pi's to handle. */
export class Lines implements Component {
	private cache: { width: number; lines: string[] } | undefined;

	constructor(private draw: DrawLines = () => []) {}

	/**
	 * Reuse `last` when it is a component of this very class, pointed at `draw`, or make a new one.
	 * A renderer passes pi's `context.lastComponent`, so a cell keeps one component across passes.
	 * A new component is built without arguments, so a subclass whose constructor needs one cannot call it.
	 */
	static reuse<T extends Lines>(this: new () => T, last: Component | undefined, draw: DrawLines): T {
		return (last?.constructor === this ? (last as T) : new this()).set(draw);
	}

	/** Point this component at `draw` and drop the cached lines. */
	set(draw: DrawLines): this {
		this.draw = draw;
		this.cache = undefined;
		return this;
	}

	render(width: number): string[] {
		if (this.cache?.width !== width) this.cache = { width, lines: this.finish(this.draw(width), width) };
		return this.cache.lines;
	}

	invalidate(): void {
		this.cache = undefined;
	}

	/** What a subclass does to the drawn lines before they are cached. */
	protected finish(lines: string[], _width: number): string[] {
		return lines;
	}
}

/** Lines cut to the width with "…", keeping the background they are drawn on. */
export class CutLines extends Lines {
	protected override finish(lines: string[], width: number): string[] {
		return lines.map((line) => truncate(line, width, "…"));
	}
}

/**
 * Lines cut to the width, each opening `background` (an SGR string) and opening it again after
 * every reset inside it. An empty background leaves the lines as cut.
 */
export class BandedLines extends Lines {
	constructor(
		draw: DrawLines,
		private readonly background: string,
	) {
		super(draw);
	}

	protected override finish(lines: string[], width: number): string[] {
		return lines.map((line) => {
			const cut = truncateToWidth(line, width);
			return this.background ? this.background + reopenBackground(cut, this.background) : cut;
		});
	}
}
