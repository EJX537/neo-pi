/**
 * The shortcut menu (`<leader> ?`): a focusable float window that browses every key combination.
 *
 *   ╭─ NORMAL · session ───────────── 1/4 ─╮
 *   │   i       Prompt (insert)             │
 *   │   j       Scroll down                 │
 *   │ ❯ space › 9 more                      │
 *   ╰─ enter open · tab next · ↑↓ move ────╯
 *
 * The menu's keys come from neo-pi's keymap, in the context `neo-pi.help`: the scroll keys move
 * the cursor, enter opens the selected row's submenu, and backspace goes back up. Tab and
 * shift+tab step through every context and mode that is on, starting at the cursor's. The menu
 * only shows bindings: it runs nothing, and esc or q closes it. Its context, commands, layer and
 * surface exist while it is open, and go when it closes.
 */

import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { NATIVE_PRIORITY } from "../api/priority.ts";
import { type HelpNode, type Position, registerCommand, registerContext, setLayer } from "../core/index.ts";
import { type PiHost, registerSurface } from "../host/surfaces.ts";
import { frame } from "../ui/frame.ts";
import {
	type Buf,
	bufDelete,
	bufRedraw,
	createBuf,
	getCurrentWin,
	listBufs,
	listWins,
	on,
	openWin,
	setCurrentWin,
	type Win,
	winClose,
} from "../windows/index.ts";
import { NORMAL } from "./ids.ts";

const KEY_COLUMN = 14;

const KEY_GLYPHS: Record<string, string> = { up: "↑", down: "↓", left: "←", right: "→", pageUp: "PgUp", pageDown: "PgDn" };
const keyLabel = (key: string) => KEY_GLYPHS[key] ?? key;

/** One row per command; a single printable key sorts before named keys, so `j ↓` reads vim first. */
function groupByCommand(nodes: HelpNode[]): { keys: string[]; node: HelpNode }[] {
	const rows: { keys: string[]; node: HelpNode }[] = [];
	const byCommand = new Map<string, { keys: string[]; node: HelpNode }>();
	for (const node of nodes) {
		const row = node.command && !node.children ? byCommand.get(node.command) : undefined;
		if (row) {
			row.keys.push(node.key);
			continue;
		}
		const fresh = { keys: [node.key], node };
		rows.push(fresh);
		if (node.command && !node.children) byCommand.set(node.command, fresh);
	}
	const vimFirst = (a: string, b: string) => Number(a.length > 1) - Number(b.length > 1);
	for (const row of rows) row.keys.sort(vimFirst);
	return rows;
}

const WIDTH = 60;
/** The share of the terminal's rows the frame may take, as the overlay's 80% maximum did. */
const HEIGHT_SHARE = 0.8;
/** The context the menu's keys belong to while it is open. */
const HELP_CONTEXT = "neo-pi.help";

export function showHelpMenu(h: PiHost): void {
	if (h.tui.mode !== "fullscreen") {
		h.pi.ui.notify("neo-pi: the shortcut menu needs fullscreen mode", "warning");
		return;
	}
	// Read before the menu's own context exists, so the menu never browses itself.
	const positions = h.modes.positions();
	const at = h.position;
	if (positions.length === 0) positions.push(at);
	const returnWin = getCurrentWin();
	const undo: (() => void)[] = [];
	let buf: Buf | undefined;
	let win: Win | undefined;
	let stopClosed: (() => void) | undefined;
	let closed = false;
	const redraw = () => {
		if (buf !== undefined) bufRedraw(buf);
	};
	const close = (): void => {
		if (closed) return;
		closed = true;
		stopClosed?.();
		stopClosed = undefined;
		const open = win;
		win = undefined;
		if (open !== undefined && listWins().includes(open)) winClose(open);
		for (const step of undo.reverse()) step();
		undo.length = 0;
		const gone = buf;
		buf = undefined;
		if (gone !== undefined && listBufs().includes(gone)) bufDelete(gone);
		// The window that had the keys before comes back; without one, the position the menu opened from.
		if (returnWin !== undefined && listWins().includes(returnWin)) setCurrentWin(returnWin);
		else h.modes.focus(at.context);
	};
	const menu = new HelpMenu(h, positions);
	const command = (id: string, description: string, run: () => void) => {
		undo.push(registerCommand<PiHost>(id, { description, run }));
	};
	undo.push(registerContext({ id: HELP_CONTEXT, label: "shortcuts", modes: { [NORMAL]: true }, defaultMode: NORMAL }));
	command("help.close", "Close the shortcut menu", close);
	command("help.next", "Next context or mode", () => {
		menu.step(1);
		redraw();
	});
	command("help.previous", "Previous context or mode", () => {
		menu.step(-1);
		redraw();
	});
	command("help.open", "Open the submenu", () => {
		menu.open();
		redraw();
	});
	command("help.back", "Up from the submenu", () => {
		if (menu.back()) redraw();
		else close();
	});
	command("help.down", "Move down", () => {
		menu.move(1);
		redraw();
	});
	command("help.up", "Move up", () => {
		menu.move(-1);
		redraw();
	});
	const keys: Record<string, string> = {
		escape: "help.close",
		q: "help.close",
		backspace: "help.back",
		tab: "help.next",
		"shift+tab": "help.previous",
		enter: "help.open",
		down: "help.down",
		"ctrl+n": "help.down",
		up: "help.up",
		"ctrl+p": "help.up",
	};
	undo.push(setLayer({ source: "neo-pi.help", priority: NATIVE_PRIORITY, bindings: { [`${HELP_CONTEXT}:${NORMAL}`]: keys } }));
	undo.push(registerSurface({ context: HELP_CONTEXT, owns: () => false, unbound: () => true }));
	buf = createBuf({ context: HELP_CONTEXT, render: (width, height) => menu.render(width, height) });
	win = openWin(buf, true, { float: { anchor: "center", width: WIDTH, height: "auto", focusable: true } });
	stopClosed = on("WinClosed", (closedWin) => {
		if (closedWin === win) close();
	});
}

