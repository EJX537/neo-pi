# Cells

How a transcript component becomes a cell, what that cell offers, and how neo-pi
draws, animates and copies it. Paths are relative to `neo-pi/`. See `README.md` for
the principle neo-pi keeps.

## Where the API lives

| Import | Resolves to | Holds |
| --- | --- | --- |
| `neo`, from `neo-pi` | `src/api/client.ts` | every area, one namespace each: `neo.keys`, `neo.cells`, `neo.copy`, `neo.patch`, `neo.defaults`, `neo.ui`, `neo.windows`, `neo.live` and `neo.preview` |

A cell symbol is in `neo.cells`, and the cell protocol comes with it: `registerCell`,
`registerCellAction`, `cellActions`, `CellType` and `copyPngToClipboard`. A patch is in
`neo.patch`, and the UI elements are in `neo.ui`.

`neo.copy` is the protocol only. It holds the four protocol symbols and `insideMargin`, and the
protocol's interfaces come as types. The pipeline that reads it (`src/copy/`) is not exported, and neo-pi
installs it with its defaults (`src/defaults/index.ts`).

## Map

```mermaid
flowchart LR
  A[assistant reply] --> B["blocks/layer.ts<br/>one patch on updateContent"]
  B --> C["blocks/registry.ts<br/>splitters by priority"]
  C --> D["table and code blocks<br/>registerCell"]
  D --> E["cells/registry.ts<br/>one CellType per prototype"]
  E --> F["actions/<br/>menu, cell.* commands"]
  F --> G["registerCellAction"]
  E --> H["copy/protocol/, live/"]
```

## Cells

A cell is an instance of a registered prototype. `registerCell(proto, type)` makes
every instance of `proto`, and of its subclasses, a cell of that type: `cellTypeOf(cell)`
walks the prototype chain. The registry sits on `globalThis` under
`Symbol.for("neo-pi.cells.registry")`, so load order does not matter and every module
copy after `/reload` shares one map.

| Function | File | Does |
| --- | --- | --- |
| `registerCell(proto, type)` | `src/cells/registry.ts` | makes instances of `proto` cells, and replaces an earlier type for the same prototype |
| `cellTypeOf(cell)` | `src/cells/registry.ts` | the type of `cell`, or of the nearest prototype above it |
| `onCellRegistered(patch)` | `src/cells/registry.ts` | for neo-pi: patch every registered prototype now and each one later |
| `cellActions(kind, cell)` | `src/cells/actions.ts` | what a cell of `kind` offers: extensions' additions first, then the built-in copies |
| `registerCellAction(kind, id, action)` | `src/cells/actions.ts` | adds an action to a kind, from an extension that does not draw it |
| `copyPngToClipboard(png)` | `src/cells/clipboard.ts` | puts a PNG on the system clipboard, for cells that draw a picture |
| `cellPartAt(cell, row)` | `src/cells/parts.ts` | the part of a cell the pointer lights on `row`: a fold's item with its open body (`itemAt(row)`), else the innermost registered cell inside it |
| `toggleFoldAt(component, row)` | `src/cells/folds.ts` | opens or closes the `FoldList` item on `row`, for a kind's own `toggle` |

| `CellType` field | Meaning |
| --- | --- |
| `kind: string` | names the cell in the menu caption and in the "no action" and "no toggle" notices |
| `actions(cell): CellAction[]` | what this instance offers. Empty means no menu |
| `menu?: "above" \| "below"` | where the menu opens, default `below`. Use `above` for cells that draw terminal images under their first row, since kitty draws images over text. It falls back to below with no room |
| `toggle?(cell, row?): boolean` | expands or collapses the cell, or the item on `row` |

`CellAction` is `{ id?, label, run(): Promise<string> }`. `id` is the last part of the neo-pi command
that runs it: `copy` for `cell.copy`, `run` for `cell.run`. An action without an `id`
appears in the menu only, since no key can find it. `run()` resolves to the confirmation to
flash, and the menu and the `cell.*` commands await it.

**The built-in kinds.** `src/actions/index.ts` registers pi's message components, and
`src/blocks/cells.ts` registers the table block.

