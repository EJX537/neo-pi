/**
 * The images the viewer shows: those of the current session branch, and which of them an inline
 * image on screen is. Reads only; the session is left as it is.
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Image, visibleWidth } from "@earendil-works/pi-tui";
import type { ImageInternals, LayoutBoxInternals } from "../patch/targets.ts";

export interface SessionImage {
	/** The source as the session holds it, base64. */
	data: string;
	mimeType: string;
	/** Set for an image of a tool result. */
	toolCallId?: string;
}

interface Block {
	type: string;
	data?: string;
	mimeType?: string;
}

/** The images of tool results and user messages on the current branch, in session order. */
export function sessionImages(ctx: ExtensionContext): SessionImage[] {
	const images: SessionImage[] = [];
	for (const entry of ctx.sessionManager.getBranch()) {
		if (entry.type !== "message") continue;
		const message = entry.message as { role: string; content?: string | Block[]; toolCallId?: string };
		if ((message.role !== "toolResult" && message.role !== "user") || !Array.isArray(message.content)) continue;
		for (const block of message.content) {
			if (block.type === "image" && block.data && block.mimeType) images.push({ data: block.data, mimeType: block.mimeType, toolCallId: message.toolCallId });
		}
	}
	return images;
}

/** The kitty id of the image that covers the cell, read from the rows of the painted frame. */
export function imageIdAt(screen: readonly string[], x: number, y: number): number | undefined {
	for (let row = y; row >= 0; row--) {
		const line = screen[row] ?? "";
		if (!line.includes("\x1b_G")) continue;
		for (const match of line.matchAll(/\x1b_G([^;\x1b]*);/g)) {
			const keys = new Map(match[1].split(",").map((pair) => pair.split("=") as [string, string]));
			const id = Number(keys.get("i"));
			if (!id || row + Number(keys.get("r") ?? 1) <= y) continue;
			const column = visibleWidth(line.slice(0, match.index));
			if (x >= column && x < column + Number(keys.get("c") ?? 0)) return id;
		}
	}
	return undefined;
}

/** An inline image on screen: its source, and the tool call of the component that drew it. */
interface Drawn {
	data: string;
	toolCallId?: string;
}

/** The first image at or below `component` that `wanted` takes. */
function findImage(component: object, wanted: (image: Image) => boolean, seen = new Set<object>(), toolCallId?: string): Drawn | undefined {
	if (seen.has(component)) return undefined;
	seen.add(component);
	const node = component as { toolCallId?: unknown; children?: unknown };
	const call = typeof node.toolCallId === "string" ? node.toolCallId : toolCallId;
	// Outside `render`, `base64Data` is the source: the downscale layer lends the small copy only there.
	if (component instanceof Image) return wanted(component) ? { data: (component as unknown as ImageInternals).base64Data, toolCallId: call } : undefined;
	if (!Array.isArray(node.children)) return undefined;
	for (const child of node.children) {
		const found = findImage(child as object, wanted, seen, call);
		if (found) return found;
	}
	return undefined;
}

/**
 * Where a drawn image is in `images`. Two tools can return the same bytes, so the tool call above
 * the component decides; without one, the latest image with these bytes does. Undefined for an
 * image of no session entry.
 */
function indexOfDrawn(found: Drawn | undefined, images: readonly SessionImage[]): number | undefined {
	if (!found) return undefined;
	const own = images.findIndex((image) => image.toolCallId === found.toolCallId && image.data === found.data);
	const index = own >= 0 ? own : images.findLastIndex((image) => image.data === found.data);
	return index >= 0 ? index : undefined;
}

/** The index in `images` of the inline image with the kitty id `id`. */
export function imageIndexOf(root: LayoutBoxInternals, id: number, images: readonly SessionImage[]): number | undefined {
	const seen = new Set<object>();
	const search = (box: LayoutBoxInternals): Drawn | undefined => {
		const found = findImage(box.component, (image) => image.getImageId() === id, seen);
		if (found) return found;
		for (const child of box.children) {
			const inner = search(child);
			if (inner) return inner;
		}
		return undefined;
	};
	return indexOfDrawn(search(root), images);
}

/**
 * The index of the first inline image a cell draws, with the session's images it is in. The session
 * is read only for a cell that draws one.
 */
export function firstImageOf(cell: object, ctx: ExtensionContext): { images: SessionImage[]; index: number } | undefined {
	const found = findImage(cell, () => true);
	if (!found) return undefined;
	const images = sessionImages(ctx);
	const index = indexOfDrawn(found, images);
	return index === undefined ? undefined : { images, index };
}
