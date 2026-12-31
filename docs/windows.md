# neo-pi windows: buffers, layouts and previews

How neo-pi gives another extension buffers and windows in pi's fullscreen layout, how a
layout covers the screen, how a buffer takes the mouse, and how a buffer draws a session.
The readers are agents that change neo-pi or build on `neo-pi`.

A **buffer** holds content that a component draws at a window's width and height. A
**window** is a view of one buffer, with its own scroll position, and windows split their
area in a tree that nests. A **float** is a window outside that tree, drawn as one pi-tui
overlay on the fullscreen mount, as neovim's `nvim_open_win` makes one. Window 1 is the session
log, in the built-in `session` buffer, which pi itself draws through its own scroll view. pi's
prompt dock is three more built-in buffers, `status`, `prompt` and `footer`, each in a window of
the tree, so the prompt can be placed, hidden or replaced like any window. See [The built-in
buffers](#the-built-in-buffers) and [Float windows](#float-windows).

## Where the code is

| File | What it holds |
| --- | --- |
| `src/windows/index.ts` | the module's exports |
| `src/windows/types.ts` | `Buf`, `BufMouseEvent`, `Win`, `Layout`, `LayoutSpec`, `Events`, `OpenConfig` (`SplitConfig` or `FloatOpenConfig`), `FloatConfig`, `FloatPlacement`, `MoveConfig`, `Size`, `Sizing`, `SESSION_CONTEXT`, `STATUS_CONTEXT`, `PROMPT_CONTEXT`, `FOOTER_CONTEXT` |
| `src/windows/buffers.ts` | `createBuf`, `listBufs`, `bufRedraw`, `sessionBuf`, `bufDelete`; `statusBuf`, `promptBuf`, `footerBuf` |
| `src/windows/windows.ts` | `openWin`, `winClose`, `winSetBuf`, `setCurrentWin`, `winScroll`, `winMove`, `defaultTree`, the movement helpers, `setWindowSeparators`, `winSetConfig` |
| `src/windows/floats.ts` | the float window: `FloatView` (the overlay component), `openFloat`, the attach and detach of its overlay, `floatRect`, `focusFloat` |
| `src/windows/layout.ts` | `openLayout`: the spec, its sizes, and the handle that closes it |
| `src/windows/mount.ts` | the six pi patches (see [Leaving fullscreen](#leaving-fullscreen)), `takeScreen` and `releaseScreen`, `adopt` and `leave`, `holdPrompt`, and the dock decision |
| `src/windows/pane.ts` | one window's view of a line buffer: the height, the width guard, the mouse hook |
| `src/windows/tree.ts`, `src/windows/separator.ts` | the `HStack`/`VStack` tree, the sizing helpers (`shared`, `fixed`, and `auto`), and the cells drawn between windows |
| `src/windows/keys.ts` | `windowBindings` and `windowCommands`: the `ctrl+w` keys |
| `src/windows/events.ts`, `src/windows/size.ts` | `on` and `emit`; reading a size in cells or as a percentage |
| `src/windows/state.ts` | the state, on `globalThis` under `Symbol.for("pi.neo-pi.windows.v3")`; the tiled tree and the ordered list of floats |
| `src/windows/surfaces.ts` | the surface that keeps a window's context current in pi's focus |
| `src/notices/` | the notices surface: pi transcript layers (`source.ts`), visible notices and history (`state.ts`), config (`config.ts`), the float (`float.ts`), the `msg` window (`window.ts`) and the pager (`pager.ts`) |
| `src/preview/index.ts` | `drawPreview`, `livePiRender`, `toolRow` |
| `src/preview/entry.ts`, `cells.ts`, `compact.ts`, `cache.ts`, `still.ts` | one entry's rows, pi's tool renderers, a call as one row, the cache, the live-slot hold |

## The package surface

`neo.windows` (`src/api/neo.ts`) holds part of `src/windows/`. Code inside neo-pi imports the rest
from `src/windows/*.ts` by path, as `tests/support/windows.mjs` does.

| From `neo-pi` | Internal to `src/windows/`, not on the package surface |
| --- | --- |
| `createBuf`, `listBufs`, `bufRedraw`, `bufDelete`, `sessionBuf`; `statusBuf`, `promptBuf`, `footerBuf` | — |
| `openWin`, `winClose`, `winSetBuf`, `setCurrentWin`, `getCurrentWin`, `listWins`, `rectOf`, `winScroll`, `winMove`; `winSetConfig`, `holdPrompt` | `setWindowSeparators`, `moveWin`, `cycleWin`, `closeOtherWins`, `equalize`, `rotateWin`, `exchangeWin`, `resizeCurrent` |
| `openLayout`, `on`; `neo.keys.getModes` (to run a command from a click) | `installWindows`, `adoptMounted`, `windowBindings`, `windowCommands` |
| types `Buf`, `LineBuf`, `ComponentBuf`, `BufMouseEvent`, `Win`, `Rect`, `Layout`, `LayoutLeaf`, `LayoutSplit`, `LayoutSpec`, `LayoutOptions`, `OpenConfig`, `SplitConfig`, `FloatOpenConfig`, `FloatConfig`, `FloatPlacement`, `MoveConfig`, `Size`, `WinConfig` | types `Events`, `EventName`, `Dir`, `Side` |

`setWindowSeparators(false)` is not reachable from `neo-pi`. Leave the separators to
`neo-pi.json` (`"windows": { "separators": false }`, read by `src/host/user-config.ts`) or to
one layout's `separators` option.

## Buffers and windows

| Call | Returns | Notes |
| --- | --- | --- |
| `createBuf({ context, render, mouse?, invalidate? })` | `LineBuf` | a line buffer; throws without a non-empty `context` string or a `render` function |
| `createBuf({ context, component })` | `ComponentBuf` | a component buffer; throws without a component, or with both `component` and `render` |
| `listBufs()` | `Buf[]` | the session buffer first, then creation order; buffer ids count from 1 |
| `sessionBuf()` | `ComponentBuf` | pi's transcript; pi owns it, so it cannot be deleted |
| `statusBuf()`, `promptBuf()`, `footerBuf()` | `ComponentBuf` | pi's dock, in three parts; pi owns them, so they cannot be deleted |
| `bufRedraw(buf)` | void | invalidates every window on it and requests a frame; throws for a buffer that is not open |
| `bufDelete(buf)` | void | closes the windows that showed it; the last window outside the dock stays and shows the session buffer; refused for a buffer whose `owner` is `"pi"`: the session buffer, `status`, `prompt` and `footer` |
| `openWin(buf, enter, config)` | `Win` | `config.split` for a split in the tree, `config.float` for a float; `enter` defaults to `true`; a split throws outside fullscreen, a float needs no mount |
| `winClose(win)` | boolean | `false` for the last window in the tree, which never closes, and a float does not stand in for it; a dock window still closes; a float always closes |
| `winSetBuf(win, buf)` | void | the old buffer stays, hidden; throws outside fullscreen unless the window is a float |
| `setCurrentWin(win)` | void | gives the window's buffer's context pi's focus; throws for a closed window or an unregistered context |
| `getCurrentWin()` | `Win \| undefined` | |
| `rectOf(win)` | `Rect \| undefined` | where the window drew on the last frame: a tree window's view, or a float's overlay bounds; undefined while it drew nothing |
| `frameRect(component, tui?)` (`neo.ui`) | `Rect \| undefined` | where the component drew on the frame being drawn, else the last completed frame; the rect is not clipped, so a component inside a scroll view reports its screen row even when scrolled out of view, and the caller checks the clip |
| `editorFocused()` (`neo.keys`) | `boolean` | whether pi's main editor holds pi-tui's focus, or nothing does; `false` while a pi dialog or a focusable float holds it |
| `holdPrompt(owner)` (`neo.windows`) | `() => void` | holds the prompt window at 0 rows while pi's editor keeps focus; the release is idempotent, calls with the same owner keep one hold, and different owners stack |
| `listWins()` | `Win[]` | layout order: left to right, top to bottom |
| `winScroll(win, lines)` | void | negative is up; each window keeps its own scroll; throws outside fullscreen; does nothing for a component buffer whose component is not a `ScrollView` |
| `winMove(win, { split, win? })` | `Win` | beside `config.win`, else the far edge at full height or width, and a window alone in the tree stays where it is; throws outside fullscreen |
| `winSetConfig(win, { focusable, float })` | void | modelled on `nvim_win_set_config`; see [Focusable windows](#focusable-windows) and [Float windows](#float-windows) |

`openWin` puts the new window on the side `config.split` names, taking half of the
target's place, or the cells `config.size` names. The target is `config.win`, else the
current window, else the session window. `OpenConfig` also takes `focusable`, and
`separator: false` for a window a cell or so wide that draws no line beside it. With
`{ float: FloatConfig }` in place of `split`, the new window is a float instead; see
[Float windows](#float-windows).

`size: "auto"`, for `above` and `below`, opens a window as tall as what its buffer draws, and no rows
when it draws none. Like the dock's windows it draws no separator and keeps its rows under
`ctrl+w =`. It does not count as a body window, so it never keeps the log's last window closable.

### Line buffers and component buffers

A buffer's `kind` says what its content is.

| | `kind: "lines"` (`LineBuf`) | `kind: "component"` (`ComponentBuf`) |
| --- | --- | --- |
| Content | `render(width, height)` returns rows | one live pi-tui `Component` |
| Windows | any number | one at a time: a second window throws, since a component has one parent |
| In a split | a `Pane`: a `ScrollView` over `render`, told the window's height | the component itself is the window's layout child; pi-tui sizes and clips it |
| In a float | the overlay draws `render(width, height)` | the overlay draws `component.render(width)`, cut at the float's height |
| Mouse | the `mouse` hook, in window cells, with `row` | the component's own `handleMouse`; pi-tui routes it in a split, the overlay forwards it in a float |
| Redraw | `bufRedraw` invalidates the pane | `bufRedraw` calls the component's `invalidate` |
| Keys | the buffer's neo-pi context | the buffer's neo-pi context; pi-tui focus stays where neo-pi puts it |

A component buffer gets width only, as every pi-tui component does. It learns its height from
the layout in a split, and the float cuts it at its height. A press the component takes makes
its window current: the float's overlay does it in a float, and a layer on pi-tui's
`dispatchMouseToLayout` (`componentPress` in `mount.ts`) does it in a split. While a dialog of
pi's holds the focus, the component gets no mouse event, as a line buffer's hook gets none.
A component that caches its rows clears the cache itself when `handleMouse` changes it:
pi-tui only requests a frame after a mouse event.

Every buffer has an `owner`. `createBuf` makes `"caller"` buffers. The four built-in buffers
are `"pi"` buffers: pi creates their components, the mount hands them over, and leaving
fullscreen takes them back. `bufDelete` refuses a `"pi"` buffer, and a float refuses one,
since pi's views are layout nodes that only the tree lays out.

## The built-in buffers

Four component buffers exist from the start. pi owns each one, and the mount sets its
`component` to one of pi's views.

| Buffer | id | Context | Its window shows |
| --- | --- | --- | --- |
| `session` | 1 | `session` (`SESSION_CONTEXT`) | pi's transcript `ScrollView` |
| `status` | 2 | `status` | a `VStack` of the dock entries before the prompt's entry |
| `prompt` | 3 | `input` (`PROMPT_CONTEXT`) | the dock entry that holds pi's main editor, pi's `editorContainer` |
| `footer` | 4 | `footer` | a `VStack` of the dock entries after the prompt's entry |

pi's dock is a `VStack` of six containers: `pendingMessages`, `status`, `widgetsAbove`,
`editor`, `widgetsBelow` and `footer` (`createChatViewport` in pi's `chat-viewport.js`). pi's
dialogs (`ctx.ui.select`, `confirm`, `input`, `editor`) replace the main editor inside the
`editor` container. The split below matches pi's dock:

- At adopt time the prompt's entry is the dock entry that is pi's `editorContainer`, which the
  `init` layer keeps (`interactiveMode`, `src/patch/interactive.ts`). In pi that is the
  `editor` entry, so `status` holds `pendingMessages`, `status` and `widgetsAbove`, and `footer`
  holds `widgetsBelow` and `footer`.
- The container names its entry while the slot is empty, which it is at pi's first frame when an
  extension holds the stock editor back, and while a dialog takes
  the slot. Without a live `InteractiveMode`, as in the tests, the entry that holds the main
  editor names it instead (`holdsPrompt` in `mount.ts`).
- The `status` and `footer` stacks are built from pi's own entries, and each entry keeps its
  options.
- If pi's dock has no prompt entry, neo-pi warns once. The whole dock is then the `prompt` view,
  and the `status` and `footer` views are empty.
- `src/defaults/index.ts` registers the `status` and `footer` contexts with
  `modes: { normal: true }` and `defaultMode: "normal"`.
- Only one window at a time can show each built-in buffer, as for every component buffer
  (`requireUnshown` in `src/windows/windows.ts`).

### The default tree

When neo-pi adopts pi's root, it builds this tree:

```
col split
├─ session window   shared() sizing
├─ status window    auto sizing, minSize 0
├─ prompt window    auto sizing, minSize of pi's editor entry (3)
└─ footer window    auto sizing, minSize 0
```

- The session window keeps id 1. Each mount creates fresh `status`, `prompt` and `footer`
  windows, with new ids.
- pi's root becomes the tree's own component. A tree that is a single window is wrapped in a
  `VStack`.
- Empty `status` and `footer` views take 0 rows.
- Closing, moving or replacing a dock window is an ordinary window operation. For example,
  `winMove(promptWin, { split: "above", win: sessionWin })` puts the prompt above the log.
- Leaving fullscreen keeps only the session window, so the next mount builds the default tree
  again. A custom placement does not survive a `/settings` renderer switch.

### Auto sizing

`Sizing.basis` is `number | "auto"`, as pi-tui's `StackLayoutEntry` allows. `auto(minSize)` in
`src/windows/tree.ts` returns `{ basis: "auto", grow: 0, shrink: 1, minSize }`. An auto window
takes the rows its content draws, down to `minSize`.

The rules below hold:

- A dock window seated in a `col` split gets auto sizing. A dock window seated in a `row` split
  gets ordinary sizing, as other windows do.
- `isEdge` marks a child with auto sizing, or a dock window in a `col` split. `materialize`,
  `evenOut` and `seatAtEdge` leave edge children alone and spread cells among the other
  children. `materialize` makes the last child of the body that is not a dock window grow, or the
  body's last child. So `ctrl+w =` does not touch a dock window's height.
- `resizeCurrent` takes cells from the nearest neighbour that is not an edge. When the user
  resizes an edge window itself (`ctrl+w -` or `+`), it becomes `fixed` cells and stays an edge.
- `seatAtEdge` treats the root `col` split's leading and trailing edges as fixed edges.
  `ctrl+w J` lands above the dock windows at the tail, never below the `footer`.
  `ctrl+w K` lands below any dock windows at the head, such as a prompt moved above the log.
  `ctrl+w H` and `L` split the non-edge body, and the dock windows keep the full width.

### Focusable windows

`Win.focusable` is a readonly `boolean`, `true` by default. The `status` and
`footer` windows start with `false`. `winSetConfig(win, { focusable })` changes it, and
`openWin` takes it in `OpenConfig`.

- `ctrl+w h`, `j`, `k`, `l` and `w` skip a window that is not focusable (`moveWin`,
  `nodeMove`, `cycleWin`).
- `setCurrentWin` still accepts any window that a caller names.
- `setCurrentWin(promptWin)` makes the `input` context current through the usual
  `ensureSurface` path. See
  [The current window, the context and pi's focus](#the-current-window-the-context-and-pis-focus).
- Entering `input` with a key such as `i` does not make the prompt window current.
- Escape (`mode.leave`) in the prompt window makes the `session` context current. The prompt
  window stays the current window.

### Holding the prompt

`holdPrompt(owner)` keeps the prompt window at 0 rows in every context, including `input`,
while pi's main editor stays in `editorContainer` and keeps pi-tui's focus. A consumer that
draws pi's editor elsewhere, such as inline in the transcript, takes a hold while its editor is
shown. The `status` and `footer` windows keep drawing, and a dialog that takes the prompt's
slot still draws.

`owner` names the holder. A second call with the same owner keeps one hold, holds from
different owners stack, and a hold exists while any owner keeps it. The returned release
removes that owner's hold and is idempotent. Outside fullscreen the hold changes nothing. The
holds live in the windows state (`pi.neo-pi.windows.v3`), so they survive a `/reload`: a
consumer that holds again under the same owner keeps one hold instead of leaking one per load,
and a release taken before a reload still removes its owner's hold after it. Call the release on
teardown.

### Float windows

A float is a window outside the layout tree, as in neovim: `openWin(buf, enter, { float })`
makes one, and `winSetConfig(win, { float })` changes its options. It has an id, a buffer, a
context and a focusable flag like any window, and `listWins()` returns it after the tree's
windows, the last float on top.

| `FloatConfig` field | Meaning |
| --- | --- |
| `anchor` | one of pi-tui's overlay anchors; `"center"` without one |
| `row`, `col` | the float's position on the terminal, in cells or a percentage of it |
| `width` | columns, or a percentage of the terminal's width |
| `height` | rows, or a percentage of the terminal's height; `"auto"` takes the rows the buffer draws |
| `margin` | margin from the terminal's edges, a number or `{ top, right, bottom, left }` |
| `focusable` | `true` by default; `false` keeps the float out of `ctrl+w` cycling and out of pi-tui's focus |
| `glass` | installs neo-pi's glass compositor for this float, as `neo.ui.glass` does |
| `layout` | `(columns, rows) => FloatPlacement \| false`, run every frame before the float is placed |

`layout` returns the placement fields to use for this frame, overriding the config's own, or
`false` to hide the float for this frame. A float whose `layout` throws is reported once and
hidden. `winSetConfig` merges the fields it is given into the config.

The float's buffer draws through the same fitting rules a pane uses: each row is cut at the
float's width and every line break inside a row becomes a space. The overlay component is the
float's view, and it exists only while a mount does: leaving fullscreen detaches every float's
overlay and keeps the window, and the next mount attaches it again. A float draws nothing in
regular mode.

- **Focus and keys.** Entering a focusable float, through `setCurrentWin` or `openWin` with
  `enter`, makes its buffer's context current and gives pi-tui's focus to its overlay, so
  neo-pi's keymap routes its keys and unbound keys go to the context surface's `unbound` hook.
  Leaving it for another window takes pi-tui's focus back. A float is `nonCapturing` when it is
  not focusable or not the current window, so it never takes focus: when another overlay that
  held pi-tui's focus closes, the focus does not land on it. A float whose `layout` hides it when
  it becomes current takes pi-tui's focus on the frame it shows.
- **Mouse.** The buffer's `mouse` hook gets the events pi routes to the overlay, in the float's
  own cells: `x` and `y` count from its top-left, and `row` equals `y`. A `press` the hook takes
  makes a focusable float current. A component buffer's component gets the same events through
  its own `handleMouse`. A float refuses pi's own buffers.
- **`ctrl+w`.** `ctrl+w w` visits a focusable float; `ctrl+w h`, `j`, `k` and `l` pass floats
  over. `winMove` and `resizeCurrent` need a place in the tree: `winMove` throws for a float and
  `resizeCurrent` does nothing. `bufDelete` closes every float on the buffer.
- **Closing.** `winClose` always closes a float, the last-window guard aside, and emits
  `WinClosed`. `rectOf(win)` returns the float's drawn bounds.
- **A TUI mode switch.** pi refuses `switchTuiMode` while any overlay sits in its renderer's
  stack. The window code's layer on `InteractiveMode.switchTuiMode` detaches every float before
  pi checks, and attaches them again afterwards on the mount there is then: the new renderer
  after a switch, the old one after a refusal.

### A full example

Read this as an extension file: it is not part of neo-pi.

```ts
import { neo } from "neo-pi";

const FILES = "files";                       // a context neo-pi does not own

export function installExample(): () => void {
  const { bufDelete, bufRedraw, createBuf, on, openLayout, openWin, sessionBuf, setCurrentWin, winClose, winMove, winScroll, winSetBuf } =
    neo.windows;                               // read at call time: a /reload replaces the api
  // The context must exist before a window opens on a buffer that names it.
  neo.keys.registerContext({ id: FILES, modes: { normal: true, insert: true }, defaultMode: "normal" });

  const rows = ["src/", "  api.ts", "  index.ts"];   // whatever the extension has to show
  const lines: string[] = [];                        // the preview's rows

  const list = createBuf({
    context: FILES,                            // the keys its windows belong to
    render: (width, height) => rows.slice(0, height),  // one string per row
    mouse: (event) => {
      if (event.type !== "press" || event.button !== "left") return false;
      lines.unshift(rows[event.row] ?? "");    // the row of render() under the pointer
      bufRedraw(preview);                      // the preview shows it first
      return true;                             // used: pi does not get it, the window becomes current
    },
  });
  const preview = createBuf({ context: FILES, render: (width, height) => lines.slice(0, height) });

  const layout = openLayout(
    { dir: "row", children: [{ buf: list, size: "30%" }, { buf: preview }] },
    { cover: "screen" },                       // the tree takes pi's prompt dock's rows too
  );

  layout.focus(preview);                       // setCurrentWin on the pane showing the preview
  setCurrentWin(layout.wins()[0]);             // ctrl+w h, j, k and l reach this through moveWin
  winScroll(layout.wins()[1], -5);             // the second pane, five rows up
  winMove(layout.wins()[1], { split: "below", win: layout.wins()[0] });

  const off = on("WinClosed", () => {          // a buffer outlives the window that showed it
    if (layout.wins().length === 0) layout.close();
  });

  // A window beside a pane of the layout: pi's transcript, then the preview, then the transcript.
  const aside = openWin(sessionBuf(), false, { split: "right", size: 20 });
  winSetBuf(aside, preview);
  winSetBuf(aside, sessionBuf());
  winClose(aside);

  return () => {
    off();
    layout.close();                            // pi's root comes back, the buffers stay open
    bufDelete(list);
    bufDelete(preview);
  };
}
```

`openWin` for a split and `winSetBuf` on a window in the tree throw outside fullscreen, where no
window exists; a float needs no mount. `openLayout`, `winMove` and `winScroll` throw there too,
with a message that names fullscreen.

## Events

`on(event, listener)` returns a function that ends the subscription. A listener that throws
is recorded in the log, and the other listeners still run (`src/windows/events.ts`).
`on` is typed, so the call infers the target's type. `EventName` and `Events` are not
exported from `neo-pi`.

| Event | Target | When |
| --- | --- | --- |
| `WinEnter` | `Win` | a window became current |
| `WinLeave` | `Win` | a window stopped being current |
| `WinClosed` | `Win` | a window closed; its buffer stays, hidden |
| `BufEnter` | `Buf` | a buffer became the current window's |
| `BufDelete` | `Buf` | the windows on it closed first, then the buffer went |

`setCurrentWin` emits `WinLeave` then `WinEnter`, and `BufEnter` when the two windows showed
different buffers. On the window that is already current it emits nothing, and only puts the
buffer's context back on pi's focus.

## Layouts

`openLayout(spec, options)` opens several buffers in one arrangement, in place of the window
`options.win` names (the session window by default), and returns a handle.

| Part | Shape |
| --- | --- |
| a leaf | `{ buf: Buf, size?: Size }` |
| a node | `{ dir: "row" \| "col", children: LayoutSpec[], size?: Size }` |
| `Size` | cells (`20`), or a percentage of the parent (`"36%"`, at most `"100%"`) |
| `LayoutOptions` | `{ win?, separators?, cover? }` |
| `Layout` | `wins(): Win[]`, `focus(buf): Win`, `close(): void` |

- The layout takes the target's place in the split above it, with the target's sizing. Its
  own root `size` does nothing.
- A percentage resolves from the painted frame. Before a frame measures the parent, the
  children share what is left evenly (`src/windows/size.ts`).
- `focus(buf)` throws when this layout shows no window on that buffer.
- `close()` closes the layout's windows, keeps its buffers, and puts the buffer the place had
  back in a tree window, never in a float. Closing twice changes nothing.
- A covering layout puts that buffer back, and gives the screen back, when its last window
  closes by another path, such as `ctrl+w c`, `ctrl+w o` or `bufDelete`.
- `openLayout` refuses a spec with an unknown buffer, an unregistered context, a bad size, a
  node without children, a component buffer in two panes, or one that another window shows. The
  session buffer is a component buffer. Every check runs before a covering layout closes the one
  that holds the screen, so a refused layout changes nothing: the panes that standing layout
  closes count as free, and the buffer it puts back counts as taken unless this layout takes the
  window it puts it back in.
- After opening, the windows are ordinary windows: `ctrl+w` moves and resizes them,
  `winMove` re-places one, and `winClose` closes one.

## Covering the screen

`cover: "screen"` takes pi's whole root, the prompt dock included, so the tree gets every row
of the terminal. It targets the session window by default, or the window that holds the session
log when the session window has closed. A covering layout measures the screen (`mount.tui.terminal.columns` and
`rows`) rather than the place it takes, so the dock's rows never reach the tree as surplus
(`src/windows/layout.ts`).

One layout covers the screen at a time. Opening a covering layout first closes the one that
holds the screen, so the log is back before the new one takes its place. The owner of the old
layout sees its panes go through `WinClosed`, the same as for `ctrl+w c`.

The dock is in the tree, as the `status`, `prompt` and `footer` windows, so a cover hides
those windows rather than a separate dock. `syncStack` sets the `visible` predicate
of their pi-tui stack entries (`visibleStackEntries` in pi-tui's `components/stack.js`).
While a layout covers the screen and the prompt is not needed, the three windows are hidden.
While the user types into the prompt, all three show. While a dialog has
the prompt's slot, the `prompt` window shows alone.

Each painted frame re-decides. When the hidden state changed since the last frame, `record` in
`mount.ts` compares it with `mount.dockDrawn` and asks for another frame.

```mermaid
flowchart TD
  A["a layout took the screen"] --> B{"pi's dock still holds the prompt?"}
  B -- "no: a dialog, an input or a picker took its slot" --> P["draw the prompt window alone"]
  B -- yes --> C{"the current context is input?"}
  C -- yes --> D["draw the three dock windows"]
  C -- no --> F["hide the dock windows: the cover gets every row"]
```

`dockShown` (`src/windows/mount.ts`) is the function behind that diagram. "The prompt is
needed" means one of the last two rows below. The first row that holds decides, and all three
windows are hidden when none does:

| Condition | Drawn | Why |
| --- | --- | --- |
| no covering layout | all three | an ordinary layout leaves the dock below the windows |
| the prompt view no longer holds pi's main editor | `prompt` | a dialog such as `ctx.ui.select`, `ctx.ui.confirm` or `ctx.ui.input`, an `ctx.ui.editor` call, or pi's own picker took the prompt's slot |
| the current neo-pi context is `input` | all three | the user is typing into the prompt (`PROMPT_CONTEXT`) |

A status line, a queued message or a widget above the prompt does not bring the prompt over the
layout, and a dialog does not bring them. pi's working, retry, compaction
and branch-summary indicators and every extension widget therefore stay hidden, and show when
the layout closes or the user types into the prompt.

While the dock windows show over a covering layout, the cover gives up exactly their rows, and
takes them back when they hide again.

If no window shows the `prompt` buffer and the prompt is needed, `mount.ts` mounts the prompt
view below the tree, as `VStack([tree, prompt view])`, for as long as both hold.
A dialog stays answerable after a caller closed the prompt window.

## Notices

Everything pi writes through `showError`, `showWarning` and `showStatus` — including
`ctx.ui.notify` through `showExtensionNotify` — is still a log entry: it waits in the log,
unseen under a cover, and shows when the layout closes. `src/notices/source.ts` layers on those
three `InteractiveMode` methods: each layer records the notice and always calls `next`, so
pi's transcript is unchanged. When `showStatus` runs twice in a row, pi replaces its previous
status line in the transcript; the visible notices follow that rule and replace the previous
`info` notice in place, while the history keeps both lines. `neo.notify(message, { kind, id,
timeout })` records a notice for an extension without writing to the transcript; a notice with an
existing `id` replaces the earlier one in place. Its history entry is updated in place while it
is the newest entry in the ring; otherwise the replacement is a new entry, so the ring stays
newest last. A `null` options argument is the same as none.

Notice rows strip terminal escape sequences and replace other control characters with spaces
before neo-pi adds the kind's colour, so a notice message cannot move the cursor or clear the
screen.

The `messages` section of `neo-pi.json` controls the view:

| Key | Default | Meaning |
| --- | --- | --- |
| `view` | `"float"` | `"float"`, `"window"` or `"both"` |
| `show` | `"covered"` | `"covered"` shows notices only while a `cover: "screen"` layout is open; `"always"` shows them whether or not a cover is open |
| `timeout` | `4000` | milliseconds a notice stays visible; 0 keeps it until replaced |
| `errorTimeout` | `8000` | milliseconds an `error` notice stays visible |
| `history` | `500` | entries kept in the history ring |

A missing or broken `neo-pi.json`, or a file without a `messages` section, resets these settings
to their defaults.

The float is a non-focusable float window anchored bottom right, so it never takes
keyboard focus. Its window exists while there is a notice to show, the `show` setting allows it and
the pager is not open; its
`layout` reads the live terminal size every frame, so a resize resizes the float, and it hides the
float while it would draw no rows, including on a terminal too narrow for one. A float is a window
of the fullscreen mount, so the notices float draws in fullscreen only: in regular mode it draws
nothing, as with the default `show: "covered"`, which shows it only under a cover anyway. The
window view is the `msg` buffer in the window tree, placed above
the dock with auto sizing: it takes 0 rows while no notice shows or while the pager is open, like
the `status` and `footer` windows, but it is not one of the dock's buffers and stays drawn while
a cover hides the dock. The buffer is created only when the config includes the window view.

Notices are recorded in the history ring whether or not the view shows them. `g<` in the
session context's normal mode or `/neo-pi messages` opens the pager: a buffer listing the
history newest last, with `q` or escape closing it. The float and the `msg` window stay hidden
while the pager is open, since the pager lists the same notices, and come back when it closes. The
state lives on `globalThis` under `neo-pi.notices.v1` and the pager's layout under
`neo-pi.notices.pager.v1`.

## The mouse hook

A buffer takes the mouse over its windows with `mouse` (`src/windows/pane.ts`). pi routes the
event to the window's pane, and the pane calls the hook with a `BufMouseEvent` and decides
what pi gets.

| Field | Meaning |
| --- | --- |
| `type` | `"press"`, `"release"`, `"move"`, `"drag"`, `"click"`, `"wheel"` |
| `x`, `y` | columns and rows from the window's top-left |
| `row` | the row of what `render` returned under the pointer: `y` plus the window's scroll |
| `width`, `height` | the window's, whatever the buffer drew |
| `button`, `wheelDelta`, `clickCount` | pi's own, from `TuiMouseEvent` |

`y` and `row` differ only when the buffer draws more rows than the window has, and the
window then scrolls. Type the hook's parameter as `TuiMouseEvent` if it never reads `row`.

| Return | pi gets the event | Effect on the current window |
| --- | --- | --- |
| `true` | no | a `press` makes this window current |
| `{ current: false }` | no | nothing, for a button that acts on another window |
| `false` or `undefined` | yes, as without neo-pi | nothing |
| a throw | yes | nothing; reported once through the log |
| no hook at all | yes | nothing |

```ts
const list = neo.windows.createBuf({
  context: FILES,
  render: (width, height) => rows.slice(0, height),
  mouse: (event) => {
    if (event.type !== "press" || event.button !== "left") return false;
    if (rows[event.row] === undefined) return false;
    return neo.keys.getModes()?.run("files.open") ?? false;   // the command the key runs
  },
});
```

Run a command with `neo.keys.getModes()?.run(id)` so a click and a key share one code path. A
declined command goes to no surface's `unbound`; the hook's return value decides what pi gets
instead.

While a dialog of pi's has the focus — a focused component that is neither pi's prompt nor a
window's view — the hook gets no event. The pane handles every type but `move` itself, so the
click does nothing: the current window stays where it is, and the dialog keeps the keys until
it is answered. The mouse tests in `tests/windows-buffers.mjs` cover both.

## The current window, the context and pi's focus

A buffer names a neovim-like context. The current window's buffer decides which context is
current, and that context is pi's focus (`src/windows/surfaces.ts`).

```mermaid
flowchart LR
  W["setCurrentWin(win)"] --> C["win.buf.context"]
  C --> S["ensureSurface(context)"]
  S --> M["getModes().focus(context)"]
  S --> R["region: the current window's view"]
  S --> O["owns pi's prompt editor while a window has the context"]
  M --> P["pi's focus stays on the prompt"]
  O --> P
```

- `ensureSurface(context)` wraps the surface another extension registered for the same context,
  and passes its hooks through, so no second focus system appears.
- The wrapper `owns` pi's main editor while any window's buffer has the context, and checks it
  before `windowOf`: the main editor can be the prompt window's view itself, and every window
  context lives there while pi's focus stays in the prompt. It `owns` a window's view when that
  window's buffer has the context.
- Its `focus` puts pi's focus on `host.editor`, pi's prompt, unless the inner surface has a
  `focus` of its own.
- Its `region` is the current window's view, so the region highlight covers that window.
- The `owns`, `focus` and `region` hooks also capture `host.pi.ui.theme`, which the separators draw in.
- The wrapper passes the inner surface's `editorCursor`, `ensureTarget` and `unbound` through,
  and asks the inner `region` first. The `input` surface keeps those hooks when the prompt window
  is current.

A reload or a new session builds a new host, which starts in the `session` context.
`followHost` (`src/windows/mount.ts`) puts the current window's context back on the first
frame after it, when that context is registered. A key pressed first decides instead.

## Leaving fullscreen

Windows live in pi's fullscreen layout only. Six pi internals are patched, all listed in
`src/patch/targets.ts` and layered on by `src/windows/mount.ts` under the owner
`neo-pi.windows`:

| Target | What the layer does |
| --- | --- |
| `tuiSetLayoutRoot` (`TuiAltScreen.setLayoutRoot`) | takes pi's root, hands pi the tree's own component in its place, and sees `undefined` when pi leaves fullscreen |
| `tuiRefreshSearch` (`TuiAltScreen.refreshSearch`) | lays the frame out once more when a pane or a separator got another height, so it draws at that height in this frame |
| `tuiSearchHighlights` (`TuiAltScreen.applySearchHighlights`) | records where each component landed on the painted frame, before the search runs |
| `overlayComposite` (`TuiBase.compositeLineAt`) | draws an overlay to the right of an image on the row that holds the image's sequence |
| `interactiveSwitchTuiMode` (`InteractiveMode.switchTuiMode`) | takes the float overlays off before pi switches the TUI mode, and puts them back after |
| `layoutMouseDispatch` (`TuiAltScreen.dispatchMouseToLayout`) | makes a component buffer's window current on a press its component takes, and keeps events from it while a dialog of pi's has the focus |

The painted frame is where every window's place, every separator's cells and `ctrl+w`
movement come from. `npm run check:patches` lists targets that no longer resolve after a pi
upgrade (`src/patch/README.md`).

Leaving fullscreen sets the root to `undefined`. `leave()` then drops the mount, drops every
screen token, and calls `dropTree()`:

- every window in the tree but the session window closes; a float stays open, with its overlay
  detached until the next mount;
- the session window goes back to the session buffer, with no view until the next mount
  reattaches pi's new transcript scroll view;
- every buffer stays open, and the tree is the session window alone;
- the `status`, `prompt` and `footer` windows close with the rest, and the next mount creates
  fresh ones in the default tree.

`installWindows()` returns the disposer of those layers. `adoptMounted(tui)` takes a root pi
mounted before this copy of neo-pi loaded, as a `/reload` needs (`src/extension/index.ts`).
If pi's root no longer wraps a primary `ScrollView`, `mount.ts` warns once that windows are
off, and leaves pi alone.

## `ctrl+w` keys

The bindings sit in the native layer, on `*:normal`, so every context in `normal` mode has
them, and `neo-pi.json` rebinds them like any other key (`src/windows/keys.ts`).

| Keys | Command | What it does |
| --- | --- | --- |
| `h`, `j`, `k`, `l` | `win.left`, `win.down`, `win.up`, `win.right` | move to the window on that side, by its place on the painted frame, skipping a window that is not focusable |
| `w` | `win.cycle` | the next window in layout order, wrapping, skipping a window that is not focusable |
| `c` | `win.close` | close this window; at the last window in the tree, a warning |
| `o` | `win.only` | close every other window except the dock windows, the `msg` window and the floats |
| `=` | `win.equal` | give every split's children an equal share; edge children keep their size |
| `<`, `>` | `win.shrinkWidth`, `win.growWidth` | one column narrower or wider |
| `-`, `+` | `win.shrinkHeight`, `win.growHeight` | one row shorter or taller |
| `H`, `J`, `K`, `L` | `win.farLeft`, `win.farDown`, `win.farUp`, `win.farRight` | move this window to that edge of the screen, as `winMove` without a target; the dock windows stay at the edges (see [Auto sizing](#auto-sizing)) |
| `r` | `win.rotate` | rotate the windows of the current split, sizes travelling with them |
| `x` | `win.exchange` | exchange this window with the next one in its split |

Movement, resizing and clicks read the painted frame, so they land on the window beside a
separator.

## Separators

Splits draw neovim's separators between their windows, on by default:

| Cell | Where |
| --- | --- |
| `│` | between windows side by side |
| `─` | between windows stacked |
| `┬`, `┴`, `├`, `┤`, `┼` | where a separator meets one across the other axis |

- A `│` that ends at pi's blank row under the transcript runs through it, so it meets the prompt or
  the status bar below.
- The cells come off the windows' area, not pi's prompt dock: the separator is one fixed
  cell of the split, so at 60 columns two windows take 30 and 29.
- The cells along the current window's edge take the theme's accent colour; the rest take the
  muted one.
- A press on a separator reaches no window: it is not a window's, and not text to select. The
  wheel still reaches pi (`src/windows/separator.ts`).
- No separator sits on a boundary where either neighbour is an edge (`isEdge`: auto sizing, or
  a dock window in a `col` split). So the default tree draws no separator between the log and
  the dock windows. `syncStack` and `separatorCells` call `separated`, which applies this rule.
- No separator sits beside a window opened with `separator: false`.
- Two siblings that are not edges in the root split still get a separator. So
  `openWin(buf, true, { split: "below" })` on the session window draws one between the log and
  the new window.
- With one window open nothing is drawn. pi always gets the tree's own component, wrapped in a
  `VStack` when the tree is a single window.
- `openLayout` takes `separators` for the layout's root split, which its children inherit.
  `setWindowSeparators(false)` changes the fallback for every split that names no answer of
  its own.

## Previews of a session

A buffer that shows a session draws it with `drawPreview(entries, width, options)` from
`src/preview/index.ts`. It returns `{ lines, ranges }`: one string per row, and each entry's
line range by entry id.

| Option | Meaning |
| --- | --- |
| `theme` | required; the colours the preview's own rows draw in |
| `cwd` | the directory a tool's arguments are shortened against |
| `pi` | pi's render inputs, a `PiRender`; defaults to `livePiRender()` |
| `draw` | a hook per element kind; a kind left out draws as pi's log draws it |
| `key` | what the hooks' output depends on, as a string; blocks are cached by it |

`livePiRender()` reads the inputs `InteractiveMode.addMessageToChat` builds its components
with from pi's live interactive mode. Outside interactive mode it returns the defaults of pi's
component constructors, and no tool definition resolves, so every tool draws pi's plain way.

| `PiRender` field | What pi reads |
| --- | --- |
| `markdownTheme` | `getMarkdownThemeWithSettings()` |
| `outputPad` | `outputPad` |
| `markdownTransformers` | `getMarkdownTransformers()`: pi's Mermaid transformer and every extension's |
| `hideThinkingBlock`, `hiddenThinkingLabel` | the thinking toggle and its label |
| `toolOutputExpanded` | the tool output toggle; it opens cells, summaries, custom messages, skills and `!` commands |
| `messageRenderer(customType)` | `extensionRunner.getMessageRenderer` |
| `toolDefinition(name)` | `getRegisteredToolDefinition` |
| `version(name)` | a number that changes when `name`'s renderers do; a cache input only |
| `ui` | pi's TUI, which a tool cell asks to repaint |

Override one input by spreading: `pi: { ...livePiRender(), hideThinkingBlock: true }`.

| Kind | Element |
| --- | --- |
| `user` | a user message, or the message typed after a skill |
| `skill` | a skill invocation, as `parseSkillBlock` reads it |
| `text` | one text block of an assistant message |
| `thinking` | one run of consecutive thinking blocks |
| `toolCall` | one tool call with its result |
| `custom` | a custom message |
| `compaction` | a compaction summary |
| `branch` | a branch summary |
| `bash` | a `!` or `!!` command |

`draw[kind](element, ctx, own)` returns the element's rows. `ctx` holds `width`, `theme`, `cwd`,
the source `entry` and the `pi` inputs. `own()` returns pi's rows for the element, drawn with
the `pi` inputs, so a hook can wrap, trim or replace them. `[]` draws nothing. pi's log opens a
blank row above a user message, a skill, a compaction summary and a branch summary; that row is the
first row `own()` returns, so `own().slice(1)` drops it. `toolRow(call, result, width, theme)`
draws a call as one row, for a `toolCall` hook to return.

Blocks are cached per entry, width, theme, `cwd`, `key` and every `pi` input that changes the
drawing. Functions and arrays are compared by identity. An entry that holds a kind with a hook is
drawn on every call when `key` is not set, so change `key` when a hook would draw differently.

```ts
const dropBlank = (_el, _ctx, own) => own().slice(1);
drawPreview(entries, width, {
	theme,
	pi: { ...livePiRender(), hideThinkingBlock: true },
	draw: { toolCall: (el, ctx) => toolRow(el.call, el.result, ctx.width, ctx.theme), user: dropBlank },
	key: "compact",
});
```

- With default options, the rows and ranges are those of pi's log: the tests compare them with
  pi's own `renderSessionEntries`.
- A tool call is drawn by the definition pi resolves for it, so a cell an extension
  draws matches the log.
- A renderer that attaches to the live session while it draws, such as one that starts a timer, must
  not run in a preview. Register its tool with `registerTool(name, { preview: "plain" })`, and the
  preview draws pi's plain cell for it.
- Every cell and custom message is drawn with `still()`, so no live slot is left behind and a
  renderer's one-shot state is rolled back (`src/preview/still.ts`).
- A range is the entry's content, not the blank rows at its edges, and the drawing starts at its
  first row with content.
- An assistant message's text and thinking are drawn block by block, with the Markdown and spacing
  of pi's `AssistantMessageComponent`, so each block is an element of its own.

`neo.patch.toolDefinition(name)` is that definition on its own: the tool's renderers under
every resolver extensions registered, or `undefined` outside interactive mode, before pi has a
session, or when pi no longer has the method.

## A view that covers the screen

- Create the buffers once and keep them across a close. Delete them at `session_shutdown`.
- Open the layout with `openLayout(spec, { cover: "screen" })`, so the view owns every row.
- Call `bufRedraw` from one repaint function, and subscribe with `on("WinClosed", …)` to learn that
  the user closed a pane.
- Return `{ current: false }` from the mouse hook of a bar, so a click on it leaves the current pane.
- neo-pi has no API for a zoom: close the layout and open a new one around the one pane. A covering
  layout's screen token goes with the layout it came from.
- For a compact preview, pass `drawPreview` a `toolCall` hook that returns `toolRow`.

## The image viewer

`src/viewer/` is a view of this kind on one line buffer. A layer on
`TuiAltScreen.dispatchMouseToLayout` (`click.ts`) takes a left `click` on an inline image: it reads
the kitty id under the pointer from the painted frame, finds the `Image` component that has it, and
opens the viewer on that image among those of the session branch's tool results and user messages.
pi sends the `click` only for a press and a release on one cell that no component claimed, so a
drag selects as before. An image that is no session entry's, and a click while a dialog of pi's
holds the focus, go on to pi.

`enter` on the session's cursor opens the viewer on the first image of its cell (`cell.toggle`).

pi draws no image for a user message, so those are reached from the viewer only.

The buffer draws a header, the image and a footer with the two controls. It does not use pi-tui's
`Image`: `renderImage` registers a new transmission generation, and pi uploads again for a new one.
The viewer calls it once per image and then rewrites the controls of that line, the source
rectangle (`x`, `y`, `w`, `h`) and the cell box (`c`, `r`). `TuiAltScreen.prepareKittyScreen` turns
such a line into a placement (`a=p`). pi may drop an upload that is off screen to stay under its
own limits, and then sends it again. The upload is registered with one row, because pi crops an
image line by its registered rows and would overwrite the source rectangle. Closing deletes the
uploads. `geometry.ts` holds the arithmetic: a zoom of 1 fits the image, and an axis that fits its
cells shows whole.

## Pitfalls

- **One window per component buffer.** A component has one parent, so a second window on a
  component buffer throws ("already shown in window N"), and a layout refuses one in two panes.
  The four built-in buffers are component buffers.
- **Closing the prompt window does not strand a dialog.** While no window shows the `prompt`
  buffer and the prompt is needed, the prompt view mounts below the tree.
- **Register the context first.** `createBuf` checks the types of `context`, `render` and `mouse`, not that the context exists.
  `openWin`, `openLayout`, `winSetBuf` and `setCurrentWin` throw for a context that is not
  registered.
- **Call `bufRedraw` when the content changes.** Without it the buffer draws at the next frame
  something else asks for.
- **A buffer must not draw past its width, or break a row.** A line buffer's pane and a float
  cut each row at the width and turn a line break inside a row into a space. A component
  buffer in a split gets neither: pi-tui cuts its width but passes a line break, which draws
  into the window beside it. Other control characters stay as they are.
- **A throw is reported once per window.** A `render` that throws leaves the window empty; a
  `mouse` hook that throws sends the event to pi. Neither repeats the warning.
- **The hook is not the window's focus.** Only `true` from a `press` makes the window current.
  `{ current: false }`, and `true` from a `click` or a `wheel`, leave the current window alone.
- **A layout handle does not outlive fullscreen.** Leaving fullscreen drops the tree, so a
  handle with no window left is stale; check `layout.wins().length === 0` and
  treat the handle as gone.
- **A cover hides pi's messages.** A `notify`, a warning or a status written while a covering
  layout is open lands in the log, which is not drawn.
- **A float's options are read every frame.** `layout` runs several times per frame, once per
  overlay option pi-tui asks for, so it must be cheap and free of side effects besides closing or
  hiding the float.
- **A float outlives leaving fullscreen and a `/reload`.** Leaving fullscreen detaches its
  overlay, and the next mount attaches it again. The window keeps its buffer and its place in the
  float list until it closes, so close a float on `session_shutdown` if it must not survive.

## Checks

`node scripts/test.mjs windows` runs every `tests/windows-*.mjs`: the tree and its separators, buffers
and the mouse hook, layouts and `cover: "screen"`, pi's dock, float windows, and leaving fullscreen.
`tests/model-windows.mjs` checks the state after random calls, and `tests/preview.mjs` covers `drawPreview`, its ranges and its cache.