class HelpMenu {
	private index: number;
	/** Keys typed into submenus, from the top. */
	private path: string[] = [];
	/** The row the cursor is on, and the first row the frame shows. */
	private selected = 0;
	private scroll = 0;

	constructor(
		private readonly h: PiHost,
		private readonly positions: Position[],
	) {
		const at = h.position;
		this.index = Math.max(0, positions.findIndex((p) => p.context === at.context && p.mode === at.mode));
	}

	/** Step through the contexts and modes that are on; the submenu and the cursor start over. */
	step(delta: number): void {
		this.index = (this.index + delta + this.positions.length) % this.positions.length;
		this.rewind();
	}

	/** Up from the submenu; false at the top level, where the menu closes. */
	back(): boolean {
		if (this.path.length === 0) return false;
		this.path.pop();
		this.rewind();
		return true;
	}

	/** Open the submenu of the row the cursor is on; nothing happens on a leaf. */
	open(): void {
		const node = groupByCommand(this.nodes)[this.selected]?.node;
		if (!node?.children) return;
		this.path.push(node.key);
		this.rewind();
	}

	/** Move the cursor `delta` rows, stopping at either end of the list. */
	move(delta: number): void {
		const last = Math.max(0, groupByCommand(this.nodes).length - 1);
		this.selected = Math.max(0, Math.min(this.selected + delta, last));
	}

	private rewind(): void {
		this.selected = 0;
		this.scroll = 0;
	}

	private get nodes(): HelpNode[] {
		let nodes = this.h.modes.help(this.positions[this.index]);
		for (const key of this.path) nodes = nodes.find((n) => n.key === key)?.children ?? [];
		return nodes;
	}

	render(width: number, height: number): string[] {
		const theme = this.h.pi.ui.theme;
		const position = this.positions[this.index];
		const modes = this.h.modes;
		// Keys that run the same command share a row: the vim key first, then its secondary keys.
		const rows = groupByCommand(this.nodes).map(({ keys, node }, index) => {
			const cursor = index === this.selected ? theme.fg("accent", "❯ ") : "  ";
			const shown = keys.map(keyLabel).join(" ");
			const key = theme.fg("accent", shown.padEnd(KEY_COLUMN - 2));
			const marker = node.children ? theme.fg("warning", "› ") : "  ";
			const label = node.children ? theme.fg("muted", node.label) : node.label;
			return truncateToWidth(`${cursor}${key}${marker}${label}`, width - 2);
		});
		if (rows.length === 0) rows.push(theme.fg("dim", " no bindings here"));

		// The float is as tall as these rows ("auto"), so 80% of the terminal caps them.
		const room = Math.max(3, Math.floor(height * HEIGHT_SHARE) - 2);
		this.selected = Math.min(this.selected, Math.max(0, rows.length - 1));
		if (this.selected < this.scroll) this.scroll = this.selected;
		else if (this.selected >= this.scroll + room) this.scroll = this.selected - room + 1;
		this.scroll = Math.max(0, Math.min(this.scroll, rows.length - room));
		const visible = rows.slice(this.scroll, this.scroll + room);

		const crumbs = this.path.length > 0 ? theme.fg("warning", ` › ${this.path.join(" ")}`) : "";
		const label = modes.labels(position);
		const title = `${theme.bold(theme.fg("accent", label.mode))}${theme.fg("dim", " · ")}${theme.fg("muted", label.context)}${crumbs}`;
		const count = theme.fg("dim", `${this.index + 1}/${this.positions.length}`);
		const hints = theme.fg("dim", this.path.length > 0 ? "enter open · bksp up · tab next · esc" : "enter open · tab next · ↑↓ move · esc");
		return frame({ top: { left: title, right: count }, sections: [visible], bottom: { left: hints } }, Math.min(width, WIDTH), (s) =>
			theme.fg("border", s),
		).map((line) => (visibleWidth(line) > width ? truncateToWidth(line, width) : line));
	}
}
