/**
 * The cursor (current context, each context's own mode, where it came from), the pending key
 * sequence and the count typed before it. Pure state: the host feeds it key ids and acts on the
 * outcome, and it recompiles the keymap whenever the registry changes.
 *
 * In a mode with `counts`, digits before a sequence form a count, as in vim: `1`-`9` start one, `0`
 * extends it, and a lone `0` is a key like any other. The command the sequence runs gets the count.
 */

import { type HelpNode, helpPositions, helpTree } from "./help.ts";
import { compile, type Keymap, lookup, scopeChain } from "./keymap.ts";
import { type Registry, registry } from "./registry.ts";
import type { Diagnostic, Position } from "./types.ts";

const HISTORY_LIMIT = 32;
/** The largest count a command gets; more digits keep it there, so a stray key cannot start a huge loop. */
export const MAX_COUNT = 9999;

export type Outcome =
	/** A binding ran; `pending` holds an async command's promise, for the host to catch. */
	| { kind: "ran"; seq: string; command: string; at: Position; count?: number; pending?: Promise<unknown> }
	/** A digit started or extended the count; no sequence is pending yet. */
	| { kind: "count"; count: number }
	/** A binding matched but its command declined the key, or the command is gone. */
	| { kind: "declined" }
	| { kind: "pending"; seq: string; next: Map<string, string> }
	/** The key broke a pending sequence; both are dropped. */
	| { kind: "broken" }
	| { kind: "unbound" };

export class Machine<H> {
	private context: string;
	private readonly modes = new Map<string, string>();
	private readonly history: string[] = [];
	private pending: string[] = [];
	/** The count typed before the pending sequence; 0 when none. */
	private count = 0;
	private keymap: Keymap;
	private readonly reg: Registry = registry();

	/** `onCompile` receives the diagnostics of every new keymap, including the first. */
	constructor(
		start: string,
		private readonly onCompile: (diagnostics: Diagnostic[]) => void = () => {},
	) {
		this.check(start);
		// Set the context and the keymap first: onCompile may read the machine it was given, as the
		// host's does, and it must see the position the machine starts in.
		this.context = start;
		this.keymap = compile(this.reg);
		this.onCompile(this.keymap.diagnostics);
	}

	position(): Position {
		this.refresh();
		return { context: this.context, mode: this.modeIn(this.context) };
	}

	/** The key ids `name` expands to, e.g. `leader` → `space`; undefined when no layer defines it. */
	alias(name: string): string | undefined {
		this.refresh();
		return this.keymap.aliases.get(name)?.join(" ");
	}

	pendingKeys(): string | undefined {
		return this.pending.length > 0 ? this.pending.join(" ") : undefined;
	}

	/** The count typed so far, or undefined when none. */
	pendingCount(): number | undefined {
		return this.count > 0 ? this.count : undefined;
	}

	/** Whether `mode` is on in `context`, by default the current one. */
	isOn(mode: string, context = this.context): boolean {
		this.refresh();
		return this.keymap.enabled.get(context)?.has(mode) ?? false;
	}

	/** The mode `context` is in, or would start in; undefined for an unknown context. */
	modeOf(context: string): string | undefined {
		this.refresh();
		return this.reg.contexts.has(context) ? this.modeIn(context) : undefined;
	}

	/** The binding tree at `position`, by default the cursor's. */
	help(position: Position = this.position()): HelpNode[] {
		this.refresh();
		return helpTree(this.reg, this.keymap, position);
	}

	/** Every context and mode that is on, for a menu that browses them all. */
	positions(): Position[] {
		this.refresh();
		return helpPositions(this.reg, this.keymap);
	}

	/** Switch mode in the current context. */
	enter(mode: string): void {
		if (!this.isOn(mode)) {
			throw new Error(`mode "${mode}" is not on in context "${this.context}"`);
		}
		this.cancel();
		this.modes.set(this.context, mode);
	}

