# Keys: contexts, modes and surfaces

How neo-pi turns terminal input into commands, and how an extension hooks into
that path. Read this before you change `src/core/` or `src/host/`, or before you
register a context, command, key layer or surface from another extension.

A key travels one path:

```mermaid
flowchart LR
	A[terminal input] --> B["Host.handle"]
	B --> C["sync: focused component to surface"]
	C --> D["route: keyOf data"]
	D --> E["Machine.feed"]
	E -->|ran| F["command.run(PiHost)"]
	E -->|pending| G["Hint, then a timeout"]
	E -->|unbound| H["surface.unbound"]
	H --> I["pi gets the key"]
```

## The code, at a glance

| Path | What it holds |
| --- | --- |
| `src/core/` | The application-independent model, which imports nothing from pi; `index.ts` is the entry, `types.ts` the model |
| `src/core/registry.ts` | The one registry, on `globalThis`; `registerContext`, `registerMode`, `registerCommand`, `setLayer` |
| `src/core/keymap.ts` | `compile`, `lookup`, `scopeChain`, `effective`, the diagnostics |
| `src/core/machine.ts` | `Machine`: the cursor, the pending sequence, `feed`, `focus`, `enter`, `back` |
| `src/core/config.ts`, `help.ts`, `describe.ts` | Layer validation, the menu tree, and the `/neo-pi` report |
| `src/host/surfaces.ts` | `registerSurface`, `FocusProvider`, `ModesApi`, `PiHost`, `getModes`, `subscribe` |
| `src/host/host.ts` | `Host`: the key handler, the focus sync and the routing |
| `src/host/focus.ts`, `keys.ts` | The focus path, the tint, the highlight on the cell under the pointer, and the anchors; `keyOf`, `isPaste`, `editsText` |
| `src/host/user-config.ts`, `code-config.ts` | `neo-pi.json` and `neo-pi.ts` into their layers |
| `src/defaults/`, `src/api/index.ts` | pi's native set, registered through the same api functions `neo` forwards to |

The registry, the surfaces and the focus providers live on `globalThis`, so load
order and `/reload` do not matter. Re-register on every load. The same id or
layer source replaces the earlier entry.

## The core model

Two axes decide what a key does. The **context** says where the cursor is;
contexts form a tree, and a key is looked up in the current context, then in each
ancestor, then in `*`. The **mode** says how keys behave there; each context
declares the modes it supports and remembers its own current mode.

```ts
interface ContextDef {
	id: string;
	parent?: string;                     // this context's keys fall back to the parent's
	modes: Record<string, boolean>;      // supported modes, each on or off by default
	defaultMode: string;                 // the mode the cursor takes on entering; must be on
	label?: string;                      // shown by the host; defaults to the id
}
interface Command<H> {
	description: string;                 // shown while a sequence is pending, and in /neo-pi
	run(host: H, count?: number): void | false | Promise<unknown>;   // false declines the key
}
```

In a mode with `counts: true`, digits typed before a sequence form a count, as in vim's
`5j`. `1` to `9` start a count and `0` extends one, so a lone `0` stays a key. The count
waits through a pending sequence (`3 g g`), stops at `MAX_COUNT` (9999), and reaches
the command as `run(host, count)`; it is undefined when none was typed. A command that
takes no count ignores it. Escape, a timeout or a key that breaks the sequence drops it.

A command id is a string. Namespace it by convention, as the native set does
(`session.scroll.down`, `cell.next`, `win.close`). Registering returns a disposer:

| Call | Effect |
| --- | --- |
| `registerContext(context)` | Adds a context, or replaces the one with that id |
| `registerMode(mode)` | Adds a mode; `label` is shown, `color` is a theme hint the core ignores, `counts` turns on count prefixes |
| `registerCommand(id, command)` | Adds a command |
| `setLayer(layer)` | Sets a binding layer, keyed by `source` |

### Binding layers and priorities

A layer is `{ source, priority, override?, aliases?, modes?, bindings? }`. Its
`bindings` map a scope (`<context>:<mode>`) to key sequences and command ids;
either part of a scope may be `*`, which a binding must spell out to apply
everywhere. A higher priority wins, and a later registration wins a tie.

