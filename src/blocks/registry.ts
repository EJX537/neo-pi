/**
 * The block splitters registered by extensions, and the order they run in.
 *
 * A splitter replaces `Markdown` children of an assistant message with blocks of its own. It is
 * handed each child in turn, highest `priority` first, and leaves the children it does not own as
 * Markdown for the splitters after it.
 *
 * The list lives on `globalThis`; see docs/architecture.md, "State on globalThis".
 */

import type { Component, Markdown } from "@earendil-works/pi-tui";
import { sharedState } from "../core/global.ts";
import type { AssistantInternals } from "../patch/targets.ts";

/** What a splitter is handed for one `Markdown` child of an assistant message. */
export interface BlockRequest {
	/** The message being rebuilt, after pi filled in its `contentContainer` and `isStreaming`. */
	readonly component: AssistantInternals;
	/**
	 * The child `Markdown`. pi reuses it across the message's streamed updates, so key reused
	 * blocks on it: a `WeakMap` of `Markdown` to blocks survives every update of the message.
	 */
	readonly markdown: Markdown;
}

/** Replaces `Markdown` children of assistant messages with blocks of its own. */
export interface BlockSplitter {
	/** One splitter per id: registering the same id again replaces it in place, so a reload does not stack. */
	readonly id: string;
	/** Higher runs first, so a later splitter sees the children the earlier ones left. Default 0. */
	readonly priority?: number;
	/**
	 * The blocks to draw where `block.markdown` was, in order, or undefined to leave the child
	 * alone. The hook puts one `Spacer` between them. Returned Markdown children are offered to
	 * the splitters after this one; its own are not.
	 */
	split(block: BlockRequest): Component[] | undefined;
	/** Called once when a throw from `split` drops this splitter. Defaults to the recorded log. */
	readonly onError?: (error: unknown) => void;
}

interface Registry {
	splitters: Map<string, BlockSplitter>;
}

const REGISTRY = Symbol.for("neo-pi.blocks.registry");

function registry(): Registry {
	return sharedState<Registry>(REGISTRY, () => ({ splitters: new Map() }));
}

/**
 * Split assistant messages with `splitter` from now on. The returned function removes it again,
 * leaving the blocks of the splitters that stay.
 */
export function registerBlockSplitter(splitter: BlockSplitter): () => void {
	// A replaced id keeps its place, so a reload does not reorder equal priorities.
	registry().splitters.set(splitter.id, splitter);
	return () => dropBlockSplitter(splitter);
}

/** The registered splitters, highest priority first; equal priorities keep registration order. */
export function blockSplitters(): readonly BlockSplitter[] {
	return [...registry().splitters.values()].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
}

/** Remove `splitter`, unless a reloaded copy has replaced it. */
export function dropBlockSplitter(splitter: BlockSplitter): void {
	const { splitters } = registry();
	if (splitters.get(splitter.id) === splitter) splitters.delete(splitter.id);
}
