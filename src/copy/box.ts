/**
 * Where pi's `Box` rows come from. Its record of the last render (`childLines`) keeps the children's
 * rows unpadded, so a box row never matches a child's row and the copy layer's walk cannot go on
 * into it: the box pads `paddingY` blank rows above, draws each child row `paddingX` columns in and
 * pads `paddingY` blank rows below. This says so as an offset (`neo-pi/copy`'s `SELECTION_OFFSET`),
 * so a copy reaches the component behind a box and its children answer for their own columns. pi
 * stays unpatched.
 */

import type { Box } from "@earendil-works/pi-tui";
import { type ChildLinesRecord, childHeight, childParts } from "../patch/children.ts";
import type { RowOffset } from "./protocol/index.ts";

/** The `Box` state the offset reads. pi-tui keeps it private, as it keeps a container's `childLines`. */
interface BoxState {
	paddingX: number;
	paddingY: number;
	childLines?: ChildLinesRecord;
}

export function boxOffset(this: Box, line: number): RowOffset | undefined {
	const { paddingX, paddingY, childLines } = this as unknown as BoxState;
	const row = line - paddingY;
	if (!childLines || row < 0 || row >= childHeight(childLines)) return undefined;
	const parts = childParts(childLines);
	let top = 0;
	for (let index = 0; index < childLines.children.length; index++) {
		const part = parts[index];
		if (row < top + part.length) return { child: childLines.children[index], row: row - top, left: paddingX };
		top += part.length;
	}
	return undefined;
}
