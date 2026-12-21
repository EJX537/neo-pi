/**
 * Where a tool cell's content sits. A renderer that draws its own frame (`renderShell: "self"`)
 * leaves pi's cell no record of a render to walk into: the rows stop there, and the cell is their
 * last word. The frame is neo-pi's (`ui/tool-frame.ts`), so its rail and the spaces around the
 * content are known, and a copy leaves them out while the caret starts on content.
 *
 * Those rows cannot declare an offset (`SELECTION_OFFSET`) instead: `frameLines` returns the frame
 * and the content as strings the renderer composed, so there is no child component that drew them.
 * A boxed cell reports nothing here: the copy layer walks through pi's `Box` (`copy/box.ts`) and
 * the components inside it answer for their own columns.
 */

import type { ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import type { ToolExecutionInternals } from "../patch/targets.ts";
import { frameContentColumns } from "../ui/tool-frame.ts";
import type { ContentColumns } from "./protocol/index.ts";

/** The columns of a self-framed tool cell's row that hold its content. */
export function toolCellColumns(this: ToolExecutionComponent, line: number, rendered: readonly string[]): ContentColumns | undefined {
	return (this as unknown as ToolExecutionInternals).selfRenderHeight > 0 ? frameContentColumns(line, rendered) : undefined;
}