| Layer | Priority | Source |
| --- | --- | --- |
| pi's native set | `NATIVE_PRIORITY` = 0 | `neo-pi.defaults`, `neo-pi.defaults.visual` |
| Extensions | `EXTENSION_PRIORITY` = 50 | one source per extension, e.g. `my-extension` |
| User data | 100 (`USER_PRIORITY`, not exported) | `neo-pi.json` |
| User code | 110 (`CODE_PRIORITY`, not exported) | `neo-pi.ts` |

`NATIVE_PRIORITY` and `EXTENSION_PRIORITY` are exported from `src/api/index.ts`.

A higher layer replaces a lower one's binding for the same keys. `null` instead
masks them: no binding applies for those keys in that scope and in every scope
below it in the chain. A layer with `override: true` replaces silently, and the
user layers set it. `aliases` define `<name>` tokens. `modes` switch supported
modes of a context on or off; a layer cannot add a mode.

### The keymap compiler

`compile(reg)` turns the registry into the table the cursor reads:

1. Validate every layer with `cleanLayerData`, then sort the layers by priority.
2. Resolve aliases, including aliases of aliases. A cycle drops every alias in it.
3. Per context, compute the modes that are on (`enabled`) and the first one
   (`initial`).
4. Merge the bindings into `scopes`, record the masks in `masks`, keep `hidden`.
5. Drop bindings to an unknown context, mode or command, with a warning.
6. Report the conflicts a mask hides, then check that no complete sequence shadows a longer
   one. Replacements and same-scope masks are reported earlier, while step 4 merges.

`lookup(keymap, chain, seq, describe)` walks the chain most specific first: for the
context and each ancestor it tries `<context>:<mode>` then `<context>:*`, and it
ends with `*:<mode>` and `*:*`. A mask stops the walk as a binding does. When no
scope binds the keys, `lookup` returns the keys that would continue the sequence.

`Machine` calls `compile` again whenever `registry().version` changes, and passes
the new diagnostics to the `onCompile` callback it got in its constructor.

### The state machine

`new Machine<H>(start, onCompile)` holds the current context, each context's own
mode, and a history of the last 32 contexts. It is pure state: the host feeds it
key ids and acts on the outcome.

| `Outcome` | When | What the host does |
| --- | --- | --- |
| `ran` | A binding's command ran; `pending` holds an async command's promise | Consumes the key, catches a rejection as an error |
| `declined`, `unbound` | The command returned `false` or its id is gone; or no binding matched | Hands the key to `surface.unbound` |
| `pending` | The keys so far start a longer sequence | Shows the hint, arms the timeout, consumes |
| `count` | A digit started or extended the count | Shows it in the indicator, arms the timeout, consumes |
| `broken` | A key broke a pending sequence | Drops both keys, consumes |

| Method | Does |
| --- | --- |
| `feed(key, host)` | Runs the command a key sequence completes, and returns the `Outcome` |
| `enter(mode)`, `focus(context, mode?)` | Switch mode, or move to a context; both throw when the mode is off, and `focus` for an unknown id |
| `back()`, `follow(context)`, `cancel()` | Return to the earlier context, follow the host's change, drop the pending keys |
| `isOn`, `modeOf`, `help`, `positions`, `alias`, `pendingKeys`, `pendingCount` | Read the compiled keymap and the typed state |

## Surfaces: how a context meets pi

The core knows nothing about pi's components. `registerSurface(surface)` in
`src/host/surfaces.ts` ties a context to the component that lets it be current.

| Hook | Required | What it does |
| --- | --- | --- |
| `context` | yes | The context this surface serves |
| `owns(component, host)` | yes | Whether the context can be current while `component` has pi's focus |
| `focus?(host)` | no | Gives the context pi's focus; omit when its component keeps focus anyway |
| `unbound?(event, host)` | no | Input no binding matched. `true` consumes it, otherwise it reaches pi |
| `region?(host)` | no | The component the whole context covers, for the region highlight |
| `editorCursor?` | no | Whether pi's prompt shows its cursor in this context |
| `ensureTarget?(host)` | no | Runs before each frame to focus an element when the context has none |