	/** Move to a context, in `mode` if given, else the mode it was last in, else its initial mode. */
	focus(context: string, mode?: string): void {
		this.refresh();
		this.check(context);
		if (mode !== undefined && !this.keymap.enabled.get(context)?.has(mode)) {
			throw new Error(`mode "${mode}" is not on in context "${context}"`);
		}
		this.cancel();
		this.moveTo(context);
		if (mode !== undefined) this.modes.set(context, mode);
	}

	/** Return to the most recent earlier context that is still registered. False when there is none. */
	back(): boolean {
		for (let previous = this.history.pop(); previous !== undefined; previous = this.history.pop()) {
			if (previous === this.context || !this.reg.contexts.has(previous)) continue;
			this.cancel();
			this.context = previous; // not recorded: back is not a new step
			return true;
		}
		return false;
	}

	/** The earlier contexts, most recent first, without the current one. */
	recent(): string[] {
		return [...new Set(this.history.toReversed())].filter((id) => id !== this.context && this.reg.contexts.has(id));
	}

	/** Follow a context change the host observed (focus moved outside the machine's control). */
	follow(context: string): void {
		if (context === this.context || !this.reg.contexts.has(context)) return;
		this.cancel();
		this.moveTo(context);
	}

	cancel(): void {
		this.pending = [];
		this.count = 0;
	}

	feed(key: string, host: H): Outcome {
		this.refresh();
		if (this.pending.length === 0 && isCountDigit(key, this.count) && this.countsHere()) {
			this.count = Math.min(MAX_COUNT, this.count * 10 + Number(key));
			return { kind: "count", count: this.count };
		}
		const hadPending = this.pending.length > 0 || this.count > 0;
		const seq = [...this.pending, key].join(" ");
		const chain = scopeChain(this.reg.contexts, this.position());
		const found = lookup(this.keymap, chain, seq, (id) => this.reg.commands.get(id)?.description ?? id);
		if (found.kind === "pending") {
			this.pending.push(key);
			return { kind: "pending", seq, next: found.next };
		}
		const count = this.pendingCount();
		this.cancel();
		if (found.kind === "none") return hadPending ? { kind: "broken" } : { kind: "unbound" };
		const id = found.bound.command;
		const command = this.reg.commands.get(id);
		if (!command) return { kind: "declined" };
		// Where the key was bound, before the command moves the cursor.
		const at = this.position();
		const result = command.run(host as never, count);
		const ran = { kind: "ran" as const, seq, command: id, at, ...(count === undefined ? {} : { count }) };
		if (result instanceof Promise) return { ...ran, pending: result };
		return result === false ? { kind: "declined" } : ran;
	}

	/** Whether digits type a count in the current mode. */
	private countsHere(): boolean {
		return this.reg.modes.get(this.modeIn(this.context))?.counts === true;
	}

	/** Record the move. A context appears in the history once, at its latest position. */
	private moveTo(context: string): void {
		if (context === this.context) return;
		const index = this.history.indexOf(this.context);
		if (index >= 0) this.history.splice(index, 1);
		this.history.push(this.context);
		if (this.history.length > HISTORY_LIMIT) this.history.shift();
		this.context = context;
	}

	private modeIn(context: string): string {
		const enabled = this.keymap.enabled.get(context);
		const remembered = this.modes.get(context);
		if (remembered !== undefined && enabled?.has(remembered)) return remembered;
		return this.keymap.initial.get(context) ?? "";
	}

	private check(context: string): void {
		if (!this.reg.contexts.has(context)) throw new Error(`unknown context "${context}"`);
	}

	private refresh(): void {
		if (this.keymap.version === this.reg.version) return;
		this.keymap = compile(this.reg);
		this.onCompile(this.keymap.diagnostics);
	}
}

/** `1`-`9` start a count; `0` only extends one, so a lone `0` stays a key of its own. */
const isCountDigit = (key: string, count: number) => /^[1-9]$/.test(key) || (key === "0" && count > 0);
