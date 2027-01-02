# neo-pi architecture

How the pieces fit, where to change them, and what a change must not break. Read this
before you edit `src/`; read [`README.md`](../README.md) for what neo-pi gives a user.

| Doc | What it holds |
| --- | --- |
| [`README.md`](../README.md) | the principle, the public API in brief, the config files |
| [`src/patch/README.md`](../src/patch/README.md) | how patches on pi internals work, target shapes, layer order |
| [`keys.md`](keys.md) | contexts, modes, commands, binding layers, surfaces, the host's routing, the user config |
| [`windows.md`](windows.md) | buffers, windows, layouts, the prompt dock, the mouse hook, previews |
| [`cells.md`](cells.md) | cells and their actions, blocks, user cells, the copy protocol, animation, `src/ui/` |
| [`TODO.md`](../TODO.md), [`CHANGELOG.md`](../CHANGELOG.md) | the open work, and what each version changed |

The extension entry is
`src/extension/index.ts`, named by the `pi.extensions` field of `package.json`. The package
`neo-pi` has one entry point, `src/api/client.ts`, which every consumer extension imports.

## The consumer api

The entry exports one object, `neo`, and it is the only value a consumer imports:

```ts
import { neo } from "neo-pi";

function title(raw: string): string {
  return neo.ui.oneLine(raw);
}
```

The object holds one namespace per area: `keys`, `cells`, `copy`, `patch`, `defaults`, `ui`,
`windows`, `live` and `preview`. The types, including the classes `Tint`, `BandedLines`,
`Clipped`, `CutLines`, `FoldList`, `Indent`, `Lines` and `Row` as types, and the copy protocol's
four keys come from the same module. No consumer names a file inside `src/`, so a rename there breaks none.

### The client

pi gives every extension its own jiti instance with `moduleCache: false`, so every module a
consumer imports is evaluated again for that consumer. The client reaches 11 modules: itself, `api/slot.ts`, `api/priority.ts`, `core/types.ts`, `defaults/ids.ts`,
`copy/protocol/keys.ts`, `ui/nerd-fonts.ts`, the three patch modules `patch.ts`, `targets.ts` and
`tui.ts`, and `log/index.ts`, which reaches nothing inside `src/`.

The client forwards to the api in the slot `neo-pi.api.v1` (`src/api/slot.ts`). neo-pi's factory
calls `installApi()` (`src/api/install.ts`) right after it opens the log. It stores
the `neo` that `src/api/neo.ts` builds from neo-pi's own modules there, and replays
the registrations clients queued. pi may load neo-pi at any place in its order, so each member
of the client works in one of four ways:

| Kind | Members | Before `installApi()` |
| --- | --- | --- |
| constant | `keys.ANY`, `keys.EXTENSION_PRIORITY`, `keys.NATIVE_PRIORITY`, `defaults.TREE`, `defaults.RESUME`, `defaults.PICKER`, the `copy` keys | defined in the client |
| patch | `neo.patch.*` but `toolDefinition` | the real function: `patch.ts` keeps its own registry on `globalThis` |
| registration | `QUEUED` in `client.ts`: the `keys` and `cells` calls that return a disposer, `ui.registerRail` and `ui.registerTool` | queued, and the call returns a disposer |
| forwarded | the rest | throws a named error |

A disposer drops its registration while it waits and ends it once it ran. A queued call that
throws does not stop the flush: `takeQueueErrors()` hands it to neo-pi's `session_start`, which
reports it. On `session_shutdown` with `reason: "reload"`, `queueUntilInstall()` makes
registrations wait for the copy the reload loads, and the old api keeps serving draws until then.

A new registration that returns a disposer belongs in `QUEUED`. A new function a factory must
call at load, and whose result it reads, needs to live in the client like `patch`. Classes are
types in the client: a consumer constructs one at draw time through its namespace, as
`new neo.ui.Lines(...)`.

Read a forwarded member per call, as `neo.ui.oneLine(text)`. Never capture one at module scope,
as `const { oneLine } = neo.ui`, because a `/reload` installs a new api behind it. Pass a whole
namespace around only where the value is read after the factory returns.

`tests/harness.mjs` calls `installNeoPiApi()` at load, so a suite that loads one consumer
extension on its own still has the api a real process would have.

## Unstable areas

neo-pi is at 0.2.1, and any release may break the api. These areas are unstable:

- **`windows`** and its types (`Buf`, `LineBuf`, `ComponentBuf`, `Win`, `OpenConfig`,
  `FloatConfig`, `Layout`): the buffer types, the float options and the built-in buffers.
- **Internals:** any file under `src/`, the `globalThis` state keys, and the pi internals
  behind `neo.patch`'s targets. A pi upgrade may move a target (`piVersions` in
  `package.json`).

## Reload holds

