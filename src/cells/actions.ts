/**
 * Actions offered for each kind of cell. The cells are pi's built-in transcript components;
 * their content lives in private fields, so the views below name exactly the fields read.
 *
 * The `code` and `table` kinds are the blocks neo-pi draws itself: the table block it splits out
 * (`blocks/table.ts`), and the code block an extension supplies through `registerCodeRenderer`
 * (`neo-pi-code-cell` does). What a code block runs comes from the extension that runs it, which
 * adds it to the `code` kind with `registerCellAction` (dynamic-bash-cell's `run.ts`): a run appends an
 * entry to the chat. A kind's actions are the additions, then the copies its cells offer; the `tool`
 * kind has no copies of its own, so a tool cell offers only what an extension adds to it.
 */

import { copyToClipboard } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { tsvField } from "../copy/protocol/index.ts";
import type { CellAction } from "./registry.ts";
import { sharedState } from "../core/global.ts";

export type CellKind = "user" | "assistant" | "tool" | "custom" | "code" | "table";

type TextBlock = { type: string; text?: string };

interface UserCell {
	text: string;
}

interface AssistantCell {
	lastMessage?: { content: TextBlock[] };
}

interface CodeCell {
	code: string;
	lang: string;
}

interface TableCell {
	data: { raw: string; header: string[]; rows: string[][] };
}

interface CustomCell {
	message: { content: string | TextBlock[] };
}

export interface CopyTarget {
	/** The action id, which names the command that runs it. */
	id: string;
	label: string;
	/**
	 * The text to copy, built when the action runs. Whether a cell offers an action at all is asked
	 * when a right-click needs a menu (`actions/hover.ts`), so building a table's Markdown, TSV and CSV
	 * text there would make every right-click expensive.
	 */
	text: () => string;
}

/** A copy a kind may offer, and whether its cell has the text for it, read without building that text. */
interface Candidate {
	id: string;
	label: string;
	text: () => string;
	offered: boolean;
}

/** The action one cell of a kind offers, without its id: the registration names it. */
type ActionFactory = (cell: Component) => Omit<CellAction, "id"> | undefined;

/** Kind → action id → the action its cells offer. */
type Additions = Map<string, Map<string, ActionFactory>>;

const ADDITIONS = Symbol.for("neo-pi.cells.actions");

function additions(): Additions {
	return sharedState<Additions>(ADDITIONS, () => new Map());
}

/**
 * Add an action to a cell kind, from an extension that does not draw the kind. It comes before the
 * kind's own copies, and carries the id given here: an extension that wants a key for it registers
 * the command `cell.<id>` through neo-pi's api.
 *
 * Registering the same id again replaces the action in place, so a reload re-registers rather than
 * stacking. The returned function removes it while it is still the one registered.
 */
export function registerCellAction(kind: string, id: string, action: ActionFactory): () => void {
	const all = additions();
	const ofKind = all.get(kind) ?? new Map<string, ActionFactory>();
	all.set(kind, ofKind);
	ofKind.set(id, action);
	return () => {
		if (ofKind.get(id) !== action) return;
		ofKind.delete(id);
		if (ofKind.size === 0) all.delete(kind);
	};
}

/** What extensions added to `kind`, for one cell of it. */
function addedActions(kind: string, cell: Component): CellAction[] {
	const actions: CellAction[] = [];
	for (const [id, action] of additions().get(kind) ?? []) {
		const made = action(cell);
		if (made) actions.push({ ...made, id });
	}
	return actions;
}

/** What a kind's cells offer: the actions extensions registered for the kind, then the copies every cell of it offers. */
export function cellActions(kind: string, cell: Component): CellAction[] {
	return [
		...addedActions(kind, cell),
		...copyTargets(kind, cell).map(({ id, label, text }) => ({
			id,
			label,
			run: async () => {
				await copyToClipboard(text());
				return "Copied!";
			},
		})),
	];
}

/**
 * What a cell can copy, one entry per non-empty text; an empty cell offers nothing. The text is
 * built, and trimmed, only when the action runs.
 */
export function copyTargets(kind: string, cell: Component): CopyTarget[] {
	return candidates(kind, cell)
		.filter(({ offered }) => offered)
		.map(({ id, label, text }) => ({ id, label, text: () => text().trim() }));
}

/** The copies a kind offers, each with whether its cell has the text for it, before the empty ones are dropped. */
function candidates(kind: string, cell: Component): Candidate[] {
	switch (kind) {
		case "user": {
			const { text } = cell as unknown as UserCell;
			return [{ id: "copy", label: "copy", text: () => text, offered: hasText(text) }];
		}
		case "assistant": {
			const blocks = (cell as unknown as AssistantCell).lastMessage?.content ?? [];
			return [{ id: "copy", label: "copy", text: () => joinText(blocks), offered: hasBlockText(blocks) }];
		}
		case "code": {
			const { code } = cell as unknown as CodeCell;
			return [{ id: "copy", label: "copy", text: () => code, offered: hasText(code) }];
		}
		case "table": {
			const { raw, header, rows } = (cell as unknown as TableCell).data;
			const table = [header, ...rows];
			return [
				{ id: "copyMarkdown", label: "copy markdown", text: () => raw, offered: hasText(raw) },
				{
					id: "copyTsv",
					label: "copy TSV",
					text: () => table.map((row) => row.map(tsvField).join("\t")).join("\n"),
					offered: table.some((row) => row.some(hasText)),
				},
				{
					id: "copyCsv",
					label: "copy CSV",
					text: () => table.map((row) => row.map(csvField).join(",")).join("\n"),
					// A comma is not whitespace, so a row of two or more fields leaves text even when every cell is blank.
					offered: table.some((row) => row.length > 1 || row.some(hasCsvText)),
				},
			];
		}
		case "custom": {
			const { content } = (cell as unknown as CustomCell).message;
			return [
				{
					id: "copy",
					label: "copy",
					text: () => (typeof content === "string" ? content : joinText(content)),
					offered: typeof content === "string" ? hasText(content) : hasBlockText(content),
				},
			];
		}
		// A kind no built-in knows: its cells offer what extensions added to it, nothing else.
		default:
			return [];
	}
}

/** Whether a text has more than whitespace in it, which is what a trim would leave, and what `copyTargets` asks. */
function hasText(text: string | undefined): boolean {
	return text !== undefined && /\S/.test(text);
}

/** Whether a cell's text blocks hold more than whitespace, read without joining them into the copied text. */
function hasBlockText(blocks: readonly TextBlock[]): boolean {
	return blocks.some((block) => block.type === "text" && hasText(block.text));
}

/** Whether one CSV field leaves text behind once trimmed: a quoted field keeps its quotes, so a quote, comma or newline offers one. */
function hasCsvText(field: string): boolean {
	return /[",\n]/.test(field) || hasText(field);
}

function csvField(text: string): string {
	return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Same extraction as pi's `/copy`: text blocks concatenated, thinking and tool calls left out. */
function joinText(blocks: readonly TextBlock[]): string {
	return blocks.map((block) => (block.type === "text" ? (block.text ?? "") : "")).join("");
}
