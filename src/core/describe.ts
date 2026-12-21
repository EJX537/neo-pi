import { compile } from "./keymap.ts";
import type { Registry } from "./registry.ts";

/**
 * A plain-text report of the registry: contexts, modes, commands, the key map, the masks and the
 * diagnostics. A binding a mask takes away elsewhere in a chain is marked with where it is masked.
 */
export function describe(reg: Registry): string {
	const keymap = compile(reg);
	const out: string[] = [];
	out.push("Contexts");
	for (const context of reg.contexts.values()) {
		const modes = Object.keys(context.modes)
			.map((m) => (keymap.enabled.get(context.id)?.has(m) ? m : `${m} (off)`))
			.join(", ");
		out.push(`  ${context.id}${context.parent ? ` < ${context.parent}` : ""}: ${modes}; starts in ${keymap.initial.get(context.id) ?? "-"}`);
	}
	// The mask scopes that take a binding away, keyed by the binding: its scope, then its keys.
	const maskedAt = new Map<string, string[]>();
	for (const { maskScope, scope, keys } of keymap.hidden) {
		const id = `${scope} ${keys}`;
		const scopes = maskedAt.get(id) ?? [];
		if (!scopes.includes(maskScope)) scopes.push(maskScope);
		maskedAt.set(id, scopes);
	}
	out.push("", "Bindings");
	const bindings = [...keymap.scopes].filter(([, table]) => table.size > 0).sort(([a], [b]) => a.localeCompare(b));
	if (bindings.length === 0) out.push("  none");
	for (const [scope, table] of bindings) {
		out.push(`  ${scope}`);
		for (const [keys, bound] of [...table].sort(([a], [b]) => a.localeCompare(b))) {
			const masked = maskedAt.get(`${scope} ${keys}`);
			out.push(`    ${keys.padEnd(14)} ${bound.command.padEnd(26)} ${bound.source}${masked ? ` (masked at ${masked.join(", ")})` : ""}`);
		}
	}
	out.push("", "Masks");
	const masks = [...keymap.masks].filter(([, table]) => table.size > 0).sort(([a], [b]) => a.localeCompare(b));
	if (masks.length === 0) out.push("  none");
	for (const [scope, table] of masks) {
		out.push(`  ${scope}`);
		for (const [keys, source] of [...table].sort(([a], [b]) => a.localeCompare(b))) {
			out.push(`    ${keys.padEnd(14)} ${source}`);
		}
	}
	out.push("", "Commands");
	for (const [id, command] of [...reg.commands].sort(([a], [b]) => a.localeCompare(b))) {
		out.push(`  ${id.padEnd(26)} ${command.description}`);
	}
	if (keymap.diagnostics.length > 0) {
		out.push("", "Problems");
		for (const { level, message } of keymap.diagnostics) out.push(`  ${level}: ${message}`);
	}
	return out.join("\n");
}
