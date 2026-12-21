/**
 * pi's own tool-cell frame, for entries pi draws without one: custom message renderers and
 * widgets. Cells that draw their own rail use `tool-frame.ts` instead.
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import { Box, type Component } from "@earendil-works/pi-tui";
import { outputPad } from "./output-pad.ts";

/** `children` in a box like pi's tool cells: `outputPad` columns each side, a blank row above and below, the result background. */
export function toolBox(theme: Pick<Theme, "bg">, isError: boolean, ...children: Component[]): Box {
	const box = new Box(outputPad(), 1, (text: string) => theme.bg(isError ? "toolErrorBg" : "toolSuccessBg", text));
	for (const child of children) box.addChild(child);
	return box;
}
