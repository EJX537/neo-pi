/**
 * The one layer on `AssistantMessageComponent.updateContent`. pi rebuilds `contentContainer`
 * first; this then runs the registered splitters over each `Markdown` child, in priority order,
 * and replaces the children with the result. Extensions provide a splitter instead of patching
 * the method themselves.
 *
 * A splitter that throws is dropped for the rest of the process and reported once, so pi's own
 * rendering takes over instead of every message throwing. The container is written once, after
 * every splitter has run, so a failing call leaves pi's own children in place.
 *
 * The hook itself can fail too, on a pi upgrade that moves the container. pi-patch then drops the
 * layer; its `onError` records that every block is off.
 */

import { Markdown, Spacer, type Component } from "@earendil-works/pi-tui";
import { record } from "../log/index.ts";
import { patch } from "../patch/patch.ts";
import { assistantUpdateContent, type AssistantInternals } from "../patch/targets.ts";
import { blockSplitters, type BlockSplitter, dropBlockSplitter } from "./registry.ts";

/** Split assistant messages with the registered splitters. The returned function removes the layer. */
export function installBlocks(): () => void {
	const dispose = patch(assistantUpdateContent, {
		owner: "neo-pi.blocks",
		around(next, message, isStreaming) {
			next(message, isStreaming);
			splitBlocks(this);
		},
		// pi-patch drops the layer after this, so the failure is recorded once.
		onError(error) {
			record("error", "blocks", `code blocks, tables and diagrams are off: ${reasonOf(error)}`, error);
		},
	});
	return () => dispose?.();
}

function splitBlocks(component: AssistantInternals): void {
	const splitters = blockSplitters();
	if (splitters.length === 0) return;
	const container = component.contentContainer;
	if (!Array.isArray(container?.children) || typeof component.isStreaming !== "boolean") {
		throw new Error("AssistantMessageComponent internals changed");
	}

	let children: Component[] = [...container.children];
	let split = false;
	for (const splitter of splitters) {
		// Cleared when this splitter throws: it is dropped, and the children it has not reached keep
		// pi's own layout.
		let alive = true;
		const next: Component[] = [];
		for (const child of children) {
			if (!alive || !(child instanceof Markdown)) {
				next.push(child);
				continue;
			}
			let blocks: Component[] | undefined;
			try {
				blocks = splitter.split({ component, markdown: child });
			} catch (error) {
				alive = false;
				dropBlockSplitter(splitter);
				report(splitter, error);
			}
			if (!blocks) {
				next.push(child);
				continue;
			}
			split = true;
			blocks.forEach((block, index) => {
				if (index > 0) next.push(new Spacer(1));
				next.push(block);
			});
		}
		children = next;
	}

	if (!split) return;
	container.clear();
	for (const child of children) container.addChild(child);
}

function report(splitter: BlockSplitter, error: unknown): void {
	if (splitter.onError) {
		splitter.onError(error);
		return;
	}
	record("error", "blocks", `splitter ${splitter.id} disabled: ${reasonOf(error)}`, error);
}

function reasonOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