Surfaces are keyed by context, and replacing one keeps its place in the
registration order. A context with no surface of its own uses its nearest
ancestor's (`Host.surfaceFor`): `session.message` is served by `session`.

`registerFocusProvider(provider)` says what can take focus inside a context. Its
`children` hook answers for one level, from the highest priority down, and the
first provider that returns a list answers. Native providers use priority 0 and
extensions 50 by convention; a later registration wins a tie.

Two functions carry the state. `subscribe(listener)` calls the listener at once
and then on every change, with `ModeState` (`position`, `contextLabel`,
`modeLabel`, `modeColor`, `pending`, `target`) or `undefined` while no host runs.
`getModes()` returns the running host's `ModesApi`, or `undefined` outside a
fullscreen session. Look it up per call, since `/reload` replaces it.

## How the host routes a key

`Host` in `src/host/host.ts` implements `ModesApi` and exposes `handle(data)`. The extension
entry, `src/extension/index.ts`, registers the one terminal input listener that calls it. pi's own listeners run first, so the fullscreen viewport claims its keys
before any binding sees them.

`handle(data)` returns `{ consume: true }` or `undefined`. In order:

1. Ignore a key release.
2. Check fullscreen per key, because `/settings` can switch the TUI mode without a
   session event. Outside fullscreen, nothing modal applies.
3. Call `sync()` to find the surface that serves pi's focused component.
4. Call `route(data, surface)`.

`sync()` reads `tui.getFocusedComponent()` and asks each candidate whether its
surface `owns` that component. The cursor stays put when the current context's
surface owns it, and otherwise follows the most recent earlier context, the home
context (`session`), then the newest registered surface. On a component no surface
owns, as on pi's dialogs and selectors, the last position stands and every key
reaches pi untouched.

`route(data, surface)` turns the input into a key id with `keyOf`: a printable key
is its own character, and the space bar is `space`. A paste, or input pi cannot
name as one key, has no key id and goes straight to `surface.unbound`. Otherwise it
calls `machine.feed` and switches on the `Outcome`: a pending sequence shows the
hint and arms the timeout, a run or a break settles the state, and `declined` or
`unbound` reaches `surface.unbound`.

The timeout comes from `setTimeouts({ sequence, leader })` (`Timeouts` in
`src/core/config.ts`), fed from the config keys `timeout` and `leaderTimeout`. `sequence`
applies to any sequence (1000 ms by default, `0` waits forever), and `leader` applies while
only the leader is pending (0 by default), which the host recognises with `machine.alias("leader")`.

A throw would reach pi's uncaught-exception handler and exit, so `Host.fail` turns
every error into a `pi.ui.notify(..., "error")`. A throw before routing lets the key
through, so pi stays usable; a throw after a binding matched consumes it, and a
rejection from a promise-returning command is reported once the key is consumed.
Diagnostics take the same route, once per message and run; `report(..., true)`
forgets the earlier ones, and `/neo-pi reload` does that.

## The `ModesApi`

`PiHost` is what a command receives: `modes` (the `ModesApi`), `pi`, `tui` (the
alt-screen TUI), `editor` and `position`, the position the key was pressed in.

| Group | Methods |
| --- | --- |
| Cursor | `current`, `focus`, `back`, `enter`, `pending`, `labels` |
| Modes | `isOn`, `modeOf`, `positions`, `help` |
| Focus | `target`, `path`, `setPath`, `focusables`, `refreshFocus` |
| Selection, painting | `setAnchor`, `clearAnchor`, `selection`, `textOf`, `highlightRegions`, `flash`, `flashText`, `flashBackground`, `contentSpan`, `viewport` |
| Commands | `run(id)` |

`path(context)` returns the focus path, outermost first. `setPath` scrolls the
innermost element into view and throws when an element is not focusable there.

### `run(id)`: input that is not a key

`run(id)` runs a registered command with the same `PiHost` a key would get, for a
click or a menu item. It returns `false` when no such command exists or the command
declined. Unlike a key, a declined command goes to no surface's `unbound`: the
caller decides what the input does instead. A throw inside the command is reported,
and the call returns `true` because the input was consumed.

