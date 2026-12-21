/**
 * The data behind the shortcut menu: every binding that applies at a position, arranged as a
 * tree by key. A key that starts longer sequences is a submenu (`space` → `c`, `t`, …); a key
 * that completes one is a leaf with its command's description.
 */

import { effective, type Keymap, scopeChain } from "./keymap.ts";
import type { Registry } from "./registry.ts";
import type { Position } from "./types.ts";

export interface HelpNode {
	key: string;
	/** The command's description for a leaf, or the submenu's keys for a group. */
	label: string;
	/** Set on a leaf. */
	command?: string;
	/** The scope the binding comes from, on a leaf. */
	scope?: string;
	/** Set on a submenu, sorted like the top level. */
	children?: HelpNode[];
}

/** The positions a menu can show: every context with each of its modes that is on. */
export function helpPositions(reg: Registry, keymap: Keymap): Position[] {
	const out: Position[] = [];
	for (const context of reg.contexts.values()) {
		for (const mode of keymap.enabled.get(context.id) ?? []) out.push({ context: context.id, mode });
	}
	return out;
}

/** The binding tree at `position`. Leaves sort before submenus, each group by key. */
export function helpTree(reg: Registry, keymap: Keymap, position: Position): HelpNode[] {
	const root: HelpNode = { key: "", label: "", children: [] };
	for (const { keys, command, scope } of effective(keymap, scopeChain(reg.contexts, position))) {
		let node = root;
		const parts = keys.split(" ");
		parts.forEach((key, index) => {
			const children = (node.children ??= []);
			let child = children.find((c) => c.key === key);
			if (!child) children.push((child = { key, label: "" }));
			if (index === parts.length - 1) {
				child.command = command;
				child.scope = scope;
				child.label = reg.commands.get(command)?.description ?? command;
			}
			node = child;
		});
	}
	finish(root);
	return root.children ?? [];
}

function finish(node: HelpNode): void {
	if (!node.children) return;
	for (const child of node.children) finish(child);
	node.children.sort((a, b) => Number(!!a.children) - Number(!!b.children) || a.key.localeCompare(b.key));
	if (node.command === undefined) node.label = node.children.map((c) => c.key).join(" ");
}