| Kind | Registered for | Its cells offer |
| --- | --- | --- |
| `user` | `UserMessageComponent.prototype` | `copy`: the message text |
| `assistant` | `AssistantMessageComponent.prototype` | `copy`: the text blocks of `lastMessage`, thinking and tool calls left out |
| `tool` | `ToolExecutionComponent.prototype` | nothing of its own. Only what an extension adds |
| `custom` | `CustomMessageComponent.prototype` | `copy`: the message content, a string or its text blocks |
| `code` | the block an extension draws through `registerCodeRenderer` | `copy`: the block's `code`, plus whatever an extension adds |
| `table` | `TableBlock.prototype`, from `src/blocks/cells.ts` | `copyMarkdown`, `copyTsv`, `copyCsv` |

A copy whose text trims to nothing is dropped, so an empty cell offers nothing.
`CellKind` names these six for documentation only: `registerCellAction` takes a plain
`string`, and a kind no built-in knows offers only what extensions add to it.
An extension registers a kind of its own the same way, with `menu: "above"` when its cells draw
terminal images under their first row.

### Adding an action to a kind

`registerCellAction(kind, id, action)` fits an extension that cannot draw the cell it
acts on. The factory returns `undefined` for a cell the action does not apply to, and the
returned function removes the action while it is still the one registered.

```ts
// Every code cell whose fence runs in a shell offers `run`.
release ??= neo.cells.registerCellAction("code", "run", (cell) => {
  const { code, lang } = cell as unknown as CodeCell;
  const shell = shellFor(lang);
  const commands = shell && fenceCommands(code, lang);
  return commands ? { label: "run", run: async () => { /* … */ return "Running…"; } } : undefined;
});   // released on session_shutdown
```

The same id replaces the action in place, so a reload re-registers rather than stacks.
Adding an action does not bind a key: the extension that owns the action registers a command for it,
such as `cell.run`, and binds a key if it wants one.

### `isCell` and `messageOf`

`src/defaults/cells.ts` holds the session cursor, and exports the two questions an
extension asks about a component it found.

```ts
import { neo, type PiHost } from "neo-pi";

const cell = neo.defaults.messageOf(component, host);   // the reply a block belongs to
if (!neo.defaults.isCell(cell)) return;                 // not one of pi's transcript cells
```

| Export | Answers |
| --- | --- |
| `isCell(component)` | whether the component's class is one of pi's transcript classes, or a subclass. The answer is cached per class in a `WeakMap`, because a frame tests every component |
| `messageOf(cell, host)` | the cell the component belongs to: the assistant message for one of its blocks, else the component itself |

The classes are `UserMessageComponent`, `AssistantMessageComponent`,
`ToolExecutionComponent`, `BashExecutionComponent`, `CustomMessageComponent`,
`SkillInvocationMessageComponent`, `BranchSummaryMessageComponent` and
`CompactionSummaryMessageComponent`, and pi's unexported `CompactedHistoryNoticeComponent`
(matched by class name). An assistant message counts as its blocks only with
two or more that drew a row, and a `MouseRegion` wrapper around a block is unwrapped
first. Use both to map a cell to an entry.

### The cell under the cursor, and its entry

`neo.cells.sessionCell()` and `neo.cells.entryOf(cell)` connect the session cursor to a
session entry.

| Member | File | Answers |
| --- | --- | --- |
| `sessionCell()` | `src/actions/target.ts` | the cell under the session cursor: the innermost registered cell below the focused target, else the target itself, which can be a cell with no registered kind. `undefined` outside fullscreen, or when the cursor rests on no cell. `keys.subscribe` reports each move |
| `entryOf(cell)` | `src/cells/entries.ts` | the id of the session entry behind `cell`, or `undefined` when none can be told |

A block resolves through its message: an assistant block through the assistant message that
holds it, a tool cell through the assistant entry that holds its call, and a bash execution cell
through its `bashExecution` entry by `messageId` on a rebuilt component, or by its place among
the same command's cells and entries while live. Other cells return `undefined`.

pi sets `messageId` on components it rebuilds from the session. A message added live has none,
so the layer on `InteractiveMode.addMessageToChat` (`src/patch/messages.ts`, owner
`neo-pi.messages`) records the message object and entry id behind each component it adds; the
records live on `globalThis` under `pi-neo-pi/messages.v1`.

### Attaching rows below a cell

`neo.ui.attachBelow(cell, component)` draws `component`'s rows directly after `cell`'s rows
in the transcript, at the transcript's width. The rows are not cells: the chat's `children`
stay pi's, `isCell` is false for the component, and the cell cursor skips the rows.

```ts
const handle = neo.ui.attachBelow(cell, component);   // AttachHandle
handle.close();   // removes the rows; harmless twice
```