A `/reload` tears every extension down and starts it again, so anything an
extension runs behind pi's back dies with it: a subagent, a workflow run, a
watcher. pi refuses a reload while its own agent streams or compacts, and pi
has no event that lets an extension refuse one.

An extension that runs such work takes a hold, and pi refuses every reload
until the last one is released:

```ts
import { neo } from "neo-pi";

const release = neo.keys.holdReload("2 subagents are running");
release();   // harmless twice; the reload runs as soon as no hold is left
```

The refusal names the reasons, in the style of pi's own warning: `Cannot reload
while 2 subagents are running.` A reason is phrased to follow "while", and it
may be a function, read when a reload asks, so a hold can speak for a count that
changes beneath it.

The registry is on `globalThis`, like the rest of neo-pi's state: a hold
outlives the reload of the extension that took it, and the release taken before
the reload still ends it after.

Every path that reloads is covered. In the TUI that is `/reload`, any key bound
to it and an extension command's `ctx.reload()`, which pi answers with a warning
in the prompt's status line. Print and rpc mode answer the same `ctx.reload()`
by rejecting the call, there being no status line to write to.

A hold may also carry `stop`, a callback that ends its work and resolves once
it has ended. A reload never calls it: stopping is for a caller that must move
the session anyway, such as a jump to another tree entry, which asks the holders
to stop first and reads `neo.keys.activeHolds()` to find them.

A hold whose release is never called refuses every reload until pi restarts.
`/neo-pi force-reload` is the way out: it drops every hold, names the ones it
dropped in its notice, and reloads pi. Whatever work those holds spoke for ends
with the reload, which is why the command is not the default.

## The three layers

`core/` is the model and imports no pi at all. `host/` runs that model against pi.
`defaults/` is pi's own modal set, written against the public api exactly as another
extension would write it.

```mermaid
flowchart TD
  ext["another extension"] --> api["api/ (client.ts for consumers)"]
  code["neo-pi.ts / neo-pi.json"] --> host
  api --> core["core/"]
  api --> host["host/"]
  api --> defaults["defaults/"]
  host --> core
  defaults --> api
  host --> pi["pi: keys, focus, TUI"]
