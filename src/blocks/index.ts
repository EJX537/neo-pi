/**
 * The block hook: one layer on `AssistantMessageComponent.updateContent` lets an extension replace
 * part of a reply. See `docs/cells.md` for blocks and splitters.
 */

export { installBlockCells } from "./cells.ts";
export { type CodeBlockSource, type CodeBlockView, type CodeRenderer, registerCodeRenderer } from "./code.ts";
export { installBlocks } from "./layer.ts";
export { markdownFields, type MarkdownFields } from "./markdown.ts";
export { blockSplitters, type BlockRequest, type BlockSplitter, registerBlockSplitter } from "./registry.ts";