One attachment exists per cell and slot: attaching again to the same cell and slot replaces the
first, and the earlier handle's `close` does nothing. A third argument, `{ slot, reveal }`, names a
slot, so two extensions can attach to one cell, and `reveal: false` keeps the rows from scrolling the
view. Rows without a slot come first below the cell, then the slots by name. Attachments on different cells coexist. An attachment
ends when its cell leaves the transcript. Rows that grow scroll into view. The cell matches a
container entry that is the cell itself or a single-child wrapper (`child` field), such as pi's
`MouseRegion` around a thinking block. Outside fullscreen, and before pi-tui 1.11,
`attachBelow` does nothing and returns a handle whose `close` does nothing.

`neo.ui.attachments()` lists the rows attached now, as `{ cell, component, slot }`, whichever extension
attached them. Ask it before you take a cell out of the transcript, since that ends its attachments.

The layer sits on `Container[RENDER_CHILD_LINES]` (`src/host/attach.ts`, owner
`neo-pi.attach`) and returns the same wrapped child-lines record while the base record and every
attachment's lines array stay unchanged. Its registry and host live on `globalThis` under
`neo-pi.attach.v1`.

## The menu

One cell opens its menu at a time: the innermost registered cell under the pointer, under
the caret in `session.message`, or under the session cursor. A right-click opens the menu
at the pointer, and `.` opens the cell's menu at its first content row and right edge.
Nothing is drawn on the cell.

The menu is a focusable float window in the `menu.cell` context. It opens current and
remembers the window that was current before, to make it current again on close. Its buffer
draws the `ActionStrip`'s two rows, and its `layout` places it every frame from the cell's
anchor row and column: `width` is the strip's width and `height` is 2. The menu goes above
the anchor row when the kind asks and there is room, and on the row below it otherwise; its
left edge sits at the pointer column or the cell's right edge, shifted left only as far as it
takes to fit on the screen. When the cell's anchor row is out of view the layout returns
`false` and the menu closes after that frame.

| File | Holds | Role |
| --- | --- | --- |
| `src/actions/index.ts` | `installActions(pi)` | registers the four pi message kinds, patches the prototypes, and installs the commands and session watch |
| `src/actions/hover.ts` | `patchCell`, `patchMouseDispatch` | the `handleMouse` layer per prototype, and closing the open menu on a press outside |
| `src/actions/menu.ts` | `openMenu(type, cell, at, follow)`, `Anchor`, `MENU_CONTEXT` | the `ActionStrip` float window in `menu.cell`, `MENU_HEIGHT = 2` rows |
| `src/actions/commands.ts` | `installCellCommands()` | the `cell.*` and `menu.*` commands, the `.` binding and the menu keys |
| `src/actions/toggle.ts` | `TOGGLES`, `caretPlace`, `toggleAtCursor` | what each kind toggles, the cell under the caret, and where the key acts |
| `src/actions/target.ts` | `menuCell`, `cursorCell`, `cursorToggle`, `cellAnchor` | which cell opens its menu, and where its anchor is on screen |
| `src/actions/state.ts` | `state` | the UI, the right-press claim and the open menu, on `globalThis` |

| Command | Runs |
| --- | --- |
| `cell.copy`, `cell.copyMarkdown`, `cell.copyTsv`, `cell.copyCsv` | the action of that id on the cursor's cell, and flashes what it returns |
| `cell.menu` | opens the menu of the cell under the caret in a message, else the cursor cell, at its first content row and right edge |
| `cell.toggle` | toggles the item under the caret, or the cell |
| `cell.toggleWhole` | toggles the whole cell, whatever the row holds |
| `menu.next`, `menu.previous` | moves the menu's selection by one chip, wrapping at the ends |
| `menu.pick` | runs the selected action and closes the menu |
| `menu.close` | closes the menu without running anything |

The actions layer binds `.` to `cell.menu` in `session:normal` from the source
`neo-pi.actions`; `session.message` inherits it. The same layer binds the menu's keys in
`menu.cell:normal`: `j`, `right`, `down` and `tab` run `menu.next`; `k`, `left` and `up`
run `menu.previous`; `enter` runs `menu.pick`; `escape` and `q` run `menu.close`. The
context is registered once at install time, with a surface whose `owns` returns false and
whose `unbound` consumes every key. The native set (`src/defaults/index.ts`) binds `enter` to `cell.toggle`
in `session:normal` and `session.message:normal`, and `shift+enter` and `Z` to
`cell.toggleWhole` in both. On a cell that draws an image, `enter` in `session:normal` opens the
image viewer on its first image instead (`windows.md`, "The image viewer"). No default key runs `cell.copy` in normal
mode: the visual modes bind `y` to their own copy commands.