## Built-in contexts and bindings

`src/defaults/index.ts` registers pi's native set through the public api, as an
extension does. `registerPickers` in `src/defaults/pickers.ts` adds pi's pickers.

| Context | Parent | Modes | Starts in | Surface `owns` |
| --- | --- | --- | --- | --- |
| `session` | — | `normal`, `visual`, `visualCells` | `normal` | pi's main editor |
| `session.message` | `session` | `normal`, `visual` | `normal` | inherits `session`'s |
| `input` | — | `insert` on, `normal` off, `visual` on | `insert` | pi's main editor, `editorCursor: true` |
| `tree` | — | `picker`, `normal` | `picker` | pi's `TreeSelectorComponent` |
| `resume` | — | `picker`, `normal` | `picker` | pi's `SessionSelectorComponent` |
| `msg` | — | `normal` | `normal` | its window view; the `msg` window is not focusable, so only `setCurrentWin` reaches it |
| `status`, `footer` | — | `normal` | `normal` | their window views; the dock's rows above and below the prompt |
| `hint` | — | `normal` | `normal` | none; the which-key hint's float, which is not focusable |
| `messages.pager` | — | `normal` | `normal` | its window view; `unbound` consumes keys so none reaches the prompt |
| `images.viewer` | — | `normal` | `normal` | its window view; `unbound` consumes keys so none reaches the prompt |

The modes are `normal` (NORMAL, accent), `insert` (INSERT, success), `visual`
(VISUAL, warning), `visualCells` (V-CELLS, warning) and `picker` (PICKER, no
color). The session's cursor is a cell (`src/defaults/cells.ts`): `j` and `k`
move it, `g g` and `G G` jump to the ends, `l` goes down into a character caret in
the message, and `enter` toggles what is under the cursor. The terminal's own cursor
follows that caret, and draws it when pi's `showHardwareCursor` is on.

`normal`, `visual` and `visualCells` take counts; `insert` and `picker` type digits.
A count repeats a relative motion (`3j`, `2w`, `4l`, `3 ctrl+e`, `2 ]`), and stops at
the end it reaches. Before `g g` or `G G` it goes to that cell, as vim's `5G`. `2x`
in the prompt deletes two characters as one undo step, and `3u` undoes three. The
other commands ignore a count.

### The leader and the native keys

The `neo-pi.defaults` layer defines the alias `<leader>` as `space` and binds the
leader and the per-context keys. In the session log, `i` goes to the prompt in
insert mode. A buffer's context has no `i`: a fullscreen view keeps its keys,
and its owner binds `focus.input` in its own context to hand the prompt over.
`escape` leaves insert or visual, `ctrl+w` then a key moves, closes and resizes windows
(`src/windows/keys.ts`), and the leader reaches pi's actions:

| Keys | Command |
| --- | --- |
| `<leader> ?` | `help.shortcuts`: the shortcut menu |
| `<leader> c` | pi's interrupt |
| `<leader> t`, `f`, `R`, `n` | pi's tree, fork, resume and new session |
| `<leader> r` | `neo-pi.reloadAll`: reload the config, then pi |
| `<leader> m`, `M` | pi's model picker, and `/scoped-models` |
| `<leader> e` | pi's external editor |
| `<leader> y` | pi's copy of the last message |
| `<leader> q` | Quit pi |

In the session's normal mode, `g <` (g then <) runs `notices.pager` and opens the message
history pager; `/neo-pi messages` opens the same pager. In the `messages.pager` context,
`q` and escape close it, and `j`, `k`, `ctrl+d`, `ctrl+u`, `g g` and `G` scroll it.

A click on an inline image, or `enter` on its cell, opens the image viewer (`windows.md`, "The image viewer"). Its keys are
in `images.viewer:normal`; a count repeats a pan, a zoom step or a step through the images.

