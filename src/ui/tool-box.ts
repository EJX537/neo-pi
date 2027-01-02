/**
 * pi's own tool-cell frame, for entries pi draws without one, with the rail column in front
 * (`rail.ts`), blank without a painter. A cell that lays its rows out as text uses `tool-frame.ts`.
 */

import { Box, type Component, type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import { boxOffset } from "../copy/box.ts";
import { SELECTION_COLUMNS, SELECTION_OFFSET } from "../copy/protocol/keys.ts";
import type { ContentColumns, RowOffset } from "../copy/protocol/index.ts";
import { outputPad } from "./output-pad.ts";
import { rail } from "./rail.ts";
import { type FrameTheme, type FrameTone, toneOf } from "./tool-frame.ts";

const RAIL_WIDTH = 1;

/** pi's `Box` one column narrower, behind the rail. Its tone is read on every draw. */
class RailedBox extends Box {
	private background: string | undefined;
	private railed = false;
	private drawn: { rows: readonly string[]; rail: string; lines: string[] } | undefined;

	constructor(
		private readonly theme: FrameTheme,
		private readonly tone: () => FrameTone,
	) {
		super(outputPad(), 1);
	}

	override render(width: number): readonly string[] {
		const tone = this.tone();
		if (tone.bg !== this.background) {
			this.background = tone.bg;
			this.setBgFn((text) => this.theme.bg(tone.bg, text));
		}
		this.railed = width > RAIL_WIDTH;
		if (!this.railed) return super.render(width);
		const rows = super.render(width - RAIL_WIDTH);
		const column = rail(this.theme, tone);
		if (this.drawn?.rows !== rows || this.drawn.rail !== column) this.drawn = { rows, rail: column, lines: rows.map((row) => column + row) };
		return this.drawn.lines;
	}

	override handleMouse(event: TuiMouseEvent): ReturnType<Box["handleMouse"]> {
		if (!this.railed) return super.handleMouse(event);
		return super.handleMouse({ ...event, x: event.x - RAIL_WIDTH, width: event.width - RAIL_WIDTH });
	}

	[SELECTION_OFFSET](line: number): RowOffset | undefined {
		const at = boxOffset.call(this, line);
		return at && { ...at, left: at.left + (this.railed ? RAIL_WIDTH : 0) };
	}

	/** The blank padding rows hold no content, although the rail makes them not blank. */
	[SELECTION_COLUMNS](line: number, rendered: readonly string[]): ContentColumns | undefined {
		if (boxOffset.call(this, line)) return undefined;
		const end = visibleWidth(rendered[line] ?? "");
		return { first: end, end };
	}
}

/**
 * `children` in a box like pi's tool cells: the rail column, `outputPad` columns each side, a blank
 * row above and below, and the background of the state. `state` is whether the call failed, or a
 * function that gives the tone for an entry whose state still changes; it runs on every draw.
 */
export function toolBox(theme: FrameTheme, state: boolean | (() => FrameTone), ...children: Component[]): Box {
	const box = new RailedBox(theme, typeof state === "function" ? state : () => toneOf(false, state));
	for (const child of children) box.addChild(child);
	return box;
}