A right-click on a cell opens the menu at the pointer: its left edge sits at the pointer column,
shifted left only as far as it takes to fit on the screen. The menu goes above the pointer row
when the kind asks and there is room, and on the row below it otherwise. It handles the right-button press and returns a
result, so pi-tui runs no paste, and clears an active text selection as it does for any handled
press. A cell with no actions leaves the press alone, and a left click is unchanged. Picking an entry runs the same `CellAction` a key runs, and its answer is
flashed with `tui.flash` in the alternate screen and with `ui.notify` elsewhere. A press
outside the menu, `escape` or `q`, `ctrl+w c`, choosing an action, `session_shutdown` and
`/reload` cleanup all close the menu. The buffer's mouse hook takes a press on the menu so the
click reaches its window, and routes clicks to the chip under the pointer. A float draws only in
fullscreen, and mouse input reaches cells only there; outside fullscreen no modal key runs
`cell.menu`.

### Toggling

`CellType.toggle(cell, row)` returns whether it toggled an item instead of the cell.
`toggleAtCursor` reads that answer: when an item toggled and the caret was in its open body, the
caret moves up to the item's head.

| Kind | What `toggle` does |
| --- | --- |
| `tool` | `toggleFoldAt` on the row inside the renderer's own container, else flips the `expanded` flag a click flips |
| `custom` | `toggleFoldAt` on the row, else flips `_expanded` |
| a kind an extension registers, `code` included | what its `CellType.toggle` does |
| `user`, `assistant`, `table` | nothing, so the key reports `No toggle for this <kind> cell` |