| Keys | Command |
| --- | --- |
| `h`, `j`, `k`, `l` and the arrows | `images.left`, `images.down`, `images.up`, `images.right` |
| `+`, `=` and `-` | `images.zoomIn`, `images.zoomOut` |
| `0` | `images.fit` |
| `n`, `p` | `images.next`, `images.previous` |
| `q`, escape | `images.close` |

### pi's actions as commands

Each of pi's app keybindings below is a neo-pi command under its pi id
(`APP_ACTIONS` in `src/defaults/index.ts`). A command runs pi's own handler, and a
pi without that handler gets a warning. The ones with no default key are there to
bind in `neo-pi.json` or `neo-pi.ts`:

```json
{ "bindings": { "session:normal": { "<leader> o": "app.tools.expand" } } }
```

| Command | What it does | Default key |
| --- | --- | --- |
| `app.interrupt` | Cancel | `<leader> c` |
| `app.session.tree` | Tree | `<leader> t` |
| `app.session.fork` | Fork | `<leader> f` |
| `app.session.resume` | Resume | `<leader> R` |
| `app.session.new` | New session | `<leader> n` |
| `app.model.select` | Model | `<leader> m` |
| `app.editor.external` | External editor | `<leader> e` |
| `app.message.copy` | Copy last message | `<leader> y` |
| `app.clear` | Clear prompt | none |
| `app.suspend` | Suspend | none |
| `app.thinking.cycle` | Cycle thinking level | none |
| `app.thinking.toggle` | Toggle thinking blocks | none |
| `app.model.cycleForward` | Next model | none |
| `app.model.cycleBackward` | Previous model | none |
| `app.tools.expand` | Toggle tool output | none |
| `app.message.dequeue` | Restore queued messages | none |

### Visual modes

| Key | Context | Mode | Selects |
| --- | --- | --- | --- |
| `v` | `session.message` | `visual` | characters, from the caret |
| `v` | `input` | `visual` | characters of the prompt |
| `V` | `session` | `visualCells` | a range of cells |
| `V` | `session.message` | `visualCells` | leaves the message, then a range of cells |
| `v` | `session` | `visual` | enters the message, then as above |

`y` copies, `d`, `x` and `c` edit the prompt, and escape leaves. A copy flashes what it
took: the cells, the whole message or prompt for `y` in normal mode, and only the
selected characters for `y` in a visual range. In the prompt,
visual mode starts from `input:normal`, so a config that switches `normal` off in
`input` loses it too.

### The help menu

`<leader> ?` runs `help.shortcuts`, which opens a focusable float window
(`src/defaults/help-menu.ts`) built from `modes.help`, `modes.positions` and
`modes.labels`; it draws in fullscreen only. Its keys come from the keymap in the
context `neo-pi.help`: the scroll keys move the cursor, `enter` opens the selected
row's submenu, `backspace` goes back up, `tab` and `shift+tab` step through every
context and mode that is on, and `escape`, `q` or `ctrl+w c` closes it. The menu
registers its context, commands, layer and surface while it is open, and removes
them when it closes. The menu runs nothing.

## User configuration

Both files live in pi's agent directory, from `getAgentDir()`.

### `neo-pi.json`

Data only: it binds keys to registered commands, defines aliases and switches
modes. `neo-pi.schema.json` describes and validates it.

| Key | Meaning |
| --- | --- |
| `timeout`, `leaderTimeout` | Milliseconds a pending sequence waits (1000) and the leader alone (0); `0` waits forever |
| `aliases` | Key aliases, e.g. `{ "leader": "space" }` |
| `modes` | Per context, switch supported modes on or off |
| `bindings` | Scope to keys to a command id, or `null` to mask |
| `windows`, `display`, `messages` | `separators` for the window tree; `fallbackTitle`, `thinkingLabel` and `imageDownscale`, display only; `messages` sets the notice view, show rule, timeouts and history size |

`loadUserConfig()` in `src/host/user-config.ts` reads the file, strips a byte-order
mark, and installs the layer at priority 100. It takes `windows`, `display` and
`messages` out before the keymap sees the rest, because those sections belong to the window tree,
`src/display/settings.ts` and `src/notices`. A broken file becomes one error diagnostic
and an empty layer.

### `neo-pi.ts`

