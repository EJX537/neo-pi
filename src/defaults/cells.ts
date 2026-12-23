/**
 * The cursor in the session log. pi is not an editor, so the session moves a cursor over cells:
 * the blocks of the transcript, without having to enter a message. An assistant message counts as
 * its blocks (thinking, prose, code, table, diagram, error line); every other message, tool run
 * and status line is one cell. `j`/`k` walk them in screen order, and `l` goes down to a
 * character caret in the message (message.ts). The cursor always rests on a cell; when its cell
 * goes away, it moves to the one pi built in its place, or to the cell at the bottom of the view.
 *
 * A cell is an instance of one of pi's transcript components (messages, tool runs, custom
 * messages), or a plain component without children that shows text: pi's status lines, such
 * as the notice after `/reload`. Spacers and rules are left out. Cells are found under the
 * transcript's scroll content in screen order.
 */

import {
	AssistantMessageComponent,
	DynamicBorder,
	BashExecutionComponent,
	BranchSummaryMessageComponent,
	CompactionSummaryMessageComponent,
	CustomMessageComponent,
	SkillInvocationMessageComponent,
	ToolExecutionComponent,
	UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import { type Component, Spacer, stripTerminalSequences } from "@earendil-works/pi-tui";
import type { Command, FocusProvider, PiHost } from "../api/index.ts";
import { cellOwner, holdsComponent, rebuiltOwner } from "../cells/entries.ts";

export const SESSION = "session";

const CELL_CLASSES: (abstract new (...args: never[]) => Component)[] = [
	UserMessageComponent,
	AssistantMessageComponent,
	ToolExecutionComponent,
	BashExecutionComponent,
	CustomMessageComponent,
	SkillInvocationMessageComponent,
	BranchSummaryMessageComponent,
	CompactionSummaryMessageComponent,
];

/**
 * Transcript classes pi does not export, matched by constructor name up the prototype chain.
 * `CompactedHistoryNoticeComponent` (pi ≥1.11) is a `Box` above a live-compacted chat: without
 * this, each of its text rows would be a cell of its own.
 */
const UNEXPORTED_CELL_NAMES = new Set(["CompactedHistoryNoticeComponent"]);

function isUnexportedCell(component: Component): boolean {
	for (let proto = Object.getPrototypeOf(component); proto !== null; proto = Object.getPrototypeOf(proto)) {
		if (UNEXPORTED_CELL_NAMES.has((proto as { constructor?: { name?: string } }).constructor?.name ?? "")) return true;
	}
	return false;
}

/**
 * Whether a component's class is a cell, and whether it is chrome. Asked once per class: a frame
 * tests every component of the transcript, and the instanceof scan was most of neo-pi's own time.
 */
const KINDS = new WeakMap<object, { cell: boolean; chrome: boolean }>();

function kindOf(component: Component): { cell: boolean; chrome: boolean } {
	const ctor = (component as { constructor: object }).constructor;
	let kind = KINDS.get(ctor);
	if (kind === undefined) {
		kind = {
			cell: CELL_CLASSES.some((cls) => component instanceof cls) || isUnexportedCell(component),
			chrome: component instanceof Spacer || component instanceof DynamicBorder,
		};
		KINDS.set(ctor, kind);
	}
	return kind;
}

export const isCell = (component: Component) => kindOf(component).cell;
const isChrome = (component: Component) => kindOf(component).chrome;

interface Children {
	children?: Component[];
	child?: Component;
}

/** The transcript's scroll content: pi's document container. */
export function transcript(h: PiHost): Component | undefined {
	const view = (h.tui as unknown as { getPrimaryScrollView?: () => Children | undefined }).getPrimaryScrollView?.();
	return view?.child;
}

/** Whether `component` drew a row with text last frame. */
function showsSomething(component: Component, h: PiHost): boolean {
	if ((h.modes.contentSpan(component)?.height ?? 0) === 0) return false;
	if (isCell(component)) return true;
	const lines = (component as { lastLines?: readonly string[] }).lastLines ?? safeRender(component, h);
	return lines.some((line) => stripTerminalSequences(line).trim() !== "");
}

function safeRender(component: Component, h: PiHost): readonly string[] {
	try {
		return component.render(Math.max(1, h.tui.terminal.columns));
	} catch {
		return [];
	}
}

/** pi's `MouseRegion` (the thinking toggle) wraps a block in `child`; the block is the cell. */
const unwrap = (component: Component): Component => {
	const inner = (component as Children).child;
	return inner && (component as Children).children === undefined ? unwrap(inner) : component;
};

/**
 * The blocks of an assistant message: its `contentContainer` children that show something,
 * unwrapped, without spacers. Undefined for other cells, and for a message with fewer than two
 * blocks (it stays one cell).
 */
function blocksOf(cell: Component, h: PiHost): Component[] | undefined {
	if (!(cell instanceof AssistantMessageComponent)) return undefined;
	const container = (cell as unknown as { contentContainer?: Children }).contentContainer;
	const blocks = (container?.children ?? []).filter((c) => !isChrome(c) && showsSomething(c, h));
	return blocks.length > 1 ? blocks : undefined;
}

/** The message a cell belongs to: an assistant message for its blocks, else the cell itself. */
export function messageOf(cell: Component, h: PiHost): Component {
	const root = transcript(h);
	let found: Component = cell;
	const walk = (component: Component): boolean => {
		const children = (component as Children).children;
		if (isCell(component)) {
			if (component === cell || (blocksOf(component, h) ?? []).some((b) => b === cell || unwrap(b) === cell)) {
				found = component;
				return true;
			}
			return false;
		}
		return (children ?? []).some(walk);
	};
	if (root) walk(root);
	return found;
}

/** A container's cells, with the rows and the children they were read from. */
interface Cached {
	/** The container's `childLines` when the cells were read; undefined before its first render. */
	lines: unknown;
	children: readonly Component[];
	cells: readonly Component[];
}

const CACHED = new WeakMap<Component, Cached>();
const NO_CELLS: readonly Component[] = [];

/**
 * Each container inside a cell when the cell's blocks were read, with its rows and children then. A
 * message rebuilds its blocks as new objects that may draw the same rows, and pi then keeps every
 * `childLines` above the container that holds them: only that container's own changes.
 */
const STAMPS = new WeakMap<Component, [Component, unknown, readonly Component[]][]>();

function stampsOf(cell: Component): [Component, unknown, readonly Component[]][] {
	const stamps: [Component, unknown, readonly Component[]][] = [];
	const walk = (component: Component): void => {
		const { children, child } = component as Children;
		if (children !== undefined) stamps.push([component, (component as { childLines?: unknown }).childLines, [...children]]);
		for (const next of children ?? (child ? [child] : [])) walk(next);
	};
	walk(cell);
	return stamps;
}

/** Whether the containers inside `cell` still hold the rows and children they were stamped with. */
function unchanged(cell: Component): boolean {
	const stamps = STAMPS.get(cell);
	return (
		stamps !== undefined &&
		stamps.every(([container, lines, kids]) => (container as { childLines?: unknown }).childLines === lines && sameComponents(kids, (container as Children).children ?? []))
	);
}

/** What each cell stands for, itself or its blocks, as read when it was last stamped. */
const OWN = new WeakMap<Component, readonly Component[]>();

/**
 * The cells one cell stands for. A streamed reply changes the transcript's rows every frame, so
 * its container's list is read again each time; only the reply's own blocks are then tested, not
 * those of every message above it. Whether the cell shows at all is asked every time, since a
 * layer on its render can hide it while the containers inside keep their rows.
 */
function cellsOfCell(cell: Component, h: PiHost): readonly Component[] {
	if (!unchanged(cell)) {
		STAMPS.set(cell, stampsOf(cell));
		OWN.delete(cell);
	}
	if (!showsSomething(cell, h)) return NO_CELLS;
	const kept = OWN.get(cell);
	if (kept !== undefined) return kept;
	const cells = blocksOf(cell, h)?.map(unwrap) ?? [cell];
	OWN.set(cell, cells);
	return cells;
}

/**
 * The cells of `component` and its descendants, read from the last list while its rows and its
 * children are the ones that list was read from. pi-tui keeps the array identity of an unchanged
 * child's rows, so a container's `childLines` is a new object only when something under it drew
 * differently. A frame, and every key that lands on one, then costs a comparison per container
 * instead of a test of every component in the transcript.
 *
 * pi also keeps a container's `childLines` when a child below it was replaced by one that draws the
 * same rows, as a reload rebuilding the transcript does. So a hit checks every container below it
 * too, by identity, and a rebuilt transcript is read again.
 */
function cellsOf(component: Component, h: PiHost): readonly Component[] {
	const children = (component as Children).children;
	const lines = (component as { childLines?: unknown }).childLines;
	if (children !== undefined) {
		const cached = CACHED.get(component);
		if (cached !== undefined && fresh(component, frameOf(h))) return cached.cells;
	}
	if (isCell(component)) return cellsOfCell(component, h);
	if (children === undefined) return !isChrome(component) && showsSomething(component, h) ? [component] : NO_CELLS;
	const cells: Component[] = [];
	for (const child of children) cells.push(...cellsOf(child, h));
	if (lines !== undefined) CACHED.set(component, { lines, children: [...children], cells });
	return cells;
}

/**
 * The frame pi drew last: it hands each frame a new screen array. A block is rebuilt by a render,
 * so a cell checked against its stamps in one frame stands until the next.
 */
const frameOf = (h: PiHost): object | undefined => (h.tui as unknown as { previousScreen?: object }).previousScreen;

/** Each cell, and the frame it was last checked against its stamps in. */
const CHECKED = new WeakMap<Component, object>();

/**
 * Whether a container's cached cells still stand: its rows and children are the ones they were read
 * from, and so are those of every container below it, inside its cells too. The containers above
 * the cells are checked on every call, so a cell removed between two frames goes at once.
 */
function fresh(component: Component, frame: object | undefined): boolean {
	const children = (component as Children).children;
	if (isCell(component)) {
		if (frame !== undefined && CHECKED.get(component) === frame) return true;
		const ok = unchanged(component);
		if (ok && frame !== undefined) CHECKED.set(component, frame);
		return ok;
	}
	if (children === undefined) return true;
	const cached = CACHED.get(component);
	if (cached === undefined || cached.lines !== (component as { childLines?: unknown }).childLines) return false;
	return sameComponents(cached.children, children) && children.every((child) => fresh(child, frame));
}

/** Whether two children lists hold the same components: pi adds and removes them in place. */
function sameComponents(one: readonly Component[], other: readonly Component[]): boolean {
	if (one.length !== other.length) return false;
	for (let index = 0; index < one.length; index++) if (one[index] !== other[index]) return false;
	return true;
}

export const cellProvider: FocusProvider = {
	id: "neo-pi.cells",
	priority: 0,
	children(parent, context, h) {
		if (context !== SESSION || parent !== undefined) return undefined;
		const root = transcript(h);
		return root ? [...cellsOf(root, h)] : [];
	},
};

/** The transcript's scroll view, the region the session context covers. */
export function transcriptView(h: PiHost): Component | undefined {
	return (h.tui as unknown as { getPrimaryScrollView?: () => Component | undefined }).getPrimaryScrollView?.();
}

/**
 * Move toward the sibling `delta` places away at the innermost level, stopping at either end as
 * vim's `5j` does near the last line. False when the cursor is already at that end.
 */
function step(h: PiHost, delta: number): boolean {
	const path = h.modes.path();
	// No cursor yet, or its cell went away: it lands at the bottom of the view.
	if (path.length === 0) return ensureCursor(h);
	const siblings = h.modes.focusables(path.at(-2));
	const here = siblings.indexOf(path.at(-1)!);
	const next = Math.max(0, Math.min(siblings.length - 1, here + delta));
	// Down from the last cell pins the view to the end, as `G G` does: the cursor then follows new cells.
	if (next === here && delta > 0 && path.length === 1) h.tui.scrollToBottom();
	if (next === here) return false;
	h.modes.setPath([...path.slice(0, -1), siblings[next]]);
	return true;
}

/** The first or last cell; with a count, the cell at that place from the top, as vim's `5G`. */
function edge(h: PiHost, last: boolean, count: number | undefined): void {
	const path = h.modes.path();
	const siblings = h.modes.focusables(path.at(-2));
	const target = count !== undefined ? siblings[Math.min(count, siblings.length) - 1] : last ? siblings.at(-1) : siblings[0];
	if (!target) return;
	h.modes.setPath([...path.slice(0, -1), target]);
	// `G G` on the transcript also pins the view to the end, as pi's own jump does. Revealing the last
	// cell shows its top, which for a cell taller than the view (a reply streaming in) stops the
	// follow, so new rows would land below the view.
	if (last && count === undefined && path.length === 1) h.tui.scrollToBottom();
}

/** Whether a row of `cell` is in the view. */
function inView(cell: Component, h: PiHost): boolean {
	const view = h.modes.viewport();
	const span = h.modes.contentSpan(cell);
	return view !== undefined && span !== undefined && span.top < view.top + view.height && span.top + span.height > view.top;
}

/** The cell to start on: the one at the bottom of the view, or the last cell. */
function entryCell(h: PiHost): Component | undefined {
	const cells = h.modes.focusables(undefined, SESSION);
	return cells.findLast((cell) => inView(cell, h)) ?? cells.at(-1);
}

/** The cell the cursor rests on, the component that owns it, and its place among that one's cells. */
let rest: { cell: Component; owner: Component | undefined; at: number } | undefined;

function remember(cell: Component, cells: readonly Component[]): void {
	if (rest?.cell === cell) return;
	const owner = cellOwner(cell);
	rest = { cell, owner, at: owner === undefined || owner === cell ? 0 : cells.filter((each) => holdsComponent(owner, each)).indexOf(cell) };
}

/**
 * The cell that stands where the cursor's was before pi rebuilt the chat, as a compaction and a
 * change of the thinking blocks do. Only one in view: the cursor must not leave the screen.
 */
function rebuiltCell(cells: readonly Component[], h: PiHost): Component | undefined {
	const owner = rest?.owner && rebuiltOwner(rest.owner);
	if (rest === undefined || owner === undefined) return undefined;
	const own = cells.filter((cell) => holdsComponent(owner, cell));
	const cell = own[Math.min(rest.at, own.length - 1)];
	return cell !== undefined && inView(cell, h) ? cell : undefined;
}

/**
 * The last cell when the session's cursor was last put right. A cursor resting on it is pinned:
 * a cell added below while the view follows the end takes the cursor along, the way the view goes.
 * Frames in another context leave it as it was, so the cursor catches up when the session is back,
 * unless `placeCursor` put it on a cell on the way.
 */
let lastCell: Component | undefined;

/** Put the cursor on `cell` for good: cells added below since the session's last frame do not move it. */
export function placeCursor(h: PiHost, cell: Component): void {
	lastCell = h.modes.focusables(undefined, SESSION).at(-1);
	h.modes.setPath([cell], SESSION);
}

/**
 * Put the cursor on a cell if it has none (first use, or its cell went away), and move a pinned
 * cursor to the newest cell. True when it is on one.
 */
export function ensureCursor(h: PiHost): boolean {
	const cells = h.modes.focusables(undefined, SESSION);
	const newest = cells.at(-1);
	const pinned = lastCell;
	lastCell = newest;
	const path = h.modes.path(SESSION);
	if (path.length === 1 && path[0] === pinned && newest !== pinned && newest !== undefined && followsEnd(h)) {
		h.modes.setPath([newest], SESSION);
		remember(newest, cells);
		return true;
	}
	if (path.length > 0) {
		remember(path[0], cells);
		return true;
	}
	// A cursor that was pinned goes to the newest cell, which is what the view shows last.
	const wasPinned = rest !== undefined && rest.cell === pinned && followsEnd(h);
	const cell = (wasPinned ? undefined : rebuiltCell(cells, h)) ?? entryCell(h);
	if (cell) {
		h.modes.setPath([cell], SESSION);
		remember(cell, cells);
	}
	return cell !== undefined;
}

const followsEnd = (h: PiHost): boolean => (transcriptView(h) as { isFollowingEnd?: boolean } | undefined)?.isFollowingEnd === true;

/** The cell motions, shared by the session's normal and visual-cells modes. */
export const cellMotionKeys: Record<string, string> = {
	j: "cell.next",
	down: "cell.next",
	k: "cell.previous",
	up: "cell.previous",
	"g g": "cell.first",
	home: "cell.first",
	// Doubled like `g g`: a single stray shift+g must not throw away the reading position.
	"G G": "cell.last",
	end: "cell.last",
	// Reading a long cell: scroll the view without moving the cursor.
	// PgUp/PgDn need no binding: pi's viewport pages with them before extensions see keys.
	"ctrl+d": "session.halfPage.down",
	"ctrl+u": "session.halfPage.up",
	"ctrl+e": "session.scroll.down",
	"ctrl+y": "session.scroll.up",
};

export const cellCommands: Record<string, Command<PiHost>> = {
	"cell.next": { description: "Next cell", run: (h, count = 1) => void step(h, count) },
	"cell.previous": { description: "Previous cell", run: (h, count = 1) => void step(h, -count) },
	"cell.first": { description: "First cell", run: (h, count) => edge(h, false, count) },
	"cell.last": { description: "Last cell", run: (h, count) => edge(h, true, count) },
};
