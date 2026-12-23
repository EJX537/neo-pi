/**
 * Where a user message's rows sit in its text. When nothing redraws the message its `Markdown` child
 * answers for itself; when something does (a user-cell renderer's bar and marker), the message's rows are
 * matched against the Markdown's logical lines, skipping the chrome in front of them.
 */

import type { UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { Markdown } from "@earendil-works/pi-tui";
import { type RowPlaces, placeByText } from "./protocol/index.ts";
import { logicalLineUnit, logicalText } from "./markdown.ts";

/** Widest chrome before a user message's text that its rows are matched past. */
const USER_CHROME = 8;

/** Row places by rendered output; a miss is kept too, since the frame it belongs to is unchanged. */
const cache = new WeakMap<readonly string[], RowPlaces | undefined>();

export function userPlaces(this: UserMessageComponent, rendered: readonly string[]): RowPlaces | undefined {
	if (cache.has(rendered)) return cache.get(rendered);
	const markdown = this.children.find((child): child is Markdown => child instanceof Markdown);
	const text = markdown && logicalText(markdown);
	const places = text === undefined ? undefined : placeByText(rendered, text, USER_CHROME, logicalLineUnit);
	cache.set(rendered, places);
	return places;
}