`toggleAtCursor(host, whole)` finds the innermost registered cell whose rows hold the
caret's row, so a reply that is one code fence acts on the fence. Then it asks the kind.
`shift+enter` toggles the whole cell. It needs a terminal that sends it apart from `enter`
(the kitty keyboard protocol, or xterm's modifyOtherKeys), so `Z` runs the same command.

## Blocks

A block replaces one `Markdown` child of an assistant message. neo-pi owns the one layer
that does it, so no extension patches `AssistantMessageComponent.updateContent`.

| File | Holds |
| --- | --- |
| `src/blocks/layer.ts` | `installBlocks()`: the layer, its `onError` notice, and the order the splitters run in |
| `src/blocks/registry.ts` | `registerBlockSplitter`, `blockSplitters`, `BlockSplitter`, `BlockRequest` |
| `src/blocks/code.ts` | `registerCodeRenderer`, `CodeRenderer`, `CodeBlockSource`, `CodeBlockView` |
| `src/blocks/cells.ts` | `installBlockCells()`: the splitter for fences and tables, and the table's cell |
| `src/blocks/fences.ts` | `splitFences` and `mergeCode`, over the lexer pi's `Markdown` uses |
| `src/blocks/table.ts` | `TableBlock`, drawn by pi's `Markdown` and copied from its parsed cells |
| `src/blocks/markdown.ts` | `markdownFields`: the private `Markdown` state a replacement segment is built from |

`registerBlockSplitter(splitter)` adds one splitter and returns its removal. Each has an
`id` (registered again replaces in place), a `priority` (higher runs first, default 0), a
`split({ component, markdown })` and an optional `onError`.

```ts
// Draws diagram fences.
neo.cells.registerBlockSplitter({
  id: "my-diagrams",
  priority: 0,                      // after neo-pi's fences and tables, at priority 10
  split({ component, markdown }) {
    if (!enabled()) return undefined;   // leave the child alone
    return splitDiagrams(markdown, component.isStreaming);
  },
  onError(error) { neo.notify(`diagrams are off: ${error}`, { kind: "warning" }); },
});
```

A splitter returns the blocks to draw in place of that child, or `undefined` to keep it.
The hook puts one `Spacer(1)` between the blocks one call returns. `Markdown` children a
splitter returns are offered to the splitters after it. Its own blocks are not.

**What neo-pi splits.** `installBlockCells()` registers splitter `neo-pi.blocks.cells` at
priority 10, and it splits two things out of a reply.

| Split | When |
| --- | --- |
| Top-level GFM tables | whenever neo-pi loads. Each becomes a `TableBlock`, a cell of the `table` kind |
| Top-level code fences | only while an extension has called `registerCodeRenderer`. With no renderer, `mergeCode` folds every fence back into the prose and pi draws it as it always has |

A fence nested in a list or a blockquote stays in its prose, since splitting it out would
break the surrounding block, and a `mermaid` fence is left for an extension that draws
diagrams. While
a reply streams, `withoutPartialFence` drops a half-arrived closing fence, so the block
does not flicker.

**`registerCodeRenderer`.** One renderer at a time. It is called as `renderer(source)`
with a `CodeBlockSource`, and must return a `CodeBlockView`: a component with
`update(source)`. neo-pi keeps one view per fence for the life of the `Markdown` child,
and calls `update` as the fence grows.

```ts
neo.cells.registerCodeRenderer((source) => new CodeBlock(source));

// The same prototype is what gives the block a menu and a toggle.
neo.cells.registerCell(CodeBlock.prototype, {
  kind: "code",
  actions: (cell) => neo.cells.cellActions("code", cell),
  toggle: (cell) => { (cell as CodeBlock).toggle(); return false; },
});
```

What such a cell copies, and the columns it holds, come from the copy protocol:
`TableBlock` declares `COPY_SELECTION` and `SELECTION_COLUMNS`. A code block declares
`SELECTION_ROWS` and `SELECTION_COLUMNS`.

## User cells

`registerUserCellRenderer(renderer)` supplies the rows a user message draws. neo-pi owns
the one patch on `UserMessageComponent.render` (`installUserCell(pi)`, owner
`neo-pi.user-cell`). The actions layer draws nothing on a cell, so the renderer's rows are
the rows a reader and a copy see.

| Type | Shape |
| --- | --- |
| `UserCellRenderer` | `(cell, width, theme) => UserCellDraw \| undefined`. `theme` is `undefined` before a session starts |
| `UserCellDraw` | `{ rows, columns? }`. `columns(line, rendered)` answers the content columns of a row |

```ts
// Draws the message in a box.
neo.cells.registerUserCellRenderer((cell, width, theme) => {
  const body = messageBody(cell);
  if (!body) return undefined;                  // leave this message to pi
  const box = barRows(body, Math.max(0, Math.floor(width)), theme);
  return box && { rows: box.rows, columns: (line) => box.columns[line] };
});
```

One renderer at a time: registering again replaces it, and the returned function clears
the hook while the renderer is still the one set. A renderer that throws is dropped for
the process and reported once through the log, and that message falls back to pi's drawing.

The layer writes a declared `columns` onto the message instance under `SELECTION_COLUMNS`,
so the copy layer reads it as it reads any component's. A frame that declares none takes an
earlier frame's off again.

## The copy protocol

A component that knows its own text declares it under one symbol per question, all
exported from `neo.copy`. The symbols, not imports, carry the protocol: the draw side
and the copy side never import each other, and every module copy reads the same key. No key
is read while a component draws: each is read when a copy or the caret asks about a row.

| Key | Symbol | Method to implement | Answers |
| --- | --- | --- | --- |
| `COPY_SELECTION` | `pi-copy/copy-selection` | `(lines, rendered, mode) => string \| undefined` | the source text of the selected lines, joined in order |
| `SELECTION_ROWS` | `pi-copy/selection-rows` | `(rendered) => RowPlaces \| undefined` | where each drawn row sits in its logical line, so a copy joins soft wraps |
| `SELECTION_COLUMNS` | `pi-copy/selection-columns` | `(line, rendered) => ContentColumns \| undefined` | the columns of a row that hold content, so a margin, a bar or a gutter stays out |
| `SELECTION_OFFSET` | `pi-copy/selection-offset` | `(line, rendered) => RowOffset \| undefined` | which child drew the row, and the columns the frame put in front |

`lines` are `SelectedLine` values: `{ line, start, end }` in the display columns of
`rendered`, the component's output in the frame being copied. `mode` is `"rendered"` or
`"source"`, so a table copies its drawn columns or its Markdown row. `RowOffset` is
`{ child, row, left }`: `child` drew the row, `row` is the row in the child's last render,
and `left` is the columns the frame added. `undefined` means the wrapper drew that row
itself as frame.

How a component implements each key. Type the method with the matching interface
(`SelectionSourced`, `RowsSourced`, `ColumnsSourced`, `OffsetSourced`) and key it by the
symbol.

1. Answer from the frame being copied, not from the last one. `rendered` is that frame, so
   return `undefined` when it differs from what the component cached. `CodeBlock` compares
   lengths, and `TableBlock` compares array identity.
2. For `SELECTION_COLUMNS`, answer `{ first, end }` with `end` exclusive, in the
   component's own columns. `insideMargin(paddingX, line)` covers equal blank margins.
3. Leave a row undefined when it holds no content, such as a border, a rule or a chip row.
   A copy then takes nothing from it and the caret cannot land on it.
4. For `SELECTION_OFFSET`, return the child and the row it drew, and the copy walk goes on
   into that child, shifting every column answer inside it by `left`. `src/copy/box.ts` is
   the worked example, for pi's `Box`.

```ts
// A code block: one unit per source line.
[SELECTION_ROWS](rendered: readonly string[]): RowPlaces | undefined {
  const places = this.cache?.places;
  return places && places.length === rendered.length ? places : undefined;
}

[SELECTION_COLUMNS](line: number, rendered: readonly string[]): ContentColumns | undefined {
  const columns = this.cache?.columns;
  if (columns && columns.length === rendered.length) return columns[line];
  return insideMargin(this.padX, rendered[line] ?? "");
}
```

A wrapper that draws a frame over text it composed itself, with no child to point at,
declares `SELECTION_COLUMNS` instead of an offset. `src/ui/tool-frame.ts` does that for the
tool cells in its frame. `src/ui/tool-box.ts` has children, so it declares an offset.

`noteDecorated(decorated, own)` records that an extension drew a line over a component's
output, so a copy reads the undecorated lines, and `undecorated(lines)` reads them back.

## Animation

`live(id, slot)` returns the slot's current text between two zero-width markers, so a
component's lines stay the same between frames and pi never re-renders it to animate.
`spinner(invalidate)` and `elapsed(startedAt, invalidate)` build the ready-made slots, and
`dropLive(id)` ends one.

```ts
// In render() while the command runs, then in update() when it ends.
spinner: running ? live(`${this.id}:spin`, spinner(this.onLiveChange)) : "",
elapsed: running && startedAt !== undefined ? live(`${this.id}:time`, elapsed(startedAt, this.onLiveChange)) : "",
dropLive(`${this.id}:spin`);
dropLive(`${this.id}:time`);
```

`installLive()` starts the layer and the timer, and its disposer stops the timer and
the in-place writes. The layer stays and keeps stripping markers. Without it
`live()` returns plain text, and no markers reach the terminal. The layer sits on
`applyLineResets` (`src/live/layer.ts`): it strips the markers, records where each slot
landed, and lets a timer write each slot's text straight to the terminal without a render.
A second layer on `prepareTextLine` strips markers from the lines a main screen writes, such as
the transcript pi prints while the external editor runs.

| Rule | Why |
| --- | --- |
| One id per place on screen | two cells showing the same thing need two ids |
| Keep the text width stable | a width change makes the timer call the slot's `invalidate` and request a full render |
| Do not sit inside an OSC 8 hyperlink | a write replays colours, not links |
| Expect no write during a selection or a search | a write would erase what they paint until pi redraws the row |

The in-place writes tick at 80 ms. For a slot cut by truncation, wrapping or an
overlay, the timer re-renders the owner every 250 ms instead. Live glyphs run in
fullscreen only: in regular mode `live()` returns the slot's plain text.

## UI elements

Every element here is reached through `neo.ui`, as `neo.ui.oneLine(text)`. The File column
names where the code lives, not an import path.

| File | Main exports | Purpose |
| --- | --- | --- |
| `src/ui/action-strip.ts` | `ActionStrip` | a horizontal strip of action chips with an `esc` hint and a captioned rule, drawn in the cell menu's float window |
| `src/ui/ansi.ts` | `keepBackground`, `truncate`, `reopenBackground`, `band` | line helpers that keep a row's background through a cut, where pi-tui's reset would clear it |
| `src/ui/cell-chrome.ts` | `moreCount`, `moreLines`, `earlierLines`, `liveWord`, `formatDuration`, `expandKey` | the chrome tool cells share: the `⋮ n more lines ctrl+o` row, the live mark, the duration format |
| `src/ui/chips.ts` | `activeChip`, `inactiveChip`, `chipLabel`, `rule` | tab-chip styling after herdr's tab bar: a solid accent chip, a muted chip, an accent rule |
| `src/ui/fit.ts` | `fit(prefix, middle, suffix, width, ellipsis?)` | fits styled pieces into a width, cutting the middle first so the prefix and suffix survive |
| `src/ui/folds.ts` | `FoldList`, `FoldItem`, `FoldRow`, `isFoldTarget` | rows a reader opens one item at a time, drawn `▸`/`▾`, with one `toggleAt(row)` for a key and a click on an item's head or its open body, and `itemAt(row)` for the pointer's highlight |
| `src/ui/frame.ts` | `frame` | the rounded frame for full screens and panes, with a label on each edge |
| `src/ui/glass.ts` | `glass`, `installGlass` | see-through compositing for overlay rows that opt in, blending their blank cells with the row below |
| `src/ui/lines.ts` | `Lines`, `CutLines`, `BandedLines` | components that draw a list of lines once per width and keep it until the width changes |
| `src/ui/nerd-fonts.ts` | `NERD_FONTS` | whether to draw Nerd Font icons, off with `PI_NERD_FONTS=0` |
| `src/ui/output-pad.ts` | `outputPad()` | pi's `outputPad` setting for widgets and entry renderers, read at most once a second |
| `src/ui/pointer.ts` | `onPointer`, `contains` | every pointer move and press, for overlays that react to hover and to presses outside themselves |
| `src/ui/rail.ts` | `registerRail`, `rail`, `RailPainter` | the hook that paints the rail column, blank without a painter; see "The rail" |
| `src/ui/rows.ts` | `Row`, `Clipped`, `Indent` | small layout components: a row with a right-hand part, a clipped child, an indented child |
| `src/ui/spinner.ts` | `SPINNER`, `SPINNER_FRAME_MS`, `spinnerFrame(now)` | the braille dots spinner, one column wide, at 80 ms a frame |
| `src/ui/text.ts` | `oneLine`, `trimBlank` | plain-text helpers for content that comes from tools, scripts and files |
| `src/ui/tool-box.ts` | `toolBox(theme, state, ...children)` | pi's own tool-cell box behind the rail column, for entries pi draws without one. `state` is whether the call failed, or a function that gives the `FrameTone`, read on every draw |
| `src/ui/tool-frame.ts` | `frameLines`, `frameInner`, `frameContentColumns`, `toneOf`, `TONES` | the frame a self-drawn tool cell uses: the rail column, the background and the padding, plus the `SELECTION_COLUMNS` answer for its rows |
| `src/ui/tool-glyph.ts` | `toolGlyph`, `toolGlyphChar` | the built-in icon table, for pi's own tools and the shared kinds; a tool name in no table draws the wrench |
| `src/ui/tool-name.ts` | `toolLabel(name)` | a tool name as the transcript shows it: `web_fetch` becomes `Web Fetch` |
| `src/ui/tool-style.ts` | `registerTool`, `toolStyle`, `ToolStyle`, `ToolGlyph` | the look an extension registers for its own tools: a glyph, a label and `preview: "plain"`, each optional, on `globalThis` |
| `src/ui/view-repaint.ts` | `requestRepaint(tui, component?)` | repaints one component without re-rendering pi's screen. A plain `requestRender()` outside fullscreen, and for a component it cannot find |

Other extensions depend on these signatures.

## Tool looks

neo-pi keeps a look per tool name: the glyph in the two-cell column before a tool's title, and
the label the transcript shows. pi's own tools and the shared bash kinds are built in; an
extension that adds a tool registers its look at load, in the factory, so every surface that
holds only the name draws it the same — its own cells, the compact preview, the fallback title,
a panel that lists calls:

```ts
import { neo } from "neo-pi";

neo.ui.registerTool("my_tool", {
  label: "My Tool",
  glyph: { nerd: "\u{F0756}", plain: "☰", color: "accent" },
});
```

`registerTool` queues like the other registrations and returns a disposer. A later call with the
same name replaces the entry, and each extension registers again on every load, since `/reload`
re-evaluates its modules. The registry lives on `globalThis` (`neo-pi.tools.v1`). A name in no
registry and no built-in table draws the wrench and its name split on `_` and `-`.

## The rail

The first column of a framed cell is its rail, in the colour of the cell's state. neo-pi lays the
column out and puts the cell's background behind it, and an extension paints it:

```ts
// In the factory, on every load.
neo.ui.registerRail((theme, tone) => theme.fg(tone.rail, "┃"));
```

The painter returns exactly one column. Without one the column is blank, and no row moves.
`frameLines` and `toolBox` include the column. A cell that lays out its own rows one column narrower puts
`neo.ui.rail(theme, { rail, bg })` in front of each, and declares a `SELECTION_OFFSET` with `left: 1`.

`registerRail` queues like the other registrations and returns a disposer. One painter at a time:
registering again replaces it. It lives on `globalThis` (`neo-pi.rail.painter`). After a `/reload`,
`installApi()` drops it before it replays the queue, so the painter of an extension that no longer
registers one does not stay.

## Display features

`src/display/` changes three things in pi's own drawing, all on by default and all in the
`display` section of `neo-pi.json`: `fallbackTitle` draws a tool's name and glyph as
`toolLabel` formats it, for tools pi has no `renderCall` for, and `thinkingLabel` puts
`Thinking:` in front of rendered reasoning blocks. A tool with no `renderCall` draws as its raw
name (`my_tool`); with `fallbackTitle` it draws `My Tool`. All three change the display only,
not the tool's name, the session entries or the model's context
(`src/display/settings.ts` reads the switches, `src/display/index.ts` installs them), and each
switch is read as its feature draws, so `/neo-pi reload` flips one without a reload of pi.

`imageDownscale` (`src/display/image-downscale.ts`) sends a kitty terminal each inline image at
the size of the cells it covers. pi's own image draws first; a queue resizes one image at a time
and the small one replaces it. The component keeps its source, and lends the small PNG only for
the length of pi's `render`. It does nothing in regular mode, on a terminal that reports no cell
size, or when the small image would take other cells than the source. pi asks for the cell size
once, so after a font zoom images stay at the old size until pi restarts.

## Pitfalls

- **Registering twice is normal.** Every registry lives on `globalThis`. A `/reload` gives
  new module copies, so re-register on every load and do not cache a registration across
  one. The same id or prototype replaces the earlier entry.
- **The actions layer draws nothing on a cell.** It patches each cell prototype's
  `handleMouse` and `TuiAltScreen.dispatchMouseToLayout`, never `render`, so the rows a cell
  draws stay the ones pi and its renderer draw.
- **No actions, no menu.** A cell whose `actions` returns an empty list opens no menu on
  right-click or `.`. An action without an `id` is reachable from the menu only, and the
  `id` also names the command: `run` means `cell.run`, which the owner registers.
- **`shift+enter` is bound in `session.message:normal` only.** In `session:normal` there is no
  caret row, so `enter` toggles the whole cell under the cursor. Inside a message, the caret's
  row chooses the item, and `shift+enter` or `Z` toggles the whole cell.
- **A splitter that throws is dropped for the process.** It is reported once, through its
  `onError` or the log, and pi's own rendering takes over. Do not catch in a
  splitter to keep it alive.
- **`markdownFields` throws when pi renames a private field.** That is the intended signal
  that the block hook cannot be trusted, and the layer's `onError` tells the user that code
  blocks, tables and diagrams are off.
- **Key blocks on the `Markdown` child.** pi reuses that child across a message's streamed
  updates, so a `WeakMap` keyed on it keeps a block's state. Rebuilding the block on every
  update loses an expanded code block and an opened fold.
- **Priority runs high to low.** neo-pi's splitter sits at 10 and the default is 0, so another splitter
  sees the prose neo-pi left. A splitter that wants raw Markdown must register above 10.
- **A fence is a cell only with a code renderer.** Without `registerCodeRenderer` the fences
  go back inside pi's `Markdown`, and no fence cell exists to act on.
- **One user-cell renderer and one code renderer.** There is one slot each: the last
  registration wins, and the returned function clears the slot only while its own renderer
  is still set.
- **A copy answer must come from the frame being copied.** Return `undefined` when
  `rendered` is not the frame the component cached, or the copy takes the wrong columns
  instead of falling back to the drawn rows.
- **`isCell` is the class question, not the walk's.** The transcript walk also takes a
  childless component that drew text, such as pi's status lines, as a cell. Code that walks
  components itself must not assume `isCell` covers what the cursor can rest on.

## Tests

`tests/actions.mjs` covers the menu, the commands and the toggles, `tests/focus.mjs` the
highlight under the pointer and the fold items, `tests/copy.mjs` the protocol, and
`tests/live.mjs` the animated slots.
