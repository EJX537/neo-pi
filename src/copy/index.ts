/**
 * The copy layer: one pipeline behind pi's mouse drag and neo-pi's `y`, reading source text
 * rather than screen rows; see `docs/cells.md`, "The copy protocol".
 */

import { ToolExecutionComponent, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { Box, Markdown } from "@earendil-works/pi-tui";
import { boxOffset } from "./box.ts";
import { markdownPlaces } from "./markdown.ts";
import { userPlaces } from "./messages.ts";
import { SELECTION_COLUMNS, SELECTION_OFFSET, SELECTION_ROWS } from "./protocol/index.ts";
import { installSelection } from "./selection.ts";
import { installTableSelection } from "./table.ts";
import { toolCellColumns } from "./tool-cell.ts";

export {
	cellText,
	contentColumnsAt,
	contentIsCurrent,
	contentPlaceAt,
	logicalSpan,
	type Place,
	textPlaceAt,
} from "./selection.ts";

/** Puts `source` on `proto` as its method under `key`; the returned function takes it off again. */
function defineSource(proto: object, key: symbol, source: unknown): () => void {
	Object.defineProperty(proto, key, { configurable: true, value: source });
	return () => {
		// Another module copy installs over this one, and its own disposer takes that source off.
		if (Object.getOwnPropertyDescriptor(proto, key)?.value !== source) return;
		delete (proto as { [key: symbol]: unknown })[key];
	};
}

/**
 * Install the copy layer. The returned function removes it, leaving pi's own copy in place.
 *
 * A source for a class pi defines goes on its prototype under the protocol's symbol, so a
 * component that cannot declare one of its own answers as one that does.
 */
export function installCopy(): () => void {
	const disposers = [
		defineSource(Markdown.prototype, SELECTION_ROWS, markdownPlaces),
		defineSource(UserMessageComponent.prototype, SELECTION_ROWS, userPlaces),
		defineSource(Box.prototype, SELECTION_OFFSET, boxOffset),
		defineSource(ToolExecutionComponent.prototype, SELECTION_COLUMNS, toolCellColumns),
		installSelection(),
		installTableSelection(),
	];
	return () => {
		for (const dispose of disposers) dispose();
	};
}