Code, like neovim's `init.lua`. It default-exports a function that receives a
`Config` (`src/host/code-config.ts`) and runs after the JSON, so code wins:

```ts
import type { Config } from "./extensions/neo-pi/src/api/index.ts";

export default (m: Config) => {
	m.set({ timeout: 1000, leaderTimeout: 0 });
	m.map("session:normal", "<leader> G", "session.bottom");
	m.map("session:normal", "y", (h) => h.pi.ui.notify("copied"), "Copy cell");
};
```

| Helper | Does |
| --- | --- |
| `set({ timeout, leaderTimeout })` | Wait times; the file overrides the JSON's |
| `map(scope, keys, action, description?)` | Binds a command id, or a function that becomes a command |
| `unmap(scope, keys)` | Masks a lower layer's binding |
| `alias(name, keys)` | Defines an alias |
| `mode(context, mode, on)` | Switches a supported mode |

The public api is on `Config` as well: `registerContext`, `registerMode`,
`registerCommand`, `setLayer`, `registerSurface`, `registerFocusProvider`,
`subscribe` and `modes()` for the running host. The helpers form one layer, with
source `neo-pi.ts` and priority 110. `m.setLayer` refuses the sources `neo-pi.ts`
and `neo-pi.json`, so the file cannot replace the layer its own data lives in.
Everything registered through `m` is undone before the next run, and each run loads
the file with a fresh instance of pi's own jiti, so edits apply without a reload of pi.

### The `/neo-pi` command

| Argument | Does |
| --- | --- |
| none | Opens `describe(registry())` in a read-only editor |
| `log` | Opens the failures neo-pi recorded in a read-only editor |
| `messages` | Opens the message history pager; warns outside fullscreen |
| `reload` | Re-reads `neo-pi.json` and `neo-pi.ts`; warns when no host runs |
| `force-reload` | Drops every reload hold, names them, then reloads pi |

`describe` prints `Contexts`, `Bindings`, `Masks`, `Commands` and `Problems` when
there are any. A masked binding is marked `(masked at <scope>)`.

### How conflicts are reported

A conflict is a diagnostic of level `warning` from `compile`. `Machine` forwards it
to `Host.report`, which calls `pi.ui.notify("neo-pi: <message>", "warning")` once per
message, and `/neo-pi` lists it under `Problems`.

| Situation | Message |
| --- | --- |
| A binding replaces another source's with a different command, without `override` | `session:normal "j": ext (b) replaces native (a)` |
| A `null` removes another source's binding, without `override` | `session:normal "j": ext removes native (a)` |
| A mask takes a binding away at a broader scope | `session:normal "x": ext hides native (a) at *:normal` |
| A longer sequence can never run | `panel:normal "space c x" never runs: *:normal "space c" runs first` |

`override` silences the first two cases; the others are always reported.

## Worked example: a pane view over pi's picker

A view with a tree, a preview and a bar pane, in three registration steps. `View` is the
extension's own view, and each `*_KEYS` is a map of keys to command ids:

```ts
import { neo, type LayerBindings } from "neo-pi";
import { FILTER_KEYS, PREVIEW_KEYS, TREE_KEYS, VIEW_KEYS, type View } from "./view.ts";

const MODES = { normal: true, insert: true };   // the pane's keys, and the filter's

export function installView(view: View): () => void {
	// 1. Contexts, children of pi's tree context: they inherit its surface and its keys.
	const contexts = [
		neo.keys.registerContext({ id: "tree.tree", parent: neo.defaults.TREE, label: "tree · entries", modes: MODES, defaultMode: "normal" }),
		neo.keys.registerContext({ id: "tree.preview", parent: neo.defaults.TREE, label: "tree · preview", modes: MODES, defaultMode: "normal" }),
		neo.keys.registerContext({ id: "tree.bar", parent: neo.defaults.TREE, label: "tree · bar", modes: MODES, defaultMode: "normal" }),
	];

	// 2. One layer: the shared keys on tree:normal, each pane's keys on its own scope.
	const bindings: LayerBindings = {
		"tree:normal": VIEW_KEYS,
		"tree.tree:normal": TREE_KEYS,
		"tree.preview:normal": PREVIEW_KEYS,
		"tree.tree:insert": FILTER_KEYS,
	};
	const layer = neo.keys.setLayer({ source: "my-tree", priority: neo.keys.EXTENSION_PRIORITY, bindings });

	// 3. Surfaces that claim no component, and keep every unbound key from the prompt behind them.
	const paneSurfaces = ["tree.tree", "tree.preview", "tree.bar"].map((context) =>
		neo.keys.registerSurface({ context, owns: () => false, unbound: (event) => view.unbound(event) }),
	);

	return () => {
		for (const undo of paneSurfaces.reverse()) undo();
		layer();
		for (const undo of contexts.reverse()) undo();
	};
}
```