```

| Layer | Holds | Imports |
| --- | --- | --- |
| `core/` | contexts, modes, commands, binding layers, the keymap compiler, the `Machine` cursor | nothing from pi |
| `host/` | `Host`, surfaces, focus, the indicator, the hint, the config loaders | pi, `core/`, and also `patch/`, `windows/`, `ui/`, `display/` |
| `defaults/` | `registerDefaults()`: the contexts, modes, commands and bindings pi ships with | pi, `api/`, `copy/`, `windows/`, and also `core/`, `host/`, `ui/` directly |

A key travels one way: `Host.handle(data)` → `Machine.feed(key)` → the compiled keymap in
`core/keymap.ts` → a `Command<PiHost>` registered under an id. `core/types.ts` says what a
context, a mode, a scope and a layer are; no file in `core/` names a pi type.

## Every directory under `src/`

One row per directory. Main files are the ones a change usually starts from.

| Directory | What it does | Main files |
| --- | --- | --- |
| `actions/` | The menu on a transcript cell, opened by a right-click or `.`, and the commands that run a cell's action from a key | `index.ts` (`installActions`), `hover.ts` (`patchCell`, `patchMouseDispatch`), `menu.ts`, `commands.ts`, `toggle.ts`, `target.ts`, `state.ts` |
| `api/` | The consumer api, the internal barrel, and the reload holds | `client.ts` (`neo` for consumers), `slot.ts` and `install.ts` (`installApi`, the queue), `neo.ts` (the `neo` neo-pi installs), `index.ts` (`registerSurface`, `getModes`, `runSlash`, `runAction`, `NATIVE_PRIORITY`, `EXTENSION_PRIORITY`), `reload.ts` (`holdReload`, `activeHolds`, `dropHolds`) |
| `blocks/` | The one layer on `AssistantMessageComponent.updateContent`, and the splitters that turn part of a reply into a block | `layer.ts` (`installBlocks`), `registry.ts` (`registerBlockSplitter`), `cells.ts` (`installBlockCells`), `code.ts` (`registerCodeRenderer`), `fences.ts`, `table.ts`, `markdown.ts` |
| `cells/` | The cell protocol: which components are cells, what a kind offers, and how a kind folds | `registry.ts` (`registerCell`, `cellTypeOf`, `onCellRegistered`), `actions.ts` (`cellActions`, `registerCellAction`), `folds.ts`, `parts.ts` (`cellPartAt`), `entries.ts` (`entryOf`), `clipboard.ts` (`copyPngToClipboard`) |
| `copy/` | What a fullscreen selection copies and highlights, from source text rather than screen rows | `selection.ts` (`installSelection`), `table.ts` (`installTableSelection`), `protocol/`, `markdown.ts`, `messages.ts`, `box.ts`, `tool-cell.ts`, `settings.ts`, `index.ts` (`installCopy`) |
| `core/` | The application-independent modal-key model, and the one read of a shared `globalThis` slot | `types.ts`, `registry.ts` (`registry`, `registerContext`, `setLayer`), `keymap.ts` (`compile`), `machine.ts` (`Machine`), `config.ts` (`userLayer`), `help.ts`, `describe.ts`, `global.ts` (`sharedState`) |
| `defaults/` | pi's native set, registered through the api like any extension | `index.ts` (`registerDefaults`), `cells.ts` (`SESSION`), `message.ts` (`MESSAGE`), `caret-cursor.ts`, `visual.ts`, `prompt.ts`, `prompt-visual.ts`, `viewport.ts`, `pickers.ts` (`TREE`, `RESUME`, `PICKER`), `help-menu.ts`, `ids.ts` (`NORMAL`, `INSERT`, `VISUAL`, `INPUT`), `editor.ts` (`EditorInternals`) |
| `display/` | What neo-pi changes in pi's own drawing, and the switches | `fallback-title.ts`, `thinking-label.ts`, `image-downscale.ts`, `settings.ts` (`displaySettings`, `readDisplay`), `index.ts` (`installDisplay`) |
| `extension/` | The factory pi loads: checks that one copy runs and that pi is in the verified range, installs everything, runs the session, and tears it down | `index.ts`, `guard.ts` (`claimInstance`, `releaseInstance`), `pi-version.ts` (`takePiVersionWarning`, `piVersionWarning`) |
| `host/` | Runs the core against pi's input, focus and UI, and loads the config files | `host.ts` (`Host`), `surfaces.ts` (`registerSurface`, `subscribe`), `focus.ts` (`Focus`), `indicator.ts` (`showIndicator`, `claimIndicator`, `formatMode`), `hint.ts`, `keys.ts`, `jump-hint.ts`, `locate.ts`, `attach.ts` (`attachBelow`), `tint.ts`, `editor-cursor.ts`, `editor-layout.ts` (`wrapEditorLayout`), `immediate.ts` (`renderConsumedKey`), `autocomplete.ts` (`closeAutocomplete`, `installAutocompleteRefresh`), `renderer.ts` (`onRendererStart`), `user-config.ts` (`loadUserConfig`, `loadDisplaySettings`), `code-config.ts` (`loadCodeConfig`, `Config`) |
| `live/` | Animated glyphs, written between frames without a re-render | `index.ts` (`live`, `spinner`, `elapsed`, `dropLive`, `installLive`), `layer.ts`, `state.ts` |
| `log/` | The one place every failure goes: a ring of entries on `globalThis`, `neo-pi.log` in pi's agent directory, and a notice for the user | `index.ts` (`record`, `capture`, `installLog`, `forgetNotices`, `logEntries`, `describeLog`) |
| `notices/` | Ephemeral messages over a covering layout: pi transcript layers, `neo.notify`, the float and `msg` window views, the history ring and its pager | `install.ts` (`installNotices`), `source.ts`, `state.ts`, `config.ts` (`readMessages`), `notify.ts` (`notify`), `render.ts`, `float.ts`, `window.ts`, `pager.ts` (`openPager`, `closePager`), `view.ts` |
| `patch/` | Layered patches on pi internals, one wrapper per method per process | `patch.ts` (`patch`, `original`, `owners`), `targets.ts`, `tui.ts` (`captureTui`), `interactive.ts` (`toolDefinition`), `messages.ts` (the message behind a live component), `children.ts` (a container's rows on every supported pi), `reload.ts`, `README.md` |
| `preview/` | A session's entries drawn the way pi's log draws them, at a width | `index.ts` (`drawPreview`), `entry.ts`, `cells.ts`, `compact.ts`, `cache.ts`, `still.ts`, `types.ts` |
| `resize/` | Draws the cells on screen first after a terminal resize, and the rest when the width holds still or input arrives | `index.ts` (`installResize`) |
| `ui/` | Components and helpers other extensions draw with, reached through `neo.ui`; no index | `frame.ts`, `lines.ts`, `rows.ts`, `chips.ts`, `folds.ts`, `action-strip.ts`, `tool-frame.ts`, `rail.ts`, `tool-box.ts`, `cell-chrome.ts`, `tool-glyph.ts`, `tool-name.ts`, `tool-style.ts`, `spinner.ts`, `glass.ts`, `pointer.ts`, `ansi.ts`, `fit.ts`, `text.ts`, `nerd-fonts.ts`, `output-pad.ts`, `view-repaint.ts` |
| `viewer/` | The image viewer a click on an inline image opens (see `windows.md`, "The image viewer") | `viewer.ts` (`startImageViewer`, `openViewer`, `viewerCommands`), `click.ts` (`installImageViewerClick`), `images.ts` (`sessionImages`), `geometry.ts` (`place`) |
| `user/` | The hook an extension draws user messages with; neo-pi owns the one patch that calls it | `cell.ts` (`registerUserCellRenderer`), `layer.ts` (`installUserCell`) |
| `wheel/` | Velocity-based wheel acceleration in fullscreen on macOS | `index.ts` (`installWheel`) |
| `windows/` | Buffers and windows, modelled on neovim, inside pi's fullscreen layout, and floats outside the tree, drawn as pi-tui overlays on the fullscreen mount; pi's transcript and its prompt dock are built-in buffers in the default tree (see `windows.md`) | `windows.ts` (`openWin`, `winClose`, `winMove`, `winSetConfig`, `defaultTree`), `floats.ts` (`FloatView`, `openFloat`, the overlay attach and detach, `floatRect`, `focusFloat`), `buffers.ts` (`createBuf`, `sessionBuf`, `statusBuf`, `promptBuf`, `footerBuf`), `tree.ts` (`auto`), `layout.ts` (`openLayout`), `pane.ts`, `separator.ts`, `size.ts`, `keys.ts` (`windowBindings`), `mount.ts` (`installWindows`, `adoptMounted`, the `switchTuiMode` layer), `surfaces.ts`, `events.ts` (`on`), `state.ts`, `types.ts` |

Outside `src/`: `package.json` (exports and the `pi.extensions` entry), `neo-pi.schema.json`
(validates `neo-pi.json`), `README.md`, `TODO.md` and `docs/` (this file, `keys.md`, `windows.md` and `cells.md`).

## Startup order

`src/extension/index.ts` runs the factory once per load, then one session at a time.

| Phase | What it does | Why |
| --- | --- | --- |
| Load | `guard.ts`, the entry's first import, then `claimInstance()` after every import | a copy from another directory is refused before any module installs a patch layer; a copy whose later import throws leaves no claim |
| Load | `installLog({ dir })`, `installApi()` | failures reach the log file before a session UI exists, and registrations queued by extensions loaded earlier replay |
| Load | `installBlocks()`, `installBlockCells()` | pi may draw a transcript before `session_start`, and every reply goes through it |
| Load | `installWindows()` | the window tree takes pi's root as pi sets it, and pi mounts before a late load such as `/reload`; one layer on `switchTuiMode` detaches every float window's overlay before pi checks its overlay stack and attaches them again after it |
| Load | `installResize()` | its layers sit on the renderer's prototype and on `Container`, so they need no session |
| Load | `installNotices()` | layers on `showError`, `showWarning` and `showStatus`, and syncs the notice views on notice, cover and TUI-switch changes |
| Load | `installLive()` | the animation starts before `session_start`, and the session start restarts it |
| Load | `installActions(pi)`, `installUserCell(pi)` | each registers the `session_start` listener it needs, and one added later misses this session's start |
| Load | `loadDisplaySettings()`, then `installDisplay(pi)` | this drawing runs in regular mode too, where no session loads `neo-pi.json` |
| Load | `installWheel(pi)` | it listens for `session_start` itself, and patches the fullscreen renderer |
| Load | `installAutocompleteRefresh()` | it patches the editor's prototype, and pi's menu is the same in regular mode |
| Load | the `/neo-pi` command, and the `session_start` and `session_shutdown` handlers | pi takes the listeners when it emits, so all of them exist before the first event |

At `session_start`, in this order:

| Step | Call | What it does |
| --- | --- | --- |
| 1 | `stop?.()` | tears down a host left from an earlier session |
| 2 | `installLog({ dir, notice })`, `setCopyCwd(...)` | failures from here on also show in the session's UI; copy settings read the session's project, and skip it when the project is untrusted |
| 3 | `takeQueueErrors()`, then `takePiVersionWarning()` | reports queued registration failures, and warns when pi is outside `piVersions` or its version or range cannot be read |
| 4 | `ctx.mode !== "tui"` returns | print and rpc sessions get no UI layer |
| 5 | `captureTui(ctx.ui)`, then return when it is undefined | gets pi's fullscreen TUI, and stops when there is none |
| 6 | `setNoticeTheme(ctx.ui.theme)`, `stopLive = installLive(tui)`, `adoptMounted(tui)` | the notices draw in the session theme, the animation restarts for the new session, and windows take a mounted root over |
| 7 | `begin(renderer)`, only when `tui.mode === "fullscreen"` | the host, the native set and the config files |

Inside `begin`, in this order: the `neo-pi.reload` and `neo-pi.reloadAll` commands,
`registerDefaults()`, `showIndicator(ctx.ui)`, `new Host(ctx, tui, SESSION)`,
`loadUserConfig()`, `surfaces().api = started`, `ctx.ui.onTerminalInput`,
`started.start(renderer)`, then `apply(false)`. `apply` loads `loadUserConfig()` again and
then `loadCodeConfig()` (code wins over data), and reports diagnostics. It runs after
`start`, so a code config can reach the running host through `m.modes()`. Each step pushes its undo before the next one can throw, so a failed start
cleans up after itself.

The host also starts on a later fullscreen renderer: `onRendererStart` reports each renderer
pi starts. That is how a session that began in regular mode and switched through `/settings`
gets a host, and how a switched renderer keeps it.

A key the host consumes never reaches the focused component, so pi does not render right after
it. When the binding left a content frame pending, `renderConsumedKey` (`host/immediate.ts`)
calls pi's `requestImmediateRender`, so the key does not wait for the throttle.

At `session_shutdown`:

| Call | Stops | Keeps |
| --- | --- | --- |
| `stop?.()`, the teardown | the host, the terminal-input listener, the renderer listener, the indicator, the native set, the two config commands, the user and code layers, `surfaces().api` | the patch wrappers, and every block, cell and hook registration |
| `stopLive()` | the animation timer and the in-place writes | the layer on `applyLineResets` that strips the markers, since a cached line still holds them |
| `stopActions()` | the cell commands and the session watching | the menu and mouse press patches |
| `queueUntilInstall()`, only when `reason` is `"reload"` | direct registrations: they wait for the copy the reload loads | the old api, which serves draws until then |
| `closePager()` | the message history pager layout and its cover token | visible notices and the history ring |
| `stopViewer()` | the image viewer's layout, its uploads and this session's context | the click layer |
| `releaseInstance()`, only when `reason` is `"reload"` | this copy's claim on the process | the import check that still refuses a second copy beside a live one |

pi fires `session_shutdown` with `reason: "reload"` before it re-evaluates the modules, then
`session_start` with `reason: "reload"`. So `/reload` runs the factory again, and the
disposers above run once per reload.

### Load time

pi loads neo-pi through jiti, one file at a time, so the import is jiti's work per file plus
neo-pi's own code. Keep these rules:

- **jiti's file cache stays on.** Without it, every start loads Babel and transforms `neo-pi.ts`
  again.
- **No build step to Node's own TypeScript.** `--strip-types` rejects TypeScript parameter
  properties, which neo-pi uses.
- **Lazy loading is for one large subsystem**, as pi's `*.lazy.ts` leaves are: a one-line
  `export const loadX = () => import("./x.ts")`, called from one async entry. `copy/` and
  `preview/` have synchronous callers. `api/neo.ts` loads in the factory, because clients read
  its members synchronously.
- **No dependency of neo-pi's own.** pi evaluates it again for neo-pi.

## State on `globalThis`

Every shared registry lives on `globalThis` under a `Symbol.for` key; the table lists them all.
A module copy that `/reload` re-evaluates finds what the previous copy stored, and an extension
that loads before or after neo-pi shares the same maps.

| State | `Symbol.for` key | File |
| --- | --- | --- |
| contexts, modes, commands, layers | `modal-keys.registry.v1` | `core/registry.ts` |
| surfaces, focus providers, subscribers, the running host | `pi.neo-pi.surfaces.v1` | `host/surfaces.ts` |
| patch layers, one map per target | `pi-patch.registry.v2` | `patch/patch.ts` |
| block splitters | `neo-pi.blocks.registry` | `blocks/registry.ts` |
| the code renderer hook | `neo-pi.blocks.code-renderer` | `blocks/code.ts` |
| cell kinds, and the actions added to a kind | `neo-pi.cells.registry`, `neo-pi.cells.actions` | `cells/registry.ts`, `cells/actions.ts` |
| a tool's look (glyph and label) | `neo-pi.tools.v1` | `ui/tool-style.ts` |
| the copy protocol keys | `pi-copy/copy-selection`, `pi-copy/selection-rows`, `pi-copy/selection-columns`, `pi-copy/selection-offset` | `copy/protocol/keys.ts` |
| the table press being dispatched, and the selection anchored on a table | `neo-pi/copy-table-state` | `copy/table.ts` |
| the table press hook a block calls | `pi-copy/table-press` | `copy/protocol/table.ts` |
| the lines a component rendered behind a decoration | `pi-copy/decorated-lines` | `copy/protocol/selection.ts` |
| the session's project directory for copy settings | `neo-pi/copy-cwd.v2` | `copy/settings.ts` |
| buffers, windows, the mounted layout tree, the ordered list of floats | `pi.neo-pi.windows.v3` | `windows/state.ts` |
| live glyph slots | `pi.live-glyphs.v3` | `live/state.ts` |
| logged failures, the messages shown to the user, and the file sink | `neo-pi.log.v1` | `log/index.ts` |
| the user-cell renderer | `neo-pi.user-cell.renderer` | `user/cell.ts` |
| the rail painter | `neo-pi.rail.painter` | `ui/rail.ts` |
| the image viewer and this session's context | `neo-pi.viewer.v1` | `viewer/viewer.ts` |
| the display switches | `neo-pi.display.settings` | `display/settings.ts` |
| the thinking label hook | `neo-pi.display.thinking-label` | `display/thinking-label.ts` |
| the resized images, their queue and the TUI | `neo-pi.display.image-downscale` | `display/image-downscale.ts` |
| the mode indicator and its claim | `pi.neo-pi.indicator.v1` | `host/indicator.ts` |
| pointer move and press listeners | `pi.hover.listeners` | `ui/pointer.ts` |
| reload holds | `neo-pi.reload-holds.v1` | `api/reload.ts` |
| the api `neo-pi` forwards to, and its queue | `neo-pi.api.v1` | `api/slot.ts` |
| the one-copy claim | `neo-pi.instance.v1` | `extension/guard.ts` |
| the pi version warning taken flag | `neo-pi.pi-version-warned.v1` | `extension/pi-version.ts` |
| the pointer press and the open menu | `pi-neo-pi/actions-state` | `actions/state.ts` |
| the visual anchor in the prompt, the caret in a message, the clipboard writer | `pi.neo-pi.prompt-visual.v1`, `pi.neo-pi.message.v1`, `pi.neo-pi.clipboard.v1` | `defaults/prompt-visual.ts`, `defaults/message.ts`, `defaults/visual.ts` |
| pi's live `InteractiveMode` | `pi-neo-pi/interactive-mode.v1` | `patch/interactive.ts` |
| the message behind each live message component | `pi-neo-pi/messages.v1` | `patch/messages.ts` |
| attached rows below transcript cells, and their host | `neo-pi.attach.v1` | `host/attach.ts` |
| the transcript whose cells off screen still show an earlier width | `neo-pi.resize.v1` | `resize/index.ts` |
| visible notices, history and messages settings | `neo-pi.notices.v1` | `notices/state.ts` |
| the notices float buffer and window (`{ buf, win }`) | `neo-pi.notices.float.v2` | `notices/float.ts` |
| the message history pager buffer and layout | `neo-pi.notices.pager.v1` | `notices/pager.ts` |

Rules that keep load order and `/reload` safe:

- **Read a slot through `sharedState`.** `core/global.ts` holds the `globalThis` cast, so
  every registry above reads the value another module copy stored. The exceptions keep their
  own cast: `copy/protocol/`, `patch/` and `log/`, which load into every consumer and import
  nothing from `core/`; `api/slot.ts`, which every consumer evaluates; and `extension/guard.ts`
  and `extension/pi-version.ts`, which run before the entry imports `core/`.
- **Re-register on every load.** Call `registerContext`, `registerMode`, `registerCommand`,
  `setLayer`, `registerSurface`, `registerCell`, `registerBlockSplitter`,
  `registerRail` and `registerUserCellRenderer` from the factory or the session start, every time. Never guard
  with "already registered".
- **The same id or source replaces the earlier entry.** `put()` in `core/registry.ts` sets the
  value under its id and keeps that id's place in the order; `registerSurface` keeps the
  context's place; `setLayer` replaces a layer by `source`; `patch` replaces a layer by `owner`.
- **State a patch layer reads lives on `globalThis`.** pi loads modules without a cache, so a
  copy re-registered after a reload closes over module state that never saw the UI session.
  `actions/state.ts` is the worked example.
- **Look the host up per call.** `getModes()` returns `undefined` while no fullscreen host runs,
  and a reload replaces the host behind it.
- **Subscribe once.** `subscribe(listener)` outlives a host replacement, calls the listener at
  once with the current state, and returns the function that ends it.
- **A hold outlives its holder.** `holdReload` stores its entry on `globalThis`, so a hold taken
  before a reload still refuses one after it, and a release taken before still ends it.

## Fullscreen and regular mode

`Host.handle` reads `tui.mode` per key, since `/settings` can switch the mode with no session
event. Everything modal lives behind that check.

| Feature | Fullscreen | Regular mode |
| --- | --- | --- |
| modal keys, contexts, modes, the cell cursor, the caret, visual modes | yes | no; the host never starts |
| buffers and windows, layouts | yes | no; `openWin` for a split throws outside fullscreen |
| the copy layer and pi's selection pipeline | yes | no; `registerDefaults()` installs it at session start |
| the cell menu, the focus tint, the highlight on the cell under the pointer, the hint, the indicator | yes | no; the menu needs the host or the pointer, and mouse input reaches components in fullscreen only |
| block splitters, tables, code fences, the user-cell hook | yes | yes; installed at load, before the first draw |
| the display features, `fallbackTitle` and `thinkingLabel` | yes | yes; the switches are read at load for this reason |
| the display feature `imageDownscale` | yes | no |
| live glyphs | in-place writes | no; `live()` returns plain text, since pi-tui ≥ 1.10 draws regular mode without `applyLineResets` |
| a resize that draws the cells on screen first | yes, on pi-tui ≥ 1.11, while the transcript follows its end | no |
| wheel acceleration | yes | no; a `TuiMainScreen` has no accelerator to patch |
| an autocomplete menu that follows deleted text | yes | yes; the layer sits on the editor's prototype |
| reload holds | yes | yes; the layers sit on both reload paths |

## Dependency rules

neo-pi is the centre: every other extension reaches shared code through it by package name.
`tests/boundary.mjs` checks neo-pi's side, and the consumer tree checks the other side.

neo-pi has no dependencies. It uses only what pi provides: pi's packages, Node's built-ins,
and pi's own jiti, which `host/code-config.ts` resolves from `getPackageDir()` to read
`neo-pi.ts`.

| Rule | What the test does |
| --- | --- |
| a file under `neo-pi/src` imports only `neo-pi/` paths, `@earendil-works/*` and `node:*` | refuses any other package name, and any path that resolves outside `neo-pi/` |
| a dynamic import names a literal path | reports a concatenation and a template with a substitution rather than passing them |
| another extension imports `neo-pi`, and nothing under it | refuses a relative path into `neo-pi/` and any `neo-pi/` subpath |
| nothing outside `neo-pi/` names `assistantUpdateContent` or "`AssistantMessageComponent.updateContent`" | neo-pi owns that target; register a splitter instead |
| `showTreeSelector`, `showSessionSelector`, `showModelSelector`, `showScopedModelsSelector` and `showThinkingSelector` stay open | neo-pi only declares them, so an extension that replaces a picker may layer on them |

The scan reads static imports and re-exports, `import()`, `require()`, `jiti.import`, a path
held in a `const`, `let` or `var`, and a template literal without a substitution.

### The principle: neo-pi preserves pi's default behavior

neo-pi is a superset of pi's harness and never changes the agent. It adds an API and TUI
improvements; it registers no tools, sends or rewrites no messages, edits no system prompt,
and changes no model, thinking level or turn. Anything that changes what the agent sees or
does belongs in another extension that uses the API. With a feature off or unused, pi behaves
as it does without neo-pi. Read the full statement in
[`README.md` § Principle](../README.md#principle-neo-pi-preserves-pis-default-behavior).

## Patches on pi internals

[`src/patch/README.md`](../src/patch/README.md) is the reference. In short: extensions never
assign to pi prototypes themselves. They add a layer to a target declared in `targets.ts`, one
layer per `owner`.

| Rule | Effect |
| --- | --- |
| one wrapper per method per process, on `globalThis` | `/reload` and several extensions share it, and a re-patch replaces the owner's layer |
| a target resolves by duck typing, with no version gate | a moved method fails `check:patches` instead of failing quietly |
| a layer that throws is dropped for the process | pi's own method runs again, instead of every message throwing |
| never patch a method through the TUI proxy | a write through it lands on the renderer that is live, and `/settings` builds another |
| a new target goes in `targets.ts` with a doc comment | the entry names the private state a layer reads, and who layers on it |

```ts
import { neo } from "neo-pi";

const dispose = neo.patch.patch(neo.patch.componentRender(ToolExecutionComponent.prototype), {
  owner: "my-extension",
  order: 0,
  around(next, width) {
    const lines = next(width);
    // draw over `lines`; return what replaces them
    return lines;
  },
});
```

The shapes, the layer order on shared targets and the list of users are in
[`src/patch/README.md`](../src/patch/README.md).

## Working on neo-pi

`npm install` installs the pi packages that `package.json` pins as dev dependencies.

| Command | What it runs |
| --- | --- |
| `npm run check` | `tsc --noEmit` over `src/` |
| `npm test` | every suite under `tests/`, one process each and several at a time; `node scripts/test.mjs windows keys` runs the suites named, and `windows` is every `windows-*` suite. `TEST_JOBS` sets how many run at once |
| `npm run check:patches` | every target in `src/patch/targets.ts` still resolves on this pi, except one whose `since` names a later pi |
| `npm run profile` | CPU, retained heap and GC beside pi without neo-pi, over the fake-terminal TUI; `--frames`, `--entries` and `--keys` change the workload |

The suites load neo-pi through jiti with pi's own alias map, from `tests/harness.mjs`. A suite covers
one area and takes its screen from `tests/support/`: `windows.mjs` mounts neo-pi's windows over pi's
dock, and `session.mjs` boots a transcript and a prompt to drive with keys and the mouse. A check that
bounds a time goes in `speed`, which runs alone after the others.
`PI_NODE_MODULES=/path/to/node_modules` runs them against another pi build, such as a managed
install under `~/.pi/agent/install/releases/<version>/node_modules`.

| Suite | Area |
| --- | --- |
| `boundary` | the import rules above |
| `core` | `core/`: layering, `null` masks, aliases, the scope chain, conflicts, the cursor; no pi |
| `model-keys` | an exhaustive walk of the key cursor's reachable states, against the invariants of `docs/keys.md` |
| `config` | `neo-pi.json` and `neo-pi.ts`: layers, reserved names, a byte-order mark |
| `client` | the client: constants, the queue, forwarding |
| `keys` | host and defaults: contexts at pi's editor, leader, escape, swallowing, overlays |
| `autocomplete` | pi's menu after a key that deletes text |
| `caret` | the caret inside a message: wide characters, a message that changes or goes, leaving |
| `counts` | digits before a key |
| `pointer` | a move over a cell, and the right-click menu, through pi's renderer |
| `cell-list` | the cells the cursor walks follow the transcript |
| `actions` | the cell menu, its anchor, and the commands the keys run |
| `user-cell` | the user-cell renderer, and pi's own drawing with none |
| `display` | the readable tool title and the `Thinking:` label |
| `image-downscale` | inline images sent at the size of their cells |
| `image-viewer` | a click on an inline image, and the viewer's zoom, pan, navigation, uploads and close |
| `focus` | focus: cell navigation, scrolling to focus, the tint, focus providers |
| `copy`, `copy-selection` | the copy pipeline under pi's fullscreen selection; which selections a table answers |
| `select-keep` | a selection survives a resize and streamed output; a table's cells select as a block |
| `resize` | the first frame at a new width, a drag, and what settles the cells off screen |
| `yank` | `y` in each context, and the flash that names what it took |
| `render` | the host against a renderer pi builds later, and a session that starts in regular mode |
| `blocks`, `tables` | the block hook and splitter order; tables as cells |
| `windows-tree`, `windows-separators` | splits, sizes, `ctrl+w`; the lines between windows |
| `windows-buffers` | rows, images, the mouse hook, component buffers |
| `windows-layout`, `windows-dock` | `openLayout` and covering layouts; pi's dock as windows, prompt holds |
| `windows-float` | float windows |
| `windows-fullscreen`, `windows-late` | leaving fullscreen, another renderer, a reload; a load after pi mounted |
| `locate` | `frameRect` |
| `model-windows` | seeded random sequences of the window api's calls: the state invariants after each call, and that a call which throws leaves the state unchanged (`PI_MODEL_SEEDS`, `PI_MODEL_STEPS` set the search) |
| `notices` | `neo.notify`, the notices float and window, the history |
| `preview` | the session preview and its cache |
| `patch` | `src/patch` itself: order, replacement, disposal, errors |
| `patch-renderer` | layers and listeners across a new renderer and a `/reload` |
| `wheel` | the wheel curve, and a sideways scroll |
| `reload-hold` | holds on both reload paths, and `/neo-pi force-reload` |
| `attach` | rows attached below a cell: growth, close, a removed cell, the cursor |
| `entries` | `entryOf`: the session entry behind a cell |
| `log` | the log: repeats, notices, the file and its rotation, `capture` |
| `memory-guard` | no checks: the harness's guard, which kills a suite that holds over 4 GB |
| `live` | live glyph slots: markers, in-place writes, cut slots, `requestRepaint` |
| `live-session` | live slots in a transcript that scrolls and loses cells |
| `images` | rows that hold an inline image |
| `speed` | the cost of a key, a frame, a copy's flash, the caret and a large image |
| `pi-version` | `piVersions` and the warning outside it |

## Pitfalls

- **Do not register at session start what pi needs at load.** `installBlocks` and
  `installWindows` run in the factory, and the display switches are read there too.
- **Do not patch a TUI method through the proxy.** `/settings` builds a new renderer and the
  layer stops running; declare the target on `TuiAltScreen.prototype` instead.
- **Do not close over module state in a patch layer.** Use `globalThis`, or a reload hands the
  layer a copy that never saw `session_start`.
- **A layer that throws is dropped for the rest of the process.**
- **Do not patch `AssistantMessageComponent.updateContent` from another extension.** Register a
  block splitter. The consumer tree's boundary test refuses the patch.
- **Never patch pi's pickers from neo-pi.** `showTreeSelector`, `showSessionSelector`,
  `showModelSelector`, `showScopedModelsSelector` and `showThinkingSelector` stay open for the extensions that replace them.
- **A hold whose release never runs refuses every reload until pi restarts.** The command
  `/neo-pi force-reload` drops every hold, and names the ones it dropped.
- **`openWin` for a split throws outside fullscreen.** So does `openLayout`; a window has no
  place in a layout that does not exist. A float needs no mount.
- **A live slot names one place on screen and keeps its width.** Two cells need two ids, and
  the slot must not sit inside an OSC 8 hyperlink.

