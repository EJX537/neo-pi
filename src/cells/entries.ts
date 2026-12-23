/**
 * The session entry behind a transcript cell.
 *
 * pi sets `messageId` on the components it rebuilds from the session; a message added live has
 * none, so the layer on `addMessageToChat` records the message object it was built from, and
 * `entryOf` resolves that object through the session manager's entries.
 *
 * A block inside a message, or a tool cell, maps to the entry of the message that owns it: the
 * message component above the block, and the assistant message that holds the tool call. A bash
 * execution cell maps to its `bashExecution` entry, by its recorded id on a rebuild, or by its
 * place among the same command's cells and entries when it is live. Every other cell returns
 * `undefined`.
 */

import {
	AssistantMessageComponent,
	BashExecutionComponent,
	BranchSummaryMessageComponent,
	CompactionSummaryMessageComponent,
	CustomMessageComponent,
	type SessionEntry,
	SkillInvocationMessageComponent,
	ToolExecutionComponent,
	UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { interactiveMode } from "../patch/interactive.ts";
import { chatRecord } from "../patch/messages.ts";

interface Fields {
	messageId?: unknown;
	lastMessage?: unknown;
	message?: unknown;
	toolCallId?: unknown;
	command?: unknown;
}

interface ChatMessage {
	role?: unknown;
	content?: unknown;
	customType?: unknown;
	display?: unknown;
	details?: unknown;
	summary?: unknown;
	tokensBefore?: unknown;
}

interface Nested {
	children?: Component[];
	child?: Component;
}

/** The parts of pi's session manager that resolve a message or a bash cell to an entry. */
interface SessionLookup {
	getEntries(): SessionEntry[];
	getBranch?(): SessionEntry[];
	buildContextEntries?(): SessionEntry[];
}

/** The private `InteractiveMode` fields this lookup reads. */
interface ChatHost {
	chatContainer?: Component;
	sessionManager?: SessionLookup;
}

const OWNER_CLASSES = [
	UserMessageComponent,
	AssistantMessageComponent,
	CustomMessageComponent,
	SkillInvocationMessageComponent,
	BranchSummaryMessageComponent,
	CompactionSummaryMessageComponent,
	BashExecutionComponent,
	ToolExecutionComponent,
];

const ownsEntry = (component: Component): boolean => OWNER_CLASSES.some((cls) => component instanceof cls);

const host = (): ChatHost | undefined => interactiveMode() as unknown as ChatHost | undefined;

/** The entry id kept on the component, or recorded by the `addMessageToChat` layer. */
function keptId(component: Component): string | undefined {
	const own = (component as unknown as Fields).messageId;
	if (typeof own === "string" && own !== "") return own;
	const recorded = chatRecord(component)?.messageId;
	if (typeof recorded === "string" && recorded !== "") return recorded;
	return undefined;
}

/** The path from `root` down to `target`, when `target` is inside it. */
function pathTo(root: Component, target: Component): Component[] | undefined {
	if (root === target) return [root];
	const { children, child } = root as Nested;
	const next = children && children.length > 0 ? children : child ? [child] : [];
	for (const node of next) {
		const found = pathTo(node, target);
		if (found) return [root, ...found];
	}
	return undefined;
}

/** The nearest component at or above `cell` that an entry can come from. */
function ownerOf(cell: Component, mode: ChatHost | undefined): Component | undefined {
	const root = mode?.chatContainer;
	if (root) {
		const path = pathTo(root, cell);
		if (path) {
			for (let index = path.length - 1; index >= 0; index--) if (ownsEntry(path[index])) return path[index];
			return undefined;
		}
	}
	return ownsEntry(cell) ? cell : undefined;
}

/** The transcript component that `cell` is, or is a block of. */
export const cellOwner = (cell: Component): Component | undefined => ownerOf(cell, host());

/**
 * The component that draws in the chat now what `owner` drew before pi rebuilt the chat: the same
 * tool call, or the same session entry.
 */
export function rebuiltOwner(owner: Component): Component | undefined {
	const root = host()?.chatContainer;
	if (root === undefined) return undefined;
	const call = (owner as unknown as Fields).toolCallId;
	const id = typeof call === "string" ? undefined : entryOf(owner);
	if (typeof call !== "string" && id === undefined) return undefined;
	const find = (component: Component): Component | undefined => {
		if (ownsEntry(component)) {
			const same = id === undefined ? (component as unknown as Fields).toolCallId === call : keptId(component) === id;
			return same ? component : undefined;
		}
		const { children, child } = component as Nested;
		for (const next of children ?? (child ? [child] : [])) {
			const found = find(next);
			if (found) return found;
		}
		return undefined;
	};
	return find(root);
}

/** Whether `component` is `target` or holds it. */
export const holdsComponent = (component: Component, target: Component): boolean => pathTo(component, target) !== undefined;

/** The active branch entries, as pi draws them. */
function activeEntries(manager: SessionLookup | undefined): SessionEntry[] | undefined {
	if (!manager) return undefined;
	return manager.buildContextEntries?.() ?? manager.getBranch?.() ?? manager.getEntries();
}

function one(entries: readonly SessionEntry[]): SessionEntry | undefined {
	return entries.length === 1 ? entries[0] : undefined;
}

/** The entry `message` came from, by identity or by the fields a live message is stored under. */
function entryOfMessage(message: ChatMessage, entries: readonly SessionEntry[]): string | undefined {
	const direct = entries.find((entry) => entry.type === "message" && (entry.message as unknown) === message);
	if (direct) return direct.id;
	if (message.role === "custom") {
		return one(
			entries.filter(
				(entry) =>
					entry.type === "custom_message" &&
					entry.customType === message.customType &&
					entry.content === message.content &&
					entry.display === message.display &&
					entry.details === message.details,
			),
		)?.id;
	}
	if (message.role === "compactionSummary") {
		return one(entries.filter((entry) => entry.type === "compaction" && entry.summary === message.summary && entry.tokensBefore === message.tokensBefore))?.id;
	}
	if (message.role === "branchSummary") {
		return one(entries.filter((entry) => entry.type === "branch_summary" && entry.summary === message.summary))?.id;
	}
	return undefined;
}

/** The message object a message component draws, when it or its record holds one. */
function messageOf(owner: Component): ChatMessage | undefined {
	const fields = owner as unknown as Fields;
	if (owner instanceof AssistantMessageComponent) return fields.lastMessage as ChatMessage | undefined;
	if (owner instanceof CustomMessageComponent || owner instanceof CompactionSummaryMessageComponent || owner instanceof BranchSummaryMessageComponent) {
		return fields.message as ChatMessage | undefined;
	}
	return chatRecord(owner)?.message;
}

/** The assistant entry that holds the tool call `cell` draws. */
function toolEntry(cell: ToolExecutionComponent, entries: readonly SessionEntry[]): string | undefined {
	const id = (cell as unknown as Fields).toolCallId;
	if (typeof id !== "string") return undefined;
	for (const entry of entries) {
		if (entry.type !== "message" || entry.message.role !== "assistant") continue;
		if (entry.message.content.some((part) => part.type === "toolCall" && part.id === id)) return entry.id;
	}
	return undefined;
}

/** Every bash execution cell under `root`, in transcript order. */
function bashCells(root: Component): BashExecutionComponent[] {
	const found: BashExecutionComponent[] = [];
	const walk = (node: Component): void => {
		if (node instanceof BashExecutionComponent) found.push(node);
		const { children, child } = node as Nested;
		const next = children && children.length > 0 ? children : child ? [child] : [];
		for (const each of next) walk(each);
	};
	walk(root);
	return found;
}

/** The bash execution entry for `cell`, by its place among the same command's cells and entries. */
function bashEntry(cell: BashExecutionComponent, entries: readonly SessionEntry[], mode: ChatHost | undefined): string | undefined {
	const command = (cell as unknown as Fields).command;
	if (typeof command !== "string") return undefined;
	const cells = (mode?.chatContainer ? bashCells(mode.chatContainer) : [cell]).filter(
		(other) => (other as unknown as Fields).command === command,
	);
	const at = cells.indexOf(cell);
	const matches = entries.filter(
		(entry) => entry.type === "message" && entry.message.role === "bashExecution" && entry.message.command === command,
	);
	if (at < 0 || cells.length !== matches.length) return undefined;
	return matches[at].id;
}

/**
 * The id of the session entry behind `cell`, or `undefined` when no entry can be told.
 *
 * A message cell carries pi's `messageId` when pi rebuilt it from the session, or resolves through
 * the message object recorded by `addMessageToChat`. A block inside a message resolves through the
 * message that owns it; a tool cell resolves through the assistant message that holds its call;
 * a bash execution cell resolves through its `bashExecution` entry. Any other component returns
 * `undefined`.
 */
export function entryOf(cell: Component): string | undefined {
	const mode = host();
	const owner = ownerOf(cell, mode);
	if (!owner) return undefined;
	const kept = keptId(owner);
	if (kept !== undefined) return kept;
	const manager = mode?.sessionManager;
	const entries = activeEntries(manager);
	if (!entries) return undefined;
	// A call id names one entry, so it is safe to look for it in what a compaction left out of the
	// context. A bash cell is told by its place: there, a new cell would match an old run.
	if (owner instanceof ToolExecutionComponent) return toolEntry(owner, entries) ?? toolEntry(owner, manager?.getBranch?.() ?? []);
	if (owner instanceof BashExecutionComponent) return bashEntry(owner, entries, mode);
	const message = messageOf(owner);
	return message === undefined ? undefined : entryOfMessage(message, entries);
}
