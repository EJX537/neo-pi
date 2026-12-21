/**
 * The modal-key model, independent of any application. Two axes decide what a key does:
 *
 * - **Context**: where the cursor is. Contexts form a tree; a key is looked up in the current
 *   context, then in each ancestor, then in `*`.
 * - **Mode**: how keys behave there. Each context declares the modes it supports, each on or
 *   off by default, and remembers its own current mode.
 *
 * A binding maps a key sequence to a command id within a scope `"<context>:<mode>"`; either
 * part may be `*`, which a binding must spell out to apply everywhere. Bindings come in
 * layers (the application's native set, extensions, the user), merged by priority.
 *
 * `H` is whatever the host hands commands when they run; the core never looks inside it.
 */

/** `*` in a scope part matches every context or every mode. */
export const ANY = "*";

export interface Position {
	context: string;
	mode: string;
}

export interface ContextDef {
	id: string;
	/** Bindings of the parent apply here unless this context binds the same keys. */
	parent?: string;
	/** Supported modes, each on or off by default. A layer can switch supported modes only. */
	modes: Record<string, boolean>;
	/** The mode the cursor takes on entering, unless the context remembers another. Must be on. */
	defaultMode: string;
	/** Shown by the host; defaults to the id. */
	label?: string;
}

export interface ModeDef {
	id: string;
	/** Shown by the host, e.g. `NORMAL`. */
	label: string;
	/** A style hint the host interprets, e.g. a theme colour name. The core ignores it. */
	color?: string;
	/**
	 * Whether digits typed before a sequence form a count, as in vim's `5j`: `1`-`9` start one and
	 * `0` extends it. The command the sequence runs receives the count. Off by default, so a mode
	 * that types text keeps its digits.
	 */
	counts?: boolean;
}

export interface Command<H = unknown> {
	/** Shown while a sequence is pending. */
	description: string;
	/**
	 * Return `false` to decline the key; the host then treats it as unbound. An async command
	 * cannot decline: the key is consumed when it starts, and the host reports a rejection.
	 * `count` is the count typed before the keys (`5` in `5j`), undefined when none was typed. A
	 * command that takes no count ignores it.
	 */
	run(host: H, count?: number): void | false | Promise<unknown>;
}

/**
 * Scope → key sequence → command id, or `null` to mask it: no binding applies for those keys in
 * that scope and in every scope below it in the chain, so a narrower scope takes a key away from
 * `*`. A `null` that masks nothing is reported.
 */
export type LayerBindings = Record<string, Record<string, string | null>>;

export interface Layer {
	/** Names the layer in diagnostics, and identifies it: setting a source again replaces it. */
	source: string;
	/** Higher layers win. */
	priority: number;
	/**
	 * Whether replacing a lower layer's binding is intended. Without it, a replaced binding is
	 * reported as a conflict. The user's own layer sets it.
	 */
	override?: boolean;
	/** `<name>` in key sequences expands to the alias's keys. Higher layers win. */
	aliases?: Record<string, string>;
	/** Switch supported modes of a context on or off. Higher layers win. */
	modes?: Record<string, Record<string, boolean>>;
	bindings?: LayerBindings;
}

export interface Diagnostic {
	level: "warning" | "error";
	message: string;
}