| Part | Why |
| --- | --- |
| `parent: neo.defaults.TREE` | The pane falls back to the keys of `tree:normal` and to the surface of `tree` |
| A pane's own scope | It wins over the shared keys where both bind the same sequence |
| The `insert` mode on a pane | A filter takes every letter, because the pane's `normal` keys are off |
| `owns: () => false` | The pane never claims pi's focus by itself; `src/windows/surfaces.ts` registers over this surface so the pane's window makes the context current |
| `unbound` returning `true` | The panes cover the screen, so no key may reach the prompt behind them |

To open the view instead of pi's picker in fullscreen, layer on `neo.patch.showTreeSelector` and
return without `next`. For the session picker, use `neo.defaults.RESUME` and
`neo.patch.showSessionSelector`. `neo.patch.showModelSelector` layers on the model selector that
bare `/model` and the `app.model.select` key open; its `searchInput` argument is `/model`'s term.
`neo.patch.showScopedModelsSelector` layers on `/scoped-models`, and `neo.patch.showThinkingSelector`
on `/thinking`. `neo.patch.handleSessionCommand` layers on `/session`.
An `unbound` hook can also type the character into a filter instead of swallowing it.

## Pitfalls

1. **A scope must spell out `*`.** `session:normal` and `*:normal` are different
   scopes, and a binding applies everywhere only in `*:<mode>` or `*:*`.
2. **A mask covers more than its own scope.** A `null` hides the keys in that scope
   and in every scope below it in the chain (`session:normal` reaches
   `session.message:normal`), and it hides the sequences that start with them
   (`space` hides `space n`). A `null` in a wildcard scope cannot reach a narrower one.
3. **A complete sequence shadows a longer one.** A sequence runs as soon as it is
   typed, so `space c x` can never run when `space c` is bound along the same chain,
   and `compile` warns `never runs`.
4. **A dead scope is dropped, not deferred.** A binding in a mode the context does
   not support, or to an unregistered command, is dropped with a warning at compile.
5. **No `normal` binding reaches pi's pickers.** `tree` and `resume` start in
   `picker`, so a wildcard `*:normal` key does not apply there either. Layer on
   `tree:picker` or `tree:normal` instead.
6. **A surface with `owns: () => false` never becomes current on its own.** It needs
   a wrapper, as `ensureSurface` in `src/windows/surfaces.ts` provides for windows,
   and that wrapper is built when the context is focused.
7. **`unbound` decides whether pi sees the key.** No hook, or a hook that returns
   `false`, lets the key through. The `session` surface swallows input that would
   change the prompt (`editsText`), so a stray letter never types into it.
8. **`run(id)` skips the surface.** A command that declines sends nothing to
   `unbound`; the caller decides what the click or menu item does instead.
9. **Config data names registered ids only.** A typo drops the binding with a
   warning, and `__proto__`, `constructor` and `prototype` are reported and left out.
10. **Only `m` is undone between runs of `neo-pi.ts`.** A registration made through
    the imported api, or by a module the file imports, stays until pi reloads.

## Tests

`tests/core.mjs` covers layering, masking, aliases, scopes, conflicts and the cursor with no
pi involved. `tests/config.mjs` covers both config files. `tests/keys.mjs`,
`tests/caret.mjs` and `tests/pointer.mjs` cover the host, the caret and the pointer under real
components.
